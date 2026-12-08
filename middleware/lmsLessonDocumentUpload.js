const fs = require('fs');
const path = require('path');
const multer = require('multer');

const baseDir = path.join(__dirname, '../uploads/lms-lesson-docs');
const MAX_BYTES = 2 * 1024 * 1024;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const account = req.agency_owner || req.hr;
    const agencyId = String(account?.agencyId?._id || account?.agencyId || 'temp');
    const dir = path.join(baseDir, agencyId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.bin';
    const safe = String(file.originalname || 'document')
      .replace(/[^\w.\-]+/g, '_')
      .slice(0, 80);
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_BYTES },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = [
      '.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx',
      '.txt', '.png', '.jpg', '.jpeg', '.webp',
    ];
    const mimeOk = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain',
      'image/png',
      'image/jpeg',
      'image/webp',
    ].includes(String(file.mimetype || ''));
    if (!allowed.includes(ext) && !mimeOk) {
      return cb(new Error('Unsupported document type'));
    }
    return cb(null, true);
  },
});

const uploadLessonDocument = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      err.statusCode = 400;
      err.message = 'Document must be 2 MB or smaller';
    } else if (!err.statusCode) {
      err.statusCode = 400;
    }
    return next(err);
  });
};

module.exports = {
  MAX_BYTES,
  uploadLessonDocument,
};
