
// exports.searchUnified = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { query } = req.query;

//         if (!query || query.trim().length === 0) {
//             return res.json({ success: true, users: [], messages: [] });
//         }

//         const regex = new RegExp(query, 'i');

//         // 1. Search Connections (Users)
//         // Find accepted connections first
//         const connections = await ConnectionRequest.find({
//             $or: [
//                 { sender: userId, status: 'accepted' },
//                 { receiver: userId, status: 'accepted' }
//             ]
//         });

//         const friendIds = connections.map(c =>
//             c.sender.toString() === userId.toString() ? c.receiver : c.sender
//         );

//         // Search Users among friends
//         const matchedUsers = await User.find({
//             _id: { $in: friendIds },
//             name: { $regex: regex }
//         }).select('name profilePicture city state bio isCurrentlyOnline');


//         // 2. Search Messages
//         // Find conversations I am part of
//         const conversations = await Conversation.find({
//             participants: userId,
//             isDeleted: false
//         }).select('_id');

//         const conversationIds = conversations.map(c => c._id);

//         // Search messages in my conversations
//         const matchedMessages = await Message.find({
//             conversationId: { $in: conversationIds },
//             messageType: 'text',
//             content: { $regex: regex },
//             isDeleted: false
//         })
//             .populate('sender', 'name profilePicture')
//             .populate({
//                 path: 'conversationId',
//                 select: 'participants',
//                 populate: { path: 'participants', select: 'name profilePicture' }
//             })
//             .sort({ createdAt: -1 })
//             .limit(20);

//         // Format messages to include context (who it was with)
//         const formattedMessages = matchedMessages.map(msg => {
//             const conversation = msg.conversationId;
//             let otherParticipant = null;
//             if (conversation && conversation.participants) {
//                 otherParticipant = conversation.participants.find(
//                     p => p._id.toString() !== userId.toString()
//                 );
//             }

//             return {
//                 _id: msg._id,
//                 content: msg.content,
//                 createdAt: msg.createdAt,
//                 sender: msg.sender,
//                 conversationId: conversation?._id,
//                 otherParticipant: otherParticipant ? {
//                     _id: otherParticipant._id,
//                     name: otherParticipant.name,
//                     profilePicture: otherParticipant.profilePicture
//                 } : null
//             };
//         });

//         res.json({
//             success: true,
//             users: matchedUsers,
//             messages: formattedMessages
//         });

//     } catch (error) {
//         console.error('Unified search error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to search'
//         });
//     }
// };


// const Conversation = require('../models/Conversation');
// const Message = require('../models/Message');
// const User = require('../models/User');
// const ConnectionRequest = require('../models/ConnectionRequest');
// const cloudinary = require('../config/cloudinary');
// const streamifier = require('streamifier');

// /**
//  * Helper function to check if two users are connected
//  */
// const areUsersConnected = async (userId1, userId2) => {
//     const connection = await ConnectionRequest.findOne({
//         $or: [
//             { sender: userId1, receiver: userId2, status: 'accepted' },
//             { sender: userId2, receiver: userId1, status: 'accepted' }
//         ]
//     });
//     return !!connection;
// };

// /**
//  * Helper function to check if either user has blocked the other
//  */
// const isBlocked = async (userId1, userId2) => {
//     const user1 = await User.findById(userId1).select('blockedUsers');
//     const user2 = await User.findById(userId2).select('blockedUsers');

//     if (!user1 || !user2) return false;

//     const user1Blocked2 = user1.blockedUsers.some(id => id.toString() === userId2.toString());
//     const user2Blocked1 = user2.blockedUsers.some(id => id.toString() === userId1.toString());

//     return user1Blocked2 || user2Blocked1;
// };

// /**
//  * Get all conversations for the logged-in user
//  */
// exports.getConversations = async (req, res) => {
//     try {
//         const userId = req.user._id;

//         const conversations = await Conversation.find({
//             participants: userId,
//             isDeleted: false,
//         })
//             .populate('participants', 'name profilePicture isCurrentlyOnline lastActive subscription')
//             .populate('lastMessage')
//             .sort({ lastMessageAt: -1 });

//         let totalUnreadCount = 0;
//         const formattedConversations = conversations.map((conv) => {
//             const otherParticipant = conv.participants.find(
//                 (p) => p._id.toString() !== userId.toString()
//             );

//             const unread = conv.unreadCount.get(userId.toString()) || 0;
//             totalUnreadCount += unread;

//             return {
//                 _id: conv._id,
//                 participant: otherParticipant,
//                 lastMessage: conv.lastMessage,
//                 lastMessageAt: conv.lastMessageAt,
//                 unreadCount: unread,
//                 isMuted: conv.mutedBy.some(id => id.toString() === userId.toString()),
//                 isArchived: conv.archivedBy.some(id => id.toString() === userId.toString()),
//             };
//         });

//         res.json({
//             success: true,
//             conversations: formattedConversations,
//             totalUnreadCount,
//         });
//     } catch (error) {
//         console.error('Get conversations error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to fetch conversations',
//         });
//     }
// };

// /**
//  * Get or create a conversation with a specific user
//  */
// exports.getOrCreateConversation = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { participantId } = req.params;

//         const participant = await User.findById(participantId);
//         if (!participant) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'User not found',
//             });
//         }

//         const isConnected = await areUsersConnected(userId, participantId);
//         if (!isConnected) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'You must be connected with this user to start a conversation',
//                 needsConnection: true,
//             });
//         }

//         // Create or find conversation (history is accessible even if blocked)
//         const conversation = await Conversation.findOrCreate([userId, participantId]);
//         await conversation.populate('participants', 'name profilePicture isCurrentlyOnline lastActive subscription');

//         res.json({
//             success: true,
//             conversation,
//         });
//     } catch (error) {
//         console.error('Get/create conversation error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to get conversation',
//         });
//     }
// };

// /**
//  * Get messages for a specific conversation
//  */
// exports.getMessages = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;
//         const { page = 1, limit = 50 } = req.query;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'Conversation not found',
//             });
//         }

//         // Get user's clearedAt timestamp for this conversation
//         const clearedAt = conversation.clearedAt?.get(userId.toString());

//         const query = {
//             conversationId,
//             isDeleted: false,
//         };

//         if (clearedAt) {
//             query.createdAt = { $gt: clearedAt };
//         }

//         const messages = await Message.find(query)
//             .populate('sender', 'name profilePicture')
//             .populate('replyTo')
//             .sort({ createdAt: -1 })
//             .limit(limit * 1)
//             .skip((page - 1) * limit);

//         const totalMessages = await Message.countDocuments(query);

//         res.json({
//             success: true,
//             messages: messages.reverse(),
//             pagination: {
//                 currentPage: page,
//                 totalPages: Math.ceil(totalMessages / limit),
//                 totalMessages,
//             },
//         });
//     } catch (error) {
//         console.error('Get messages error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to fetch messages',
//         });
//     }
// };

// /**
//  * Send a text message
//  */
// exports.sendTextMessage = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId, content, replyTo, iv, isEncrypted } = req.body;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         const otherParticipant = conversation.participants.find(
//             (p) => p.toString() !== userId.toString()
//         );

//         const isConnected = await areUsersConnected(userId, otherParticipant);
//         if (!isConnected) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'You are no longer connected with this user',
//                 needsConnection: true,
//             });
//         }

