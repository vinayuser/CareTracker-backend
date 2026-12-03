const Model = require('../models');

const recordSecurityAudit = async (entry = {}) => {
  try {
    return await Model.SecurityAuditLogModel.create({
      action: entry.action || 'security.event',
      actorType: entry.actorType || '',
      actorId: entry.actorId || null,
      actorEmail: entry.actorEmail || '',
      actorName: entry.actorName || '',
      targetType: entry.targetType || '',
      targetId: entry.targetId || null,
      targetEmail: entry.targetEmail || '',
      targetName: entry.targetName || '',
      agencyId: entry.agencyId || null,
      detail: entry.detail || '',
      meta: entry.meta || {},
      at: entry.at || new Date(),
    });
  } catch (error) {
    console.error('[security-audit] failed to record', error.message);
    return null;
  }
};

module.exports = { recordSecurityAudit };
