const jwt = require('jsonwebtoken');
const Model = require('../models/index');
const { isAgencyLoginBlocked } = require('./agencyVisibility');

const tokenBlacklist = new Set();

const PORTAL_ROLES = {
  super_admin: 'super_admin',
  agency_owner: 'agency_owner',
  hr: 'hr',
  caregiver: 'caregiver',
  client: 'client',
};

const jtiMatches = (decoded, doc) => {
  if (!decoded?.jti || !doc?.jti) return true;
  return String(decoded.jti) === String(doc.jti);
};

module.exports.authenticate = (...args) => async (req, res, next) => {
  try {
    if (tokenBlacklist.has(req.headers.authorization)) {
      return res.status(401).send({
        statusCode: 401,
        message: 'UNAUTHORIZED ACCESS',
        data: {},
        status: 0,
        isSessionExpired: true,
      });
    }

    const roles = [].concat(args).map((role) => role.toLowerCase());
    const token = String(req.headers.authorization || '')
      .replace(/bearer|jwt/i, '')
      .replace(/^\s+|\s+$/g, '');

    let decoded;
    if (token) decoded = module.exports.verifyToken(token);

    let doc = null;
    let role = '';

    if (!decoded && roles.includes('guest')) {
      return next();
    }

    if (decoded != null && roles.includes(PORTAL_ROLES.super_admin)) {
      const admin = await Model.AdminModel.findOne({ _id: decoded._id });
      if (admin && admin.status !== 'Inactive' && jtiMatches(decoded, admin)) {
        role = PORTAL_ROLES.super_admin;
        doc = admin;
      }
    }

    if (
      !doc &&
      decoded != null &&
      (roles.includes(PORTAL_ROLES.agency_owner) ||
        roles.includes(PORTAL_ROLES.hr) ||
        roles.includes(PORTAL_ROLES.caregiver) ||
        roles.includes(PORTAL_ROLES.client))
    ) {
      const account = await Model.AgencyAccountModel.findOne({ _id: decoded._id }).populate('agencyId');
      if (
        account &&
        account.status !== 'Inactive' &&
        jtiMatches(decoded, account) &&
        !isAgencyLoginBlocked(account.agencyId)
      ) {
        const accountRole = String(account.role || 'AGENCY_OWNER').toLowerCase();
        if (roles.includes(accountRole)) {
          role = accountRole;
          doc = account;
        }
      }
    }

    if (!doc) {
      return res.status(401).send({
        statusCode: 401,
        message: 'UNAUTHORIZED ACCESS',
        data: {},
        status: 0,
        isSessionExpired: true,
        isDeleted: false,
      });
    }

    if (role) req[role] = doc.toJSON();
    next();
  } catch (error) {
    console.error(error);
    const expired = error?.name === 'TokenExpiredError'
      || /jwt expired/i.test(String(error?.message || ''));
    return res.status(401).send({
      statusCode: 401,
      message: expired
        ? 'Your session has expired. Please sign in again.'
        : 'UNAUTHORIZED ACCESS',
      data: {},
      status: 0,
      isSessionExpired: true,
    });
  }
};

/** Absolute session lifetime for issued JWTs (idle timeout is enforced client-side). */
module.exports.getToken = (data) =>
  jwt.sign(data, process.env.JWT_TOKEN_KEY, {
    expiresIn: process.env.JWT_EXPIRES_IN || '12h',
  });

module.exports.verifyToken = (token) => jwt.verify(token, process.env.JWT_TOKEN_KEY);

module.exports.logoutToken = (req, res, next) => {
  const token = req.headers.authorization;
  tokenBlacklist.add(token);
  next();
};
