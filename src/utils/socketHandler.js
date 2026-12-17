const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../models/User');
const Message = require('../models/Message');
const Conversation = require('../models/Conversation');
const CallSession = require('../models/CallSession');
const ConnectionRequest = require('../models/ConnectionRequest');
const { isBlockedBetween, canShowTyping } = require('./blocks');
const { checkReplyTo, REPLY_NOT_IN_CHAT } = require('./replyTo');

// Store active socket connections
const userSockets = new Map(); // userId -> Set(socketId)
const socketUsers = new Map(); // socketId -> userId
const { sendPushToUser } = require('./push');

// ── Calls ──
const RING_TIMEOUT_MS = Number(process.env.CALL_RING_TIMEOUT_MS) || 45000;     // unanswered calls become "missed" after this
const CALL_DROP_GRACE_MS = Number(process.env.CALL_DROP_GRACE_MS) || 20000;  // time a phone has to reconnect before its call ends
const activeCalls = new Map(); // callId -> { callId, callerId, receiverId, callType, caller, status, ringTimer }
const userCall = new Map();    // userId -> callId they're in (ringing or ongoing)
const dropTimers = new Map();  // userId -> timer started when their last socket dropped
let ioRef = null;              // set in initializeSocketHandlers (used by the "Decline" button on Android's call screen)

// ── "Decline" from the Android full-screen call screen (app closed) ──
// The incoming-call push carries a one-time "decline pass" for that call and person only, so the
// phone can decline without opening the app or holding a login token. It expires shortly after
// the call would stop ringing anyway.
const DECLINE_PASS_TTL_MS = RING_TIMEOUT_MS + 60 * 1000;
const declineSecret = () => `${process.env.JWT_SECRET}:call-decline`;
const declineSignature = (callId, receiverId, exp) =>
    crypto.createHmac('sha256', declineSecret()).update(`${callId}.${receiverId}.${exp}`).digest('hex');
const makeDeclinePass = (callId, receiverId) => {
    const exp = Date.now() + DECLINE_PASS_TTL_MS;
    return `${exp}.${declineSignature(callId, receiverId, exp)}`;
};
const checkDeclinePass = (pass, callId, receiverId) => {
    if (typeof pass !== 'string' || !/^\d+\.[0-9a-f]{64}$/.test(pass)) return false;
    const [expText, sig] = pass.split('.');
    const exp = Number(expText);
    if (!Number.isFinite(exp) || exp < Date.now()) return false;
    const expected = Buffer.from(declineSignature(callId, receiverId, exp), 'hex');
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};

/** Tell a phone that was rung by push (app closed) to stop ringing. Nothing is shown. */
const stopRingingByPush = async (receiverId, callId) => {
    if (userSockets.has(receiverId)) return; // the app is open: it already got the socket event
    try {
        const receiver = await User.findById(receiverId).select('pushToken');
        sendPushToUser(receiver, { silent: true, data: { type: 'call_cancelled', callId }, ttl: 120 });
    } catch (e) {
        console.error('Stop ringing push error:', e.message);
    }
};

/**
 * Decline a ringing call from the Android call screen (REST: POST /api/calls/:callId/decline-from-notification).
 * Returns { ok, status }.
 */
const declineCallFromNotification = async (callId, pass) => {
    const call = activeCalls.get(callId);
    if (!call) {
        // Already over (answered elsewhere, cancelled, missed): nothing to do, but the pass must still be real
        const session = await CallSession.findOne({ callId }).select('receiver');
        if (!session || !checkDeclinePass(pass, callId, session.receiver.toString())) return { ok: false, status: 403 };
        return { ok: true, status: 200 };
    }
    if (!checkDeclinePass(pass, callId, call.receiverId)) return { ok: false, status: 403 };
    if (call.status !== 'ringing') return { ok: true, status: 200 }; // already answered
    const callSession = await CallSession.findOne({ callId });
    if (callSession) await callSession.reject();
    finishCall(callId);
    if (ioRef) {
        ioRef.to(call.callerId).emit('call_rejected', { callId });
        ioRef.to(call.receiverId).emit('call_answered_elsewhere', { callId });
    }
    return { ok: true, status: 200 };
};

