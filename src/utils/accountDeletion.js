// Permanently deletes a user's account and the data tied to it.
// Used by the in-app "Delete account" screen and by the public /delete-account web page.
//
// Deleted: the profile and photos, every conversation the user was in (with all its messages,
// photos, files and voice notes), connection requests, notifications, call history, reports the
// user made, and the user's place in other people's block lists.
// Kept: payment records (Transaction), because payment and tax records must be retained.
// Reports other people made about this user are kept for safety review.

const mongoose = require('mongoose');
const User = require('../models/User');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Chat = require('../models/Chat');
const ConnectionRequest = require('../models/ConnectionRequest');
const Notification = require('../models/Notification');
const CallSession = require('../models/CallSession');
const Report = require('../models/Report');
const cloudinary = require('../config/cloudinary');

/** Cloudinary public id from a delivery URL (…/upload/[transforms/]v123/folder/name.jpg → folder/name). */
const publicIdFromUrl = (url) => {
  if (!url || typeof url !== 'string' || !url.includes('res.cloudinary.com')) return null;
  const m = url.match(/\/upload\/(?:[^?#]*?\/)?v\d+\/([^?#]+?)(?:\.[A-Za-z0-9]+)?(?:[?#].*)?$/);
  return m ? decodeURIComponent(m[1]) : null;
};

const resourceTypeFor = (messageType) =>
  messageType === 'image' ? 'image' : messageType === 'file' ? 'raw' : 'video'; // audio & video live under "video"

/** Deletes stored files. Never throws: a file that can't be removed must not stop the account deletion. */
const destroyFiles = async (files) => {
  if (!files.length || !process.env.CLOUDINARY_API_KEY) return 0;
  let removed = 0;
  for (const f of files) {
    try {
      await cloudinary.uploader.destroy(f.publicId, { resource_type: f.resourceType, invalidate: true });
      removed++;
    } catch (e) {
      console.warn('[account deletion] could not remove file', f.publicId, e?.message);
    }
  }
  return removed;
};

/**
 * @param {string} userId
 * @param {{ io?: import('socket.io').Server }} [opts]
 * @returns {Promise<{ deleted: boolean, counts?: object }>}
 */
async function deleteUserAndData(userId, { io } = {}) {
  if (!mongoose.Types.ObjectId.isValid(String(userId))) return { deleted: false };
  const id = new mongoose.Types.ObjectId(String(userId));

  const user = await User.findById(id).select('photos profilePicture');
  if (!user) return { deleted: false };

  // Conversations (and their messages) the user is part of
  const convs = await Conversation.find({ participants: id }).select('_id');
  const convIds = convs.map((c) => c._id);
  const messageFilter = { $or: [{ conversationId: { $in: convIds } }, { sender: id }] };

  // Remember the files before the records are gone
  const media = await Message.find({ ...messageFilter, cloudinaryPublicId: { $exists: true, $nin: [null, ''] } })
    .select('cloudinaryPublicId messageType')
    .lean();
  const files = media.map((m) => ({ publicId: m.cloudinaryPublicId, resourceType: resourceTypeFor(m.messageType) }));
  const photoUrls = [user.profilePicture, ...((user.photos || []).map((p) => p && p.url))];
  for (const url of new Set(photoUrls.filter(Boolean))) {
    const publicId = publicIdFromUrl(url);
    if (publicId) files.push({ publicId, resourceType: 'image' });
  }

  const [messages, conversations, chats, requests, notifications, calls, reports, unblocked] = await Promise.all([
    Message.deleteMany(messageFilter),
    Conversation.deleteMany({ _id: { $in: convIds } }),
    Chat.deleteMany({ participants: id }),
    ConnectionRequest.deleteMany({ $or: [{ sender: id }, { receiver: id }] }),
    Notification.deleteMany({ $or: [{ sender: id }, { receiver: id }] }),
    CallSession.deleteMany({ $or: [{ caller: id }, { receiver: id }] }),
    Report.deleteMany({ reporter: id }),
    User.updateMany({ blockedUsers: id }, { $pull: { blockedUsers: id } }),
  ]);
  await User.deleteOne({ _id: id });

  // Sign the user out everywhere: close their live connections
  try {
    if (io) io.in(String(id)).disconnectSockets(true);
  } catch {}

  // Remove photos and chat files in the background
  destroyFiles(files).catch(() => {});

  return {
    deleted: true,
    counts: {
      messages: messages.deletedCount || 0,
      conversations: conversations.deletedCount || 0,
      chats: chats.deletedCount || 0,
      requests: requests.deletedCount || 0,
      notifications: notifications.deletedCount || 0,
      calls: calls.deletedCount || 0,
      reports: reports.deletedCount || 0,
      unblocked: unblocked.modifiedCount || 0,
      files: files.length,
    },
  };
}

module.exports = { deleteUserAndData, publicIdFromUrl };
