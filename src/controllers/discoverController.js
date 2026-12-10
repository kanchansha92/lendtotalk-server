

const User = require("../models/User");
const { isPaid, activePlan } = require("../utils/plan");
const ConnectionRequest = require("../models/ConnectionRequest");
const { getHiddenUserIds, blockStatus } = require("../utils/blocks");
const { searchRegex } = require("../utils/searchText");

/**
 * Helper function to get connection status for multiple users
 */
async function getConnectionStatuses(currentUserId, userIds) {
  const requests = await ConnectionRequest.find({
    $or: [
      { sender: currentUserId, receiver: { $in: userIds } },
      { sender: { $in: userIds }, receiver: currentUserId },
    ],
  }).select("sender receiver status");

  const statusMap = {};

  // A declined request counts as "pending" here, so the sender keeps seeing "Request Pending"
  // and never learns about the decline. If two people have more than one request between them,
  // "accepted" wins.
  requests.forEach((req) => {
    const otherId =
      req.sender.toString() === currentUserId.toString() ? req.receiver.toString() : req.sender.toString();
    const status = req.status === "accepted" ? "accepted" : "pending";
    if (statusMap[otherId] !== "accepted") statusMap[otherId] = status;
  });

  return statusMap;
}

/**
 * @desc    Get New People with connection status
 * @route   GET /api/discover/new-people
 * @access  Private
 */
