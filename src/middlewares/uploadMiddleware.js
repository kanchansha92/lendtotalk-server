const multer = require('multer');

// Allowed file types
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
const ALLOWED_FILE_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-rar-compressed',
];

// File size limits
const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10MB
const PROFILE_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

// Memory storage for Cloudinary upload
const storage = multer.memoryStorage();

// File filter for images
const imageFilter = (req, file, cb) => {
  if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("This photo type isn't supported. Please use a JPG, PNG, GIF or WebP photo."), false);
  }
};

// File filter for documents
const fileFilter = (req, file, cb) => {
  if (ALLOWED_FILE_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("This file type isn't supported. You can send PDF, Word, Excel, text, ZIP and RAR files."), false);
  }
};

// Image upload middleware (for chat images)
const uploadChatImage = multer({
  storage,
  limits: {
    fileSize: MAX_IMAGE_SIZE,
  },
  fileFilter: imageFilter,
}).single('image');

// File upload middleware (for chat files)
const uploadChatFile = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE,
  },
  fileFilter: fileFilter,
}).single('file');

// Multiple photos upload (for profile/onboarding)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
  },
  fileFilter: (req, file, cb) => {
    // Real photo formats only (SVG is not allowed: it can contain scripts)
    if (!PROFILE_PHOTO_TYPES.includes(file.mimetype)) {
      return cb(new Error("Only JPG, PNG, WebP or HEIC photos are allowed"));
    }
    cb(null, true);
  },
});

const uploadMultiplePhotos = (req, res, next) => {
  upload.array("photo", 6)(req, res, (err) => {
    if (err) {
      let message = err.message;
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') message = 'You can upload up to 6 photos.';
      else if (err.code === 'LIMIT_FILE_SIZE') message = 'Each photo must be 5 MB or smaller.';
      return res.status(400).json({
        success: false,
        message,
      });
    }
    next();
  });
};

// Error handler wrapper
const handleUploadError = (uploadMiddleware) => {
  return (req, res, next) => {
    uploadMiddleware(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            success: false,
            message: 'This file is too large. Please choose a smaller one.',
          });
        }
        return res.status(400).json({
          success: false,
          message: err.message,
        });
      } else if (err) {
        return res.status(400).json({
          success: false,
          message: err.message,
        });
      }
      next();
    });
  };
};

module.exports = {
  uploadMultiplePhotos,
  uploadChatImage: handleUploadError(uploadChatImage),
  uploadChatFile: handleUploadError(uploadChatFile),
};