const incomingPayload = (call) => ({
    callId: call.callId,
    caller: call.caller,
    callType: call.callType,
    conversationId: call.conversationId,
});

const finishCall = (callId) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    clearTimeout(call.ringTimer);
    activeCalls.delete(callId);
    if (userCall.get(call.callerId) === callId) userCall.delete(call.callerId);
    if (userCall.get(call.receiverId) === callId) userCall.delete(call.receiverId);
};

const markMissed = async (io, callId) => {
    const call = activeCalls.get(callId);
    if (!call || call.status !== 'ringing') return;
    finishCall(callId);
    try {
        const callSession = await CallSession.findOne({ callId });
        if (callSession && !callSession.answeredAt) await callSession.markAsMissed();
        const receiver = await User.findById(call.receiverId).select('pushToken');
        sendPushToUser(receiver, {
            title: 'Missed call',
            body: `${call.caller.name || 'Someone'} tried to ${call.callType === 'video' ? 'video call' : 'call'} you`,
            data: { type: 'missed_call', callId, participantId: call.callerId },
        });
    } catch (e) {
        console.error('Mark missed error:', e);
    }
    io.to(call.callerId).emit('call_missed', { callId });
    io.to(call.receiverId).emit('call_missed', { callId });
};

const endDroppedCall = async (io, callId, droppedUserId) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    finishCall(callId);
    try {
        const callSession = await CallSession.findOne({ callId });
        if (callSession && !['ended', 'missed', 'rejected', 'busy', 'failed'].includes(callSession.status)) {
            if (callSession.answeredAt) await callSession.end('connection_failed');
            else { callSession.status = 'missed'; callSession.endReason = 'connection_failed'; callSession.endedAt = new Date(); await callSession.save(); }
        }
    } catch (e) {
        console.error('Dropped call error:', e);
    }
    const other = droppedUserId === call.callerId ? call.receiverId : call.callerId;
    io.to(other).emit('call_ended', { callId, endReason: 'connection_failed' });
    if (call.status === 'ringing' && droppedUserId === call.callerId) stopRingingByPush(call.receiverId, callId);
};

/**
 * Initialize Socket.IO handlers
 */
