const constants = require('../../common/constants');
const { RegistrationService } = require('../../services');

module.exports.checkUserId = async (req, res, next) => {
  try {
    const data = await RegistrationService.checkUserIdAvailability(
      req.query.userId || req.query.email,
      req.query.email,
      req.query.invitationToken,
    );
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.createAccount = async (req, res, next) => {
  try {
    const data = await RegistrationService.createAccount(req.body);
    return res.success(constants.MESSAGE.RECORD_CREATED, data);
  } catch (error) {
    next(error);
  }
};

module.exports.submit = async (req, res, next) => {
  try {
    const data = await RegistrationService.submitRegistration(req, req.body);
    return res.success(constants.MESSAGE.REGISTRATION.COMPLETED, data);
  } catch (error) {
    next(error);
  }
};

module.exports.processPayment = async (req, res, next) => {
  try {
    const data = await RegistrationService.processPayment(req.body);
    return res.success(constants.MESSAGE.REGISTRATION.PAYMENT_SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.createPaymentIntent = async (req, res, next) => {
  try {
    const data = await RegistrationService.createStripePaymentIntent(req.body);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.confirmPayment = async (req, res, next) => {
  try {
    const data = await RegistrationService.confirmStripePayment(req.body);
    return res.success(constants.MESSAGE.REGISTRATION.PAYMENT_SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.stripeWebhook = async (req, res) => {
  try {
    const signature = req.headers['stripe-signature'];
    const data = await RegistrationService.handleStripeWebhook(req.body, signature);
    return res.status(200).json(data);
  } catch (error) {
    console.error('[stripe webhook]', error.message);
    return res.status(400).send(`Webhook Error: ${error.message}`);
  }
};
