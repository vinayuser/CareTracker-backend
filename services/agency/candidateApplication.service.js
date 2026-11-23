const Model = require('../../models/index');
const constants = require('../../common/constants');
const functions = require('../../common/functions');
const { parseExperience, buildUploadUrl } = require('../../common/candidateHelpers');
const { getAgencyId, getAgencyStagesForJob } = require('./jobPost.service');
const CandidateFormService = require('./candidateForm.service');
const InterviewFeedbackService = require('./interviewFeedback.service');
const LeavePolicyService = require('./leavePolicy.service');
const {
  sendCandidateApplicationEmail,
  sendCaregiverWelcomeEmail,
  sendCandidateRoundCompletedEmail,
  sendCandidateCustomEmail,
} = require('../common/mail.service');
const { assertEmailGloballyAvailable } = require('../../common/emailAvailability');
const NotificationService = require('../common/notification.service');

const formatApplicationPopulated = (app) => {
  if (!app) return null;
  const base = formatApplication(app, {
    candidate: app.candidateId && typeof app.candidateId === 'object'
      ? formatCandidate(app.candidateId)
      : null,
    job: app.jobPostId && typeof app.jobPostId === 'object'
      ? { id: String(app.jobPostId._id), job_title: app.jobPostId.jobTitle }
      : null,
    stage: app.agencyStageId && typeof app.agencyStageId === 'object'
      ? { id: String(app.agencyStageId._id), name: app.agencyStageId.name, order: app.agencyStageId.stageOrder }
      : null,
  });
  return base;
};

const getJobStages = async (job) => getAgencyStagesForJob(job);

const resolveStageId = (ref) => String(ref?._id || ref || '');

const formatStageRef = (stage) => {
  if (!stage) return null;
  return {
    id: String(stage._id),
    name: stage.name,
    order: stage.stageOrder,
    documents: CandidateFormService.formatStageDocumentList(stage),
  };
};

const parseDocumentCodes = (payload = {}) => {
  let codes = payload.document_codes ?? payload.documentCodes;
  if (codes === undefined || codes === null) return undefined;
  if (typeof codes === 'string') {
    const trimmed = codes.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      codes = parsed;
    } catch {
      codes = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(codes)) return undefined;
  return codes.map(String).filter(Boolean);
};

const getStageInfo = async (applicationId, agencyId) => {
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId })
    .populate('agencyStageId');
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  const job = await Model.JobPostModel.findById(app.jobPostId);
  const stages = await getJobStages(job);
  const currentIndex = stages.findIndex((s) => String(s._id) === resolveStageId(app.agencyStageId));
  const nextStage = currentIndex >= 0 && currentIndex < stages.length - 1 ? stages[currentIndex + 1] : null;
  const previousStage = currentIndex > 0 ? stages[currentIndex - 1] : null;
  const jobHiredCount = await Model.CandidateApplicationModel.countDocuments({
    jobPostId: app.jobPostId,
    status: 'Hired',
  });

  return {
    stages: stages.map((s) => formatStageRef(s)),
    current_stage: app.agencyStageId ? {
      id: String(app.agencyStageId._id || app.agencyStageId),
      name: app.agencyStageId.name,
      order: app.agencyStageId.stageOrder,
      documents: CandidateFormService.formatStageDocumentList(app.agencyStageId),
    } : null,
    next_stage: formatStageRef(nextStage),
    previous_stage: formatStageRef(previousStage),
    is_first_stage: currentIndex === 0,
    is_final_stage: currentIndex === stages.length - 1,
    status: app.status,
    hiring_completed: job?.hiringStatus === 'Complete',
    job_hiring_status: job?.hiringStatus || 'Open',
    caregiver_transferred: Boolean(app.caregiverAccountId),
    job_hired_count: jobHiredCount,
    can_hire: currentIndex === stages.length - 1 && app.status === 'Active',
  };
};

const formatCandidate = (doc) => {
  const client = functions.toClientDoc(doc);
  if (!client) return null;
  client.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  client.first_name = client.firstName;
  client.last_name = client.lastName;
  client.current_ctc = client.currentCtc;
  client.expected_ctc = client.expectedCtc;
  client.date_of_birth = client.dateOfBirth
    ? new Date(client.dateOfBirth).toISOString().slice(0, 10)
    : '';
  client.source_id = client.sourceId || '';
  client.availability = doc.availability || 'Available';
  client.profile_pic = client.profilePicPath ? buildUploadUrl(client.profilePicPath) : '';
  client.resume = client.resumePath ? buildUploadUrl(client.resumePath) : '';
  return client;
};

const getUploadedFilePath = (req, field) => {
  const file = req.files?.[field]?.[0];
  if (!file) return '';
  const sub = field === 'profile_pic' ? 'profile_pics' : 'resumes';
  return `candidates/${sub}/${file.filename}`;
};

const formatApplication = (doc, extras = {}) => {
  const client = functions.toClientDoc(doc);
  if (!client) return null;
  client.candidateId = String(doc.candidateId?._id || doc.candidateId || '');
  client.jobPostId = String(doc.jobPostId?._id || doc.jobPostId || '');
  client.agencyStageId = doc.agencyStageId
    ? String(doc.agencyStageId._id || doc.agencyStageId)
    : '';
  return { ...client, ...extras };
};

