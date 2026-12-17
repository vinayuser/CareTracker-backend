const Model = require('../../models/index');
const { recordCaregiverActivity } = require('../../common/caregiverActivity');
const { ensureCoverageEnrollment } = require('./evvEnrollment.service');
const constants = require('../../common/constants');
const functions = require('../../common/functions');
const {
  RECURRENCE_TYPES,
  GRACE_MINUTES,
  LATE_CHECK_IN_EXTRA_MINUTES,
  WEEK_DAYS,
  SCHEDULE_STATUSES,
  VISIT_STATUSES,
  VISIT_APPROVAL_STATUSES,
} = require('../../common/visitScheduleConstants');
const {
  TIMEZONES,
  DEFAULT_TIMEZONE,
  addDaysToDateKey,
  dateKeyInZone,
  zonedTimeToUtc,
  weekdayShortInZone,
} = require('../../common/timezone');

const DEFAULT_HORIZON_DAYS = 42;
const LATE_EXTRA_MS = LATE_CHECK_IN_EXTRA_MINUTES * 60 * 1000;
const { leaveFieldsForDate, reconcileLeaveVisits, getApprovedLeaveRequestMap } = require('./holidayLeaveVisits.service');
const NotificationService = require('../common/notification.service');
const { sendScheduleAssignedEmail } = require('../common/mail.service');

const emitScheduleCreatedNotification = ({
  agencyId,
  clientName,
  caregiverName,
  caregiverAccountId,
  caregiverEmail,
  generatedVisits,
  scheduleId,
  scheduleCode,
  startTime,
  endTime,
  dateRangeLabel,
}) => {
  NotificationService.emit(async () => {
    const agency = await Model.AgencyModel.findById(agencyId).select('name').lean();
    const agencyName = agency?.name || 'Agency';
    const payload = {
      type: NotificationService.TYPES.SCHEDULE_CREATED,
      category: 'schedule',
      title: 'Visit schedule created',
      body: `${generatedVisits} visit(s) scheduled for ${clientName} with ${caregiverName}.`,
      tone: 'success',
      actionUrl: '/agency/schedule',
      entityType: 'VisitSchedule',
      entityId: scheduleId,
      metadata: { scheduleCode, clientName, caregiverName, visitCount: generatedVisits },
    };
    await NotificationService.notifyAgency(agencyId, payload, { moduleKey: 'AGENCY_SCHEDULE' });
    await NotificationService.notifyPlatformAdmins({
      ...payload,
      title: `Schedule created — ${agencyName}`,
      body: `${agencyName}: ${generatedVisits} visit(s) for ${clientName}.`,
      actionUrl: '/admin/schedules',
    });

    if (caregiverAccountId) {
      await NotificationService.notifyAccount(caregiverAccountId, {
        type: NotificationService.TYPES.SCHEDULE_CREATED,
        category: 'schedule',
        title: 'New visits scheduled',
        body: `${generatedVisits} visit(s) scheduled for you with ${clientName || 'a client'}.`,
        tone: 'info',
        actionUrl: '/caregiver/schedule',
        entityType: 'VisitSchedule',
        entityId: scheduleId,
        metadata: { scheduleCode, clientName, visitCount: generatedVisits },
      });
    }

    if (caregiverEmail) {
      try {
        await sendScheduleAssignedEmail({
          to: caregiverEmail,
          caregiverName: caregiverName || 'Caregiver',
          agencyName,
          clientName,
          visitCount: generatedVisits,
          scheduleUrl: `${functions.getFrontendUrl()}/caregiver/schedule`,
          startTime,
          endTime,
          dateRangeLabel,
        });
      } catch (err) {
        console.error('[schedule] caregiver assignment email failed', err.message);
      }
    }
  });
};

const resolveLateCheckInUntil = (visit) => {
  if (visit.lateCheckInUntil) return new Date(visit.lateCheckInUntil);
  if (visit.latestCheckInAt) {
    return new Date(new Date(visit.latestCheckInAt).getTime() + LATE_EXTRA_MS);
  }
  return null;
};

const getAgencyAccount = (req) => req.agency_owner || req.hr;
const getAgencyId = (req) => {
  const account = getAgencyAccount(req);
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) throw new Error('Agency not found for this account');
  return agencyId;
};
const getAccountId = (req) => {
  const account = getAgencyAccount(req);
  return account?._id || account?.id || null;
};

const isInactiveCaregiver = (caregiver) => String(caregiver?.status || '') === 'Inactive';

const requireAssignableCaregiver = (caregiver) => {
  if (!caregiver) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);
  if (isInactiveCaregiver(caregiver)) throw new Error(constants.MESSAGE.CAREGIVER.INACTIVE);
  return caregiver;
};

const findAssignableCaregiver = async (agencyId, caregiverId) => {
  const caregiver = await Model.AgencyAccountModel.findOne({
    _id: caregiverId,
    agencyId,
    role: 'CAREGIVER',
  });
  return requireAssignableCaregiver(caregiver);
};
const getCaregiverAccount = (req) => {
  const account = req.caregiver;
  if (!account) throw new Error('Caregiver account not found');
  return account;
};
const getCaregiverAgencyId = (req) => {
  const account = getCaregiverAccount(req);
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) throw new Error('Agency not found for this account');
  return agencyId;
};

const resolveTimezone = (tz) => {
  const value = String(tz || '').trim();
  if (!value) return DEFAULT_TIMEZONE;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return value;
  } catch {
    return DEFAULT_TIMEZONE;
  }
};

const pad2 = (n) => String(n).padStart(2, '0');

const normalizeHm = (value) => {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return String(value || '').trim();
  return `${pad2(Number(match[1]))}:${match[2]}`;
};

/** Local calendar date key in a timezone (prefer visit/schedule zone). */
const toDateKey = (date, timeZone = DEFAULT_TIMEZONE) => dateKeyInZone(date, timeZone);

const getOptions = () => ({
  recurrence_types: RECURRENCE_TYPES,
  grace_minutes: GRACE_MINUTES,
  week_days: WEEK_DAYS,
  schedule_statuses: SCHEDULE_STATUSES,
  visit_statuses: VISIT_STATUSES,
  approval_statuses: VISIT_APPROVAL_STATUSES,
  late_check_in_extra_minutes: LATE_CHECK_IN_EXTRA_MINUTES,
  timezones: TIMEZONES,
  default_timezone: DEFAULT_TIMEZONE,
});

const formatSchedule = (doc) => {
  const item = functions.toClientDoc(doc);
  if (!item) return null;
  item.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  item.carePlanId = String(doc.carePlanId?._id || doc.carePlanId || '');
  item.clientId = String(doc.clientId?._id || doc.clientId || '');
  item.caregiverAccountId = String(doc.caregiverAccountId?._id || doc.caregiverAccountId || '');
  item.timezone = resolveTimezone(doc.timezone);
  return item;
};

const formatAddress = (client) => {
  if (!client) return '';
  return [client.streetAddress, client.aptSuite, client.city, client.state, client.zipCode]
    .filter(Boolean)
    .join(', ');
};

const generateScheduleCode = async (agencyId) => {
  // Max existing code + 1 (countDocuments reuses codes after deletes / failed creates)
  const latest = await Model.VisitScheduleModel.findOne({ agencyId })
    .sort({ scheduleCode: -1 })
    .select('scheduleCode')
    .lean();
  let next = 10001;
  const match = String(latest?.scheduleCode || '').match(/(\d+)\s*$/);
  if (match) next = Number(match[1]) + 1;
  return `SCH-${String(next).padStart(5, '0')}`;
};

const generateVisitCode = async (agencyId) => {
  const latest = await Model.VisitModel.findOne({ agencyId })
    .sort({ visitCode: -1 })
    .select('visitCode')
    .lean();
  let next = 10001;
  const match = String(latest?.visitCode || '').match(/(\d+)\s*$/);
  if (match) next = Number(match[1]) + 1;
  return `VST-${String(next).padStart(5, '0')}`;
};

const peekNextCodeNumber = async (ModelCtor, agencyId, field, fallback = 10001) => {
  const latest = await ModelCtor.findOne({ agencyId })
    .sort({ [field]: -1 })
    .select(field)
    .lean();
  const match = String(latest?.[field] || '').match(/(\d+)\s*$/);
  return match ? Number(match[1]) + 1 : fallback;
};

const formatCode = (prefix, num) => `${prefix}-${String(num).padStart(5, '0')}`;


const isDuplicateKeyError = (err) => err?.code === 11000 || /duplicate key/i.test(String(err?.message || ''));

const DELETABLE_VISIT_STATUSES = ['Scheduled', 'Late', 'Missed', 'Cancelled', 'Leave', 'Exception'];
const PROTECTED_VISIT_STATUSES = ['InProgress', 'Completed'];

const purgeStaleVisitsForDates = async ({ agencyId, caregiverAccountId, clientId, dateKeys }) => {
  if (!dateKeys?.length) return 0;
  const visits = await Model.VisitModel.find({
    agencyId,
    scheduledDate: { $in: dateKeys },
    checkInAt: null,
    invoiced: { $ne: true },
    status: { $nin: PROTECTED_VISIT_STATUSES },
    $or: [{ caregiverAccountId }, { clientId }],
  }).select('_id status scheduleId').lean();
  if (!visits.length) return 0;

  const scheduleIds = [...new Set(visits.map((row) => row.scheduleId).filter(Boolean))];
  const liveIds = new Set(
    (await Model.VisitScheduleModel.find({ _id: { $in: scheduleIds } }).select('_id').lean())
      .map((row) => String(row._id)),
  );

  const staleIds = visits
    .filter((row) => (
      row.status === 'Cancelled'
      || !row.scheduleId
      || !liveIds.has(String(row.scheduleId))
    ))
    .map((row) => row._id);
  if (!staleIds.length) return 0;

  const result = await Model.VisitModel.deleteMany({ _id: { $in: staleIds } });
  return result.deletedCount || 0;
};

const deleteOpenVisitsForSchedules = async (agencyId, scheduleIds) => {
  const ids = [...new Set((scheduleIds || []).filter(Boolean))];
  if (!ids.length) return 0;
  const result = await Model.VisitModel.deleteMany({
    agencyId,
    scheduleId: { $in: ids },
    checkInAt: null,
    invoiced: { $ne: true },
    status: { $in: DELETABLE_VISIT_STATUSES },
  });
  return result.deletedCount || 0;
};

const friendlyDuplicateError = (err) => {
  if (!isDuplicateKeyError(err)) return null;
  const msg = String(err?.message || '');
  if (/scheduleCode/i.test(msg)) {
    return 'A schedule with this code already exists. Please try again.';
  }
  if (/visitCode/i.test(msg)) {
    return 'A visit with this code already exists. Please try again.';
  }
  if (/scheduledDate|scheduleId/i.test(msg)) {
    return 'A visit is already scheduled for this caregiver on that day.';
  }
  return 'This schedule already exists. Please try again.';
};

const haversineMeters = (lat1, lng1, lat2, lng2) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

const normalizeGeofencePath = (path) => (Array.isArray(path) ? path : [])
  .map((point) => ({ lat: Number(point?.lat), lng: Number(point?.lng) }))
  .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));

