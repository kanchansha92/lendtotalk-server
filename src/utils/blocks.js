// utils/blocks.js
// One place for "has either person blocked the other?" checks, used by chat, calls,
// connection requests, discover/search and the live (socket) message channel.
const User = require('../models/User');
const ConnectionRequest = require('../models/ConnectionRequest');

/** True if userA has blocked userB, or userB has blocked userA. */
async function isBlockedBetween(userA, userB) {
  if (!userA || !userB) return false;
  const count = await User.countDocuments({
    $or: [
      { _id: userA, blockedUsers: userB },
      { _id: userB, blockedUsers: userA },
    ],
  });
  return count > 0;
}

/** Who blocked whom between two people: { iBlocked, blockedMe }. */
async function blockStatus(me, other) {
  if (!me || !other) return { iBlocked: false, blockedMe: false };
  const [iBlocked, blockedMe] = await Promise.all([
    User.exists({ _id: me, blockedUsers: other }),
    User.exists({ _id: other, blockedUsers: me }),
  ]);
  return { iBlocked: !!iBlocked, blockedMe: !!blockedMe };
}

/** IDs to keep out of this person's lists: people they blocked and people who blocked them. */
async function getHiddenUserIds(userId) {
  const [me, blockers] = await Promise.all([
    User.findById(userId).select('blockedUsers').lean(),
    User.find({ blockedUsers: userId }).select('_id').lean(),
  ]);
  return [...((me && me.blockedUsers) || []), ...blockers.map((u) => u._id)];
}

// ---- Typing indicator -------------------------------------------------------------
// "typing…" fires on every keystroke, so the answer for each pair of people is remembered
// for a short time instead of asking the database every time. Blocking or unblocking clears
// it straight away (see forgetPair), so a block takes effect immediately.
const TYPING_CACHE_MS = 30 * 1000;
const TYPING_CACHE_MAX = 5000;
const typingCache = new Map(); // "idA|idB" -> { answer (Promise<boolean>), at }
const pairKey = (a, b) => [String(a), String(b)].sort().join('|');

/** May `fromId` show "typing…" to `toId`? Only when they're connected and neither blocked the other. */
async function canShowTyping(fromId, toId) {
  if (!fromId || !toId || String(fromId) === String(toId)) return false;
  const key = pairKey(fromId, toId);
  const hit = typingCache.get(key);
  if (hit && Date.now() - hit.at < TYPING_CACHE_MS) return hit.answer;

  // The pending answer is stored too, so keystrokes that arrive together share one lookup
  const answer = (async () => {
    try {
      const [connected, blocked] = await Promise.all([
        ConnectionRequest.exists({
          status: 'accepted',
          $or: [
            { sender: fromId, receiver: toId },
            { sender: toId, receiver: fromId },
          ],
        }),
        isBlockedBetween(fromId, toId),
      ]);
      return !!connected && !blocked;
    } catch {
      return false; // e.g. an invalid id: just don't show "typing…"
    }
  })();
  if (typingCache.size >= TYPING_CACHE_MAX) typingCache.clear();
  typingCache.set(key, { answer, at: Date.now() });
  return answer;
}

/** Forget the remembered answer for two people (call after block / unblock). */
function forgetPair(a, b) {
  if (a && b) typingCache.delete(pairKey(a, b));
}

module.exports = { isBlockedBetween, blockStatus, getHiddenUserIds, canShowTyping, forgetPair };