//         const blocked = await isBlocked(userId, otherParticipant);
//         if (blocked) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'This message could not be sent because one of you has blocked the other',
//             });
//         }

//         const message = await Message.create({
//             conversationId,
//             sender: userId,
//             messageType: 'text',
//             content,
//             replyTo: replyTo || null,
//             iv: iv || null,
//             isEncrypted: isEncrypted || false,
//         });

//         await conversation.updateLastMessage(message._id);
//         await conversation.incrementUnread(otherParticipant);

//         await message.populate('sender', 'name profilePicture');
//         if (replyTo) await message.populate('replyTo');

//         res.status(201).json({ success: true, message });
//     } catch (error) {
//         console.error('Send text message error:', error);
//         res.status(500).json({ success: false, message: 'Failed to send message' });
//     }
// };

// /**
//  * Send an image message
//  */
// exports.sendImageMessage = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId, replyTo, content } = req.body;

//         if (!req.file) {
//             return res.status(400).json({ success: false, message: 'No image file provided' });
//         }

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         const otherParticipant = conversation.participants.find(
//             (p) => p.toString() !== userId.toString()
//         );

//         const isConnected = await areUsersConnected(userId, otherParticipant);
//         if (!isConnected) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'You are no longer connected with this user',
//                 needsConnection: true,
//             });
//         }

//         const uploadPromise = new Promise((resolve, reject) => {
//             const uploadStream = cloudinary.uploader.upload_stream(
//                 { folder: 'chat_images', resource_type: 'image' },
//                 (error, result) => {
//                     if (error) reject(error);
//                     else resolve(result);
//                 }
//             );
//             streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
//         });

//         const uploadResult = await uploadPromise;

//         // const message = await Message.create({
//         //     conversationId,
//         //     sender: userId,
//         //     messageType: 'image',
//         //     fileUrl: uploadResult.secure_url,
//         //     fileName: req.file.originalname,
//         //     fileSize: req.file.size,
//         //     mimeType: req.file.mimetype,
//         //     cloudinaryPublicId: uploadResult.public_id,
//         //     replyTo: replyTo || null,
//         // });

//         const message = await Message.create({
//             conversationId,
//             sender: userId,
//             messageType: 'image',
//             fileUrl: uploadResult.secure_url,
//             fileName: req.file.originalname,
//             fileSize: uploadResult.bytes, // 🔥 BEST SOURCE
//             mimeType: req.file.mimetype,
//             cloudinaryPublicId: uploadResult.public_id,
//             replyTo: replyTo || null,
//             content: content || null,
//         });


//         await conversation.updateLastMessage(message._id);
//         await conversation.incrementUnread(otherParticipant);
//         await message.populate('sender', 'name profilePicture');

//         res.status(201).json({ success: true, message });
//     } catch (error) {
//         console.error('Send image message error:', error);
//         res.status(500).json({ success: false, message: 'Failed to send image' });
//     }
// };

// /**
//  * Send a file message
//  */
// exports.sendFileMessage = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId, replyTo } = req.body;

//         if (!req.file) {
//             return res.status(400).json({ success: false, message: 'No file provided' });
//         }

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         const otherParticipant = conversation.participants.find(
//             (p) => p.toString() !== userId.toString()
//         );

//         const isConnected = await areUsersConnected(userId, otherParticipant);
//         if (!isConnected) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'You are no longer connected with this user',
//                 needsConnection: true,
//             });
//         }

//         const uploadPromise = new Promise((resolve, reject) => {
//             const uploadStream = cloudinary.uploader.upload_stream(
//                 { folder: 'chat_files', resource_type: 'raw' },
//                 (error, result) => {
//                     if (error) reject(error);
//                     else resolve(result);
//                 }
//             );
//             streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
//         });

//         const uploadResult = await uploadPromise;

//         const message = await Message.create({
//             conversationId,
//             sender: userId,
//             messageType: 'file',
//             fileUrl: uploadResult.secure_url,
//             fileName: req.file.originalname,
//             fileSize: req.file.size,
//             mimeType: req.file.mimetype,
//             cloudinaryPublicId: uploadResult.public_id,
//             replyTo: replyTo || null,
//         });

//         await conversation.updateLastMessage(message._id);
//         await conversation.incrementUnread(otherParticipant);
//         await message.populate('sender', 'name profilePicture');

//         res.status(201).json({ success: true, message });
//     } catch (error) {
//         console.error('Send file message error:', error);
//         res.status(500).json({ success: false, message: 'Failed to send file' });
//     }
// };

// /**
//  * Send an audio/voice message
//  */
// exports.sendAudioMessage = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId, replyTo } = req.body;

//         if (!req.file) {
//             return res.status(400).json({ success: false, message: 'No audio file provided' });
//         }

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         }).populate('participants', 'subscription');

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         const sender = await User.findById(userId);
//         const otherParticipantId = conversation.participants.find(
//             (p) => p._id.toString() !== userId.toString()
//         );
//         const receiver = await User.findById(otherParticipantId);

//         // ✅ VIP Logic: Both must be VIP
//         const isSenderVip = sender.subscription?.type === 'vip';
//         const isReceiverVip = receiver.subscription?.type === 'vip';

//         if (!isSenderVip) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'Voice notes are a VIP feature. Please upgrade to VIP to send voice notes.',
//             });
//         }

//         if (!isReceiverVip) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'The receiver must also be a VIP member to receive voice notes.',
//             });
//         }

//         const isConnected = await areUsersConnected(userId, otherParticipantId);
//         if (!isConnected) {
//             return res.status(403).json({
//                 success: false,
//                 message: 'You are no longer connected with this user',
//                 needsConnection: true,
//             });
//         }

//         // Upload to Cloudinary
//         const uploadPromise = new Promise((resolve, reject) => {
//             const uploadStream = cloudinary.uploader.upload_stream(
//                 { folder: 'chat_audio', resource_type: 'video' },
//                 (error, result) => {
//                     if (error) reject(error);
//                     else resolve(result);
//                 }
//             );
//             streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
//         });

//         const uploadResult = await uploadPromise;

//         const message = await Message.create({
//             conversationId,
//             sender: userId,
//             messageType: 'audio',
//             fileUrl: uploadResult.secure_url,
//             fileName: 'voice_note.m4a',
//             fileSize: req.file.size,
//             mimeType: req.file.mimetype,
//             cloudinaryPublicId: uploadResult.public_id,
//             replyTo: replyTo || null,
//         });

//         await conversation.updateLastMessage(message._id);
//         await conversation.incrementUnread(otherParticipantId);
//         await message.populate('sender', 'name profilePicture');

//         res.status(201).json({ success: true, message });
//     } catch (error) {
//         console.error('Send audio message error:', error);
//         res.status(500).json({ success: false, message: 'Failed to send voice note' });
//     }
// };

// /**
//  * Mark messages as read
//  */
// exports.markMessagesAsRead = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId, participantId } = req.body;

//         let targetConversationId = conversationId;

//         if (!targetConversationId && participantId) {
//             // Find conversation by participants
//             const conversation = await Conversation.findOne({
//                 participants: { $all: [userId, participantId] },
//                 isDeleted: false
//             });

//             if (conversation) {
//                 targetConversationId = conversation._id;
//             }
//         }

