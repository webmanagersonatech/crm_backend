import { Response } from "express";
import mongoose from "mongoose";
import moment from "moment-timezone";

import TuitionFee from "./model";
import StudentFeeStructure from "../StudentFeeStructure/model";
import Student from "../students/model";
import Institution from "../institutions/model";
import { getTuitionPermissions } from "./permission";
import { AuthRequest } from "../../middlewares/auth";

/* ============================================================
 * ADMIN VIEWS FOR TUITION FEE
 * ------------------------------------------------------------
 *  1. GET /admin/collection         -> student fee structure collection
 *  2. GET /admin/collection/export  -> same, no pagination
 *  3. GET /admin/history            -> tuition payment history
 *  4. GET /admin/history/export     -> same, no pagination
 *
 *  Per student fee structure (student + program + year):
 *    netPayable = tuitionFee + otherFee - tuitionConcession - otherFeeConcession
 *    paidOnline = Σ TuitionFee(paid, gateway != manual).amount
 *    paidManual = Σ TuitionFee(paid, gateway == manual).amount   (counselor recorded)
 *    entered    = Σ givenEntries.amount (or givenAmount)         (manually entered amount)
 *    collected  = paidOnline + paidManual + entered
 *    balance    = max(netPayable - collected, 0)
 * ============================================================ */

const ONLINE_GATEWAYS = ["razorpay", "instamojo", "ccavenue"];
const ALL_GATEWAYS = [...ONLINE_GATEWAYS, "manual"];

const round2 = (n: number) =>
  Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    Object.setPrototypeOf(this, HttpError.prototype);
  }
}

/* ------------------------------------------------------------
 * Role / institute scope (same rules as Application Payment)
 * ------------------------------------------------------------ */
const resolveInstituteScope = async (
  req: AuthRequest
): Promise<{ instituteId?: string }> => {
  const user = req.user;
  if (!user) throw new HttpError(401, "Unauthorized");

  const requested = String(req.query.instituteId || "all");

  if (user.role === "superadmin") {
    return requested !== "all" ? { instituteId: requested } : {};
  }

  if (user.role === "admin") {
    return { instituteId: user.instituteId };
  }

  return { instituteId: user.instituteId };
};

const parseDateRange = (startDate: string, endDate: string) => {
  const range: any = {};

  if (startDate) {
    const start = moment.tz(startDate, "YYYY-MM-DD", true, "Asia/Kolkata");
    if (!start.isValid()) {
      throw new HttpError(400, "Invalid startDate. Use YYYY-MM-DD.");
    }
    range.$gte = start.startOf("day").toDate();
  }

  if (endDate) {
    const end = moment.tz(endDate, "YYYY-MM-DD", true, "Asia/Kolkata");
    if (!end.isValid()) {
      throw new HttpError(400, "Invalid endDate. Use YYYY-MM-DD.");
    }
    range.$lte = end.endOf("day").toDate();
  }

  if (range.$gte && range.$lte && range.$gte > range.$lte) {
    throw new HttpError(400, "startDate must be before or equal to endDate.");
  }

  return Object.keys(range).length ? range : null;
};

/**
 * Users without the "filter" permission may only load the default list.
 * Any real filter parameter is rejected with 403.
 */
const assertFilterAllowed = async (req: AuthRequest, keys: string[]) => {
  const used = keys.some((k) => {
    const v = String(req.query[k] ?? "").trim();
    if (!v || v === "all") return false;
    // history defaults to status=paid, that is not a user filter
    if (k === "status" && v === "paid" && req.path.includes("/history")) {
      return false;
    }
    return true;
  });
  if (!used) return;
  const perms = await getTuitionPermissions(req.user);
  if (!perms.filter) {
    throw new HttpError(403, "You have no permission to filter tuition fees");
  }
};

const parsePaging = (req: AuthRequest) => {
  const page = Math.max(1, parseInt(String(req.query.page), 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(String(req.query.limit), 10) || 10)
  );
  return { page, limit, skip: (page - 1) * limit };
};