const pointInPolygon = (lat, lng, path) => {
  const ring = normalizeGeofencePath(path);
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const yi = ring[i].lat;
    const xi = ring[i].lng;
    const yj = ring[j].lat;
    const xj = ring[j].lng;
    const intersects = ((yi > lat) !== (yj > lat))
      && (lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
};

const computeLiveElapsedSeconds = (visit, now = new Date()) => {
  const base = Number(visit.elapsedSeconds) || 0;
  if (!visit.isTimerRunning) return base;
  const segmentStart = visit.lastSegmentStartAt || visit.checkInAt;
  if (!segmentStart) return base;
  const extra = Math.max(0, Math.floor((now.getTime() - new Date(segmentStart).getTime()) / 1000));
  return base + extra;
};

const getOrCreateEvvSettings = async (agencyId) => {
  let settings = await Model.EvvSettingsModel.findOne({ agencyId });
  if (!settings) {
    settings = await Model.EvvSettingsModel.create({ agencyId });
  }
  return settings;
};

const resolveHourlyRate = async (carePlanId) => {
  const plan = await Model.CarePlanModel.findById(carePlanId).select('hourlyRate');
  const rate = Number(plan?.hourlyRate);
  return Number.isFinite(rate) && rate > 0 ? rate : 25;
};

/** Calendar labels follow the caregiver account, not the name copied onto the visit. */
const applyLiveCaregiverNames = async (docs = []) => {
  const ids = [...new Set(docs.map((doc) => String(doc.caregiverAccountId || '')).filter(Boolean))];
  if (!ids.length) return docs;
  const accounts = await Model.AgencyAccountModel.find({ _id: { $in: ids } })
    .select('fullName')
    .lean();
  const names = new Map(accounts.map((account) => [String(account._id), account.fullName || '']));
  docs.forEach((doc) => {
    const name = names.get(String(doc.caregiverAccountId || ''));
    if (name) doc.caregiverName = name;
  });
  return docs;
};

const formatVisit = (doc, { now = new Date() } = {}) => {
  const item = functions.toClientDoc(doc);
  if (!item) return null;
  item.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  item.scheduleId = String(doc.scheduleId?._id || doc.scheduleId || '');
  item.carePlanId = String(doc.carePlanId?._id || doc.carePlanId || '');
  item.clientId = String(doc.clientId?._id || doc.clientId || '');
  item.caregiverAccountId = String(doc.caregiverAccountId?._id || doc.caregiverAccountId || '');
  item.invoiceId = item.invoiceId ? String(item.invoiceId) : null;
  if (!item.lateCheckInUntil && item.latestCheckInAt) {
    item.lateCheckInUntil = new Date(new Date(item.latestCheckInAt).getTime() + LATE_EXTRA_MS);
  }
  item.ended = Boolean(item.checkOutAt);
  item.canCheckIn = !item.checkInAt && ['Scheduled', 'Late', 'Missed'].includes(item.status);
  if (item.status === 'Leave') {
    item.canCheckIn = false;
    item.clockBlockReason = item.leaveLabel
      ? `You cannot clock in — ${item.leaveLabel}`
      : constants.MESSAGE.VISIT.ON_LEAVE;
  }
  item.canCheckOut = Boolean(item.checkInAt) && !item.checkOutAt && ['InProgress', 'Exception'].includes(item.status);
  if (item.checkOutAt && (!item.approvalStatus || item.approvalStatus === 'None')) {
    item.approvalStatus = 'Pending';
  }
  item.canApprove = Boolean(item.checkOutAt) && item.approvalStatus === 'Pending';
  item.approvedBy = item.approvedBy ? String(item.approvedBy) : null;
  item.liveElapsedSeconds = computeLiveElapsedSeconds(doc, now);
  item.isTimerRunning = Boolean(doc.isTimerRunning);
  item.timezone = resolveTimezone(doc.timezone);
  item.canEditLog = !item.isTimerRunning && item.status !== 'Cancelled';
  item.billableHours = item.billableMinutes != null
    ? Number((Number(item.billableMinutes) / 60).toFixed(2))
    : null;
  const earliest = item.earliestCheckInAt ? new Date(item.earliestCheckInAt) : null;
  const lateUntil = resolveLateCheckInUntil(doc);
  item.clockAllowed = Boolean(
    item.canCheckIn
    && earliest
    && now >= earliest
    && (!lateUntil || now <= lateUntil),
  );
  if (item.status === 'Leave') {
    item.clockBlockReason = item.leaveLabel
      ? `You cannot clock in — ${item.leaveLabel}`
      : constants.MESSAGE.VISIT.ON_LEAVE;
  } else if (item.canCheckIn && earliest && now < earliest) {
    item.clockBlockReason = constants.MESSAGE.VISIT.TOO_EARLY;
  } else if (item.canCheckIn && lateUntil && now > lateUntil) {
    item.clockBlockReason = constants.MESSAGE.VISIT.TOO_LATE;
  } else {
    item.clockBlockReason = '';
  }
  return item;
};

const occursOnDateKey = (schedule, dateKey) => {
  if (dateKey < schedule.effectiveFrom) return false;
  if (schedule.effectiveTo && dateKey > schedule.effectiveTo) return false;

  const tz = resolveTimezone(schedule.timezone);
  const dow = weekdayShortInZone(dateKey, tz);

  if (schedule.recurrenceType === 'Daily') return true;
  if (schedule.recurrenceType === 'Weekly') {
    const days = schedule.daysOfWeek?.length ? schedule.daysOfWeek : [];
    return days.includes(dow);
  }
  if (schedule.recurrenceType === 'Monthly') {
    const day = schedule.dayOfMonth || Number(schedule.effectiveFrom.slice(8, 10));
    return Number(dateKey.slice(8, 10)) === day;
  }
  return false;
};

const buildVisitWindow = (schedule, dateKey) => {
  const tz = resolveTimezone(schedule.timezone);
  const startAt = zonedTimeToUtc(dateKey, schedule.startTime, tz);
  let endAt = zonedTimeToUtc(dateKey, schedule.endTime, tz);
  if (endAt <= startAt) {
    endAt = zonedTimeToUtc(addDaysToDateKey(dateKey, 1), schedule.endTime, tz);
  }
  const graceMs = (schedule.graceMinutes || 15) * 60 * 1000;
  const latestCheckInAt = new Date(startAt.getTime() + graceMs);
  return {
    timezone: tz,
    scheduledStartAt: startAt,
    scheduledEndAt: endAt,
    earliestCheckInAt: new Date(startAt.getTime() - graceMs),
    latestCheckInAt,
    lateCheckInUntil: new Date(latestCheckInAt.getTime() + LATE_EXTRA_MS),
    graceMinutes: schedule.graceMinutes || 15,
  };
};

const rangesOverlap = (startA, endA, startB, endB) => {
  const a0 = new Date(startA).getTime();
  const a1 = new Date(endA).getTime();
  const b0 = new Date(startB).getTime();
  const b1 = new Date(endB).getTime();
  if ([a0, a1, b0, b1].some((n) => Number.isNaN(n))) return false;
  return a0 < b1 && b0 < a1;
};

/**
 * Block create/update when caregiver or client already has a non-cancelled visit
 * overlapping the proposed window on any of the date keys.
 */
const assertNoScheduleTimeConflicts = async ({
  agencyId,
  caregiverAccountId,
  clientId,
  dateKeys,
  startTime,
  endTime,
  timezone,
  graceMinutes = 15,
  excludeScheduleIds = [],
}) => {
  if (!dateKeys?.length) return;
  if (!startTime || !endTime) return;
  if (String(startTime) === String(endTime)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_TIME_RANGE);
  }

  const template = {
    startTime,
    endTime,
    timezone: resolveTimezone(timezone),
    graceMinutes,
  };
  const proposedByDate = new Map();
  dateKeys.forEach((dateKey) => {
    const window = buildVisitWindow(template, dateKey);
    proposedByDate.set(dateKey, {
      start: window.scheduledStartAt,
      end: window.scheduledEndAt,
    });
  });

  const excludeIds = (excludeScheduleIds || []).filter(Boolean);
  const filter = {
    agencyId,
    scheduledDate: { $in: dateKeys },
    status: { $ne: 'Cancelled' },
    $or: [
      { caregiverAccountId },
      { clientId },
    ],
  };
  if (excludeIds.length) {
    filter.scheduleId = { $nin: excludeIds };
  }

  const existing = await Model.VisitModel.find(filter)
    .select('scheduledDate scheduledStartAt scheduledEndAt clientName caregiverName caregiverAccountId clientId timezone')
    .lean();

  for (const visit of existing) {
    const proposed = proposedByDate.get(visit.scheduledDate);
    if (!proposed) continue;
    if (!rangesOverlap(proposed.start, proposed.end, visit.scheduledStartAt, visit.scheduledEndAt)) {
      continue;
    }

    const sameCaregiver = String(visit.caregiverAccountId) === String(caregiverAccountId);
    const detail = sameCaregiver
      ? `This caregiver already has a visit${visit.clientName ? ` with ${visit.clientName}` : ''}`
      : `This client already has a visit${visit.caregiverName ? ` with ${visit.caregiverName}` : ''}`;
    const existingTz = resolveTimezone(visit.timezone || timezone);
    const existingStart = new Intl.DateTimeFormat('en-GB', {
      timeZone: existingTz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(visit.scheduledStartAt));
    const existingEnd = new Intl.DateTimeFormat('en-GB', {
      timeZone: existingTz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(visit.scheduledEndAt));
    throw new Error(
      `${detail} on ${visit.scheduledDate} from ${existingStart}–${existingEnd}. The time you entered (${startTime}–${endTime}) overlaps that visit. Pick a time outside ${existingStart}–${existingEnd}.`,
    );
  }
};

const buildVisitPayload = (schedule, dateKey, visitCode) => {
  const window = buildVisitWindow(schedule, dateKey);
  return {
    agencyId: schedule.agencyId,
    visitCode,
    scheduleId: schedule._id,
    carePlanId: schedule.carePlanId,
    clientId: schedule.clientId,
    caregiverAccountId: schedule.caregiverAccountId,
    serviceArea: schedule.serviceArea || '',
    careNeedAreaKey: schedule.careNeedAreaKey || '',
    clientName: schedule.clientName || '',
    caregiverName: schedule.caregiverName || '',
    address: schedule.address || '',
    addressLat: schedule.addressLat ?? null,
    addressLng: schedule.addressLng ?? null,
    timezone: window.timezone,
    scheduledDate: dateKey,
    scheduledStartAt: window.scheduledStartAt,
    scheduledEndAt: window.scheduledEndAt,
    earliestCheckInAt: window.earliestCheckInAt,
    latestCheckInAt: window.latestCheckInAt,
    lateCheckInUntil: window.lateCheckInUntil,
    graceMinutes: window.graceMinutes,
    status: 'Scheduled',
  };
};

const applyLeaveToPayload = (payload, holidayMap, dateKey) => {
  const leave = leaveFieldsForDate(holidayMap, dateKey);
  if (!leave) return payload;
  return { ...payload, ...leave };
};

const OPEN_WINDOW_STATUSES = ['Scheduled', 'Late', 'Missed', 'Leave', 'Exception'];

/** Recompute UTC windows on open (not clocked) visits after time/timezone edits */
const refreshVisitWindowsForSchedules = async (schedules) => {
  const list = (Array.isArray(schedules) ? schedules : [schedules]).filter(Boolean);
  if (!list.length) return 0;
  const byId = new Map(list.map((row) => [String(row._id), row]));
  const visits = await Model.VisitModel.find({
    scheduleId: { $in: list.map((row) => row._id) },
    status: { $in: OPEN_WINDOW_STATUSES },
    checkInAt: null,
  });
  for (const visit of visits) {
    const schedule = byId.get(String(visit.scheduleId));
    if (!schedule) continue;
    const window = buildVisitWindow(schedule, visit.scheduledDate);
    visit.timezone = window.timezone;
    visit.scheduledStartAt = window.scheduledStartAt;
    visit.scheduledEndAt = window.scheduledEndAt;
    visit.earliestCheckInAt = window.earliestCheckInAt;
    visit.latestCheckInAt = window.latestCheckInAt;
    visit.lateCheckInUntil = window.lateCheckInUntil;
    visit.graceMinutes = window.graceMinutes;
    await visit.save();
  }
  return visits.length;
};

const refreshFutureVisitWindows = async (schedule) => (
  refreshVisitWindowsForSchedules([schedule])
);

const generateVisitsForSchedule = async (schedule, { fromDate, days = DEFAULT_HORIZON_DAYS } = {}) => {
  if (!schedule || schedule.status !== 'Active') return { created: 0, visits: [] };

  const tz = resolveTimezone(schedule.timezone);
  const startKey = fromDate
    ? (typeof fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fromDate)
      ? fromDate
      : dateKeyInZone(fromDate, tz))
    : dateKeyInZone(new Date(), tz);
  const created = [];
  const endKey = addDaysToDateKey(startKey, days - 1);
  const leaveByDate = await getApprovedLeaveRequestMap(
    schedule.agencyId,
    schedule.caregiverAccountId,
    startKey,
    endKey,
  );

  for (let i = 0; i < days; i += 1) {
    const dateKey = addDaysToDateKey(startKey, i);
    if (!occursOnDateKey(schedule, dateKey)) continue;

    const existing = await Model.VisitModel.findOne({
      scheduleId: schedule._id,
      scheduledDate: dateKey,
    });
    if (existing) {
      if (existing.status === 'Cancelled' && !existing.checkInAt && !existing.invoiced) {
        await existing.deleteOne();
      } else {
        continue;
      }
    }

    let visit = null;
    let lastError;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        const visitCode = await generateVisitCode(schedule.agencyId);
        visit = await Model.VisitModel.create(
          applyLeaveToPayload(buildVisitPayload(schedule, dateKey, visitCode), leaveByDate, dateKey),
        );
        break;
      } catch (err) {
        if (!isDuplicateKeyError(err) || !/visitCode/i.test(String(err?.message || ''))) {
          // Same schedule+date already exists (race) — skip
          if (isDuplicateKeyError(err) && /scheduledDate|scheduleId/i.test(String(err?.message || ''))) {
            visit = null;
            break;
          }
          throw err;
        }
        lastError = err;
      }
    }
    if (!visit && lastError) {
      throw new Error(friendlyDuplicateError(lastError) || 'Could not create visit. Please try again.');
    }
    if (visit) created.push(visit);
  }

  return { created: created.length, visits: created.map(formatVisit) };
};

const markMissedVisits = async (agencyId) => {
  const now = new Date();
  const candidates = await Model.VisitModel.find({
    agencyId,
    status: { $in: ['Scheduled', 'Late'] },
    checkInAt: null,
    latestCheckInAt: { $lt: now },
  });

  const ops = [];
  for (const visit of candidates) {
    const until = resolveLateCheckInUntil(visit);
    if (until && until < now) {
      ops.push({
        updateOne: {
          filter: { _id: visit._id },
          update: { $set: { status: 'Missed' } },
        },
      });
    }
  }
  if (ops.length) await Model.VisitModel.bulkWrite(ops);
};

const assertVerifiedEnrollment = async (agencyId, caregiverAccountId, carePlanId, careNeedAreaKey = '') => {
  const base = {
    agencyId,
    caregiverAccountId,
    carePlanId,
    status: 'Verified',
  };

  let enrollment = null;
  if (careNeedAreaKey) {
    enrollment = await Model.EvvEnrollmentModel.findOne({
      ...base,
      serviceAreaKey: careNeedAreaKey,
    });
    // Legacy combined enrollments (no per-service key) still count
    if (!enrollment) {
      enrollment = await Model.EvvEnrollmentModel.findOne({
        ...base,
        $or: [{ serviceAreaKey: '' }, { serviceAreaKey: null }, { serviceAreaKey: { $exists: false } }],
      });
    }
  } else {
    enrollment = await Model.EvvEnrollmentModel.findOne(base);
  }

  if (!enrollment) {
    throw new Error(constants.MESSAGE.VISIT.EVV_NOT_VERIFIED);
  }
  return enrollment;
};

const createOneSchedule = async (req, {
  agencyId, carePlan, client, caregiver, payload, effectiveFrom, effectiveTo, recurrenceType, daysOfWeek, dayOfMonth,
}) => {
  const graceMinutes = Number(payload.grace_minutes) === 30 ? 30 : 15;
  let lastError;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const schedule = await Model.VisitScheduleModel.create({
        agencyId,
        scheduleCode: await generateScheduleCode(agencyId),
        carePlanId: carePlan._id,
        clientId: client._id,
        caregiverAccountId: caregiver._id,
        serviceArea: payload.service_area || '',
        careNeedAreaKey: payload.care_need_area_key || '',
        clientName: `${client.firstName || ''} ${client.lastName || ''}`.trim(),
        caregiverName: caregiver.fullName || '',
        planCode: carePlan.planCode || '',
        recurrenceType,
        daysOfWeek,
        dayOfMonth,
        startTime: payload.start_time,
        endTime: payload.end_time,
        graceMinutes,
        timezone: resolveTimezone(payload.timezone),
        effectiveFrom,
        effectiveTo: effectiveTo || '',
        status: payload.status || 'Active',
        notes: payload.notes || '',
        address: payload.address || formatAddress(client),
        addressLat: payload.address_lat != null ? Number(payload.address_lat) : (client.homeLat ?? null),
        addressLng: payload.address_lng != null ? Number(payload.address_lng) : (client.homeLng ?? null),
        createdByAccountId: getAccountId(req),
      });

      const generated = await generateVisitsForSchedule(schedule);
      return { schedule, generated };
    } catch (err) {
      // Retry only scheduleCode collisions; unique day/visit conflicts should surface clearly
      if (!isDuplicateKeyError(err) || !/scheduleCode/i.test(String(err?.message || ''))) {
        const friendly = friendlyDuplicateError(err);
        if (friendly) throw new Error(friendly);
        throw err;
      }
      lastError = err;
    }
  }

  throw new Error(friendlyDuplicateError(lastError) || 'Could not create schedule. Please try again.');
};

/** Expand recurrence into concrete calendar dates (one schedule record per day). */
const expandOccurrenceDateKeys = (payload) => {
  const from = String(payload.effective_from || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_RECURRENCE);
  }
  let to = String(payload.effective_to || '').trim();
  if (!to) {
    to = addDaysToDateKey(from, DEFAULT_HORIZON_DAYS - 1);
  }
  if (to < from) {
    throw new Error('Effective to must be on or after effective from');
  }

  const recurrenceType = payload.recurrence_type;
  const daysOfWeek = recurrenceType === 'Weekly'
    ? (payload.days_of_week || []).filter((d) => WEEK_DAYS.includes(d))
    : [];
  const dayOfMonth = recurrenceType === 'Monthly'
    ? Number(payload.day_of_month) || Number(from.slice(8, 10)) || 1
    : null;

  const template = {
    effectiveFrom: from,
    effectiveTo: to,
    recurrenceType,
    daysOfWeek,
    dayOfMonth,
    timezone: resolveTimezone(payload.timezone),
  };

  const dates = [];
  let cur = from;
  while (cur <= to) {
    if (occursOnDateKey(template, cur)) dates.push(cur);
    cur = addDaysToDateKey(cur, 1);
  }
  return dates;
};