const getFirstStageForJob = async (job) => {
  const stages = await getAgencyStagesForJob(job);
  return stages[0] || null;
};

const refreshAvailability = async (candidateId) => {
  const candidate = await Model.CandidateModel.findById(candidateId);
  if (!candidate || candidate.availability === 'Unavailable') return;
  const placed = await Model.CandidateApplicationModel.countDocuments({
    candidateId,
    status: { $in: ['Active', 'Hired'] },
  });
  candidate.availability = placed > 0 ? 'Assigned' : 'Available';
  await candidate.save();
};

const applyForJob = async (req, payload) => {
  const agencyId = getAgencyId(req);
  const job = await Model.JobPostModel.findOne({ _id: payload.job_id, agencyId });
  if (!job) throw new Error(constants.MESSAGE.JOB.NOT_FOUND);
  // Multiple hires: reopen a completed cycle when adding another candidate
  if (job.hiringStatus === 'Complete') {
    job.hiringStatus = 'Open';
    await job.save();
  }

  let existingCandidate = null;
  if (payload.candidate_id) {
    existingCandidate = await Model.CandidateModel.findOne({ _id: payload.candidate_id, agencyId });
    if (!existingCandidate) throw new Error(constants.MESSAGE.CANDIDATE.NOT_FOUND || 'Candidate not found');
    if (existingCandidate.availability === 'Unavailable') {
      throw new Error('This candidate is unavailable for a new job');
    }
  } else if (payload.email) {
    existingCandidate = await Model.CandidateModel.findOne({
      agencyId,
      email: payload.email.toLowerCase(),
    });
  }

  let candidate = existingCandidate;
  if (!candidate) {
    await assertEmailGloballyAvailable(payload.email);

    const profilePicPath = getUploadedFilePath(req, 'profile_pic');
    const resumePath = getUploadedFilePath(req, 'resume');
    const dateOfBirth = payload.date_of_birth ? new Date(payload.date_of_birth) : undefined;

    candidate = await Model.CandidateModel.create({
      agencyId,
      firstName: payload.first_name,
      lastName: payload.last_name,
      email: payload.email.toLowerCase(),
      phone: payload.phone || '',
      designation: payload.designation || '',
      location: payload.location || '',
      country: payload.country || '',
      education: payload.education || '',
      experience: parseExperience(payload.experience),
      currentCtc: Number(payload.current_ctc) || 0,
      expectedCtc: Number(payload.expected_ctc) || 0,
      dateOfBirth: dateOfBirth && !Number.isNaN(dateOfBirth.getTime()) ? dateOfBirth : undefined,
      summary: payload.summary || '',
      skills: payload.skills || '',
      sourceId: payload.source_id || '',
      profilePicPath,
      resumePath,
    });
  }

  const existingApp = await Model.CandidateApplicationModel.findOne({
    candidateId: candidate._id,
    jobPostId: job._id,
  });
  if (existingApp) throw new Error(constants.MESSAGE.CANDIDATE.ALREADY_APPLIED);

  candidate.availability = 'Assigned';
  await candidate.save();

  const firstStage = await getFirstStageForJob(job);

  const application = await Model.CandidateApplicationModel.create({
    agencyId,
    candidateId: candidate._id,
    jobPostId: job._id,
    agencyStageId: firstStage?._id,
    status: 'Active',
  });

  const populated = await Model.CandidateApplicationModel.findById(application._id)
    .populate('candidateId')
    .populate('jobPostId')
    .populate('agencyStageId');

  const formatted = formatApplication(populated, {
    candidate: formatCandidate(populated.candidateId),
    job: populated.jobPostId ? {
      id: String(populated.jobPostId._id),
      job_title: populated.jobPostId.jobTitle,
    } : null,
    stage: populated.agencyStageId ? {
      id: String(populated.agencyStageId._id),
      name: populated.agencyStageId.name,
    } : null,
  });

  try {
    const agency = await Model.AgencyModel.findById(agencyId).select('name');
    if (candidate.email) {
      await sendCandidateApplicationEmail({
        to: candidate.email,
        candidateName: `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || 'Candidate',
        jobTitle: job.jobTitle,
        agencyName: agency?.name,
        stageName: firstStage?.name,
      });
    }
  } catch (err) {
    console.error('[applyForJob] application email failed', err.message);
  }

  NotificationService.emit(async () => {
    const agency = await Model.AgencyModel.findById(agencyId).select('name').lean();
    const agencyName = agency?.name || 'Agency';
    const candidateName = `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || 'Candidate';
    const payload = {
      type: NotificationService.TYPES.HIRING_APPLICATION_RECEIVED,
      category: 'hiring',
      title: 'New job application',
      body: `${candidateName} applied for ${job.jobTitle}.`,
      tone: 'info',
      actionUrl: '/agency/hr/hiring-pipeline',
      entityType: 'CandidateApplication',
      entityId: application._id,
      metadata: { candidateName, jobTitle: job.jobTitle },
    };
    await NotificationService.notifyAgency(agencyId, payload, { moduleKey: 'AGENCY_HIRING_PIPELINE' });
    await NotificationService.notifyPlatformAdmins({
      ...payload,
      title: `New application — ${agencyName}`,
      body: `${agencyName}: ${candidateName} applied for ${job.jobTitle}.`,
      actionUrl: '/admin/users',
    });
  });

  try {
    const formAccess = await CandidateFormService.issueStageAccess(
      req,
      application._id,
      { documentCodes: parseDocumentCodes(payload), skipNotify: true },
    );
    if (!formAccess.skipped) {
      formatted.form_url = formAccess.form_url;
      formatted.form_progress = formAccess.access ? {
        form_url: formAccess.form_url,
        email_sent_at: formAccess.access.email_sent_at,
      } : null;
    }
  } catch (err) {
    console.error('[applyForJob] form access issue failed', err.message);
  }

  return formatted;
};

const ensureAvailability = async (agencyId) => {
  const missing = await Model.CandidateModel.find({
    agencyId,
    $or: [{ availability: { $exists: false } }, { availability: null }, { availability: '' }],
  });
  if (!missing.length) return;
  const placed = await Model.CandidateApplicationModel.find({
    agencyId,
    status: { $in: ['Active', 'Hired'] },
  }).select('candidateId').lean();
  const placedIds = new Set(placed.map((row) => String(row.candidateId)));
  await Promise.all(missing.map(async (doc) => {
    doc.availability = placedIds.has(String(doc._id)) ? 'Assigned' : 'Available';
    await doc.save();
  }));
};

const listCandidates = async (req) => {
  const agencyId = getAgencyId(req);
  await ensureAvailability(agencyId);
  const docs = await Model.CandidateModel.find({ agencyId }).sort({ firstName: 1, lastName: 1 });
  return docs.map((doc) => formatCandidate(doc));
};

const setAvailability = async (req, candidateId, availability) => {
  const agencyId = getAgencyId(req);
  const candidate = await Model.CandidateModel.findOne({ _id: candidateId, agencyId });
  if (!candidate) throw new Error(constants.MESSAGE.CANDIDATE.NOT_FOUND || 'Candidate not found');
  candidate.availability = availability;
  await candidate.save();
  return formatCandidate(candidate);
};

const getAllApplications = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  await ensureAvailability(agencyId);
  const filter = { agencyId };
  if (query.job_id) filter.jobPostId = query.job_id;
  if (query.status) filter.status = query.status;

  const apps = await Model.CandidateApplicationModel.find(filter)
    .populate('candidateId')
    .populate('jobPostId')
    .populate('agencyStageId')
    .sort({ createdAt: -1 });

  return apps.map((app) => formatApplication(app, {
    candidate: formatCandidate(app.candidateId),
    job: app.jobPostId ? {
      id: String(app.jobPostId._id),
      job_title: app.jobPostId.jobTitle,
      job_location: app.jobPostId.jobLocation,
      hiring_status: app.jobPostId.hiringStatus || 'Open',
    } : null,
    stage: app.agencyStageId ? {
      id: String(app.agencyStageId._id),
      name: app.agencyStageId.name,
    } : null,
  }));
};

const setStage = async (req, applicationId, stageId, options = {}) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId });
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  const job = await Model.JobPostModel.findById(app.jobPostId);
  const stages = await getAgencyStagesForJob(job);
  const valid = stages.some((s) => String(s._id) === String(stageId));
  if (!valid) throw new Error(constants.MESSAGE.CANDIDATE.INVALID_STAGE);

  app.agencyStageId = stageId;
  app.status = 'Active';
  await app.save();

  try {
    await CandidateFormService.issueStageAccess(req, applicationId, {
      documentCodes: parseDocumentCodes({ document_codes: options.documentCodes }),
    });
  } catch (err) {
    console.error('[setStage] form access issue failed', err.message);
  }

  return formatApplication(app);
};