/** studentId codes + ObjectIds of students matching a free-text search */
const findStudentsBySearch = async (
  search: string,
  instituteId?: string
): Promise<{ codes: string[]; objectIds: mongoose.Types.ObjectId[] }> => {
  const regex = new RegExp(escapeRegex(search), "i");

  const students: any[] = await Student.find({
    ...(instituteId ? { instituteId } : {}),
    $or: [
      { firstname: regex },
      { lastname: regex },
      { email: regex },
      { mobileNo: regex },
      { username: regex },
      { studentId: regex },
    ],
  })
    .select("_id studentId")
    .limit(2000)
    .lean();

  return {
    codes: students.map((s) => s.studentId).filter(Boolean),
    objectIds: students.map((s) => s._id),
  };
};

const handleError = (res: Response, err: any, label: string) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  console.error(`${label}:`, err);
  return res.status(500).json({
    success: false,
    message: err?.message || "Server error",
  });
};

/* ============================================================
 * 1 + 2.  FEE COLLECTION (StudentFeeStructure + payments)
 * ============================================================ */

type CollectionOpts = { paginate: boolean };

const buildCollection = async (req: AuthRequest, opts: CollectionOpts) => {
  const scope = await resolveInstituteScope(req);
  await assertFilterAllowed(req, ["search", "academicYear", "programId", "year", "status"]);

  const search = String(req.query.search || "").trim();
  const academicYear = String(req.query.academicYear || "").trim();
  const programId = String(req.query.programId || "").trim();
  const year = String(req.query.year || "").trim();
  const status = String(req.query.status || "all"); // all | cleared | partial | pending | due

  if (!["all", "cleared", "partial", "pending", "due"].includes(status)) {
    throw new HttpError(400, "Invalid status filter");
  }

  const match: any = {};
  if (scope.instituteId) match.instituteId = scope.instituteId;
  if (academicYear) match.academicYear = academicYear;
  if (programId) match.programId = programId;
  if (year && !isNaN(Number(year))) match.year = Number(year);

  if (search) {
    const found = await findStudentsBySearch(search, scope.instituteId);
    const regex = new RegExp(escapeRegex(search), "i");
    match.$or = [
      { studentCode: regex },
      { courseName: regex },
      ...(found.objectIds.length ? [{ studentId: { $in: found.objectIds } }] : []),
    ];
  }

  const { page, limit, skip } = parsePaging(req);

  /* ---------- payments joined onto each fee structure ---------- */
  const pipeline: any[] = [
    { $match: match },
    {
      $lookup: {
        from: TuitionFee.collection.name,
        let: {
          sc: "$studentCode",
          pid: "$programId",
          y: { $toString: "$year" },
          ay: "$academicYear",
          inst: "$instituteId",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$studentId", "$$sc"] },
                  { $eq: ["$instituteId", "$$inst"] },
                  { $eq: ["$courseId", "$$pid"] },
                  { $eq: ["$year", "$$y"] },
                  { $eq: ["$status", "paid"] },
                  {
                    $or: [
                      { $in: ["$$ay", [null, ""]] },
                      { $eq: ["$academicYear", "$$ay"] },
                    ],
                  },
                ],
              },
            },
          },
          {
            $project: {
              _id: 1,
              amount: { $ifNull: ["$amount", 0] },
              gstAmount: { $ifNull: ["$gstAmount", 0] },
              totalAmount: { $ifNull: ["$totalAmount", 0] },
              gateway: 1,
              installmentNumber: 1,
              orderId: 1,
              paymentId: 1,
              paidDate: 1,
              createdAt: 1,
              remarks: 1,
            },
          },
          { $sort: { paidDate: -1, createdAt: -1 } },
        ],
        as: "payments",
      },
    },
    {
      $addFields: {
        netPayable: {
          $max: [
            0,
            {
              $subtract: [
                {
                  $add: [
                    { $ifNull: ["$tuitionFee", 0] },
                    { $ifNull: ["$otherFee", 0] },
                  ],
                },
                {
                  $add: [
                    { $ifNull: ["$tuitionConcession", 0] },
                    { $ifNull: ["$otherFeeConcession", 0] },
                  ],
                },
              ],
            },
          ],
        },
        paidOnline: {
          $sum: {
            $map: {
              input: {
                $filter: {
                  input: "$payments",
                  as: "p",
                  cond: { $ne: ["$$p.gateway", "manual"] },
                },
              },
              as: "p",
              in: "$$p.amount",
            },
          },
        },
        paidManual: {
          $sum: {
            $map: {
              input: {
                $filter: {
                  input: "$payments",
                  as: "p",
                  cond: { $eq: ["$$p.gateway", "manual"] },
                },
              },
              as: "p",
              in: "$$p.amount",
            },
          },
        },
        enteredAmount: {
          $cond: [
            { $gt: [{ $size: { $ifNull: ["$givenEntries", []] } }, 0] },
            { $sum: "$givenEntries.amount" },
            { $ifNull: ["$givenAmount", 0] },
          ],
        },
      },
    },
    {
      $addFields: {
        collected: { $add: ["$paidOnline", "$paidManual", "$enteredAmount"] },
      },
    },
    {
      $addFields: {
        balance: { $max: [0, { $subtract: ["$netPayable", "$collected"] }] },
      },
    },
    {
      $addFields: {
        collectionStatus: {
          $switch: {
            branches: [
              { case: { $lte: ["$collected", 0] }, then: "pending" },
              { case: { $lte: ["$balance", 0] }, then: "cleared" },
            ],
            default: "partial",
          },
        },
      },
    },
  ];

  if (status === "due") {
    pipeline.push({ $match: { balance: { $gt: 0 } } });
  } else if (status !== "all") {
    pipeline.push({ $match: { collectionStatus: status } });
  }

  // NOTE: two separate aggregations instead of $facet, because a $facet
  // result is a single document capped at 16MB (large exports would break).
  const dataPipeline: any[] = [
    ...pipeline,
    { $sort: { updatedAt: -1, _id: -1 } },
    ...(opts.paginate ? [{ $skip: skip }, { $limit: limit }] : []),
  ];

  const metaPipeline: any[] = [
    ...pipeline,
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        totalNetPayable: { $sum: "$netPayable" },
        totalPaidOnline: { $sum: "$paidOnline" },
        totalPaidManual: { $sum: "$paidManual" },
        totalEntered: { $sum: "$enteredAmount" },
        totalCollected: { $sum: "$collected" },
        totalBalance: { $sum: "$balance" },
        cleared: {
          $sum: { $cond: [{ $eq: ["$collectionStatus", "cleared"] }, 1, 0] },
        },
        partial: {
          $sum: { $cond: [{ $eq: ["$collectionStatus", "partial"] }, 1, 0] },
        },
        pending: {
          $sum: { $cond: [{ $eq: ["$collectionStatus", "pending"] }, 1, 0] },
        },
      },
    },
  ];

  const [rowsResult, metaResult]: [any[], any[]] = await Promise.all([
    StudentFeeStructure.aggregate(dataPipeline).allowDiskUse(true),
    StudentFeeStructure.aggregate(metaPipeline).allowDiskUse(true),
  ]);

  const rows: any[] = rowsResult;
  const meta: any = metaResult[0] ?? {};
  const total: number = meta.count ?? 0;

  /* ---------- attach student + institute ---------- */
  const studentObjectIds = Array.from(
    new Set(rows.map((r) => String(r.studentId)))
  ).map((id) => new mongoose.Types.ObjectId(id));
  const instituteIds = Array.from(new Set(rows.map((r) => r.instituteId)));

  const [students, institutes]: [any[], any[]] = await Promise.all([
    Student.find({ _id: { $in: studentObjectIds } })
      .select("studentId firstname lastname email mobileNo username")
      .lean(),
    Institution.find({ instituteId: { $in: instituteIds } })
      .select("instituteId name")
      .lean(),
  ]);

  const studentMap = new Map(students.map((s) => [String(s._id), s]));
  const instituteMap = new Map(institutes.map((i) => [i.instituteId, i]));

  const data = rows.map((r) => ({
    _id: String(r._id),
    studentObjectId: String(r.studentId),
    studentCode: r.studentCode,
    student: studentMap.get(String(r.studentId)) ?? null,
    institute: instituteMap.get(r.instituteId) ?? null,
    instituteId: r.instituteId,
    programId: r.programId,
    courseName: r.courseName,
    year: r.year,
    academicYear: r.academicYear,
    paymentOptionId: r.paymentOption?.paymentOptionId ?? "",
    paymentOptionName: r.paymentOption?.name ?? "",
    paymentOptionType: r.paymentOption?.type ?? "",

    tuitionFee: round2(r.tuitionFee),
    otherFee: round2(r.otherFee),
    tuitionConcession: round2(r.tuitionConcession),
    otherFeeConcession: round2(r.otherFeeConcession),
    concessionPercentage: r.concessionPercentage ?? 0,
    concessionName: r.concessionName ?? "",

    netPayable: round2(r.netPayable),
    paidOnline: round2(r.paidOnline),
    paidManual: round2(r.paidManual),
    enteredAmount: round2(r.enteredAmount),
    collected: round2(r.collected),
    balance: round2(r.balance),
    collectionStatus: r.collectionStatus,

    installments: (r.paymentOption?.installments ?? []).map((i: any) => ({
      number: i.number,
      amount: i.amount,
      payableAmount: i.payableAmount,
      appliedNow: i.appliedNow ?? 0,
      dueDate: i.dueDate,
      status: i.status,
      paidAmount: i.paidAmount ?? 0,
      paidDate: i.paidDate,
    })),
    givenEntries: r.givenEntries ?? [],
    payments: r.payments ?? [],

    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  return {
    data,
    total,
    page,
    limit,
    scope,
    summary: {
      totalStudents: total,
      totalNetPayable: round2(meta.totalNetPayable),
      totalPaidOnline: round2(meta.totalPaidOnline),
      totalPaidManual: round2(meta.totalPaidManual),
      totalEntered: round2(meta.totalEntered),
      totalCollected: round2(meta.totalCollected),
      totalBalance: round2(meta.totalBalance),
      clearedCount: meta.cleared ?? 0,
      partialCount: meta.partial ?? 0,
      pendingCount: meta.pending ?? 0,
    },
    filters: { search, academicYear, year, status },
  };
};

export const getTuitionCollection = async (req: AuthRequest, res: Response) => {
  try {
    const r = await buildCollection(req, { paginate: true });
    return res.status(200).json({
      success: true,
      data: r.data,
      pagination: {
        total: r.total,
        page: r.page,
        limit: r.limit,
        totalPages: Math.max(1, Math.ceil(r.total / r.limit)),
        hasNextPage: r.page < Math.ceil(r.total / r.limit),
        hasPrevPage: r.page > 1,
      },
      summary: r.summary,
      filters: { ...r.filters, instituteId: r.scope.instituteId ?? "all" },
    });
  } catch (err) {
    return handleError(res, err, "getTuitionCollection error");
  }
};

export const exportTuitionCollection = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const r = await buildCollection(req, { paginate: false });
    return res.status(200).json({
      success: true,
      data: r.data,
      totalCount: r.total,
      summary: r.summary,
    });
  } catch (err) {
    return handleError(res, err, "exportTuitionCollection error");
  }
};