//         if (!targetConversationId) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         // Validate conversation access
//         const conversation = await Conversation.findOne({
//             _id: targetConversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         // Mark all unread messages as read
//         await Message.updateMany(
//             {
//                 conversationId: targetConversationId,
//                 sender: { $ne: userId },
//                 status: { $ne: 'read' },
//             },
//             {
//                 $set: { status: 'read' },
//                 $push: {
//                     readBy: {
//                         userId,
//                         readAt: new Date(),
//                     },
//                 },
//             }
//         );

//         // Reset unread count
//         await conversation.resetUnread(userId);

//         res.json({ success: true, message: 'Messages marked as read' });
//     } catch (error) {
//         console.error('Mark messages as read error:', error);
//         res.status(500).json({ success: false, message: 'Failed to mark messages as read' });
//     }
// };


// /**
//  * Delete a message (soft delete)
//  */
// exports.deleteMessage = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { messageId } = req.params;

//         const message = await Message.findOne({
//             _id: messageId,
//             sender: userId,
//         });

//         if (!message) {
//             return res.status(404).json({ success: false, message: 'Message not found' });
//         }

//         await message.softDelete(userId);

//         res.json({ success: true, message: 'Message deleted' });
//     } catch (error) {
//         console.error('Delete message error:', error);
//         res.status(500).json({ success: false, message: 'Failed to delete message' });
//     }
// };

// /**
//  * Search messages in a conversation
//  */
// exports.searchMessages = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;
//         const { query } = req.query;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         const messages = await Message.find({
//             conversationId,
//             messageType: 'text',
//             content: { $regex: query, $options: 'i' },
//             isDeleted: false,
//         })
//             .populate('sender', 'name profilePicture')
//             .sort({ createdAt: -1 })
//             .limit(50);

//         res.json({ success: true, messages });
//     } catch (error) {
//         console.error('Search messages error:', error);
//         res.status(500).json({ success: false, message: 'Failed to search messages' });
//     }
// };

// /**
//  * Delete multiple messages (bulk soft delete)
//  */
// exports.deleteMessagesBulk = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { messageIds } = req.body;

//         if (!messageIds || !Array.isArray(messageIds) || messageIds.length === 0) {
//             return res.status(400).json({ success: false, message: 'No message IDs provided' });
//         }

//         // Only allow deleting messages sent by the user
//         const result = await Message.updateMany(
//             {
//                 _id: { $in: messageIds },
//                 sender: userId,
//             },
//             {
//                 $set: {
//                     isDeleted: true,
//                     deletedAt: new Date(),
//                     deletedBy: userId,
//                 },
//             }
//         );

//         res.json({
//             success: true,
//             message: `${result.modifiedCount} messages deleted`,
//             deletedCount: result.modifiedCount,
//         });
//     } catch (error) {
//         console.error('Bulk delete messages error:', error);
//         res.status(500).json({ success: false, message: 'Failed to delete messages' });
//     }
// };

// /**
//  * Clear all messages in a conversation (soft delete)
//  */
// // exports.clearMessages = async (req, res) => {
// //     try {
// //         const userId = req.user._id;
// //         const { conversationId } = req.params;

// //         // Validate conversation access
// //         const conversation = await Conversation.findOne({
// //             _id: conversationId,
// //             participants: userId,
// //         });

// //         if (!conversation) {
// //             return res.status(404).json({ success: false, message: 'Conversation not found' });
// //         }

// //         // Set the clearedAt timestamp for the current user
// //         if (!conversation.clearedAt) {
// //             conversation.clearedAt = new Map();
// //         }
// //         conversation.clearedAt.set(userId.toString(), new Date());
// //         await conversation.save();

// //         res.json({
// //             success: true,
// //             message: 'Chat history cleared for you',
// //         });
// //     } catch (error) {
// //         console.error('Clear messages error:', error);
// //         res.status(500).json({ success: false, message: 'Failed to clear chat history' });
// //     }
// // };



// exports.clearMessages = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;

//         // Validate conversation access
//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'Conversation not found'
//             });
//         }

//         // Set the clearedAt timestamp for the current user
//         if (!conversation.clearedAt) {
//             conversation.clearedAt = new Map();
//         }
//         conversation.clearedAt.set(userId.toString(), new Date());

//         // Mark as modified to ensure Mongoose saves the Map
//         conversation.markModified('clearedAt');

//         await conversation.save();

//         res.json({
//             success: true,
//             message: 'Chat history cleared for you',
//         });
//     } catch (error) {
//         console.error('Clear messages error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to clear chat history'
//         });
//     }
// };

// /**
//  * Archive a conversation for the current user
//  */
// exports.archiveConversation = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         // Add user to archivedBy if not already there
//         if (!conversation.archivedBy.includes(userId)) {
//             conversation.archivedBy.push(userId);
//             await conversation.save();
//         }

//         res.json({ success: true, message: 'Conversation archived' });
//     } catch (error) {
//         console.error('Archive conversation error:', error);
//         res.status(500).json({ success: false, message: 'Failed to archive conversation' });
//     }
// };

// /**
//  * Unarchive a conversation for the current user
//  */
// exports.unarchiveConversation = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({ success: false, message: 'Conversation not found' });
//         }

//         // Remove user from archivedBy
//         conversation.archivedBy = conversation.archivedBy.filter(
//             (id) => id.toString() !== userId.toString()
//         );
//         await conversation.save();

//         res.json({ success: true, message: 'Conversation unarchived' });
//     } catch (error) {
//         console.error('Unarchive conversation error:', error);
//         res.status(500).json({ success: false, message: 'Failed to unarchive conversation' });
//     }
// };

// /**
//  * Get all media (images and files) for a conversation
//  */
// exports.getConversationMedia = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;

//         // Verify user is part of conversation
//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'Conversation not found',
//             });
//         }

//         // Fetch messages of type image or file
//         const mediaMessages = await Message.find({
//             conversationId,
//             messageType: { $in: ['image', 'file'] },
//             isDeleted: false,
//         })
//             .populate('sender', 'name profilePicture')
//             .sort({ createdAt: -1 });

//         // Separate into images and documents
//         const images = mediaMessages.filter(msg => msg.messageType === 'image');
//         const documents = mediaMessages.filter(msg => msg.messageType === 'file');

//         res.json({
//             success: true,
//             images,
//             documents,
//         });
//     } catch (error) {
//         console.error('Get conversation media error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to fetch conversation media',
//         });
//     }
// };

// /**
//  * Update user's E2EE public key
//  */
// exports.updatePublicKey = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { publicKey } = req.body;

//         if (!publicKey) {
//             return res.status(400).json({
//                 success: false,
//                 message: 'Public key is required',
//             });
//         }

//         await User.findByIdAndUpdate(userId, { publicKey });

//         res.json({
//             success: true,
//             message: 'Public key updated successfully',
//         });
//     } catch (error) {
//         console.error('Update public key error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to update public key',
//         });
//     }
// };

// /**
//  * Get encrypted symmetric keys for a conversation
//  */
// exports.getConversationKeys = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'Conversation not found',
//             });
//         }

//         const userKey = conversation.encryptedSymmetricKeys.find(
//             (k) => k.userId.toString() === userId.toString()
//         );

//         res.json({
//             success: true,
//             encryptedKey: userKey ? userKey.encryptedKey : null,
//         });
//     } catch (error) {
//         console.error('Get conversation keys error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to fetch conversation keys',
//         });
//     }
// };

// /**
//  * Update/Set encrypted symmetric keys for a conversation
//  */
// exports.updateConversationKeys = async (req, res) => {
//     try {
//         const userId = req.user._id;
//         const { conversationId } = req.params;
//         const { keys } = req.body; // Array of { userId, encryptedKey }

