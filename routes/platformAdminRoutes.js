import express from "express";
import mongoose from "mongoose";
import authJWT from "../middleware/authJWT.js";
import requireAdmin from "../middleware/requireAdmin.js";
import requirePlatformAdmin from "../middleware/requirePlatformAdmin.js";
import authorize from "../middleware/authorize.js";
import {
  PLATFORM_PREP_CSV_COLUMNS,
  finalizePlatformPrepCsvImport,
  parsePlatformPrepCsvText,
} from "../services/platformPrepCsvImportService.js";
import { fetchQuickLinksForPrepRoles } from "../services/platformPrepQuickLinksService.js";
import { generatePrepRoleLinksSummaries } from "../services/platformPrepRoleSummariesService.js";
import Submission from "../models/Submission.js";
import User1 from "../models/User1.js";
import PaymentOrder from "../models/PaymentOrder.js";
import Entitlement from "../models/Entitlement.js";
import CollegeOnboardingRequest from "../models/CollegeOnboardingRequest.js";
import InterviewSession from "../models/InterviewSession.js";
import PrepPathPlan from "../models/PrepPathPlan.js";
import {
  isAllowedCollegeEmail,
  mongoMatchCampusUsers,
  mongoMatchPlatformUsers,
} from "../utils/collegeScope.js";
import {
  listCollegeOnboardingRequests,
  updateCollegeOnboardingRequest,
} from "../services/collegeOnboardingService.js";
import {
  getCollegeFeatureConfig,
  upsertCollegeFeatureConfig,
} from "../services/collegeFeatureConfigService.js";
import {
  approveSubmissionAndUpdateCompany,
  approveSubmissionsBatch,
  MAX_SUBMISSION_APPROVE_BATCH_SIZE,
} from "../services/submissionApprovalService.js";
import {
  invalidateMySubmissionsCacheByEmail,
  submitterEmailFromSubmission,
} from "../services/mySubmissionsCache.js";
import { invalidateAdminDashboardStatsCache } from "../services/adminDashboardStatsCache.js";
import { invalidateSpcMyRecordsCacheByEmail } from "../services/spcMyRecordsCache.js";
import { dispatchEvent } from "../services/events/eventDispatcher.js";
import { EVENT_TYPES } from "../services/events/eventTypes.js";
import {
  generateSubmissionAnswer,
  isSubmissionAddAnswerSupported,
} from "../services/submissionAnswerService.js";
import {
  assertMergeContentValidForSubmissionType,
  enhanceSubmissionContent,
  isSubmissionEnhancementSupported,
} from "../services/submissionEnhanceService.js";
import {
  createPlatformMcq,
  createPlatformQuestion,
  deletePlatformExperience,
  deletePlatformMcq,
  deletePlatformMustDoByTopic,
  deletePlatformQuestion,
  deletePlatformResearchSourceByUrl,
  setCompanyVerified,
  updatePlatformExperience,
  updatePlatformMcq,
  updatePlatformMustDoByTopic,
  updatePlatformQuestion,
} from "../services/platformCompanyMutationsService.js";
import {
  enhancePlatformCompanyQuestionsAll,
  enhancePlatformQuestionField,
} from "../services/enhancePlatformQuestionField.js";
import { updatePlatformEnhanceCompletion } from "../services/platformEnhanceCompletionService.js";
import {
  clearRuntimeSecret,
  listRuntimeSecrets,
  setRuntimeSecret,
} from "../services/platformRuntimeSecrets.js";
import { listLlmBudgets, setLlmBudget } from "../services/platformLlmBudgets.js";
import {
  TEST_EMAIL_DURATION_HOURS,
  listTestEmails,
  revokeTestEmail,
  setTestEmail,
} from "../services/testEmailService.js";
import {
  addGeneralAllowedEmail,
  addGeneralLoginDomain,
  approveGeneralWhitelistRequest,
  dismissGeneralWhitelistRequest,
  listGeneralLoginDomains,
  listGeneralWhitelistRequests,
  removeGeneralAllowedEmail,
  removeGeneralLoginDomain,
} from "../services/generalLoginDomainService.js";
import {
  ACCOUNT_DELETE_CHECKLIST,
  deleteGeneralUserAccount,
} from "../services/accountDeletionService.js";
import {
  countOpenQuestionReports,
  getQuestionReport,
  listQuestionReports,
  updateQuestionReportStatus,
} from "../services/questionReportService.js";
import {
  countCompanyConnectRequests,
  listCompanyConnectRequests,
} from "../services/companyConnectRequestService.js";
import { generateCompanyAboutText } from "../services/generateCompanyAboutService.js";
import { createPlatformListedCompany } from "../services/createPlatformCompanyService.js";
import {
  GENERAL_COMPANY_CATEGORIES,
  parseGeneralCompanyCategoryParam,
} from "../utils/generalCompanyCategory.js";

