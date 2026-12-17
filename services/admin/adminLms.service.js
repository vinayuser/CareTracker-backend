const Model = require('../../models/index');
const functions = require('../../common/functions');

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

const buildAgencyMap = async (agencyIds = []) => {
  const ids = [...new Set(agencyIds.filter(Boolean).map(String))];
  if (!ids.length) return {};
  const agencies = await Model.AgencyModel.find({ _id: { $in: ids } })
    .select('name status lmsEnabled')
    .lean();
  return agencies.reduce((acc, agency) => {
    acc[String(agency._id)] = agency;
    return acc;
  }, {});
};

const accountName = (account) => {
  if (!account) return '';
  return account.fullName || account.name || account.email || account.loginId || '';
};

/** Platform-wide LMS KPIs + per-agency usage summary. */
const getOverview = async () => {
  const [
    agenciesTotal,
    agenciesEnabled,
    courseStatus,
    enrollmentStatus,
    certificatesIssued,
    paymentAgg,
    ratingAgg,
  ] = await Promise.all([
    Model.AgencyModel.countDocuments({}),
    Model.AgencyModel.countDocuments({ lmsEnabled: true }),
    Model.LmsCourseModel.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 }, paid: { $sum: { $cond: ['$pricing.isPaid', 1, 0] } } } },
    ]),
    Model.LmsEnrollmentModel.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Model.LmsCertificateModel.countDocuments({ status: 'Issued' }),
    Model.LmsEnrollmentModel.aggregate([
      {
        $group: {
          _id: '$paymentStatus',
          count: { $sum: 1 },
          amount: { $sum: '$amountPaid' },
        },
      },
    ]),
    Model.LmsCourseModel.aggregate([
      { $match: { 'rating.count': { $gt: 0 } } },
      {
        $group: {
          _id: null,
          avg: { $avg: '$rating.average' },
          ratedCourses: { $sum: 1 },
          ratings: { $sum: '$rating.count' },
        },
      },
    ]),
  ]);

  const coursesByStatus = courseStatus.reduce((acc, row) => {
    acc[row._id || 'Unknown'] = row.count;
    return acc;
  }, {});
  const enrollmentsByStatus = enrollmentStatus.reduce((acc, row) => {
    acc[row._id || 'Unknown'] = row.count;
    return acc;
  }, {});
  const paymentsByStatus = paymentAgg.reduce((acc, row) => {
    acc[row._id || 'Unknown'] = { count: row.count, amount: money(row.amount) };
    return acc;
  }, {});

  const paidCourseCount = courseStatus.reduce((sum, row) => sum + (row.paid || 0), 0);
  const coursesTotal = courseStatus.reduce((sum, row) => sum + row.count, 0);
  const enrollmentsTotal = enrollmentStatus.reduce((sum, row) => sum + row.count, 0);
  const ratingRow = ratingAgg[0] || {};

  const agencyRows = await Model.AgencyModel.find({})
    .select('name status lmsEnabled createdAt')
    .sort({ name: 1 })
    .lean();

  const agencyIds = agencyRows.map((a) => a._id);

  const [courseByAgency, enrollmentByAgency, certByAgency, revenueByAgency] = await Promise.all([
    Model.LmsCourseModel.aggregate([
      { $match: { agencyId: { $in: agencyIds } } },
      {
        $group: {
          _id: '$agencyId',
          courses: { $sum: 1 },
          published: { $sum: { $cond: [{ $eq: ['$status', 'Published'] }, 1, 0] } },
          draft: { $sum: { $cond: [{ $eq: ['$status', 'Draft'] }, 1, 0] } },
          paidCourses: { $sum: { $cond: ['$pricing.isPaid', 1, 0] } },
        },
      },
    ]),
    Model.LmsEnrollmentModel.aggregate([
      { $match: { agencyId: { $in: agencyIds } } },
      {
        $group: {
          _id: '$agencyId',
          enrollments: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
          inProgress: { $sum: { $cond: [{ $eq: ['$status', 'InProgress'] }, 1, 0] } },
          pendingPay: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Pending'] }, 1, 0] } },
        },
      },
    ]),
    Model.LmsCertificateModel.aggregate([
      { $match: { agencyId: { $in: agencyIds }, status: 'Issued' } },
      { $group: { _id: '$agencyId', certificates: { $sum: 1 } } },
    ]),
    Model.LmsEnrollmentModel.aggregate([
      { $match: { agencyId: { $in: agencyIds }, paymentStatus: 'Paid' } },
      {
        $group: {
          _id: '$agencyId',
          revenue: { $sum: '$amountPaid' },
          paidEnrollments: { $sum: 1 },
        },
      },
    ]),
  ]);

  const courseMap = Object.fromEntries(courseByAgency.map((r) => [String(r._id), r]));
  const enrollMap = Object.fromEntries(enrollmentByAgency.map((r) => [String(r._id), r]));
  const certMap = Object.fromEntries(certByAgency.map((r) => [String(r._id), r]));
  const revMap = Object.fromEntries(revenueByAgency.map((r) => [String(r._id), r]));

  const agencies = agencyRows.map((agency) => {
    const id = String(agency._id);
    const c = courseMap[id] || {};
    const e = enrollMap[id] || {};
    const cert = certMap[id] || {};
    const rev = revMap[id] || {};
    return {
      id,
      name: agency.name,
      status: agency.status,
      lmsEnabled: Boolean(agency.lmsEnabled),
      courses: c.courses || 0,
      publishedCourses: c.published || 0,
      draftCourses: c.draft || 0,
      paidCourses: c.paidCourses || 0,
      enrollments: e.enrollments || 0,
      completed: e.completed || 0,
      inProgress: e.inProgress || 0,
      pendingPayments: e.pendingPay || 0,
      certificates: cert.certificates || 0,
      revenue: money(rev.revenue),
      paidEnrollments: rev.paidEnrollments || 0,
    };
  });

  return {
    stats: {
      agenciesTotal,
      agenciesEnabled,
      agenciesDisabled: Math.max(0, agenciesTotal - agenciesEnabled),
      coursesTotal,
      coursesPublished: coursesByStatus.Published || 0,
      coursesDraft: coursesByStatus.Draft || 0,
      coursesArchived: coursesByStatus.Archived || 0,
      paidCourses: paidCourseCount,
      enrollmentsTotal,
      enrollmentsNotStarted: enrollmentsByStatus.NotStarted || 0,
      enrollmentsInProgress: enrollmentsByStatus.InProgress || 0,
      enrollmentsCompleted: enrollmentsByStatus.Completed || 0,
      certificatesIssued,
      courseRevenue: paymentsByStatus.Paid?.amount || 0,
      paidEnrollments: paymentsByStatus.Paid?.count || 0,
      pendingPayments: paymentsByStatus.Pending?.count || 0,
      avgCourseRating: ratingRow.avg ? Math.round(ratingRow.avg * 10) / 10 : 0,
      ratedCourses: ratingRow.ratedCourses || 0,
      totalRatings: ratingRow.ratings || 0,
    },
    agencies,
  };
};