//         if (!Array.isArray(keys) || keys.length === 0) {
//             return res.status(400).json({
//                 success: false,
//                 message: 'Keys array is required',
//             });
//         }

//         const conversation = await Conversation.findOne({
//             _id: conversationId,
//             participants: userId,
//         });

//         if (!conversation) {
//             return res.status(404).json({
//                 success: false,
//                 message: 'Conversation not found',
//             });
//         }

//         // Update or add keys
//         keys.forEach((newKey) => {
//             const index = conversation.encryptedSymmetricKeys.findIndex(
//                 (k) => k.userId.toString() === newKey.userId.toString()
//             );

//             if (index !== -1) {
//                 conversation.encryptedSymmetricKeys[index].encryptedKey = newKey.encryptedKey;
//             } else {
//                 conversation.encryptedSymmetricKeys.push(newKey);
//             }
//         });

//         await conversation.save();

//         res.json({
//             success: true,
//             message: 'Conversation keys updated successfully',
//         });
//     } catch (error) {
//         console.error('Update conversation keys error:', error);
//         res.status(500).json({
//             success: false,
//             message: 'Failed to update conversation keys',
//         });
//     }
// };

// /**
//  * Proxy download a file from Cloudinary through the backend.
//  * This solves 401 errors caused by Cloudinary access restrictions on direct downloads.
//  */
// exports.downloadProxy = async (req, res) => {
//     try {
//         const { url } = req.query;

//         if (!url) {
//             return res.status(400).json({ success: false, message: 'Missing url parameter' });
//         }

//         // Security: Only allow Cloudinary URLs to prevent open proxy abuse
//         const allowedHosts = ['res.cloudinary.com', 'cloudinary.com'];
//         let parsedUrl;
//         try {
//             parsedUrl = new URL(url);
//         } catch {
//             return res.status(400).json({ success: false, message: 'Invalid URL' });
//         }

//         const isAllowed = allowedHosts.some((host) => parsedUrl.hostname.endsWith(host));
//         if (!isAllowed) {
//             return res.status(403).json({ success: false, message: 'URL not allowed' });
//         }

//         console.log('Proxying download for:', url);

//         // Use the built-in https module to fetch the file
//         const https = require('https');
//         const http = require('http');
//         const protocol = parsedUrl.protocol === 'https:' ? https : http;

//         protocol.get(url, (cloudinaryRes) => {
//             if (cloudinaryRes.statusCode !== 200) {
//                 console.error('Cloudinary returned:', cloudinaryRes.statusCode, 'for', url);
//                 res.status(cloudinaryRes.statusCode).json({
//                     success: false,
//                     message: `Cloudinary returned ${cloudinaryRes.statusCode}`,
//                 });
//                 cloudinaryRes.resume(); // discard response body
//                 return;
//             }

//             // Forward content-type header
//             const contentType = cloudinaryRes.headers['content-type'] || 'application/octet-stream';
//             res.setHeader('Content-Type', contentType);

//             if (cloudinaryRes.headers['content-length']) {
//                 res.setHeader('Content-Length', cloudinaryRes.headers['content-length']);
//             }

//             // Extract filename from URL path
//             const urlPath = parsedUrl.pathname;
//             const filename = urlPath.split('/').pop() || 'download';
//             res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

//             // Stream directly — no buffering needed
//             cloudinaryRes.pipe(res);
//         }).on('error', (err) => {
//             console.error('Proxy fetch error:', err);
//             if (!res.headersSent) {
//                 res.status(500).json({ success: false, message: 'Failed to fetch file' });
//             }
//         });

//     } catch (error) {
//         console.error('Download proxy error:', error);
//         res.status(500).json({ success: false, message: 'Proxy error' });
//     }
// };















// controllers/chatController.js
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const User = require('../models/User');
const { planInfo, activePlan } = require('../utils/plan');
const ConnectionRequest = require('../models/ConnectionRequest');
const { searchRegex } = require('../utils/searchText');
const cloudinary = require('../config/cloudinary');
const streamifier = require('streamifier');
const { sendPushToUser } = require('../utils/push');
const { checkReplyTo, REPLY_NOT_IN_CHAT } = require('../utils/replyTo');

/**
 * 🔔 Realtime emit helper.
 * Emits a socket event to a single user. Best-effort — supports the two most
 * common socket.io setups and safely no-ops if neither is wired up:
 *   1. An online-users Map attached via app.set('onlineUsers', map) OR global.onlineUsers
 *      (mapping userId -> socket.id)
 *   2. Each socket joining a room named after its userId (socket.join(userId))
 * Requires io to be available via app.set('io', io) in your server setup.
 */
// Tell the other person in each chat which messages were deleted, so their screen updates at once
async function notifyMessagesDeleted(req, userId, messageIds) {
    try {
        const deleted = await Message.find({ _id: { $in: messageIds }, sender: userId, isDeleted: true })
            .select('_id conversationId');
        const byConversation = {};
        deleted.forEach((m) => {
            const cid = m.conversationId.toString();
            (byConversation[cid] = byConversation[cid] || []).push(m._id.toString());
        });
        for (const [cid, ids] of Object.entries(byConversation)) {
            const conv = await Conversation.findById(cid).select('participants');
            (conv?.participants || []).forEach((p) => {
                if (p.toString() !== userId.toString()) {
                    emitToUser(req, p, 'messages_deleted', { conversationId: cid, messageIds: ids });
                }
            });
        }
    } catch (e) {
        console.error('notifyMessagesDeleted error:', e);
    }
}

/** The newest message of a chat that hasn't been deleted, or null. */
function latestVisibleMessage(conversationId) {
    return Message.findOne({ conversationId, isDeleted: false }).sort({ createdAt: -1 });
}

/**
 * When a chat's latest message was deleted, show the newest remaining message in the Chats list
 * instead (or none). The chat keeps its place in the list. Only changed while the chat still points
 * at the deleted message, so a message that arrives at the same moment is never overwritten.
 */
async function refreshLastMessage(conversationIds) {
    const ids = [...new Set((conversationIds || []).map((id) => id && id.toString()).filter(Boolean))];
    for (const cid of ids) {
        try {
            const conv = await Conversation.findById(cid).select('lastMessage');
            if (!conv || !conv.lastMessage) continue;
            const current = await Message.findById(conv.lastMessage).select('isDeleted');
            if (current && !current.isDeleted) continue;
            const latest = await latestVisibleMessage(cid).select('_id');
            await Conversation.updateOne(
                { _id: cid, lastMessage: conv.lastMessage },
                { $set: { lastMessage: latest ? latest._id : null } }
            );
        } catch (e) {
            console.error('Refresh last message error:', e);
        }
    }
}

function emitToUser(req, userId, event, payload) {
    try {
        const io = req.app.get('io');
        if (!io || !userId) return;

        const uid = userId.toString();

        // Pattern 1: online-users map
        const onlineUsers = req.app.get('onlineUsers') || global.onlineUsers;
        const socketId = onlineUsers && typeof onlineUsers.get === 'function'
            ? onlineUsers.get(uid)
            : null;
        if (socketId) io.to(socketId).emit(event, payload);

        // Pattern 2: room named after the userId (works even without a map)
        io.to(uid).emit(event, payload);
    } catch (e) {
        console.error('emitToUser error:', e);
    }
}

