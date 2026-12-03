const mongoose = require('mongoose');

/**
 * Website session activity (HIPAA idle enforcement).
 * Mobile app APIs do not create/use these rows.
 */
const WebSessionSchema = new mongoose.Schema(
  {
    sessionKey: { type: String, required: true, unique: true, index: true },
    accountType: { type: String, enum: ['admin', 'agency'], required: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    jti: { type: String, required: true, index: true },
    lastActivityAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);

WebSessionSchema.index({ lastActivityAt: 1 });

module.exports = mongoose.model('WebSession', WebSessionSchema);
