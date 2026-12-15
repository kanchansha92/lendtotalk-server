const ConnectionRequest = require("../models/ConnectionRequest");
const Notification = require("../models/Notification");
const User = require("../models/User");
const { planInfo, countConnections, PLAN_NAMES } = require("../utils/plan");
const { blockStatus, getHiddenUserIds } = require("../utils/blocks");
/* ================= SEND REQUEST ================= */
/**
 * Two people who want to connect with each other are connected straight away:
 * the other person's request is accepted, any duplicate request from me is removed,
 * and they get the usual "accepted your request" notification.
 */
async function connectViaRequest(request, me, otherId) {
  await ConnectionRequest.updateOne(
    { _id: request._id, status: { $ne: "accepted" } },
    { $set: { status: "accepted" } }
  );
  await ConnectionRequest.deleteMany({
    _id: { $ne: request._id },
    sender: me._id,
    receiver: otherId,
    status: { $in: ["pending", "rejected"] },
  });
  await Notification.create({
    sender: me._id,
    receiver: otherId,
    type: "requestAccepted",
    message: `${me.name || "Someone"} accepted your connection request`,
  });
}

const connectedReply = (res, otherName) =>
  res.status(200).json({
    success: true,
    connected: true,
    message: otherName ? `You're now connected with ${otherName}.` : "You're now connected.",
  });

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

    // Has the other person already sent me a request?
    const reverse = await ConnectionRequest.findOne({ sender: receiverId, receiver: senderId });
    if (reverse && reverse.status === "accepted") {
      return res.status(200).json({ success: true, connected: true, message: "You're already connected." });
    }
    const me = await User.findById(senderId).select("name subscription");
    const other = await User.findById(receiverId).select("name");
    if (!other) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    if (reverse && reverse.status === "pending") {
      // They asked first: connect now instead of creating a second request.
      // (Their pending request already counts towards both limits, so no limit check.)
      await connectViaRequest(reverse, me, receiverId);
      return connectedReply(res, other.name);
    }

    const exists = await ConnectionRequest.findOne({
      sender: senderId,
      receiver: receiverId,
    });

    if (exists && exists.status === "accepted") {
      return res.status(200).json({ success: true, connected: true, message: "You're already connected." });
    }
    if (exists) {
      return res.status(400).json({
        success: false,
        message: "You've already sent a request to this person.",
      });
    }

    // ✅ CONNECTION LIMIT CHECK — every plan has a limit (Free 25, Basic 30, Premium 50, VIP 70).
    // An ended plan counts as Free.
    const { plan, limit } = planInfo(me);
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

    if (reverse && reverse.status === "rejected") {
      // I declined them earlier and now want to connect: their request is still there
      // (they still see "Request Pending"), so accept it instead of making a new one.
      await connectViaRequest(reverse, me, receiverId);
      return connectedReply(res, other.name);
    }

    let created;
    try {
      created = await ConnectionRequest.create({
        sender: senderId,
        receiver: receiverId,
      });
    } catch (e) {
      if (e && e.code === 11000) {
        // The same request sent twice at once (double tap)
        return res.status(400).json({ success: false, message: "You've already sent a request to this person." });
      }
      throw e;
    }

    // Both people sent a request at the same moment: keep the earlier one as the connection
    // and remove the later one. Both requests resolve the same way, whichever finishes first.
    const crossed = await ConnectionRequest.findOne({
      sender: receiverId,
      receiver: senderId,
      status: { $in: ["pending", "accepted"] },
    });
    if (crossed) {
      if (crossed.status === "pending") {
        const [keep, drop] = [created, crossed].sort(
          (a, b) => (new Date(a.createdAt) - new Date(b.createdAt)) || String(a._id).localeCompare(String(b._id))
        );
        await ConnectionRequest.updateOne({ _id: keep._id, status: "pending" }, { $set: { status: "accepted" } });
        await ConnectionRequest.deleteOne({ _id: drop._id, status: "pending" });
        await Notification.create({
          sender: senderId,
          receiver: receiverId,
          type: "requestAccepted",
          message: `${me.name || "Someone"} accepted your connection request`,
        });
      }
      return connectedReply(res, other.name);
    }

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