const createSchedule = async (req, payload) => {
  const agencyId = getAgencyId(req);
  const carePlan = await Model.CarePlanModel.findOne({ _id: payload.care_plan_id, agencyId });
  if (!carePlan) throw new Error(constants.MESSAGE.CARE_PLAN.NOT_FOUND);

  const clientId = payload.client_id || carePlan.clientId;
  const client = await Model.ClientModel.findOne({ _id: clientId, agencyId });
  if (!client) throw new Error(constants.MESSAGE.CLIENT.NOT_FOUND);

  const caregiver = await findAssignableCaregiver(agencyId, payload.caregiver_account_id);

  const recurrenceType = payload.recurrence_type;
  if (!RECURRENCE_TYPES.includes(recurrenceType)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_RECURRENCE);
  }

  if (recurrenceType === 'Weekly') {
    const daysOfWeek = (payload.days_of_week || []).filter((d) => WEEK_DAYS.includes(d));
    if (daysOfWeek.length === 0) {
      throw new Error(constants.MESSAGE.VISIT.DAYS_REQUIRED);
    }
  }

  // One VisitSchedule (+ visit) per calendar day so deleting one day does not wipe the series
  const dateKeys = expandOccurrenceDateKeys(payload);
  if (dateKeys.length === 0) {
    throw new Error('No visit days fall in the selected date range');
  }

  payload.start_time = normalizeHm(payload.start_time);
  payload.end_time = normalizeHm(payload.end_time);
  if (String(payload.start_time) === String(payload.end_time)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_TIME_RANGE);
  }

  const graceMinutes = Number(payload.grace_minutes) === 30 ? 30 : 15;
  const timezone = resolveTimezone(payload.timezone);
  const address = payload.address || formatAddress(client);
  const accountId = getAccountId(req);
  const clientName = `${client.firstName || ''} ${client.lastName || ''}`.trim();
  const caregiverName = caregiver.fullName || '';

  await purgeStaleVisitsForDates({
    agencyId,
    caregiverAccountId: caregiver._id,
    clientId: client._id,
    dateKeys,
  });

  await assertNoScheduleTimeConflicts({
    agencyId,
    caregiverAccountId: caregiver._id,
    clientId: client._id,
    dateKeys,
    startTime: payload.start_time,
    endTime: payload.end_time,
    timezone,
    graceMinutes,
  });

  // Bulk path: allocate codes once, insertMany schedules + visits (avoids N× sequential DB round-trips / timeouts)
  const leaveByDate = await getApprovedLeaveRequestMap(
    agencyId,
    caregiver._id,
    dateKeys[0],
    dateKeys[dateKeys.length - 1],
  );

  let scheduleNum = await peekNextCodeNumber(Model.VisitScheduleModel, agencyId, 'scheduleCode');
  let visitNum = await peekNextCodeNumber(Model.VisitModel, agencyId, 'visitCode');

  const scheduleDocs = dateKeys.map((dateKey) => ({
    agencyId,
    scheduleCode: formatCode('SCH', scheduleNum++),
    carePlanId: carePlan._id,
    clientId: client._id,
    caregiverAccountId: caregiver._id,
    serviceArea: payload.service_area || '',
    careNeedAreaKey: payload.care_need_area_key || '',
    clientName,
    caregiverName,
    planCode: carePlan.planCode || '',
    recurrenceType: 'Daily',
    daysOfWeek: [],
    dayOfMonth: null,
    startTime: payload.start_time,
    endTime: payload.end_time,
    graceMinutes,
    timezone,
    effectiveFrom: dateKey,
    effectiveTo: dateKey,
    status: payload.status || 'Active',
    notes: payload.notes || '',
    address,
    addressLat: payload.address_lat != null ? Number(payload.address_lat) : (client.homeLat ?? null),
    addressLng: payload.address_lng != null ? Number(payload.address_lng) : (client.homeLng ?? null),
    createdByAccountId: accountId,
  }));

  let createdSchedules;
  try {
    createdSchedules = await Model.VisitScheduleModel.insertMany(scheduleDocs, { ordered: true });
  } catch (err) {
    // Race on scheduleCode — fall back to sequential create (slower but safe)
    if (isDuplicateKeyError(err)) {
      const schedules = [];
      let generatedVisits = 0;
      for (const dateKey of dateKeys) {
        const { schedule, generated } = await createOneSchedule(req, {
          agencyId,
          carePlan,
          client,
          caregiver,
          payload,
          effectiveFrom: dateKey,
          effectiveTo: dateKey,
          recurrenceType: 'Daily',
          daysOfWeek: [],
          dayOfMonth: null,
        });
        schedules.push(formatSchedule(schedule));
        generatedVisits += generated.created;
      }
      const fallbackResult = {
        schedule: schedules[0] || null,
        schedules,
        created_count: schedules.length,
        generated_visits: generatedVisits,
      };
      emitScheduleCreatedNotification({
        agencyId,
        clientName,
        caregiverName,
        caregiverAccountId: caregiver._id,
        caregiverEmail: caregiver.email || '',
        generatedVisits,
        scheduleId: schedules[0]?.id || schedules[0]?._id,
        scheduleCode: schedules[0]?.scheduleCode,
        startTime: payload.start_time,
        endTime: payload.end_time,
        dateRangeLabel: dateKeys.length === 1
          ? dateKeys[0]
          : `${dateKeys[0]} – ${dateKeys[dateKeys.length - 1]}`,
      });
      return fallbackResult;
    }
    const friendly = friendlyDuplicateError(err);
    if (friendly) throw new Error(friendly);
    throw err;
  }

  const visitDocs = createdSchedules.map((schedule, index) => {
    const dateKey = dateKeys[index];
    const visitCode = formatCode('VST', visitNum++);
    return applyLeaveToPayload(
      buildVisitPayload(schedule, dateKey, visitCode),
      leaveByDate,
      dateKey,
    );
  });

  let generatedVisits = 0;
  try {
    const visits = await Model.VisitModel.insertMany(visitDocs, { ordered: false });
    generatedVisits = visits.length;
  } catch (err) {
    // ordered:false still throws BulkWriteError but inserts non-dup docs
    if (err?.insertedDocs?.length) {
      generatedVisits = err.insertedDocs.length;
    } else if (err?.result?.result?.nInserted != null) {
      generatedVisits = err.result.result.nInserted;
    } else if (isDuplicateKeyError(err)) {
      // Partial success — count how many visits exist for these schedules
      generatedVisits = await Model.VisitModel.countDocuments({
        scheduleId: { $in: createdSchedules.map((s) => s._id) },
      });
    } else {
      throw err;
    }
  }

  const schedules = createdSchedules.map((s) => formatSchedule(s));
  const result = {
    schedule: schedules[0] || null,
    schedules,
    created_count: schedules.length,
    generated_visits: generatedVisits,
  };

  recordCaregiverActivity({
    agencyId,
    caregiverAccountId: caregiver._id,
    caregiverName,
    activityType: 'Schedule',
    action: 'schedule.created',
    activity: 'Schedule created',
    related: clientName ? `Client: ${clientName}` : '',
    detail: `${dateKeys.length} day(s), ${payload.start_time}–${payload.end_time}`,
    status: 'Completed',
    entityType: 'VisitSchedule',
    entityId: createdSchedules[0]?._id,
  });

  emitScheduleCreatedNotification({
    agencyId,
    clientName,
    caregiverName,
    caregiverAccountId: caregiver._id,
    caregiverEmail: caregiver.email || '',
    generatedVisits,
    scheduleId: createdSchedules[0]?._id,
    scheduleCode: schedules[0]?.scheduleCode,
    startTime: payload.start_time,
    endTime: payload.end_time,
    dateRangeLabel: dateKeys.length === 1
      ? dateKeys[0]
      : `${dateKeys[0]} – ${dateKeys[dateKeys.length - 1]}`,
  });

  return result;
};


const occurrenceDateKeys = (row) => {
  const keys = [];
  let cur = row.effectiveFrom;
  const to = row.effectiveTo || row.effectiveFrom;
  while (cur && to && cur <= to) {
    if (occursOnDateKey(row, cur)) keys.push(cur);
    cur = addDaysToDateKey(cur, 1);
    if (keys.length > 400) break;
  }
  return keys;
};

const updateSchedule = async (req, id, payload) => {
  const agencyId = getAgencyId(req);
  const schedule = await Model.VisitScheduleModel.findOne({ _id: id, agencyId });
  if (!schedule) throw new Error(constants.MESSAGE.VISIT.SCHEDULE_NOT_FOUND);

  const prevStart = normalizeHm(schedule.startTime);
  const prevEnd = normalizeHm(schedule.endTime);
  const prevTz = resolveTimezone(schedule.timezone);
  const prevGrace = schedule.graceMinutes;
  const prevCaregiverId = schedule.caregiverAccountId;

  if (payload.caregiver_account_id) {
    const sameCaregiver = String(payload.caregiver_account_id) === String(schedule.caregiverAccountId);
    const caregiver = sameCaregiver
      ? await Model.AgencyAccountModel.findOne({
          _id: payload.caregiver_account_id,
          agencyId,
          role: 'CAREGIVER',
        })
      : await findAssignableCaregiver(agencyId, payload.caregiver_account_id);
    if (!caregiver) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);
    schedule.caregiverAccountId = caregiver._id;
    schedule.caregiverName = caregiver.fullName || '';
  }

  if (payload.recurrence_type) {
    if (!RECURRENCE_TYPES.includes(payload.recurrence_type)) {
      throw new Error(constants.MESSAGE.VISIT.INVALID_RECURRENCE);
    }
    schedule.recurrenceType = payload.recurrence_type;
  }
  if (payload.days_of_week) {
    schedule.daysOfWeek = payload.days_of_week.filter((d) => WEEK_DAYS.includes(d));
  }
  if (payload.day_of_month != null) schedule.dayOfMonth = Number(payload.day_of_month) || null;
  if (payload.start_time) schedule.startTime = normalizeHm(payload.start_time);
  if (payload.end_time) schedule.endTime = normalizeHm(payload.end_time);
  if (payload.grace_minutes != null) {
    schedule.graceMinutes = Number(payload.grace_minutes) === 30 ? 30 : 15;
  }
  if (payload.timezone !== undefined) {
    schedule.timezone = resolveTimezone(payload.timezone);
  }
  if (payload.effective_from) schedule.effectiveFrom = payload.effective_from;
  if (payload.effective_to !== undefined) schedule.effectiveTo = payload.effective_to || '';
  if (payload.service_area !== undefined) schedule.serviceArea = payload.service_area || '';
  if (payload.notes !== undefined) schedule.notes = payload.notes || '';
  if (payload.address !== undefined) schedule.address = payload.address || '';
  if (payload.address_lat !== undefined) {
    schedule.addressLat = payload.address_lat == null || payload.address_lat === ''
      ? null
      : Number(payload.address_lat);
  }
  if (payload.address_lng !== undefined) {
    schedule.addressLng = payload.address_lng == null || payload.address_lng === ''
      ? null
      : Number(payload.address_lng);
  }
  if (payload.status && SCHEDULE_STATUSES.includes(payload.status)) {
    schedule.status = payload.status;
  }

  if (String(schedule.startTime) === String(schedule.endTime)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_TIME_RANGE);
  }

  const caregiverChanged = String(schedule.caregiverAccountId) !== String(prevCaregiverId);
  const timeChanged = normalizeHm(schedule.startTime) !== prevStart
    || normalizeHm(schedule.endTime) !== prevEnd
    || resolveTimezone(schedule.timezone) !== prevTz
    || Number(schedule.graceMinutes) !== Number(prevGrace);

  let siblingSchedules = [];
  if (timeChanged && !caregiverChanged) {
    const siblingRows = await Model.VisitScheduleModel.find({
      agencyId,
      caregiverAccountId: prevCaregiverId,
      clientId: schedule.clientId,
      carePlanId: schedule.carePlanId,
      status: { $in: ['Active', 'Paused'] },
      _id: { $ne: schedule._id },
    });
    siblingSchedules = siblingRows.filter((row) => (
      normalizeHm(row.startTime) === prevStart
      && normalizeHm(row.endTime) === prevEnd
      && resolveTimezone(row.timezone) === prevTz
      && String(row.careNeedAreaKey || '') === String(schedule.careNeedAreaKey || '')
    ));
  }

  {
    const conflictDates = [...new Set([
      ...occurrenceDateKeys(schedule),
      ...siblingSchedules.flatMap((row) => occurrenceDateKeys(row)),
    ])];
    if (conflictDates.length) {
      await assertNoScheduleTimeConflicts({
        agencyId,
        caregiverAccountId: schedule.caregiverAccountId,
        clientId: schedule.clientId,
        dateKeys: conflictDates,
        startTime: schedule.startTime,
        endTime: schedule.endTime,
        timezone: schedule.timezone,
        graceMinutes: schedule.graceMinutes || 15,
        excludeScheduleIds: [schedule._id, ...siblingSchedules.map((row) => row._id)],
      });
    }
  }

  await schedule.save();

  if (siblingSchedules.length) {
    await Model.VisitScheduleModel.updateMany(
      { _id: { $in: siblingSchedules.map((row) => row._id) }, agencyId },
      {
        $set: {
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          timezone: schedule.timezone,
          graceMinutes: schedule.graceMinutes,
        },
      },
    );
    siblingSchedules.forEach((row) => {
      row.startTime = schedule.startTime;
      row.endTime = schedule.endTime;
      row.timezone = schedule.timezone;
      row.graceMinutes = schedule.graceMinutes;
    });
  }

  let refreshed = 0;
  const toRefresh = ['Active', 'Paused'].includes(schedule.status)
    ? [schedule, ...siblingSchedules]
    : siblingSchedules;
  if (toRefresh.length) {
    refreshed = await refreshVisitWindowsForSchedules(toRefresh);
  }

  let generated = { created: 0 };
  if (schedule.status === 'Active') {
    generated = await generateVisitsForSchedule(schedule);
  }

  return {
    schedule: formatSchedule(schedule),
    generated_visits: generated.created,
    refreshed_visits: refreshed,
  };
};

const getScheduleStats = async (req) => {
  const agencyId = getAgencyId(req);
  await markMissedVisits(agencyId);
  const [schedules, visits] = await Promise.all([
    Model.VisitScheduleModel.find({ agencyId }),
    Model.VisitModel.find({ agencyId }),
  ]);
  return {
    schedules_total: schedules.length,
    schedules_active: schedules.filter((s) => s.status === 'Active').length,
    visits_today: visits.filter((v) => v.scheduledDate === toDateKey(new Date())).length,
    visits_scheduled: visits.filter((v) => v.status === 'Scheduled').length,
    visits_in_progress: visits.filter((v) => v.status === 'InProgress').length,
    visits_completed: visits.filter((v) => v.status === 'Completed').length,
    visits_missed: visits.filter((v) => v.status === 'Missed').length,
  };
};

const getSchedules = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  const filter = { agencyId };
  if (query.status && query.status !== 'All') filter.status = query.status;
  if (query.caregiver_id) filter.caregiverAccountId = query.caregiver_id;
  if (query.client_id) filter.clientId = query.client_id;
  if (query.care_plan_id) filter.carePlanId = query.care_plan_id;

  const list = await Model.VisitScheduleModel.find(filter).sort({ createdAt: -1 });
  return list.map(formatSchedule);
};

const getScheduleById = async (req, id) => {
  const agencyId = getAgencyId(req);
  const schedule = await Model.VisitScheduleModel.findOne({ _id: id, agencyId });
  if (!schedule) throw new Error(constants.MESSAGE.VISIT.SCHEDULE_NOT_FOUND);
  return formatSchedule(schedule);
};

const removeSchedule = async (req, id) => {
  const agencyId = getAgencyId(req);
  const schedule = await Model.VisitScheduleModel.findOne({ _id: id, agencyId });
  if (!schedule) throw new Error(constants.MESSAGE.VISIT.SCHEDULE_NOT_FOUND);

  await deleteOpenVisitsForSchedules(agencyId, [schedule._id]);
  const remaining = await Model.VisitModel.countDocuments({ scheduleId: schedule._id });
  if (remaining) {
    throw new Error('Cannot delete this schedule while a visit is in progress or completed.');
  }
  await Model.VisitScheduleModel.deleteOne({ _id: schedule._id });
  return { id: String(id) };
};

/** Delete a single calendar day visit (and its one-day schedule when applicable). */
const removeVisit = async (req, id, options = {}) => {
  const agencyId = getAgencyId(req);
  const scope = String(options.scope || req.query?.scope || 'day').toLowerCase() === 'series'
    ? 'series'
    : 'day';

  const visit = await Model.VisitModel.findOne({ _id: id, agencyId });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);

  if (['InProgress', 'Completed'].includes(visit.status)) {
    throw new Error('Cannot delete an in-progress or completed visit');
  }

  const schedule = visit.scheduleId
    ? await Model.VisitScheduleModel.findOne({ _id: visit.scheduleId, agencyId })
    : null;

  if (scope === 'series' && schedule) {
    return removeVisitSeries(req, visit, schedule);
  }

  const isSingleDaySchedule = Boolean(
    schedule
    && schedule.effectiveFrom
    && (!schedule.effectiveTo || schedule.effectiveFrom === schedule.effectiveTo),
  );

  if (isSingleDaySchedule) {
    await deleteOpenVisitsForSchedules(agencyId, [schedule._id]);
    const remaining = await Model.VisitModel.countDocuments({ scheduleId: schedule._id });
    if (!remaining) {
      await Model.VisitScheduleModel.deleteOne({ _id: schedule._id });
    }
    return {
      id: String(id),
      schedule_id: String(schedule._id),
      deleted_schedule: !remaining,
      scope: 'day',
      deleted_count: 1,
    };
  }

  // Legacy multi-day schedule: remove this day so it can be scheduled again
  if (!visit.checkInAt && !visit.invoiced) {
    await visit.deleteOne();
  } else {
    visit.status = 'Cancelled';
    await visit.save();
  }
  return {
    id: String(id),
    schedule_id: schedule ? String(schedule._id) : null,
    deleted_schedule: false,
    scope: 'day',
    deleted_count: 1,
  };
};

/**
 * Delete the full "row" of matching one-day schedules (same client, caregiver, care plan, times).
 * Skips days that are InProgress / Completed.
 */
const LOCKED_COVER_STATUSES = ['InProgress', 'Completed'];

const reassignCoverage = async (req, payload = {}) => {
  const agencyId = getAgencyId(req);
  const visitIds = [...new Set((payload.visit_ids || payload.visitIds || []).map((id) => String(id)).filter(Boolean))];
  const caregiverId = payload.caregiver_account_id || payload.caregiverAccountId;
  const reason = String(payload.reason || '').trim();
  if (!visitIds.length) throw new Error('Select at least one visit day');
  if (!caregiverId) throw new Error('Select a replacement caregiver');

  const replacement = await findAssignableCaregiver(agencyId, caregiverId);

  const visits = await Model.VisitModel.find({ _id: { $in: visitIds }, agencyId });
  if (visits.length !== visitIds.length) throw new Error('One or more visits were not found');

  const clientIds = new Set(visits.map((v) => String(v.clientId)));
  if (clientIds.size !== 1) throw new Error('Cover visits for one client at a time');

  const blocked = visits.filter((v) => v.checkInAt || LOCKED_COVER_STATUSES.includes(v.status) || v.invoiced);
  if (blocked.length) {
    throw new Error('A visit that is already clocked, completed, or invoiced cannot be reassigned');
  }

  const same = visits.filter((v) => String(v.caregiverAccountId) === String(replacement._id));
  if (same.length) throw new Error('Those days are already assigned to this caregiver');

  const accountId = getAccountId(req);
  const moved = [];
  const evvCreated = [];
  const schedules = await Model.VisitScheduleModel.find({
    _id: { $in: visits.map((v) => v.scheduleId).filter(Boolean) },
    agencyId,
  });
  const scheduleById = new Map(schedules.map((s) => [String(s._id), s]));

  for (const visit of visits) {
    const schedule = scheduleById.get(String(visit.scheduleId));
    if (!schedule) continue;
    await assertNoScheduleTimeConflicts({
      agencyId,
      caregiverAccountId: replacement._id,
      clientId: visit.clientId,
      dateKeys: [visit.scheduledDate],
      startTime: schedule.startTime,
      endTime: schedule.endTime,
      timezone: visit.timezone || schedule.timezone,
      graceMinutes: visit.graceMinutes || schedule.graceMinutes || 15,
      excludeScheduleIds: [visit.scheduleId],
    });
  }

  for (const visit of visits) {
    const fromId = visit.caregiverAccountId;
    const fromName = visit.caregiverName || '';
    visit.coverageHistory = visit.coverageHistory || [];
    visit.coverageHistory.push({
      at: new Date(),
      fromCaregiverAccountId: fromId,
      fromCaregiverName: fromName,
      toCaregiverAccountId: replacement._id,
      toCaregiverName: replacement.fullName || '',
      reason,
      byAccountId: accountId || null,
    });
    visit.caregiverAccountId = replacement._id;
    visit.caregiverName = replacement.fullName || '';
    visit.coverageReason = reason;
    if (visit.status === 'Leave' && visit.leaveSource !== 'holiday') {
      visit.status = 'Scheduled';
      visit.leaveSource = '';
      visit.holidayId = null;
      visit.leaveRequestId = null;
      visit.leaveLabel = '';
    }
    await visit.save();

    if (visit.scheduleId) {
      await Model.VisitScheduleModel.updateOne(
        { _id: visit.scheduleId, agencyId },
        {
          $set: {
            caregiverAccountId: replacement._id,
            caregiverName: replacement.fullName || '',
            coverageReason: reason,
          },
        },
      );
    }

    const carePlan = await Model.CarePlanModel.findOne({ _id: visit.carePlanId, agencyId });
    const client = await Model.ClientModel.findOne({ _id: visit.clientId, agencyId });
    let evv = null;
    if (carePlan && client) {
      evv = await ensureCoverageEnrollment(agencyId, {
        carePlan,
        client,
        caregiver: replacement,
        serviceAreaKey: visit.careNeedAreaKey || visit.serviceArea || 'coverage',
        serviceArea: visit.serviceArea || visit.careNeedAreaKey || 'Coverage',
        accountId,
        dateKey: visit.scheduledDate,
      });
      if (evv.created) evvCreated.push(String(evv.enrollment._id));
    }

    moved.push(formatVisit(visit));
  }

  return {
    visits: moved,
    evvCreatedCount: evvCreated.length,
    caregiverName: replacement.fullName || '',
  };
};