exports.getNewPeople = async (req, res) => {
  try {
    const currentUserId = req.user.id;

    // People blocked either way (by me, or who blocked me) are left out of the list
    const hiddenIds = [currentUserId, ...(await getHiddenUserIds(currentUserId))];

    const users = await User.find({
      _id: { $nin: hiddenIds },
      isActive: true,
      profileCompleted: true,
      profilePicture: { $ne: "" },
    })
      .sort({ createdAt: -1 })
      .limit(10)
      .select("name profilePicture city country createdAt isCurrentlyOnline lastActive subscription");

    // Get connection statuses
    const userIds = users.map((u) => u._id);
    const statusMap = await getConnectionStatuses(currentUserId, userIds);

    res.json({
      success: true,
      data: users.map((u) => ({
        id: u._id,
        name: u.name,
        profilePicture: u.profilePicture,
        location: `${u.city}, ${u.country}`,
        joinedAt: u.createdAt,
        connectionStatus: statusMap[u._id.toString()] || "none",
        isOnline: u.isCurrentlyOnline,
        lastActive: u.lastActive,
        isVip: isPaid(u),
        plan: activePlan(u),
      })),
    });
  } catch (error) {
    console.error("New People Error:", error);
    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};


exports.getUserProfile = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const userId = req.params.id;

    const user = await User.findById(userId).select(
      "name bio interests city country age profilePicture"
    );

    // If this person has blocked the viewer, their profile can't be opened.
    // (The viewer can still open a profile they blocked themselves, e.g. from a chat.)
    if (user && (await blockStatus(currentUserId, userId)).blockedMe) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    // Every request between the two people (there can be one in each direction)
    const connections = await ConnectionRequest.find({
      $or: [
        { sender: currentUserId, receiver: userId },
        { sender: userId, receiver: currentUserId },
      ],
    }).select("sender receiver status");

    // accepted → "accepted"; pending → "pending".
    // A declined request still shows "pending" to the person who SENT it, so they never learn
    // about the decline (and can't send again). The person who declined sees "none", so they can
    // still send a request themselves later. "accepted" wins over everything.
    let connectionStatus = "none";
    for (const c of connections) {
      const iSent = c.sender.toString() === currentUserId.toString();
      const status =
        c.status === "accepted" ? "accepted"
          : c.status === "pending" || iSent ? "pending"
            : "none";
      if (status === "accepted" || (status === "pending" && connectionStatus === "none")) {
        connectionStatus = status;
      }
    }

    res.json({
      success: true,
      data: {
        id: user._id,
        name: user.name,
        bio: user.bio,
        interests: user.interests,
        address: `${user.city}, ${user.country}`,
        age: user.age,
        profilePicture: user.profilePicture,

        // NEW
        connectionStatus,
      },
    });
  } catch (err) {
    console.error("Profile Fetch Error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};






exports.getSuggestions = async (req, res) => {
  try {
    const currentUser = await User.findById(req.user.id);
    const page = Number(req.query.page) || 1;
    const limit = 10;
    const skip = (page - 1) * limit;

    // ── Optional filters (all additive; with no query values the list is unchanged) ──
    const prefs = currentUser.preferences || {};
    const prefAge = prefs.ageRange || {};
    const clampAge = (v, fallback) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(100, Math.max(18, Math.round(n))) : fallback;
    };
    let ageMin = clampAge(req.query.minAge, prefAge.min ?? 18);
    let ageMax = clampAge(req.query.maxAge, prefAge.max ?? 50);
    if (ageMin > ageMax) [ageMin, ageMax] = [ageMax, ageMin];

    const showMe = prefs.showMe || "everyone";

    const filter = {
      // Leave out the current user and anyone blocked either way (by them, or who blocked them)
      _id: { $nin: [currentUser._id, ...(await getHiddenUserIds(currentUser._id))] },
      gender: showMe === "everyone" ? { $in: ["male", "female"] } : showMe,
      age: { $gte: ageMin, $lte: ageMax },
      isActive: true,
      isBlocked: false,
      profileCompleted: true,
      profilePicture: { $ne: "" },
    };

    // Interests: comma-separated list, matched without regard to letter case
    const interestList = String(req.query.interests || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 12);
    if (interestList.length > 0) {
      const escapeRegex = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.interests = {
        $in: interestList.map((x) => new RegExp(`^${escapeRegex(x)}$`, "i")),
      };
    }

    // Distance: only when the current user has a saved location
    let distanceUnavailable = false;
    const maxDistanceKm = Number(req.query.maxDistanceKm);
    if (Number.isFinite(maxDistanceKm) && maxDistanceKm > 0) {
      const coords = currentUser.location && currentUser.location.coordinates;
      const hasLocation =
        Array.isArray(coords) && coords.length === 2 && !(coords[0] === 0 && coords[1] === 0);
      if (hasLocation) {
        const km = Math.min(maxDistanceKm, 20000);
        filter.location = {
          $geoWithin: { $centerSphere: [[coords[0], coords[1]], km / 6378.1] },
        };
      } else {
        distanceUnavailable = true;
      }
    }

    const users = await User.find(filter)
      .skip(skip)
      .limit(limit)
      .sort({ createdAt: -1 })
      .select("name profilePicture city state country createdAt isCurrentlyOnline lastActive subscription");

    const userIds = users.map((u) => u._id);
    const statusMap = await getConnectionStatuses(currentUser._id, userIds);

    // If current user has a subscription, sort VIP/subscribed users first
    // (an ended plan counts as Free)
    const isCurrentUserSubscribed = isPaid(currentUser);
    let displayUsers = users;
    if (isCurrentUserSubscribed) {
      displayUsers = [...users].sort((a, b) => {
        const aIsVip = isPaid(a) ? 1 : 0;
        const bIsVip = isPaid(b) ? 1 : 0;
        return bIsVip - aIsVip; // VIP first
      });
    }

    res.json({
      success: true,
      page,
      distanceUnavailable,
      data: displayUsers.map((u) => ({
        id: u._id,
        name: u.name,
        profilePicture: u.profilePicture,
        location: `${u.city}, ${u.country}`,
        joinedAt: u.createdAt,
        connectionStatus: statusMap[u._id.toString()] || "none",
        isOnline: u.isCurrentlyOnline,
        lastActive: u.lastActive,
        isVip: isPaid(u),
        plan: activePlan(u),
      })),
    });
  } catch (error) {
    console.error("Suggestions Error:", error);
    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};


// exports.getSuggestions = async (req, res) => {
//   try {
//     const currentUser = await User.findById(req.user.id);
//     const page = Number(req.query.page) || 1;
//     const limit = 10;
//     const skip = (page - 1) * limit;

//     const query = {
//       _id: { $ne: currentUser._id },
//       gender: currentUser.preferences.showMe === "everyone"
//         ? { $in: ["male", "female"] }
//         : currentUser.preferences.showMe,
//       age: {
//         $gte: currentUser.preferences.ageRange.min,
//         $lte: currentUser.preferences.ageRange.max,
//       },
//       isActive: true,
//       isBlocked: false,
//       profileCompleted: true,
//       profilePicture: { $ne: "" },
//       city: currentUser.city, // Same city
//     };

//     // Filter by distance if user has location (within 40km)
//     if (currentUser.location && currentUser.location.coordinates &&
//       currentUser.location.coordinates[0] !== 0 && currentUser.location.coordinates[1] !== 0) {
//       query.location = {
//         $geoWithin: {
//           $centerSphere: [currentUser.location.coordinates, 40 / 6378.1],
//         },
//       };
//     }

//     const users = await User.find(query)
//       .skip(skip)
//       .limit(limit)
//       .sort({ createdAt: -1 })
//       .select("name profilePicture city state country createdAt isCurrentlyOnline lastActive subscription");

//     const userIds = users.map((u) => u._id);
//     const statusMap = await getConnectionStatuses(currentUser._id, userIds);

//     // If current user has a subscription, sort VIP/subscribed users first
//     const isCurrentUserSubscribed = currentUser.subscription?.type && currentUser.subscription.type !== 'free';
//     let displayUsers = users;
//     if (isCurrentUserSubscribed) {
//       displayUsers = [...users].sort((a, b) => {
//         const aIsVip = a.subscription?.type && a.subscription.type !== 'free' ? 1 : 0;
//         const bIsVip = b.subscription?.type && b.subscription.type !== 'free' ? 1 : 0;
//         return bIsVip - aIsVip; // VIP first
//       });
//     }

//     res.json({
//       success: true,
//       page,
//       data: displayUsers.map((u) => ({
//         id: u._id,
//         name: u.name,
//         profilePicture: u.profilePicture,
//         location: `${u.city}, ${u.country}`,
//         joinedAt: u.createdAt,
//         connectionStatus: statusMap[u._id.toString()] || "none",
//         isOnline: u.isCurrentlyOnline,
//         lastActive: u.lastActive,
//         isVip: u.subscription?.type && u.subscription.type !== 'free'
//       })),
//     });
//   } catch (error) {
//     console.error("Suggestions Error:", error);
//     res.status(500).json({
//       success: false,
//       message: "Server error",
//     });
//   }
// };
/**
 * @desc    Search Users with connection status
 * @route   GET /api/discover/search
 * @access  Private
 */
exports.searchUsers = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    // What was typed is matched as plain text (special characters are safe)
    const rx = searchRegex(req.query.query);

    if (!rx) {
      return res.json({ success: true, data: [] });
    }

    // People blocked either way don't appear in search
    const hiddenIds = [currentUserId, ...(await getHiddenUserIds(currentUserId))];
    const users = await User.find({
      _id: { $nin: hiddenIds },
      isActive: true,
      $or: [
        { name: rx },
        { city: rx },
        { country: rx },
      ],
    })
      .limit(20)
      .select("name profilePicture city bio country createdAt");

    // Get connection statuses
    const userIds = users.map((u) => u._id);
    const statusMap = await getConnectionStatuses(currentUserId, userIds);

    res.json({
      success: true,
      data: users.map((u) => ({
        id: u._id,
        name: u.name,
        bio: u.bio,
        profilePicture: u.profilePicture,
        location: `${u.city}, ${u.country}`,
        joinedAt: u.createdAt,
        connectionStatus: statusMap[u._id.toString()] || "none",
      })),
    });
  } catch (error) {
    console.error("Search Error:", error);
    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};