/**
 * Unified Search — search both connections (users) and messages
 */
exports.searchUnified = async (req, res) => {
    try {
        const userId = req.user._id;
        // What was typed is matched as plain text (special characters are safe)
        const regex = searchRegex(req.query.query);

        if (!regex) {
            return res.json({ success: true, users: [], messages: [] });
        }

        // ?scope=people: only people (newer apps search message text on the phone, see
        // getSearchableMessages, because text messages are stored scrambled)
        const peopleOnly = req.query.scope === 'people';

        // 1. Search Connections (Users)
        const connections = await ConnectionRequest.find({
            $or: [
                { sender: userId, status: 'accepted' },
                { receiver: userId, status: 'accepted' }
            ]
        });

        const friendIds = connections.map(c =>
            c.sender.toString() === userId.toString() ? c.receiver : c.sender
        );

        const matchedUsers = await User.find({
            _id: { $in: friendIds },
            name: { $regex: regex }
        }).select('name profilePicture city state bio isCurrentlyOnline');

        if (peopleOnly) {
            return res.json({ success: true, users: matchedUsers, messages: [] });
        }

        // 2. Search Messages (older apps). Scrambled (encrypted) text can't be searched here:
        // matching it only returned random messages, so only plain-text messages are searched.
        const conversations = await Conversation.find({
            participants: userId,
            isDeleted: false
        }).select('_id');

        const conversationIds = conversations.map(c => c._id);

        const matchedMessages = await Message.find({
            conversationId: { $in: conversationIds },
            messageType: 'text',
            isEncrypted: { $ne: true },
            content: { $regex: regex },
            isDeleted: false
        })
            .populate('sender', 'name profilePicture')
            .populate({
                path: 'conversationId',
                select: 'participants',
                populate: { path: 'participants', select: 'name profilePicture' }
            })
            .sort({ createdAt: -1 })
            .limit(20);

        const formattedMessages = matchedMessages.map(msg => {
            const conversation = msg.conversationId;
            let otherParticipant = null;
            if (conversation && conversation.participants) {
                otherParticipant = conversation.participants.find(
                    p => p._id.toString() !== userId.toString()
                );
            }

            return {
                _id: msg._id,
                content: msg.content,
                createdAt: msg.createdAt,
                sender: msg.sender,
                conversationId: conversation?._id,
                otherParticipant: otherParticipant ? {
                    _id: otherParticipant._id,
                    name: otherParticipant.name,
                    profilePicture: otherParticipant.profilePicture
                } : null
            };
        });

        res.json({
            success: true,
            users: matchedUsers,
            messages: formattedMessages
        });

    } catch (error) {
        console.error('Unified search error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to search'
        });
    }
};

/**
 * Recent text messages from all my chats, for searching on the phone (GET /api/chat/search-index).
 * Text messages are stored scrambled, so the server can't search them; the app unscrambles these
 * with its chat keys and searches them itself. Deleted messages and messages from before I
 * cleared a chat are left out. ?limit= (default 1000, at most 2000), newest first.
 */
exports.getSearchableMessages = async (req, res) => {
    try {
        const userId = req.user._id;
        const me = userId.toString();
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 1000, 1), 2000);

        const conversations = await Conversation.find({ participants: userId, isDeleted: false })
            .select('participants clearedAt')
            .populate('participants', 'name profilePicture');
        if (!conversations.length) return res.json({ success: true, messages: [] });

        const byId = new Map(conversations.map((c) => [c._id.toString(), c]));
        const inMyChats = conversations.map((c) => {
            const cleared = c.clearedAt && typeof c.clearedAt.get === 'function' ? c.clearedAt.get(me) : null;
            return cleared ? { conversationId: c._id, createdAt: { $gt: cleared } } : { conversationId: c._id };
        });

        const found = await Message.find({
            $or: inMyChats,
            messageType: 'text',
            isDeleted: false,
            content: { $nin: [null, ''] },
        })
            .select('conversationId sender content iv isEncrypted createdAt')
            .populate('sender', 'name profilePicture')
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();

        const messages = found.map((m) => {
            const conv = byId.get(String(m.conversationId));
            const other = conv && conv.participants.find((p) => p && String(p._id) !== me);
            return {
                _id: m._id,
                messageType: 'text',
                content: m.content,
                iv: m.iv || null,
                isEncrypted: !!m.isEncrypted,
                createdAt: m.createdAt,
                sender: m.sender,
                conversationId: String(m.conversationId),
                otherParticipant: other ? { _id: other._id, name: other.name, profilePicture: other.profilePicture } : null,
            };
        });

        res.json({ success: true, messages });
    } catch (error) {
        console.error('Searchable messages error:', error);
        res.status(500).json({ success: false, message: 'Failed to load messages for search' });
    }
};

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
 * Helper function to check if either user has blocked the other
 */
const isBlocked = async (userId1, userId2) => {
    const user1 = await User.findById(userId1).select('blockedUsers');
    const user2 = await User.findById(userId2).select('blockedUsers');

    if (!user1 || !user2) return false;

    const user1Blocked2 = user1.blockedUsers.some(id => id.toString() === userId2.toString());
    const user2Blocked1 = user2.blockedUsers.some(id => id.toString() === userId1.toString());

    return user1Blocked2 || user2Blocked1;
};

/**
 * Save the Expo push token for the logged-in user
 */
exports.savePushToken = async (req, res) => {
    try {
        const userId = req.user._id;
        const { pushToken, platform } = req.body;

        if (!pushToken) {
            return res.status(400).json({ success: false, message: 'pushToken is required' });
        }

        await User.findByIdAndUpdate(userId, {
            pushToken,
            pushPlatform: platform || null,
        });

        res.json({ success: true, message: 'Push token saved' });
    } catch (error) {
        console.error('Save push token error:', error);
        res.status(500).json({ success: false, message: 'Failed to save push token' });
    }
};

/**
 * Get all conversations for the logged-in user
 */
exports.getConversations = async (req, res) => {
    try {
        const userId = req.user._id;

        const conversations = await Conversation.find({
            participants: userId,
            isDeleted: false,
        })
            .populate('participants', 'name profilePicture isCurrentlyOnline lastActive subscription')
            .populate('lastMessage')
            .sort({ lastMessageAt: -1 });

        // Never show a deleted message as the preview (covers chats deleted before this fix too)
        const previewFix = new Map();
        await Promise.all(conversations.map(async (conv) => {
            if (conv.lastMessage && conv.lastMessage.isDeleted) {
                const latest = await latestVisibleMessage(conv._id);
                previewFix.set(conv._id.toString(), latest || null);
                await Conversation.updateOne(
                    { _id: conv._id, lastMessage: conv.lastMessage._id },
                    { $set: { lastMessage: latest ? latest._id : null } }
                );
            }
        }));

        let totalUnreadCount = 0;
        const formattedConversations = conversations.map((conv) => {
            const otherParticipant = conv.participants.find(
                (p) => p._id.toString() !== userId.toString()
            );

            const unread = conv.unreadCount.get(userId.toString()) || 0;
            totalUnreadCount += unread;

            return {
                _id: conv._id,
                participant: otherParticipant,
                lastMessage: previewFix.has(conv._id.toString()) ? previewFix.get(conv._id.toString()) : conv.lastMessage,
                lastMessageAt: conv.lastMessageAt,
                unreadCount: unread,
                isMuted: conv.mutedBy.some(id => id.toString() === userId.toString()),
                isArchived: conv.archivedBy.some(id => id.toString() === userId.toString()),
            };
        });

        res.json({
            success: true,
            conversations: formattedConversations,
            totalUnreadCount,
        });
    } catch (error) {
        console.error('Get conversations error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch conversations',
        });
    }
};