const removeVisitSeries = async (req, visit, schedule) => {
  const agencyId = getAgencyId(req);
  const fingerprint = {
    agencyId,
    caregiverAccountId: schedule.caregiverAccountId,
    clientId: schedule.clientId,
    carePlanId: schedule.carePlanId,
    startTime: schedule.startTime,
    endTime: schedule.endTime,
    timezone: schedule.timezone || resolveTimezone(''),
  };

  const siblingSchedules = await Model.VisitScheduleModel.find(fingerprint).select('_id').lean();
  const scheduleIds = siblingSchedules.map((s) => s._id);

  // Always include the current schedule even if fingerprint mismatch on older rows
  if (!scheduleIds.some((sid) => String(sid) === String(schedule._id))) {
    scheduleIds.push(schedule._id);
  }

  const protectedVisits = await Model.VisitModel.find({
    agencyId,
    scheduleId: { $in: scheduleIds },
    status: { $in: ['InProgress', 'Completed'] },
  }).select('scheduleId').lean();
  const protectedScheduleIds = new Set(protectedVisits.map((v) => String(v.scheduleId)));

  const deletableScheduleIds = scheduleIds.filter((sid) => !protectedScheduleIds.has(String(sid)));

  let deletedVisits = 0;
  if (deletableScheduleIds.length) {
    deletedVisits = await deleteOpenVisitsForSchedules(agencyId, deletableScheduleIds);
    const leftover = await Model.VisitModel.find({
      scheduleId: { $in: deletableScheduleIds },
    }).select('scheduleId').lean();
    const leftoverScheduleIds = new Set(leftover.map((row) => String(row.scheduleId)));
    const emptyScheduleIds = deletableScheduleIds.filter((sid) => !leftoverScheduleIds.has(String(sid)));
    if (emptyScheduleIds.length) {
      await Model.VisitScheduleModel.deleteMany({
        _id: { $in: emptyScheduleIds },
        agencyId,
      });
    }
  }

  // Cancel remaining open visits on protected schedules that still match the series times
  // (leave InProgress/Completed alone; cancel future Scheduled siblings on same protected schedule if any)
  // — single-day model means protected schedule = that day only, so nothing else to cancel.

  if (!deletedVisits && protectedScheduleIds.size) {
    throw new Error('Cannot delete series — visits are already in progress or completed. Delete open days individually.');
  }

  return {
    id: String(visit._id),
    schedule_id: String(schedule._id),
    deleted_schedule: true,
    scope: 'series',
    deleted_count: deletedVisits,
    deleted_schedules: deletableScheduleIds.length,
    skipped_protected: protectedScheduleIds.size,
  };
};

const VISIT_LIST_PROJECTION = {
  agencyId: 1,
  visitCode: 1,
  scheduleId: 1,
  carePlanId: 1,
  clientId: 1,
  caregiverAccountId: 1,
  serviceArea: 1,
  careNeedAreaKey: 1,
  clientName: 1,
  caregiverName: 1,
  address: 1,
  timezone: 1,
  scheduledDate: 1,
  scheduledStartAt: 1,
  scheduledEndAt: 1,
  earliestCheckInAt: 1,
  latestCheckInAt: 1,
  lateCheckInUntil: 1,
  graceMinutes: 1,
  status: 1,
  checkInAt: 1,
  checkOutAt: 1,
  checkInMethod: 1,
  checkOutMethod: 1,
  lateCheckIn: 1,
  exceptionReason: 1,
  notes: 1,
  leaveSource: 1,
  holidayId: 1,
  leaveRequestId: 1,
  leaveLabel: 1,
  isTimerRunning: 1,
  billableMinutes: 1,
  hourlyRateSnapshot: 1,
  amountSnapshot: 1,
  invoiceId: 1,
  invoiced: 1,
  geoWarning: 1,
  exceptionResolved: 1,
  approvalStatus: 1,
  approvedBy: 1,
  approvedByName: 1,
  approvedAt: 1,
  rejectionReason: 1,
  createdAt: 1,
  updatedAt: 1,
};

const buildVisitListFilter = (agencyId, query = {}) => {
  const filter = { agencyId };
  if (query.status && query.status !== 'All') filter.status = query.status;
  if (query.caregiver_id) filter.caregiverAccountId = query.caregiver_id;
  if (query.client_id) filter.clientId = query.client_id;
  if (query.schedule_id) filter.scheduleId = query.schedule_id;
  if (query.date) filter.scheduledDate = query.date;
  if (query.from || query.to) {
    filter.scheduledDate = {};
    if (query.from) filter.scheduledDate.$gte = query.from;
    if (query.to) filter.scheduledDate.$lte = query.to;
  }

  const evvMode = String(query.evv_mode || query.evvMode || '').toLowerCase();
  if (evvMode === 'alerts') {
    filter.$or = [
      { lateCheckIn: true },
      { status: { $in: ['Exception', 'Missed'] } },
      { approvalStatus: 'Rejected' },
    ];
  } else if (evvMode === 'unverified') {
    filter.status = { $in: ['Scheduled', 'Late', 'InProgress'] };
    filter.checkOutAt = null;
  }

  const evvStatus = String(query.evv_status || query.evvStatus || '').trim();
  if (evvStatus && evvStatus !== 'All' && evvStatus !== 'Alerts') {
    if (evvStatus === 'Pending Approval') {
      filter.checkOutAt = { $ne: null };
      filter.approvalStatus = { $in: ['Pending', 'None'] };
    } else if (evvStatus === 'Verified') {
      filter.checkOutAt = { $ne: null };
      filter.approvalStatus = 'Approved';
    } else if (evvStatus === 'Rejected') {
      filter.approvalStatus = 'Rejected';
    } else if (evvStatus === 'Exception') {
      filter.$or = [{ lateCheckIn: true }, { status: 'Exception' }];
    } else if (evvStatus === 'Missed') {
      filter.status = 'Missed';
    } else if (evvStatus === 'In Progress') {
      filter.status = 'InProgress';
      filter.checkOutAt = null;
    } else if (evvStatus === 'Scheduled') {
      filter.status = { $in: ['Scheduled', 'Late'] };
      filter.checkOutAt = null;
    } else if (evvStatus === 'Unverified') {
      filter.status = { $in: ['Scheduled', 'Late', 'InProgress'] };
      filter.checkOutAt = null;
    }
  }

  if (query.search) {
    const regex = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchClause = {
      $or: [
        { visitCode: regex },
        { clientName: regex },
        { caregiverName: regex },
        { serviceArea: regex },
        { exceptionReason: regex },
        { rejectionReason: regex },
      ],
    };
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, searchClause];
      delete filter.$or;
    } else {
      Object.assign(filter, searchClause);
    }
  }

  return filter;
};

const countWith = (baseFilter, extra) =>
  Model.VisitModel.countDocuments({ $and: [baseFilter, extra] });

const buildVisitSummary = async (filter) => {
  const [
    total,
    verified,
    pending,
    missed,
    rejected,
    exceptions,
    unverified,
  ] = await Promise.all([
    Model.VisitModel.countDocuments(filter),
    countWith(filter, { checkOutAt: { $ne: null }, approvalStatus: 'Approved' }),
    countWith(filter, {
      checkOutAt: { $ne: null },
      $or: [{ approvalStatus: 'Pending' }, { approvalStatus: 'None' }, { approvalStatus: { $exists: false } }],
    }),
    countWith(filter, { status: 'Missed' }),
    countWith(filter, { approvalStatus: 'Rejected' }),
    countWith(filter, { lateCheckIn: true }),
    countWith(filter, {
      status: { $in: ['Scheduled', 'Late', 'InProgress'] },
      checkOutAt: null,
    }),
  ]);

  return {
    total,
    verified,
    pending,
    exceptions,
    missed,
    rejected,
    unverified,
  };
};

const getVisits = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  await markMissedVisits(agencyId);
  const filter = buildVisitListFilter(agencyId, query);
  const wantsPagination = query.page != null || query.limit != null || query.paginate === '1' || query.paginate === 'true';

  if (!wantsPagination) {
    const list = await Model.VisitModel.find(filter)
      .select(VISIT_LIST_PROJECTION)
      .sort({ scheduledStartAt: 1 })
      .lean();
    await applyLiveCaregiverNames(list);
    await reconcileLeaveVisits(list);
    return list.map((doc) => formatVisit(doc));
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 5));
  const includeSummary = query.summary === '1' || query.summary === 'true' || query.include_summary === '1';

  const [total, list, summary] = await Promise.all([
    Model.VisitModel.countDocuments(filter),
    Model.VisitModel.find(filter)
      .select(VISIT_LIST_PROJECTION)
      .sort({ scheduledStartAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    includeSummary ? buildVisitSummary(filter) : Promise.resolve(undefined),
  ]);

  await applyLiveCaregiverNames(list);
  await reconcileLeaveVisits(list);

  return {
    list: list.map((doc) => formatVisit(doc)),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit) || 1),
      from: total === 0 ? 0 : (page - 1) * limit + 1,
      to: Math.min(page * limit, total),
    },
    summary,
  };
};

const getCarePlanScheduleSources = async (req, carePlanId) => {
  const agencyId = getAgencyId(req);
  const plan = await Model.CarePlanModel.findOne({ _id: carePlanId, agencyId })
    .populate('clientId');
  if (!plan) throw new Error(constants.MESSAGE.CARE_PLAN.NOT_FOUND);

  const client = plan.clientId;
  const needs = (plan.formData?.careNeeds || []).filter((n) => n.responsibleStaffId);
  const caregiverIds = [...new Set(needs.map((n) => String(n.responsibleStaffId)))];
  const caregivers = await Model.AgencyAccountModel.find({
    _id: { $in: caregiverIds },
    agencyId,
    role: 'CAREGIVER',
    status: { $ne: 'Inactive' },
  });
  const byId = {};
  caregivers.forEach((c) => { byId[String(c._id)] = c; });
  const assignableNeeds = needs.filter((need) => byId[String(need.responsibleStaffId)]);

  return {
    care_plan: {
      id: String(plan._id),
      plan_code: plan.planCode,
      status: plan.status,
    },
    client: client
      ? {
          id: String(client._id),
          name: `${client.firstName || ''} ${client.lastName || ''}`.trim(),
          address: formatAddress(client),
          preferred_days: client.preferredDays || [],
          preferred_times: client.preferredTimes || [],
          care_frequency: client.careFrequency || '',
        }
      : null,
    care_needs: assignableNeeds.map((need) => ({
      area_key: need.areaKey || '',
      area_label: need.areaLabel || '',
      frequency: need.frequency || '',
      caregiver_account_id: String(need.responsibleStaffId),
      caregiver_name: byId[String(need.responsibleStaffId)]?.fullName
        || need.responsibleStaff
        || '',
      schedule_days: need.scheduleDays || [],
      start_time: need.startTime || '',
      end_time: need.endTime || '',
      grace_minutes: need.graceMinutes || 15,
    })),
  };
};

const getCaregiverVisits = async (req, query = {}) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  await markMissedVisits(agencyId);

  const filter = {
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
  };
  if (query.status && query.status !== 'All') filter.status = query.status;
  if (query.date) filter.scheduledDate = query.date;
  if (query.from || query.to) {
    filter.scheduledDate = {};
    if (query.from) filter.scheduledDate.$gte = query.from;
    if (query.to) filter.scheduledDate.$lte = query.to;
  } else if (!query.date) {
    const today = toDateKey(new Date());
    const end = new Date();
    end.setDate(end.getDate() + 14);
    filter.scheduledDate = { $gte: today, $lte: toDateKey(end) };
  }

  const list = await Model.VisitModel.find(filter).sort({ scheduledStartAt: 1 });
  await reconcileLeaveVisits(list);
  return list.map(formatVisit);
};

const getClientVisits = async (req, query = {}) => {
  const account = req.client;
  if (!account) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  const agencyId = account.agencyId?._id || account.agencyId;
  const clientId = account.clientId?._id || account.clientId;
  if (!agencyId || !clientId) throw new Error(constants.MESSAGE.CLIENT.NOT_FOUND);

  await markMissedVisits(agencyId);

  const filter = {
    agencyId,
    clientId,
  };
  if (query.status && query.status !== 'All') filter.status = query.status;
  if (query.date) filter.scheduledDate = query.date;
  if (query.from || query.to) {
    filter.scheduledDate = {};
    if (query.from) filter.scheduledDate.$gte = query.from;
    if (query.to) filter.scheduledDate.$lte = query.to;
  } else if (!query.date) {
    const today = toDateKey(new Date());
    const end = new Date();
    end.setDate(end.getDate() + 14);
    filter.scheduledDate = { $gte: today, $lte: toDateKey(end) };
  }

  const list = await Model.VisitModel.find(filter).sort({ scheduledStartAt: 1 });
  return list.map(formatVisit);
};