/** Recent courses across agencies (read-only). */
const listCourses = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = {};
  if (query.agencyId) filter.agencyId = query.agencyId;
  if (query.status) filter.status = query.status;
  if (query.search) {
    const term = String(query.search).trim();
    if (term) {
      filter.$or = [
        { title: new RegExp(term, 'i') },
        { category: new RegExp(term, 'i') },
      ];
    }
  }
  if (query.price === 'Paid') filter['pricing.isPaid'] = true;
  if (query.price === 'Free') filter['pricing.isPaid'] = { $ne: true };

  const [total, rows] = await Promise.all([
    Model.LmsCourseModel.countDocuments(filter),
    Model.LmsCourseModel.find(filter)
      .select('agencyId title category level status pricing rating lessons durationMinutes publishedAt createdAt updatedAt')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  const agencyMap = await buildAgencyMap(rows.map((r) => r.agencyId));

  const items = rows.map((row) => {
    const client = functions.toClientDoc(row);
    const agency = agencyMap[String(row.agencyId)] || {};
    return {
      id: client.id,
      agencyId: String(row.agencyId || ''),
      agencyName: agency.name || '',
      agencyLmsEnabled: Boolean(agency.lmsEnabled),
      title: client.title,
      category: client.category,
      level: client.level,
      status: client.status,
      lessonCount: Array.isArray(row.lessons) ? row.lessons.length : 0,
      durationMinutes: client.durationMinutes || 0,
      isPaid: Boolean(client.pricing?.isPaid),
      amount: money(client.pricing?.amount),
      currency: client.pricing?.currency || 'usd',
      freePreviewLessons: Number(client.pricing?.freePreviewLessons || 0),
      ratingAverage: Number(client.rating?.average || 0),
      ratingCount: Number(client.rating?.count || 0),
      publishedAt: client.publishedAt || null,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
    };
  });

  return {
    items,
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
};

/** Enrollments / course payments across agencies. */
const listEnrollments = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = {};
  if (query.agencyId) filter.agencyId = query.agencyId;
  if (query.status) filter.status = query.status;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.paidOnly === 'true' || query.paidOnly === true) {
    filter.paymentStatus = 'Paid';
  }

  const [total, rows] = await Promise.all([
    Model.LmsEnrollmentModel.countDocuments(filter),
    Model.LmsEnrollmentModel.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('courseId', 'title pricing')
      .populate('accountId', 'fullName email loginId employeeId')
      .lean(),
  ]);

  const agencyMap = await buildAgencyMap(rows.map((r) => r.agencyId));

  const items = rows.map((row) => {
    const client = functions.toClientDoc(row);
    const agency = agencyMap[String(row.agencyId)] || {};
    const course = row.courseId || {};
    return {
      id: client.id,
      agencyId: String(row.agencyId || ''),
      agencyName: agency.name || '',
      courseId: course._id ? String(course._id) : String(row.courseId || ''),
      courseTitle: course.title || '—',
      caregiverName: accountName(row.accountId),
      caregiverEmail: row.accountId?.email || '',
      status: client.status,
      progressPercent: client.progressPercent || 0,
      accessType: client.accessType,
      paymentStatus: client.paymentStatus,
      amountPaid: money(client.amountPaid),
      currency: client.currency || 'usd',
      paidAt: client.paidAt || null,
      quizPassed: Boolean(client.quizPassed),
      quizScore: client.quizScore,
      ratingStars: client.ratingStars,
      enrolledAt: client.createdAt,
      completedAt: client.completedAt || null,
      updatedAt: client.updatedAt,
    };
  });

  return {
    items,
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
};

/** Issued certificates across agencies. */
const listCertificates = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = {};
  if (query.agencyId) filter.agencyId = query.agencyId;
  if (query.status) filter.status = query.status;
  if (query.search) {
    const term = String(query.search).trim();
    if (term) {
      filter.$or = [
        { recipientName: new RegExp(term, 'i') },
        { courseTitle: new RegExp(term, 'i') },
        { certificateCode: new RegExp(term, 'i') },
        { employeeId: new RegExp(term, 'i') },
      ];
    }
  }

  const [total, rows] = await Promise.all([
    Model.LmsCertificateModel.countDocuments(filter),
    Model.LmsCertificateModel.find(filter)
      .sort({ issuedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  const agencyMap = await buildAgencyMap(rows.map((r) => r.agencyId));

  const items = rows.map((row) => {
    const client = functions.toClientDoc(row);
    const agency = agencyMap[String(row.agencyId)] || {};
    return {
      id: client.id,
      agencyId: String(row.agencyId || ''),
      agencyName: agency.name || '',
      courseId: String(row.courseId || ''),
      courseTitle: client.courseTitle,
      recipientName: client.recipientName,
      recipientInitials: client.recipientInitials || '',
      employeeId: client.employeeId || '',
      certificateCode: client.certificateCode,
      certificateTitle: client.certificateTitle,
      status: client.status,
      issuedAt: client.issuedAt,
      durationLabel: client.durationLabel || '',
    };
  });

  return {
    items,
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
};

const listCourseReviews = async (courseId) => {
  const course = await Model.LmsCourseModel.findById(courseId).lean();
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const rows = await Model.LmsEnrollmentModel.find({
    courseId,
    ratingStars: { $gte: 1, $lte: 5 },
  })
    .populate('accountId', 'fullName email')
    .sort({ ratedAt: -1, updatedAt: -1 })
    .lean();

  return {
    course: {
      id: String(course._id),
      title: course.title || '',
      rating: {
        average: Number(course.rating?.average) || 0,
        count: Number(course.rating?.count) || 0,
      },
    },
    items: rows.map((row) => {
      const account = row.accountId || {};
      return {
        id: String(row._id),
        enrollmentId: String(row._id),
        caregiverName: account.fullName || 'Caregiver',
        caregiverEmail: account.email || '',
        stars: Number(row.ratingStars) || 0,
        comment: String(row.ratingComment || '').trim(),
        ratedAt: row.ratedAt || row.updatedAt || null,
      };
    }),
  };
};

module.exports = {
  getOverview,
  listCourses,
  listEnrollments,
  listCertificates,
  listCourseReviews,
};