/**
 * Get or create a conversation with a specific user
 */
exports.getOrCreateConversation = async (req, res) => {
    try {
        const userId = req.user._id;
        const { participantId } = req.params;

        const participant = await User.findById(participantId);
        if (!participant) {
            return res.status(404).json({
                success: false,
                message: 'User not found',
            });
        }

        const isConnected = await areUsersConnected(userId, participantId);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You need to be connected with this person to chat.',
                needsConnection: true,
            });
        }

        const conversation = await Conversation.findOrCreate([userId, participantId]);
        await conversation.populate('participants', 'name profilePicture isCurrentlyOnline lastActive subscription');

        res.json({
            success: true,
            conversation,
        });
    } catch (error) {
        console.error('Get/create conversation error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to get conversation',
        });
    }
};

/**
 * Get messages for a specific conversation
 */
exports.getMessages = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;
        const { page = 1, limit = 50 } = req.query;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found',
            });
        }

        const clearedAt = conversation.clearedAt?.get(userId.toString());

        const query = {
            conversationId,
            isDeleted: false,
        };

        if (clearedAt) {
            query.createdAt = { $gt: clearedAt };
        }

        const messages = await Message.find(query)
            .populate('sender', 'name profilePicture')
            // Only show a replied-to message from this same chat (older bad links show nothing)
            .populate({ path: 'replyTo', match: { conversationId } })
            .sort({ createdAt: -1 })
            .limit(limit * 1)
            .skip((page - 1) * limit);

        const totalMessages = await Message.countDocuments(query);

        res.json({
            success: true,
            messages: messages.reverse(),
            pagination: {
                currentPage: page,
                totalPages: Math.ceil(totalMessages / limit),
                totalMessages,
            },
        });
    } catch (error) {
        console.error('Get messages error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch messages',
        });
    }
};

/**
 * Send a text message
 */
exports.sendTextMessage = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId, content, replyTo, iv, isEncrypted } = req.body;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        // A reply must point at a message in this chat (never someone else's chat)
        const reply = await checkReplyTo(replyTo, conversation._id);
        if (!reply.ok) {
            return res.status(400).json({ success: false, message: REPLY_NOT_IN_CHAT });
        }

        const otherParticipant = conversation.participants.find(
            (p) => p.toString() !== userId.toString()
        );

        const isConnected = await areUsersConnected(userId, otherParticipant);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You\'re no longer connected with this person, so you can\'t send messages.',
                needsConnection: true,
            });
        }

        const blocked = await isBlocked(userId, otherParticipant);
        if (blocked) {
            return res.status(403).json({
                success: false,
                message: 'This message could not be sent because one of you has blocked the other',
            });
        }

        const message = await Message.create({
            conversationId,
            sender: userId,
            messageType: 'text',
            content,
            replyTo: reply.value,
            iv: iv || null,
            isEncrypted: isEncrypted || false,
        });

        await conversation.updateLastMessage(message._id);
        await conversation.incrementUnread(otherParticipant);

        await message.populate('sender', 'name profilePicture');
        if (reply.value) await message.populate('replyTo');

        // 🔔 Realtime delivery to the recipient (instant update + foreground notif)
        emitToUser(req, otherParticipant, 'new_message', message);

        // 🔔 Push notification (fires when recipient's app is backgrounded/closed)
        try {
            const recipient = await User.findById(otherParticipant).select('pushToken pushPlatform');
            await sendPushToUser(recipient, {
                title: message.sender?.name || 'New message',
                body: 'New message', // text is E2E-encrypted; server can't read it
                data: {
                    conversationId: conversationId.toString(),
                    participantId: userId.toString(),
                },
            });
        } catch (e) { console.error('notify error:', e); }

        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send text message error:', error);
        res.status(500).json({ success: false, message: 'Failed to send message' });
    }
};

/**
 * Send an image message
 */
exports.sendImageMessage = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId, replyTo, content } = req.body;

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No image file provided' });
        }

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        // A reply must point at a message in this chat (never someone else's chat)
        const reply = await checkReplyTo(replyTo, conversation._id);
        if (!reply.ok) {
            return res.status(400).json({ success: false, message: REPLY_NOT_IN_CHAT });
        }

        const otherParticipant = conversation.participants.find(
            (p) => p.toString() !== userId.toString()
        );

        const isConnected = await areUsersConnected(userId, otherParticipant);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You\'re no longer connected with this person, so you can\'t send messages.',
                needsConnection: true,
            });
        }

        const blocked = await isBlocked(userId, otherParticipant);
        if (blocked) {
            return res.status(403).json({
                success: false,
                message: 'This message could not be sent because one of you has blocked the other',
            });
        }

        const uploadPromise = new Promise((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                { folder: 'chat_images', resource_type: 'image' },
                (error, result) => {
                    if (error) reject(error);
                    else resolve(result);
                }
            );
            streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
        });

        const uploadResult = await uploadPromise;

        const message = await Message.create({
            conversationId,
            sender: userId,
            messageType: 'image',
            fileUrl: uploadResult.secure_url,
            fileName: req.file.originalname,
            fileSize: uploadResult.bytes, // 🔥 BEST SOURCE
            mimeType: req.file.mimetype,
            cloudinaryPublicId: uploadResult.public_id,
            replyTo: reply.value,
            content: content || null,
        });

        await conversation.updateLastMessage(message._id);
        await conversation.incrementUnread(otherParticipant);
        await message.populate('sender', 'name profilePicture');

        // 🔔 Realtime + push
        emitToUser(req, otherParticipant, 'new_message', message);
        try {
            const recipient = await User.findById(otherParticipant).select('pushToken pushPlatform');
            await sendPushToUser(recipient, {
                title: message.sender?.name || 'New message',
                body: '📷 Photo',
                data: {
                    conversationId: conversationId.toString(),
                    participantId: userId.toString(),
                },
            });
        } catch (e) { console.error('notify error:', e); }

        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send image message error:', error);
        res.status(500).json({ success: false, message: 'Failed to send image' });
    }
};

/**
 * Send a file message
 */
exports.sendFileMessage = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId, replyTo } = req.body;

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No file provided' });
        }

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        // A reply must point at a message in this chat (never someone else's chat)
        const reply = await checkReplyTo(replyTo, conversation._id);
        if (!reply.ok) {
            return res.status(400).json({ success: false, message: REPLY_NOT_IN_CHAT });
        }

        const otherParticipant = conversation.participants.find(
            (p) => p.toString() !== userId.toString()
        );

        const isConnected = await areUsersConnected(userId, otherParticipant);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You\'re no longer connected with this person, so you can\'t send messages.',
                needsConnection: true,
            });
        }

        const blocked = await isBlocked(userId, otherParticipant);
        if (blocked) {
            return res.status(403).json({
                success: false,
                message: 'This message could not be sent because one of you has blocked the other',
            });
        }

        const uploadPromise = new Promise((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                { folder: 'chat_files', resource_type: 'raw' },
                (error, result) => {
                    if (error) reject(error);
                    else resolve(result);
                }
            );
            streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
        });

        const uploadResult = await uploadPromise;

        const message = await Message.create({
            conversationId,
            sender: userId,
            messageType: 'file',
            fileUrl: uploadResult.secure_url,
            fileName: req.file.originalname,
            fileSize: req.file.size,
            mimeType: req.file.mimetype,
            cloudinaryPublicId: uploadResult.public_id,
            replyTo: reply.value,
        });

        await conversation.updateLastMessage(message._id);
        await conversation.incrementUnread(otherParticipant);
        await message.populate('sender', 'name profilePicture');

        // 🔔 Realtime + push
        emitToUser(req, otherParticipant, 'new_message', message);
        try {
            const recipient = await User.findById(otherParticipant).select('pushToken pushPlatform');
            await sendPushToUser(recipient, {
                title: message.sender?.name || 'New message',
                body: '📎 File',
                data: {
                    conversationId: conversationId.toString(),
                    participantId: userId.toString(),
                },
            });
        } catch (e) { console.error('notify error:', e); }

        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send file message error:', error);
        res.status(500).json({ success: false, message: 'Failed to send file' });
    }
};