/* ============================================================
 * 3 + 4.  TUITION PAYMENT HISTORY (TuitionFee transactions)
 * ============================================================ */

const buildHistory = async (req: AuthRequest, opts: { paginate: boolean }) => {
  const scope = await resolveInstituteScope(req);
  await assertFilterAllowed(req, [
    "search",
    "startDate",
    "endDate",
    "gateway",
    "status",
    "academicYear",
    "programId",
    "year",
  ]);

  const search = String(req.query.search || "").trim();
  const startDate = String(req.query.startDate || "");
  const endDate = String(req.query.endDate || "");
  const gateway = String(req.query.gateway || "all"); // all | online | razorpay | ... | manual
  const status = String(req.query.status || "paid"); // paid | pending | failed | all
  const academicYear = String(req.query.academicYear || "").trim();
  const programId = String(req.query.programId || "").trim();
  const year = String(req.query.year || "").trim();

  if (
    gateway !== "all" &&
    gateway !== "online" &&
    !ALL_GATEWAYS.includes(gateway)
  ) {
    throw new HttpError(400, "Invalid payment gateway");
  }
  if (!["paid", "pending", "failed", "all"].includes(status)) {
    throw new HttpError(400, "Invalid status");
  }

  const query: any = {};
  if (status !== "all") query.status = status;
  if (scope.instituteId) query.instituteId = scope.instituteId;
  if (academicYear) query.academicYear = academicYear;
  if (programId) query.courseId = programId;
  if (year) query.year = year;

  if (gateway === "online") query.gateway = { $in: ONLINE_GATEWAYS };
  else if (gateway !== "all") query.gateway = gateway;

  const range = parseDateRange(startDate, endDate);
  if (range) {
    // paid records are dated by paidDate, the rest by createdAt
    query[status === "paid" ? "paidDate" : "createdAt"] = range;
  }

  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    const found = await findStudentsBySearch(search, scope.instituteId);
    query.$or = [
      { orderId: regex },
      { paymentId: regex },
      { studentId: regex },
      { courseName: regex },
      ...(found.codes.length ? [{ studentId: { $in: found.codes } }] : []),
    ];
  }

  const { page, limit, skip } = parsePaging(req);

  let find = TuitionFee.find(query).sort({ paidDate: -1, createdAt: -1, _id: -1 });
  if (opts.paginate) find = find.skip(skip).limit(limit);

  const [payments, total, summaryAgg]: [any[], number, any[]] = await Promise.all([
    find.lean(),
    TuitionFee.countDocuments(query),
    TuitionFee.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          totalAmount: { $sum: { $ifNull: ["$totalAmount", "$amount"] } },
          totalBase: { $sum: { $ifNull: ["$amount", 0] } },
          totalGst: { $sum: { $ifNull: ["$gstAmount", 0] } },
          totalConcession: { $sum: { $ifNull: ["$concessionAmount", 0] } },
          onlineAmount: {
            $sum: {
              $cond: [
                { $ne: ["$gateway", "manual"] },
                { $ifNull: ["$totalAmount", "$amount"] },
                0,
              ],
            },
          },
          manualAmount: {
            $sum: {
              $cond: [
                { $eq: ["$gateway", "manual"] },
                { $ifNull: ["$totalAmount", "$amount"] },
                0,
              ],
            },
          },
          onlineCount: {
            $sum: { $cond: [{ $ne: ["$gateway", "manual"] }, 1, 0] },
          },
          manualCount: {
            $sum: { $cond: [{ $eq: ["$gateway", "manual"] }, 1, 0] },
          },
        },
      },
    ]),
  ]);

  const codes = Array.from(new Set(payments.map((p) => p.studentId)));
  const instituteIds = Array.from(new Set(payments.map((p) => p.instituteId)));

  const [students, institutes]: [any[], any[]] = await Promise.all([
    Student.find({ studentId: { $in: codes } })
      .select("studentId firstname lastname email mobileNo username")
      .lean(),
    Institution.find({ instituteId: { $in: instituteIds } })
      .select("instituteId name")
      .lean(),
  ]);

  const studentMap = new Map(students.map((s) => [s.studentId, s]));
  const instituteMap = new Map(institutes.map((i) => [i.instituteId, i]));

  const data = payments.map((p) => ({
    ...p,
    _id: String(p._id),
    student: studentMap.get(p.studentId) ?? null,
    institute: instituteMap.get(p.instituteId) ?? null,
    isManual: p.gateway === "manual",
  }));

  const s: any = summaryAgg[0] ?? {};

  return {
    data,
    total,
    page,
    limit,
    scope,
    summary: {
      totalPaidAmount: round2(s.totalAmount),
      totalBaseAmount: round2(s.totalBase),
      totalGst: round2(s.totalGst),
      totalConcession: round2(s.totalConcession),
      onlineAmount: round2(s.onlineAmount),
      manualAmount: round2(s.manualAmount),
      onlineCount: s.onlineCount ?? 0,
      manualCount: s.manualCount ?? 0,
      totalPaidCount: s.count ?? 0,
    },
    filters: {
      search,
      startDate,
      endDate,
      gateway,
      status,
      academicYear,
      year,
    },
  };
};

