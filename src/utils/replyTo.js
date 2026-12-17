// utils/replyTo.js
// A message may say which earlier message it answers ("reply"). That earlier message is sent back
// to the app in full, so it must be in the same chat: otherwise anyone could read messages from
// chats they're not in by naming their ID.

const Message = require('../models/Message');

const REPLY_NOT_IN_CHAT = "The message you're replying to isn't in this chat.";

/**
 * Check a reply link for a new message in `conversationId`.
 * @returns {Promise<{ ok: boolean, value: string|null }>} `value` is what to save (null = not a reply).
 */
async function checkReplyTo(replyTo, conversationId) {
    if (replyTo === undefined || replyTo === null || replyTo === '') return { ok: true, value: null };
    if (typeof replyTo !== 'string' || !/^[0-9a-fA-F]{24}$/.test(replyTo)) return { ok: false, value: null };
    const found = await Message.exists({ _id: replyTo, conversationId });
    return found ? { ok: true, value: replyTo } : { ok: false, value: null };
}

module.exports = { checkReplyTo, REPLY_NOT_IN_CHAT };
