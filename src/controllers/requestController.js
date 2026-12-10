const ConnectionRequest = require("../models/ConnectionRequest");
const Notification = require("../models/Notification");
const User = require("../models/User");
const { planInfo, countConnections, PLAN_NAMES } = require("../utils/plan");
const { blockStatus, getHiddenUserIds } = require("../utils/blocks");
/* ================= SEND REQUEST ================= */
exports.sendRequest = async (req, res) => {
  try {
    const senderId = req.user.id;
    const { receiverId } = req.body;

    if (!receiverId) {
      return res.status(400).json({
        success: false,
        message: "Receiver ID required",
      });
    }

    if (senderId === receiverId) {
      return res.status(400).json({
        success: false,
        message: "You can't send a request to yourself.",
      });
    }

    // No requests when either person has blocked the other
    const { iBlocked, blockedMe } = await blockStatus(senderId, receiverId);
    if (iBlocked) {
      return res.status(403).json({
        success: false,
        message: "You've blocked this person. Unblock them to send a request.",
      });
    }
    if (blockedMe) {
      return res.status(403).json({
        success: false,
        message: "You can't send a request to this person.",
      });
    }

    const exists = await ConnectionRequest.findOne({
      sender: senderId,
      receiver: receiverId,
    });

    if (exists) {
      return res.status(400).json({
        success: false,
        message: "You've already sent a request to this person.",
      });
    }

    // ✅ CONNECTION LIMIT CHECK — every plan has a limit (Free 25, Basic 30, Premium 50, VIP 70).
    // An ended plan counts as Free.
    const sender = await User.findById(senderId).select("subscription");
    const { plan, limit } = planInfo(sender);
    const connectionCount = await countConnections(ConnectionRequest, senderId);
    if (connectionCount >= limit) {
      const name = PLAN_NAMES[plan];
      return res.status(403).json({
        success: false,
        connectionLimitReached: true,
        plan,
        limit,
        used: connectionCount,
        message:
          plan === "free"
            ? `You've reached the free limit of ${limit} connections. Upgrade to connect with more people.`
            : plan === "vip"
              ? `You've reached the VIP limit of ${limit} connections.`
              : `You've reached the ${name} limit of ${limit} connections. Upgrade to connect with more people.`,
      });
    }

    await ConnectionRequest.create({
      sender: senderId,
      receiver: receiverId,
    });

    return res.status(201).json({
      success: true,
      message: "Request sent successfully",
    });
  } catch (error) {
    console.error("Send request error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};



/* ================= GET ALL NOTIFICATIONS ================= */
// exports.getNotifications = async (req, res) => {
//   try {
//     const userId = req.user.id;

//     // Fetch all follow/unfollow notifications for the user
//     const notifications = await Notification.find({
//       receiver: userId,
//       type: { $in: ["follow", "unfollow"] },
//     })
//       .populate("sender", "name profilePicture bio")
//       .sort({ createdAt: -1 })
//       .limit(50); // Limit to last 50 notifications

//     return res.status(200).json({
//       success: true,
//       count: notifications.length,
//       data: notifications,
//     });
//   } catch (error) {
//     console.error("Get notifications error:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Server error",
//     });
//   }
// };

// "X accepted your connection request" notifications are kept for this many days, then deleted
const ACCEPTED_NOTIFICATION_DAYS = 15;

exports.getNotifications = async (req, res) => {
  try {
    const userId = req.user.id;

    // Clean up this user's old "accepted your request" notifications
    const cutoff = new Date(Date.now() - ACCEPTED_NOTIFICATION_DAYS * 24 * 60 * 60 * 1000);
    await Notification.deleteMany({ receiver: userId, type: "requestAccepted", createdAt: { $lt: cutoff } });

    const notifications = await Notification.find({
      receiver: userId,
      type: { $in: ["follow", "unfollow", "requestAccepted"] },
    })
      .populate("sender", "name profilePicture bio")
      .sort({ createdAt: -1 })
      .limit(50);

    return res.status(200).json({
      success: true,
      count: notifications.length,
      data: notifications,
    });
  } catch (error) {
    console.error("Get notifications error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

/* ================= MARK NOTIFICATION AS READ ================= */
exports.markAsRead = async (req, res) => {
  try {
    const userId = req.user.id;
    const { notificationId } = req.params;

    const notification = await Notification.findOne({
      _id: notificationId,
      receiver: userId,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: "Notification not found",
      });
    }

    notification.read = true;
    await notification.save();

    return res.status(200).json({
      success: true,
      message: "Notification marked as read",
    });
  } catch (error) {
    console.error("Mark as read error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

/* ================= ACCEPT REQUEST ================= */
// exports.acceptRequest = async (req, res) => {
//   try {
//     const userId = req.user.id;
//     const { requestId } = req.params;

//     const request = await ConnectionRequest.findOne({
//       _id: requestId,
//       receiver: userId,
//       status: "pending",
//     });

//     if (!request) {
//       return res.status(404).json({
//         success: false,
//         message: "Request not found",
//       });
//     }

//     request.status = "accepted";
//     await request.save();

//     // FOLLOW NOTIFICATION
//     await Notification.create({
//       sender: request.sender,
//       receiver: userId,
//       type: "follow",
//       message: "started following you",
//     });

//     return res.status(200).json({
//       success: true,
//       message: "Request accepted",
//     });

//   } catch (error) {
//     console.error("Accept request error:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Server error",
//     });
//   }
// };
exports.acceptRequest = async (req, res) => {
  try {
    const userId = req.user.id;
    const { requestId } = req.params;

    const request = await ConnectionRequest.findOne({
      _id: requestId,
      receiver: userId,
      status: "pending",
    }).populate("sender receiver");

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    // Update status
    request.status = "accepted";
    await request.save();

    // ✅ Notify ORIGINAL SENDER (who sent request)
    await Notification.create({
      sender: userId, // person who accepted
      receiver: request.sender._id, // person who sent request
      type: "requestAccepted",
      message: `${request.receiver.name} accepted your connection request`,
    });

    return res.status(200).json({
      success: true,
      message: "Request accepted",
    });
  } catch (error) {
    console.error("Accept request error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

/* ================= REJECT REQUEST ================= */
// exports.rejectRequest = async (req, res) => {
//   try {
//     const userId = req.user.id;
//     const { requestId } = req.params;

//     const request = await ConnectionRequest.findOne({
//       _id: requestId,
//       receiver: userId,
//       status: "pending",
//     });

//     if (!request) {
//       return res.status(404).json({
//         success: false,
//         message: "Request not found",
//       });
//     }

//     request.status = "rejected";
//     await request.save();

//     // UNFOLLOW NOTIFICATION
//     await Notification.create({
//       sender: request.sender,
//       receiver: userId,
//       type: "unfollow",
//       message: "unfollowed you",
//     });

//     return res.status(200).json({
//       success: true,
//       message: "Request rejected",
//     });

//   } catch (error) {
//     console.error("Reject request error:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Server error",
//     });
//   }
// };


exports.rejectRequest = async (req, res) => {
  try {
    const userId = req.user.id;
    const { requestId } = req.params;

    const request = await ConnectionRequest.findOne({
      _id: requestId,
      receiver: userId,
      status: "pending",
    }).populate("sender receiver");

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    request.status = "rejected";
    await request.save();

    // The sender is not told about a decline (like most dating and social apps):
    // it spares hurt feelings and avoids drawing attention from someone who was turned down.
    // Their view of the profile simply shows "Connect" again.

    return res.status(200).json({
      success: true,
      message: "Request rejected",
    });
  } catch (error) {
    console.error("Reject request error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

/* ================= GET INCOMING REQUESTS ================= */
exports.getIncomingRequests = async (req, res) => {
  try {
    const userId = req.user.id;

    // Requests from people blocked either way are left out (the records are kept)
    const hiddenIds = await getHiddenUserIds(userId);
    const requests = await ConnectionRequest.find({
      receiver: userId,
      status: "pending",
      sender: { $nin: hiddenIds },
    })
      .populate("sender", "name profilePicture bio")
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: requests.length,
      data: requests,
    });
  } catch (error) {
    console.error("Incoming requests error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};


/* ================= GET ACCEPTED CONNECTIONS ================= */
exports.getAcceptedConnections = async (req, res) => {
  try {
    const userId = req.user.id;

    const connections = await ConnectionRequest.find({
      $or: [
        { sender: userId, status: "accepted" },
        { receiver: userId, status: "accepted" },
      ],
    })
      .populate("sender", "name profilePicture bio isCurrentlyOnline")
      .populate("receiver", "name profilePicture bio isCurrentlyOnline")
      .sort({ updatedAt: -1 });

    // Format to return the OTHER person's info
    const friends = connections.map((conn) => {
      const isSender = conn.sender._id.toString() === userId.toString();
      const person = isSender ? conn.receiver : conn.sender;
      return {
        _id: person._id,
        name: person.name,
        profilePicture: person.profilePicture,
        bio: person.bio,
        isCurrentlyOnline: person.isCurrentlyOnline,
      };
    });

    return res.status(200).json({
      success: true,
      count: friends.length,
      data: friends,
    });
  } catch (error) {
    console.error("Get accepted connections error:", error);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};