/**
 * Send an audio/voice message
 */
exports.sendAudioMessage = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId, replyTo } = req.body;

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No audio file provided' });
        }

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        }).populate('participants', 'subscription');

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        // A reply must point at a message in this chat (never someone else's chat)
        const reply = await checkReplyTo(replyTo, conversation._id);
        if (!reply.ok) {
            return res.status(400).json({ success: false, message: REPLY_NOT_IN_CHAT });
        }

        const sender = await User.findById(userId);
        const otherParticipantId = conversation.participants.find(
            (p) => p._id.toString() !== userId.toString()
        );
        const receiver = await User.findById(otherParticipantId);

        // ✅ VIP Logic: Both must have an active (not ended) VIP plan
        const senderPlan = planInfo(sender);
        const isSenderVip = senderPlan.plan === 'vip';
        const isReceiverVip = !!receiver && activePlan(receiver) === 'vip';

        if (!isSenderVip) {
            return res.status(403).json({
                success: false,
                message: senderPlan.expiredPlan === 'vip'
                    ? 'Your VIP plan has ended. Renew VIP to send voice notes.'
                    : 'Voice notes are a VIP feature. Please upgrade to VIP to send voice notes.',
            });
        }

        if (!isReceiverVip) {
            return res.status(403).json({
                success: false,
                message: 'Voice notes can only be sent to other VIP members.',
            });
        }

        const isConnected = await areUsersConnected(userId, otherParticipantId);
        if (!isConnected) {
            return res.status(403).json({
                success: false,
                message: 'You\'re no longer connected with this person, so you can\'t send messages.',
                needsConnection: true,
            });
        }

        // otherParticipantId is a populated user here, so pass its _id
        const blocked = await isBlocked(userId, (otherParticipantId && otherParticipantId._id) || otherParticipantId);
        if (blocked) {
            return res.status(403).json({
                success: false,
                message: 'This message could not be sent because one of you has blocked the other',
            });
        }

        const uploadPromise = new Promise((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                { folder: 'chat_audio', resource_type: 'video' },
                (error, result) => {
                    if (error) reject(error);
                    else resolve(result);
                }
            );
            streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
        });

        const uploadResult = await uploadPromise;

        const message = await Message.create({
            conversationId,
            sender: userId,
            messageType: 'audio',
            fileUrl: uploadResult.secure_url,
            fileName: 'voice_note.m4a',
            fileSize: req.file.size,
            mimeType: req.file.mimetype,
            cloudinaryPublicId: uploadResult.public_id,
            replyTo: reply.value,
        });

        await conversation.updateLastMessage(message._id);
        await conversation.incrementUnread(otherParticipantId);
        await message.populate('sender', 'name profilePicture');

        // 🔔 Realtime + push
        emitToUser(req, receiver?._id || otherParticipantId, 'new_message', message);
        try {
            await sendPushToUser(receiver, {
                title: message.sender?.name || 'New message',
                body: '🎤 Voice message',
                data: {
                    conversationId: conversationId.toString(),
                    participantId: userId.toString(),
                },
            });
        } catch (e) { console.error('notify error:', e); }

        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send audio message error:', error);
        res.status(500).json({ success: false, message: 'Failed to send voice note' });
    }
};

/**
 * Mark messages as read
 */
exports.markMessagesAsRead = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId, participantId } = req.body;

        let targetConversationId = conversationId;

        if (!targetConversationId && participantId) {
            const conversation = await Conversation.findOne({
                participants: { $all: [userId, participantId] },
                isDeleted: false
            });

            if (conversation) {
                targetConversationId = conversation._id;
            }
        }

        if (!targetConversationId) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        const conversation = await Conversation.findOne({
            _id: targetConversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        await Message.updateMany(
            {
                conversationId: targetConversationId,
                sender: { $ne: userId },
                status: { $ne: 'read' },
            },
            {
                $set: { status: 'read' },
                $push: {
                    readBy: {
                        userId,
                        readAt: new Date(),
                    },
                },
            }
        );

        await conversation.resetUnread(userId);

        // 🔔 Tell the OTHER participant their messages were read → live blue ticks
        const otherParticipant = conversation.participants.find(
            (p) => p.toString() !== userId.toString()
        );
        if (otherParticipant) {
            emitToUser(req, otherParticipant, 'messages_read', {
                conversationId: targetConversationId.toString(),
            });
        }

        res.json({ success: true, message: 'Messages marked as read' });
    } catch (error) {
        console.error('Mark messages as read error:', error);
        res.status(500).json({ success: false, message: 'Failed to mark messages as read' });
    }
};

/**
 * Delete a message (soft delete)
 */
exports.deleteMessage = async (req, res) => {
    try {
        const userId = req.user._id;
        const { messageId } = req.params;

        const message = await Message.findOne({
            _id: messageId,
            sender: userId,
        });

        if (!message) {
            return res.status(404).json({ success: false, message: 'Message not found' });
        }

        await message.softDelete(userId);
        await refreshLastMessage([message.conversationId]);
        await notifyMessagesDeleted(req, userId, [message._id]);

        res.json({ success: true, message: 'Message deleted' });
    } catch (error) {
        console.error('Delete message error:', error);
        res.status(500).json({ success: false, message: 'Failed to delete message' });
    }
};

/**
 * Search messages in a conversation
 */
exports.searchMessages = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;
        // What was typed is matched as plain text (special characters are safe)
        const regex = searchRegex(req.query.query);

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        if (!regex) {
            return res.json({ success: true, messages: [] });
        }

        const messages = await Message.find({
            conversationId,
            messageType: 'text',
            content: regex,
            isDeleted: false,
        })
            .populate('sender', 'name profilePicture')
            .sort({ createdAt: -1 })
            .limit(50);

        res.json({ success: true, messages });
    } catch (error) {
        console.error('Search messages error:', error);
        res.status(500).json({ success: false, message: 'Failed to search messages' });
    }
};

/**
 * Delete multiple messages (bulk soft delete)
 */