const checkInVisit = async (req, visitId, payload = {}) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const caregiverId = caregiver._id || caregiver.id;
  const visit = await Model.VisitModel.findOne({
    _id: visitId,
    agencyId,
    caregiverAccountId: caregiverId,
  });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  await reconcileLeaveVisits([visit]);
  if (visit.status === 'Leave') {
    throw new Error(constants.MESSAGE.VISIT.ON_LEAVE);
  }
  if (visit.checkInAt) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_CHECK_IN);
  }
  if (!['Scheduled', 'Late', 'Missed'].includes(visit.status)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_CHECK_IN);
  }

  const otherActive = await Model.VisitModel.findOne({
    agencyId,
    caregiverAccountId: caregiverId,
    isTimerRunning: true,
    _id: { $ne: visit._id },
  });
  if (otherActive) {
    throw new Error(constants.MESSAGE.VISIT.TIMER_ACTIVE_ELSEWHERE);
  }

  await assertVerifiedEnrollment(
    agencyId,
    visit.caregiverAccountId,
    visit.carePlanId,
    visit.careNeedAreaKey || '',
  );

  const now = new Date();
  if (now < visit.earliestCheckInAt) {
    throw new Error(constants.MESSAGE.VISIT.TOO_EARLY);
  }

  const lateUntil = resolveLateCheckInUntil(visit);
  if (!visit.lateCheckInUntil && lateUntil) {
    visit.lateCheckInUntil = lateUntil;
  }
  if (lateUntil && now > lateUntil) {
    visit.status = 'Missed';
    await visit.save();
    throw new Error(constants.MESSAGE.VISIT.TOO_LATE);
  }

  // Soft geofence
  const settings = await getOrCreateEvvSettings(agencyId);
  const lat = payload.lat != null ? Number(payload.lat) : null;
  const lng = payload.lng != null ? Number(payload.lng) : null;
  let clientGeofenceRadius = null;
  let clientGeofencePath = [];
  let clientGeofenceShape = 'circle';
  if (visit.clientId) {
    const client = await Model.ClientModel.findById(visit.clientId)
      .select('homeLat homeLng geofenceRadiusMeters geofenceShape geofencePath');
    if ((!visit.addressLat || !visit.addressLng) && client?.homeLat != null && client?.homeLng != null) {
      visit.addressLat = client.homeLat;
      visit.addressLng = client.homeLng;
    }
    if (client?.geofenceRadiusMeters != null) {
      clientGeofenceRadius = Number(client.geofenceRadiusMeters);
    }
    clientGeofenceShape = client?.geofenceShape || 'circle';
    clientGeofencePath = normalizeGeofencePath(client?.geofencePath);
  }
  visit.geoWarning = '';
  visit.geoDistanceMeters = null;
  visit.geoWithinFence = null;
  const hasCustomFence = ['rectangle', 'polygon'].includes(clientGeofenceShape) && clientGeofencePath.length >= 3;
  if (
    settings.geoEnforcement !== 'off'
    && lat != null && lng != null
    && visit.addressLat != null && visit.addressLng != null
  ) {
    const distance = haversineMeters(lat, lng, visit.addressLat, visit.addressLng);
    const radius = (Number.isFinite(clientGeofenceRadius) && clientGeofenceRadius >= 10)
      ? clientGeofenceRadius
      : (Number(settings.geoRadiusMeters) || 500);
    visit.geoDistanceMeters = Math.round(distance);
    visit.geoWithinFence = hasCustomFence
      ? pointInPolygon(lat, lng, clientGeofencePath)
      : distance <= radius;
    if (!visit.geoWithinFence) {
      const msg = hasCustomFence
        ? `Check-in is outside the client geofence (${Math.round(distance)}m from home)`
        : `Check-in is ${Math.round(distance)}m from client home (allowed ${radius}m)`;
      if (settings.geoEnforcement === 'block') {
        throw new Error(constants.MESSAGE.VISIT.GEO_BLOCKED);
      }
      visit.geoWarning = msg;
    }
  }

  const late = now > visit.latestCheckInAt;
  visit.checkInAt = now;
  visit.checkInMethod = payload.method || 'Mobile App';
  visit.checkInLat = lat;
  visit.checkInLng = lng;
  visit.lateCheckIn = late;
  visit.status = late ? 'Exception' : 'InProgress';
  visit.isTimerRunning = true;
  visit.lastSegmentStartAt = now;
  visit.elapsedSeconds = 0;
  visit.clockLogs = [{
    type: 'clock-in',
    at: now,
    lat,
    lng,
    note: late ? 'Late check-in' : (visit.geoWarning || ''),
  }];
  if (late) {
    visit.exceptionReason = payload.exception_reason
      || `Checked in after ${visit.graceMinutes || 15}-minute grace window`;
    visit.exceptionAudit = [{
      at: now,
      byAccountId: caregiverId,
      byName: caregiver.fullName || caregiver.name || '',
      action: 'late_check_in',
      note: visit.exceptionReason,
    }];
  }
  await visit.save();

  recordCaregiverActivity({
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
    caregiverName: caregiver.fullName || caregiver.name || visit.caregiverName || '',
    activityType: 'Worklog',
    action: 'visit.check_in',
    activity: 'Worklog check-in',
    related: visit.clientName ? `Client: ${visit.clientName}` : '',
    detail: late ? 'Late check-in' : 'Check-in recorded',
    status: 'Recorded',
    entityType: 'Visit',
    entityId: visit._id,
  });

  emitVisitClockNotification({
    agencyId,
    visit,
    event: 'checkin',
    late,
  });

  return formatVisit(visit, { now });
};

const checkOutVisit = async (req, visitId, payload = {}) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const visit = await Model.VisitModel.findOne({
    _id: visitId,
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
  });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  if (visit.checkOutAt) {
    throw new Error(constants.MESSAGE.VISIT.ALREADY_CHECKED_OUT);
  }
  if (!visit.checkInAt) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_CHECK_OUT);
  }
  if (!['InProgress', 'Exception'].includes(visit.status)) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_CHECK_OUT);
  }

  const now = new Date();
  if (now < visit.checkInAt) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_CHECK_OUT);
  }

  const liveElapsed = computeLiveElapsedSeconds(visit, now);
  visit.elapsedSeconds = liveElapsed;
  visit.billableSeconds = liveElapsed;
  visit.billableMinutes = Math.max(1, Math.round(liveElapsed / 60));
  const rate = await resolveHourlyRate(visit.carePlanId);
  visit.hourlyRateSnapshot = rate;
  visit.amountSnapshot = Number(((visit.billableMinutes / 60) * rate).toFixed(2));

  visit.checkOutAt = now;
  visit.checkOutMethod = payload.method || 'Mobile App';
  visit.checkOutLat = payload.lat ?? null;
  visit.checkOutLng = payload.lng ?? null;
  visit.notes = payload.notes || visit.notes || '';
  visit.isTimerRunning = false;
  visit.lastSegmentStartAt = null;
  visit.clockLogs = [
    ...(visit.clockLogs || []),
    {
      type: 'clock-out',
      at: now,
      lat: payload.lat ?? null,
      lng: payload.lng ?? null,
      note: '',
    },
  ];
  // Late visits stay Exception (red for agency) but are fully ended via checkOutAt.
  visit.status = visit.lateCheckIn ? 'Exception' : 'Completed';
  visit.approvalStatus = 'Pending';
  visit.approvedBy = null;
  visit.approvedByName = '';
  visit.approvedAt = null;
  visit.rejectionReason = '';
  visit.approvalNotes = '';
  await visit.save();

  recordCaregiverActivity({
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
    caregiverName: caregiver.fullName || caregiver.name || visit.caregiverName || '',
    activityType: 'Worklog',
    action: 'visit.check_out',
    activity: 'Worklog check-out',
    related: visit.clientName ? `Client: ${visit.clientName}` : '',
    detail: 'Check-out recorded',
    status: 'Recorded',
    entityType: 'Visit',
    entityId: visit._id,
  });

  emitVisitClockNotification({
    agencyId,
    visit,
    event: 'checkout',
  });

  return formatVisit(visit, { now });
};

/** In-app notify agency (owners + EVV staff) on caregiver clock-in / clock-out. */
const emitVisitClockNotification = ({ agencyId, visit, event, late = false }) => {
  if (!agencyId || !visit) return;

  NotificationService.emit(async () => {
    const agency = await Model.AgencyModel.findById(agencyId).select('name').lean();
    const agencyName = agency?.name || 'Agency';
    const caregiverName = visit.caregiverName || 'Caregiver';
    const clientName = visit.clientName || 'client';
    const visitCode = visit.visitCode || '';
    const service = visit.serviceArea || '';
    const isCheckIn = event === 'checkin';

    const payload = isCheckIn
      ? {
        type: NotificationService.TYPES.EVV_VISIT_CHECKIN,
        category: 'compliance',
        title: late ? 'Caregiver clocked in late' : 'Caregiver clocked in',
        body: late
          ? `${caregiverName} clocked in late for ${clientName}${visitCode ? ` (${visitCode})` : ''}${service ? ` · ${service}` : ''}.`
          : `${caregiverName} clocked in for ${clientName}${visitCode ? ` (${visitCode})` : ''}${service ? ` · ${service}` : ''}.`,
        tone: late ? 'warning' : 'info',
        actionUrl: '/agency/evv/logs',
        entityType: 'Visit',
        entityId: visit._id,
        metadata: {
          visitCode,
          clientName,
          caregiverName,
          late: Boolean(late),
          event: 'checkin',
        },
      }
      : {
        type: NotificationService.TYPES.EVV_VISIT_CHECKOUT,
        category: 'compliance',
        title: 'Visit checkout pending approval',
        body: `${caregiverName} checked out visit${visitCode ? ` ${visitCode}` : ''} for ${clientName}${service ? ` · ${service}` : ''}.`,
        tone: 'warning',
        actionUrl: '/agency/evv/logs',
        entityType: 'Visit',
        entityId: visit._id,
        metadata: {
          visitCode,
          clientName,
          caregiverName,
          event: 'checkout',
        },
      };

    // Notify all agency owners + HR (no module filter — clock events are operational)
    await NotificationService.notifyAgency(agencyId, payload);
    await NotificationService.notifyPlatformAdmins({
      ...payload,
      title: isCheckIn
        ? `${late ? 'Late clock-in' : 'Clock-in'} — ${agencyName}`
        : `Visit checkout — ${agencyName}`,
      body: `${agencyName}: ${payload.body}`,
      actionUrl: '/admin/evv-compliance',
    });
  });
};

const getActiveVisitForCaregiver = async (req) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const visit = await Model.VisitModel.findOne({
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
    isTimerRunning: true,
  }).sort({ checkInAt: -1 });
  if (!visit) return null;
  return formatVisit(visit);
};

const getVisitTimer = async (req, visitId) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const visit = await Model.VisitModel.findOne({
    _id: visitId,
    agencyId,
    caregiverAccountId: caregiver._id || caregiver.id,
  });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  const now = new Date();
  const formatted = formatVisit(visit, { now });
  return {
    visit: formatted,
    isTimerRunning: Boolean(visit.isTimerRunning),
    elapsedSeconds: formatted.liveElapsedSeconds,
    clockAllowed: formatted.clockAllowed,
    clockBlockReason: formatted.clockBlockReason,
    serverTime: now.toISOString(),
  };
};

const resolveReviewerName = (account) => {
  if (!account) return '';
  return account.name
    || `${account.firstName || ''} ${account.lastName || ''}`.trim()
    || account.email
    || 'Agency reviewer';
};

const assertPendingEndedVisit = (visit) => {
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  if (!visit.checkOutAt) throw new Error(constants.MESSAGE.VISIT.INVALID_APPROVAL);
  const status = visit.approvalStatus || (visit.checkOutAt ? 'Pending' : 'None');
  if (status === 'Approved' || status === 'Rejected') {
    throw new Error(constants.MESSAGE.VISIT.ALREADY_REVIEWED);
  }
  if (status !== 'Pending' && status !== 'None') {
    throw new Error(constants.MESSAGE.VISIT.INVALID_APPROVAL);
  }
};

const approveVisit = async (req, visitId, payload = {}) => {
  const agencyId = getAgencyId(req);
  const reviewer = getAgencyAccount(req);
  const visit = await Model.VisitModel.findOne({ _id: visitId, agencyId });
  assertPendingEndedVisit(visit);

  if (!visit.hourlyRateSnapshot) {
    visit.hourlyRateSnapshot = await resolveHourlyRate(visit.carePlanId);
  }
  if (!visit.billableMinutes && visit.checkInAt && visit.checkOutAt) {
    const secs = Math.max(
      0,
      Math.floor((new Date(visit.checkOutAt) - new Date(visit.checkInAt)) / 1000),
    );
    visit.elapsedSeconds = visit.elapsedSeconds || secs;
    visit.billableSeconds = visit.billableSeconds || secs;
    visit.billableMinutes = Math.max(1, Math.round(secs / 60));
  }
  visit.amountSnapshot = Number(
    (((visit.billableMinutes || 0) / 60) * (visit.hourlyRateSnapshot || 0)).toFixed(2),
  );

  visit.approvalStatus = 'Approved';
  visit.approvedBy = reviewer?._id || reviewer?.id || null;
  visit.approvedByName = resolveReviewerName(reviewer);
  visit.approvedAt = new Date();
  visit.rejectionReason = '';
  visit.approvalNotes = payload.notes || '';
  if (visit.lateCheckIn || visit.status === 'Exception') {
    visit.exceptionResolved = true;
    visit.exceptionResolutionNote = payload.notes || 'Approved by agency';
    visit.exceptionAudit = [
      ...(visit.exceptionAudit || []),
      {
        at: new Date(),
        byAccountId: reviewer?._id || reviewer?.id || null,
        byName: resolveReviewerName(reviewer),
        action: 'resolved_on_approve',
        note: visit.exceptionResolutionNote,
      },
    ];
  }
  await visit.save();

  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(visit.caregiverAccountId, {
      type: NotificationService.TYPES.EVV_VISIT_APPROVED,
      category: 'compliance',
      title: 'Visit approved',
      body: `Your visit ${visit.visitCode || ''} for ${visit.clientName || 'client'} was approved.`,
      tone: 'success',
      actionUrl: '/caregiver/visits',
      entityType: 'Visit',
      entityId: visit._id,
      metadata: { visitCode: visit.visitCode },
    });
  });

  return formatVisit(visit);
};

const rejectVisit = async (req, visitId, payload = {}) => {
  const agencyId = getAgencyId(req);
  const reviewer = getAgencyAccount(req);
  const visit = await Model.VisitModel.findOne({ _id: visitId, agencyId });
  assertPendingEndedVisit(visit);

  visit.approvalStatus = 'Rejected';
  visit.approvedBy = reviewer?._id || reviewer?.id || null;
  visit.approvedByName = resolveReviewerName(reviewer);
  visit.approvedAt = new Date();
  visit.rejectionReason = payload.reason || 'Rejected by agency';
  visit.approvalNotes = payload.notes || '';
  visit.exceptionAudit = [
    ...(visit.exceptionAudit || []),
    {
      at: new Date(),
      byAccountId: reviewer?._id || reviewer?.id || null,
      byName: resolveReviewerName(reviewer),
      action: 'rejected',
      note: visit.rejectionReason,
    },
  ];
  await visit.save();

  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(visit.caregiverAccountId, {
      type: NotificationService.TYPES.EVV_VISIT_REJECTED,
      category: 'compliance',
      title: 'Visit rejected',
      body: `Your visit ${visit.visitCode || ''} for ${visit.clientName || 'client'} was rejected.${visit.rejectionReason ? ` Reason: ${visit.rejectionReason}` : ''}`,
      tone: 'danger',
      actionUrl: '/caregiver/visits',
      entityType: 'Visit',
      entityId: visit._id,
      metadata: { visitCode: visit.visitCode, reason: visit.rejectionReason },
    });
  });

  return formatVisit(visit);
};

const resolveVisitException = async (req, visitId, payload = {}) => {
  const agencyId = getAgencyId(req);
  const reviewer = getAgencyAccount(req);
  const visit = await Model.VisitModel.findOne({ _id: visitId, agencyId });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  visit.exceptionResolved = true;
  visit.exceptionResolutionNote = payload.note || payload.notes || '';
  visit.exceptionAudit = [
    ...(visit.exceptionAudit || []),
    {
      at: new Date(),
      byAccountId: reviewer?._id || reviewer?.id || null,
      byName: resolveReviewerName(reviewer),
      action: 'manual_resolve',
      note: visit.exceptionResolutionNote,
    },
  ];
  await visit.save();
  return formatVisit(visit);
};

const parseAgencyDateTime = (value, timeZone) => {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(constants.MESSAGE.VISIT.LOG_TIMES_REQUIRED);
    return d;
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (m) return zonedTimeToUtc(m[1], m[2], timeZone);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(constants.MESSAGE.VISIT.LOG_TIMES_REQUIRED);
  return d;
};

