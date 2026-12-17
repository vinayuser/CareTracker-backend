const { getFrontendUrl } = require('../../common/functions');
const MailchimpService = require('./mailchimp.service');
const { formatDateTimeInZone } = require('../../common/timezone');

const PRIMARY = '#0055d4';
const SIDEBAR = '#001529';
const PAGE_BG = '#f5f7fa';

const mailer = () => String(process.env.MAIL_MAILER || 'mailchimp').trim().toLowerCase();

const isMailchimpConfigured = () => MailchimpService.isConfigured();

const isSmtpConfigured = () => Boolean(
  process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS,
);

const isConfigured = () => {
  if (mailer() === 'smtp') return isSmtpConfigured();
  return isMailchimpConfigured();
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const brandLogoUrl = () => {
  const base = String(getFrontendUrl() || 'https://caretraker.com').replace(/\/+$/, '');
  return `${base}/caretraqer-logo.png`;
};

/** Light branded wrapper — header, body, footer */
const wrapEmail = (title, bodyHtml) => `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body style="margin:0;padding:0;background:${PAGE_BG};font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};padding:28px 12px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
        <tr>
          <td style="background:${SIDEBAR};padding:16px 24px;">
            <img src="${escapeHtml(brandLogoUrl())}" alt="Caretraqer" height="28" style="height:28px;width:auto;display:block;border:0;" />
          </td>
        </tr>
        <tr><td style="height:3px;background:${PRIMARY};font-size:0;line-height:0;">&nbsp;</td></tr>
        <tr>
          <td style="padding:28px 24px;color:#0f172a;font-size:15px;line-height:1.6;">
            <h1 style="margin:0 0 16px;font-size:20px;font-weight:700;color:#0f172a;">${escapeHtml(title)}</h1>
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8;">
            Powered by Caretraqer · Home Care Platform
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();

const ctaButton = (href, label) => `
  <p style="margin:24px 0 8px;">
    <a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;background:${PRIMARY};color:#fff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">
      ${escapeHtml(label)}
    </a>
  </p>`.trim();

const sendViaSmtp = async ({ to, subject, html, text, from, attachments }) => {
  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch {
    console.warn('[mail] nodemailer not installed; logging email instead');
    console.log(text || html);
    return { sent: false, devMode: true, provider: 'smtp' };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  await transporter.sendMail({ from, to, subject, html, text, attachments });
  return { sent: true, devMode: false, provider: 'smtp' };
};

const sendViaMailchimp = async ({ to, subject, html, text }) => {
  const result = await MailchimpService.sendTransactional({
    to,
    subject,
    html,
    text,
  });
  return {
    sent: true,
    devMode: false,
    provider: 'mailchimp',
    campaignId: result.campaignId,
  };
};

const sendMail = async ({ to, subject, html, text, attachments }) => {
  const from = process.env.MAILCHIMP_FROM_EMAIL
    || process.env.MAIL_FROM
    || process.env.MAIL_FROM_ADDRESS
    || process.env.SMTP_USER
    || 'noreply@caretraker.com';

  if (!isConfigured()) {
    console.log('\n--- [mail:dev] ---');
    console.log(`Mailer: ${mailer()}`);
    console.log(`To: ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(text || html);
    if (attachments?.length) {
      console.log(`Attachments: ${attachments.map((file) => file.filename).join(', ')}`);
    }
    console.log('---\n');
    return { sent: false, devMode: true };
  }

  // Campaign mail cannot carry a file. Invoices with a PDF go through SMTP.
  if (attachments?.length && isSmtpConfigured()) {
    return sendViaSmtp({ to, subject, html, text, from, attachments });
  }

  // Default / preferred path: Mailchimp. SMTP only when explicitly requested.
  if (mailer() !== 'smtp') {
    try {
      return await sendViaMailchimp({ to, subject, html, text });
    } catch (err) {
      console.error('[mail] Mailchimp send failed', err.message);
      const error = new Error('Unable to send the email. The email address may be wrong. Please check it and try again.');
      error.statusCode = 400;
      throw error;
    }
  }

  return sendViaSmtp({ to, subject, html, text, from, attachments });
};