exports.deleteMessagesBulk = async (req, res) => {
    try {
        const userId = req.user._id;
        const { messageIds } = req.body;

        if (!messageIds || !Array.isArray(messageIds) || messageIds.length === 0) {
            return res.status(400).json({ success: false, message: 'No message IDs provided' });
        }

        const result = await Message.updateMany(
            {
                _id: { $in: messageIds },
                sender: userId,
            },
            {
                $set: {
                    isDeleted: true,
                    deletedAt: new Date(),
                    deletedBy: userId,
                },
            }
        );

        if (result.modifiedCount > 0) {
            const chats = await Message.distinct('conversationId', { _id: { $in: messageIds }, sender: userId, isDeleted: true });
            await refreshLastMessage(chats);
            await notifyMessagesDeleted(req, userId, messageIds);
        }

        res.json({
            success: true,
            message: `${result.modifiedCount} messages deleted`,
            deletedCount: result.modifiedCount,
        });
    } catch (error) {
        console.error('Bulk delete messages error:', error);
        res.status(500).json({ success: false, message: 'Failed to delete messages' });
    }
};

/**
 * Clear all messages in a conversation (soft delete for current user)
 */
exports.clearMessages = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found'
            });
        }

        if (!conversation.clearedAt) {
            conversation.clearedAt = new Map();
        }
        conversation.clearedAt.set(userId.toString(), new Date());
        conversation.markModified('clearedAt');
        await conversation.save();

        res.json({
            success: true,
            message: 'Chat history cleared for you',
        });
    } catch (error) {
        console.error('Clear messages error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to clear chat history'
        });
    }
};

/**
 * Archive a conversation for the current user
 */
exports.archiveConversation = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        if (!conversation.archivedBy.includes(userId)) {
            conversation.archivedBy.push(userId);
            await conversation.save();
        }

        res.json({ success: true, message: 'Conversation archived' });
    } catch (error) {
        console.error('Archive conversation error:', error);
        res.status(500).json({ success: false, message: 'Failed to archive conversation' });
    }
};

/**
 * Unarchive a conversation for the current user
 */
exports.unarchiveConversation = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found' });
        }

        conversation.archivedBy = conversation.archivedBy.filter(
            (id) => id.toString() !== userId.toString()
        );
        await conversation.save();

        res.json({ success: true, message: 'Conversation unarchived' });
    } catch (error) {
        console.error('Unarchive conversation error:', error);
        res.status(500).json({ success: false, message: 'Failed to unarchive conversation' });
    }
};

/**
 * Get all media (images and files) for a conversation
 */
exports.getConversationMedia = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found',
            });
        }

        const mediaMessages = await Message.find({
            conversationId,
            messageType: { $in: ['image', 'file'] },
            isDeleted: false,
        })
            .populate('sender', 'name profilePicture')
            .sort({ createdAt: -1 });

        const images = mediaMessages.filter(msg => msg.messageType === 'image');
        const documents = mediaMessages.filter(msg => msg.messageType === 'file');

        res.json({
            success: true,
            images,
            documents,
        });
    } catch (error) {
        console.error('Get conversation media error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch conversation media',
        });
    }
};

/**
 * Update user's E2EE public key
 */
exports.updatePublicKey = async (req, res) => {
    try {
        const userId = req.user._id;
        const { publicKey } = req.body;

        if (!publicKey) {
            return res.status(400).json({
                success: false,
                message: 'Public key is required',
            });
        }

        await User.findByIdAndUpdate(userId, { publicKey });

        res.json({
            success: true,
            message: 'Public key updated successfully',
        });
    } catch (error) {
        console.error('Update public key error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update public key',
        });
    }
};

/**
 * Get encrypted symmetric keys for a conversation
 */
exports.getConversationKeys = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found',
            });
        }

        const userKey = conversation.encryptedSymmetricKeys.find(
            (k) => k.userId.toString() === userId.toString()
        );

        res.json({
            success: true,
            encryptedKey: userKey ? userKey.encryptedKey : null,
        });
    } catch (error) {
        console.error('Get conversation keys error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch conversation keys',
        });
    }
};

/**
 * Update/Set encrypted symmetric keys for a conversation
 */
exports.updateConversationKeys = async (req, res) => {
    try {
        const userId = req.user._id;
        const { conversationId } = req.params;
        const { keys } = req.body; // Array of { userId, encryptedKey }

        if (!Array.isArray(keys) || keys.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Keys array is required',
            });
        }

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: userId,
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found',
            });
        }

        // A chat keeps the first key it was given, so two people opening a new chat at the same time
        // can't end up with different keys. Keys are only added for participants who don't have one yet.
        const participantIds = conversation.participants.map((p) => p.toString());
        const existingKey = conversation.encryptedSymmetricKeys.find((k) => k.encryptedKey);
        keys.forEach((newKey) => {
            if (!newKey || !newKey.userId || !participantIds.includes(newKey.userId.toString())) return;
            const has = conversation.encryptedSymmetricKeys.some(
                (k) => k.userId.toString() === newKey.userId.toString()
            );
            if (!has) {
                conversation.encryptedSymmetricKeys.push({
                    userId: newKey.userId,
                    encryptedKey: existingKey ? existingKey.encryptedKey : newKey.encryptedKey,
                });
            }
        });
        await conversation.save();
        const mine = conversation.encryptedSymmetricKeys.find(
            (k) => k.userId.toString() === userId.toString()
        );
        res.json({
            success: true,
            message: 'Conversation keys updated successfully',
            encryptedKey: mine ? mine.encryptedKey : null,
        });
    } catch (error) {
        console.error('Update conversation keys error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update conversation keys',
        });
    }
};

/**
 * Proxy download a file from Cloudinary through the backend.
 */
exports.downloadProxy = async (req, res) => {
    try {
        const { url } = req.query;

        if (!url) {
            return res.status(400).json({ success: false, message: 'Missing url parameter' });
        }

        const allowedHosts = ['res.cloudinary.com', 'cloudinary.com'];
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch {
            return res.status(400).json({ success: false, message: 'Invalid URL' });
        }

        // Match the host exactly or as a real subdomain (".cloudinary.com"), so look-alike
        // domains such as "notcloudinary.com" are refused. Only web links are accepted.
        const isAllowed =
            (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') &&
            allowedHosts.some(
                (host) => parsedUrl.hostname === host || parsedUrl.hostname.endsWith('.' + host)
            );
        if (!isAllowed) {
            return res.status(403).json({ success: false, message: 'URL not allowed' });
        }

        console.log('Proxying download for:', url);

        const https = require('https');
        const http = require('http');
        const protocol = parsedUrl.protocol === 'https:' ? https : http;

        protocol.get(url, (cloudinaryRes) => {
            if (cloudinaryRes.statusCode !== 200) {
                console.error('Cloudinary returned:', cloudinaryRes.statusCode, 'for', url);
                res.status(cloudinaryRes.statusCode).json({
                    success: false,
                    message: `Cloudinary returned ${cloudinaryRes.statusCode}`,
                });
                cloudinaryRes.resume();
                return;
            }

            const contentType = cloudinaryRes.headers['content-type'] || 'application/octet-stream';
            res.setHeader('Content-Type', contentType);

            if (cloudinaryRes.headers['content-length']) {
                res.setHeader('Content-Length', cloudinaryRes.headers['content-length']);
            }

            const urlPath = parsedUrl.pathname;
            const filename = urlPath.split('/').pop() || 'download';
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

            cloudinaryRes.pipe(res);
        }).on('error', (err) => {
            console.error('Proxy fetch error:', err);
            if (!res.headersSent) {
                res.status(500).json({ success: false, message: 'Failed to fetch file' });
            }
        });

    } catch (error) {
        console.error('Download proxy error:', error);
        res.status(500).json({ success: false, message: 'Proxy error' });
    }
};