const initializeSocketHandlers = (io) => {
    ioRef = io;
    // Middleware for socket authentication
    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(' ')[1];

            if (!token) {
                return next(new Error('Authentication error: No token provided'));
            }

            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            const user = await User.findById(decoded.id).select('-password');

            if (!user) {
                return next(new Error('Authentication error: User not found'));
            }

            socket.userId = user._id.toString();
            socket.user = user;
            next();
        } catch (error) {
            if (error && (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' || error.name === 'NotBeforeError')) {
                return next(new Error('Authentication error: Invalid token'));
            }
            // Database slow or unreachable: not a bad login. The app retries on "Server busy".
            console.error('Socket auth failed (server problem):', error && error.message);
            next(new Error('Server busy: please retry'));
        }
    });

    io.on('connection', (socket) => {
        const userId = socket.userId;
        console.log(`User connected: ${userId} (${socket.id})`);

        // Join user to their own room for multi-device broadcasting
        socket.join(userId);

        // Store socket connection
        if (!userSockets.has(userId)) {
            userSockets.set(userId, new Set());

            // First device connected: Update user online status
            updateUserOnlineStatus(userId, true);

            // Emit user online status to all connections
            socket.broadcast.emit('user_online', { userId });
        }

        userSockets.get(userId).add(socket.id);
        socketUsers.set(socket.id, userId);

        // Back online during a call: cancel the "connection lost" timer
        if (dropTimers.has(userId)) {
            clearTimeout(dropTimers.get(userId));
            dropTimers.delete(userId);
        }
        // A call is ringing for this user (e.g. app opened from the call notification)
        const ringingId = userCall.get(userId);
        const ringing = ringingId && activeCalls.get(ringingId);
        if (ringing && ringing.receiverId === userId && ringing.status === 'ringing') {
            socket.emit('incoming_call', incomingPayload(ringing));
        }

        // ==================== MESSAGING EVENTS ====================

        /**
         * Send message event
         */
        socket.on('send_message', async (data) => {
            try {
                const { conversationId, messageType, content, fileUrl, fileName, fileSize, mimeType, replyTo, iv, isEncrypted } = data;

                // Authorization: the sender MUST be a participant of the conversation.
                // Without this check any authenticated user could inject messages into
                // any conversation just by guessing/knowing a conversationId (IDOR).
                const conversation = await Conversation.findById(conversationId);
                if (!conversation) {
                    return socket.emit('message_error', { error: 'Conversation not found' });
                }
                const isParticipant = conversation.participants.some(
                    (p) => p.toString() === userId
                );
                if (!isParticipant) {
                    return socket.emit('message_error', { error: 'Not authorized for this conversation' });
                }

                // Same rules as the REST send routes: only connected people who haven't blocked each other
                const otherId = conversation.participants.find((p) => p.toString() !== userId);
                if (otherId) {
                    const connected = await ConnectionRequest.exists({
                        $or: [
                            { sender: userId, receiver: otherId, status: 'accepted' },
                            { sender: otherId, receiver: userId, status: 'accepted' },
                        ],
                    });
                    if (!connected) {
                        return socket.emit('message_error', { error: "You're no longer connected with this person, so you can't send messages." });
                    }
                    if (await isBlockedBetween(userId, otherId)) {
                        return socket.emit('message_error', { error: 'This message could not be sent because one of you has blocked the other' });
                    }
                }

                // A reply must point at a message in this chat (never someone else's chat)
                const reply = await checkReplyTo(replyTo, conversation._id);
                if (!reply.ok) {
                    return socket.emit('message_error', { error: REPLY_NOT_IN_CHAT });
                }

                // Create message
                const message = await Message.create({
                    conversationId,
                    sender: userId,
                    messageType,
                    content,
                    fileUrl,
                    fileName,
                    fileSize,
                    mimeType,
                    replyTo: reply.value,
                    iv,
                    isEncrypted: isEncrypted || false,
                });

                // Update conversation
                await conversation.updateLastMessage(message._id);

                // Increment unread for other participants
                const otherParticipants = conversation.participants.filter(
                    (p) => p.toString() !== userId
                );

                for (const participantId of otherParticipants) {
                    await conversation.incrementUnread(participantId);

                    // Emit to other participant's devices if online
                    const targetId = participantId.toString();
                    if (userSockets.has(targetId)) {
                        await message.populate('sender', 'name profilePicture');
                        io.to(targetId).emit('new_message', message);
                    }
                }

                // Confirm to sender
                await message.populate('sender', 'name profilePicture');
                socket.emit('message_sent', message);
            } catch (error) {
                console.error('Send message error:', error);
                socket.emit('message_error', { error: 'Failed to send message' });
            }
        });

        socket.on('status_check', () => {
            const onlineUsers = Array.from(userSockets.keys());
            console.log(`[Status Check] User ${socket.userId} requested online list:`, onlineUsers);
            socket.emit('status_response', {
                onlineUsers,
                myId: socket.userId,
                mySocketId: socket.id
            });
        });

        /**
         * Message delivered event
         */
        socket.on('message_delivered', async (data) => {
            try {
                const { messageId } = data;

                const message = await Message.findById(messageId);
                if (message && message.status === 'sent') {
                    message.status = 'delivered';
                    await message.save();

                    // Notify sender devices
                    const senderId = message.sender.toString();
                    if (userSockets.has(senderId)) {
                        io.to(senderId).emit('message_status_update', {
                            messageId,
                            status: 'delivered',
                        });
                    }
                }
            } catch (error) {
                console.error('Message delivered error:', error);
            }
        });

        /**
         * Message read event
         */
        socket.on('message_read', async (data) => {
            try {
                const { messageId } = data;

                const message = await Message.findById(messageId);
                if (message) {
                    await message.markAsRead(userId);

                    // Notify sender devices
                    const senderId = message.sender.toString();
                    if (userSockets.has(senderId)) {
                        io.to(senderId).emit('message_status_update', {
                            messageId,
                            status: 'read',
                            readBy: userId,
                        });
                    }
                }
            } catch (error) {
                console.error('Message read error:', error);
            }
        });

        /**
         * Typing indicator - start
         */
        // Only shown to someone you're connected with and who hasn't blocked you (or been
        // blocked by you). `data || {}`: a typing event sent without data used to throw an
        // error that could stop the server.
        socket.on('typing_start', async (data) => {
            try {
                const { conversationId, recipientId } = data || {};
                if (!recipientId || !userSockets.has(String(recipientId))) return;
                if (!(await canShowTyping(userId, recipientId))) return;
                io.to(String(recipientId)).emit('user_typing', {
                    conversationId,
                    userId,
                });
            } catch (error) {
                console.error('Typing start error:', error.message);
            }
        });

        /**
         * Typing indicator - stop
         */
        socket.on('typing_stop', async (data) => {
            try {
                const { conversationId, recipientId } = data || {};
                // userSockets.get() returns a Set of socket ids, not a room name.
                // Emit to the recipient's room (like typing_start) so "stopped typing" actually fires.
                if (!recipientId || !userSockets.has(String(recipientId))) return;
                if (!(await canShowTyping(userId, recipientId))) return;
                io.to(String(recipientId)).emit('user_stopped_typing', {
                    conversationId,
                    userId,
                });
            } catch (error) {
                console.error('Typing stop error:', error.message);
            }
        });

        // ==================== CALL EVENTS ====================
        // Who is in which call lives in `activeCalls` / `userCall` (below), so the server can
        // relay signalling to the right person, spot "busy", time out unanswered calls and
        // re-deliver a ringing call to a phone that reconnects (e.g. opened from a push).

        /** Caller starts ringing the other person */
        socket.on('call_initiate', async (data) => {
            try {
                const { callId } = data || {};
                const callSession = await CallSession.findOne({ callId });
                if (!callSession) return socket.emit('call_error', { callId, error: 'Call session not found' });
                const callerId = callSession.caller.toString();
                const receiverId = callSession.receiver.toString();
                if (callerId !== userId) return socket.emit('call_error', { callId, error: 'Not your call' });
                if (callSession.status !== 'initiated') return; // already handled (duplicate emit)

                // Busy: the other person is already in (or being rung for) another call
                const busyWith = userCall.get(receiverId);
                if (busyWith && busyWith !== callId && activeCalls.has(busyWith)) {
                    callSession.status = 'busy';
                    callSession.endReason = 'busy';
                    callSession.endedAt = new Date();
                    await callSession.save();
                    return socket.emit('call_busy', { callId });
                }

                callSession.status = 'ringing';
                await callSession.save();
                await callSession.populate('caller', 'name profilePicture');

                const call = {
                    callId, callerId, receiverId,
                    callType: callSession.callType,
                    conversationId: callSession.conversationId ? callSession.conversationId.toString() : null,
                    caller: { _id: callerId, name: callSession.caller.name, profilePicture: callSession.caller.profilePicture },
                    status: 'ringing',
                    ringTimer: null,
                };
                activeCalls.set(callId, call);
                userCall.set(callerId, callId);
                userCall.set(receiverId, callId);

                // No answer within RING_TIMEOUT_MS → missed call
                call.ringTimer = setTimeout(() => markMissed(io, callId), RING_TIMEOUT_MS);

                if (userSockets.has(receiverId)) {
                    io.to(receiverId).emit('incoming_call', incomingPayload(call));
                } else {
                    // Phone offline / app closed: wake it with a push. When the app opens and
                    // reconnects, the ringing call is delivered again (see the connection handler).
                    // On Android builds with the call-service module, this push opens a full-screen
                    // ringing screen even when the app is closed; other phones show it as a notification.
                    const receiver = await User.findById(receiverId).select('pushToken');
                    sendPushToUser(receiver, {
                        title: call.caller.name || 'Lend2Talk',
                        body: call.callType === 'video' ? 'Incoming video call' : 'Incoming voice call',
                        data: {
                            type: 'incoming_call',
                            callId,
                            callType: call.callType,
                            callerId,
                            callerName: call.caller.name || 'Lend2Talk',
                            declinePass: makeDeclinePass(callId, receiverId),
                        },
                        channelId: 'calls',
                        ttl: Math.ceil(RING_TIMEOUT_MS / 1000),
                    });
                }
            } catch (error) {
                console.error('Call initiate error:', error);
                socket.emit('call_error', { callId: data?.callId, error: 'Failed to start the call' });
            }
        });

        /** Receiver's phone is ringing → caller hears the ringback */
        socket.on('call_ringing', (data) => {
            const call = activeCalls.get(data?.callId);
            if (!call || call.receiverId !== userId) return;
            io.to(call.callerId).emit('call_ringing', { callId: call.callId });
        });

        /** Receiver accepts */
        socket.on('call_accept', async (data) => {
            try {
                const call = activeCalls.get(data?.callId);
                if (!call || call.receiverId !== userId || call.status !== 'ringing') {
                    return socket.emit('call_error', { callId: data?.callId, error: 'This call is no longer available' });
                }
                clearTimeout(call.ringTimer);
                call.status = 'ongoing';
                const callSession = await CallSession.findOne({ callId: call.callId });
                if (callSession) await callSession.answer();
                io.to(call.callerId).emit('call_accepted', { callId: call.callId });
                // stop ringing on the receiver's other phones/tabs
                socket.to(call.receiverId).emit('call_answered_elsewhere', { callId: call.callId });
            } catch (error) {
                console.error('Call accept error:', error);
                socket.emit('call_error', { callId: data?.callId, error: 'Failed to accept call' });
            }
        });

        /** Receiver declines */
        socket.on('call_reject', async (data) => {
            try {
                const call = activeCalls.get(data?.callId);
                if (!call || call.receiverId !== userId) return;
                const callSession = await CallSession.findOne({ callId: call.callId });
                if (callSession) await callSession.reject();
                finishCall(call.callId);
                io.to(call.callerId).emit('call_rejected', { callId: call.callId });
                socket.to(call.receiverId).emit('call_answered_elsewhere', { callId: call.callId });
            } catch (error) {
                console.error('Call reject error:', error);
            }
        });

        /** Receiver's phone is already on another call */
        socket.on('call_busy', async (data) => {
            try {
                const call = activeCalls.get(data?.callId);
                if (!call || call.receiverId !== userId || call.status !== 'ringing') return;
                const callSession = await CallSession.findOne({ callId: call.callId });
                if (callSession) {
                    callSession.status = 'busy';
                    callSession.endReason = 'busy';
                    callSession.endedAt = new Date();
                    await callSession.save();
                }
                finishCall(call.callId);
                io.to(call.callerId).emit('call_busy', { callId: call.callId });
            } catch (error) {
                console.error('Call busy error:', error);
            }
        });

        /** Either side hangs up (caller can also cancel while it's still ringing) */
        socket.on('call_end', async (data) => {
            try {
                const callId = data?.callId;
                const call = activeCalls.get(callId);
                const callSession = await CallSession.findOne({ callId });
                if (!callSession) return;
                const callerId = callSession.caller.toString();
                const receiverId = callSession.receiver.toString();
                if (userId !== callerId && userId !== receiverId) return;
                const endReason = userId === callerId ? 'caller_ended' : 'receiver_ended';
                if (['ended', 'missed', 'rejected', 'busy', 'failed'].includes(callSession.status)) {
                    // already over – just make sure both sides close
                } else if (!callSession.answeredAt) {
                    // cancelled before anyone answered → a missed call for the receiver
                    callSession.status = 'missed';
                    callSession.endReason = endReason;
                    callSession.endedAt = new Date();
                    await callSession.save();
                    // their phone may be ringing from a push (app closed): stop it
                    if (userId === callerId) stopRingingByPush(receiverId, callId);
                } else {
                    await callSession.end(endReason);
                }
                if (call) finishCall(callId);
                const otherUserId = userId === callerId ? receiverId : callerId;
                io.to(otherUserId).emit('call_ended', { callId, endReason });
                socket.to(userId).emit('call_ended', { callId, endReason }); // my other devices
            } catch (error) {
                console.error('Call end error:', error);
            }
        });

        // ==================== WebRTC SIGNALING ====================
        // Only relayed between the two people in the call; the target comes from the server's
        // own record of the call, not from what the client says.
        const relayToPeer = (event, data, extra) => {
            const call = activeCalls.get(data?.callId);
            if (!call) return;
            if (userId !== call.callerId && userId !== call.receiverId) return;
            const target = userId === call.callerId ? call.receiverId : call.callerId;
            io.to(target).emit(event, { callId: call.callId, senderId: userId, ...extra });
        };
        socket.on('webrtc_offer', (data) => relayToPeer('webrtc_offer', data, { offer: data?.offer }));
        socket.on('webrtc_answer', (data) => relayToPeer('webrtc_answer', data, { answer: data?.answer }));
        socket.on('webrtc_ice_candidate', (data) => relayToPeer('webrtc_ice_candidate', data, { candidate: data?.candidate }));
        // Mute / camera on-off, so the other side can show it
        socket.on('call_media_state', (data) => relayToPeer('call_media_state', data, { muted: !!data?.muted, cameraOff: !!data?.cameraOff }));


        // ==================== DISCONNECT ====================

        socket.on('disconnect', () => {
            console.log(`Socket disconnected: ${socket.id} (User: ${userId})`);

            // Remove this socket from the user's set
            const sockets = userSockets.get(userId);
            if (sockets) {
                sockets.delete(socket.id);

                // If it was the last socket for this user
                if (sockets.size === 0) {
                    userSockets.delete(userId);

                    // Update user offline status
                    updateUserOnlineStatus(userId, false);

                    // In a call? Give them CALL_DROP_GRACE_MS to reconnect, then end it
                    const callId = userCall.get(userId);
                    if (callId && activeCalls.has(callId) && !dropTimers.has(userId)) {
                        dropTimers.set(userId, setTimeout(() => {
                            dropTimers.delete(userId);
                            if (!userSockets.has(userId)) endDroppedCall(io, callId, userId);
                        }, CALL_DROP_GRACE_MS));
                    }
                    // Notify others
                    socket.broadcast.emit('user_offline', { userId });
                    console.log(`User totally offline: ${userId}`);
                }
            }

            socketUsers.delete(socket.id);
        });
    });
};

/**
 * Update user online status in database
 */
const updateUserOnlineStatus = async (userId, isOnline) => {
    try {
        const updateData = { isCurrentlyOnline: isOnline };
        if (isOnline) {
            updateData.lastActive = new Date();
        }
        await User.findByIdAndUpdate(userId, updateData);
    } catch (error) {
        console.error('Update online status error:', error);
    }
};

/**
 * Get any active socket ID for a user (useful for single-target fallbacks)
 */
const getUserSocketId = (userId) => {
    const sockets = userSockets.get(userId);
    if (sockets && sockets.size > 0) {
        return Array.from(sockets)[0];
    }
    return null;
};

/**
 * Check if user is online
 */
const isUserOnline = (userId) => {
    return userSockets.has(userId) && userSockets.get(userId).size > 0;
};

module.exports = {
    initializeSocketHandlers,
    declineCallFromNotification,
    getUserSocketId,
    isUserOnline,
};
