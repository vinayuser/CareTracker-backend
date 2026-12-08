const fs = require('fs');
const path = require('path');
const multer = require('multer');

const baseDir = path.join(__dirname, '../uploads/lms-certificates');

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
    const safe = String(file.originalname || 'certificate')
      .replace(/[^\w.\-]+/g, '_')
      .slice(0, 80);
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const assetType = String(req.query?.assetType || req.body?.assetType || '').toLowerCase();
    const wantsPdf = assetType === 'pdf'
      || String(req.originalUrl || '').includes('certificate-template');
    if (wantsPdf) {
      const ok = ext === '.pdf' || file.mimetype === 'application/pdf';
      if (!ok) return cb(new Error('Certificate template must be a PDF'));
      return cb(null, true);
    }
    const imageOk = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)
      || String(file.mimetype || '').startsWith('image/');
    if (!imageOk) return cb(new Error('Upload must be an image (PNG, JPG, WEBP, or SVG)'));
    return cb(null, true);
  },
});

module.exports = {
  uploadCertificateTemplate: upload.single('file'),
  uploadCertificateAsset: upload.single('file'),
  uploadLessonCover: upload.single('file'),
};
