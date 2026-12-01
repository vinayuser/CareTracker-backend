const constants = require('../../common/constants');
const AgencySubscriptionService = require('../../services/agency/agencySubscription.service');

module.exports.get = async (req, res, next) => {
  try {
    const data = await AgencySubscriptionService.getSubscription(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.createPaymentIntent = async (req, res, next) => {
  try {
    const data = await AgencySubscriptionService.createPaymentIntent(req, req.body || {});
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.confirm = async (req, res, next) => {
  try {
    const data = await AgencySubscriptionService.confirmPaymentAndAssign(req, req.body || {});
    return res.success(AgencySubscriptionService.MESSAGE.UPDATED, data);
  } catch (error) {
    next(error);
  }
};
