// // routes/authRoutes.js
// const express = require('express');
// const router = express.Router();
// const {
//   register,
//   verifyOTP,
//   resendOTP,
//   login,
//   verifyLoginOTP,
//   socialLogin,
//   completeProfile,
//   getMe,
//   updateLocation,
//   logout,
// } = require('../controllers/authController');
// const { protect } = require('../middleware/authMiddleware');

// // Public routes
// router.post('/register', register);
// router.post('/verify-otp', verifyOTP);
// router.post('/resend-otp', resendOTP);
// router.post('/login', login);
// router.post('/verify-login', verifyLoginOTP);
// router.post('/social-login', socialLogin);

// // Protected routes
// router.get('/me', protect, getMe);
// router.post('/complete-profile', protect, completeProfile);
// router.post('/update-location', protect, updateLocation);
// router.post('/logout', protect, logout);

// module.exports = router;






// routes/authRoutes.js
const express = require('express');
const router = express.Router();
const {
  registerOTP,
  checkPhone,
  verifyOTP,
  resendOTP,
  finalizeRegister,
  login,
  getMe,
  logout,
  googleLogin,
  facebookLogin,
  forgotPassword,
  resetPassword,
  changePassword,
  refreshToken,
  deleteAccount,
} = require('../controllers/authController');
const { protect } = require('../middlewares/authMiddleware');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

/* ======================================================
   RATE LIMITS FOR LOGIN AND ONE-TIME CODES
   Counted per phone number / account when one is sent, otherwise per client address,
   so one person hammering an account is slowed down without affecting other users.
====================================================== */
const limiterKey = (req) => {
  const body = req.body || {};
  const id = body.phone || body.userId || body.email;
  return id ? `id:${String(id).slice(0, 64)}` : `ip:${ipKeyGenerator(req.ip)}`;
};

const makeLimiter = (windowMinutes, max, message) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: limiterKey,
    message: { success: false, message },
  });

// Password attempts: 10 per 15 minutes
const loginLimiter = makeLimiter(15, 10, 'Too many login attempts. Please try again in 15 minutes.');
// Sending a code (SMS): 5 per 10 minutes
const otpSendLimiter = makeLimiter(10, 5, 'Too many code requests. Please try again in 10 minutes.');
// Checking a code or resetting a password: 10 per 10 minutes
const otpVerifyLimiter = makeLimiter(10, 10, 'Too many attempts. Please try again in 10 minutes.');
// Number look-ups: 30 per 10 minutes
const lookupLimiter = makeLimiter(10, 30, 'Too many requests. Please try again later.');
// Change password: counted per logged-in account, so guessing the current password is slowed down
const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user ? `user:${req.user._id}` : `ip:${ipKeyGenerator(req.ip)}`),
  message: { success: false, message: 'Too many attempts. Please try again in 15 minutes.' },
});
const finalizeLimiter = makeLimiter(10, 10, 'Too many attempts. Please try again in 10 minutes.');
// Google / Facebook sign-in: counted per client address only. These requests carry no phone
// number, and a key taken from the request body could be changed on every try to dodge the limit.
const socialLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}`,
  message: { success: false, message: 'Too many sign-in attempts. Please try again in 10 minutes.' },
});
// const { protect } = require('../middleware/authMiddleware');

// Public routes
router.post('/check-phone', lookupLimiter, checkPhone);
router.post('/register-otp', otpSendLimiter, registerOTP);
router.post('/verify-otp', otpVerifyLimiter, verifyOTP);
router.post('/resend-otp', otpSendLimiter, resendOTP);
router.post('/finalize-register', finalizeLimiter, finalizeRegister);
router.post('/login', loginLimiter, login);
// router.post('/verify-login', verifyLoginOTP);
// router.post('/resend-login-otp', resendLoginOTP);
// router.post('/social-login', socialLogin);
router.post('/google-login', socialLimiter, googleLogin);
router.post('/facebook-login', socialLimiter, facebookLogin);
router.post('/forgot-password', otpSendLimiter, forgotPassword);
router.post('/reset-password', otpVerifyLimiter, resetPassword);
// Renew a session token (takes the current token in the Authorization header)
router.post('/refresh', lookupLimiter, refreshToken);

// Protected routes
router.get('/me', protect, getMe);
router.post('/logout', protect, logout);
// Change the password while logged in (needs the current password; 10 tries per 15 minutes)
router.post('/change-password', protect, changePasswordLimiter, changePassword);
// Permanently delete the signed-in account (3 tries per 10 minutes)
router.delete('/account', makeLimiter(10, 3, 'Too many attempts. Please try again in 10 minutes.'), protect, deleteAccount);

module.exports = router;
