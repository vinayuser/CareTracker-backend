const mongoose = require('mongoose');

/**
 * Singleton platform security / HIPAA session settings (scope = platform).
 * Idle auto-logout is enforced only in the website UI — never on mobile app API tokens.
 */
const PlatformSecuritySettingsSchema = new mongoose.Schema(
  {
    scope: { type: String, default: 'platform', unique: true, index: true },
    /** When true, website idle auto-logout is enforced (web client only). */
    hipaaAutoLogoutEnabled: { type: Boolean, default: false },
    /** Idle minutes before forced website logout when enabled (HIPAA default 15). */
    idleTimeoutMinutes: { type: Number, default: 15, min: 1, max: 240 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true },
);

module.exports = mongoose.model('PlatformSecuritySettings', PlatformSecuritySettingsSchema);
