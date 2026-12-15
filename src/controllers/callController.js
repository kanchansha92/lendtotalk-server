const CallSession = require('../models/CallSession');
const Conversation = require('../models/Conversation');
const User = require('../models/User');
const ConnectionRequest = require('../models/ConnectionRequest');
const crypto = require('crypto');
const { isBlockedBetween } = require('../utils/blocks');

/**
 * Helper function to check if two users are connected
 */
const areUsersConnected = async (userId1, userId2) => {
    const connection = await ConnectionRequest.findOne({
        $or: [
            { sender: userId1, receiver: userId2, status: 'accepted' },
            { sender: userId2, receiver: userId1, status: 'accepted' }
        ]
    });
    return !!connection;
};

/**
 * Initiate a call
 */
exports.initiateCall = async (req, res) => {
    try {
        const userId = req.user._id;
        const { receiverId, callType } = req.body;

        // Validate call type
        if (!['audio', 'video'].includes(callType)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid call type. Must be "audio" or "video"',
            });
        }

        // Validate receiver exists
        const receiver = await User.findById(receiverId);
        if (!receiver) {
            return res.status(404).json({
                success: false,
                message: 'User not found',
            });
        }

        // Check if receiver is the same as caller
        if (userId.toString() === receiverId) {
            return res.status(400).json({
                success: false,
                message: 'Cannot call yourself',
            });
        }

        // Check if users are connected
        const isConnected = await areUsersConnected(userId, receiverId);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You need to be connected with this person to call them.',
            });
        }

        // No calls when either person has blocked the other
        if (await isBlockedBetween(userId, receiverId)) {
            return res.status(403).json({
                success: false,
                message: "You can't call this person.",
            });
        }

        // Find or create conversation
        const conversation = await Conversation.findOrCreate([userId, receiverId]);

        // Generate unique call ID
        const callId = crypto.randomUUID();

        // Create call session
        const callSession = await CallSession.create({
            callId,
            caller: userId,
            receiver: receiverId,
            callType,
            status: 'initiated',
            conversationId: conversation._id,
        });

        // Populate caller and receiver details
        await callSession.populate('caller', 'name profilePicture');
        await callSession.populate('receiver', 'name profilePicture');

        res.status(201).json({
            success: true,
            callSession,
        });
    } catch (error) {
        console.error('Initiate call error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to initiate call',
        });
    }
};

/**
 * Get call history
 */
exports.getCallHistory = async (req, res) => {
    try {
        const userId = req.user._id;
        const { page = 1, limit = 50, withUser } = req.query;

        // All my calls, or (with ?withUser=<id>) only the calls between me and that person
        const filter = withUser && require('mongoose').isValidObjectId(withUser)
            ? { $or: [{ caller: userId, receiver: withUser }, { caller: withUser, receiver: userId }] }
            : { $or: [{ caller: userId }, { receiver: userId }] };

        const callHistory = await CallSession.find(filter)
            .populate('caller', 'name profilePicture')
            .populate('receiver', 'name profilePicture')
            .sort({ createdAt: -1 })
            .limit(limit * 1)
            .skip((page - 1) * limit);

        const totalCalls = await CallSession.countDocuments(filter);

        res.json({
            success: true,
            callHistory,
            pagination: {
                currentPage: page,
                totalPages: Math.ceil(totalCalls / limit),
                totalCalls,
            },
        });
    } catch (error) {
        console.error('Get call history error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch call history',
        });
    }
};

/**
 * End a call
 */
exports.endCall = async (req, res) => {
    try {
        const userId = req.user._id;
        const { callId } = req.params;
        const { endReason = 'completed' } = req.body;

        const callSession = await CallSession.findOne({
            callId,
            $or: [{ caller: userId }, { receiver: userId }],
        });

        if (!callSession) {
            return res.status(404).json({
                success: false,
                message: 'Call session not found',
            });
        }

        // Determine who ended the call
        const actualEndReason = userId.toString() === callSession.caller.toString()
            ? 'caller_ended'
            : 'receiver_ended';

        await callSession.end(endReason || actualEndReason);

        res.json({
            success: true,
            callSession,
        });
    } catch (error) {
        console.error('End call error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to end call',
        });
    }
};

/**
 * Accept a call
 */
exports.acceptCall = async (req, res) => {
    try {
        const userId = req.user._id;
        const { callId } = req.params;

        const callSession = await CallSession.findOne({
            callId,
            receiver: userId,
        });

        if (!callSession) {
            return res.status(404).json({
                success: false,
                message: 'Call session not found',
            });
        }

        if (callSession.status !== 'initiated' && callSession.status !== 'ringing') {
            return res.status(400).json({
                success: false,
                message: 'Call cannot be accepted in current state',
            });
        }

        await callSession.answer();

        res.json({
            success: true,
            callSession,
        });
    } catch (error) {
        console.error('Accept call error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to accept call',
        });
    }
};

