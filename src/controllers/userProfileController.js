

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
    // The person sees a clear message they can act on; the technical details stay in the
    // server log only (they used to be sent back in the reply as `error`).
    const { status, message } = friendlyProfileError(error);
    if (status === 500) console.error("Update profile error:", error);
    res.status(status).json({ success: false, message });
  }
};

/* Turn a save error into a plain message for the app */
const FIELD_MESSAGES = {
  bio: "Your bio can be at most 500 characters.",
  age: "Please enter an age between 18 and 100.",
  gender: "Please choose a gender from the list.",
  lookingFor: "Please choose what you're looking for from the list.",
  email: "Please enter a valid email address.",
  name: "Please enter your name.",
  interests: "Please choose your interests from the list.",
};

function friendlyProfileError(error) {
  // Details that break the account's rules (too long, out of range, not in the list)
  if (error && (error.name === "ValidationError" || error.name === "CastError")) {
    const paths = error.name === "ValidationError" ? Object.keys(error.errors || {}) : [error.path];
    const field = paths
      .map((p) => String(p || "").split(".")[0])
      .find((p) => FIELD_MESSAGES[p]);
    return {
      status: 400,
      message: field ? FIELD_MESSAGES[field] : "Some of your details aren't valid. Please check them and try again.",
    };
  }
  // Email (or phone) already used by another account
  if (error && error.code === 11000) {
    const key = Object.keys(error.keyPattern || error.keyValue || {})[0];
    return {
      status: 409,
      message: key === "phone"
        ? "This phone number is already used by another account."
        : "This email is already used by another account.",
    };
  }
  return { status: 500, message: "Couldn't save your changes. Please try again." };
}


