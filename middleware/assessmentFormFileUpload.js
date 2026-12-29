const fs = require('fs');
const path = require('path');
const multer = require('multer');

const ALLOWED_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.doc', '.docx'];
const baseDir = path.join(__dirname, '../uploads/assessment-files');

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(baseDir, { recursive: true });
    cb(null, baseDir);
  },
  filename: (req, file, cb) => {
    const ext = ALLOWED_EXT.includes(path.extname(file.originalname || '').toLowerCase())
      ? path.extname(file.originalname).toLowerCase()
      : '';
    cb(null, `file-${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      return cb(new Error('Upload a PDF, Word document, or image (PNG, JPG, WEBP, GIF)'));
    }
    return cb(null, true);
  },
});

module.exports = {
  uploadFormFile: upload.single('file'),
};
