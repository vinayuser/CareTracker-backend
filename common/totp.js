const crypto = require('crypto');
const { generateSecret, generateURI, verify } = require('otplib');
const QRCode = require('qrcode');

const ISSUER = process.env.TOTP_ISSUER || 'Caretraqer';

const getEncryptionKey = () => {
  const material = process.env.TOTP_ENCRYPTION_KEY || process.env.JWT_TOKEN_KEY || 'caretraqer-totp';
  return crypto.createHash('sha256').update(String(material)).digest();
};

const encryptTotpSecret = (secret) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
};

const decryptTotpSecret = (payload) => {
  if (!payload) return null;
  const [ivB64, tagB64, dataB64] = String(payload).split(':');
  if (!ivB64 || !tagB64 || !dataB64) return null;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
};

const generateTotpSecret = () => generateSecret();

const buildTotpUri = (label, secret) => generateURI({
  issuer: ISSUER,
  label: String(label || 'user'),
  secret,
});

const verifyTotpCode = async (secret, code) => {
  const result = await verify({
    token: String(code || '').trim(),
    secret,
    epochTolerance: 1,
  });
  return Boolean(result?.valid);
};

const generateTotpQrDataUrl = async (otpauthUrl) => QRCode.toDataURL(otpauthUrl, {
  margin: 1,
  width: 220,
});

const normalizeBackupCode = (code) => String(code || '')
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, '');

const hashBackupCode = (code) => crypto
  .createHash('sha256')
  .update(`${getEncryptionKey().toString('hex')}:${normalizeBackupCode(code)}`)
  .digest('hex');

/** Generate one-time backup codes shown once to the user (plaintext). */
const generateBackupCodes = (count = 10) => {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
};

const toStoredBackupCodes = (plainCodes = []) => plainCodes.map((code) => ({
  hash: hashBackupCode(code),
  usedAt: null,
}));

/**
 * Consume a matching unused backup code on the account document (mutates doc).
 * Returns true if a code was consumed.
 */
const consumeBackupCode = (doc, code) => {
  const hash = hashBackupCode(code);
  const list = Array.isArray(doc.twoFactorBackupCodes) ? doc.twoFactorBackupCodes : [];
  const entry = list.find((row) => row && row.hash === hash && !row.usedAt);
  if (!entry) return false;
  entry.usedAt = new Date();
  doc.markModified?.('twoFactorBackupCodes');
  return true;
};

const remainingBackupCodeCount = (doc) => {
  const list = Array.isArray(doc?.twoFactorBackupCodes) ? doc.twoFactorBackupCodes : [];
  return list.filter((row) => row && !row.usedAt).length;
};

/** Clear all 2FA fields on an account document (caller must save). */
const clearTwoFactorFields = (doc) => {
  doc.twoFactorEnabled = false;
  doc.totpSecret = '';
  doc.twoFactorConfirmedAt = null;
  doc.twoFactorBackupCodes = [];
  doc.twoFactorResetToken = '';
  doc.twoFactorResetExpires = null;
  doc.markModified?.('twoFactorBackupCodes');
};

module.exports = {
  ISSUER,
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecret,
  buildTotpUri,
  verifyTotpCode,
  generateTotpQrDataUrl,
  normalizeBackupCode,
  hashBackupCode,
  generateBackupCodes,
  toStoredBackupCodes,
  consumeBackupCode,
  remainingBackupCodeCount,
  clearTwoFactorFields,
};
