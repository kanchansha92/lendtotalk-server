

// const User = require('../models/User');

const User = require("../models/User");

/* ======================================================
   UPDATE USER PROFILE (EXTENDED)
   PUT /api/auth/update-profile
====================================================== */
exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user.id;

    const {
      name,
      email,
      profilePicture,
      bio,
      gender,
      age,
      interests,
      lookingFor,
      location,
    } = req.body;

    const user = await User.findById(userId);
    if (!user)
      return res.status(404).json({ success: false, message: "User not found" });

    // Update allowed fields
    if (name) user.name = name.trim();
    if (email) user.email = email.toLowerCase().trim();
    if (profilePicture) user.profilePicture = profilePicture;
    // Bio can be cleared: an empty string removes it (before, the old bio came back)
    if (bio !== undefined && bio !== null) user.bio = String(bio).trim();
    if (gender) user.gender = gender;
    if (age) user.age = age;
    if (lookingFor) user.lookingFor = lookingFor;

    if (interests && Array.isArray(interests)) {
      user.interests = interests;
    }

    // City, state and country are their own fields on the user.
    // `user.location` is the map position (GeoJSON Point with coordinates) and must not be
    // overwritten here: the old code replaced it with { city, state, country }, which erased
    // the coordinates and never stored the city.
    if (location && typeof location === "object") {
      for (const key of ["city", "state", "country"]) {
        if (location[key] !== undefined && location[key] !== null) {
          user[key] = String(location[key]).trim();
        }
      }
    }

    // Repair a map position that an earlier version of this screen erased, so the record
    // stays valid for the map index. [0, 0] is the same default every new account starts with.
    const coords = user.location && user.location.coordinates;
    if (!Array.isArray(coords) || coords.length !== 2) {
      user.location = { type: "Point", coordinates: [0, 0] };
    }

    await user.save();

    res.json({
      success: true,
      message: "Profile updated successfully",
      user,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Profile update failed",
      error: error.message,
    });
  }
};