const removeHireBinding = (job, applicationId) => {
  job.hiredBindings = (job.hiredBindings || []).filter(
    (b) => String(b.applicationId) !== String(applicationId),
  );
};

const syncJobAfterHireRemoved = async (job) => {
  const hiredCount = await Model.CandidateApplicationModel.countDocuments({
    jobPostId: job._id,
    status: 'Hired',
  });
  if (hiredCount === 0 && job.hiringStatus === 'Complete') {
    job.hiringStatus = 'Open';
  }
  await job.save();
};

const assertHiredCandidateEditable = async (job) => {
  // Multiple-hire support: reopen a completed cycle instead of blocking edits
  if (job?.hiringStatus === 'Complete') {
    job.hiringStatus = 'Open';
    await job.save();
  }
};

const formatCaregiverAccount = (account, extras = {}) => ({
  id: String(account._id),
  email: account.email,
  userId: account.userId,
  fullName: account.fullName,
  role: account.role,
  status: account.status,
  tempPassword: extras.tempPassword || null,
  isNewAccount: Boolean(extras.tempPassword),
  jobTitle: extras.jobTitle || null,
  jobId: extras.jobId ? String(extras.jobId) : null,
});

const transferHiredApplicationToCaregiver = async (req, app, job) => {
  const agencyId = getAgencyId(req);

  if (app.caregiverAccountId) {
    const existing = await Model.AgencyAccountModel.findById(app.caregiverAccountId);
    if (existing) {
      return formatCaregiverAccount(existing, {
        jobTitle: job.jobTitle,
        jobId: job._id,
      });
    }
  }

  const candidate = await Model.CandidateModel.findById(app.candidateId?._id || app.candidateId);
  if (!candidate) throw new Error(constants.MESSAGE.CANDIDATE.NOT_FOUND);

  let caregiverAccount = await Model.AgencyAccountModel.findOne({
    email: candidate.email,
    agencyId,
  });

  let tempPassword = null;
  if (!caregiverAccount) {
    await assertEmailGloballyAvailable(candidate.email, { candidateId: candidate._id });

    tempPassword = `Care@${functions.generateRandomStringAndNumbers(6)}`;
    caregiverAccount = new Model.AgencyAccountModel({
      userId: candidate.email.toLowerCase(),
      email: candidate.email.toLowerCase(),
      fullName: `${candidate.firstName} ${candidate.lastName}`.trim(),
      role: 'CAREGIVER',
      status: 'Active',
      agencyId,
      candidateId: candidate._id,
      sourceJobPostId: job._id,
      phone: candidate.phone || '',
      dateOfBirth: candidate.dateOfBirth
        ? new Date(candidate.dateOfBirth).toISOString().slice(0, 10)
        : '',
      regularWeeklyHours: 40,
      password: 'placeholder',
    });
    await caregiverAccount.setPassword(tempPassword);
    await caregiverAccount.save();
    caregiverAccount.employeeId = `CG-${String(caregiverAccount._id).slice(-6).toUpperCase()}`;
    await caregiverAccount.save();
  } else if (caregiverAccount.role !== 'CAREGIVER') {
    throw new Error(constants.MESSAGE.CANDIDATE.CAREGIVER_ACCOUNT_CONFLICT);
  } else {
    caregiverAccount.candidateId = candidate._id;
    caregiverAccount.sourceJobPostId = job._id;
    if (!caregiverAccount.phone && candidate.phone) caregiverAccount.phone = candidate.phone;
    if (!caregiverAccount.dateOfBirth && candidate.dateOfBirth) {
      caregiverAccount.dateOfBirth = new Date(candidate.dateOfBirth).toISOString().slice(0, 10);
    }
    if (!caregiverAccount.employeeId) {
      caregiverAccount.employeeId = `CG-${String(caregiverAccount._id).slice(-6).toUpperCase()}`;
    }
    await caregiverAccount.save();
  }

  candidate.caregiverAccountId = caregiverAccount._id;
  await candidate.save();

  app.caregiverAccountId = caregiverAccount._id;
  await app.save();
  try {
    await LeavePolicyService.ensureCaregiverLeaveBalance(agencyId, caregiverAccount._id);
  } catch (err) {
    console.error('[hire] leave balance seed failed', err.message);
  }

  const binding = (job.hiredBindings || []).find(
    (b) => String(b.applicationId) === String(app._id),
  );
  if (binding) {
    binding.caregiverAccountId = caregiverAccount._id;
  } else {
    job.hiredBindings = job.hiredBindings || [];
    job.hiredBindings.push({
      applicationId: app._id,
      candidateId: candidate._id,
      caregiverAccountId: caregiverAccount._id,
      boundAt: new Date(),
    });
  }
  await job.save();

  try {
    if (caregiverAccount.email) {
      const agency = await Model.AgencyModel.findById(agencyId).select('name');
      await sendCaregiverWelcomeEmail({
        to: caregiverAccount.email,
        caregiverName: caregiverAccount.fullName || `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || 'Caregiver',
        agencyName: agency?.name,
        jobTitle: job.jobTitle,
        email: caregiverAccount.email,
        password: tempPassword,
      });
    }
  } catch (err) {
    console.error('[transferHiredApplicationToCaregiver] welcome email failed', err.message);
  }

  NotificationService.emit(async () => {
    const agency = await Model.AgencyModel.findById(agencyId).select('name').lean();
    const caregiverName = caregiverAccount.fullName
      || `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim()
      || 'Caregiver';
    const payload = {
      type: NotificationService.TYPES.CAREGIVER_HIRED,
      category: 'hiring',
      title: 'Caregiver hired',
      body: `${caregiverName} was hired for ${job.jobTitle} and added to the caregiver roster.`,
      tone: 'success',
      actionUrl: '/agency/caregivers',
      entityType: 'CandidateApplication',
      entityId: app._id,
      metadata: { caregiverName, jobTitle: job.jobTitle },
    };
    await NotificationService.notifyAccount(caregiverAccount._id, {
      ...payload,
      title: 'Welcome to the team',
      body: `You were hired for ${job.jobTitle}. Check your email for portal login details.`,
      actionUrl: '/caregiver/dashboard',
    });
    await NotificationService.notifyAgency(agencyId, payload, { moduleKey: 'AGENCY_CAREGIVERS' });
    await NotificationService.notifyPlatformAdmins({
      ...payload,
      title: `Caregiver hired — ${agency?.name || 'Agency'}`,
      actionUrl: '/admin/caregivers',
    });
  });

  return formatCaregiverAccount(caregiverAccount, {
    tempPassword,
    jobTitle: job.jobTitle,
    jobId: job._id,
  });
};

const completeHire = async (req, applicationId) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId })
    .populate('candidateId')
    .populate('jobPostId');
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  const job = await Model.JobPostModel.findById(app.jobPostId?._id || app.jobPostId);
  const stages = await getJobStages(job);
  const currentIndex = stages.findIndex((s) => String(s._id) === resolveStageId(app.agencyStageId));
  if (currentIndex !== stages.length - 1) {
    throw new Error(constants.MESSAGE.CANDIDATE.NOT_FINAL_STAGE);
  }
  if (app.status === 'Hired') {
    throw new Error(constants.MESSAGE.CANDIDATE.ALREADY_HIRED);
  }

  const candidate = app.candidateId;
  if (!candidate) throw new Error(constants.MESSAGE.CANDIDATE.NOT_FOUND);

  app.status = 'Hired';
  await app.save();

  const bindingExists = job.hiredBindings?.some(
    (b) => String(b.applicationId) === String(app._id),
  );
  if (!bindingExists) {
    job.hiredBindings = job.hiredBindings || [];
    job.hiredBindings.push({
      applicationId: app._id,
      candidateId: candidate._id || candidate,
      boundAt: new Date(),
    });
  }

  // Existing jobs marked Complete under the old one-hire rule: reopen so more
  // candidates can be hired, then transferred when hiring is marked complete again.
  let transferredCaregiver = null;
  if (job.hiringStatus === 'Complete') {
    job.hiringStatus = 'Open';
    await job.save();
    transferredCaregiver = await transferHiredApplicationToCaregiver(req, app, job);
  } else {
    await job.save();
  }

  const hiredCount = await Model.CandidateApplicationModel.countDocuments({
    jobPostId: job._id,
    status: 'Hired',
  });

  return {
    application: formatApplication(app, {
      candidate: formatCandidate(candidate),
    }),
    hired_count: hiredCount,
    caregiver: transferredCaregiver,
    message: transferredCaregiver
      ? 'Candidate hired and added to the caregiver roster. Hiring is open again so you can hire more candidates for this job.'
      : hiredCount > 1
        ? `${hiredCount} candidates are hired for this job. Mark the hiring cycle complete to add them to your caregiver roster.`
        : 'Mark the job hiring cycle complete to add this candidate to your caregiver roster.',
  };
};