export const getTuitionPaymentHistory = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const r = await buildHistory(req, { paginate: true });
    return res.status(200).json({
      success: true,
      data: r.data,
      pagination: {
        total: r.total,
        page: r.page,
        limit: r.limit,
        totalPages: Math.max(1, Math.ceil(r.total / r.limit)),
        hasNextPage: r.page < Math.ceil(r.total / r.limit),
        hasPrevPage: r.page > 1,
      },
      summary: r.summary,
      filters: { ...r.filters, instituteId: r.scope.instituteId ?? "all" },
    });
  } catch (err) {
    return handleError(res, err, "getTuitionPaymentHistory error");
  }
};

export const exportTuitionPaymentHistory = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const r = await buildHistory(req, { paginate: false });
    return res.status(200).json({
      success: true,
      data: r.data,
      totalCount: r.total,
      summary: r.summary,
    });
  } catch (err) {
    return handleError(res, err, "exportTuitionPaymentHistory error");
  }
};

/* ============================================================
 * 5.  MY PERMISSIONS (drives which buttons the page shows)
 *     GET /admin/permissions
 * ============================================================ */
export const getMyTuitionPermissions = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    const permissions = await getTuitionPermissions(req.user);
    return res.status(200).json({ success: true, data: permissions });
  } catch (err) {
    return handleError(res, err, "getMyTuitionPermissions error");
  }
};