/** When a candidate is added to a job */
const sendCandidateApplicationEmail = async ({
  to,
  candidateName,
  jobTitle,
  agencyName,
  stageName,
}) => {
  const agency = agencyName || 'Your agency';
  const role = jobTitle || 'Position';
  const stage = stageName || 'Application';
  const subject = `Application received — ${role}`;

  const text = [
    `Hello ${candidateName},`,
    '',
    `${agency} has added you as a candidate for ${role}.`,
    stage ? `Your application is currently in the "${stage}" stage.` : '',
    '',
    'We will follow up if any forms or next steps are required.',
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Application received', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(candidateName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has added you as a candidate for
      <strong>${escapeHtml(role)}</strong>.
    </p>
    <p style="margin:0 0 12px;">
      Your application is currently in the <strong>${escapeHtml(stage)}</strong> stage.
      We will email you if forms or next steps are required.
    </p>
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Stage forms invite (onboarding / stage moves) */
const sendCandidateStageFormsEmail = async ({
  to,
  candidateName,
  jobTitle,
  stageName,
  agencyName,
  formUrl,
  formNames = [],
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `Complete your ${stageName} forms — ${jobTitle}`;
  const formsListText = formNames.length
    ? `\nForms to complete:\n${formNames.map((n) => `• ${n}`).join('\n')}\n`
    : '';
  const formsListHtml = formNames.length
    ? `<ul style="margin:0 0 16px;padding-left:20px;color:#334155;">${formNames.map((n) => `<li style="margin:4px 0;">${escapeHtml(n)}</li>`).join('')}</ul>`
    : '';

  const text = [
    `Hello ${candidateName},`,
    '',
    `${agency} has invited you to complete forms for the "${stageName}" stage of your application for ${jobTitle}.`,
    formsListText,
    'Open your secure form link:',
    formUrl,
    '',
    'This link is unique to you. Please do not share it.',
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const html = wrapEmail(`Complete your ${stageName} forms`, `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(candidateName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has invited you to complete forms for the
      <strong>${escapeHtml(stageName)}</strong> stage of your application for
      <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    ${formsListHtml}
    ${ctaButton(formUrl, 'Complete Forms')}
    <p style="margin:16px 0 0;font-size:13px;color:#64748b;">
      Or copy this link:<br />
      <a href="${escapeHtml(formUrl)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(formUrl)}</a>
    </p>
    <p style="margin:20px 0 0;font-size:12px;color:#94a3b8;">This link is unique to you. Please do not share it.</p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Congrats when candidate completes a round and advances to the next pipeline stage */
const sendCandidateRoundCompletedEmail = async ({
  to,
  candidateName,
  jobTitle,
  agencyName,
  completedStageName,
  nextStageName,
}) => {
  const agency = agencyName || 'Your agency';
  const role = jobTitle || 'the position';
  const completed = completedStageName || 'this round';
  const next = nextStageName || 'the next stage';
  const subject = `Congratulations — you completed ${completed}`;

  const text = [
    `Hello ${candidateName || 'there'},`,
    '',
    `Congratulations! You have successfully completed the "${completed}" round for ${role} with ${agency}.`,
    '',
    `You have been moved to the next stage: "${next}".`,
    'We will follow up if any forms or next steps are required.',
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const html = wrapEmail('Round completed — congratulations!', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(candidateName || 'there')},</p>
    <p style="margin:0 0 12px;">
      Congratulations! You have successfully completed the
      <strong>${escapeHtml(completed)}</strong> round for
      <strong>${escapeHtml(role)}</strong> with
      <strong>${escapeHtml(agency)}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Completed</span><br /><strong>${escapeHtml(completed)}</strong></p>
        <p style="margin:0;"><span style="color:#64748b;">Next stage</span><br /><strong>${escapeHtml(next)}</strong></p>
      </td></tr>
    </table>
    <p style="margin:12px 0 0;color:#64748b;font-size:14px;">
      We will email you if forms or further steps are needed for the next round.
    </p>
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Notify agency when a candidate submits a hiring pipeline form */
const sendHiringFormSubmittedEmail = async ({
  to,
  recipientName,
  agencyName,
  candidateName,
  jobTitle,
  stageName,
  documentName,
  documentCode,
  reviewUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const formLabel = documentName || documentCode || 'a hiring form';
  const subject = `Hiring form submitted — ${candidateName || 'Candidate'}: ${formLabel}`;

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `${candidateName || 'A candidate'} has submitted "${formLabel}"${stageName ? ` for the "${stageName}" stage` : ''}${jobTitle ? ` (${jobTitle})` : ''}.`,
    reviewUrl ? `Review in Caretraqer: ${reviewUrl}` : '',
    '',
    'Thank you,',
    'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Hiring form submitted', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(candidateName || 'A candidate')}</strong> has submitted
      <strong>${escapeHtml(formLabel)}</strong>
      ${stageName ? ` for the <strong>${escapeHtml(stageName)}</strong> stage` : ''}
      ${jobTitle ? ` of their application for <strong>${escapeHtml(jobTitle)}</strong>` : ''}.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${candidateName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Candidate</span><br /><strong>${escapeHtml(candidateName)}</strong></p>` : ''}
        ${jobTitle ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Job</span><br /><strong>${escapeHtml(jobTitle)}</strong></p>` : ''}
        ${stageName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Stage</span><br /><strong>${escapeHtml(stageName)}</strong></p>` : ''}
        <p style="margin:0;"><span style="color:#64748b;">Form</span><br /><strong>${escapeHtml(formLabel)}</strong>${documentCode ? ` <span style="color:#94a3b8;">(${escapeHtml(documentCode)})</span>` : ''}</p>
      </td></tr>
    </table>
    ${reviewUrl ? ctaButton(reviewUrl, 'Open hiring pipeline') : ''}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      ${escapeHtml(agency)}
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Ask candidate to resubmit one form */
const sendCandidateFormResetEmail = async ({
  to,
  candidateName,
  jobTitle,
  stageName,
  documentName,
  agencyName,
  formUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `Please resubmit: ${documentName} — ${jobTitle}`;

  const text = [
    `Hello ${candidateName},`,
    '',
    `${agency} has asked you to complete "${documentName}" again for the "${stageName}" stage of your application for ${jobTitle}.`,
    '',
    'Open your secure form link:',
    formUrl,
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const html = wrapEmail(`Please resubmit ${documentName}`, `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(candidateName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has asked you to complete
      <strong>${escapeHtml(documentName)}</strong> again for the
      <strong>${escapeHtml(stageName)}</strong> stage of your application for
      <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    ${ctaButton(formUrl, 'Open Forms')}
    <p style="margin:16px 0 0;font-size:13px;color:#64748b;">
      Or copy this link:<br />
      <a href="${escapeHtml(formUrl)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(formUrl)}</a>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Welcome email when hired candidate becomes a caregiver */
const sendCaregiverWelcomeEmail = async ({
  to,
  caregiverName,
  agencyName,
  jobTitle,
  email,
  password,
  loginUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const portalUrl = loginUrl || `${getFrontendUrl()}/login`;
  const subject = `Welcome to ${agency} — your caregiver account`;

  const credsText = password
    ? [`Login email: ${email}`, `Temporary password: ${password}`, '', 'Please change your password after signing in.']
    : ['You can sign in with your existing Caretraqer caregiver credentials.'];

  const text = [
    `Hello ${caregiverName},`,
    '',
    `Congratulations! ${agency} has hired you${jobTitle ? ` for ${jobTitle}` : ''} and created your caregiver account.`,
    '',
    ...credsText,
    '',
    `Sign in: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const credsHtml = password
    ? `
      <table cellpadding="0" cellspacing="0" style="margin:16px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <tr><td style="padding:14px 16px;font-size:14px;">
          <p style="margin:0 0 8px;"><span style="color:#64748b;">Login email</span><br /><strong>${escapeHtml(email)}</strong></p>
          <p style="margin:0;"><span style="color:#64748b;">Temporary password</span><br /><strong style="font-family:Consolas,Monaco,monospace;letter-spacing:0.02em;">${escapeHtml(password)}</strong></p>
        </td></tr>
      </table>
      <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Please change your password after signing in.</p>
    `
    : `<p style="margin:0 0 12px;">You can sign in with your existing Caretraqer caregiver credentials.</p>`;

  const html = wrapEmail('Welcome aboard', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName)},</p>
    <p style="margin:0 0 12px;">
      Congratulations! <strong>${escapeHtml(agency)}</strong> has hired you
      ${jobTitle ? ` for <strong>${escapeHtml(jobTitle)}</strong>` : ''}
      and set up your caregiver account.
    </p>
    ${credsHtml}
    ${ctaButton(portalUrl, 'Sign in to Caretraqer')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Welcome email when agency sets a client portal password */
const sendClientWelcomeEmail = async ({
  to,
  clientName,
  agencyName,
  email,
  password,
  loginUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const portalUrl = loginUrl || `${getFrontendUrl()}/login`;
  const subject = `Welcome to ${agency} — your client portal access`;

  const text = [
    `Hello ${clientName},`,
    '',
    `${agency} has created your Caretraqer client portal account so you can view your care plan and updates.`,
    '',
    `Login email: ${email}`,
    `Password: ${password}`,
    '',
    'Please change your password after signing in.',
    '',
    `Sign in: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const html = wrapEmail('Your client portal', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(clientName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has set up your Caretraqer client portal account
      so you can view your care plan and stay informed about your care.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:16px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Login email</span><br /><strong>${escapeHtml(email)}</strong></p>
        <p style="margin:0;"><span style="color:#64748b;">Password</span><br /><strong style="font-family:Consolas,Monaco,monospace;letter-spacing:0.02em;">${escapeHtml(password)}</strong></p>
      </td></tr>
    </table>
    <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Please change your password after signing in.</p>
    ${ctaButton(portalUrl, 'Sign in to Caretraqer')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Welcome email when an HR account is created by the agency owner */
const sendHrWelcomeEmail = async ({
  to,
  hrName,
  agencyName,
  email,
  password,
  jobTitle,
  loginUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const portalUrl = loginUrl || `${getFrontendUrl()}/login`;
  const subject = `Welcome to ${agency} — your HR account`;

  const text = [
    `Hello ${hrName},`,
    '',
    `${agency} has created your Caretraqer HR account${jobTitle ? ` (${jobTitle})` : ''}.`,
    '',
    `Login email: ${email}`,
    `Password: ${password}`,
    '',
    'Please sign in and change your password after your first login.',
    '',
    `Sign in: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].join('\n');

  const html = wrapEmail('Welcome to Caretraqer HR', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(hrName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has created your Caretraqer HR account
      ${jobTitle ? ` for the role of <strong>${escapeHtml(jobTitle)}</strong>` : ''}.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:16px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Login email</span><br /><strong>${escapeHtml(email)}</strong></p>
        <p style="margin:0;"><span style="color:#64748b;">Password</span><br /><strong style="font-family:Consolas,Monaco,monospace;letter-spacing:0.02em;">${escapeHtml(password)}</strong></p>
      </td></tr>
    </table>
    <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Please change your password after signing in.</p>
    ${ctaButton(portalUrl, 'Sign in to Caretraqer')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Custom message from agency staff to a recipient (HR, candidate, etc.) */
const sendCustomMessageEmail = async ({
  to,
  recipientName,
  agencyName,
  subject,
  message,
  senderName,
  attachments,
}) => {
  const agency = agencyName || 'Your agency';
  const emailSubject = subject || `Message from ${agency}`;
  const body = String(message || '').trim();
  const safeBodyHtml = escapeHtml(body).replace(/\n/g, '<br />');
  const name = recipientName || 'there';

  const text = [
    `Hello ${name},`,
    '',
    body,
    '',
    '—',
    senderName ? `${senderName}` : '',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail(emailSubject, `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(name)},</p>
    <div style="margin:0 0 16px;padding:14px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:14px;color:#334155;line-height:1.55;">
      ${safeBodyHtml}
    </div>
    <p style="margin:0;color:#64748b;font-size:14px;">
      ${senderName ? `${escapeHtml(senderName)}<br />` : ''}
      <strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject: emailSubject, html, text, attachments });
};

/** Custom message from agency owner to an HR staff member */
const sendHrCustomEmail = async ({
  to,
  hrName,
  agencyName,
  subject,
  message,
  senderName,
}) => sendCustomMessageEmail({
  to,
  recipientName: hrName,
  agencyName,
  subject,
  message,
  senderName,
});

/** Custom message from agency owner/HR to a candidate */
const sendCandidateCustomEmail = async ({
  to,
  candidateName,
  agencyName,
  subject,
  message,
  senderName,
  attachments,
}) => sendCustomMessageEmail({
  to,
  recipientName: candidateName,
  agencyName,
  subject,
  message,
  senderName,
  attachments,
});

/** When an EVV enrollment form is assigned to a caregiver */
const sendEvvEnrollmentAssignedEmail = async ({
  to,
  caregiverName,
  agencyName,
  clientName,
  serviceName,
  enrollmentCode,
  formUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `EVV enrollment assigned${serviceName ? ` — ${serviceName}` : ''}${clientName ? ` (${clientName})` : ''}`;
  const portalUrl = formUrl || `${getFrontendUrl()}/caregiver/evv-enrollments`;

  const text = [
    `Hello ${caregiverName},`,
    '',
    `${agency} has assigned you an EVV enrollment form${clientName ? ` for client ${clientName}` : ''}${serviceName ? ` — service: ${serviceName}` : ''}.`,
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    '',
    `Open your EVV forms: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV enrollment assigned', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName)},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has assigned you an EVV enrollment form
      ${clientName ? ` for client <strong>${escapeHtml(clientName)}</strong>` : ''}
      ${serviceName ? ` covering <strong>${escapeHtml(serviceName)}</strong>` : ''}.
    </p>
    ${enrollmentCode ? `<p style="margin:0 0 12px;font-size:14px;color:#64748b;">Enrollment code: <strong style="color:#0f172a;">${escapeHtml(enrollmentCode)}</strong></p>` : ''}
    ${ctaButton(portalUrl, 'Complete EVV Form')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** When an EVV enrollment form is assigned — email the client to sign consent */
const sendEvvEnrollmentClientAssignedEmail = async ({
  to,
  clientName,
  agencyName,
  caregiverName,
  serviceName,
  enrollmentCode,
  formUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `EVV enrollment signature needed${serviceName ? ` — ${serviceName}` : ''}`;
  const portalUrl = formUrl || `${getFrontendUrl()}/client/evv-enrollments`;

  const text = [
    `Hello ${clientName || 'there'},`,
    '',
    `${agency} has started an EVV enrollment for your care${caregiverName ? ` with caregiver ${caregiverName}` : ''}${serviceName ? ` (${serviceName})` : ''}.`,
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    '',
    'Please open the form in your client portal and sign the Authorization & Consent section.',
    `Sign here: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV enrollment — your signature needed', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(clientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has started an EVV enrollment for your care
      ${caregiverName ? ` with caregiver <strong>${escapeHtml(caregiverName)}</strong>` : ''}
      ${serviceName ? ` covering <strong>${escapeHtml(serviceName)}</strong>` : ''}.
    </p>
    ${enrollmentCode ? `<p style="margin:0 0 12px;font-size:14px;color:#64748b;">Enrollment code: <strong style="color:#0f172a;">${escapeHtml(enrollmentCode)}</strong></p>` : ''}
    <p style="margin:0 0 12px;">Please review the form and sign the <strong>Authorization &amp; Consent</strong> section.</p>
    ${ctaButton(portalUrl, 'Sign EVV Enrollment')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Notify agency when caregiver submits an EVV enrollment form */
const sendEvvEnrollmentSubmittedEmail = async ({
  to,
  recipientName,
  agencyName,
  caregiverName,
  clientName,
  enrollmentCode,
  reviewUrl,
}) => {
  const subject = `EVV form submitted${clientName ? ` — ${clientName}` : ''}${enrollmentCode ? ` (${enrollmentCode})` : ''}`;
  const agency = agencyName || 'Your agency';

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `${caregiverName || 'A caregiver'} has submitted an EVV enrollment form for review.`,
    clientName ? `Client: ${clientName}` : '',
    caregiverName ? `Caregiver: ${caregiverName}` : '',
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    reviewUrl ? `Review: ${reviewUrl}` : '',
    '',
    'Thank you,',
    'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV form submitted', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(caregiverName || 'A caregiver')}</strong> has submitted an EVV enrollment form
      ${clientName ? ` for client <strong>${escapeHtml(clientName)}</strong>` : ''} and it is ready for agency review.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${enrollmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Enrollment code</span><br /><strong>${escapeHtml(enrollmentCode)}</strong></p>` : ''}
        ${caregiverName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Caregiver</span><br /><strong>${escapeHtml(caregiverName)}</strong></p>` : ''}
        ${clientName ? `<p style="margin:0;"><span style="color:#64748b;">Client</span><br /><strong>${escapeHtml(clientName)}</strong></p>` : ''}
      </td></tr>
    </table>
    ${reviewUrl ? ctaButton(reviewUrl, 'Review EVV enrollment') : ''}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      ${escapeHtml(agency)}
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Confirm to caregiver that their EVV enrollment form was submitted */
const sendEvvEnrollmentSubmitConfirmationEmail = async ({
  to,
  caregiverName,
  agencyName,
  clientName,
  enrollmentCode,
  portalUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `EVV form submitted successfully${clientName ? ` — ${clientName}` : ''}`;
  const listUrl = portalUrl || `${getFrontendUrl()}/caregiver/evv-enrollments`;

  const text = [
    `Hello ${caregiverName || 'there'},`,
    '',
    `Your EVV enrollment form${clientName ? ` for client ${clientName}` : ''} has been submitted successfully.`,
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    `${agency} will review your submission.`,
    '',
    `View your EVV forms: ${listUrl}`,
    '',
    'Thank you,',
    'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV form submitted', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName || 'there')},</p>
    <p style="margin:0 0 12px;">
      Your EVV enrollment form${clientName ? ` for client <strong>${escapeHtml(clientName)}</strong>` : ''}
      has been submitted successfully and is awaiting review by
      <strong>${escapeHtml(agency)}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${enrollmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Enrollment code</span><br /><strong>${escapeHtml(enrollmentCode)}</strong></p>` : ''}
        ${clientName ? `<p style="margin:0;"><span style="color:#64748b;">Client</span><br /><strong>${escapeHtml(clientName)}</strong></p>` : ''}
      </td></tr>
    </table>
    ${ctaButton(listUrl, 'View EVV forms')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">Caretraqer</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Notify caregiver that agency verified their EVV enrollment */
const sendEvvEnrollmentVerifiedEmail = async ({
  to,
  caregiverName,
  agencyName,
  clientName,
  enrollmentCode,
  serviceName,
  portalUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `EVV enrollment verified${clientName ? ` — ${clientName}` : ''}${enrollmentCode ? ` (${enrollmentCode})` : ''}`;
  const listUrl = portalUrl || `${getFrontendUrl()}/caregiver/evv-enrollments`;

  const text = [
    `Hello ${caregiverName || 'there'},`,
    '',
    `Good news — ${agency} has verified your EVV enrollment${clientName ? ` for client ${clientName}` : ''}${serviceName ? ` (${serviceName})` : ''}.`,
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    '',
    'You can now clock in for visits covered by this enrollment.',
    `View enrollment: ${listUrl}`,
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV enrollment verified', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName || 'there')},</p>
    <p style="margin:0 0 12px;">
      Good news — <strong>${escapeHtml(agency)}</strong> has verified your EVV enrollment
      ${clientName ? ` for client <strong>${escapeHtml(clientName)}</strong>` : ''}
      ${serviceName ? ` covering <strong>${escapeHtml(serviceName)}</strong>` : ''}.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${enrollmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Enrollment code</span><br /><strong>${escapeHtml(enrollmentCode)}</strong></p>` : ''}
        ${clientName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Client</span><br /><strong>${escapeHtml(clientName)}</strong></p>` : ''}
        <p style="margin:0;"><span style="color:#64748b;">Status</span><br /><strong style="color:#047857;">Verified</strong></p>
      </td></tr>
    </table>
    <p style="margin:0 0 12px;">You can now clock in for visits covered by this enrollment.</p>
    ${ctaButton(listUrl, 'View EVV enrollment')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Notify caregiver that agency rejected their EVV enrollment */
const sendEvvEnrollmentRejectedEmail = async ({
  to,
  caregiverName,
  agencyName,
  clientName,
  enrollmentCode,
  serviceName,
  portalUrl,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `EVV enrollment needs attention${clientName ? ` — ${clientName}` : ''}${enrollmentCode ? ` (${enrollmentCode})` : ''}`;
  const listUrl = portalUrl || `${getFrontendUrl()}/caregiver/evv-enrollments`;

  const text = [
    `Hello ${caregiverName || 'there'},`,
    '',
    `${agency} reviewed your EVV enrollment${clientName ? ` for client ${clientName}` : ''}${serviceName ? ` (${serviceName})` : ''} and it was not approved.`,
    enrollmentCode ? `Enrollment code: ${enrollmentCode}` : '',
    '',
    'Please open the form, make any needed updates, and resubmit.',
    `Open form: ${listUrl}`,
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('EVV enrollment needs attention', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> reviewed your EVV enrollment
      ${clientName ? ` for client <strong>${escapeHtml(clientName)}</strong>` : ''}
      ${serviceName ? ` covering <strong>${escapeHtml(serviceName)}</strong>` : ''}
      and it was <strong style="color:#b91c1c;">not approved</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${enrollmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Enrollment code</span><br /><strong>${escapeHtml(enrollmentCode)}</strong></p>` : ''}
        ${clientName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Client</span><br /><strong>${escapeHtml(clientName)}</strong></p>` : ''}
        <p style="margin:0;"><span style="color:#64748b;">Status</span><br /><strong style="color:#b91c1c;">Rejected</strong></p>
      </td></tr>
    </table>
    <p style="margin:0 0 12px;">Please open the form, make any needed updates, and resubmit for review.</p>
    ${ctaButton(listUrl, 'Update EVV enrollment')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

const money = (amount) => {
  const n = Number(amount);
  if (Number.isNaN(n)) return String(amount ?? '');
  return `$${n.toFixed(2)}`;
};

/** Admin invites an agency owner to register */
const sendAgencyInvitationEmail = async ({
  to,
  agencyName,
  planName,
  planPrice,
  message,
  inviteUrl,
  expiresAt,
}) => {
  const subject = `You're invited to join Caretraqer${agencyName ? ` — ${agencyName}` : ''}`;
  const expiry = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';

  const text = [
    `Hello,`,
    '',
    `You have been invited to register ${agencyName || 'your agency'} on Caretraqer.`,
    planName ? `Subscription plan: ${planName}${planPrice != null ? ` (${money(planPrice)})` : ''}` : '',
    message ? `Message: ${message}` : '',
    '',
    `Complete registration: ${inviteUrl}`,
    expiry ? `This invitation expires on ${expiry}.` : '',
    '',
    'Thank you,',
    'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail("You're invited to Caretraqer", `
    <p style="margin:0 0 12px;">Hello,</p>
    <p style="margin:0 0 12px;">
      You have been invited to register
      <strong>${escapeHtml(agencyName || 'your agency')}</strong> on Caretraqer.
    </p>
    ${planName ? `<p style="margin:0 0 12px;font-size:14px;color:#64748b;">Plan: <strong style="color:#0f172a;">${escapeHtml(planName)}</strong>${planPrice != null ? ` · ${escapeHtml(money(planPrice))}` : ''}</p>` : ''}
    ${message ? `<p style="margin:0 0 12px;padding:12px 14px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;color:#334155;">${escapeHtml(message)}</p>` : ''}
    ${ctaButton(inviteUrl, 'Complete Registration')}
    ${expiry ? `<p style="margin:12px 0 0;font-size:13px;color:#94a3b8;">Invitation expires on ${escapeHtml(expiry)}.</p>` : ''}
    <p style="margin:20px 0 0;font-size:13px;color:#64748b;">
      Or copy this link:<br />
      <a href="${escapeHtml(inviteUrl)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(inviteUrl)}</a>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Credentials email when admin sets or resets an agency owner password */
const sendAgencyOwnerCredentialsEmail = async ({
  to,
  ownerName,
  agencyName,
  email,
  password,
  loginUrl,
  reset = false,
}) => {
  const portalUrl = loginUrl || `${getFrontendUrl()}/login`;
  const agency = agencyName || 'your agency';
  const subject = reset
    ? `Caretraqer — new password for ${agency}`
    : `Caretraqer — password updated for ${agency}`;

  const intro = reset
    ? 'A new temporary password has been generated for your Caretraqer agency login.'
    : 'Your Caretraqer agency login password has been updated by the platform admin.';

  const text = [
    `Hello ${ownerName || 'there'},`,
    '',
    intro,
    '',
    `Agency: ${agency}`,
    `Login email: ${email}`,
    `Password: ${password}`,
    '',
    'Please sign in and change your password after logging in.',
    '',
    `Sign in: ${portalUrl}`,
    '',
    'Thank you,',
    'Caretraqer',
  ].join('\n');

  const html = wrapEmail(reset ? 'New agency password' : 'Agency password updated', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(ownerName || 'there')},</p>
    <p style="margin:0 0 12px;">${escapeHtml(intro)}</p>
    <table cellpadding="0" cellspacing="0" style="margin:16px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Agency</span><br /><strong>${escapeHtml(agency)}</strong></p>
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Login email</span><br /><strong>${escapeHtml(email)}</strong></p>
        <p style="margin:0;"><span style="color:#64748b;">Password</span><br /><strong style="font-family:Consolas,Monaco,monospace;letter-spacing:0.02em;">${escapeHtml(password)}</strong></p>
      </td></tr>
    </table>
    <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Please change your password after signing in.</p>
    ${ctaButton(portalUrl, 'Sign in to Caretraqer')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">Caretraqer</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Welcome email to agency owner after successful registration / payment */
const sendAgencyRegistrationWelcomeEmail = async ({
  to,
  ownerName,
  agencyName,
  planName,
  planPrice,
  loginUrl,
}) => {
  const portalUrl = loginUrl || `${getFrontendUrl()}/login`;
  const subject = `Welcome to Caretraqer — ${agencyName || 'your agency'} is ready`;

  const text = [
    `Hello ${ownerName || 'there'},`,
    '',
    `Congratulations! ${agencyName || 'Your agency'} has successfully completed registration on Caretraqer.`,
    planName ? `Active plan: ${planName}${planPrice != null ? ` (${money(planPrice)})` : ''}` : '',
    '',
    `Sign in: ${portalUrl}`,
    '',
    'Thank you,',
    'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Welcome to Caretraqer', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(ownerName || 'there')},</p>
    <p style="margin:0 0 12px;">
      Congratulations! <strong>${escapeHtml(agencyName || 'Your agency')}</strong> has successfully
      completed registration and is ready to use Caretraqer.
    </p>
    ${planName ? `<p style="margin:0 0 12px;font-size:14px;color:#64748b;">Active plan: <strong style="color:#0f172a;">${escapeHtml(planName)}</strong>${planPrice != null ? ` · ${escapeHtml(money(planPrice))}` : ''}</p>` : ''}
    ${ctaButton(portalUrl, 'Sign in to Caretraqer')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">Caretraqer</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Notify platform admin that an agency finished onboarding */
const sendAdminAgencyOnboardedEmail = async ({
  to,
  agencyName,
  ownerName,
  ownerEmail,
  planName,
  planPrice,
  transactionId,
}) => {
  const subject = `Agency onboarded — ${agencyName || 'New agency'}`;

  const text = [
    'A new agency has completed Caretraqer onboarding.',
    '',
    `Agency: ${agencyName || '—'}`,
    `Owner: ${ownerName || '—'} (${ownerEmail || '—'})`,
    planName ? `Plan: ${planName}${planPrice != null ? ` · ${money(planPrice)}` : ''}` : '',
    transactionId ? `Transaction: ${transactionId}` : '',
    '',
    'Caretraqer Admin',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Agency onboarding complete', `
    <p style="margin:0 0 12px;">A new agency has completed Caretraqer registration and payment.</p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Agency</span><br /><strong>${escapeHtml(agencyName || '—')}</strong></p>
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Owner</span><br /><strong>${escapeHtml(ownerName || '—')}</strong> · ${escapeHtml(ownerEmail || '—')}</p>
        ${planName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Plan</span><br /><strong>${escapeHtml(planName)}</strong>${planPrice != null ? ` · ${escapeHtml(money(planPrice))}` : ''}</p>` : ''}
        ${transactionId ? `<p style="margin:0;"><span style="color:#64748b;">Transaction</span><br /><strong>${escapeHtml(transactionId)}</strong></p>` : ''}
      </td></tr>
    </table>
  `);

  return sendMail({ to, subject, html, text });
};

/** Upcoming subscription payment reminder */
const sendAgencyPaymentReminderEmail = async ({
  to,
  ownerName,
  agencyName,
  planName,
  amount,
  billingCycle,
  dueDate,
  daysLeft,
  billingUrl,
}) => {
  const dueLabel = dueDate
    ? new Date(dueDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : 'soon';
  const timing = daysLeft === 0
    ? 'today'
    : daysLeft === 1
      ? 'tomorrow'
      : `in ${daysLeft} days`;
  const subject = daysLeft === 0
    ? `Subscription payment due today — ${planName || 'Caretraqer'}`
    : `Reminder: subscription payment due ${timing} — ${planName || 'Caretraqer'}`;

  const text = [
    `Hello ${ownerName || 'there'},`,
    '',
    `This is a reminder that the next Caretraqer subscription payment for ${agencyName || 'your agency'} is due ${timing} (${dueLabel}).`,
    '',
    `Plan: ${planName || '—'}`,
    `Amount: ${money(amount)}${billingCycle ? ` / ${billingCycle}` : ''}`,
    `Due date: ${dueLabel}`,
    billingUrl ? `Review billing: ${billingUrl}` : '',
    '',
    'Please ensure your payment method is up to date to avoid service interruption.',
    '',
    'Thank you,',
    'Caretraqer Billing',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Upcoming payment reminder', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(ownerName || 'there')},</p>
    <p style="margin:0 0 12px;">
      Your next Caretraqer subscription payment for
      <strong>${escapeHtml(agencyName || 'your agency')}</strong>
      is due <strong>${escapeHtml(timing)}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Plan</span><br /><strong>${escapeHtml(planName || '—')}</strong></p>
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Amount</span><br /><strong>${escapeHtml(money(amount))}${billingCycle ? ` / ${escapeHtml(billingCycle)}` : ''}</strong></p>
        <p style="margin:0;"><span style="color:#64748b;">Due date</span><br /><strong>${escapeHtml(dueLabel)}</strong></p>
      </td></tr>
    </table>
    ${billingUrl ? `<p style="margin:16px 0 0;">${ctaButton(billingUrl, 'Review billing')}</p>` : ''}
    <p style="margin:16px 0 0;color:#64748b;font-size:14px;">
      Please keep your payment method current to avoid interruption.
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Payment invoice / receipt to agency owner */
const sendAgencyPaymentInvoiceEmail = async ({
  to,
  ownerName,
  agencyName,
  planName,
  amount,
  billingCycle,
  transactionId,
  paidAt,
}) => {
  const subject = `Invoice — Caretraqer ${planName || 'subscription'}`;
  const paidDate = paidAt
    ? new Date(paidAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const text = [
    `Hello ${ownerName || 'there'},`,
    '',
    `Payment received for ${agencyName || 'your agency'} on Caretraqer.`,
    '',
    `Plan: ${planName || '—'}`,
    `Amount: ${money(amount)}${billingCycle ? ` / ${billingCycle}` : ''}`,
    `Date: ${paidDate}`,
    transactionId ? `Transaction ID: ${transactionId}` : '',
    '',
    'Thank you,',
    'Caretraqer Billing',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Payment invoice', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(ownerName || 'there')},</p>
    <p style="margin:0 0 12px;">
      We received payment for <strong>${escapeHtml(agencyName || 'your agency')}</strong>.
      Here is your invoice summary.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Plan</span><br /><strong>${escapeHtml(planName || '—')}</strong></p>
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Amount</span><br /><strong>${escapeHtml(money(amount))}${billingCycle ? ` / ${escapeHtml(billingCycle)}` : ''}</strong></p>
        <p style="margin:0 0 8px;"><span style="color:#64748b;">Paid on</span><br /><strong>${escapeHtml(paidDate)}</strong></p>
        ${transactionId ? `<p style="margin:0;"><span style="color:#64748b;">Transaction ID</span><br /><strong style="font-family:Consolas,Monaco,monospace;">${escapeHtml(transactionId)}</strong></p>` : ''}
      </td></tr>
    </table>
    <p style="margin:16px 0 0;color:#64748b;font-size:14px;">Thank you for choosing Caretraqer.</p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Assessment created — notify recipients (owner / assessor / client) */
const sendAssessmentCreatedEmail = async ({
  to,
  recipientName,
  agencyName,
  clientName,
  assessmentCode,
  assessorName,
  assessmentDate,
  portalUrl,
}) => {
  const subject = `New client assessment${clientName ? ` — ${clientName}` : ''}${assessmentCode ? ` (${assessmentCode})` : ''}`;

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `${agencyName || 'Your agency'} created a new client assessment.`,
    clientName ? `Client: ${clientName}` : '',
    assessmentCode ? `Assessment: ${assessmentCode}` : '',
    assessorName ? `Assessor: ${assessorName}` : '',
    assessmentDate ? `Date: ${assessmentDate}` : '',
    portalUrl ? `View in Caretraqer: ${portalUrl}` : '',
    '',
    'Thank you,',
    agencyName || 'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('New client assessment', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agencyName || 'Your agency')}</strong> created a new client assessment.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${clientName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Client</span><br /><strong>${escapeHtml(clientName)}</strong></p>` : ''}
        ${assessmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Assessment code</span><br /><strong>${escapeHtml(assessmentCode)}</strong></p>` : ''}
        ${assessorName ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Assessor</span><br /><strong>${escapeHtml(assessorName)}</strong></p>` : ''}
        ${assessmentDate ? `<p style="margin:0;"><span style="color:#64748b;">Date</span><br /><strong>${escapeHtml(assessmentDate)}</strong></p>` : ''}
      </td></tr>
    </table>
    ${portalUrl ? ctaButton(portalUrl, 'Open Caretraqer') : ''}
  `);

  return sendMail({ to, subject, html, text });
};

/** Quote generated for an assessment */
const sendQuoteGeneratedEmail = async ({
  to,
  recipientName,
  agencyName,
  clientName,
  assessmentCode,
  planCode,
  weeklyHours,
  hourlyRate,
  quotedMonthlyPrice,
  quotedWeeklyPrice,
  quotedHours,
  quoteStartDate,
  quoteEndDate,
  quoteDays,
  services,
  portalUrl,
}) => {
  const subject = `Care quote ready${clientName ? ` — ${clientName}` : ''}`;
  const serviceList = Array.isArray(services) ? services.filter(Boolean) : [];
  const periodLabel = quoteStartDate && quoteEndDate
    ? `${quoteStartDate} to ${quoteEndDate}${quoteDays ? ` (${quoteDays} days)` : ''}`
    : '';
  const weeklyCost = quotedWeeklyPrice != null
    ? quotedWeeklyPrice
    : (hourlyRate != null && weeklyHours != null ? Number(hourlyRate) * Number(weeklyHours) : null);

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `${agencyName || 'Your agency'} generated a care quote.`,
    clientName ? `Client: ${clientName}` : '',
    assessmentCode ? `Assessment: ${assessmentCode}` : '',
    planCode ? `Care plan: ${planCode}` : '',
    serviceList.length ? `Services: ${serviceList.join(', ')}` : '',
    periodLabel ? `Estimate period: ${periodLabel}` : '',
    hourlyRate != null ? `Hourly rate: ${money(hourlyRate)}` : '',
    weeklyHours != null ? `Weekly hours: ${weeklyHours}` : '',
    weeklyCost != null ? `Weekly cost: ${money(weeklyCost)}` : '',
    quotedHours != null && weeklyHours ? `Weeks: ${Number(quotedHours) / Number(weeklyHours)}` : '',
    quotedHours != null ? `Estimated hours: ${quotedHours}` : '',
    quotedMonthlyPrice != null ? `Estimated total: ${money(quotedMonthlyPrice)}` : '',
    'This is an estimate. Invoices use completed visit hours.',
    portalUrl ? `View: ${portalUrl}` : '',
    '',
    'Thank you,',
    agencyName || 'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Care quote generated', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agencyName || 'Your agency')}</strong> has generated a care quote
      ${clientName ? ` for <strong>${escapeHtml(clientName)}</strong>` : ''}.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${assessmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Assessment</span><br /><strong>${escapeHtml(assessmentCode)}</strong></p>` : ''}
        ${planCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Care plan</span><br /><strong>${escapeHtml(planCode)}</strong></p>` : ''}
        ${serviceList.length ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Services included</span><br /><strong>${escapeHtml(serviceList.join(', '))}</strong></p>` : ''}
        ${periodLabel ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Estimate period</span><br /><strong>${escapeHtml(periodLabel)}</strong></p>` : ''}
        ${hourlyRate != null ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Hourly rate</span><br /><strong>${escapeHtml(money(hourlyRate))}</strong></p>` : ''}
        ${weeklyHours != null ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Weekly hours</span><br /><strong>${escapeHtml(String(weeklyHours))}</strong></p>` : ''}
        ${weeklyCost != null ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Weekly cost</span><br /><strong>${escapeHtml(money(weeklyCost))}</strong></p>` : ''}
        ${quotedHours != null && weeklyHours ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Weeks</span><br /><strong>${escapeHtml(String(Number(quotedHours) / Number(weeklyHours)))}</strong></p>` : ''}
        ${quotedHours != null ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Estimated hours</span><br /><strong>${escapeHtml(String(quotedHours))}</strong></p>` : ''}
        ${quotedMonthlyPrice != null ? `<p style="margin:0;"><span style="color:#64748b;">Estimated total</span><br /><strong>${escapeHtml(money(quotedMonthlyPrice))}</strong></p>` : ''}
      </td></tr>
    </table>
    <p style="margin:0 0 12px;color:#64748b;font-size:13px;">This is an estimate. Invoices use completed visit hours.</p>
    ${portalUrl ? ctaButton(portalUrl, 'Review quote') : ''}
  `);

  return sendMail({ to, subject, html, text });
};

/** Quote accepted / client onboarded */
const sendQuoteAcceptedEmail = async ({
  to,
  recipientName,
  agencyName,
  clientName,
  assessmentCode,
  planCode,
  quotedMonthlyPrice,
  portalUrl,
}) => {
  const subject = `Client onboarded${clientName ? ` — ${clientName}` : ''}`;

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `A care quote was accepted and the client is now onboarded.`,
    clientName ? `Client: ${clientName}` : '',
    assessmentCode ? `Assessment: ${assessmentCode}` : '',
    planCode ? `Care plan: ${planCode}` : '',
    quotedMonthlyPrice != null ? `Estimated total: ${money(quotedMonthlyPrice)}` : '',
    portalUrl ? `View: ${portalUrl}` : '',
    '',
    'Thank you,',
    agencyName || 'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail('Client onboarded', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      The care quote was accepted and
      ${clientName ? `<strong>${escapeHtml(clientName)}</strong> is` : 'the client is'} now onboarded
      with <strong>${escapeHtml(agencyName || 'your agency')}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${assessmentCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Assessment</span><br /><strong>${escapeHtml(assessmentCode)}</strong></p>` : ''}
        ${planCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Care plan</span><br /><strong>${escapeHtml(planCode)}</strong></p>` : ''}
        ${quotedMonthlyPrice != null ? `<p style="margin:0;"><span style="color:#64748b;">Estimated total</span><br /><strong>${escapeHtml(money(quotedMonthlyPrice))}</strong></p>` : ''}
      </td></tr>
    </table>
    ${portalUrl ? ctaButton(portalUrl, 'Open care plan') : ''}
  `);

  return sendMail({ to, subject, html, text });
};

/** Care plan created or updated */
const sendCarePlanUpdatedEmail = async ({
  to,
  recipientName,
  agencyName,
  clientName,
  planCode,
  status,
  version,
  action = 'updated',
  portalUrl,
}) => {
  const label = action === 'created' ? 'created' : action === 'version' ? 'shared' : 'updated';
  const subject = `Care plan ${label}${version ? ` ${version}` : ''}${clientName ? ` — ${clientName}` : ''}${planCode ? ` (${planCode})` : ''}`;

  const text = [
    `Hello ${recipientName || 'there'},`,
    '',
    `${agencyName || 'Your agency'} ${label} a care plan.`,
    clientName ? `Client: ${clientName}` : '',
    planCode ? `Plan code: ${planCode}` : '',
    version ? `Version: ${version}` : '',
    status ? `Status: ${status}` : '',
    portalUrl ? `View: ${portalUrl}` : '',
    '',
    'Thank you,',
    agencyName || 'Caretraqer',
  ].filter(Boolean).join('\n');

  const html = wrapEmail(`Care plan ${label}`, `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(recipientName || 'there')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agencyName || 'Your agency')}</strong> has ${escapeHtml(label)} a care plan
      ${clientName ? ` for <strong>${escapeHtml(clientName)}</strong>` : ''}.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin:12px 0;width:100%;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:14px 16px;font-size:14px;">
        ${planCode ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Plan code</span><br /><strong>${escapeHtml(planCode)}</strong></p>` : ''}
        ${version ? `<p style="margin:0 0 8px;"><span style="color:#64748b;">Version</span><br /><strong>${escapeHtml(version)}</strong></p>` : ''}
        ${status ? `<p style="margin:0;"><span style="color:#64748b;">Status</span><br /><strong>${escapeHtml(status)}</strong></p>` : ''}
      </td></tr>
    </table>
    ${portalUrl ? ctaButton(portalUrl, action === 'version' ? 'View versions' : 'View care plan') : ''}
  `);

  return sendMail({ to, subject, html, text });
};

/** When agency schedules visits for a caregiver */
const sendScheduleAssignedEmail = async ({
  to,
  caregiverName,
  agencyName,
  clientName,
  visitCount,
  scheduleUrl,
  startTime,
  endTime,
  dateRangeLabel,
}) => {
  const agency = agencyName || 'Your agency';
  const subject = `New visit schedule${clientName ? ` — ${clientName}` : ''}`;
  const portalUrl = scheduleUrl || `${getFrontendUrl()}/caregiver/schedule`;
  const countLabel = Number(visitCount) > 0
    ? `${visitCount} visit${Number(visitCount) === 1 ? '' : 's'}`
    : 'visits';

  const text = [
    `Hello ${caregiverName || 'Caregiver'},`,
    '',
    `${agency} has scheduled ${countLabel} for you${clientName ? ` with client ${clientName}` : ''}.`,
    dateRangeLabel ? `Dates: ${dateRangeLabel}` : '',
    startTime && endTime ? `Time: ${startTime} – ${endTime}` : '',
    '',
    `View your schedule: ${portalUrl}`,
    '',
    'Thank you,',
    agency,
  ].filter(Boolean).join('\n');

  const html = wrapEmail('New visit schedule', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(caregiverName || 'Caregiver')},</p>
    <p style="margin:0 0 12px;">
      <strong>${escapeHtml(agency)}</strong> has scheduled
      <strong>${escapeHtml(countLabel)}</strong> for you
      ${clientName ? ` with client <strong>${escapeHtml(clientName)}</strong>` : ''}.
    </p>
    ${dateRangeLabel ? `<p style="margin:0 0 8px;font-size:14px;color:#64748b;">Dates: <strong style="color:#0f172a;">${escapeHtml(dateRangeLabel)}</strong></p>` : ''}
    ${startTime && endTime ? `<p style="margin:0 0 12px;font-size:14px;color:#64748b;">Time: <strong style="color:#0f172a;">${escapeHtml(startTime)} – ${escapeHtml(endTime)}</strong></p>` : ''}
    ${ctaButton(portalUrl, 'View Schedule')}
    <p style="margin:20px 0 0;color:#64748b;font-size:14px;">
      Thank you,<br /><strong style="color:#0f172a;">${escapeHtml(agency)}</strong>
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

/** Password reset link for any portal user */
const sendPasswordResetEmail = async ({
  to,
  name,
  resetUrl,
  expiresAt,
  req,
}) => {
  const subject = 'Reset your Caretraqer password';
  const displayName = name || 'there';
  // Fixed UTC so expiry is the same for everyone (not server/device local time)
  const expiry = expiresAt
    ? formatDateTimeInZone(expiresAt, 'UTC')
    : null;
  const link = resetUrl || `${getFrontendUrl(req)}/reset-password`;
  const expiryLine = expiry
    ? `For your security, this link works for about 1 hour (until ${expiry}).`
    : 'For your security, this link works for about 1 hour.';

  const text = [
    `Hello ${displayName},`,
    '',
    'We received a request to reset your Caretraqer password.',
    '',
    `Reset your password: ${link}`,
    expiryLine,
    '',
    'If you did not request this, you can ignore this email.',
    '',
    'Thank you,',
    'Caretraqer',
  ].join('\n');

  const html = wrapEmail('Reset your password', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(displayName)},</p>
    <p style="margin:0 0 12px;">
      We received a request to reset your Caretraqer password. Click the button below to choose a new password.
    </p>
    ${ctaButton(link, 'Reset Password')}
    <p style="margin:12px 0 0;font-size:13px;color:#94a3b8;">
      ${escapeHtml(expiryLine)}
    </p>
    <p style="margin:16px 0 0;font-size:13px;color:#64748b;">
      Or copy this link:<br />
      <a href="${escapeHtml(link)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(link)}</a>
    </p>
    <p style="margin:20px 0 0;font-size:13px;color:#94a3b8;">
      If you did not request a password reset, you can safely ignore this email.
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

const sendTwoFactorRecoveryEmail = async ({
  to,
  name,
  resetUrl,
  expiresAt,
  req,
}) => {
  const subject = 'Reset your Caretraqer authenticator (2FA)';
  const displayName = name || 'there';
  const expiry = expiresAt ? formatDateTimeInZone(expiresAt, 'UTC') : null;
  const link = resetUrl || `${getFrontendUrl(req)}/reset-2fa`;
  const expiryLine = expiry
    ? `For your security, this link works for about 1 hour (until ${expiry}).`
    : 'For your security, this link works for about 1 hour.';

  const text = [
    `Hello ${displayName},`,
    '',
    'We received a request to reset two-factor authentication on your Caretraqer account.',
    '',
    `Reset 2FA: ${link}`,
    expiryLine,
    '',
    'After you open the link, 2FA will be turned off and you can sign in with your password, then set up a new authenticator.',
    '',
    'If you did not request this, you can ignore this email — your 2FA stays enabled.',
    '',
    'Thank you,',
    'Caretraqer',
  ].join('\n');

  const html = wrapEmail('Reset authenticator (2FA)', `
    <p style="margin:0 0 12px;">Hello ${escapeHtml(displayName)},</p>
    <p style="margin:0 0 12px;">
      We received a request to reset two-factor authentication on your Caretraqer account.
      Click the button below to disable 2FA so you can sign in and set up a new authenticator app.
    </p>
    ${ctaButton(link, 'Reset two-factor authentication')}
    <p style="margin:12px 0 0;font-size:13px;color:#94a3b8;">
      ${escapeHtml(expiryLine)}
    </p>
    <p style="margin:16px 0 0;font-size:13px;color:#64748b;">
      Or copy this link:<br />
      <a href="${escapeHtml(link)}" style="color:${PRIMARY};word-break:break-all;">${escapeHtml(link)}</a>
    </p>
    <p style="margin:20px 0 0;font-size:13px;color:#94a3b8;">
      If you did not request this, ignore this email — your 2FA remains enabled.
    </p>
  `);

  return sendMail({ to, subject, html, text });
};

const assignmentDetailsHtml = ({
  agencyName,
  clientName,
  caregiverName,
  statusLabel,
  statusValue,
  extraRows = [],
}) => `
  <p style="margin:0 0 8px;font-weight:700;color:#0f172a;">Assignment Details</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
    <tr><td style="padding:10px 12px;background:#f8fafc;font-size:13px;color:#64748b;width:42%;">Agency Name</td><td style="padding:10px 12px;font-size:13px;color:#0f172a;font-weight:600;">${escapeHtml(agencyName || '—')}</td></tr>
    <tr><td style="padding:10px 12px;background:#fff;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Client Name</td><td style="padding:10px 12px;font-size:13px;color:#0f172a;font-weight:600;border-top:1px solid #e2e8f0;">${escapeHtml(clientName || '—')}</td></tr>
    <tr><td style="padding:10px 12px;background:#f8fafc;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Caregiver Name</td><td style="padding:10px 12px;font-size:13px;color:#0f172a;font-weight:600;border-top:1px solid #e2e8f0;">${escapeHtml(caregiverName || '—')}</td></tr>
    <tr><td style="padding:10px 12px;background:#fff;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">${escapeHtml(statusLabel)}</td><td style="padding:10px 12px;font-size:13px;color:#0f172a;font-weight:600;border-top:1px solid #e2e8f0;">${escapeHtml(statusValue)}</td></tr>
    ${extraRows.map((row) => `
      <tr><td style="padding:10px 12px;background:#f8fafc;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">${escapeHtml(row.label)}</td><td style="padding:10px 12px;font-size:13px;color:#0f172a;font-weight:600;border-top:1px solid #e2e8f0;">${escapeHtml(row.value)}</td></tr>
    `).join('')}
  </table>
`.trim();

const reminderSignOff = (companyName) => `
  <p style="margin:20px 0 0;">Regards,</p>
  <p style="margin:4px 0 0;">Care Operations Team</p>
  <p style="margin:4px 0 0;font-weight:600;">${escapeHtml(companyName || 'Caretraqer')}</p>
`.trim();

/** Report pending reminders — agency / caregiver / client */
const sendReportReminderEmail = async ({
  type,
  to,
  agencyName,
  agencyAdminName,
  clientName,
  caregiverName,
  clientEvvStatus,
  companyName,
}) => {
  const company = companyName || 'Caretraqer';
  const details = { agencyName, clientName, caregiverName };
  let subject = 'Caretraqer reminder';
  let title = 'Action required';
  let greeting = 'Hello';
  let intro = '';
  let action = '';
  let statusLabel = 'Status';
  let statusValue = 'Pending';
  let extraRows = [];
  let closing = '';

  switch (String(type || '')) {
    case 'care_plan':
      subject = 'Reminder: Care plan pending';
      title = 'Care plan pending';
      greeting = `Dear ${agencyName || 'Agency'}`;
      intro = 'This is a reminder that the care plan for the following caregiver assignment is pending creation or completion.';
      statusLabel = 'Care Plan Status';
      statusValue = 'Pending';
      action = 'Please create or update the care plan and ensure that the status is updated in the system once completed.';
      closing = 'Kindly complete this task at the earliest to avoid delays in the care delivery process.';
      break;
    case 'schedule':
      subject = 'Reminder: Schedule pending';
      title = 'Schedule pending';
      greeting = `Dear ${agencyName || 'Agency'}`;
      intro = 'The schedule for the following caregiver assignment has not yet been created in the system.';
      statusLabel = 'Schedule Status';
      statusValue = 'Pending';
      action = "Please create and confirm the caregiver's schedule, including the required dates, working hours, and assignment details.";
      closing = 'Once completed, please update the schedule status in the system.';
      break;
    case 'evv_form':
      subject = 'Reminder: EVV form pending';
      title = 'EVV form pending';
      greeting = `Dear ${caregiverName || 'Caregiver'}`;
      intro = 'Our system indicates that the EVV (Electronic Visit Verification) form for your assignment is pending creation or completion.';
      statusLabel = 'EVV Form Status';
      statusValue = 'Pending';
      action = 'Please coordinate with your agency administrator and complete the required EVV form steps as soon as possible.';
      closing = 'If the form has already been completed, please contact your agency administrator to update the status in the system.';
      break;
    case 'client_evv':
      subject = 'Reminder: EVV verification pending';
      title = 'Client EVV verification pending';
      greeting = `Dear ${clientName || 'Client'}`;
      intro = 'The EVV form associated with your caregiver assignment is awaiting your verification.';
      statusLabel = 'Client Verification Status';
      statusValue = 'Pending';
      action = 'Please review the EVV details and verify the form through the portal.';
      closing = 'If any information appears incorrect, please contact your agency representative before approving the form. Your timely response will help ensure that the verification process is completed without unnecessary delays.';
      break;
    case 'agency_evv':
      subject = 'Reminder: Agency EVV verification pending';
      title = 'Agency EVV verification pending';
      greeting = `Dear ${agencyAdminName || agencyName || 'Agency Admin'}`;
      intro = 'The following caregiver assignment is awaiting agency-side EVV verification.';
      statusLabel = 'Agency EVV Status';
      statusValue = 'Pending';
      extraRows = [{ label: 'Client EVV Status', value: clientEvvStatus || 'Approved' }];
      action = 'Please review the EVV form and verify the information. If corrections are required, return the form to the appropriate party with the necessary instructions.';
      closing = 'Once the review is complete, please update the agency EVV status in the portal.';
      break;
    default:
      throw new Error('Invalid reminder email type');
  }

  const html = wrapEmail(title, `
    <p style="margin:0 0 12px;">${escapeHtml(greeting)},</p>
    <p style="margin:0 0 16px;">${escapeHtml(intro)}</p>
    ${assignmentDetailsHtml({ ...details, statusLabel, statusValue, extraRows })}
    <p style="margin:0 0 8px;"><strong>Action Required:</strong> ${escapeHtml(action)}</p>
    ${closing ? `<p style="margin:0 0 16px;">${escapeHtml(closing)}</p>` : ''}
    ${reminderSignOff(company)}
  `);

  const text = [
    `${greeting},`,
    '',
    intro,
    '',
    'Assignment Details',
    `Agency Name: ${agencyName || '—'}`,
    `Client Name: ${clientName || '—'}`,
    `Caregiver Name: ${caregiverName || '—'}`,
    `${statusLabel}: ${statusValue}`,
    ...extraRows.map((row) => `${row.label}: ${row.value}`),
    '',
    `Action Required: ${action}`,
    closing,
    '',
    'Regards,',
    'Care Operations Team',
    company,
  ].filter((line) => line !== undefined && line !== null).join('\n');

  return sendMail({ to, subject, html, text });
};

const inboxEmail = () =>
  process.env.MAILCHIMP_FROM_EMAIL
  || process.env.MAIL_FROM_ADDRESS
  || process.env.MAIL_FROM
  || process.env.SMTP_USER
  || '';

const sendDemoEnquiryEmail = async (enquiry = {}) => {
  const to = inboxEmail();
  const name = `${enquiry.firstName || ''} ${enquiry.lastName || ''}`.trim() || 'A visitor';
  const subject = `New demo request — ${name}`;
  const phone = [enquiry.dialCode, enquiry.phone].filter(Boolean).join(' ');
  const when = [enquiry.scheduleDate, enquiry.scheduleTime].filter(Boolean).join(' at ');
  const zone = enquiry.timezone ? ` (${enquiry.timezone})` : '';

  const text = [
    'A new demo request was submitted on the Caretraqer website.',
    '',
    `Name: ${name}`,
    `Email: ${enquiry.email || ''}`,
    `Phone: ${phone}`,
    `Preferred time: ${when}${zone}`,
    `Address: ${enquiry.address || ''}`,
    '',
    'Open Super Admin → Enquiries to follow up.',
  ].join('\n');

  const html = wrapEmail('New demo request', `
    <p style="margin:0 0 16px;">A new demo request was submitted on the Caretraqer website.</p>
    <table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;color:#334155;">
      <tr><td style="padding:6px 0;width:140px;color:#64748b;">Name</td><td style="padding:6px 0;font-weight:600;color:#0f172a;">${escapeHtml(name)}</td></tr>
      <tr><td style="padding:6px 0;color:#64748b;">Email</td><td style="padding:6px 0;">${escapeHtml(enquiry.email || '')}</td></tr>
      <tr><td style="padding:6px 0;color:#64748b;">Phone</td><td style="padding:6px 0;">${escapeHtml(phone)}</td></tr>
      <tr><td style="padding:6px 0;color:#64748b;">Preferred time</td><td style="padding:6px 0;">${escapeHtml(when)}${escapeHtml(zone)}</td></tr>
      <tr><td style="padding:6px 0;vertical-align:top;color:#64748b;">Address</td><td style="padding:6px 0;">${escapeHtml(enquiry.address || '')}</td></tr>
    </table>
    <p style="margin:20px 0 0;color:#64748b;font-size:13px;">Open Super Admin → Enquiries to follow up.</p>
  `);

  if (!to) {
    console.warn('[mail] No platform from-email configured; demo enquiry email skipped');
    return { sent: false, skipped: true };
  }

  return sendMail({ to, subject, html, text });
};

module.exports = {
  sendMail,
  sendCandidateApplicationEmail,
  sendCandidateStageFormsEmail,
  sendHiringFormSubmittedEmail,
  sendCandidateFormResetEmail,
  sendCandidateRoundCompletedEmail,
  sendCaregiverWelcomeEmail,
  sendClientWelcomeEmail,
  sendHrWelcomeEmail,
  sendHrCustomEmail,
  sendCandidateCustomEmail,
  sendEvvEnrollmentAssignedEmail,
  sendEvvEnrollmentClientAssignedEmail,
  sendEvvEnrollmentSubmittedEmail,
  sendEvvEnrollmentSubmitConfirmationEmail,
  sendEvvEnrollmentVerifiedEmail,
  sendEvvEnrollmentRejectedEmail,
  sendAgencyInvitationEmail,
  sendAgencyRegistrationWelcomeEmail,
  sendAgencyOwnerCredentialsEmail,
  sendAdminAgencyOnboardedEmail,
  sendAgencyPaymentInvoiceEmail,
  sendAgencyPaymentReminderEmail,
  sendAssessmentCreatedEmail,
  sendQuoteGeneratedEmail,
  sendQuoteAcceptedEmail,
  sendCarePlanUpdatedEmail,
  sendScheduleAssignedEmail,
  sendDemoEnquiryEmail,
  sendPasswordResetEmail,
  sendTwoFactorRecoveryEmail,
  sendReportReminderEmail,
  isConfigured,
};