/** Agency correction of Missed / completed visit times (approve optional). */
const updateVisitLog = async (req, visitId, payload = {}) => {
  const agencyId = getAgencyId(req);
  const reviewer = getAgencyAccount(req);
  const visit = await Model.VisitModel.findOne({ _id: visitId, agencyId });
  if (!visit) throw new Error(constants.MESSAGE.VISIT.NOT_FOUND);
  if (visit.isTimerRunning || visit.status === 'Cancelled') {
    throw new Error(constants.MESSAGE.VISIT.INVALID_LOG_EDIT);
  }
  if (!payload.check_in_at || !payload.check_out_at) {
    throw new Error(constants.MESSAGE.VISIT.LOG_TIMES_REQUIRED);
  }

  const tz = resolveTimezone(visit.timezone);
  const checkInAt = parseAgencyDateTime(payload.check_in_at, tz);
  const checkOutAt = parseAgencyDateTime(payload.check_out_at, tz);
  if (!checkInAt || !checkOutAt) {
    throw new Error(constants.MESSAGE.VISIT.LOG_TIMES_REQUIRED);
  }
  if (checkOutAt <= checkInAt) {
    throw new Error(constants.MESSAGE.VISIT.INVALID_LOG_TIMES);
  }

  const prevIn = visit.checkInAt ? new Date(visit.checkInAt).toISOString() : null;
  const prevOut = visit.checkOutAt ? new Date(visit.checkOutAt).toISOString() : null;

  visit.checkInAt = checkInAt;
  visit.checkOutAt = checkOutAt;
  visit.isTimerRunning = false;
  visit.lastSegmentStartAt = null;

  if (!visit.checkInMethod) visit.checkInMethod = 'Agency Edit';
  else if (visit.checkInMethod !== 'Agency Edit' && prevIn !== checkInAt.toISOString()) {
    visit.checkInMethod = `${visit.checkInMethod} (edited)`;
  }
  if (!visit.checkOutMethod) visit.checkOutMethod = 'Agency Edit';
  else if (visit.checkOutMethod !== 'Agency Edit' && prevOut !== checkOutAt.toISOString()) {
    visit.checkOutMethod = `${visit.checkOutMethod} (edited)`;
  }

  const secs = Math.max(0, Math.floor((checkOutAt.getTime() - checkInAt.getTime()) / 1000));
  visit.elapsedSeconds = secs;
  visit.billableSeconds = secs;
  visit.billableMinutes = Math.max(1, Math.round(secs / 60));

  if (!visit.hourlyRateSnapshot) {
    visit.hourlyRateSnapshot = await resolveHourlyRate(visit.carePlanId);
  }
  visit.amountSnapshot = Number(
    (((visit.billableMinutes || 0) / 60) * (visit.hourlyRateSnapshot || 0)).toFixed(2),
  );

  const latest = visit.latestCheckInAt ? new Date(visit.latestCheckInAt) : null;
  if (payload.clear_late) {
    visit.lateCheckIn = false;
    visit.exceptionReason = '';
  } else if (latest && checkInAt > latest) {
    visit.lateCheckIn = true;
    if (!visit.exceptionReason) {
      visit.exceptionReason = `Checked in after ${visit.graceMinutes || 15}-minute grace window`;
    }
  } else {
    visit.lateCheckIn = false;
  }

  visit.status = visit.lateCheckIn ? 'Exception' : 'Completed';

  if (payload.notes != null) {
    visit.notes = String(payload.notes || '');
  }

  const shouldApprove = Boolean(payload.approve);
  if (shouldApprove) {
    visit.approvalStatus = 'Approved';
    visit.approvedBy = reviewer?._id || reviewer?.id || null;
    visit.approvedByName = resolveReviewerName(reviewer);
    visit.approvedAt = new Date();
    visit.rejectionReason = '';
    visit.exceptionResolved = true;
    visit.exceptionResolutionNote = payload.notes || 'Corrected and approved by agency';
  } else if (!visit.approvalStatus || visit.approvalStatus === 'None') {
    visit.approvalStatus = 'Pending';
  } else if (visit.approvalStatus === 'Rejected') {
    // Re-open for review after agency correction
    visit.approvalStatus = 'Pending';
    visit.rejectionReason = '';
    visit.approvedAt = null;
  }

  visit.exceptionAudit = [
    ...(visit.exceptionAudit || []),
    {
      at: new Date(),
      byAccountId: reviewer?._id || reviewer?.id || null,
      byName: resolveReviewerName(reviewer),
      action: shouldApprove ? 'log_edit_approve' : 'log_edit',
      note: [
        `Times set ${checkInAt.toISOString()} → ${checkOutAt.toISOString()}`,
        payload.notes ? String(payload.notes) : '',
      ].filter(Boolean).join(' · '),
    },
  ];

  visit.clockLogs = [
    ...(visit.clockLogs || []),
    { type: 'clock-in', at: checkInAt, note: 'Agency log edit' },
    { type: 'clock-out', at: checkOutAt, note: 'Agency log edit' },
  ];

  await visit.save();
  return formatVisit(visit);
};

const regenerateScheduleVisits = async (req, id) => {
  const agencyId = getAgencyId(req);
  const schedule = await Model.VisitScheduleModel.findOne({ _id: id, agencyId });
  if (!schedule) throw new Error(constants.MESSAGE.VISIT.SCHEDULE_NOT_FOUND);
  const generated = await generateVisitsForSchedule(schedule);
  return { schedule: formatSchedule(schedule), generated_visits: generated.created };
};

const formatDurationLabel = (totalMinutes) => {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${pad2(h)}h ${pad2(m)}m`;
};

const parseRange = (query = {}, defaultDays = 7) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let to = query.to ? new Date(`${query.to}T12:00:00`) : new Date(today);
  let from = query.from ? new Date(`${query.from}T12:00:00`) : new Date(today);
  if (!query.from) {
    from.setDate(to.getDate() - (defaultDays - 1));
  }
  if (Number.isNaN(from.getTime())) from = new Date(today);
  if (Number.isNaN(to.getTime())) to = new Date(today);
  if (from > to) {
    const tmp = from;
    from = to;
    to = tmp;
  }
  return {
    fromKey: toDateKey(from),
    toKey: toDateKey(to),
    from,
    to,
  };
};

const previousRange = (from, to) => {
  const days = Math.round((to - from) / 86400000) + 1;
  const prevTo = new Date(from);
  prevTo.setDate(prevTo.getDate() - 1);
  const prevFrom = new Date(prevTo);
  prevFrom.setDate(prevFrom.getDate() - (days - 1));
  return { fromKey: toDateKey(prevFrom), toKey: toDateKey(prevTo) };
};

const classifyVisit = (visit) => {
  if (visit.status === 'Cancelled') return 'cancelled';
  if (visit.status === 'Missed') return 'missed';
  if (visit.checkOutAt) {
    const approval = visit.approvalStatus || 'Pending';
    if (approval === 'Rejected') return 'rejected';
    if (approval === 'Approved') {
      return visit.lateCheckIn || visit.status === 'Exception' ? 'exception' : 'verified';
    }
    return 'pending_approval';
  }
  if (visit.lateCheckIn || visit.status === 'Exception') return 'exception';
  if (visit.status === 'Completed') return 'pending_approval';
  if (visit.status === 'InProgress') return 'in_progress';
  return 'unverified';
};

const trendLabel = (current, previous) => {
  if (!previous && !current) return 'No change vs prior period';
  if (!previous) return current > 0 ? '+100% vs prior period' : 'No prior data';
  const diff = ((current - previous) / previous) * 100;
  const sign = diff >= 0 ? '+' : '';
  return `${sign}${diff.toFixed(0)}% vs prior period`;
};

const avgDurationMinutes = (visits) => {
  const timed = visits.filter((v) => v.checkInAt && v.checkOutAt);
  if (!timed.length) return 0;
  const total = timed.reduce((sum, v) => {
    const ms = new Date(v.checkOutAt) - new Date(v.checkInAt);
    return sum + (ms > 0 ? ms / 60000 : 0);
  }, 0);
  return total / timed.length;
};

const summarizeVisits = (visits) => {
  const summary = {
    total: 0,
    verified: 0,
    exceptions: 0,
    missed: 0,
    unverified: 0,
    in_progress: 0,
    pending_approval: 0,
    rejected: 0,
    cancelled: 0,
  };
  visits.forEach((visit) => {
    const bucket = classifyVisit(visit);
    if (bucket === 'cancelled') {
      summary.cancelled += 1;
      return;
    }
    summary.total += 1;
    if (bucket === 'verified') summary.verified += 1;
    else if (bucket === 'exception') summary.exceptions += 1;
    else if (bucket === 'missed') summary.missed += 1;
    else if (bucket === 'pending_approval') {
      summary.pending_approval += 1;
      summary.unverified += 1;
    } else if (bucket === 'rejected') {
      summary.rejected += 1;
      summary.exceptions += 1;
    } else if (bucket === 'in_progress') {
      summary.in_progress += 1;
      summary.unverified += 1;
    } else summary.unverified += 1;
  });
  return summary;
};

const getEvvDashboard = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  await markMissedVisits(agencyId);

  const { fromKey, toKey, from, to } = parseRange(query, 7);
  const prev = previousRange(from, to);

  const [visits, prevVisits, enrollments] = await Promise.all([
    Model.VisitModel.find({
      agencyId,
      scheduledDate: { $gte: fromKey, $lte: toKey },
    }),
    Model.VisitModel.find({
      agencyId,
      scheduledDate: { $gte: prev.fromKey, $lte: prev.toKey },
    }),
    Model.EvvEnrollmentModel.find({ agencyId }),
  ]);

  const current = summarizeVisits(visits);
  const previous = summarizeVisits(prevVisits);
  const avgMins = avgDurationMinutes(visits);
  const prevAvgMins = avgDurationMinutes(prevVisits);
  const verifiedPct = current.total ? Number(((current.verified / current.total) * 100).toFixed(1)) : 0;
  const complianceDenom = current.verified + current.exceptions + current.missed;
  const compliancePct = complianceDenom
    ? Number(((current.verified / complianceDenom) * 100).toFixed(1))
    : 100;

  const statusCounts = {
    Verified: current.verified,
    'Pending Approval': current.pending_approval,
    Exceptions: current.exceptions,
    Unverified: Math.max(0, current.unverified - current.pending_approval),
    Missed: current.missed,
  };
  const statusColors = {
    Verified: '#22c55e',
    'Pending Approval': '#f59e0b',
    Exceptions: '#ef4444',
    Unverified: '#ec4899',
    Missed: '#f97316',
  };
  const verification_status = Object.entries(statusCounts).map(([label, count]) => ({
    label,
    count,
    pct: current.total ? Number(((count / current.total) * 100).toFixed(1)) : 0,
    color: statusColors[label],
  }));

  const methodMap = {};
  visits.forEach((visit) => {
    if (!visit.checkInAt && !visit.checkOutAt) return;
    const method = visit.checkInMethod || visit.checkOutMethod || 'Mobile App';
    methodMap[method] = (methodMap[method] || 0) + 1;
  });
  const methodTotal = Object.values(methodMap).reduce((a, b) => a + b, 0) || 1;
  const methodColors = ['#3b82f6', '#8b5cf6', '#14b8a6', '#64748b', '#f59e0b'];
  const verification_methods = Object.entries(methodMap).map(([label, count], idx) => ({
    label,
    count,
    pct: Number(((count / methodTotal) * 100).toFixed(1)),
    color: methodColors[idx % methodColors.length],
  }));

  const enrollment = {
    total: enrollments.length,
    pending: enrollments.filter((e) => e.status === 'Pending').length,
    submitted: enrollments.filter((e) => e.status === 'Submitted').length,
    verified: enrollments.filter((e) => e.status === 'Verified').length,
    rejected: enrollments.filter((e) => e.status === 'Rejected').length,
  };

  const rangeLabel = `${from.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${to.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;

  return {
    range: { from: fromKey, to: toKey, label: rangeLabel },
    overview: {
      total_visits: current.total,
      verified_visits: current.verified,
      exceptions: current.exceptions,
      missed: current.missed,
      unverified_visits: current.unverified,
      pending_approval: current.pending_approval,
      rejected: current.rejected,
      avg_duration: formatDurationLabel(avgMins),
      avg_duration_minutes: Math.round(avgMins),
      verified_pct: verifiedPct,
      trends: {
        total_visits: trendLabel(current.total, previous.total),
        total_visits_up: current.total >= previous.total,
        exceptions: trendLabel(current.exceptions, previous.exceptions),
        exceptions_up: current.exceptions <= previous.exceptions,
        unverified: trendLabel(current.unverified, previous.unverified),
        unverified_up: current.unverified <= previous.unverified,
        avg_duration: trendLabel(Math.round(avgMins), Math.round(prevAvgMins)),
        avg_duration_up: avgMins >= prevAvgMins,
      },
    },
    verification_status,
    verification_methods,
    compliance: {
      percent: compliancePct,
      goal: 90,
    },
    enrollment,
    recent_visits: visits.map(formatVisit),
  };
};

const initialsFromName = (name = '') => String(name)
  .split(/\s+/)
  .filter(Boolean)
  .slice(0, 2)
  .map((p) => p[0]?.toUpperCase() || '')
  .join('') || '?';

const displayAgencyVisitStatus = (visit) => {
  if (visit.status === 'Missed') return 'Missed';
  if (visit.checkOutAt || visit.status === 'Completed') return 'Completed';
  if (['InProgress', 'Exception'].includes(visit.status) && visit.checkInAt && !visit.checkOutAt) return 'In Progress';
  if (visit.status === 'Cancelled') return 'Cancelled';
  return 'Scheduled';
};

const mmddFromDob = (dob) => {
  const s = String(dob || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[2]}-${m[3]}`;
  return '';
};

const upcomingBirthdayKeys = (fromDateKey, days = 7) => {
  const keys = new Set();
  const keyToOffset = new Map();
  for (let i = 0; i < days; i += 1) {
    const key = addDaysToDateKey(fromDateKey, i);
    const [, m, d] = key.split('-');
    const mmdd = `${m}-${d}`;
    keys.add(mmdd);
    if (!keyToOffset.has(mmdd)) keyToOffset.set(mmdd, { offset: i, dateKey: key });
  }
  return { keys, keyToOffset };
};

const formatBirthdayLabel = (dateKey) => {
  if (!dateKey) return '';
  const d = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateKey;
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};

const getAgencyDashboard = async (req) => {
  const agencyId = getAgencyId(req);
  await markMissedVisits(agencyId);

  const displayTz = DEFAULT_TIMEZONE;
  const todayKey = dateKeyInZone(new Date(), displayTz);
  const { weekFrom, weekTo } = weekRangeFromDateKey(todayKey, displayTz);
  const prevWeekFrom = addDaysToDateKey(weekFrom, -7);
  const prevWeekTo = addDaysToDateKey(weekTo, -7);

  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const nextMonthStart = new Date(monthStart);
  nextMonthStart.setMonth(nextMonthStart.getMonth() + 1);
  const prevMonthStart = new Date(monthStart);
  prevMonthStart.setMonth(prevMonthStart.getMonth() - 1);

  const [
    clients,
    caregivers,
    todayVisits,
    weekVisits,
    prevWeekVisits,
    monthInvoices,
    prevMonthInvoices,
    enrollments,
    carePlans,
    assessments,
    pendingApprovalVisits,
  ] = await Promise.all([
    Model.ClientModel.find({ agencyId }).select('status dateOfBirth firstName lastName preferredName clientCode phone email'),
    Model.AgencyAccountModel.find({ agencyId, role: 'CAREGIVER' }).select('status fullName dateOfBirth phone email employeeId'),
    Model.VisitModel.find({ agencyId, scheduledDate: todayKey }).sort({ scheduledStartAt: 1 }),
    Model.VisitModel.find({
      agencyId,
      scheduledDate: { $gte: weekFrom, $lte: weekTo },
    }).sort({ scheduledStartAt: 1 }),
    Model.VisitModel.find({
      agencyId,
      scheduledDate: { $gte: prevWeekFrom, $lte: prevWeekTo },
    }),
    Model.ClientInvoiceModel.find({
      agencyId,
      status: { $in: ['Paid', 'Sent'] },
      $or: [
        { paidAt: { $gte: monthStart, $lt: nextMonthStart } },
        { paidAt: null, createdAt: { $gte: monthStart, $lt: nextMonthStart } },
      ],
    }).select('total status paidAt createdAt'),
    Model.ClientInvoiceModel.find({
      agencyId,
      status: { $in: ['Paid', 'Sent'] },
      $or: [
        { paidAt: { $gte: prevMonthStart, $lt: monthStart } },
        { paidAt: null, createdAt: { $gte: prevMonthStart, $lt: monthStart } },
      ],
    }).select('total'),
    Model.EvvEnrollmentModel.find({ agencyId }).select('status'),
    Model.CarePlanModel.find({ agencyId }).select('status clientId planCode updatedAt'),
    Model.ClientAssessmentModel.find({ agencyId }).select('status assessmentCode updatedAt'),
    Model.VisitModel.find({
      agencyId,
      checkOutAt: { $ne: null },
      approvalStatus: 'Pending',
    }).sort({ checkOutAt: -1 }).limit(20).select('clientName caregiverName scheduledDate approvalStatus'),
  ]);

  const clientStats = {
    total: clients.length,
    active: clients.filter((c) => c.status === 'Active').length,
    pending: clients.filter((c) => c.status === 'Pending').length,
    inactive: clients.filter((c) => c.status === 'Inactive').length,
  };

  const caregiverStats = {
    total: caregivers.length,
    active: caregivers.filter((c) => c.status === 'Active').length,
    pending: caregivers.filter((c) => c.status === 'Pending').length,
    inactive: caregivers.filter((c) => c.status === 'Inactive').length,
  };

  const weekMinutes = weekVisits.reduce((sum, v) => {
    if (v.checkInAt && v.checkOutAt) return sum + visitMinutes(v);
    return sum;
  }, 0);
  const prevWeekMinutes = prevWeekVisits.reduce((sum, v) => {
    if (v.checkInAt && v.checkOutAt) return sum + visitMinutes(v);
    return sum;
  }, 0);

  const revenuePaid = monthInvoices
    .filter((inv) => inv.status === 'Paid')
    .reduce((s, inv) => s + (Number(inv.total) || 0), 0);
  const revenueOpen = monthInvoices
    .filter((inv) => inv.status === 'Sent')
    .reduce((s, inv) => s + (Number(inv.total) || 0), 0);
  const revenueMonth = revenuePaid + revenueOpen;
  const prevRevenue = prevMonthInvoices.reduce((s, inv) => s + (Number(inv.total) || 0), 0);

  const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const visit_overview = dayLabels.map((day, idx) => {
    const key = addDaysToDateKey(weekFrom, idx);
    const dayVisits = weekVisits.filter((v) => v.scheduledDate === key);
    return {
      day,
      date: key,
      label: key.slice(5).replace('-', '/'),
      completed: dayVisits.filter((v) => v.status === 'Completed' || (v.checkOutAt && v.status === 'Exception')).length,
      scheduled: dayVisits.filter((v) => ['Scheduled', 'Late', 'InProgress'].includes(v.status) && !v.checkOutAt).length,
      missed: dayVisits.filter((v) => v.status === 'Missed').length,
    };
  });

  const statusColors = {
    Active: '#22c55e',
    Pending: '#3b82f6',
    Inactive: '#f97316',
  };
  const clients_by_status = ['Active', 'Pending', 'Inactive'].map((label) => {
    const value = clientStats[label.toLowerCase()] || 0;
    return {
      label,
      value,
      pct: clientStats.total ? Number(((value / clientStats.total) * 100).toFixed(1)) : 0,
      color: statusColors[label],
    };
  });

  const recent_visits = todayVisits.slice(0, 8).map((v) => {
    const tz = resolveTimezone(v.timezone || displayTz);
    return {
      id: String(v._id),
      client: v.clientName || 'Client',
      initials: initialsFromName(v.clientName),
      time: formatWallClockRange(v.scheduledStartAt, v.scheduledEndAt, tz),
      caregiver: v.caregiverName || 'Unassigned',
      status: displayAgencyVisitStatus(v),
    };
  });

  const caregiverMap = new Map();
  weekVisits.forEach((v) => {
    if (!v.caregiverAccountId) return;
    const id = String(v.caregiverAccountId);
    if (!caregiverMap.has(id)) {
      caregiverMap.set(id, {
        id,
        name: v.caregiverName || 'Caregiver',
        initials: initialsFromName(v.caregiverName),
        minutes: 0,
        checkedIn: 0,
        onTime: 0,
      });
    }
    const row = caregiverMap.get(id);
    if (v.checkInAt && v.checkOutAt) {
      row.minutes += visitMinutes(v);
      row.checkedIn += 1;
      if (!v.lateCheckIn) row.onTime += 1;
    }
  });
  const caregiver_activity = [...caregiverMap.values()]
    .map((row) => ({
      id: row.id,
      name: row.name,
      initials: row.initials,
      hours: Number((row.minutes / 60).toFixed(1)),
      onTime: row.checkedIn ? Math.round((row.onTime / row.checkedIn) * 100) : 100,
    }))
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 6);

  const { keys: birthdayKeys, keyToOffset } = upcomingBirthdayKeys(todayKey, 7);
  const upcomingBirthdayPeople = [];

  clients.forEach((c) => {
    const mmdd = mmddFromDob(c.dateOfBirth);
    if (!mmdd || !birthdayKeys.has(mmdd)) return;
    const hit = keyToOffset.get(mmdd) || { offset: 0, dateKey: todayKey };
    const name = `${c.firstName || ''} ${c.lastName || ''}`.trim()
      || c.preferredName
      || 'Client';
    upcomingBirthdayPeople.push({
      id: String(c._id),
      type: 'client',
      name,
      preferredName: c.preferredName || '',
      initials: initialsFromName(name),
      code: c.clientCode || '',
      phone: c.phone || '',
      email: c.email || '',
      status: c.status || '',
      dateOfBirth: c.dateOfBirth || '',
      birthdayDate: hit.dateKey,
      birthdayLabel: formatBirthdayLabel(hit.dateKey),
      daysUntil: hit.offset,
      when: hit.offset === 0 ? 'Today' : hit.offset === 1 ? 'Tomorrow' : `In ${hit.offset} days`,
    });
  });

  caregivers.forEach((c) => {
    const mmdd = mmddFromDob(c.dateOfBirth);
    if (!mmdd || !birthdayKeys.has(mmdd)) return;
    const hit = keyToOffset.get(mmdd) || { offset: 0, dateKey: todayKey };
    const name = c.fullName || 'Caregiver';
    upcomingBirthdayPeople.push({
      id: String(c._id),
      type: 'caregiver',
      name,
      preferredName: '',
      initials: initialsFromName(name),
      code: c.employeeId || '',
      phone: c.phone || '',
      email: c.email || '',
      status: c.status || '',
      dateOfBirth: c.dateOfBirth || '',
      birthdayDate: hit.dateKey,
      birthdayLabel: formatBirthdayLabel(hit.dateKey),
      daysUntil: hit.offset,
      when: hit.offset === 0 ? 'Today' : hit.offset === 1 ? 'Tomorrow' : `In ${hit.offset} days`,
    });
  });

  upcomingBirthdayPeople.sort((a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name));
  const upcomingBirthdays = upcomingBirthdayPeople.length;

  const enrollmentPending = enrollments.filter((e) => ['Pending', 'Submitted', 'Rejected'].includes(e.status)).length;
  const enrollmentSubmitted = enrollments.filter((e) => e.status === 'Submitted').length;
  const missedToday = todayVisits.filter((v) => v.status === 'Missed').length;
  const draftPlans = carePlans.filter((p) => p.status === 'Draft').length;
  const openAssessments = assessments.filter((a) => ['Enquiry', 'Quoted'].includes(a.status)).length;

  const alerts = [];
  if (missedToday > 0) {
    alerts.push({
      id: 'missed-today',
      text: `${missedToday} visit${missedToday === 1 ? '' : 's'} missed today`,
      type: 'danger',
      link: '/agency/schedule',
    });
  }
  if (pendingApprovalVisits.length > 0) {
    alerts.push({
      id: 'pending-approval',
      text: `${pendingApprovalVisits.length} visit${pendingApprovalVisits.length === 1 ? '' : 's'} awaiting EVV approval`,
      type: 'warning',
      link: '/agency/evv/dashboard',
    });
  }
  if (enrollmentSubmitted > 0) {
    alerts.push({
      id: 'enroll-review',
      text: `${enrollmentSubmitted} EVV enrollment${enrollmentSubmitted === 1 ? '' : 's'} ready for review`,
      type: 'warning',
      link: '/agency/evv/enrollments',
    });
  }
  if (upcomingBirthdays > 0) {
    const previewNames = upcomingBirthdayPeople.slice(0, 2).map((p) => p.name).join(', ');
    const more = upcomingBirthdays > 2 ? ` +${upcomingBirthdays - 2} more` : '';
    alerts.push({
      id: 'birthdays',
      text: `${upcomingBirthdays} upcoming birthday${upcomingBirthdays === 1 ? '' : 's'}: ${previewNames}${more}`,
      type: 'info',
      link: '/agency/clients',
    });
  }

  const tasks = [];
  if (enrollmentSubmitted > 0) {
    tasks.push({
      id: 'task-enroll',
      title: `Review ${enrollmentSubmitted} submitted EVV enrollment${enrollmentSubmitted === 1 ? '' : 's'}`,
      due: 'Today',
      priority: 'High',
      done: false,
      link: '/agency/evv/enrollments',
    });
  }
  if (pendingApprovalVisits.length > 0) {
    tasks.push({
      id: 'task-approve',
      title: `Approve ${pendingApprovalVisits.length} completed visit log${pendingApprovalVisits.length === 1 ? '' : 's'}`,
      due: 'Today',
      priority: 'High',
      done: false,
      link: '/agency/evv/dashboard',
    });
  }
  if (draftPlans > 0) {
    tasks.push({
      id: 'task-plans',
      title: `${draftPlans} draft care plan${draftPlans === 1 ? '' : 's'} need attention`,
      due: 'This week',
      priority: 'Medium',
      done: false,
      link: '/agency/care-plans',
    });
  }
  if (openAssessments > 0) {
    tasks.push({
      id: 'task-assess',
      title: `${openAssessments} open assessment${openAssessments === 1 ? '' : 's'} in pipeline`,
      due: 'This week',
      priority: 'Medium',
      done: false,
      link: '/agency/assessments',
    });
  }
  if (enrollmentPending > 0 && enrollmentSubmitted === 0) {
    tasks.push({
      id: 'task-enroll-pending',
      title: `${enrollmentPending} EVV enrollment${enrollmentPending === 1 ? '' : 's'} still pending caregiver/client action`,
      due: 'This week',
      priority: 'Low',
      done: false,
      link: '/agency/evv/enrollments',
    });
  }

  return {
    kpis: {
      total_clients: {
        value: clientStats.total,
        subtitle: `${clientStats.active} active`,
      },
      active_caregivers: {
        value: caregiverStats.active,
        subtitle: `${caregiverStats.total} total`,
      },
      today_visits: {
        value: todayVisits.length,
        subtitle: `${todayVisits.filter((v) => displayAgencyVisitStatus(v) === 'Completed').length} completed`,
        link: '/agency/schedule',
      },
      hours_this_week: {
        value: formatDurationLabel(weekMinutes),
        hours: Number((weekMinutes / 60).toFixed(1)),
        trend: trendLabel(Math.round(weekMinutes), Math.round(prevWeekMinutes)),
        trend_up: weekMinutes >= prevWeekMinutes,
      },
      revenue_month: {
        value: `$${revenueMonth.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        amount: Number(revenueMonth.toFixed(2)),
        paid: Number(revenuePaid.toFixed(2)),
        open: Number(revenueOpen.toFixed(2)),
        trend: trendLabel(Math.round(revenueMonth), Math.round(prevRevenue)),
        trend_up: revenueMonth >= prevRevenue,
      },
    },
    clients_by_status,
    clients_total: clientStats.total,
    visit_overview,
    week: { from: weekFrom, to: weekTo },
    recent_visits,
    caregiver_activity,
    tasks: tasks.slice(0, 5),
    alerts: alerts.slice(0, 5),
    widgets: {
      upcoming_birthdays: upcomingBirthdays,
      upcoming_birthday_people: upcomingBirthdayPeople,
      pending_evv_approvals: pendingApprovalVisits.length,
      pending_enrollments: enrollmentPending,
      submitted_enrollments: enrollmentSubmitted,
    },
  };
};

