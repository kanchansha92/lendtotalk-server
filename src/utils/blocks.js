// utils/blocks.js
// One place for "has either person blocked the other?" checks, used by chat, calls,
// connection requests, discover/search and the live (socket) message channel.
const User = require('../models/User');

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

module.exports = { isBlockedBetween, blockStatus, getHiddenUserIds };