/**
 * Reject a call
 */
exports.rejectCall = async (req, res) => {
    try {
        const userId = req.user._id;
        const { callId } = req.params;

        const callSession = await CallSession.findOne({
            callId,
            receiver: userId,
        });

        if (!callSession) {
            return res.status(404).json({
                success: false,
                message: 'Call session not found',
            });
        }

        await callSession.reject();

        res.json({
            success: true,
            callSession,
        });
    } catch (error) {
        console.error('Reject call error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to reject call',
        });
    }
};

/**
 * ICE servers for WebRTC (the app asks for these at the start of every call).
 *
 * STUN alone often isn't enough: calls between mobile data and Wi-Fi, or across Indian
 * mobile carriers (which share public IP addresses), need a TURN relay or they connect with
 * no sound / video. Two ways to add one, set in .env / Render (never in the app):
 *
 *  1. Cloudflare TURN (recommended; first 1,000 GB a month free):
 *       CLOUDFLARE_TURN_KEY_ID      the TURN key's ID   (Cloudflare dashboard > Realtime > TURN Server)
 *       CLOUDFLARE_TURN_API_TOKEN   the TURN key's API token
 *     The server asks Cloudflare for a short-lived login for each call, so no permanent
 *     TURN password is ever sent to phones.
 *
 *  2. Any other TURN server with a fixed login:
 *       TURN_URL (comma separated allowed), TURN_USERNAME, TURN_CREDENTIAL
 */
const axios = require('axios');

const TURN_LOGIN_TTL_SECONDS = 24 * 60 * 60; // far longer than any call; Cloudflare allows up to 48 h
const CLOUDFLARE_TIMEOUT_MS = 4000;
let warnedNoTurn = false;

const cloudflareIceServers = async () => {
    const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
    const token = process.env.CLOUDFLARE_TURN_API_TOKEN;
    if (!keyId || !token) return [];
    try {
        const { data } = await axios.post(
            `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
            { ttl: TURN_LOGIN_TTL_SECONDS },
            {
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                timeout: CLOUDFLARE_TIMEOUT_MS,
            }
        );
        const list = Array.isArray(data && data.iceServers) ? data.iceServers : (data && data.iceServers ? [data.iceServers] : []);
        return list
            .map((s) => ({
                ...s,
                // Port 53 addresses are known to time out on many networks: leave them out
                urls: [].concat(s.urls || []).filter((u) => typeof u === 'string' && !/:53(\?|$)/.test(u)),
            }))
            .filter((s) => s.urls.length);
    } catch (error) {
        // Never log the token; the call still works on the other servers when possible
        const status = error && error.response ? error.response.status : null;
        console.error(`Cloudflare TURN unavailable (${status || (error && error.code) || 'error'}) - using the other servers`);
        return [];
    }
};

exports.getIceServers = async (req, res) => {
    const iceServers = [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ];

    iceServers.push(...(await cloudflareIceServers()));

    if (process.env.TURN_URL) {
        iceServers.push({
            urls: process.env.TURN_URL.split(',').map(s => s.trim()).filter(Boolean),
            username: process.env.TURN_USERNAME || undefined,
            credential: process.env.TURN_CREDENTIAL || undefined,
        });
    }

    const hasTurn = iceServers.some((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u)));
    if (!hasTurn && !warnedNoTurn) {
        warnedNoTurn = true;
        console.warn('No TURN server is set up: calls between different networks (e.g. mobile data and Wi-Fi) may connect without sound or video. See getIceServers in callController.js.');
    }

    res.json({ success: true, iceServers });
};

/**
 * Decline a ringing call from Android's full-screen call screen while the app is closed.
 * No login token: the push for this call carried a one-time "decline pass" that only works
 * for this call and the person being called, and expires soon after the ringing stops.
 */
exports.declineFromNotification = async (req, res) => {
    try {
        const { callId } = req.params;
        const pass = req.body && req.body.pass;
        if (!callId || typeof pass !== 'string') {
            return res.status(400).json({ success: false, message: 'Missing decline pass' });
        }
        const { declineCallFromNotification } = require('../utils/socketHandler');
        const result = await declineCallFromNotification(String(callId), pass);
        return res.status(result.status).json({ success: result.ok });
    } catch (error) {
        console.error('Decline from notification error:', error.message);
        return res.status(500).json({ success: false });
    }
};
