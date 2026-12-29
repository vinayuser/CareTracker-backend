const router = require('express').Router();
const path = require('path');
const multer = require('multer');
const Controller = require('../controller');
const Auth = require('../common/authenticate');

const assessmentFormUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

router.get('/openapi/mobile', (req, res) => {
  res.sendFile(path.join(__dirname, '../docs/openapi-mobile.json'));
});

// Unified auth
router.get('/email/preferences', Controller.EmailPreferenceController.getPreferences);
router.post('/email/preferences', Controller.EmailPreferenceController.savePreferences);
router.post('/email/unsubscribe', Controller.EmailPreferenceController.unsubscribe);

router.get('/legal', Controller.LegalPageController.getPublicList);
router.get('/privacy-policy', Controller.LegalPageController.getPublicPrivacy);
router.get('/terms-and-conditions', Controller.LegalPageController.getPublicTerms);
router.get('/legal/privacy-policy', Controller.LegalPageController.getPublicPrivacy);
router.get('/legal/terms-and-conditions', Controller.LegalPageController.getPublicTerms);
router.get('/legal/:slug', Controller.LegalPageController.getPublic);
router.get('/admin/legal', Auth.authenticate('super_admin'), Controller.LegalPageController.list);
router.get('/admin/legal/:slug', Auth.authenticate('super_admin'), Controller.LegalPageController.getAdmin);
router.put('/admin/legal/:slug', Auth.authenticate('super_admin'), Controller.LegalPageController.save);

router.get(
  '/security/session-policy',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.PlatformSecuritySettingsController.get,
);
router.get(
  '/admin/security/session-policy',
  Auth.authenticate('super_admin'),
  Controller.PlatformSecuritySettingsController.get,
);
router.put(
  '/admin/security/session-policy',
  Auth.authenticate('super_admin'),
  Controller.PlatformSecuritySettingsController.update,
);

router.post('/demo-requests', Controller.DemoEnquiryController.create);
router.get('/admin/enquiries', Auth.authenticate('super_admin'), Controller.DemoEnquiryController.list);
router.get('/admin/enquiries/:id', Auth.authenticate('super_admin'), Controller.DemoEnquiryController.getOne);