/* ============================================================
 * FILTER OPTIONS (Academic Year + Program dropdowns)
 *     GET /admin/filters
 * ============================================================ */
export const getTuitionFilterOptions = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const scope = await resolveInstituteScope(req);
    const match: any = {};
    if (scope.instituteId) match.instituteId = scope.instituteId;

    const [academicYears, programRows]: [any[], any[]] = await Promise.all([
      StudentFeeStructure.distinct("academicYear", match),
      StudentFeeStructure.aggregate([
        { $match: { ...match, programId: { $nin: [null, ""] } } },
        {
          $group: {
            _id: "$programId",
            courseName: { $first: "$courseName" },
          },
        },
        { $sort: { courseName: 1 } },
      ]),
    ]);

    const years = (academicYears || [])
      .filter((y: any) => typeof y === "string" && y.trim())
      .sort()
      .reverse();

    const programs = programRows.map((p: any) => ({
      value: String(p._id),
      label: p.courseName || String(p._id),
    }));

    return res.status(200).json({
      success: true,
      data: { academicYears: years, programs },
    });
  } catch (err) {
    return handleError(res, err, "getTuitionFilterOptions error");
  }
};

/* ============================================================
 * 6 + 7.  EDIT / DELETE a MANUAL tuition payment
 *     PUT    /admin/payment/:id
 *     DELETE /admin/payment/:id
 *
 *  Only manual payments (gateway = "manual", status = "paid") can be
 *  changed. Online gateway payments are bank-verified records and are
 *  never edited or deleted here.
 * ============================================================ */

