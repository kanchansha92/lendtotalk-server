// Subscription plan rules, shared by every place that checks a user's plan.
// A paid plan lasts until subscription.endDate; after that the user counts as Free.
// Nothing in the database is changed when a plan ends: the stored plan stays as a record.

const PLAN_LIMITS = {
  free: 25,
  basic: 30,
  premium: 50,
  vip: 70,
};

const PLAN_NAMES = {
  free: "Free",
  basic: "Basic",
  premium: "Premium",
  vip: "VIP",
};

/**
 * Work out the plan a user really has right now.
 * @returns {{ plan, storedPlan, expired, expiredPlan, endDate, limit }}
 */
function planInfo(user, now = Date.now()) {
  const sub = (user && user.subscription) || {};
  const storedPlan = Object.prototype.hasOwnProperty.call(PLAN_LIMITS, sub.type) ? sub.type : "free";
  const end = sub.endDate ? new Date(sub.endDate).getTime() : null;
  const expired = storedPlan !== "free" && end !== null && !Number.isNaN(end) && end <= now;
  const plan = expired ? "free" : storedPlan;
  return {
    plan,
    storedPlan,
    expired,
    expiredPlan: expired ? storedPlan : null,
    endDate: sub.endDate || null,
    limit: PLAN_LIMITS[plan],
  };
}

const activePlan = (user) => planInfo(user).plan;
const isPaid = (user) => activePlan(user) !== "free";

/** Connections that count towards the limit: pending + accepted, sent or received. */
function countConnections(ConnectionRequest, userId) {
  return ConnectionRequest.countDocuments({
    $or: [
      { sender: userId, status: { $in: ["pending", "accepted"] } },
      { receiver: userId, status: { $in: ["pending", "accepted"] } },
    ],
  });
}

module.exports = { PLAN_LIMITS, PLAN_NAMES, planInfo, activePlan, isPaid, countConnections };
