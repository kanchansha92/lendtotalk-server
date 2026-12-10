


const User = require('../models/User');
const { planInfo, countConnections } = require('../utils/plan');
const ConnectionRequest = require('../models/ConnectionRequest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { sendSMS } = require('../utils/smsService');
const { otpMessage } = require('../utils/otpMessage');
const { verifyGoogleAccessToken, verifyFacebookAccessToken } = require('../utils/socialVerify');

// Message shown when an email is already linked to another sign-in method
const emailTakenMessage = (provider) => {
  const names = { google: 'Google', facebook: 'Facebook' };
  const name = names[provider];
  return name
    ? `This email is already linked to a ${name} account. Please log in with ${name}.`
    : 'This email is already linked to an account. Please log in with your phone number.';
};

/* ================= CONSTANTS ================= */
const OTP_EXPIRY = 10 * 60 * 1000; // 10 minutes
const OTP_COOLDOWN = 30 * 1000;   // 30 seconds
const MAX_ATTEMPTS = 5;

// Codes are only shown (in replies and logs) while developing. On the live server
// (NODE_ENV=production) real SMS are sent and codes never leave the server.
// This is the same switch smsService uses to decide between a real SMS and a printed one.
const isProduction = () => process.env.NODE_ENV === 'production';
const devCode = (otp) => (isProduction() ? {} : { otp });

/* ================= HELPERS ================= */
const generateToken = (userId) => {
  // JWT_SECRET is validated at startup (see index.js); never fall back to a hardcoded secret.
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '7d',
  });
};

// Short-lived sign-up pass, given out when a sign-up code is verified.
// /finalize-register requires it, so only the person who received the code can set
// the account's password. It is signed with its own key (derived from JWT_SECRET) and
// has no "id" field, so it can never be used as a login token.
const SIGNUP_TOKEN_EXPIRY = '30m';
const signupSecret = () => `${process.env.JWT_SECRET}:signup`;
const generateSignupToken = (userId) =>
  jwt.sign({ sub: String(userId), purpose: 'signup' }, signupSecret(), {
    expiresIn: SIGNUP_TOKEN_EXPIRY,
  });
// Returns the user ID the pass was issued for, or null if it is missing, invalid or expired.
const readSignupToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  try {
    const decoded = jwt.verify(token, signupSecret());
    return decoded && decoded.purpose === 'signup' && decoded.sub ? String(decoded.sub) : null;
  } catch {
    return null;
  }
};

const generateOTP = () =>
  Math.floor(100000 + Math.random() * 900000).toString();

const hashOTP = async (otp) => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(otp, salt);
};