const loadManualPaymentForChange = async (req: AuthRequest) => {
  const user = req.user;
  if (!user) throw new HttpError(401, "Unauthorized");

  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new HttpError(400, "Invalid payment id");
  }

  const payment: any = await TuitionFee.findById(id);
  if (!payment) throw new HttpError(404, "Payment not found");

  if (user.role !== "superadmin" && payment.instituteId !== user.instituteId) {
    throw new HttpError(403, "You cannot modify another institute's payment");
  }

  if (payment.gateway !== "manual") {
    throw new HttpError(
      400,
      "Only manual payments can be edited or deleted. Online payments are read-only."
    );
  }
  if (payment.status !== "paid") {
    throw new HttpError(400, "Only paid manual payments can be changed");
  }

  return payment;
};

/** Find the student's fee structure + the installment this payment settled. */
const findInstallmentForPayment = async (payment: any) => {
  const student: any = await Student.findOne({
    studentId: payment.studentId,
    instituteId: payment.instituteId,
  }).select("_id");
  if (!student) return null;

  const feeStructure: any = await StudentFeeStructure.findOne({
    studentId: student._id,
    instituteId: payment.instituteId,
    programId: payment.courseId,
    year: Number(payment.year),
  });
  if (!feeStructure) return null;

  const installment = (feeStructure.paymentOption?.installments || []).find(
    (i: any) => Number(i.number) === Number(payment.installmentNumber)
  );
  if (!installment) return null;

  return { feeStructure, installment };
};