const router = express.Router();
router.use(authJWT);
router.use(authorize(["admin"]));
router.use(requireAdmin);
router.use(requirePlatformAdmin);

const SUBMISSION_CONTENT_PREVIEW_MAX = 520;
const ADMIN_LIST_DEFAULT_LIMIT = 25;
const ADMIN_LIST_MAX_LIMIT = 100;
const PLATFORM_SUBMISSION_QUERY = { contentScope: "platform" };

function parseAdminPagination(query) {
  const page = Math.max(1, parseInt(String(query?.page || "1"), 10) || 1);
  let limit = parseInt(String(query?.limit || String(ADMIN_LIST_DEFAULT_LIMIT)), 10);
  if (!Number.isFinite(limit) || limit < 1) limit = ADMIN_LIST_DEFAULT_LIMIT;
  limit = Math.min(limit, ADMIN_LIST_MAX_LIMIT);
  return { page, limit, skip: (page - 1) * limit };
}

function mapSubmissionListRow(doc) {
  const o = doc.toObject ? doc.toObject() : { ...doc };
  const full = typeof o.content === "string" ? o.content : "";
  const truncated = full.length > SUBMISSION_CONTENT_PREVIEW_MAX;
  const content = truncated ? `${full.slice(0, SUBMISSION_CONTENT_PREVIEW_MAX)}…` : full;
  return { ...o, content, contentTruncated: truncated };
}

function reviewerFromRequest(req) {
  const reviewerName =
    String(req.user?.username || "").trim() ||
    String(req.user?.email || "")
      .split("@")[0]
      .trim() ||
    "Reviewer";
  return {
    role: "admin",
    name: reviewerName,
    email: String(req.user?.email || "").trim(),
  };
}

async function invalidateSubmitterListCaches(submission) {
  const email = submitterEmailFromSubmission(submission);
  await Promise.all([
    invalidateMySubmissionsCacheByEmail(email),
    invalidateSpcMyRecordsCacheByEmail(email),
  ]);
}

function rejectIfNotPlatformSubmission(submission, res) {
  if (String(submission?.contentScope || "") !== "platform") {
    res.status(403).json({ error: "Submission is not a /general platform contribution." });
    return true;
  }
  return false;
}

