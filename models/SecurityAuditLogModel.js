const mongoose = require('mongoose');

/** Platform security events (2FA resets, recovery, etc.). */
const SecurityAuditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, index: true },
    actorType: { type: String, default: '' },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    actorEmail: { type: String, default: '' },
    actorName: { type: String, default: '' },
    targetType: { type: String, default: '' },
    targetId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    targetEmail: { type: String, default: '' },
    targetName: { type: String, default: '' },
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
    detail: { type: String, default: '' },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    at: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

module.exports = mongoose.model('SecurityAuditLog', SecurityAuditLogSchema);
