const constants = require('../../common/constants');
const AgencyStripeConnectService = require('../../services/agency/agencyStripeConnect.service');

module.exports.getStatus = async (req, res, next) => {
  try {
    const data = await AgencyStripeConnectService.getStatus(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.createOnboardingLink = async (req, res, next) => {
  try {
    const data = await AgencyStripeConnectService.createOnboardingLink(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.disconnect = async (req, res, next) => {
  try {
    const data = await AgencyStripeConnectService.disconnect(req);
    return res.success('Stripe account disconnected', data);
  } catch (error) {
    next(error);
  }
};