router.get("/stats", async (_req, res) => {
  try {
    const now = new Date();
    const [
      totalUsers,
      pendingSubmissions,
      approvedSubmissions,
      onboardingOpen,
      paidOrders,
      activeEntitlements,
      platformMockSessions,
      prepPathPlans,
      openQuestionReports,
      connectRequests,
    ] = await Promise.all([
      User1.countDocuments(mongoMatchPlatformUsers("email")),
      Submission.countDocuments({ ...PLATFORM_SUBMISSION_QUERY, status: "pending" }),
      Submission.countDocuments({ ...PLATFORM_SUBMISSION_QUERY, status: "approved" }),
      CollegeOnboardingRequest.countDocuments({
        status: { $ne: "onboarded" },
      }),
      PaymentOrder.countDocuments({ status: "paid" }),
      Entitlement.countDocuments({ expiresAt: { $gt: now } }),
      InterviewSession.countDocuments({ contentScope: "platform" }),
      PrepPathPlan.countDocuments({}),
      countOpenQuestionReports(),
      countCompanyConnectRequests(),
    ]);

    return res.json({
      totalUsers,
      pendingSubmissions,
      approvedSubmissions,
      onboardingOpen,
      paidOrders,
      activeEntitlements,
      platformMockSessions,
      prepPathPlans,
      openQuestionReports,
      connectRequests,
    });
  } catch (error) {
    console.error("GET /api/admin/platform/stats:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.get("/connect-requests", async (req, res) => {
  try {
    const { page, limit } = parseAdminPagination(req.query);
    return res.json(await listCompanyConnectRequests({ page, limit }));
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("GET connect-requests:", error?.message || error);
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.get("/question-reports", async (req, res) => {
  try {
    const { page, limit } = parseAdminPagination(req.query);
    return res.json(
      await listQuestionReports({ status: req.query?.status, page, limit })
    );
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("GET question-reports:", error?.message || error);
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.get("/question-reports/:id", async (req, res) => {
  try {
    return res.json(await getQuestionReport(req.params.id));
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("GET question-reports/:id:", error?.message || error);
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.patch("/question-reports/:id", async (req, res) => {
  try {
    const result = await updateQuestionReportStatus(
      req.params.id,
      {
        action: req.body?.action,
        note: req.body?.note,
        resolveSimilar: req.body?.resolveSimilar === true,
      },
      req.user
    );
    return res.json({ ...result, report: await getQuestionReport(req.params.id) });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("PATCH question-reports/:id:", error?.message || error);
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

/** Logins from the start of 1 October 2026, India time. */
export const VISITOR_LOGIN_AFTER = new Date("2026-10-01T00:00:00+05:30");

function escapeVisitorSearch(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

router.get("/visitors", async (req, res) => {
  try {
    const { page, limit, skip } = parseAdminPagination(req.query);
    const q = String(req.query?.q || "").trim().slice(0, 80);
    const audienceRaw = String(req.query?.audience || "general").trim().toLowerCase();
    const audience = audienceRaw === "campus" ? "campus" : "general";
    const audienceMatch =
      audience === "campus"
        ? mongoMatchCampusUsers("email")
        : mongoMatchPlatformUsers("email");

    /** @type {Record<string, unknown>} */
    const filter = {
      lastLoginAt: { $gte: VISITOR_LOGIN_AFTER },
      $and: [audienceMatch],
    };
    if (q) {
      const pattern = new RegExp(escapeVisitorSearch(q), "i");
      filter.$and.push({ $or: [{ email: pattern }, { username: pattern }] });
    }
    const [total, rows] = await Promise.all([
      User1.countDocuments(filter),
      User1.find(filter)
        .select("username email lastLoginAt createdAt")
        .sort({ lastLoginAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);
    return res.json({
      items: rows.map((row) => ({
        id: String(row._id),
        username: String(row.username || "").trim(),
        email: String(row.email || "").trim(),
        lastLoginAt: row.lastLoginAt || null,
        signedUpAt: row.createdAt || null,
        audience: isAllowedCollegeEmail(row.email) ? "campus" : "general",
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      audience,
    });
  } catch (error) {
    console.error("GET /api/admin/platform/visitors:", error?.message || error);
    return res.status(500).json({ error: "Failed to load visitors" });
  }
});

router.get("/onboarding", async (req, res) => {
  try {
    const data = await listCollegeOnboardingRequests({
      status: req.query?.status,
      page: req.query?.page,
      limit: req.query?.limit,
    });
    return res.json(data);
  } catch (error) {
    console.error("GET /api/admin/platform/onboarding:", error?.message || error);
    return res.status(500).json({ error: "Failed to load onboarding requests" });
  }
});

router.patch("/onboarding/:id", async (req, res) => {
  try {
    const doc = await updateCollegeOnboardingRequest(req.params.id, req.body || {});
    return res.json(doc);
  } catch (error) {
    const code = error?.code;
    if (code === "NOT_FOUND") return res.status(404).json({ error: error.message });
    if (code === "INVALID_STATUS") return res.status(400).json({ error: error.message });
    console.error("PATCH /api/admin/platform/onboarding/:id:", error?.message || error);
    return res.status(500).json({ error: "Failed to update onboarding request" });
  }
});

router.get("/billing/orders", async (req, res) => {
  try {
    const paidQuery = { status: "paid" };
    const [premiumUserIds, paidCount, moneyAgg] = await Promise.all([
      PaymentOrder.distinct("userId", paidQuery),
      PaymentOrder.countDocuments(paidQuery),
      PaymentOrder.aggregate([
        { $match: paidQuery },
        { $group: { _id: null, totalPaise: { $sum: "$amountPaise" } } },
      ]),
    ]);
    const summary = {
      premiumUserCount: premiumUserIds.length,
      totalPlansBought: paidCount,
      totalMoneyPaise: moneyAgg[0]?.totalPaise || 0,
    };

    if (String(req.query?.view || "") === "users") {
      const items = await PaymentOrder.find(paidQuery)
        .select("email userId planId categoryId amountPaise currency createdAt")
        .sort({ createdAt: -1 })
        .lean();
      return res.json({
        items,
        total: items.length,
        ...summary,
      });
    }

    const { page, limit, skip } = parseAdminPagination(req.query);
    const status = String(req.query?.status || "").trim().toLowerCase();
    const query = {};
    if (status === "created" || status === "paid" || status === "failed") {
      query.status = status;
    }
    const [total, items] = await Promise.all([
      PaymentOrder.countDocuments(query),
      PaymentOrder.find(query)
        .select("email userId planId categoryId amountPaise currency createdAt")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);
    return res.json({
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      ...summary,
    });
  } catch (error) {
    console.error("GET /api/admin/platform/billing/orders:", error?.message || error);
    return res.status(500).json({ error: "Failed to load billing orders" });
  }
});

router.get("/submissions", async (req, res) => {
  try {
    const { status } = req.query;
    const baseQuery = { ...PLATFORM_SUBMISSION_QUERY };
    if (status) baseQuery.status = status;
    const { page, limit, skip } = parseAdminPagination(req.query);
    const [total, docs] = await Promise.all([
      Submission.countDocuments(baseQuery),
      Submission.find(baseQuery)
        .populate({ path: "companyId", select: "name", model: "CompanyStatic" })
        .select(
          "companyId type submittedBy isAnonymous status submittedAt approvedAt reviewedBy content placementYear contentScope"
        )
        .sort({ submittedAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
    ]);
    return res.json({
      items: docs.map(mapSubmissionListRow),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (error) {
    console.error("GET /api/admin/platform/submissions:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.get("/submissions/:id", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id).populate({
      path: "companyId",
      select: "name",
      model: "CompanyStatic",
    });
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    return res.json(submission);
  } catch (error) {
    console.error("GET /api/admin/platform/submissions/:id:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.post("/submissions/:id/enhance", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    if (submission.status !== "pending") {
      return res.status(400).json({ error: "Only pending submissions can be enhanced." });
    }
    if (!isSubmissionEnhancementSupported(submission.type)) {
      return res.status(400).json({
        error: "AI enhancement is not available for must-do topic submissions.",
      });
    }
    const enhanced = await enhanceSubmissionContent({
      type: submission.type,
      content: submission.content,
    });
    return res.json({ content: enhanced });
  } catch (error) {
    const msg = String(error?.message || error || "Enhancement failed");
    if (msg.includes("Missing GROQ") || msg.includes("Missing OPENROUTER_API_KEY")) {
      return res.status(503).json({ error: "AI enhancement is not configured." });
    }
    return res.status(422).json({ error: msg });
  }
});

router.post("/submissions/:id/add-answer", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id).select(
      "type content status contentScope"
    );
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    if (submission.status !== "pending") {
      return res.status(400).json({ error: "Only pending submissions can receive a generated answer." });
    }
    if (!isSubmissionAddAnswerSupported(submission.type)) {
      return res.status(400).json({
        error: "Add answer is only available for OA and interview question submissions.",
      });
    }
    const fullContent = typeof submission.content === "string" ? submission.content : "";
    const content = await generateSubmissionAnswer({
      type: submission.type,
      content: fullContent,
    });
    return res.json({ content });
  } catch (error) {
    const msg = String(error?.message || error || "Answer generation failed");
    if (msg.includes("Missing GROQ") || msg.includes("Missing OPENROUTER_API_KEY")) {
      return res.status(503).json({ error: "AI answer generation is not configured." });
    }
    return res.status(422).json({ error: msg });
  }
});

router.post("/submissions/approve-batch", async (req, res) => {
  try {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ error: "Request body must include a non-empty ids array." });
    }
    if (rawIds.length > MAX_SUBMISSION_APPROVE_BATCH_SIZE) {
      return res.status(400).json({
        error: `Cannot approve more than ${MAX_SUBMISSION_APPROVE_BATCH_SIZE} submissions per batch.`,
      });
    }
    const objectIds = rawIds
      .map((id) => (mongoose.Types.ObjectId.isValid(String(id)) ? String(id) : null))
      .filter(Boolean);
    const scoped = await Submission.find({
      ...PLATFORM_SUBMISSION_QUERY,
      _id: { $in: objectIds },
    })
      .select("_id")
      .lean();
    const scopedIds = scoped.map((row) => String(row._id));
    if (scopedIds.length === 0) {
      return res.status(403).json({ error: "None of the selected submissions are platform contributions." });
    }
    const summary = await approveSubmissionsBatch(scopedIds, reviewerFromRequest(req));
    return res.json({
      message: `Batch approval finished: ${summary.successCount} succeeded, ${summary.failCount} failed.`,
      ...summary,
    });
  } catch (error) {
    console.error("POST /api/admin/platform/submissions/approve-batch:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.post("/submissions/:id/approve", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    if (submission.status !== "pending") {
      return res.status(400).json({ error: "Only pending submissions can be approved." });
    }

    let mergeSource = submission.content;
    if (typeof req.body?.mergeContent === "string") {
      const trimmed = req.body.mergeContent.trim();
      if (trimmed.length > 0) {
        if (!isSubmissionEnhancementSupported(submission.type)) {
          return res.status(400).json({
            error: "AI enhancement is not available for must-do topic submissions.",
          });
        }
        try {
          assertMergeContentValidForSubmissionType(submission.type, trimmed);
          mergeSource = trimmed.slice(0, 70000);
        } catch (error) {
          return res.status(400).json({
            error: String(error?.message || error || "Invalid mergeContent"),
          });
        }
      }
    }

    const result = await approveSubmissionAndUpdateCompany(
      submission,
      mergeSource,
      reviewerFromRequest(req)
    );
    dispatchEvent(EVENT_TYPES.COMPANY_UPDATED, {
      companyId: result.companyId,
      updateKey: String(result.submission?._id || submission._id),
      body: "New content was added for a company you follow. Open the page to see what's new.",
    });
    return res.json({
      message: "Submission approved and company updated successfully",
      submission: result.submission,
      companyId: result.companyId,
    });
  } catch (error) {
    console.error("POST /api/admin/platform/submissions/:id/approve:", error?.message || error);
    return res.status(500).json({ error: "Server error", details: error.message });
  }
});

router.delete("/submissions/:id/reject", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    await Submission.findByIdAndDelete(req.params.id);
    await invalidateSubmitterListCaches(submission);
    await invalidateAdminDashboardStatsCache();
    return res.json({ message: "Submission rejected and deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/admin/platform/submissions/:id/reject:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.delete("/submissions/:id/delete", async (req, res) => {
  try {
    const submission = await Submission.findById(req.params.id);
    if (!submission) return res.status(404).json({ error: "Submission not found" });
    if (rejectIfNotPlatformSubmission(submission, res)) return;
    if (submission.status !== "approved") {
      return res.status(400).json({ error: "Only approved submissions can be deleted using this endpoint" });
    }
    await Submission.findByIdAndDelete(req.params.id);
    await invalidateSubmitterListCaches(submission);
    await invalidateAdminDashboardStatsCache();
    return res.json({ message: "Approved submission deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/admin/platform/submissions/:id/delete:", error?.message || error);
    return res.status(500).json({ error: "Server error" });
  }
});

router.post("/companies/:id/oa-questions/enhance-all", async (req, res) => {
  try {
    const out = await enhancePlatformCompanyQuestionsAll({
      companyId: req.params.id,
      contentField: "onlineQuestions",
    });
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] oa enhance-all:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Enhance all failed",
      code: error?.code || undefined,
    });
  }
});

router.put("/companies/:id/enhance-completion", async (req, res) => {
  try {
    const out = await updatePlatformEnhanceCompletion({
      companyId: req.params.id,
      scope: req.body?.scope,
      completion: req.body?.completion,
    });
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] enhance-completion:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Failed to save enhance completion",
      code: error?.code || undefined,
    });
  }
});

/**
 * Generate "About the Company" via free-tier LLM (Groq / OpenRouter free models).
 * Does not write to the database.
 */
router.post("/companies/generate-about", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const name = String(body.name || "").trim();
    if (!name) {
      return res.status(400).json({ error: "Company name is required." });
    }
    const categoryId = parseGeneralCompanyCategoryParam(body.categoryId);
    const categoryLabel =
      GENERAL_COMPANY_CATEGORIES.find((row) => row.id === categoryId)?.label || "";
    const about = await generateCompanyAboutText(name, categoryLabel);
    return res.json({ about });
  } catch (error) {
    const message = String(error?.message || "Failed to generate About the Company");
    const missingKey =
      message.includes("Missing GROQ_KEY_") ||
      message.includes("Missing GROQ_API_KEY") ||
      message.includes("OPENROUTER_API_KEY");
    const status = missingKey ? 503 : Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] generate-about:", message);
    }
    return res.status(status).json({
      error: missingKey
        ? "About generation is not configured (missing OPENROUTER_API_KEY or GROQ_KEY_ADMIN)."
        : message,
    });
  }
});

/**
 * Insert-only: append a new company to `companies` for /general.
 * Never updates existing company documents. No company_visits row.
 */
router.post("/companies", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const out = await createPlatformListedCompany(
      {
        name: body.name,
        categoryId: body.categoryId,
        about: body.about,
      },
      {
        name: req.user?.username || req.user?.name || "",
        email: req.user?.email || "",
      }
    );
    return res.status(201).json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] create company:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Failed to create company",
    });
  }
});

router.put("/companies/:id/verified", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const payload = {};
    if (typeof body.verified === "boolean") payload.verified = body.verified;
    if (Object.prototype.hasOwnProperty.call(body, "notes")) {
      payload.notes = body.notes;
    } else if (Object.prototype.hasOwnProperty.call(body, "verifiedNotes")) {
      payload.notes = body.verifiedNotes;
    }
    const out = await setCompanyVerified(req.params.id, payload);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] company verified:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Failed to update company verification",
    });
  }
});

router.post("/companies/:id/oa-questions", async (req, res) => {
  try {
    const out = await createPlatformQuestion(req.params.id, "onlineQuestions", req.body);
    return res.status(201).json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.put("/companies/:id/oa-questions/:index", async (req, res) => {
  try {
    const out = await updatePlatformQuestion(
      req.params.id,
      "onlineQuestions",
      req.params.index,
      req.body
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.post("/companies/:id/mcq-questions", async (req, res) => {
  try {
    const out = await createPlatformMcq(req.params.id, req.body);
    return res.status(201).json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.put("/companies/:id/mcq-questions/:index", async (req, res) => {
  try {
    const out = await updatePlatformMcq(req.params.id, req.params.index, req.body);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.delete("/companies/:id/mcq-questions/:index", async (req, res) => {
  try {
    const out = await deletePlatformMcq(req.params.id, req.params.index);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.post("/companies/:id/oa-questions/:index/enhance-field", async (req, res) => {
  try {
    const out = await enhancePlatformQuestionField({
      companyId: req.params.id,
      contentField: "onlineQuestions",
      index: req.params.index,
      field: req.body?.field,
    });
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] oa enhance-field:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Enhance failed",
      code: error?.code || undefined,
    });
  }
});

router.delete("/companies/:id/oa-questions/:index", async (req, res) => {
  try {
    const out = await deletePlatformQuestion(
      req.params.id,
      "onlineQuestions",
      req.params.index
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.get("/companies/:id/interview-questions/csv-template", async (_req, res) => {
  const header = PLATFORM_PREP_CSV_COLUMNS.join(",");
  const codingExample = [
    "SDE",
    "coding",
    "Implement LRU Cache",
    "Use a hashmap + doubly linked list for O(1) get/put.",
    "Keep most-recent nodes near the head; evict from the tail.",
    "unordered_map + list sketch in C++",
    "HashMap + LinkedList sketch in Java",
    "OrderedDict / dict+list sketch in Python",
  ]
    .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
    .join(",");
  const theoryExample = [
    "SDE",
    "non_coding",
    "Explain CAP theorem",
    "Consistency, Availability, Partition tolerance — pick two under partition.",
    "",
    "",
    "",
    "",
  ]
    .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
    .join(",");
  const body = `${header}\n${codingExample}\n${theoryExample}\n`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="company-prep-interview-questions-template.csv"'
  );
  return res.status(200).send(body);
});

router.post("/companies/:id/interview-questions/csv-preview", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(String(req.params.id || ""))) {
      return res.status(400).json({ error: "Invalid company id" });
    }

    const csvText =
      typeof req.body?.csvText === "string"
        ? req.body.csvText
        : typeof req.body?.csv === "string"
          ? req.body.csv
          : "";

    if (!csvText.trim()) {
      return res.status(400).json({
        error: 'Request body must include CSV text as { "csvText": "<file contents>" }.',
      });
    }

    const result = parsePlatformPrepCsvText(csvText);
    return res.status(200).json({
      companyId: String(req.params.id),
      ...result,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    const message = String(error?.message || error || "CSV preview failed.");
    if (status >= 500) {
      console.error("[platform-admin] prep csv preview:", message, error?.stack || "");
    }
    return res.status(status).json({ error: message || "CSV preview failed." });
  }
});

router.post("/companies/:id/interview-questions/csv-finalize", async (req, res) => {
  try {
    const result = await finalizePlatformPrepCsvImport({
      companyId: req.params.id,
      items: req.body?.items,
      reviewer: {
        name: req.user?.name || req.user?.username || "",
        email: req.user?.email || "",
      },
    });
    return res.status(201).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] prep csv finalize:", error?.message || error);
    }
    return res.status(status).json({ error: error?.message || "CSV finalize failed." });
  }
});

router.post("/companies/:id/interview-questions/fetch-quick-links", async (req, res) => {
  try {
    const result = await fetchQuickLinksForPrepRoles({
      companyId: req.params.id,
      roles: req.body?.roles,
      country: req.body?.country,
      maxPerRole: req.body?.maxPerRole,
    });
    return res.status(201).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] fetch quick links:", error?.message || error);
    }
    return res.status(status).json({ error: error?.message || "Quick links fetch failed." });
  }
});

router.post("/companies/:id/interview-questions/generate-role-summaries", async (req, res) => {
  try {
    const result = await generatePrepRoleLinksSummaries({
      companyId: req.params.id,
      roles: req.body?.roles,
    });
    return res.status(201).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] generate role summaries:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Role summary generation failed.",
      code: error?.code || undefined,
    });
  }
});

router.post("/companies/:id/interview-questions/enhance-all", async (req, res) => {
  try {
    const out = await enhancePlatformCompanyQuestionsAll({
      companyId: req.params.id,
      contentField: "interviewQuestions",
    });
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] interview enhance-all:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Enhance all failed",
      code: error?.code || undefined,
    });
  }
});

router.post("/companies/:id/interview-questions", async (req, res) => {
  try {
    const out = await createPlatformQuestion(req.params.id, "interviewQuestions", req.body);
    return res.status(201).json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.put("/companies/:id/interview-questions/:index", async (req, res) => {
  try {
    const out = await updatePlatformQuestion(
      req.params.id,
      "interviewQuestions",
      req.params.index,
      req.body
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.post("/companies/:id/interview-questions/:index/enhance-field", async (req, res) => {
  try {
    const out = await enhancePlatformQuestionField({
      companyId: req.params.id,
      contentField: "interviewQuestions",
      index: req.params.index,
      field: req.body?.field,
    });
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] interview enhance-field:", error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || "Enhance failed",
      code: error?.code || undefined,
    });
  }
});

router.delete("/companies/:id/interview-questions/:index", async (req, res) => {
  try {
    const out = await deletePlatformQuestion(
      req.params.id,
      "interviewQuestions",
      req.params.index
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.put("/companies/:id/interview-process/:index", async (req, res) => {
  try {
    const out = await updatePlatformExperience(
      req.params.id,
      "interviewExperiences",
      req.params.index,
      req.body
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.delete("/companies/:id/interview-process/:index", async (req, res) => {
  try {
    const out = await deletePlatformExperience(
      req.params.id,
      "interviewExperiences",
      req.params.index
    );
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.put("/companies/:id/must-do-topics/by-topic", async (req, res) => {
  try {
    const { currentTopic, topic } = req.body || {};
    const out = await updatePlatformMustDoByTopic(req.params.id, currentTopic, topic);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.delete("/companies/:id/must-do-topics/by-topic", async (req, res) => {
  try {
    const currentTopic = req.body?.currentTopic ?? req.query?.currentTopic;
    const out = await deletePlatformMustDoByTopic(req.params.id, currentTopic);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.get("/runtime-secrets", async (_req, res) => {
  try {
    const [keys, budgets] = await Promise.all([listRuntimeSecrets(), listLlmBudgets()]);
    return res.json({ keys, budgets });
  } catch (error) {
    console.error("[runtime-secrets] list failed", error?.message || "list_failed");
    return res.status(500).json({ error: "Keys could not be loaded." });
  }
});

router.put("/runtime-budgets/:id", async (req, res) => {
  try {
    const row = await setLlmBudget(req.params.id, req.body?.value);
    return res.json(row);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[runtime-budgets] update failed", error?.message || "update_failed");
    }
    return res.status(status).json({ error: error?.message || "Token budget could not be saved." });
  }
});

router.put("/runtime-secrets/:id", async (req, res) => {
  try {
    const row =
      req.body?.revert === true
        ? await clearRuntimeSecret(req.params.id)
        : await setRuntimeSecret(req.params.id, req.body?.value);
    return res.json(row);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[runtime-secrets] update failed", error?.message || "update_failed");
    }
    return res.status(status).json({ error: error?.message || "Key could not be saved." });
  }
});

router.delete("/companies/:id/research-sources", async (req, res) => {
  try {
    const url = req.body?.url ?? req.query?.url;
    const out = await deletePlatformResearchSourceByUrl(req.params.id, url);
    return res.json(out);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ error: error?.message || "Server error" });
  }
});

router.get("/colleges/:collegeId/features", async (req, res) => {
  try {
    const config = await getCollegeFeatureConfig(req.params.collegeId);
    return res.json({ success: true, ...config });
  } catch (error) {
    console.error("[platform-admin] get college features:", error?.message || error);
    return res.status(500).json({ error: "Failed to load college features" });
  }
});

router.put("/colleges/:collegeId/features", async (req, res) => {
  try {
    const config = await upsertCollegeFeatureConfig(req.params.collegeId, {
      selectedFeatures: req.body?.selectedFeatures,
      collegeName: req.body?.collegeName,
    });
    return res.json({ success: true, ...config });
  } catch (error) {
    if (error?.code === "INVALID_FEATURES") {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    console.error("[platform-admin] put college features:", error?.message || error);
    return res.status(500).json({ error: "Failed to save college features" });
  }
});

router.get("/test-emails", async (_req, res) => {
  try {
    const emails = await listTestEmails();
    return res.json({
      success: true,
      emails,
      durationOptions: TEST_EMAIL_DURATION_HOURS,
    });
  } catch (error) {
    console.error("[platform-admin] list test emails:", error?.message || error);
    return res.status(500).json({ error: "Failed to load test emails" });
  }
});

router.get("/login-domains", async (_req, res) => {
  try {
    const settings = await listGeneralLoginDomains();
    return res.json({ success: true, ...settings });
  } catch (error) {
    console.error("[platform-admin] list login domains:", error?.message || error);
    return res.status(500).json({ error: "Failed to load login domains" });
  }
});

router.post("/login-domains", async (req, res) => {
  try {
    const result = await addGeneralLoginDomain({
      domain: req.body?.domain,
      updatedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] add login domain:", error?.message || error);
    }
    return res.status(status).json({ error: error?.message || "Failed to add login domain" });
  }
});

router.delete("/login-domains", async (req, res) => {
  try {
    const result = await removeGeneralLoginDomain({
      domain: req.body?.domain || req.query?.domain,
      updatedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] remove login domain:", error?.message || error);
    }
    return res
      .status(status)
      .json({ error: error?.message || "Failed to remove login domain" });
  }
});

router.get("/login-domains/whitelist-requests", async (req, res) => {
  try {
    const summary = await listGeneralWhitelistRequests({ status: req.query?.status });
    return res.json({ success: true, ...summary });
  } catch (error) {
    console.error(
      "[platform-admin] list whitelist requests:",
      error?.message || error
    );
    return res.status(500).json({ error: "Failed to load whitelist requests" });
  }
});

router.post("/login-domains/whitelist-requests/:id/approve", async (req, res) => {
  try {
    const result = await approveGeneralWhitelistRequest({
      requestId: req.params.id,
      approvedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error(
        "[platform-admin] approve whitelist request:",
        error?.message || error
      );
    }
    return res
      .status(status)
      .json({ error: error?.message || "Failed to approve whitelist request" });
  }
});

router.post("/login-domains/whitelist-requests/:id/dismiss", async (req, res) => {
  try {
    const result = await dismissGeneralWhitelistRequest({
      requestId: req.params.id,
      dismissedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error(
        "[platform-admin] dismiss whitelist request:",
        error?.message || error
      );
    }
    return res
      .status(status)
      .json({ error: error?.message || "Failed to dismiss whitelist request" });
  }
});

router.post("/login-domains/allowed-emails", async (req, res) => {
  try {
    const result = await addGeneralAllowedEmail({
      email: req.body?.email,
      updatedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error(
        "[platform-admin] add allowed email:",
        error?.message || error
      );
    }
    return res
      .status(status)
      .json({ error: error?.message || "Failed to whitelist email" });
  }
});

router.delete("/login-domains/allowed-emails", async (req, res) => {
  try {
    const result = await removeGeneralAllowedEmail({
      email: req.body?.email || req.query?.email,
      updatedBy: req.user?.email,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error(
        "[platform-admin] remove allowed email:",
        error?.message || error
      );
    }
    return res
      .status(status)
      .json({ error: error?.message || "Failed to remove allowed email" });
  }
});

router.put("/test-emails", async (req, res) => {
  try {
    const email = await setTestEmail({
      email: req.body?.email,
      durationHours: req.body?.durationHours,
      createdBy: req.user?.email,
    });
    return res.json({ success: true, email });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] set test email:", error?.message || error);
    }
    return res.status(status).json({ error: error?.message || "Failed to save test email" });
  }
});

router.delete("/test-emails", async (req, res) => {
  try {
    const email = await revokeTestEmail(req.body?.email || req.query?.email);
    return res.json({ success: true, email });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[platform-admin] revoke test email:", error?.message || error);
    }
    return res.status(status).json({ error: error?.message || "Failed to revoke test email" });
  }
});

/** Internal DPDP checklist for mail-based account deletion requests. */
router.get("/users/delete-account/checklist", (_req, res) => {
  return res.json({ success: true, checklist: ACCOUNT_DELETE_CHECKLIST });
});

/**
 * Fulfill a general-platform account deletion (ops).
 * Body: { email?, userId?, dryRun? }
 */
router.post("/users/delete-account", async (req, res) => {
  try {
    const result = await deleteGeneralUserAccount({
      email: req.body?.email,
      userId: req.body?.userId,
      dryRun: req.body?.dryRun === true,
    });
    if (!result.ok) {
      const status = result.reason === "not_found" ? 404 : 400;
      return res.status(status).json(result);
    }
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error("[platform-admin] delete account:", error?.message || error);
    return res.status(500).json({ error: error?.message || "Failed to delete account" });
  }
});

export default router;