/* ======================================================
   CHECK PHONE
====================================================== */
exports.checkPhone = async (req, res) => {
  try {
    const { phone, countryCode } = req.body;
    if (!phone) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const fullCountryCode = countryCode || '+91';
    const user = await User.findOne({ phone, countryCode: fullCountryCode });

    if (user && user.isVerified) {
      return res.json({
        success: true,
        exists: true,
        message: 'This number is already registered. Please log in instead.',
      });
    }

    res.json({
      success: true,
      exists: false,
      message: 'Phone number is available',
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   REGISTER OTP (STEP 1)
====================================================== */
exports.registerOTP = async (req, res) => {
  try {
    const { phone, countryCode } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const fullCountryCode = countryCode || '+91';

    // Check if user already exists
    const existingUser = await User.findOne({ phone, countryCode: fullCountryCode });
    if (existingUser && existingUser.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'This number is already registered. Please log in instead.',
      });
    }

    let user = existingUser;
    if (!user) {
      user = new User({
        phone,
        countryCode: fullCountryCode,
        authProvider: 'phone',
        registrationStep: 'otp_verification',
      });
    }

    // Security: Cooldown check
    if (user.otpLastSentAt && Date.now() - user.otpLastSentAt < OTP_COOLDOWN) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a moment before requesting a new code.',
      });
    }

    const otp = generateOTP();
    user.otp = await hashOTP(otp);
    if (!isProduction()) user.otpPlain = otp; // development only
    user.otpExpiry = Date.now() + OTP_EXPIRY;
    user.otpAttempts = 0;
    user.otpLastSentAt = Date.now();

    if (!isProduction()) console.log(`[DEBUG] Register OTP generated for user ${user._id}: ${otp}`);
    await user.save();
    console.log(`[DEBUG] User saved after register OTP.`);

    // Send SMS
    try {
      await sendSMS({
        to: `${fullCountryCode}${phone}`,
        message: otpMessage(otp, 'signup'),
      });
    } catch (smsError) {
      console.error('SMS Send Error:', smsError);
      if (!isProduction()) {
        // Fallback for development if SMS fails
        return res.json({
          success: true,
          message: 'OTP generated (Dev Mode)',
          data: { userId: user._id, otp }
        });
      }
    }

    res.json({
      success: true,
      message: 'OTP sent successfully',
      data: {
        userId: user._id,
        ...devCode(otp), // development only
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   VERIFY OTP (SIGNUP & RESET)
====================================================== */
exports.verifyOTP = async (req, res) => {
  try {
    const { userId, otp, flow } = req.body; // flow: 'signup' or 'reset'
    if (!userId || !otp)
      return res.status(400).json({ success: false, message: 'Missing data' });

    const user = await User.findById(userId).select('+otp +otpExpiry +otpAttempts');
    if (!user)
      return res.status(404).json({ success: false, message: 'User not found' });

    // Guard: if there is no active OTP (e.g. already verified/cleared), bail out cleanly
    // instead of letting bcrypt.compare(otp, undefined) throw a 500 further down.
    if (!user.otp || !user.otpExpiry)
      return res.status(400).json({ success: false, message: 'No active code. Please request a new one.' });

    if (user.otpExpiry < Date.now())
      return res.status(400).json({ success: false, message: 'This code has expired. Please request a new one.' });

    if (user.otpAttempts >= MAX_ATTEMPTS)
      return res.status(403).json({
        success: false,
        message: 'Too many incorrect attempts. Please request a new code.',
      });

    const isValid = await bcrypt.compare(otp, user.otp);
    if (!isValid) {
      user.otpAttempts += 1;
      await user.save();
      return res.status(400).json({ success: false, message: "That code isn't right. Please try again." });
    }

    user.otp = undefined;
    user.otpExpiry = undefined;
    user.otpAttempts = 0;

    let resetPasswordToken = undefined;
    let signupToken = undefined;
    if (flow === 'reset') {
      const crypto = require('crypto');
      resetPasswordToken = crypto.randomBytes(20).toString('hex');
      user.resetPasswordToken = resetPasswordToken;
      user.resetPasswordExpiry = Date.now() + 30 * 60 * 1000; // 30 mins
    } else {
      user.isVerified = true;
      user.registrationStep = 'name_entry';
      signupToken = generateSignupToken(user._id);
    }

    await user.save();

    res.json({
      success: true,
      message: 'Verification successful',
      data: {
        userId: user._id,
        resetPasswordToken,
        signupToken,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   RESEND OTP
====================================================== */
exports.resendOTP = async (req, res) => {
  try {
    const { userId, flow } = req.body;

    const user = await User.findById(userId);
    if (!user)
      return res.status(404).json({ success: false, message: 'User not found' });

    if (user.otpLastSentAt && Date.now() - user.otpLastSentAt < OTP_COOLDOWN)
      return res.status(429).json({
        success: false,
        message: 'Please wait a moment before requesting a new code.',
      });

    const otp = generateOTP();
    user.otp = await hashOTP(otp);
    if (!isProduction()) user.otpPlain = otp; // development only
    user.otpExpiry = Date.now() + OTP_EXPIRY;
    user.otpAttempts = 0;
    user.otpResendCount += 1;
    user.otpLastSentAt = Date.now();

    if (!isProduction()) console.log(`[DEBUG] Resend OTP generated for user ${user._id}: ${otp}`);
    await user.save();
    console.log(`[DEBUG] User saved after resend OTP.`);

    await sendSMS({
      to: `${user.countryCode}${user.phone}`,
      message: otpMessage(otp, flow || 'signup'),
    });

    res.json({
      success: true,
      message: 'OTP resent successfully',
      data: {
        ...devCode(otp), // development only
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   LOGIN
====================================================== */

/* ======================================================
   FINALIZE REGISTER (SET PASSWORD)
====================================================== */
exports.finalizeRegister = async (req, res) => {
  try {
    const { userId, password, signupToken } = req.body;

    if (!userId || !password) {
      return res.status(400).json({ success: false, message: 'User ID and password are required' });
    }

    // Security: only the person who just verified the sign-up code may set the password.
    // The pass from /verify-otp must be present, valid, unexpired and issued for this user.
    const tokenUserId = readSignupToken(signupToken);
    if (!tokenUserId || tokenUserId !== String(userId)) {
      return res.status(401).json({
        success: false,
        message: 'This sign-up step has expired. Please go back and request a new code.',
      });
    }

    const user = await User.findById(userId).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (!user.isVerified) {
      return res.status(401).json({ success: false, message: 'Please verify your phone number first.' });
    }

    user.password = password;
    user.registrationStep = 'name_entry';
    user.profileCompleted = false;

    await user.save();

    res.status(200).json({
      success: true,
      message: 'Account finalized successfully',
      data: {
        token: generateToken(user._id),
        user,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   LOGIN (PASSWORD ONLY)
====================================================== */
exports.login = async (req, res) => {
  try {
    const { phone, password } = req.body;

    if (!phone || !password) {
      return res.status(400).json({ success: false, message: 'Phone number and password are required' });
    }

    let user;
    const digits = phone.replace(/\D/g, ''); // Extract only digits

    console.log(`[DEBUG] Attempting login for normalized phone: ${digits}`);

    // Try finding user with the provided phone number exact match
    user = await User.findOne({ phone }).select('+password');

    // If not found, try searching by the digits only (if matches exactly)
    if (!user) {
      user = await User.findOne({ phone: digits }).select('+password');
    }

    // Comprehensive country code splitting logic
    if (!user) {
      const commonCodes = ['91', '1', '44', '971', '61'];
      for (const code of commonCodes) {
        if (digits.startsWith(code) && digits.length > code.length) {
          const mobile = digits.slice(code.length);
          user = await User.findOne({
            phone: mobile,
            countryCode: `+${code}`
          }).select('+password');
          if (user) break;
        }
      }
    }

    // Last resort: search for a user whose phone NUMBER is a suffix of the input
    if (!user && digits.length >= 10) {
      const last10 = digits.slice(-10);
      user = await User.findOne({ phone: last10 }).select('+password');
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account found with this number. Please check it or sign up.',
      });
    }

    const isMatch = user.password ? await user.matchPassword(password) : false;

    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect phone number or password.',
      });
    }

    // Update last login without triggering save hooks on password
    await User.findByIdAndUpdate(user._id, { $set: { lastLogin: Date.now() } });

    res.json({
      success: true,
      message: 'Login successful',
      data: {
        token: generateToken(user._id),
        user,
      },
    });
  } catch (error) {
    console.error('CRITICAL LOGIN ERROR:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};


/* ======================================================
   VERIFY LOGIN OTP
====================================================== */
// exports.verifyLoginOTP = async (req, res) => {
//   try {
//     const { userId, otp } = req.body;

//     const user = await User.findById(userId);
//     if (!user)
//       return res.status(404).json({ success: false, message: 'User not found' });

//     if (user.otpExpiry < Date.now())
//       return res.status(400).json({ success: false, message: 'OTP expired' });

//     const isValid = await bcrypt.compare(otp, user.otp);
//     if (!isValid) {
//       user.otpAttempts += 1;
//       await user.save();
//       return res.status(400).json({ success: false, message: 'Invalid OTP' });
//     }

//     user.otp = undefined;
//     user.otpExpiry = undefined;
//     user.lastLogin = Date.now();

//     await user.save();

//     res.json({
//       success: true,
//       message: 'Login successful',
//       data: {
//         token: generateToken(user._id),
//         user,
//       },
//     });
//   } catch (error) {
//     res.status(500).json({ success: false, error: error.message });
//   }
// };

/* ======================================================
   RESEND LOGIN OTP
====================================================== */
// exports.resendLoginOTP = async (req, res) => {
//   try {
//     const { userId } = req.body;

//     const user = await User.findById(userId);
//     if (!user)
//       return res.status(404).json({ success: false, message: 'User not found' });

//     if (user.otpLastSentAt && Date.now() - user.otpLastSentAt < OTP_COOLDOWN)
//       return res.status(429).json({
//         success: false,
//         message: 'Please wait before requesting OTP again',
//       });

//     const otp = generateOTP();
//     user.otp = await hashOTP(otp);
//     user.otpExpiry = Date.now() + OTP_EXPIRY;
//     user.otpAttempts = 0;
//     user.otpLastSentAt = Date.now();

//     await user.save();

//     await sendSMS({
//       to: user.phone,
//       message: otpMessage(otp, 'login'),
//     });

//     res.json({ success: true, message: 'Login OTP resent' });
//   } catch (error) {
//     res.status(500).json({ success: false, error: error.message });
//   }
// };

exports.googleLogin = async (req, res) => {
  try {
    // The client sends the Google OAuth access token; we verify it server-side and
    // derive the identity ourselves. Never trust a client-supplied email / googleId.
    const { accessToken } = req.body;

    if (!accessToken) {
      return res.status(400).json({
        success: false,
        message: "Google access token is required",
      });
    }

    let googleProfile;
    try {
      googleProfile = await verifyGoogleAccessToken(accessToken);
    } catch (verifyErr) {
      console.error("Google token verification failed:", verifyErr.message);
      return res.status(401).json({
        success: false,
        message: "Invalid Google token",
      });
    }

    const email = googleProfile.email;
    const googleId = googleProfile.id;
    const name = googleProfile.name;
    const profilePicture = googleProfile.picture;

    // 2️⃣ Find existing user by (verified) email
    let user = await User.findOne({ email });

    // 3️⃣ If user exists via PHONE → link Google
    if (user && user.authProvider === "phone") {
      user.authProvider = "google"; // or migrate to array later
      user.socialId = googleId;
      user.profilePicture = profilePicture || user.profilePicture;
      user.isVerified = true;
    }

    // 4️⃣ Block if email exists via other provider (Facebook, Apple, etc.)
    if (
      user &&
      !["google", "phone"].includes(user.authProvider)
    ) {
      return res.status(400).json({
        success: false,
        message: emailTakenMessage(user.authProvider),
      });
    }

    // 5️⃣ Create new Google user if not exists
    if (!user) {
      user = await User.create({
        name,
        email,
        profilePicture,
        authProvider: "google",
        socialId: googleId,
        isVerified: true,
        registrationStep: "completed",
      });
    }

    // 6️⃣ Update last login
    user.lastLogin = Date.now();
    await user.save();

    // 7️⃣ Send response
    res.status(200).json({
      success: true,
      data: {
        token: generateToken(user._id),
        user,
      },
    });

  } catch (error) {
    console.error("Google Login Error:", error);
    res.status(500).json({
      success: false,
      message: "Something went wrong. Please try again.",
      error: error.message,
    });
  }
};

exports.facebookLogin = async (req, res) => {
  try {
    // The client sends the Facebook OAuth access token; we verify it server-side.
    const { accessToken } = req.body;

    if (!accessToken) {
      return res.status(400).json({
        success: false,
        message: 'Facebook access token is required',
      });
    }

    let fbProfile;
    try {
      fbProfile = await verifyFacebookAccessToken(accessToken);
    } catch (verifyErr) {
      console.error('Facebook token verification failed:', verifyErr.message);
      return res.status(401).json({
        success: false,
        message: 'Invalid Facebook token',
      });
    }

    const email = fbProfile.email; // may be null — Facebook does not always return email
    const facebookId = fbProfile.id;
    const name = fbProfile.name;
    const profilePicture = fbProfile.picture;

    // Look up by email when available, otherwise by the verified Facebook id.
    // (findOne({ email: null }) would match ANY user without an email — avoid that.)
    let user = null;
    if (email) {
      user = await User.findOne({ email });
    }
    if (!user) {
      user = await User.findOne({ socialId: facebookId, authProvider: 'facebook' });
    }

    if (user) {
      // If user exists but registered via Phone, you can choose to link them 
      // or return error. Current logic: return error to prevent hijacking.
      if (user.authProvider !== 'facebook' && user.authProvider !== 'phone') {
        return res.status(400).json({
          success: false,
          message: emailTakenMessage(user.authProvider),
        });
      }

      // Update social ID if not present
      if (!user.socialId) user.socialId = facebookId;
    } else {
      // Create new user if email doesn't exist
      user = await User.create({
        name,
        email,
        profilePicture,
        authProvider: 'facebook',
        socialId: facebookId,
        isVerified: true,
        registrationStep: 'completed',
        profileCompleted: true,
      });
    }

    user.lastLogin = Date.now();
    await user.save();

    res.json({
      success: true,
      message: 'Facebook login successful',
      data: {
        token: generateToken(user._id),
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          profilePicture: user.profilePicture
        },
      },
    });
  } catch (error) {
    console.error("FB Backend Error:", error);
    res.status(500).json({ success: false, error: error.message });
  }
};
/* ======================================================
   GET ME
====================================================== */
exports.getMe = async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await User.findById(userId).select('-otp -otpExpiry -otpPlain -password -resetPasswordToken -resetPasswordExpiry');
    if (!user)
      return res.status(404).json({ success: false, message: 'User not found' });

    // Calculate connection count
    const connectionCount = await ConnectionRequest.countDocuments({
      $or: [
        { sender: userId, status: 'accepted' },
        { receiver: userId, status: 'accepted' },
      ],
    });

    // Add connection count to the response
    const userData = user.toObject();
    userData.connection = connectionCount;
    // Never send secrets to the app
    for (const k of ['password', 'otp', 'otpPlain', 'otpExpiry', 'otpAttempts', 'resetPasswordToken', 'resetPasswordExpiry']) delete userData[k];

    // Plan as it really is now: an ended plan is reported as Free (the stored record is not changed)
    const info = planInfo(user);
    if (info.expired) {
      userData.subscription = { ...(userData.subscription || {}), type: 'free', expiredPlan: info.expiredPlan };
    }
    userData.planUsage = {
      plan: info.plan,
      limit: info.limit,
      used: await countConnections(ConnectionRequest, userId),
      endDate: info.expired ? null : info.endDate,
      expiredPlan: info.expiredPlan,
      expiredOn: info.expired ? info.endDate : null,
    };

    res.json({ success: true, data: userData });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   REFRESH TOKEN (SESSION RENEWAL)
   Takes the current token (valid, or expired for no more than 30 days) and returns a
   fresh one, as long as the account still exists and is active and not blocked.
====================================================== */
const REFRESH_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

exports.refreshToken = async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.split(' ')[1] : null;
    if (!token) {
      return res.status(401).json({ success: false, message: 'Not authorized, token missing' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
    } catch (e) {
      return res.status(401).json({ success: false, message: 'Invalid token' });
    }

    if (!decoded || !decoded.id) {
      return res.status(401).json({ success: false, message: 'Invalid token' });
    }

    if (decoded.exp && Date.now() > decoded.exp * 1000 + REFRESH_GRACE_MS) {
      return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
    }

    const user = await User.findById(decoded.id).select('isActive isBlocked');
    if (!user) {
      return res.status(401).json({ success: false, message: 'User not found' });
    }
    if (user.isBlocked) {
      return res.status(403).json({ success: false, message: 'This account has been blocked.' });
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'This account has been deactivated.' });
    }

    return res.json({ success: true, token: generateToken(user._id) });
  } catch (error) {
    console.error('Refresh Token Error:', error);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

/* ======================================================
   LOGOUT
====================================================== */
exports.logout = async (req, res) => {
  res.json({ success: true, message: 'Logged out successfully' });
};




/* ======================================================
   FORGOT PASSWORD (STEP 1)
===================================================== */
exports.forgotPassword = async (req, res) => {
  try {
    const { phone, countryCode } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const fullCountryCode = countryCode || '+91';
    const user = await User.findOne({ phone, countryCode: fullCountryCode });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account found with this number. Please check it or sign up.',
      });
    }

    // Security: Cooldown check
    if (user.otpLastSentAt && Date.now() - user.otpLastSentAt < OTP_COOLDOWN) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a moment before requesting a new code.',
      });
    }

    const otp = generateOTP();
    user.otp = await hashOTP(otp);
    if (!isProduction()) user.otpPlain = otp; // development only
    user.otpExpiry = Date.now() + OTP_EXPIRY;
    user.otpAttempts = 0;
    user.otpLastSentAt = Date.now();

    if (!isProduction()) console.log(`[DEBUG] Forgot Password OTP generated for user ${user._id}: ${otp}`);
    await user.save();
    console.log(`[DEBUG] User saved after forgot password.`);

    // Send SMS
    try {
      await sendSMS({
        to: `${fullCountryCode}${phone}`,
        message: otpMessage(otp, 'reset'),
      });
    } catch (smsError) {
      console.error('SMS Send Error:', smsError);
      if (!isProduction()) {
        return res.json({
          success: true,
          message: 'OTP generated (Dev Mode)',
          data: { userId: user._id, otp }
        });
      }
    }

    res.json({
      success: true,
      message: 'Verification code sent to your phone',
      data: {
        userId: user._id,
        ...devCode(otp), // development only
      },
    });
  } catch (error) {
    console.error('Forgot Password Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/* ======================================================
   RESET PASSWORD
===================================================== */
/* ======================================================
   CHANGE PASSWORD (logged in)
   Needs the current password, so a phone left unlocked can't be used to take over
   the account. The new password follows the same rules as sign-up.
====================================================== */
const PASSWORD_RULES_MESSAGE =
  'Your new password needs at least 8 characters, with an uppercase letter, a lowercase letter, a number and a special character.';
const isStrongPassword = (p) =>
  typeof p === 'string' &&
  p.length >= 8 &&
  p.length <= 128 &&
  /[A-Z]/.test(p) &&
  /[a-z]/.test(p) &&
  /[0-9]/.test(p) &&
  /[^A-Za-z0-9]/.test(p);

exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Enter your current password and a new password.' });
    }
    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ success: false, message: PASSWORD_RULES_MESSAGE });
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    if (!user.password) {
      return res.status(400).json({
        success: false,
        message: "Your account signs in with Google or Facebook, so it doesn't have a password to change.",
      });
    }

    // 400 (not 401) so the app doesn't treat a wrong password as an expired session
    const currentOk = await user.matchPassword(String(currentPassword));
    if (!currentOk) {
      return res.status(400).json({ success: false, message: 'Your current password is incorrect.' });
    }
    if (await user.matchPassword(newPassword)) {
      return res.status(400).json({ success: false, message: 'Your new password must be different from your current one.' });
    }

    user.password = newPassword; // hashed by the pre-save hook in the User model
    // Any reset code that was still waiting can no longer be used
    user.resetPasswordToken = undefined;
    user.resetPasswordExpiry = undefined;
    await user.save();

    res.json({ success: true, message: 'Your password has been changed.' });
  } catch (error) {
    console.error('Change password error:', error.message);
    res.status(500).json({ success: false, message: "Couldn't change your password. Please try again." });
  }
};

exports.resetPassword = async (req, res) => {
  try {
    const { resetPasswordToken, newPassword } = req.body;

    if (!resetPasswordToken || !newPassword) {
      return res.status(400).json({ success: false, message: 'Token and new password are required' });
    }

    const user = await User.findOne({
      resetPasswordToken,
      resetPasswordExpiry: { $gt: Date.now() },
    }).select('+password');

    if (!user) {
      return res.status(400).json({ success: false, message: 'This reset code has expired. Please start again.' });
    }

    // Update password
    user.password = newPassword; // Hashing is handled by pre-save hook in User model
    user.resetPasswordToken = undefined;
    user.resetPasswordExpiry = undefined;

    await user.save();

    res.json({
      success: true,
      message: 'Your password has been reset. You can now log in with your new password.',
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};


/* ======================================================
   DELETE ACCOUNT (from the app)
   Permanently deletes the signed-in user's account and data.
   Body: { confirm: "DELETE" }
====================================================== */
exports.deleteAccount = async (req, res) => {
  try {
    if (String((req.body && req.body.confirm) || '').trim().toUpperCase() !== 'DELETE') {
      return res.status(400).json({ success: false, message: 'Type DELETE to confirm.' });
    }
    const { deleteUserAndData } = require('../utils/accountDeletion');
    const result = await deleteUserAndData(req.user._id || req.user.id, { io: req.app.get('io') });
    if (!result.deleted) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }
    console.log(`[account deletion] user ${req.user._id || req.user.id} deleted from the app`, result.counts);
    return res.json({ success: true, message: 'Your account has been deleted.' });
  } catch (error) {
    console.error('Delete account error:', error);
    return res.status(500).json({ success: false, message: "We couldn't delete your account. Please try again." });
  }
};