const WEEKDAY_OFFSET = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Monday–Sunday date keys for the week containing `dateKey` in `timeZone`. */
const weekRangeFromDateKey = (dateKey, timeZone) => {
  const wd = weekdayShortInZone(dateKey, timeZone);
  const offset = WEEKDAY_OFFSET[wd] ?? 0;
  const weekFrom = addDaysToDateKey(dateKey, -offset);
  const weekTo = addDaysToDateKey(weekFrom, 6);
  return { weekFrom, weekTo };
};

/** Format UTC instant as wall-clock time in the visit's IANA timezone (not server TZ). */
const formatWallClockTime = (iso, timeZone) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const tz = resolveTimezone(timeZone);
  const opts = { hour: 'numeric', minute: '2-digit', timeZone: tz };
  try {
    return d.toLocaleTimeString('en-US', opts);
  } catch {
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
};

const formatWallClockRange = (startIso, endIso, timeZone) => {
  const start = formatWallClockTime(startIso, timeZone);
  const end = formatWallClockTime(endIso, timeZone);
  if (!start && !end) return '';
  return `${start} – ${end}`;
};

const visitMinutes = (visit) => {
  if (visit.checkInAt && visit.checkOutAt) {
    const ms = new Date(visit.checkOutAt) - new Date(visit.checkInAt);
    return ms > 0 ? ms / 60000 : 0;
  }
  if (visit.scheduledStartAt && visit.scheduledEndAt) {
    const ms = new Date(visit.scheduledEndAt) - new Date(visit.scheduledStartAt);
    return ms > 0 ? ms / 60000 : 0;
  }
  return 0;
};

/** Minutes already worked (pay / EVV) — completed or in-progress only. */
const workedVisitMinutes = (visit) => {
  if (visit.status === 'Cancelled') return 0;
  if (visit.checkInAt && visit.checkOutAt) return visitMinutes(visit);
  if (['InProgress', 'Exception'].includes(visit.status) && visit.checkInAt && !visit.checkOutAt) {
    const ms = Date.now() - new Date(visit.checkInAt).getTime();
    return ms > 0 ? ms / 60000 : 0;
  }
  return 0;
};

/**
 * Minutes for weekly overview / hours KPI: prefer actual worked time, otherwise
 * scheduled duration so scheduled (not-yet-clocked) visits still show on the week chart.
 */
const overviewVisitMinutes = (visit) => {
  if (visit.status === 'Cancelled') return 0;
  const worked = workedVisitMinutes(visit);
  if (worked > 0) return worked;
  if (visit.scheduledStartAt && visit.scheduledEndAt) {
    const ms = new Date(visit.scheduledEndAt) - new Date(visit.scheduledStartAt);
    return ms > 0 ? ms / 60000 : 0;
  }
  return 0;
};

const displayVisitStatus = (visit) => {
  if (visit.checkOutAt) {
    const approval = visit.approvalStatus || 'Pending';
    if (approval === 'Approved') return visit.lateCheckIn ? 'Approved (Late)' : 'Verified';
    if (approval === 'Rejected') return 'Rejected';
    return visit.lateCheckIn ? 'Pending (Late)' : 'Pending Approval';
  }
  if (visit.status === 'InProgress') return 'In Progress';
  if (visit.status === 'Leave') {
    return visit.leaveLabel || (visit.leaveSource === 'holiday' ? 'Holiday' : 'Leave');
  }
  if (visit.lateCheckIn && visit.checkInAt) return 'Late / In Progress';
  return visit.status;
};