const moveToNextStage = async (req, applicationId, options = {}) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId });
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);
  if (app.status !== 'Active') throw new Error(constants.MESSAGE.CANDIDATE.NOT_ACTIVE);

  const job = await Model.JobPostModel.findById(app.jobPostId);
  const stages = await getJobStages(job);
  const currentIndex = stages.findIndex((s) => String(s._id) === resolveStageId(app.agencyStageId));
  if (currentIndex < 0 || currentIndex >= stages.length - 1) {
    throw new Error(constants.MESSAGE.CANDIDATE.NO_NEXT_STAGE);
  }

  const completedStage = stages[currentIndex];
  const nextStage = stages[currentIndex + 1];

  app.agencyStageId = nextStage._id;
  await app.save();

  try {
    await CandidateFormService.issueStageAccess(req, applicationId, {
      documentCodes: parseDocumentCodes({ document_codes: options.documentCodes }),
    });
  } catch (err) {
    console.error('[moveToNextStage] form access issue failed', err.message);
  }

  try {
    const [candidate, agency] = await Promise.all([
      Model.CandidateModel.findById(app.candidateId).select('email firstName lastName'),
      Model.AgencyModel.findById(agencyId).select('name'),
    ]);
    if (candidate?.email) {
      await sendCandidateRoundCompletedEmail({
        to: candidate.email,
        candidateName: `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || 'Candidate',
        jobTitle: job?.jobTitle,
        agencyName: agency?.name,
        completedStageName: completedStage?.name,
        nextStageName: nextStage?.name,
      });
    }
  } catch (err) {
    console.error('[moveToNextStage] congrats email failed', err.message);
  }

  NotificationService.emit(async () => {
    const [agency, candidateDoc] = await Promise.all([
      Model.AgencyModel.findById(agencyId).select('name').lean(),
      Model.CandidateModel.findById(app.candidateId).select('firstName lastName'),
    ]);
    const candidateName = candidateDoc
      ? `${candidateDoc.firstName || ''} ${candidateDoc.lastName || ''}`.trim() || 'Candidate'
      : 'Candidate';
    const payload = {
      type: NotificationService.TYPES.HIRING_STAGE_ADVANCED,
      category: 'hiring',
      title: 'Candidate advanced to next stage',
      body: `${candidateName} moved from ${completedStage?.name || 'stage'} to ${nextStage?.name || 'next stage'} for ${job?.jobTitle || 'position'}.`,
      tone: 'info',
      actionUrl: '/agency/hr/hiring-pipeline',
      entityType: 'CandidateApplication',
      entityId: app._id,
      metadata: {
        candidateName,
        completedStage: completedStage?.name,
        nextStage: nextStage?.name,
        jobTitle: job?.jobTitle,
      },
    };
    await NotificationService.notifyAgency(agencyId, payload, { moduleKey: 'AGENCY_HIRING_PIPELINE' });
    await NotificationService.notifyPlatformAdmins({
      ...payload,
      title: `Hiring stage update — ${agency?.name || 'Agency'}`,
      actionUrl: '/admin/users',
    });
  });

  const populated = await Model.CandidateApplicationModel.findById(app._id)
    .populate('candidateId')
    .populate('agencyStageId');
  return formatApplicationPopulated(populated);
};

const moveToPreviousStage = async (req, applicationId, options = {}) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId });
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);
  if (app.status !== 'Active') throw new Error(constants.MESSAGE.CANDIDATE.NOT_ACTIVE);

  const job = await Model.JobPostModel.findById(app.jobPostId);
  const stages = await getJobStages(job);
  const currentIndex = stages.findIndex((s) => String(s._id) === resolveStageId(app.agencyStageId));
  if (currentIndex <= 0) {
    throw new Error(constants.MESSAGE.CANDIDATE.NO_PREVIOUS_STAGE);
  }

  app.agencyStageId = stages[currentIndex - 1]._id;
  await app.save();

  try {
    await CandidateFormService.issueStageAccess(req, applicationId, {
      documentCodes: parseDocumentCodes({ document_codes: options.documentCodes }),
    });
  } catch (err) {
    console.error('[moveToPreviousStage] form access issue failed', err.message);
  }

  const populated = await Model.CandidateApplicationModel.findById(app._id)
    .populate('candidateId')
    .populate('agencyStageId');
  return formatApplicationPopulated(populated);
};

const rejectApplication = async (req, applicationId) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId })
    .populate('candidateId')
    .populate('agencyStageId');
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  let job = null;
  if (app.status === 'Hired') {
    job = await Model.JobPostModel.findById(app.jobPostId);
    await assertHiredCandidateEditable(job);
    removeHireBinding(job, app._id);
    app.caregiverAccountId = undefined;
  }

  app.status = 'Rejected';
  app.rejectedAt = new Date();
  await app.save();
  await refreshAvailability(app.candidateId?._id || app.candidateId);

  if (job) await syncJobAfterHireRemoved(job);
  return formatApplicationPopulated(app);
};

const deleteApplication = async (req, applicationId) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId });
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  let job = null;
  if (app.status === 'Hired') {
    job = await Model.JobPostModel.findById(app.jobPostId);
    await assertHiredCandidateEditable(job);
    removeHireBinding(job, app._id);
    await syncJobAfterHireRemoved(job);
  }

  const candidateId = app.candidateId;

  await Promise.all([
    Model.CandidateFormSubmissionModel.deleteMany({ applicationId: app._id, agencyId }),
    Model.InterviewFeedbackModel.deleteMany({ applicationId: app._id, agencyId }),
    Model.CandidateStageAccessModel.deleteMany({ applicationId: app._id, agencyId }),
  ]);

  await Model.CandidateApplicationModel.deleteOne({ _id: app._id, agencyId });

  if (candidateId) {
    const otherApps = await Model.CandidateApplicationModel.countDocuments({
      agencyId,
      candidateId,
    });
    if (otherApps === 0) {
      await Model.CandidateModel.deleteOne({ _id: candidateId, agencyId });
    } else {
      await refreshAvailability(candidateId);
    }
  }

  return { id: String(applicationId) };
};

const undoHire = async (req, applicationId) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId });
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);
  if (app.status !== 'Hired') throw new Error(constants.MESSAGE.CANDIDATE.NOT_HIRED);

  const job = await Model.JobPostModel.findById(app.jobPostId);
  await assertHiredCandidateEditable(job);
  const stages = await getJobStages(job);
  const finalStage = stages[stages.length - 1];
  if (!finalStage) throw new Error(constants.MESSAGE.CANDIDATE.INVALID_STAGE);

  app.status = 'Active';
  app.caregiverAccountId = undefined;
  app.agencyStageId = finalStage._id;
  await app.save();

  if (job) {
    removeHireBinding(job, app._id);
    await syncJobAfterHireRemoved(job);
  }

  const populated = await Model.CandidateApplicationModel.findById(app._id)
    .populate('candidateId')
    .populate('agencyStageId');
  return formatApplicationPopulated(populated);
};

const getByJobAndStage = async (req, jobId, stageId) => {
  const agencyId = getAgencyId(req);
  const job = await Model.JobPostModel.findOne({ _id: jobId, agencyId });
  if (!job) throw new Error(constants.MESSAGE.JOB.NOT_FOUND);

  const filter = { agencyId, jobPostId: jobId, status: 'Active' };
  if (stageId && stageId !== 'all') {
    filter.agencyStageId = stageId;
  }

  const apps = await Model.CandidateApplicationModel.find(filter)
    .populate('candidateId')
    .populate('agencyStageId')
    .sort({ createdAt: -1 });

  const stageInfo = stageId && stageId !== 'all'
    ? await Model.AgencyStageModel.findById(stageId)
    : null;

  const applications = await Promise.all(apps.map(async (app) => {
    const info = await getStageInfo(app._id, agencyId);
    return { ...formatApplicationPopulated(app), stage_info: info };
  }));

  const enriched = await CandidateFormService.enrichApplicationsWithFormProgress(
    applications,
    stageId,
  );

  const withFeedback = await InterviewFeedbackService.enrichApplicationsWithFeedback(
    enriched,
    stageId,
  );

  return {
    job: { id: String(job._id), job_title: job.jobTitle },
    stage: stageInfo ? { id: String(stageInfo._id), name: stageInfo.name } : null,
    applications: withFeedback,
  };
};

const getRejectedByJob = async (req, jobId) => {
  const agencyId = getAgencyId(req);
  const apps = await Model.CandidateApplicationModel.find({
    agencyId,
    jobPostId: jobId,
    status: 'Rejected',
  })
    .populate('candidateId')
    .populate('agencyStageId')
    .sort({ rejectedAt: -1 });

  return apps.map((app) => formatApplicationPopulated(app));
};

const completeJobHiring = async (req, jobId) => {
  const agencyId = getAgencyId(req);
  const job = await Model.JobPostModel.findOne({ _id: jobId, agencyId });
  if (!job) throw new Error(constants.MESSAGE.JOB.NOT_FOUND);
  if (job.hiringStatus === 'Complete') {
    throw new Error(constants.MESSAGE.JOB.HIRING_ALREADY_COMPLETE);
  }

  const hiredApps = await Model.CandidateApplicationModel.find({
    jobPostId: jobId,
    status: 'Hired',
  }).populate('candidateId');

  if (hiredApps.length === 0) {
    throw new Error(constants.MESSAGE.JOB.HIRING_COMPLETE_REQUIRES_HIRE);
  }

  const caregivers = [];
  for (const app of hiredApps) {
    const caregiver = await transferHiredApplicationToCaregiver(req, app, job);
    caregivers.push(caregiver);
  }

  job.hiringStatus = 'Complete';
  await job.save();

  return {
    id: String(job._id),
    job_title: job.jobTitle,
    hiringStatus: job.hiringStatus,
    status: job.status,
    hired_count: hiredApps.length,
    caregivers,
    hired_bindings: (job.hiredBindings || []).map((b) => ({
      applicationId: String(b.applicationId),
      candidateId: String(b.candidateId),
      caregiverAccountId: b.caregiverAccountId ? String(b.caregiverAccountId) : null,
    })),
  };
};

const reopenJobHiring = async (req, jobId) => {
  const agencyId = getAgencyId(req);
  const job = await Model.JobPostModel.findOne({ _id: jobId, agencyId });
  if (!job) throw new Error(constants.MESSAGE.JOB.NOT_FOUND);

  job.hiringStatus = 'Open';
  await job.save();

  return {
    id: String(job._id),
    job_title: job.jobTitle,
    hiringStatus: job.hiringStatus,
    status: job.status,
  };
};

const getStats = async (req) => {
  const agencyId = getAgencyId(req);
  const jobs = await Model.JobPostModel.find({ agencyId }).sort({ createdAt: -1 });
  const allStages = await Model.AgencyStageModel.find({ agencyId, isActive: true }).sort({ stageOrder: 1 });

  const applications = await Model.CandidateApplicationModel.find({ agencyId });

  const data = await Promise.all(jobs.map(async (job) => {
    const jobStages = await getAgencyStagesForJob(job);
    const stageMap = Object.fromEntries(jobStages.map((s) => [String(s._id), s.name]));
    const stages = {};
    jobStages.forEach((s) => { stages[s.name] = 0; });

    let hired = 0;
    let rejected = 0;
    applications
      .filter((a) => String(a.jobPostId) === String(job._id))
      .forEach((a) => {
        if (a.status === 'Hired') {
          hired += 1;
        } else if (a.status === 'Rejected') {
          rejected += 1;
        } else if (a.status === 'Active' && a.agencyStageId) {
          const name = stageMap[String(a.agencyStageId)];
          if (name) stages[name] = (stages[name] || 0) + 1;
        }
      });

    const activeTotal = Object.values(stages).reduce((sum, n) => sum + n, 0);
    return {
      job_id: String(job._id),
      job_title: job.jobTitle,
      hiring_status: job.hiringStatus || 'Open',
      hired,
      rejected,
      total: activeTotal + hired + rejected,
      stages,
      stages_metadata: jobStages.map((s) => ({
        id: String(s._id),
        name: s.name,
        order: s.stageOrder,
      })),
    };
  }));

  const stagesMetadata = allStages.map((s) => ({
    id: String(s._id),
    name: s.name,
    order: s.stageOrder,
  }));

  return { data, stages_metadata: stagesMetadata };
};

const getHiredForJob = async (req, jobId) => {
  const agencyId = getAgencyId(req);
  const job = await Model.JobPostModel.findOne({ _id: jobId, agencyId });
  if (!job) throw new Error(constants.MESSAGE.JOB.NOT_FOUND);

  const apps = await Model.CandidateApplicationModel.find({ jobPostId: jobId, status: 'Hired' })
    .populate('candidateId')
    .populate('agencyStageId')
    .sort({ updatedAt: -1 });

  const stages = await getJobStages(job);
  const finalStage = stages[stages.length - 1];
  const hiredCount = apps.length;
  const jobHiringComplete = job.hiringStatus === 'Complete';

  return apps.map((app) => ({
    ...formatApplicationPopulated(app),
    stage_info: {
      final_stage: finalStage
        ? { id: String(finalStage._id), name: finalStage.name, order: finalStage.stageOrder }
        : null,
      hiring_completed: jobHiringComplete,
      job_hiring_status: job.hiringStatus || 'Open',
      caregiver_transferred: Boolean(app.caregiverAccountId),
      job_hired_count: hiredCount,
      can_hire: false,
      is_final_stage: true,
    },
  }));
};

const sendEmail = async (req, applicationId, payload) => {
  const agencyId = getAgencyId(req);
  const app = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId })
    .populate('candidateId');
  if (!app) throw new Error(constants.MESSAGE.CANDIDATE.APPLICATION_NOT_FOUND);

  const candidate = app.candidateId;
  if (!candidate?.email) throw new Error(constants.MESSAGE.CANDIDATE.EMAIL_MISSING);

  const agency = await Model.AgencyModel.findById(agencyId).select('name');
  const sender = req.agency_owner || req.hr;

  await sendCandidateCustomEmail({
    to: candidate.email,
    candidateName: `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim(),
    agencyName: agency?.name,
    subject: payload.subject,
    message: payload.message,
    senderName: sender?.fullName || sender?.name || '',
  });

  NotificationService.emit(async () => {
    await NotificationService.notifyAgency(agencyId, {
      type: NotificationService.TYPES.MESSAGE_RECEIVED,
      category: 'message',
      title: 'Candidate email sent',
      body: `Email "${payload.subject || 'Message'}" sent to ${`${candidate.firstName || ''} ${candidate.lastName || ''}`.trim()}.`,
      tone: 'info',
      actionUrl: '/agency/hr/hiring-pipeline',
      entityType: 'CandidateApplication',
      entityId: app._id,
      metadata: { subject: payload.subject, candidateEmail: candidate.email },
    }, { moduleKey: 'AGENCY_HIRING_PIPELINE' });
  });

  return {
    id: String(app._id),
    email: candidate.email,
    subject: payload.subject,
  };
};

const updateCandidate = async (req, applicationId, payload) => {
  const agencyId = getAgencyId(req);
  const application = await Model.CandidateApplicationModel.findOne({ _id: applicationId, agencyId })
    .populate('candidateId')
    .populate('jobPostId')
    .populate('agencyStageId');
  if (!application) throw new Error(constants.MESSAGE.CANDIDATE.NOT_FOUND || 'Candidate not found');

  const candidate = application.candidateId;
  if (!candidate) throw new Error('Candidate not found');

  const email = String(payload.email || '').trim().toLowerCase();
  if (email && email !== String(candidate.email || '').toLowerCase()) {
    await assertEmailGloballyAvailable(email, { candidateId: candidate._id });
  }

  const dateOfBirth = payload.date_of_birth ? new Date(payload.date_of_birth) : null;
  const profilePicPath = getUploadedFilePath(req, 'profile_pic');
  const resumePath = getUploadedFilePath(req, 'resume');

  candidate.firstName = payload.first_name;
  candidate.lastName = payload.last_name;
  candidate.email = email;
  candidate.phone = payload.phone || '';
  candidate.designation = payload.designation || '';
  candidate.location = payload.location || '';
  candidate.country = payload.country || '';
  candidate.education = payload.education || '';
  candidate.experience = parseExperience(payload.experience);
  candidate.currentCtc = Number(payload.current_ctc) || 0;
  candidate.expectedCtc = Number(payload.expected_ctc) || 0;
  candidate.dateOfBirth = dateOfBirth && !Number.isNaN(dateOfBirth.getTime()) ? dateOfBirth : undefined;
  candidate.summary = payload.summary || '';
  candidate.skills = payload.skills || '';
  if (profilePicPath) candidate.profilePicPath = profilePicPath;
  if (resumePath) candidate.resumePath = resumePath;
  await candidate.save();

  return formatApplication(application, {
    candidate: formatCandidate(candidate),
    job: application.jobPostId ? {
      id: String(application.jobPostId._id),
      job_title: application.jobPostId.jobTitle,
    } : null,
    stage: application.agencyStageId ? {
      id: String(application.agencyStageId._id),
      name: application.agencyStageId.name,
    } : null,
  });
};

module.exports = {
  applyForJob,
  updateCandidate,
  listCandidates,
  setAvailability,
  getAllApplications,
  setStage,
  moveToNextStage,
  moveToPreviousStage,
  rejectApplication,
  deleteApplication,
  undoHire,
  completeHire,
  getStageInfo,
  getByJobAndStage,
  getRejectedByJob,
  completeJobHiring,
  reopenJobHiring,
  getStats,
  getHiredForJob,
  sendEmail,
  formatCandidate,
  formatApplication,
};