router.post('/auth/login', Controller.AdminAuthController.login);
router.post('/auth/login/2fa', Controller.AdminAuthController.loginTwoFactor);
router.post('/auth/forgot-password', Controller.AdminAuthController.forgotPassword);
router.post('/auth/reset-password', Controller.AdminAuthController.resetPassword);
router.post('/auth/2fa/recovery/request', Controller.AdminAuthController.requestTwoFactorRecovery);
router.post('/auth/2fa/recovery/confirm', Controller.AdminAuthController.confirmTwoFactorRecovery);
router.get(
  '/auth/me',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.me,
);
router.get(
  '/auth/session/status',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.sessionStatus,
);
router.post(
  '/auth/session/touch',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.sessionTouch,
);
router.post(
  '/auth/session/keepalive',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.sessionKeepAlive,
);
router.put(
  '/auth/me',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.updateProfile,
);
router.patch(
  '/auth/password',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.changePassword,
);
router.get(
  '/auth/check-login-id',
  Auth.authenticate('agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.checkLoginId,
);
router.get(
  '/auth/2fa/status',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.twoFactorStatus,
);
router.post(
  '/auth/2fa/setup',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.twoFactorSetup,
);
router.post(
  '/auth/2fa/verify',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.twoFactorVerifySetup,
);
router.post(
  '/auth/2fa/disable',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.AdminAuthController.twoFactorDisable,
);

// Notifications (admin + agency portals)
router.get(
  '/notifications',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.NotificationController.list,
);
router.get(
  '/notifications/unread-count',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.NotificationController.unreadCount,
);
router.patch(
  '/notifications/read-all',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.NotificationController.markAllRead,
);
router.patch(
  '/notifications/:id/read',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.NotificationController.markRead,
);

// Mobile device push tokens (Expo)
router.post(
  '/devices/register',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.DeviceController.register,
);
router.delete(
  '/devices/register',
  Auth.authenticate('super_admin', 'agency_owner', 'hr', 'caregiver', 'client'),
  Controller.DeviceController.deregister,
);

// Public registration
router.get('/registration/check-user-id', Controller.RegistrationController.checkUserId);
router.post('/registration/account', Controller.RegistrationController.createAccount);
router.post('/registration/submit', Controller.RegistrationController.submit);
router.post('/registration/payment', Controller.RegistrationController.processPayment);
router.post('/registration/payment/intent', Controller.RegistrationController.createPaymentIntent);
router.post('/registration/payment/confirm', Controller.RegistrationController.confirmPayment);
router.get('/invitations/validate', Controller.InvitationController.validate);

// Public candidate hiring forms
router.get('/candidate-forms/:token', Controller.CandidateFormController.getPortal);
router.get('/candidate-forms/:token/:documentCode', Controller.CandidateFormController.getDocument);
router.put('/candidate-forms/:token/:documentCode', Controller.CandidateFormController.saveDraft);
router.post('/candidate-forms/:token/:documentCode/submit', Controller.CandidateFormController.submit);
router.post(
  '/candidate-forms/:token/:documentCode/submit-pdf',
  (req, res, next) => {
    require('../middleware/candidateFormUpload')(req, res, (err) => {
      if (err) return next(err);
      return Controller.CandidateFormController.submitPdf(req, res, next);
    });
  },
);

// Public plans (registration flow)
router.get('/subscription-plans/active', Controller.SubscriptionPlanController.getActive);

// Super admin — /api/admin/*
router.get('/admin/dashboard', Auth.authenticate('super_admin'), Controller.AdminDashboardController.getDashboard);
router.get('/admin/lms/overview', Auth.authenticate('super_admin'), Controller.AdminLmsController.getOverview);
router.get('/admin/lms/courses', Auth.authenticate('super_admin'), Controller.AdminLmsController.listCourses);
router.get('/admin/lms/courses/:id/reviews', Auth.authenticate('super_admin'), Controller.AdminLmsController.listCourseReviews);
router.get('/admin/lms/enrollments', Auth.authenticate('super_admin'), Controller.AdminLmsController.listEnrollments);
router.get('/admin/lms/certificates', Auth.authenticate('super_admin'), Controller.AdminLmsController.listCertificates);
router.get('/admin/assessment-forms', Auth.authenticate('super_admin'), Controller.AssessmentFormController.listAdmin);
router.post('/admin/assessment-forms/extract', Auth.authenticate('super_admin'), assessmentFormUpload.single('file'), Controller.AssessmentFormController.extractFromDocument);
router.post('/admin/assessment-forms/ai-refine', Auth.authenticate('super_admin'), Controller.AssessmentFormController.aiRefine);
router.post('/admin/assessment-forms', Auth.authenticate('super_admin'), Controller.AssessmentFormController.createAdmin);
router.get('/admin/assessment-forms/:id', Auth.authenticate('super_admin'), Controller.AssessmentFormController.getAdminById);
router.put('/admin/assessment-forms/:id', Auth.authenticate('super_admin'), Controller.AssessmentFormController.updateAdmin);
router.get('/admin/audit-logs/caregivers', Auth.authenticate('super_admin'), Controller.AdminCaregiverActivityController.getCaregivers);
router.get('/admin/audit-logs', Auth.authenticate('super_admin'), Controller.AdminCaregiverActivityController.getLogs);
router.get('/admin/agencies', Auth.authenticate('super_admin'), Controller.AgencyController.getAll);
router.get('/admin/agencies/options', Auth.authenticate('super_admin'), Controller.AgencyController.getOptions);
router.get('/admin/agencies/lifecycle', Auth.authenticate('super_admin'), Controller.AgencyController.getLifecycleList);
router.post('/admin/agencies/:id/archive', Auth.authenticate('super_admin'), Controller.AgencyController.archive);
router.post('/admin/agencies/:id/restore', Auth.authenticate('super_admin'), Controller.AgencyController.restore);
router.patch('/admin/agencies/:id/password', Auth.authenticate('super_admin'), Controller.AgencyController.setPassword);
router.post('/admin/agencies/:id/reset-password', Auth.authenticate('super_admin'), Controller.AgencyController.resetPassword);
router.get('/admin/agencies/:id/activity', Auth.authenticate('super_admin'), Controller.AgencyController.getActivity);
router.get('/admin/agencies/:id/caregivers', Auth.authenticate('super_admin'), Controller.AgencyController.getCaregivers);
router.get('/admin/agencies/:id/billing', Auth.authenticate('super_admin'), Controller.AgencyController.getBilling);
router.get('/admin/agencies/:id/documents', Auth.authenticate('super_admin'), Controller.AgencyController.getDocuments);
router.post(
  '/admin/agencies/:id/documents',
  Auth.authenticate('super_admin'),
  require('../middleware/agencyDocumentUpload').uploadDocument,
  Controller.AgencyController.createDocument,
);
router.put('/admin/agencies/:id/documents/:docId', Auth.authenticate('super_admin'), Controller.AgencyController.updateDocument);
router.delete('/admin/agencies/:id/documents/:docId', Auth.authenticate('super_admin'), Controller.AgencyController.removeDocument);
router.get('/admin/agencies/:id/notes', Auth.authenticate('super_admin'), Controller.AgencyController.getNotes);
router.post('/admin/agencies/:id/notes', Auth.authenticate('super_admin'), Controller.AgencyController.createNote);
router.put('/admin/agencies/:id/notes/:noteId', Auth.authenticate('super_admin'), Controller.AgencyController.updateNote);
router.delete('/admin/agencies/:id/notes/:noteId', Auth.authenticate('super_admin'), Controller.AgencyController.removeNote);
router.get('/admin/agencies/:id', Auth.authenticate('super_admin'), Controller.AgencyController.getById);
router.post('/admin/agencies', Auth.authenticate('super_admin'), Controller.AgencyController.create);
router.put('/admin/agencies/:id', Auth.authenticate('super_admin'), Controller.AgencyController.update);
router.delete('/admin/agencies/:id', Auth.authenticate('super_admin'), Controller.AgencyController.remove);

router.get('/admin/users/stats', Auth.authenticate('super_admin'), Controller.AdminUsersController.getStats);
router.get('/admin/users', Auth.authenticate('super_admin'), Controller.AdminUsersController.getUsers);
router.get('/admin/users/schedules', Auth.authenticate('super_admin'), Controller.AdminUsersController.getSchedules);
router.get('/admin/users/evv-forms', Auth.authenticate('super_admin'), Controller.AdminUsersController.getEvvForms);
router.get('/admin/users/evv-forms/:id', Auth.authenticate('super_admin'), Controller.AdminUsersController.getEvvFormDetail);
router.get('/admin/users/:id', Auth.authenticate('super_admin'), Controller.AdminUsersController.getUserById);
router.patch('/admin/users/:id/status', Auth.authenticate('super_admin'), Controller.AdminUsersController.updateStatus);
router.post('/admin/users/:id/reset-2fa', Auth.authenticate('super_admin'), Controller.AdminUsersController.resetTwoFactor);

router.get('/admin/clients/stats', Auth.authenticate('super_admin'), Controller.AdminClientsController.getStats);
router.get('/admin/clients', Auth.authenticate('super_admin'), Controller.AdminClientsController.getClients);
router.get('/admin/clients/:id/overview', Auth.authenticate('super_admin'), Controller.AdminClientsController.getOverview);
router.patch('/admin/clients/:id/status', Auth.authenticate('super_admin'), Controller.AdminClientsController.updateStatus);

router.get('/admin/caregivers/stats', Auth.authenticate('super_admin'), Controller.AdminCaregiversController.getStats);
router.get('/admin/caregivers', Auth.authenticate('super_admin'), Controller.AdminCaregiversController.getCaregivers);
router.get('/admin/caregivers/:id/overview', Auth.authenticate('super_admin'), Controller.AdminCaregiversController.getOverview);
router.put('/admin/caregivers/:id', Auth.authenticate('super_admin'), Controller.AdminCaregiversController.updateCaregiver);
router.patch('/admin/caregivers/:id/status', Auth.authenticate('super_admin'), Controller.AdminCaregiversController.updateStatus);

router.get('/admin/schedules/caregiver', Auth.authenticate('super_admin'), Controller.AdminSchedulesController.getCaregiverSchedule);

router.get('/admin/evv/stats', Auth.authenticate('super_admin'), Controller.AdminEvvController.getStats);
router.get('/admin/evv/employees', Auth.authenticate('super_admin'), Controller.AdminEvvController.getEmployees);
router.get('/admin/evv/employees/:id', Auth.authenticate('super_admin'), Controller.AdminEvvController.getEmployeeDetail);

router.get('/admin/billing-claims/stats', Auth.authenticate('super_admin'), Controller.AdminBillingClaimsController.getStats);
router.get('/admin/billing-claims', Auth.authenticate('super_admin'), Controller.AdminBillingClaimsController.getInvoices);
router.get('/admin/billing-claims/:id', Auth.authenticate('super_admin'), Controller.AdminBillingClaimsController.getInvoiceById);

router.get('/admin/marketing/state', Auth.authenticate('super_admin'), Controller.AdminMarketingController.getState);
router.put('/admin/marketing/state', Auth.authenticate('super_admin'), Controller.AdminMarketingController.saveState);
router.get('/admin/marketing/mailchimp', Auth.authenticate('super_admin'), Controller.AdminMarketingController.getMailchimpStatus);
router.get('/admin/marketing/mailchimp/lists', Auth.authenticate('super_admin'), Controller.AdminMarketingController.getMailchimpLists);
router.get('/admin/marketing/platform-audience', Auth.authenticate('super_admin'), Controller.AdminMarketingController.getPlatformAudience);
router.post('/admin/marketing/campaigns/send', Auth.authenticate('super_admin'), Controller.AdminMarketingController.sendCampaign);

router.get('/admin/reports/operations/export/:key', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.exportOperationsReport);
router.get('/admin/reports/operations/:key', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.getOperationsReport);
router.get('/admin/reports/operations', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.getOperationsCatalog);
router.get('/admin/reports/evv-summary/options', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.getOptions);
router.get('/admin/reports/evv-summary/export', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.exportCsv);
router.post('/admin/reports/evv-summary/reminder', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.sendReminder);
router.get('/admin/reports/evv-summary', Auth.authenticate('super_admin'), Controller.AdminEvvSummaryReportController.getList);

router.get('/admin/time-cards/options', Auth.authenticate('super_admin'), Controller.AdminTimeCardController.getOptions);
router.get('/admin/time-cards/export', Auth.authenticate('super_admin'), Controller.AdminTimeCardController.exportCsv);
router.get('/admin/time-cards', Auth.authenticate('super_admin'), Controller.AdminTimeCardController.getList);
router.get('/admin/time-cards/:id', Auth.authenticate('super_admin'), Controller.AdminTimeCardController.getDetail);

router.get('/admin/finance/stats', Auth.authenticate('super_admin'), Controller.AdminFinanceController.getStats);
router.get('/admin/finance', Auth.authenticate('super_admin'), Controller.AdminFinanceController.getGroupedLines);
router.get('/admin/finance/:id', Auth.authenticate('super_admin'), Controller.AdminFinanceController.getInvoiceById);

router.get('/admin/payments/stats', Auth.authenticate('super_admin'), Controller.AdminPaymentsController.getStats);
router.post('/admin/payments/reminders/run', Auth.authenticate('super_admin'), Controller.AdminPaymentsController.runPaymentReminders);
router.get('/admin/payments', Auth.authenticate('super_admin'), Controller.AdminPaymentsController.list);
router.get('/admin/payments/:id', Auth.authenticate('super_admin'), Controller.AdminPaymentsController.getById);

router.get('/admin/team/stats', Auth.authenticate('super_admin'), Controller.AdminTeamController.getStats);
router.get('/admin/team', Auth.authenticate('super_admin'), Controller.AdminTeamController.getAll);
router.post('/admin/team', Auth.authenticate('super_admin'), Controller.AdminTeamController.create);
router.put('/admin/team/:id', Auth.authenticate('super_admin'), Controller.AdminTeamController.update);
router.patch('/admin/team/:id/status', Auth.authenticate('super_admin'), Controller.AdminTeamController.setStatus);
router.patch('/admin/team/:id/password', Auth.authenticate('super_admin'), Controller.AdminTeamController.setPassword);
router.post('/admin/team/:id/reset-2fa', Auth.authenticate('super_admin'), Controller.AdminTeamController.resetTwoFactor);
router.delete('/admin/team/:id', Auth.authenticate('super_admin'), Controller.AdminTeamController.remove);

router.get('/admin/subscription-plans', Auth.authenticate('super_admin'), Controller.SubscriptionPlanController.getAll);
router.get('/admin/subscription-plans/:id', Auth.authenticate('super_admin'), Controller.SubscriptionPlanController.getById);
router.post('/admin/subscription-plans', Auth.authenticate('super_admin'), Controller.SubscriptionPlanController.create);
router.put('/admin/subscription-plans/:id', Auth.authenticate('super_admin'), Controller.SubscriptionPlanController.update);
router.delete('/admin/subscription-plans/:id', Auth.authenticate('super_admin'), Controller.SubscriptionPlanController.remove);

router.get('/admin/invitations/stats', Auth.authenticate('super_admin'), Controller.InvitationController.getStats);
router.get('/admin/invitations', Auth.authenticate('super_admin'), Controller.InvitationController.getAll);
router.post('/admin/invitations', Auth.authenticate('super_admin'), Controller.InvitationController.send);
router.post('/admin/invitations/:id/resend', Auth.authenticate('super_admin'), Controller.InvitationController.resend);
router.delete('/admin/invitations/:id', Auth.authenticate('super_admin'), Controller.InvitationController.remove);

// Agency portal — /api/agency/*
router.get('/agency/hr-staff/next-employee-id', Auth.authenticate('agency_owner'), Controller.HrStaffController.getNextEmployeeId);
router.get('/agency/hr-staff/stats', Auth.authenticate('agency_owner', 'hr'), Controller.HrStaffController.getStats);
router.get('/agency/hr-staff', Auth.authenticate('agency_owner', 'hr'), Controller.HrStaffController.getAll);
router.get('/agency/hr-staff/:id', Auth.authenticate('agency_owner', 'hr'), Controller.HrStaffController.getById);
router.post('/agency/hr-staff', Auth.authenticate('agency_owner'), Controller.HrStaffController.create);
router.put('/agency/hr-staff/:id', Auth.authenticate('agency_owner'), Controller.HrStaffController.update);
router.patch('/agency/hr-staff/:id/status', Auth.authenticate('agency_owner'), Controller.HrStaffController.updateStatus);
router.patch('/agency/hr-staff/:id/password', Auth.authenticate('agency_owner'), Controller.HrStaffController.setPassword);
router.post('/agency/hr-staff/:id/reset-2fa', Auth.authenticate('agency_owner'), Controller.HrStaffController.resetTwoFactor);
router.post('/agency/hr-staff/:id/email', Auth.authenticate('agency_owner'), Controller.HrStaffController.sendEmail);

router.get('/agency/hiring-pipeline/documents', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.getDocuments);
router.get('/agency/hiring-pipeline', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.getPipeline);
router.get('/agency/hiring-pipeline/stages', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.getStages);
router.put('/agency/hiring-pipeline', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.savePipeline);
router.post('/agency/hiring-pipeline/stages', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.createStage);
router.put('/agency/hiring-pipeline/stages/:id', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.updateStage);
router.delete('/agency/hiring-pipeline/stages/:id', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.deleteStage);
router.post('/agency/hiring-pipeline/stages/reorder', Auth.authenticate('agency_owner', 'hr'), Controller.HiringPipelineController.reorderStages);

router.get('/agency/jobs', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.getAll);
router.get('/agency/jobs/:id', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.getById);
router.post('/agency/jobs', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.create);
router.put('/agency/jobs/:id', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.update);
router.delete('/agency/jobs/:id', Auth.authenticate('agency_owner'), Controller.JobPostController.remove);
router.post('/agency/jobs/generate-ai', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.generateAi);
router.post('/agency/jobs/:id/complete-hiring', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.completeJobHiring);
router.post('/agency/jobs/:id/reopen-hiring', Auth.authenticate('agency_owner', 'hr'), Controller.JobPostController.reopenJobHiring);

router.get('/agency/caregivers/stats', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.getStats);
router.get('/agency/caregivers', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.getAll);
router.get('/agency/caregivers/:id', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.getById);
router.put('/agency/caregivers/:id', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.update);
router.patch('/agency/caregivers/:id/status', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.updateStatus);
router.patch('/agency/caregivers/:id/password', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.setPassword);
router.post('/agency/caregivers/:id/reset-2fa', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.resetTwoFactor);
router.post('/agency/caregivers/:id/email', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyCaregiverController.sendEmail);
router.get('/agency/caregivers/:id/leave-balance', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.getCaregiverBalance);

router.get('/agency/holidays', Auth.authenticate('agency_owner', 'hr'), Controller.HolidayController.list);
router.post('/agency/holidays', Auth.authenticate('agency_owner', 'hr'), Controller.HolidayController.create);
router.put('/agency/holidays/:id', Auth.authenticate('agency_owner', 'hr'), Controller.HolidayController.update);
router.delete('/agency/holidays/:id', Auth.authenticate('agency_owner', 'hr'), Controller.HolidayController.remove);

router.get('/agency/leave-policy', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.getPolicy);
router.put('/agency/leave-policy', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.savePolicy);
router.get('/agency/leave-requests', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.listRequests);
router.post('/agency/leave-requests/:id/approve', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.approve);
router.post('/agency/leave-requests/:id/reject', Auth.authenticate('agency_owner', 'hr'), Controller.LeaveController.reject);

router.get('/agency/clients/options', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.getOptions);
router.get('/agency/clients/stats', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.getStats);
router.get('/agency/clients', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.getAll);
router.get('/agency/clients/:id/related-forms', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.getRelatedForms);
router.get('/agency/clients/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.getById);
router.post('/agency/clients', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.create);
router.put('/agency/clients/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.update);
router.patch('/agency/clients/:id/password', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.setPassword);
router.post('/agency/clients/:id/reset-2fa', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.resetTwoFactor);
router.delete('/agency/clients/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientController.remove);

router.get('/agency/leads/options', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.getOptions);
router.get('/agency/leads/stats', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.getStats);
router.get('/agency/leads', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.getAll);
router.get('/agency/leads/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.getById);
router.post('/agency/leads', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.create);
router.put('/agency/leads/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.update);
router.delete('/agency/leads/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.remove);
router.post('/agency/leads/:id/convert', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.convert);
router.post('/agency/leads/:id/log-contact', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.logContact);
router.post('/agency/leads/:id/schedule-assessment', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.scheduleHomeAssessment);
router.post('/agency/leads/:id/create-assessment', Auth.authenticate('agency_owner', 'hr'), Controller.LeadController.createAssessment);

router.get('/agency/assessments/options', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.getOptions);
router.get('/agency/assessment-forms', Auth.authenticate('agency_owner', 'hr'), Controller.AssessmentFormController.listAgencyAvailable);
router.get('/agency/assessments/stats', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.getStats);
router.get('/agency/assessments', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.getAll);
router.get('/agency/assessments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.getById);
router.post(
  '/agency/assessments/signatures',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/assessmentSignatureUpload').uploadSignature,
  Controller.ClientAssessmentController.uploadSignature,
);
router.post(
  '/agency/assessments/files',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/assessmentFormFileUpload').uploadFormFile,
  Controller.ClientAssessmentController.uploadFormFile,
);
router.post('/agency/assessments', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.create);
router.put('/agency/assessments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.update);
router.delete('/agency/assessments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.remove);
router.post('/agency/assessments/:id/generate-quote', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.generateQuote);
router.put('/agency/assessments/:id/update-quote', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.updateQuote);
router.post('/agency/assessments/:id/accept-quote', Auth.authenticate('agency_owner', 'hr'), Controller.ClientAssessmentController.acceptQuote);

router.get('/agency/care-plans/options', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getOptions);
router.get('/agency/care-plans/stats', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getStats);
router.get('/agency/care-plans', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getAll);
router.get('/agency/care-plans/:id/versions', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getVersions);
router.post('/agency/care-plans/:id/versions/send', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.sendVersion);
router.get('/agency/care-plans/:id/versions/:historyId', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getVersionById);
router.get('/agency/care-plans/:id', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.getById);
router.post('/agency/care-plans', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.create);
router.put('/agency/care-plans/:id', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.update);
router.delete('/agency/care-plans/:id', Auth.authenticate('agency_owner', 'hr'), Controller.CarePlanController.remove);

router.get('/agency/insurance-intakes/options', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.getOptions);
router.get('/agency/insurance-intakes/stats', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.getStats);
router.get('/agency/insurance-intakes', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.getAll);
router.get('/agency/insurance-intakes/:id', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.getById);
router.post('/agency/insurance-intakes', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.create);
router.put('/agency/insurance-intakes/:id', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.update);
router.delete('/agency/insurance-intakes/:id', Auth.authenticate('agency_owner', 'hr'), Controller.InsuranceIntakeController.remove);
router.post(
  '/agency/insurance-intakes/:id/documents/:docKey',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/insuranceIntakeUpload').uploadDocument,
  Controller.InsuranceIntakeController.uploadDocument,
);
router.delete(
  '/agency/insurance-intakes/:id/documents/:docKey',
  Auth.authenticate('agency_owner', 'hr'),
  Controller.InsuranceIntakeController.removeDocument,
);
router.get(
  '/agency/insurance-intakes/:id/documents/download',
  Auth.authenticate('agency_owner', 'hr'),
  Controller.InsuranceIntakeController.downloadDocuments,
);

router.get('/agency/evv-enrollments/options', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.getOptions);
router.get('/agency/evv-enrollments/stats', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.getStats);
router.get('/agency/evv-enrollments', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.getAll);
router.get('/agency/evv-enrollments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.getById);
router.put('/agency/evv-enrollments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.update);
router.post('/agency/evv-enrollments/:id/verify', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.verify);
router.delete('/agency/evv-enrollments/:id', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.remove);
router.post('/agency/evv-enrollments/sync/:carePlanId', Auth.authenticate('agency_owner', 'hr'), Controller.EvvEnrollmentController.syncCarePlan);

router.get('/agency/visit-schedules/options', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getOptions);
router.get('/agency/visit-schedules/stats', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getStats);
router.get('/agency/visit-schedules/care-plan/:carePlanId/sources', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getCarePlanSources);
router.get('/agency/visit-schedules', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getAll);
router.get('/agency/visit-schedules/:id', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getById);
router.post('/agency/visit-schedules', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.create);
router.put('/agency/visit-schedules/:id', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.update);
router.delete('/agency/visit-schedules/:id', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.remove);
router.post('/agency/visit-schedules/:id/regenerate', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.regenerate);
router.get('/agency/visits', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getVisits);
router.post('/agency/visits/reassign', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.reassignCoverage);
router.delete('/agency/visits/:id', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.removeVisit);
router.post('/agency/visits/:id/approve', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.approveVisit);
router.post('/agency/visits/:id/reject', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.rejectVisit);
router.post('/agency/visits/:id/resolve-exception', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.resolveException);
router.put('/agency/visits/:id/log', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.updateVisitLog);
router.get('/agency/evv/dashboard', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getEvvDashboard);
router.get('/agency/dashboard', Auth.authenticate('agency_owner', 'hr'), Controller.VisitScheduleController.getAgencyDashboard);
router.get('/agency/evv/settings', Auth.authenticate('agency_owner', 'hr'), Controller.EvvSettingsController.get);
router.put('/agency/evv/settings', Auth.authenticate('agency_owner', 'hr'), Controller.EvvSettingsController.update);
router.get('/agency/marketing/state', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyMarketingController.getState);
router.put('/agency/marketing/state', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyMarketingController.saveState);
router.get('/agency/marketing/audience', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyMarketingController.getAudience);
router.get('/agency/marketing/mailchimp', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyMarketingController.getMailchimpStatus);
router.post('/agency/marketing/campaigns/send', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyMarketingController.sendCampaign);

router.get('/agency/settings', Auth.authenticate('agency_owner'), Controller.AgencySettingsController.get);
router.put('/agency/settings', Auth.authenticate('agency_owner'), Controller.AgencySettingsController.update);

router.get('/agency/stripe-connect/status', Auth.authenticate('agency_owner'), Controller.AgencyStripeConnectController.getStatus);
router.post('/agency/stripe-connect/onboard', Auth.authenticate('agency_owner'), Controller.AgencyStripeConnectController.createOnboardingLink);
router.post('/agency/stripe-connect/disconnect', Auth.authenticate('agency_owner'), Controller.AgencyStripeConnectController.disconnect);

router.get('/agency/subscription', Auth.authenticate('agency_owner'), Controller.AgencySubscriptionController.get);
router.post('/agency/subscription/payment/intent', Auth.authenticate('agency_owner'), Controller.AgencySubscriptionController.createPaymentIntent);
router.post('/agency/subscription/payment/confirm', Auth.authenticate('agency_owner'), Controller.AgencySubscriptionController.confirm);

/** Caretraqer LMS — agency-owned courses (gated by Agency.lmsEnabled) */
router.get('/agency/lms/payments', Auth.authenticate('agency_owner'), Controller.LmsController.listLmsPayments);
router.get('/agency/lms/courses', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.listCourses);
router.post('/agency/lms/courses', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.createCourse);
router.get('/agency/lms/courses/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.getCourse);
router.put('/agency/lms/courses/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.updateCourse);
router.post('/agency/lms/courses/:id/publish', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.publishCourse);
router.delete('/agency/lms/courses/:id', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.removeCourse);
router.get('/agency/lms/courses/:id/enrollments', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.listEnrollments);
router.get('/agency/lms/courses/:id/reviews', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.listCourseReviews);
router.delete('/agency/lms/courses/:id/reviews/:enrollmentId', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.removeCourseReview);
router.post('/agency/lms/courses/:id/enrollments', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.enrollCaregivers);
router.post('/agency/lms/courses/:id/certificates/sign', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.signCertificate);
router.post(
  '/agency/lms/courses/:id/generate-assessment',
  Auth.authenticate('agency_owner', 'hr'),
  Controller.LmsController.generateAssessmentQuestions,
);
router.post(
  '/agency/lms/courses/:id/generate-lesson-content',
  Auth.authenticate('agency_owner', 'hr'),
  Controller.LmsController.generateLessonContent,
);
router.post(
  '/agency/lms/courses/:id/lesson-cover',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/lmsCertificateUpload').uploadLessonCover,
  Controller.LmsController.uploadLessonCover,
);
router.post(
  '/agency/lms/courses/:id/lesson-document',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/lmsLessonDocumentUpload').uploadLessonDocument,
  Controller.LmsController.uploadLessonDocument,
);
router.post(
  '/agency/lms/courses/:id/certificate-template',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/lmsCertificateUpload').uploadCertificateTemplate,
  Controller.LmsController.uploadCertificateTemplate,
);
router.post(
  '/agency/lms/courses/:id/certificate-asset',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/lmsCertificateUpload').uploadCertificateAsset,
  Controller.LmsController.uploadCertificateAsset,
);
router.get('/agency/lms/branding', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.getLmsBranding);
router.put('/agency/lms/branding', Auth.authenticate('agency_owner', 'hr'), Controller.LmsController.updateLmsBranding);
router.post(
  '/agency/lms/branding/asset',
  Auth.authenticate('agency_owner', 'hr'),
  require('../middleware/lmsCertificateUpload').uploadCertificateAsset,
  Controller.LmsController.uploadLmsBrandingAsset,
);

router.get('/agency/invoices', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.getAll);
router.get('/agency/invoices/:id', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.getById);
router.post('/agency/invoices/generate', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.generate);
router.post('/agency/invoices/:id/send', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.send);
router.post('/agency/invoices/:id/paid', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.markPaid);
router.post('/agency/invoices/:id/void', Auth.authenticate('agency_owner', 'hr'), Controller.ClientInvoiceController.void);

router.get('/agency/reports/operations/export/:key', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.exportOperationsReport);
router.get('/agency/reports/operations/:key', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getOperationsReport);
router.get('/agency/reports/operations', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getOperationsCatalog);
router.get('/agency/reports/evv-summary/options', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getEvvSummaryOptions);
router.get('/agency/reports/evv-summary/export', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.exportEvvSummary);
router.post('/agency/reports/evv-summary/reminder', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.sendEvvSummaryReminder);
router.get('/agency/reports/evv-summary', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getEvvSummary);
router.get('/agency/time-cards/options', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getTimeCardOptions);
router.get('/agency/time-cards/export', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.exportTimeCards);
router.get('/agency/time-cards', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getTimeCards);
router.get('/agency/time-cards/:id', Auth.authenticate('agency_owner', 'hr'), Controller.AgencyReportsController.getTimeCardDetail);

router.get('/agency/job-applications/stats', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getStats);
router.get('/agency/job-applications/job/:jobId/stage/:stageId', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getByJobAndStage);
router.get('/agency/job-applications/job/:jobId/rejected', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getRejectedByJob);
router.get('/agency/job-applications/candidates', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.listCandidates);
router.patch('/agency/job-applications/candidates/:id/availability', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.setAvailability);
router.get('/agency/job-applications', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getApplications);
router.post('/agency/job-applications', Auth.authenticate('agency_owner', 'hr'), require('../middleware/candidateUpload'), Controller.CandidateApplicationController.apply);
router.put('/agency/job-applications/:id/candidate', Auth.authenticate('agency_owner', 'hr'), require('../middleware/candidateUpload'), Controller.CandidateApplicationController.update);
router.get('/agency/job-applications/hired/:jobId', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getHired);
router.get('/agency/job-applications/:id/stage-info', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.getStageInfo);
router.post('/agency/job-applications/:id/set-stage', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.setStage);
router.post('/agency/job-applications/:id/next-stage', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.moveToNextStage);
router.post('/agency/job-applications/:id/previous-stage', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.moveToPreviousStage);
router.post('/agency/job-applications/:id/reject', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.reject);
router.delete('/agency/job-applications/:id', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.remove);
router.post('/agency/job-applications/:id/undo-hire', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.undoHire);
router.post('/agency/job-applications/:id/complete-hire', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.completeHire);
router.get('/agency/job-applications/:id/form-submissions', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateFormController.getSubmissions);
router.get('/agency/job-applications/:id/form-submissions/:submissionId/print', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateFormController.getPrintData);
router.post('/agency/job-applications/:id/resend-form-email', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateFormController.resendEmail);
router.post('/agency/job-applications/:id/email', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateApplicationController.sendEmail);
router.post('/agency/job-applications/:id/form-submissions/:documentCode/reset', Auth.authenticate('agency_owner', 'hr'), Controller.CandidateFormController.resetSubmission);
router.get('/agency/job-applications/:id/interview-feedback', Auth.authenticate('agency_owner', 'hr'), Controller.InterviewFeedbackController.get);
router.put('/agency/job-applications/:id/interview-feedback/:stageId', Auth.authenticate('agency_owner', 'hr'), Controller.InterviewFeedbackController.save);
router.get('/agency/job-applications/:id/interview-feedback/:stageId/print', Auth.authenticate('agency_owner', 'hr'), Controller.InterviewFeedbackController.getPrint);
router.get('/agency/interview-feedback/options', Auth.authenticate('agency_owner', 'hr'), Controller.InterviewFeedbackController.getOptions);

// Caregiver portal — /api/caregiver/*
router.get('/caregiver/profile', Auth.authenticate('caregiver'), Controller.CaregiverController.getProfile);
router.get('/caregiver/dashboard', Auth.authenticate('caregiver'), Controller.VisitScheduleController.getCaregiverDashboard);
router.get('/caregiver/payroll', Auth.authenticate('caregiver'), Controller.VisitScheduleController.getCaregiverPayroll);
router.get('/caregiver/evv-enrollments', Auth.authenticate('caregiver'), Controller.CaregiverEvvEnrollmentController.getAll);
router.get('/caregiver/evv-enrollments/:id', Auth.authenticate('caregiver'), Controller.CaregiverEvvEnrollmentController.getById);
router.post('/caregiver/evv-enrollments/:id/submit', Auth.authenticate('caregiver'), Controller.CaregiverEvvEnrollmentController.submit);
router.get('/caregiver/visits/active', Auth.authenticate('caregiver'), Controller.VisitScheduleController.getActiveVisit);
router.get('/caregiver/visits', Auth.authenticate('caregiver'), Controller.VisitScheduleController.getCaregiverVisits);
router.get('/caregiver/visits/:id/timer', Auth.authenticate('caregiver'), Controller.VisitScheduleController.getVisitTimer);
router.post('/caregiver/visits/:id/check-in', Auth.authenticate('caregiver'), Controller.VisitScheduleController.checkIn);
router.post('/caregiver/visits/:id/check-out', Auth.authenticate('caregiver'), Controller.VisitScheduleController.checkOut);
router.get('/caregiver/leaves', Auth.authenticate('caregiver'), Controller.LeaveController.myLeaves);
router.post('/caregiver/leaves', Auth.authenticate('caregiver'), Controller.LeaveController.apply);
router.post('/caregiver/leaves/:id/cancel', Auth.authenticate('caregiver'), Controller.LeaveController.cancelMine);

router.get('/caregiver/lms/courses', Auth.authenticate('caregiver'), Controller.LmsController.listMyCourses);
router.get('/caregiver/lms/catalog', Auth.authenticate('caregiver'), Controller.LmsController.listCatalog);
router.get('/caregiver/lms/courses/:id/overview', Auth.authenticate('caregiver'), Controller.LmsController.getCourseOverview);
router.post('/caregiver/lms/courses/:id/enroll', Auth.authenticate('caregiver'), Controller.LmsController.selfEnroll);
router.get('/caregiver/lms/courses/:id', Auth.authenticate('caregiver'), Controller.LmsController.getMyCourse);
router.post('/caregiver/lms/courses/:id/lessons/:lessonId/video-progress', Auth.authenticate('caregiver'), Controller.LmsController.saveLessonVideoProgress);
router.post('/caregiver/lms/courses/:id/lessons/:lessonId/complete', Auth.authenticate('caregiver'), Controller.LmsController.completeLesson);
router.post('/caregiver/lms/courses/:id/assessment', Auth.authenticate('caregiver'), Controller.LmsController.submitAssessment);
router.post('/caregiver/lms/courses/:id/certificate/apply', Auth.authenticate('caregiver'), Controller.LmsController.applyForCertificate);
router.post('/caregiver/lms/courses/:id/payment/intent', Auth.authenticate('caregiver'), Controller.LmsController.createCoursePaymentIntent);
router.post('/caregiver/lms/courses/:id/payment/confirm', Auth.authenticate('caregiver'), Controller.LmsController.confirmCoursePayment);
router.post('/caregiver/lms/courses/:id/rate', Auth.authenticate('caregiver'), Controller.LmsController.rateCourse);

// Client portal — /api/client/*
router.get('/client/dashboard', Auth.authenticate('client'), Controller.ClientPortalController.getDashboard);
router.get('/client/visits', Auth.authenticate('client'), Controller.ClientPortalController.getVisits);
router.get('/client/caregivers', Auth.authenticate('client'), Controller.ClientPortalController.getCaregivers);
router.get('/client/caregivers/:id', Auth.authenticate('client'), Controller.ClientPortalController.getCaregiverById);
router.get('/client/evv-enrollments', Auth.authenticate('client'), Controller.ClientPortalController.getEvvEnrollments);
router.post('/client/evv-enrollments/:id/sign', Auth.authenticate('client'), Controller.ClientPortalController.signEvvEnrollment);
router.get('/client/evv-enrollments/:id', Auth.authenticate('client'), Controller.ClientPortalController.getEvvEnrollmentById);
router.get('/client/care-plans', Auth.authenticate('client'), Controller.ClientPortalController.getCarePlans);
router.post('/client/care-plans/:id/sign', Auth.authenticate('client'), Controller.ClientPortalController.signCarePlan);
router.get('/client/care-plans/:id', Auth.authenticate('client'), Controller.ClientPortalController.getCarePlanById);

module.exports = router;
