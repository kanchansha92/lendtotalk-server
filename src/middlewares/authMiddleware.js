



const jwt = require('jsonwebtoken');
const User = require('../models/User');

/* ======================================================
   PROTECT ROUTES (JWT VERIFY)
====================================================== */
exports.protect = async (req, res, next) => {
  try {
    let token;

    // Expect: Authorization: Bearer <token>
    if (
      req.headers.authorization &&
      req.headers.authorization.startsWith('Bearer ')
    ) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized, token missing',
      });
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Fetch user
    const user = await User.findById(decoded.id).select(
      '-otp -otpExpiry -otpAttempts'
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    // Account checks
    if (user.isBlocked) {
      return res.status(403).json({
        success: false,
        message: 'This account has been blocked.',
        reason: user.blockedReason,
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'This account has been deactivated.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Your session has expired. Please log in again.',
      });
    }

    if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token',
      });
    }

    // Anything else (e.g. the database is slow or unreachable) is the server's problem,
    // not a bad login: answer "try again" so the app doesn't log the user out.
    console.error('Auth check failed (server problem):', error.message);
    return res.status(503).json({
      success: false,
      message: 'The server is busy. Please try again in a moment.',
    });
  }
};

/* ======================================================
   REQUIRE PROFILE COMPLETION
====================================================== */
exports.requireProfileComplete = (req, res, next) => {
  if (!req.user.profileCompleted) {
    return res.status(403).json({
      success: false,
      message: 'Please complete your profile first',
      currentStep: req.user.registrationStep,
    });
  }
  next();
};

/* ======================================================
   ROLE / USER TYPE AUTHORIZATION
====================================================== */
exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.userType)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied',
        requiredRoles: roles,
        currentRole: req.user.userType,
      });
    }
    next();
  };
};

/* ======================================================
   SUBSCRIPTION CHECK (OPTIONAL)
====================================================== */
exports.checkSubscription = (requiredPlan) => {
  return (req, res, next) => {
    const hierarchy = {
      free: 0,
      basic: 1,
      premium: 2,
      vip: 3,
    };

    const userLevel = hierarchy[req.user.subscription?.type] ?? 0;
    const requiredLevel = hierarchy[requiredPlan] ?? 0;

    if (userLevel < requiredLevel) {
      return res.status(403).json({
        success: false,
        message: `This feature needs the ${requiredPlan} plan.`,
      });
    }

    if (
      req.user.subscription?.endDate &&
      new Date(req.user.subscription.endDate) < new Date()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Your plan has expired. Renew it to keep using this feature.',
      });
    }

    next();
  };
};
exports.trackPresence = async (req, res, next) => {
  if (req.user?.id) {
    await User.findByIdAndUpdate(req.user.id, {
      lastActive: new Date(),
      isCurrentlyOnline: true
    });
  }
  next();
};