export const updateManualTuitionPayment = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const payment = await loadManualPaymentForChange(req);

    const { amount, transactionId, paymentDate, remarks } = req.body ?? {};
    const oldPaymentId: string = payment.paymentId;
    const oldOrderId: string = payment.orderId;

    if (amount !== undefined) {
      if (!(Number(amount) > 0)) {
        throw new HttpError(400, "Amount must be greater than 0");
      }
      payment.totalAmount = round2(Number(amount));
      payment.amount = round2(
        Math.max(Number(amount) - Number(payment.gstAmount || 0), 0)
      );
    }

    if (transactionId !== undefined) {
      const txn = String(transactionId).trim();
      if (!txn) throw new HttpError(400, "Transaction ID cannot be empty");
      if (txn !== oldPaymentId) {
        const dup = await TuitionFee.findOne({
          paymentId: txn,
          _id: { $ne: payment._id },
        }).select("_id");
        if (dup) {
          throw new HttpError(
            409,
            `Transaction ID "${txn}" already exists in the system`
          );
        }
        payment.paymentId = txn;
      }
    }

    if (paymentDate !== undefined) {
      const d = new Date(paymentDate);
      if (isNaN(d.getTime())) throw new HttpError(400, "Invalid payment date");
      payment.paidDate = d;
    }

    if (remarks !== undefined) payment.remarks = String(remarks);

    await payment.save();

    // keep the student's installment in sync
    const found = await findInstallmentForPayment(payment);
    if (found) {
      const { feeStructure, installment } = found;
      const linked =
        installment.paymentId === oldPaymentId ||
        installment.paymentId === oldOrderId;
      if (linked) {
        installment.paidAmount = Number(payment.totalAmount || 0);
        installment.paidDate = payment.paidDate;
        installment.paymentId = payment.paymentId || payment.orderId;
        feeStructure.markModified("paymentOption");
        await feeStructure.save();
      }
    }

    return res.status(200).json({
      success: true,
      message: "Manual payment updated successfully",
      data: payment,
    });
  } catch (err) {
    return handleError(res, err, "updateManualTuitionPayment error");
  }
};

export const deleteManualTuitionPayment = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const payment = await loadManualPaymentForChange(req);

    // 1. re-open the installment this payment had settled
    const found = await findInstallmentForPayment(payment);
    if (found) {
      const { feeStructure, installment } = found;
      const linked =
        installment.paymentId === payment.paymentId ||
        installment.paymentId === payment.orderId;

      if (linked) {
        installment.status = "pending";
        installment.paidAmount = 0;
        installment.paidDate = undefined;
        installment.paymentId = undefined;
        feeStructure.markModified("paymentOption");
        await feeStructure.save();
      }
    }

    // 2. remove the payment record
    await TuitionFee.deleteOne({ _id: payment._id });

    console.log(
      `Manual tuition payment ${payment.orderId} deleted by ${
        (req.user as any)?.id
      }`
    );

    return res.status(200).json({
      success: true,
      message: "Manual payment deleted and installment re-opened",
    });
  } catch (err) {
    return handleError(res, err, "deleteManualTuitionPayment error");
  }
};
