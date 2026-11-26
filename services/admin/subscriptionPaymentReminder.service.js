const Model = require('../../models/index');
const AgencyService = require('./agency.service');
const NotificationService = require('../common/notification.service');
const { sendAgencyPaymentReminderEmail } = require('../common/mail.service');
const { getAgencyContext, agencyPortalUrl } = require('../common/notifyHelpers');

/** Days before due date to send reminders (0 = on the due date). */
const REMINDER_OFFSETS = [7, 3, 1, 0];

const startOfUtcDay = (date) => {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

const sameUtcDay = (a, b) => {
  if (!a || !b) return false;
  return startOfUtcDay(a).getTime() === startOfUtcDay(b).getTime();
};

const resolveNextDue = (agency, plan, lastPaidAt) => {
  if (agency.nextPaymentDueAt) {
    const stored = new Date(agency.nextPaymentDueAt);
    if (!Number.isNaN(stored.getTime()) && stored > new Date(Date.now() - 86400000 * 2)) {
      // Keep stored due if still relevant (not more than ~2 days past without refresh)
      const daysLeft = AgencyService.daysUntilDate(stored);
      if (daysLeft != null && daysLeft >= 0) return stored;
    }
  }
  return AgencyService.getNextRenewalDate(
    agency.registeredAt || agency.createdAt,
    plan?.billingCycle || 'monthly',
    lastPaidAt || agency.nextPaymentDueAt,
  );
};

const ensurePendingRenewalInvoice = async (agency, plan, dueDate) => {
  const existing = await Model.AgencySubscriptionInvoiceModel.findOne({
    agencyId: agency._id,
    status: { $in: ['Pending', 'Overdue'] },
  }).sort({ invoiceDate: -1 }).lean();
  if (existing) return existing;

  const amount = Number(plan.price || 0);
  const addOnAmount = Number(agency.addOnAmount || 0);
  const taxRate = Number(agency.taxRate || 0);
  const taxAmount = Math.round(((amount + addOnAmount) * taxRate) * 100) / 100;
  const total = Math.round((amount + addOnAmount + taxAmount) * 100) / 100;
  const count = await Model.AgencySubscriptionInvoiceModel.countDocuments({ agencyId: agency._id });
  const digits = String(agency._id).replace(/\D/g, '').slice(-4).padStart(4, '0');

  return Model.AgencySubscriptionInvoiceModel.create({
    agencyId: agency._id,
    invoiceCode: `INV-${digits}-${String(count + 1).padStart(4, '0')}`,
    invoiceDate: new Date(),
    dueDate,
    planName: plan.name || '',
    billingCycle: plan.billingCycle || 'monthly',
    planAmount: amount,
    addOnAmount,
    taxAmount,
    taxRate,
    total,
    status: 'Pending',
    transactionId: `renewal_${Date.now()}`,
  });
};

const markReminderSent = async (agency, dueDate, offset) => {
  const dueAt = startOfUtcDay(dueDate);
  const current = agency.paymentReminder || {};
  const sameDue = sameUtcDay(current.dueAt, dueAt);
  const sentOffsets = sameDue
    ? [...new Set([...(current.sentOffsets || []), offset])]
    : [offset];

  agency.paymentReminder = { dueAt, sentOffsets };
  agency.nextPaymentDueAt = dueDate;
  await agency.save();
};

const alreadySent = (agency, dueDate, offset) => {
  const current = agency.paymentReminder || {};
  if (!sameUtcDay(current.dueAt, dueDate)) return false;
  return (current.sentOffsets || []).includes(offset);
};

const sendOneReminder = async ({ agency, plan, dueDate, daysLeft, offset }) => {
  if (alreadySent(agency, dueDate, offset)) {
    return { skipped: true, reason: 'already_sent' };
  }

  const ctx = await getAgencyContext(agency._id);
  const emails = ctx.ownerEmails || [];
  if (!emails.length) {
    return { skipped: true, reason: 'no_email' };
  }

  // Ensure a pending invoice exists when we enter the reminder window
  await ensurePendingRenewalInvoice(agency, plan, dueDate);

  const billingUrl = agencyPortalUrl(null, '/agency/billing');
  const amount = Number(plan.price || 0);

  await Promise.all(emails.map((to) => sendAgencyPaymentReminderEmail({
    to,
    ownerName: ctx.ownerName,
    agencyName: ctx.agencyName || agency.name,
    planName: plan.name,
    amount,
    billingCycle: plan.billingCycle || 'monthly',
    dueDate,
    daysLeft,
    billingUrl,
  })));

  try {
    await NotificationService.notifyAgency(agency._id, {
      category: 'billing',
      title: daysLeft === 0
        ? 'Subscription payment due today'
        : `Subscription payment due in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      body: `${plan.name || 'Your plan'} renews on ${new Date(dueDate).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })}. Amount: $${amount.toFixed(2)}.`,
      actionUrl: '/agency/billing',
      entityType: 'subscription',
      entityId: String(agency._id),
      metadata: {
        planName: plan.name,
        dueDate: dueDate.toISOString(),
        daysLeft,
        amount,
      },
    });
  } catch (err) {
    console.error('[payment-reminder] notification failed', agency._id, err.message);
  }

  await markReminderSent(agency, dueDate, offset);
  return { sent: true, emails: emails.length, offset, daysLeft };
};

/**
 * Scan active agencies and send upcoming payment reminders.
 * Safe to run repeatedly — each offset is sent once per due date.
 */
const runPaymentReminders = async () => {
  const agencies = await Model.AgencyModel.find({
    status: 'Active',
    subscriptionPlanId: { $ne: null },
    autoRenewal: { $ne: false },
  }).limit(500);

  const summary = {
    checked: agencies.length,
    sent: 0,
    skipped: 0,
    errors: 0,
  };

  for (const agency of agencies) {
    try {
      const plan = await Model.SubscriptionPlanModel.findById(agency.subscriptionPlanId).lean();
      if (!plan || plan.status === 'Inactive') {
        summary.skipped += 1;
        continue;
      }

      const lastPaid = await Model.AgencySubscriptionInvoiceModel.findOne({
        agencyId: agency._id,
        status: 'Paid',
      }).sort({ paidAt: -1, invoiceDate: -1 }).select('paidAt invoiceDate').lean();

      const dueDate = resolveNextDue(
        agency,
        plan,
        lastPaid?.paidAt || lastPaid?.invoiceDate,
      );
      if (!dueDate) {
        summary.skipped += 1;
        continue;
      }

      // Persist due date if missing/outdated
      if (!agency.nextPaymentDueAt || !sameUtcDay(agency.nextPaymentDueAt, dueDate)) {
        agency.nextPaymentDueAt = dueDate;
        if (!sameUtcDay(agency.paymentReminder?.dueAt, dueDate)) {
          agency.paymentReminder = { dueAt: dueDate, sentOffsets: [] };
        }
        await agency.save();
      }

      const daysLeft = AgencyService.daysUntilDate(dueDate);
      if (daysLeft == null || daysLeft < 0) {
        // Past due: mark overdue pending invoices
        await Model.AgencySubscriptionInvoiceModel.updateMany(
          {
            agencyId: agency._id,
            status: 'Pending',
            dueDate: { $lt: startOfUtcDay(new Date()) },
          },
          { $set: { status: 'Overdue' } },
        );
        summary.skipped += 1;
        continue;
      }

      if (!REMINDER_OFFSETS.includes(daysLeft)) {
        summary.skipped += 1;
        continue;
      }

      const result = await sendOneReminder({
        agency,
        plan,
        dueDate,
        daysLeft,
        offset: daysLeft,
      });

      if (result.sent) summary.sent += 1;
      else summary.skipped += 1;
    } catch (err) {
      summary.errors += 1;
      console.error('[payment-reminder] agency failed', agency._id, err.message);
    }
  }

  return summary;
};

let timer = null;

const startPaymentReminderScheduler = () => {
  if (timer) return;
  const enabled = String(process.env.PAYMENT_REMINDER_ENABLED || 'true').toLowerCase() !== 'false';
  if (!enabled) {
    console.log('[payment-reminder] scheduler disabled');
    return;
  }

  const intervalMs = Math.max(
    5 * 60 * 1000,
    Number(process.env.PAYMENT_REMINDER_INTERVAL_MS) || 60 * 60 * 1000,
  );

  const tick = async () => {
    try {
      const summary = await runPaymentReminders();
      if (summary.sent || summary.errors) {
        console.log('[payment-reminder]', summary);
      }
    } catch (err) {
      console.error('[payment-reminder] tick failed', err.message);
    }
  };

  // First run shortly after boot, then on interval
  setTimeout(tick, 20_000).unref?.();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  console.log(`[payment-reminder] scheduler started (every ${Math.round(intervalMs / 60000)}m)`);
};

const stopPaymentReminderScheduler = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};

module.exports = {
  REMINDER_OFFSETS,
  runPaymentReminders,
  startPaymentReminderScheduler,
  stopPaymentReminderScheduler,
};