const getCaregiverDashboard = async (req) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const caregiverId = caregiver._id || caregiver.id;
  await markMissedVisits(agencyId);

  // Prefer this caregiver's visit timezone so "today" / clock times match Jobs schedule
  // (production Node often runs in UTC; formatting without timeZone shifts the wall clock).
  const tzSample = await Model.VisitModel.findOne({ agencyId, caregiverAccountId: caregiverId })
    .sort({ scheduledStartAt: -1 })
    .select('timezone');
  const displayTz = resolveTimezone(tzSample?.timezone);
  const todayKey = dateKeyInZone(new Date(), displayTz);
  const { weekFrom, weekTo } = weekRangeFromDateKey(todayKey, displayTz);

  const [todayVisits, weekVisits, enrollments, recentVisits] = await Promise.all([
    Model.VisitModel.find({
      agencyId,
      caregiverAccountId: caregiverId,
      scheduledDate: todayKey,
    }).sort({ scheduledStartAt: 1 }),
    Model.VisitModel.find({
      agencyId,
      caregiverAccountId: caregiverId,
      scheduledDate: { $gte: weekFrom, $lte: weekTo },
    }).sort({ scheduledStartAt: 1 }),
    Model.EvvEnrollmentModel.find({
      agencyId,
      caregiverAccountId: caregiverId,
    }),
    Model.VisitModel.find({
      agencyId,
      caregiverAccountId: caregiverId,
      checkOutAt: { $ne: null },
    }).sort({ checkOutAt: -1 }).limit(5),
  ]);

  await reconcileLeaveVisits(todayVisits);
  await reconcileLeaveVisits(weekVisits);

  const todayCompleted = todayVisits.filter((v) => v.status === 'Completed' || (v.status === 'Exception' && v.checkOutAt)).length;
  const todayInProgress = todayVisits.filter((v) => ['InProgress', 'Exception'].includes(v.status) && v.checkInAt && !v.checkOutAt);
  const todayUpcoming = todayVisits.filter((v) => ['Scheduled', 'Late', 'Missed'].includes(v.status) && !v.checkInAt).length;

  const weekActiveVisits = weekVisits.filter((v) => v.status !== 'Cancelled');
  const weekInProgress = weekActiveVisits.filter((v) => ['InProgress', 'Exception'].includes(v.status) && v.checkInAt && !v.checkOutAt);
  const weekUpcoming = weekActiveVisits.filter((v) => ['Scheduled', 'Late', 'Missed'].includes(v.status) && !v.checkInAt).length;

  const weekMinutesWorked = weekVisits.reduce((sum, v) => sum + workedVisitMinutes(v), 0);
  const weekMinutesScheduled = weekVisits.reduce((sum, v) => sum + overviewVisitMinutes(v), 0);

  const {
    normalizeRegularWeeklyHours,
    normalizeMoneyRate,
    splitHours,
    withOvertimePay,
  } = require('../../common/caregiverOvertime');

  const accountDoc = await Model.AgencyAccountModel.findById(caregiverId)
    .select('regularWeeklyHours hourlyPayRate overtimeExtraPerHour')
    .lean();
  const goalHours = normalizeRegularWeeklyHours(
    accountDoc?.regularWeeklyHours ?? caregiver?.regularWeeklyHours,
  );
  const hourlyPayRate = normalizeMoneyRate(
    accountDoc?.hourlyPayRate ?? caregiver?.hourlyPayRate,
  );
  const overtimeExtraPerHour = normalizeMoneyRate(
    accountDoc?.overtimeExtraPerHour ?? caregiver?.overtimeExtraPerHour,
  );

  // Hours This Week KPI = time actually worked (clocked), not remaining scheduled load
  const hoursCurrent = weekMinutesWorked / 60;
  const hoursPercent = Math.min(100, Math.round((hoursCurrent / goalHours) * 100));
  const weekOt = withOvertimePay(splitHours(hoursCurrent, goalHours), hourlyPayRate, overtimeExtraPerHour);

  const weekClassified = summarizeVisits(weekVisits);
  const complianceDenom = weekClassified.verified + weekClassified.exceptions + weekClassified.missed;
  const compliancePct = complianceDenom
    ? Number(((weekClassified.verified / complianceDenom) * 100).toFixed(1))
    : (weekVisits.length ? 100 : 100);

  const rateSamples = weekVisits
    .map((v) => Number(v.hourlyRateSnapshot))
    .filter((r) => Number.isFinite(r) && r > 0);
  const visitBillingRate = rateSamples.length
    ? Math.round((rateSamples.reduce((a, b) => a + b, 0) / rateSamples.length) * 100) / 100
    : (Number(caregiver.hourlyRate) || 25);
  const payRate = hourlyPayRate > 0 ? hourlyPayRate : visitBillingRate;
  const payOt = withOvertimePay(splitHours(hoursCurrent, goalHours), payRate, overtimeExtraPerHour);
  const regularPay = Math.round(payOt.regularHours * payRate * 100) / 100;
  const estimatedPay = Math.round((regularPay + payOt.overtimePay) * 100) / 100;

  const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const weeklyHours = dayLabels.map((day, idx) => {
    const key = addDaysToDateKey(weekFrom, idx);
    const dayVisits = weekVisits.filter((v) => v.scheduledDate === key);
    const workedMins = dayVisits.reduce((sum, v) => sum + workedVisitMinutes(v), 0);
    const scheduledMins = dayVisits.reduce((sum, v) => sum + overviewVisitMinutes(v), 0);
    return {
      day,
      hours: Number((workedMins / 60).toFixed(2)),
      scheduled_hours: Number((scheduledMins / 60).toFixed(2)),
      date: key,
      visits: dayVisits.length,
      completed: dayVisits.filter((v) => v.status === 'Completed' || (v.checkOutAt && v.status === 'Exception')).length,
    };
  });

  const active = todayInProgress[0] || weekVisits.find((v) => ['InProgress', 'Exception'].includes(v.status) && v.checkInAt && !v.checkOutAt) || null;
  let activeClock = null;
  if (active) {
    const sinceMs = Date.now() - new Date(active.checkInAt).getTime();
    const tz = resolveTimezone(active.timezone || displayTz);
    activeClock = {
      clocked_in: true,
      visit_id: String(active._id),
      client: active.clientName || '',
      since: formatWallClockTime(active.checkInAt, tz),
      service: active.serviceArea || '',
      duration: formatDurationLabel(sinceMs / 60000),
      late: Boolean(active.lateCheckIn),
    };
  }

  const today_schedule = todayVisits.map((v) => {
    const tz = resolveTimezone(v.timezone || displayTz);
    return {
      id: String(v._id),
      time: formatWallClockRange(v.scheduledStartAt, v.scheduledEndAt, tz),
      timezone: tz,
      scheduled_start_at: v.scheduledStartAt || null,
      scheduled_end_at: v.scheduledEndAt || null,
      client: v.clientName || '',
      service: v.serviceArea || '',
      address: v.address || '',
      status: displayVisitStatus(v),
      late_check_in: Boolean(v.lateCheckIn),
      check_out_at: v.checkOutAt || null,
    };
  });

  const recent_visits = recentVisits.map((v) => {
    const tz = resolveTimezone(v.timezone || displayTz);
    return {
      id: String(v._id),
      date: v.scheduledDate || '',
      time: formatWallClockRange(v.scheduledStartAt, v.scheduledEndAt, tz),
      check_in: formatWallClockTime(v.checkInAt, tz),
      check_out: formatWallClockTime(v.checkOutAt, tz),
      client: v.clientName || '',
      service: v.serviceArea || '',
      status: displayVisitStatus(v),
      duration: formatDurationLabel(visitMinutes(v)),
    };
  });

  const alerts = [];
  todayVisits.filter((v) => v.status === 'Missed').forEach((v) => {
    alerts.push({
      id: `missed-${v._id}`,
      type: 'Missed Visit',
      text: `${v.clientName || 'Client'} visit was missed (past grace + 1 hour).`,
      time: 'Today',
      tone: 'warning',
      visit_id: String(v._id),
      scheduled_date: v.scheduledDate || '',
    });
  });
  todayVisits.filter((v) => v.lateCheckIn).forEach((v) => {
    const tz = resolveTimezone(v.timezone || displayTz);
    alerts.push({
      id: `late-${v._id}`,
      type: 'Late Check-in',
      text: `${v.clientName || 'Client'} was clocked in after the grace window.`,
      time: v.checkInAt
        ? formatWallClockTime(v.checkInAt, tz)
        : 'Today',
      tone: 'warning',
      visit_id: String(v._id),
      scheduled_date: v.scheduledDate || '',
    });
  });
  const pendingEnroll = enrollments.filter((e) => ['Pending', 'Submitted', 'Rejected'].includes(e.status));
  pendingEnroll.slice(0, 2).forEach((e) => {
    alerts.push({
      id: `enroll-${e._id}`,
      type: 'EVV Enrollment',
      text: `Enrollment is ${e.status}. Complete verification to clock in.`,
      time: 'Action needed',
      tone: e.status === 'Rejected' ? 'warning' : 'info',
      enrollment_id: String(e._id),
    });
  });

  const nextUpcoming = todayVisits.find((v) => ['Scheduled', 'Late'].includes(v.status) && !v.checkInAt);
  if (nextUpcoming) {
    const tz = resolveTimezone(nextUpcoming.timezone || displayTz);
    alerts.unshift({
      id: `upcoming-${nextUpcoming._id}`,
      type: 'Upcoming Visit',
      text: `${nextUpcoming.clientName || 'Client'} at ${formatWallClockTime(nextUpcoming.scheduledStartAt, tz)}.`,
      time: 'Today',
      tone: 'info',
      visit_id: String(nextUpcoming._id),
      scheduled_date: nextUpcoming.scheduledDate || '',
    });
  }

  const caregiverName = caregiver.fullName
    || caregiver.name
    || `${caregiver.firstName || ''} ${caregiver.lastName || ''}`.trim()
    || 'Caregiver';

  const weekCompleted = weekActiveVisits.filter((v) => v.status === 'Completed' || (v.checkOutAt && v.status === 'Exception')).length;

  return {
    caregiver_name: caregiverName,
    kpis: {
      today_visits: {
        total: todayVisits.length,
        completed: todayCompleted,
        upcoming: todayUpcoming,
        in_progress: todayInProgress.length,
      },
      week_visits: {
        total: weekActiveVisits.length,
        completed: weekCompleted,
        upcoming: weekUpcoming,
        in_progress: weekInProgress.length,
        today_total: todayVisits.length,
      },
      hours_this_week: {
        current: formatDurationLabel(weekMinutesWorked),
        current_hours: Number(hoursCurrent.toFixed(2)),
        scheduled: formatDurationLabel(weekMinutesScheduled),
        scheduled_hours: Number((weekMinutesScheduled / 60).toFixed(2)),
        goal: `${goalHours}h`,
        goal_hours: goalHours,
        percent: hoursPercent,
        regular_hours: weekOt.regularHours,
        overtime_hours: weekOt.overtimeHours,
        overtime_extra_per_hour: overtimeExtraPerHour,
        hourly_pay_rate: payRate,
      },
      upcoming_pay: {
        amount: `$${estimatedPay.toFixed(2)}`,
        pay_date: 'Est. from hours',
        note: weekOt.overtimeHours > 0
          ? `${formatDurationLabel(weekMinutesWorked)} worked · ${weekOt.regularHours}h reg + ${weekOt.overtimeHours}h OT @ $${payRate}/hr${overtimeExtraPerHour ? ` (+$${overtimeExtraPerHour}/OT hr)` : ''}`
          : `Based on ${formatDurationLabel(weekMinutesWorked)} worked @ $${payRate}/hr`,
        regular_pay: regularPay,
        overtime_pay: payOt.overtimePay,
        overtime_extra_pay: payOt.overtimeExtraPay,
      },
      evv_compliance: {
        percent: compliancePct,
        period: 'This Week',
      },
      enrollment: {
        total: enrollments.length,
        pending: enrollments.filter((e) => e.status === 'Pending').length,
        submitted: enrollments.filter((e) => e.status === 'Submitted').length,
        verified: enrollments.filter((e) => e.status === 'Verified').length,
        rejected: enrollments.filter((e) => e.status === 'Rejected').length,
        action_needed: pendingEnroll.length,
      },
    },
    today_schedule,
    recent_visits,
    active_clock: activeClock || { clocked_in: false },
    next_clock_in_visit_id: nextUpcoming ? String(nextUpcoming._id) : '',
    alerts: alerts.slice(0, 6),
    week: { from: weekFrom, to: weekTo, timezone: displayTz },
    weekly_hours: weeklyHours,
    weekly_summary: {
      total_hours: formatDurationLabel(weekMinutesWorked),
      scheduled_hours: formatDurationLabel(weekMinutesScheduled),
      total_visits: weekVisits.filter((v) => v.status !== 'Cancelled').length,
      completed_visits: weekCompleted,
      regular_hours: weekOt.regularHours,
      overtime_hours: weekOt.overtimeHours,
      overtime_extra_per_hour: overtimeExtraPerHour,
      overtime_pay: payOt.overtimePay,
      overtime_extra_pay: payOt.overtimeExtraPay,
    },
    enrollment: {
      total: enrollments.length,
      pending: enrollments.filter((e) => e.status === 'Pending').length,
      submitted: enrollments.filter((e) => e.status === 'Submitted').length,
      verified: enrollments.filter((e) => e.status === 'Verified').length,
      rejected: enrollments.filter((e) => e.status === 'Rejected').length,
      action_needed: pendingEnroll.length,
    },
  };
};

const pad2Date = (n) => String(n).padStart(2, '0');

const formatMoneyAmount = (value) => `$${Number(value || 0).toFixed(2)}`;

const formatPeriodLabel = (fromKey, toKey) => {
  const fmt = (key) => {
    const d = new Date(`${key}T12:00:00`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  return `${fmt(fromKey).replace(',', '')} – ${fmt(toKey)}`;
};

const lastDayOfMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const payPeriodForDateKey = (dateKey) => {
  const [y, m, d] = String(dateKey).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  if (d <= 15) {
    const from = `${y}-${pad2Date(m)}-01`;
    const to = `${y}-${pad2Date(m)}-15`;
    return { key: `${y}-${pad2Date(m)}-H1`, from, to, label: formatPeriodLabel(from, to) };
  }
  const last = lastDayOfMonth(y, m);
  const from = `${y}-${pad2Date(m)}-16`;
  const to = `${y}-${pad2Date(m)}-${pad2Date(last)}`;
  return { key: `${y}-${pad2Date(m)}-H2`, from, to, label: formatPeriodLabel(from, to) };
};

const visitEarnings = (visit) => {
  const minutes = Number(visit.billableMinutes);
  const mins = Number.isFinite(minutes) && minutes > 0
    ? minutes
    : (visit.checkInAt && visit.checkOutAt
      ? Math.max(0, (new Date(visit.checkOutAt) - new Date(visit.checkInAt)) / 60000)
      : 0);
  const hours = Number((mins / 60).toFixed(2));
  const rate = Number(visit.hourlyRateSnapshot);
  const amountFromSnapshot = Number(visit.amountSnapshot);
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 25;
  const amount = Number.isFinite(amountFromSnapshot) && amountFromSnapshot > 0
    ? amountFromSnapshot
    : Number(((mins / 60) * safeRate).toFixed(2));
  return { hours, amount, rate: safeRate };
};

const getCaregiverPayroll = async (req) => {
  const caregiver = getCaregiverAccount(req);
  const agencyId = getCaregiverAgencyId(req);
  const caregiverId = caregiver._id || caregiver.id;

  const tzSample = await Model.VisitModel.findOne({ agencyId, caregiverAccountId: caregiverId })
    .sort({ scheduledStartAt: -1 })
    .select('timezone');
  const displayTz = resolveTimezone(tzSample?.timezone);
  const todayKey = dateKeyInZone(new Date(), displayTz);
  const currentPeriod = payPeriodForDateKey(todayKey);

  const historyStart = new Date();
  historyStart.setUTCMonth(historyStart.getUTCMonth() - 6);
  const historyFrom = dateKeyInZone(historyStart, displayTz);

  const visits = await Model.VisitModel.find({
    agencyId,
    caregiverAccountId: caregiverId,
    scheduledDate: { $gte: historyFrom, $lte: todayKey },
    $or: [
      { checkOutAt: { $ne: null } },
      { status: { $in: ['InProgress', 'Exception'] }, checkInAt: { $ne: null } },
    ],
  })
    .select('visitCode scheduledDate checkInAt checkOutAt billableMinutes hourlyRateSnapshot amountSnapshot clientName serviceArea approvalStatus status timezone')
    .sort({ scheduledDate: -1, checkInAt: -1 })
    .lean();

  const buckets = new Map();

  visits.forEach((visit) => {
    const period = payPeriodForDateKey(visit.scheduledDate);
    if (!period) return;
    if (!buckets.has(period.key)) {
      buckets.set(period.key, {
        ...period,
        hours: 0,
        amount: 0,
        visitCount: 0,
        visits: [],
      });
    }
    const bucket = buckets.get(period.key);
    const inProgress = !visit.checkOutAt && visit.checkInAt;
    let hours = 0;
    let amount = 0;
    let rate = 25;

    if (inProgress) {
      const mins = Math.max(0, (Date.now() - new Date(visit.checkInAt).getTime()) / 60000);
      const rateSample = Number(visit.hourlyRateSnapshot);
      rate = Number.isFinite(rateSample) && rateSample > 0 ? rateSample : 25;
      hours = Number((mins / 60).toFixed(2));
      amount = Number(((mins / 60) * rate).toFixed(2));
    } else {
      const earned = visitEarnings(visit);
      hours = earned.hours;
      amount = earned.amount;
      rate = earned.rate;
    }

    bucket.hours = Number((bucket.hours + hours).toFixed(2));
    bucket.amount = Number((bucket.amount + amount).toFixed(2));
    bucket.visitCount += 1;
    bucket.visits.push({
      id: String(visit._id),
      visitCode: visit.visitCode || '',
      date: visit.scheduledDate,
      clientName: visit.clientName || '—',
      service: visit.serviceArea || 'Visit',
      hours,
      rate,
      amount,
      status: displayVisitStatus(visit),
      inProgress: Boolean(inProgress),
    });
  });

  const periods = [...buckets.values()]
    .sort((a, b) => String(b.from).localeCompare(String(a.from)))
    .map((period) => {
      const isCurrent = currentPeriod && period.key === currentPeriod.key;
      const payoutDate = isCurrent
        ? 'Est. end of period'
        : (() => {
          const [y, m, d] = period.to.split('-').map(Number);
          const pay = new Date(Date.UTC(y, m - 1, d + 1));
          return pay.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        })();
      return {
        key: period.key,
        period: period.label,
        from: period.from,
        to: period.to,
        hours: period.hours,
        amount: period.amount,
        amountLabel: formatMoneyAmount(period.amount),
        visitCount: period.visitCount,
        status: isCurrent ? 'Pending' : 'Paid',
        payoutDate,
        isCurrent: Boolean(isCurrent),
        visits: period.visits,
      };
    });

  const current = periods.find((p) => p.isCurrent) || {
    key: currentPeriod?.key || '',
    period: currentPeriod?.label || 'Current period',
    from: currentPeriod?.from || todayKey,
    to: currentPeriod?.to || todayKey,
    hours: 0,
    amount: 0,
    amountLabel: formatMoneyAmount(0),
    visitCount: 0,
    status: 'Pending',
    payoutDate: 'Est. end of period',
    isCurrent: true,
    visits: [],
  };

  const avgRate = (() => {
    const rates = visits
      .map((v) => Number(v.hourlyRateSnapshot))
      .filter((r) => Number.isFinite(r) && r > 0);
    if (!rates.length) return 25;
    return Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 100) / 100;
  })();

  return {
    current: {
      ...current,
      amountLabel: formatMoneyAmount(current.amount),
      note: current.hours
        ? `Based on ${current.hours.toFixed(1)} hrs this period @ ~$${avgRate}/hr`
        : 'No clocked hours in the current pay period yet',
    },
    history: periods.filter((p) => !p.isCurrent),
    periods,
  };
};

module.exports = {
  getOptions,
  getScheduleStats,
  getSchedules,
  getScheduleById,
  createSchedule,
  updateSchedule,
  removeSchedule,
  removeVisit,
  reassignCoverage,
  getVisits,
  getCarePlanScheduleSources,
  getCaregiverVisits,
  getClientVisits,
  checkInVisit,
  checkOutVisit,
  getActiveVisitForCaregiver,
  getVisitTimer,
  approveVisit,
  rejectVisit,
  resolveVisitException,
  updateVisitLog,
  regenerateScheduleVisits,
  generateVisitsForSchedule,
  getEvvDashboard,
  getAgencyDashboard,
  getCaregiverDashboard,
  getCaregiverPayroll,
  getOrCreateEvvSettings,
  computeLiveElapsedSeconds,
  formatVisit,
};
