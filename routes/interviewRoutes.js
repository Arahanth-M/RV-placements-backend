import express from "express";
import mongoose from "mongoose";
import CompanyStatic from "../models/CompanyStatic.js";
import InterviewQuestion from "../models/InterviewQuestion.js";
import {
  getInterviewMergedCompanyPayload,
  listInterviewVisitSlotsForCompany,
  normalizePlacementVisitYear,
  normalizeVisitKeyParts,
} from "../services/companyService.js";
import { getCompanyPlatformDetailById } from "../services/companyPlatformDetailService.js";
import {
  startBehavioralCoachPractice,
  resumeBehavioralCoachAttempt,
  evaluateBehavioralCoachPractice,
  getBehavioralCoachAnalytics,
  deleteBehavioralCoachAttemptForUser,
} from "../services/behavioralCoachService.js";
import {
  createPeerSession,
  listOpenPeerSessions,
  listMyPeerSessions,
  requestJoinPeerSession,
  acceptJoinRequest,
  rejectJoinRequest,
  cancelJoinRequest,
  cancelPeerSession,
  leavePeerSession,
  getPeerSession,
  findPeerSessionByInviteCode,
  SESSION_TYPES as PEER_SESSION_TYPES,
} from "../services/peerSessionService.js";

const parseMergePlacementByType = (raw) =>
  raw === true || raw === "true" || raw === "1" || raw === 1;
import authJWT from "../middleware/authJWT.js";
import { recordDauActivitySafe } from "../services/dau/recordDauActivity.js";
import checkBetaAccess from "../middleware/checkBetaAccess.js";
import authorize from "../middleware/authorize.js";
import validateRequest from "../middleware/validateRequest.js";
import {
  interviewStartSchema,
  interviewSubmitAnswerSchema,
  interviewMoveRoundSchema,
  interviewRunPreviewSchema,
  interviewSlotBookSchema,
  interviewSlotRescheduleSchema,
  interviewSlotStatusSchema,
  behavioralCoachStartSchema,
  behavioralCoachEvaluateSchema,
  behavioralCoachResumeSchema,
  peerSessionCreateSchema,
  peerSessionJoinSchema,
  peerSessionRequestActionSchema,
} from "../validations/interview.validation.js";
import {
  createSession,
  getSession,
  getSessionLean,
  getInProgressSession,
  getInterviewStartEligibility,
  getUserSessionSummariesPaginated,
  getUserSessionDetail,
  getUserInterviewAnalytics,
  deleteUserPlatformInterviewAnalytics,
  deleteUserInterviewSessionForUser,
  updateSession,
  abandonInProgressSession,
  resumeAbandonedSession,
  startRound,
  resolveInterviewCompanyName,
  resolveInterviewMergedCompanyForSession,
  collectTopicsForCompletedCodingRound,
} from "../services/interviewSessionService.js";
import {
  clampQuestionCountForRound,
  generateInterviewPlanFromCustomRounds,
} from "../services/interviewEngine.js";
import { listFocusOptionsForMock } from "../services/interviewRoundSubtopicsService.js";
import {
  INTERVIEW_DIFFICULTIES,
  PLATFORM_FRESHER_ROLES,
  PLATFORM_INTERVIEW_ROUND_TYPES,
} from "../config/interviewCatalog.js";
import { classifyGeneralCompanyCategory } from "../utils/generalCompanyCategory.js";
import { interviewQueue } from "../services/queues/interviewQueue.js";
import { EVALUATE_ANSWER } from "../services/queues/jobTypes.js";
import { buildInterviewTips } from "../utils/interviewTips.js";
import { dedupeTestCases } from "../utils/dedupeTestCases.js";
import {
  mirrorLegacyAttemptsIntoSlot,
  normalizedQuestionAttempts,
  isQuestionRetryPendingSlot,
} from "../utils/interviewQuestionAttempts.js";
import {
  buildQuestionDisplayFromSlot,
  mergeQuestionDisplayPreferSlot,
  slotNeedsBankQuestionLookup,
} from "../utils/interviewQuestionSlotSnapshot.js";
import { buildClientMcqPayload } from "../utils/normalizeMcqBankDoc.js";
import { INTERVIEW_STATES, assertValidTransition } from "../services/interviewStateMachine.js";
import {
  getCachedInterviewSummaries,
  setCachedInterviewSummaries,
  invalidateInterviewSummaries,
  getCachedInterviewDetail,
  setCachedInterviewDetail,
  invalidateInterviewDetail,
  invalidateInterviewAnalytics,
  markInterviewProcessing,
  isInterviewProcessing,
  clearInterviewProcessing,
} from "../services/interviewCache.js";
import { executeCode, normalizeExecutionLanguage } from "../services/codeExecution/executeCode.js";
import { buildHiddenTestResultsForClient } from "../services/codeExecution/executionUtils.js";
import {
  INTERVIEW_LIMIT_REASON,
  isInterviewWeeklyLimitEnabled,
} from "../config/interviewLimits.js";
import {
  evaluateBehavioralCoachAccess,
  evaluateCompanyCardAccess,
  evaluateMockAccess,
  evaluatePeerSessionAccess,
  evaluateTestEmailOnceFeature,
  getGeneralAccessSnapshot,
  createPaywallError,
  isBillingAdmin,
  markFreeBehavioralConsumed,
  markFreeMockConsumed,
  paywallPayload,
} from "../services/billing/accessService.js";
import { TEST_EMAIL_LIMIT_CODE } from "../services/testEmailService.js";
import { FEATURE_CONSENT_IDS } from "../config/featureConsents.js";
import { hasFeatureConsent } from "../services/featureConsentService.js";
import {
  BEHAVIORAL_HOURLY_LIMIT_CODE,
  MONTHLY_QUOTA_CODE,
  PAYWALL_CODE,
  PAYWALL_FEATURES,
  PLAN_IDS,
} from "../config/billingPlans.js";
import {
  getInterviewLimitRequestStatus,
  resolveInterviewWeeklyLimitMax,
  submitInterviewLimitRequest,
} from "../services/interviewLimitRequestService.js";
import {
  assertDsaSlotBookingForStart,
  bookSlot,
  cancelBooking,
  getSlotAvailability,
  getSlotBookingStatus,
  listUserBookings,
  rescheduleBooking,
} from "../services/interviewSlotBookingService.js";

const router = express.Router();
router.use(authJWT);
router.use(checkBetaAccess);
router.use(authorize(["student", "admin", "spc"]));

const getAuthenticatedUserId = (req) => String(req.user?.userId || "").trim();
const isSessionOwner = (session, userId) => String(session?.userId || "") === userId;

const getAuthenticatedUserRole = (req) =>
  req.user?.role || (req.user?.isAdminSession ? "admin" : "student");

const isInterviewLimitBypassRole = (req) => {
  if (req.user?.isAdminSession === true) return true;
  return getAuthenticatedUserRole(req) === "admin";
};

const resolveInterviewLimitOptions = async (req) => {
  const userId = getAuthenticatedUserId(req);
  const email = req.user?.email;
  if (!isInterviewWeeklyLimitEnabled() || isInterviewLimitBypassRole(req)) {
    return { bypassLimit: true };
  }
  const weeklyMax = await resolveInterviewWeeklyLimitMax({ userId, email });
  return {
    bypassLimit: false,
    weeklyMax,
  };
};

/** DSA rounds never show or plan more than two questions (legacy sessions may still store a higher count). */
const isDsaInterviewRoundType = (t) => String(t || "").trim().toUpperCase() === "DSA";

const visibleTestCasesFromDoc = (testCases) =>
  dedupeTestCases(Array.isArray(testCases) ? testCases : [])
    .filter((testcase) => testcase?.isHidden !== true)
    .map((testcase) => ({
      input: testcase?.input ?? null,
      expectedOutput: testcase?.expectedOutput ?? null,
      weight: Number(testcase?.weight) || 1,
    }));

const toClientStatus = (state, abandonedAt = null) => {
  if (state === INTERVIEW_STATES.INTERVIEW_COMPLETE) return "completed";
  if (abandonedAt) return "abandoned";
  return "in_progress";
};

const toClientInterviewStatus = (state) =>
  state === INTERVIEW_STATES.INTERVIEW_COMPLETE ? "COMPLETED" : "IN_PROGRESS";

const isPlatformSession = (session) =>
  String(session?.contentScope || "").trim().toLowerCase() === "platform";

const toRelevanceLabel = (value) => {
  if (value == null || value === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return numeric >= 0.62 ? "relevant" : "irrelevant";
};

/** Bank `complexity: { time, space }` → safe client payload or null. */
const extractQuestionComplexityForClient = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const time = raw.time != null ? String(raw.time).trim() : "";
  const space = raw.space != null ? String(raw.space).trim() : "";
  if (!time && !space) return null;
  return {
    ...(time ? { time } : {}),
    ...(space ? { space } : {}),
  };
};

const buildLastCodeExecutionSummary = (evaluationTrace) => {
  const ex = evaluationTrace?.execution;
  if (!ex || typeof ex !== "object") return null;
  const totalCount = Number(ex.totalCount);
  if (!Number.isFinite(totalCount) || totalCount < 0) return null;
  const hiddenTotalCount = Number(ex.hiddenTotalCount) || 0;
  const hiddenPassedCount = Number(ex.hiddenPassedCount) || 0;
  return {
    status: String(ex.status || ""),
    totalCount,
    passedCount: Number(ex.passedCount) || 0,
    failedCount: Number(ex.failedCount) || 0,
    visibleTotalCount: Number(ex.visibleTotalCount) || 0,
    visiblePassedCount: Number(ex.visiblePassedCount) || 0,
    hiddenTotalCount,
    hiddenPassedCount,
    hiddenTestResults: buildHiddenTestResultsForClient({
      ...ex,
      hiddenTotalCount,
      hiddenPassedCount,
    }),
    failedTests: Array.isArray(ex.failedTests)
      ? ex.failedTests
          .filter((row) => row && typeof row === "object")
          .map((row, idx) => ({
            caseNumber: Number(row.caseNumber) > 0 ? Number(row.caseNumber) : idx + 1,
            passed: false,
            input: row.input ?? null,
            expectedOutput: row.expectedOutput ?? null,
            actualOutput: row.actualOutput ?? null,
            error: typeof row.error === "string" ? row.error : "",
          }))
      : [],
    userDebugOutput: typeof ex.userDebugOutput === "string" ? ex.userDebugOutput : "",
  };
};

const buildLastMcqFeedback = (prevQuestion) => {
  if (!prevQuestion || typeof prevQuestion !== "object") return null;
  const trace = prevQuestion.evaluationTrace;
  const isMcq =
    trace?.questionType === "mcq" ||
    trace?.expectedAnswerMode === "mcq" ||
    Boolean(trace?.mcq);
  if (!isMcq) return null;

  const mcq = trace?.mcq && typeof trace.mcq === "object" ? trace.mcq : {};
  const selectedOptionId = toSafeString(prevQuestion.answer || mcq.selectedOptionId).toUpperCase();
  const correctOptionId = toSafeString(mcq.correctOptionId).toUpperCase();
  if (!selectedOptionId && !correctOptionId) return null;

  return {
    selectedOptionId: selectedOptionId || null,
    correctOptionId: correctOptionId || null,
    selectedOptionText: toSafeString(mcq.selectedOptionText),
    correctOptionText: toSafeString(mcq.correctOptionText),
    reason: toSafeString(mcq.reason),
    explanation: toSafeString(mcq.explanation),
    verdict: toSafeString(trace?.verdict) || null,
  };
};

const resolveSupportedCodingLanguages = (
  questionSlot,
  evaluationStrategyFallback = "",
  dsaMetadataFallback = null
) => {
  const fromSlot = questionSlot?.supportedCodingLanguages;
  const fromMeta = dsaMetadataFallback?.supportedLanguages;
  const rawSlot = Array.isArray(fromSlot) && fromSlot.length > 0 ? fromSlot : null;
  const rawMeta = Array.isArray(fromMeta) && fromMeta.length > 0 ? fromMeta : null;
  const raw = rawSlot || rawMeta;
  const isCodeExec = String(evaluationStrategyFallback || "").toLowerCase() === "code_execution";

  if (Array.isArray(raw) && raw.length > 0) {
    const s = new Set();
    for (const item of raw) {
      const v = normalizeExecutionLanguage(String(item || ""));
      if (v === "python" || v === "cpp" || v === "java") s.add(v);
    }
    let out = [...s];
    if (out.length === 0 && isCodeExec) {
      return ["python", "cpp", "java"];
    }
    if (isCodeExec) {
      if (!out.includes("python")) out.unshift("python");
      if (!out.includes("cpp")) out.push("cpp");
      if (!out.includes("java")) out.push("java");
    }
    return out.length > 0 ? out : ["python"];
  }
  if (isCodeExec) {
    return ["python", "cpp", "java"];
  }
  return ["python"];
};

/** 0-based index into `session.rounds`; `currentRound` (1-based) is the source of truth. */
function roundIndexFromCurrentRound(session) {
  const rounds = Array.isArray(session.rounds) ? session.rounds : [];
  const currentRoundNumber = Number(session.currentRound) || 1;
  return Math.max(0, Math.min(rounds.length - 1, currentRoundNumber - 1));
}

const buildSessionSummaryPayload = async (session, companyNameCache, continueOptions = {}) => {
  const companyName = await resolveInterviewCompanyName(session, companyNameCache);
  const incomplete = session.state !== INTERVIEW_STATES.INTERVIEW_COMPLETE;
  const abandoned = Boolean(session.abandonedAt) || incomplete;
  const platform = isPlatformSession(session);
  const canContinue = abandoned
    ? platform
      ? Boolean(continueOptions.unlimitedMocks || continueOptions.isAdmin)
      : true
    : false;
  return {
    _id: session._id,
    userId: session.userId,
    companyId: session.companyId?._id || session.companyId || null,
    companyName,
    companyType: session.companyId?.type || session.companyType || "",
    role: session.role || "",
    currentRound: session.currentRound || "",
    currentQuestionIndex: session.currentQuestionIndex || 0,
    roundStatus: session.roundStatus || "IN_PROGRESS",
    interviewStatus: toClientInterviewStatus(session.state),
    roundsPlan: session.roundsPlan || [],
    roundsDetails: session.roundsDetails || [],
    totalRounds: session.totalRounds || 0,
    currentRoundIndex: roundIndexFromCurrentRound(session),
    difficultyLevel: session.difficultyLevel || "",
    currentQuestion: session.currentQuestion || null,
    status: toClientStatus(session.state, session.abandonedAt),
    state: session.state || INTERVIEW_STATES.PREVIEW,
    contentScope: session.contentScope || "",
    abandonedAt: session.abandonedAt || null,
    canContinue,
    continueRequiresUpgrade: abandoned && platform && !canContinue,
    finalScore:
      typeof session?.finalReport?.overallScore === "number"
        ? session.finalReport.overallScore
        : null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
};

const buildSessionDetailPayload = async (session, companyNameCache, continueOptions = {}) => {
  const companyName = await resolveInterviewCompanyName(session, companyNameCache);
  const incomplete = session.state !== INTERVIEW_STATES.INTERVIEW_COMPLETE;
  const abandoned = Boolean(session.abandonedAt) || incomplete;
  const platform = isPlatformSession(session);
  const canContinue = abandoned
    ? platform
      ? Boolean(continueOptions.unlimitedMocks || continueOptions.isAdmin)
      : true
    : false;
  return {
    _id: session._id,
    userId: session.userId,
    companyId: session.companyId?._id || session.companyId || null,
    companyName,
    companyType: session.companyId?.type || session.companyType || "",
    role: session.role || "",
    history: session.history || [],
    currentRound: session.currentRound || "",
    currentQuestionIndex: session.currentQuestionIndex || 0,
    roundStatus: session.roundStatus || "IN_PROGRESS",
    interviewStatus: toClientInterviewStatus(session.state),
    rounds: session.rounds || [],
    roundsPlan: session.roundsPlan || [],
    roundsDetails: session.roundsDetails || [],
    totalRounds: session.totalRounds || 0,
    currentRoundIndex: roundIndexFromCurrentRound(session),
    difficultyLevel: session.difficultyLevel || "",
    currentQuestion: session.currentQuestion || null,
    status: toClientStatus(session.state, session.abandonedAt),
    state: session.state || INTERVIEW_STATES.PREVIEW,
    contentScope: session.contentScope || "",
    abandonedAt: session.abandonedAt || null,
    canContinue,
    continueRequiresUpgrade: abandoned && platform && !canContinue,
    finalReport: session.finalReport || null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
};

const clampPage = (value) => Math.max(1, Number(value) || 1);
const clampLimit = (value) => Math.min(50, Math.max(1, Number(value) || 10));
const latencyWindows = {
  sessions: [],
  sessionDetail: [],
};
const previewCooldownBySessionUser = new Map();
const PREVIEW_COOLDOWN_MS = 2000;
const PREVIEW_QUESTION_LOOKUP_CANDIDATE_LIMIT = 2000;

const toSafeString = (value, fallback = "") =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

const escapeRegex = (value = "") => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeQuestionForLookup = (value) =>
  toSafeString(value)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .trim();

const buildPreviewLookupLogContext = ({
  route,
  sessionId,
  currentRoundIndex,
  currentQuestionIndex,
  roundType,
  slotQuestionId,
  slotQuestionText,
  rootQuestionText,
  resolvedQuestionId,
  resolvedQuestionText,
  strategy,
  visibleCount,
  totalTestCases,
  hasSqlMetadata,
  displaySource,
}) => ({
  route,
  sessionId: toSafeString(sessionId),
  currentRoundIndex: Number(currentRoundIndex) || 0,
  currentQuestionIndex: Number(currentQuestionIndex) || 0,
  roundType: toSafeString(roundType),
  strategy: toSafeString(strategy),
  slotQuestionId: toSafeString(slotQuestionId),
  slotQuestionTextLen: toSafeString(slotQuestionText).length,
  rootQuestionTextLen: toSafeString(rootQuestionText).length,
  resolvedQuestionId: toSafeString(resolvedQuestionId),
  displaySource: toSafeString(displaySource),
  resolvedQuestionTextLen: toSafeString(resolvedQuestionText).length,
  totalTestCases: Number(totalTestCases) || 0,
  visibleCount: Number(visibleCount) || 0,
  hasSqlMetadata: hasSqlMetadata === true,
});

const buildLooseQuestionRegex = (questionText) => {
  const normalized = normalizeQuestionForLookup(questionText);
  if (!normalized) return null;
  const tokens = normalized.split(" ").filter(Boolean).slice(0, 8);
  if (tokens.length === 0) return null;
  const escaped = tokens.map((token) => escapeRegex(token));
  return escaped.join(".*");
};

const classifyRoundForLookup = (roundType) => {
  const safe = toSafeString(roundType).toLowerCase();
  if (!safe) return null;
  if (
    safe.includes("sql") ||
    safe.includes("database") ||
    safe.includes("dbms")
  ) {
    return "sql";
  }
  if (
    safe.includes("dsa") ||
    safe.includes("coding") ||
    safe.includes("algorithm") ||
    safe.includes("data structure")
  ) {
    return "dsa";
  }
  return null;
};

async function resolveInterviewQuestionDoc({
  questionId = "",
  questionText = "",
  roundType = "",
  includeFullDoc = false,
}) {
  const safeQuestionId = toSafeString(questionId);
  const safeQuestionText = toSafeString(questionText);
  const projection = includeFullDoc
    ? ""
    : "questionId url testCases sqlMetadata dsaMetadata topics subtopics companyTags complexity";
  const applyProjection = (query) => (projection ? query.select(projection) : query);

  if (safeQuestionId) {
    const byId = await applyProjection(InterviewQuestion.findOne({ questionId: safeQuestionId })).lean();
    if (byId) return byId;
  }

  if (safeQuestionText) {
    const byExact = await applyProjection(
      InterviewQuestion.findOne({ question: safeQuestionText })
    ).lean();
    if (byExact) return byExact;

    const byCaseInsensitiveExact = await applyProjection(
      InterviewQuestion.findOne({
        question: { $regex: `^${escapeRegex(safeQuestionText)}$`, $options: "i" },
      })
    ).lean();
    if (byCaseInsensitiveExact) return byCaseInsensitiveExact;

    const looseRegex = buildLooseQuestionRegex(safeQuestionText);
    if (looseRegex) {
      const family = classifyRoundForLookup(roundType);
      const familyFilter =
        family === "sql"
          ? { roundType: { $regex: "(sql|database|dbms)", $options: "i" } }
          : family === "dsa"
          ? { roundType: { $regex: "(dsa|coding|algorithm|data\\s*structure)", $options: "i" } }
          : {};
      const byLooseRegex = await applyProjection(
        InterviewQuestion.findOne({
          ...familyFilter,
          question: { $regex: looseRegex, $options: "i" },
        })
      ).lean();
      if (byLooseRegex) return byLooseRegex;
    }
  }

  const normalizedTarget = normalizeQuestionForLookup(safeQuestionText);
  if (!normalizedTarget) return null;

  const family = classifyRoundForLookup(roundType);
  const familyFilter =
    family === "sql"
      ? { roundType: { $regex: "(sql|database|dbms)", $options: "i" } }
      : family === "dsa"
      ? { roundType: { $regex: "(dsa|coding|algorithm|data\\s*structure)", $options: "i" } }
      : {};

  const candidateDocs = await InterviewQuestion.find(familyFilter)
    .select(
      includeFullDoc ? "" : "question url testCases sqlMetadata dsaMetadata topics subtopics companyTags complexity"
    )
    .limit(PREVIEW_QUESTION_LOOKUP_CANDIDATE_LIMIT)
    .lean();

  const fallbackMatch = candidateDocs.find(
    (doc) => normalizeQuestionForLookup(doc?.question) === normalizedTarget
  );
  if (fallbackMatch) {
    console.log("[previewQuestionLookup] matched by normalized text", {
      includeFullDoc,
      hasQuestionId: Boolean(safeQuestionId),
      roundType: toSafeString(roundType),
      matchedQuestion: toSafeString(fallbackMatch?.question).slice(0, 120),
      visibleCount: Array.isArray(fallbackMatch?.testCases)
        ? fallbackMatch.testCases.filter((t) => t?.isHidden !== true).length
        : 0,
    });
  }
  return fallbackMatch || null;
}

/**
 * Prefer question display metadata snapshotted on the session slot; query the bank only when needed.
 */
async function resolveQuestionDisplayDoc({
  slot,
  questionId = "",
  questionText = "",
  roundType = "",
  includeFullDoc = false,
}) {
  const slotDisplay = buildQuestionDisplayFromSlot(slot);
  if (!slotNeedsBankQuestionLookup(slot, roundType)) {
    return { doc: slotDisplay, source: "session_snapshot" };
  }

  const bankDoc = await resolveInterviewQuestionDoc({
    questionId: questionId || slotDisplay?.questionId || "",
    questionText: questionText || slotDisplay?.question || "",
    roundType,
    includeFullDoc,
  });

  if (!bankDoc) {
    return { doc: slotDisplay, source: "session_snapshot_partial" };
  }

  return {
    doc: mergeQuestionDisplayPreferSlot(slotDisplay, bankDoc),
    source: "bank",
  };
}

function recordLatencyMetric(metricName, durationMs) {
  const window = latencyWindows[metricName];
  if (!window) return;
  window.push(Number(durationMs) || 0);
  if (window.length > 200) window.shift();
  if (window.length % 25 !== 0) return;
  const sorted = [...window].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1));
  const p95 = sorted[index];
  console.info(`[interview-metrics] ${metricName}`, {
    samples: sorted.length,
    p95Ms: p95,
    latestMs: Number(durationMs) || 0,
  });
}

async function invalidateSessionAndSummaryCaches(userId, sessionId) {
  await Promise.all([
    invalidateInterviewDetail(sessionId),
    invalidateInterviewSummaries(userId),
    invalidateInterviewAnalytics(userId),
  ]);
}

function resolveActiveQuestionContext(session) {
  const rounds = Array.isArray(session?.rounds) ? session.rounds : [];
  const currentRoundNumber = Number(session?.currentRound) || 1;
  const currentRoundIndex = Math.max(0, Math.min(rounds.length - 1, currentRoundNumber - 1));
  const currentQuestionIndex = Number(session?.currentQuestionIndex) || 0;
  const currentRoundDoc = rounds[currentRoundIndex];
  const questionSlot = currentRoundDoc?.questions?.[currentQuestionIndex] || null;
  return { rounds, currentRoundIndex, currentQuestionIndex, currentRoundDoc, questionSlot };
}

router.get("/visit-options/:companyId", async (req, res) => {
  try {
    const { companyId } = req.params;
    if (!companyId || !mongoose.isValidObjectId(String(companyId))) {
      return res.status(400).json({ error: "Valid companyId is required" });
    }
    const exists = await CompanyStatic.findById(companyId).select("_id").lean();
    if (!exists) {
      return res.status(404).json({ error: "Company not found" });
    }
    const { slots } = await listInterviewVisitSlotsForCompany(companyId);
    return res.json({ slots });
  } catch (error) {
    console.error("❌ Error listing interview visit options:", error.message);
    return res.status(500).json({ error: "Failed to list placement slots" });
  }
});

router.get("/eligibility", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const platformScope =
      String(req.query?.contentScope || req.query?.scope || "")
        .trim()
        .toLowerCase() === "platform";

    if (platformScope) {
      const companyId = String(req.query?.companyId || "").trim();
      if (companyId) {
        const access = await evaluateMockAccess({
          userId,
          companyId,
          user: req.user,
        });
        if (!access.mockAllowed) {
          const monthly = access.error?.code === MONTHLY_QUOTA_CODE;
          const body = monthly
            ? {
                error: access.error.message,
                feature: access.error.feature,
              }
            : paywallPayload(access.error);
          return res.json({
            canStart: false,
            reason: monthly ? MONTHLY_QUOTA_CODE : PAYWALL_CODE,
            message: body.error,
            completedCount: access.snapshot?.mockStarts || 0,
            freeMockRemaining: access.snapshot?.freeMockRemaining ?? 0,
            freeMockConsumed: access.snapshot?.freeMockConsumed === true,
            unlimitedMocks: access.snapshot?.unlimitedMocks === true,
            paidMocksMonthlyRemaining: access.snapshot?.paidMocksMonthlyRemaining ?? null,
            paidMocksMonthlyLimit: access.snapshot?.paidMocksMonthlyLimit ?? null,
            ...body,
            limitRequest: { status: "none" },
          });
        }
        return res.json({
          canStart: true,
          reason: null,
          message: "",
          completedCount: access.snapshot?.mockStarts || 0,
          nextAvailableAt: null,
          lastCompletedAt: null,
          freeMockRemaining: access.snapshot?.freeMockRemaining ?? 0,
          freeMockConsumed: access.snapshot?.freeMockConsumed === true,
          unlimitedMocks: access.snapshot?.unlimitedMocks === true,
          paidMocksMonthlyRemaining: access.snapshot?.paidMocksMonthlyRemaining ?? null,
          paidMocksMonthlyLimit: access.snapshot?.paidMocksMonthlyLimit ?? null,
          limitRequest: { status: "none" },
        });
      }
      const snapshot = await getGeneralAccessSnapshot(userId, new Date(), req.user);
      const paidMocksOpen =
        snapshot.unlimitedMocks && Number(snapshot.paidMocksMonthlyRemaining) > 0;
      const paidMocksExhausted =
        snapshot.unlimitedMocks && Number(snapshot.paidMocksMonthlyRemaining) <= 0;
      const canStart =
        paidMocksOpen ||
        snapshot.freeMockRemaining > 0 ||
        (!snapshot.isTestEmail &&
          !snapshot.unlimitedMocks &&
          snapshot.freeMockConsumed !== true);
      return res.json({
        canStart,
        reason: canStart
          ? null
          : paidMocksExhausted
            ? MONTHLY_QUOTA_CODE
            : PAYWALL_CODE,
        message: canStart
          ? ""
          : paidMocksExhausted
            ? `AI mock limit reached (${snapshot.paidMocksMonthlyLimit || 10} every ${snapshot.paidQuotaWindowDays || 30} days from purchase). Try again when your next window starts.`
            : snapshot.isTestEmail
              ? "This test email includes one AI mock interview, and that interview has already been used."
              : "Your free AI mock interview has been used. Unlock AI mocks (up to 10 every 30 days) to continue.",
        completedCount: snapshot.mockStarts,
        nextAvailableAt: null,
        lastCompletedAt: null,
        freeMockRemaining: snapshot.freeMockRemaining,
        freeMockConsumed: snapshot.freeMockConsumed === true,
        unlimitedMocks: snapshot.unlimitedMocks,
        paidMocksMonthlyRemaining: snapshot.paidMocksMonthlyRemaining ?? null,
        paidMocksMonthlyLimit: snapshot.paidMocksMonthlyLimit ?? null,
        limitRequest: { status: "none" },
      });
    }

    const limitOptions = await resolveInterviewLimitOptions(req);
    const eligibility = await getInterviewStartEligibility(userId, limitOptions);
    const limitRequest = await getInterviewLimitRequestStatus(userId);

    return res.json({ ...eligibility, limitRequest });
  } catch (error) {
    console.error("❌ Error fetching interview eligibility:", error.message);
    return res.status(500).json({ error: "Failed to fetch interview eligibility" });
  }
});

router.get("/limit-request/status", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const status = await getInterviewLimitRequestStatus(userId);
    return res.json(status);
  } catch (error) {
    console.error("❌ Error fetching interview limit request status:", error.message);
    return res.status(500).json({ error: "Failed to fetch request status" });
  }
});

router.post("/limit-request", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const result = await submitInterviewLimitRequest(userId, req.user);
    if (!result.ok) {
      if (result.reason === "not_limited") {
        return res.status(400).json({ error: result.message || "Interview limit not reached." });
      }
      if (result.reason === "already_requested") {
        return res.status(409).json({
          error: "You already have a pending request.",
          status: result.status,
        });
      }
      return res.status(400).json({ error: "Could not submit request." });
    }

    return res.status(201).json({
      ok: true,
      status: result.status,
      message:
        "Your request was sent to the admin team. You can take another interview after they approve it, or when your weekly limit resets.",
    });
  } catch (error) {
    console.error("❌ Error submitting interview limit request:", error.message);
    return res.status(500).json({ error: "Failed to submit request" });
  }
});

router.get("/focus-options", async (req, res) => {
  try {
    const roundType = String(req.query?.roundType || "").trim();
    if (!roundType || !PLATFORM_INTERVIEW_ROUND_TYPES.includes(roundType)) {
      return res.status(400).json({ error: "Select a valid round type." });
    }

    const difficultyRaw = String(req.query?.difficulty || "medium").trim().toLowerCase();
    const difficulty = INTERVIEW_DIFFICULTIES.includes(difficultyRaw) ? difficultyRaw : "medium";
    const platform =
      String(req.query?.contentScope || req.query?.scope || "")
        .trim()
        .toLowerCase() === "platform";
    const role = String(req.query?.role || "").trim();
    if (platform && role && !PLATFORM_FRESHER_ROLES.includes(role)) {
      return res.status(400).json({ error: "Select a valid fresher role." });
    }

    let companyName = String(req.query?.companyName || "").trim();
    let companyCategoryId = "";
    const companyId = String(req.query?.companyId || "").trim();
    if (companyId && mongoose.isValidObjectId(companyId)) {
      const row = await CompanyStatic.findById(companyId).select("name business_model").lean();
      if (!companyName) companyName = String(row?.name || "").trim();
      if (platform) {
        companyCategoryId = classifyGeneralCompanyCategory(row?.business_model);
      }
    }

    const payload = await listFocusOptionsForMock({
      roundType,
      role: platform ? role : "",
      company: companyName,
      companyCategoryId: platform ? companyCategoryId : "",
      difficulty,
      platform,
    });

    return res.json(payload);
  } catch (error) {
    console.error("[interview] focus-options:", error?.message || error);
    return res.status(500).json({ error: "Could not load subtopic options." });
  }
});

router.post("/start-interview", validateRequest(interviewStartSchema), async (req, res) => {
  try {
    const {
      companyId,
      placementVisitType,
      placementCluster,
      placementYear: placementYearRaw,
      mergePlacementByType: mergePlacementByTypeRaw,
      contentScope: rawContentScope,
      role,
      interviewDifficulty,
      customRounds = [],
    } = req.body;
    const userId = getAuthenticatedUserId(req);

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!companyId) {
      return res.status(400).json({
        error: "companyId is required",
      });
    }

    const contentScope =
      String(rawContentScope || "").trim().toLowerCase() === "platform"
        ? "platform"
        : undefined;
    const roundsForPlan =
      contentScope === "platform"
        ? customRounds.map((round) => ({
            ...round,
            difficulty: interviewDifficulty,
          }))
        : customRounds;

    if (contentScope === "platform") {
      const consented = await hasFeatureConsent(
        req.user?._id,
        FEATURE_CONSENT_IDS.AI_INTERVIEW
      );
      if (!consented) {
        return res.status(403).json({
          error:
            "Consent is required to store and evaluate AI mock interview answers. Accept the AI interview consent and try again.",
          code: "FEATURE_CONSENT_REQUIRED",
          feature: FEATURE_CONSENT_IDS.AI_INTERVIEW,
        });
      }

      const access = await evaluateMockAccess({
        userId,
        companyId: String(companyId),
        user: req.user,
      });
      if (!access.mockAllowed) {
        if (access.error?.code === MONTHLY_QUOTA_CODE) {
          return res.status(429).json({
            code: MONTHLY_QUOTA_CODE,
            error: access.error.message,
            feature: access.error.feature,
            paidMocksMonthlyRemaining: access.snapshot?.paidMocksMonthlyRemaining ?? 0,
            paidMocksMonthlyLimit: access.snapshot?.paidMocksMonthlyLimit ?? null,
          });
        }
        const body = paywallPayload(access.error);
        return res.status(402).json({
          code: PAYWALL_CODE,
          ...body,
          freeMockRemaining: access.snapshot?.freeMockRemaining ?? 0,
          freeMockConsumed: access.snapshot?.freeMockConsumed === true,
        });
      }
    } else {
      const limitOptions = await resolveInterviewLimitOptions(req);
      if (!limitOptions.bypassLimit) {
        const eligibility = await getInterviewStartEligibility(userId, limitOptions);
        if (!eligibility.canStart) {
          return res.status(403).json({
            code: eligibility.reason || INTERVIEW_LIMIT_REASON,
            error: eligibility.message || "Interview limit reached.",
            completedCount: eligibility.completedCount,
            nextAvailableAt: eligibility.nextAvailableAt,
            lastCompletedAt: eligibility.lastCompletedAt,
            weeklyLimitMax: eligibility.weeklyLimitMax,
            completionsInWindow: eligibility.completionsInWindow,
          });
        }
      }
    }

    try {
      await assertDsaSlotBookingForStart(userId, customRounds);
    } catch (slotErr) {
      if (slotErr?.code === "DSA_SLOT_REQUIRED" || slotErr?.code === "DSA_SLOT_FULL") {
        return res.status(403).json({
          code: slotErr.code,
          error: slotErr.message,
          requiresSlotBooking: true,
        });
      }
      throw slotErr;
    }

    const mergePlacementByType = parseMergePlacementByType(mergePlacementByTypeRaw);
    const norm = normalizeVisitKeyParts(
      placementVisitType,
      mergePlacementByType ? "" : placementCluster
    );
    const placementYear = mergePlacementByType
      ? normalizePlacementVisitYear(undefined)
      : normalizePlacementVisitYear(placementYearRaw);
    if (contentScope === "platform") {
      const platformPayload = await getCompanyPlatformDetailById(String(companyId));
      if (!platformPayload) {
        return res.status(404).json({ error: "Company not found" });
      }
    } else {
      const loaded = await getInterviewMergedCompanyPayload(
        String(companyId),
        norm.type,
        norm.cluster,
        placementYear,
        mergePlacementByType
      );
      if (!loaded?.staticRow || !loaded.merged) {
        return res.status(404).json({ error: "Company not found" });
      }
    }

    const existingSession = await getInProgressSession(
      userId,
      companyId,
      norm.type,
      mergePlacementByType ? "" : norm.cluster,
      placementYear,
      mergePlacementByType
    );
    if (existingSession?._id) {
      await Promise.all([
        abandonInProgressSession(existingSession._id),
        invalidateInterviewDetail(existingSession._id),
        clearInterviewProcessing(existingSession._id),
      ]);
    }
    const session = await createSession(userId, companyId, {
      placementVisitType: norm.type,
      placementCluster: mergePlacementByType ? "" : norm.cluster,
      placementYear,
      mergePlacementByType,
      ...(contentScope ? { contentScope } : {}),
      ...(contentScope === "platform" ? { role } : {}),
    });

    let plan;
    try {
      plan = await generateInterviewPlanFromCustomRounds(roundsForPlan, {
        platform: contentScope === "platform",
      });
    } catch (planError) {
      const message = planError?.message || "Invalid interview plan.";
      return res.status(400).json({ error: message });
    }
    await updateSession(session._id, {
      rounds: plan.rounds,
      roundsPlan: plan.roundsPlan || [],
      roundsDetails: plan.roundsDetails || [],
      totalRounds: plan.totalRounds,
      ...(contentScope === "platform" ? { difficultyLevel: interviewDifficulty } : {}),
      currentRound: 1,
      currentRoundIndex: 0,
      currentQuestionIndex: 0,
      roundStatus: "IN_PROGRESS",
      state: INTERVIEW_STATES.IN_PROGRESS,
    });

    const roundStart = await startRound(session._id);
    const refreshedSession = await getSession(session._id);
    const responsePayload = {
      question: roundStart.question,
      questionUrl: String(roundStart.questionUrl || "").trim(),
      status: toClientStatus(refreshedSession?.state),
      currentRound: refreshedSession?.currentRound || 1,
      currentQuestionIndex: refreshedSession?.currentQuestionIndex ?? 0,
      roundStatus: refreshedSession?.roundStatus || "IN_PROGRESS",
      interviewStatus: toClientInterviewStatus(refreshedSession?.state),
      rounds: refreshedSession?.rounds || [],
      roundsPlan: refreshedSession?.roundsPlan || [],
      roundsDetails: refreshedSession?.roundsDetails || [],
      totalRounds: refreshedSession?.totalRounds || plan.totalRounds || 0,
      currentRoundIndex: refreshedSession ? roundIndexFromCurrentRound(refreshedSession) : 0,
      difficultyLevel:
        refreshedSession?.rounds?.[0]?.difficulty || refreshedSession?.difficultyLevel || null,
      placementVisitType: refreshedSession?.placementVisitType ?? norm.type,
      placementCluster: refreshedSession?.placementCluster ?? norm.cluster,
      placementYear: refreshedSession?.placementYear ?? placementYear,
      mergePlacementByType:
        refreshedSession?.mergePlacementByType === true ? true : mergePlacementByType,
    };

    await Promise.all([
      invalidateInterviewSummaries(userId),
      invalidateInterviewDetail(session._id),
    ]);

    recordDauActivitySafe(req.user, { action: "ai_interview" });

    if (contentScope === "platform") {
      await markFreeMockConsumed(userId).catch(() => {});
    }

    return res.status(201).json({
      sessionId: session._id,
      ...responsePayload,
      resumed: false,
    });
  } catch (error) {
    console.error("❌ Error starting interview:", error.message);
    if (error?.name === "ValidationError") {
      return res.status(400).json({
        error: error.message || "Invalid interview session data.",
      });
    }
    const message = String(error?.message || "").trim();
    if (message) {
      return res.status(400).json({ error: message });
    }
    return res.status(500).json({ error: "Failed to start interview" });
  }
});

router.get("/resume-interview", async (req, res) => {
  try {
    const {
      companyId,
      placementVisitType,
      placementCluster,
      placementYear: placementYearRaw,
      mergePlacementByType: mergePlacementByTypeRaw,
    } = req.query;
    const userId = getAuthenticatedUserId(req);

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!companyId) {
      return res.status(400).json({
        error: "companyId is required",
      });
    }

    const mergePlacementByType = parseMergePlacementByType(mergePlacementByTypeRaw);
    const norm = normalizeVisitKeyParts(
      placementVisitType,
      mergePlacementByType ? "" : placementCluster
    );
    const placementYear = mergePlacementByType
      ? normalizePlacementVisitYear(undefined)
      : normalizePlacementVisitYear(placementYearRaw);
    return res.json({
      resumable: false,
      sessionId: null,
      question: null,
      status: "idle",
      placementVisitType: norm.type,
      placementCluster: norm.cluster,
      placementYear,
      mergePlacementByType,
    });
  } catch (error) {
    console.error("❌ Error resuming interview:", error.message);
    return res.status(500).json({ error: "Failed to fetch resumable interview" });
  }
});

router.get("/sessions/:userId", async (req, res) => {
  const startedAt = Date.now();
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const page = clampPage(req.query.page);
    const limit = clampLimit(req.query.limit);
    const snapshot = await getGeneralAccessSnapshot(userId, new Date(), req.user);
    const continueOptions = {
      unlimitedMocks: snapshot.unlimitedMocks === true,
      isAdmin: isBillingAdmin(req.user),
    };
    const cached = await getCachedInterviewSummaries(userId, page, limit);
    const companyNameCache = new Map();
    if (cached) {
      const items = await Promise.all(
        (Array.isArray(cached?.items) ? cached.items : []).map((session) =>
          buildSessionSummaryPayload(session, companyNameCache, continueOptions)
        )
      );
      recordLatencyMetric("sessions", Date.now() - startedAt);
      console.info("[interview-sessions] cache hit", {
        userId,
        page,
        limit,
        durationMs: Date.now() - startedAt,
      });
      return res.json({
        ...cached,
        items,
      });
    }

    const { items, pagination } = await getUserSessionSummariesPaginated(userId, page, limit);
    const payload = {
      items: await Promise.all(
        items.map((session) =>
          buildSessionSummaryPayload(session, companyNameCache, continueOptions)
        )
      ),
      pagination,
    };
    await setCachedInterviewSummaries(userId, page, limit, payload);
    recordLatencyMetric("sessions", Date.now() - startedAt);
    console.info("[interview-sessions] cache miss", {
      userId,
      page,
      limit,
      count: payload.items.length,
      durationMs: Date.now() - startedAt,
    });
    return res.json(payload);
  } catch (error) {
    console.error("❌ Error fetching interview sessions:", error.message);
    return res.status(500).json({ error: "Failed to fetch interview history" });
  }
});

router.get("/session/:sessionId", async (req, res) => {
  const startedAt = Date.now();
  try {
    const userId = getAuthenticatedUserId(req);
    const { sessionId } = req.params;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const snapshot = await getGeneralAccessSnapshot(userId, new Date(), req.user);
    const continueOptions = {
      unlimitedMocks: snapshot.unlimitedMocks === true,
      isAdmin: isBillingAdmin(req.user),
    };

    const cached = await getCachedInterviewDetail(sessionId);
    if (cached) {
      if (!isSessionOwner(cached, userId)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const payload = await buildSessionDetailPayload(cached, new Map(), continueOptions);
      recordLatencyMetric("sessionDetail", Date.now() - startedAt);
      console.info("[interview-session-detail] cache hit", {
        sessionId,
        durationMs: Date.now() - startedAt,
      });
      return res.json(payload);
    }

    const session = await getUserSessionDetail(userId, sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }

    const payload = await buildSessionDetailPayload(session, new Map(), continueOptions);
    await setCachedInterviewDetail(sessionId, payload);
    recordLatencyMetric("sessionDetail", Date.now() - startedAt);
    console.info("[interview-session-detail] cache miss", {
      sessionId,
      durationMs: Date.now() - startedAt,
    });
    return res.json(payload);
  } catch (error) {
    console.error("❌ Error fetching interview session detail:", error.message);
    return res.status(500).json({ error: "Failed to fetch interview detail" });
  }
});

router.get("/analytics/:userId", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const data = await getUserInterviewAnalytics(userId);
    return res.json(data);
  } catch (error) {
    console.error("❌ Error fetching interview analytics:", error.message);
    return res.status(500).json({ error: "Failed to fetch interview analytics" });
  }
});

/** DPDP: erase general-platform AI mock interview analytics / history. */
router.delete("/analytics", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const result = await deleteUserPlatformInterviewAnalytics(userId);
    await Promise.all([
      invalidateInterviewAnalytics(userId),
      invalidateInterviewSummaries(userId),
    ]);
    return res.json({
      success: true,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    console.error("❌ Error deleting interview analytics:", error.message);
    return res.status(500).json({ error: "Failed to delete interview analytics" });
  }
});

/** DPDP: permanently erase one interview session owned by the signed-in user. */
router.delete("/session/:sessionId", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const sessionId = String(req.params?.sessionId || "").trim();
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required", code: "INVALID_ID" });
    }

    const existing = await getSessionLean(sessionId);
    if (!existing || String(existing.userId || "") !== String(userId)) {
      return res.status(404).json({ error: "Session not found", code: "NOT_FOUND" });
    }

    const result = await deleteUserInterviewSessionForUser(userId, sessionId);
    if (!result.deleted) {
      return res.status(404).json({ error: "Session not found", code: "NOT_FOUND" });
    }

    await Promise.all([
      invalidateInterviewAnalytics(userId),
      invalidateInterviewSummaries(userId),
      invalidateInterviewDetail(sessionId),
    ]);

    return res.json({
      success: true,
      deleted: true,
      deletedCount: result.deletedCount,
      sessionId: result.sessionId,
    });
  } catch (error) {
    console.error("❌ Error deleting interview session:", error.message);
    return res.status(500).json({ error: "Failed to delete interview session" });
  }
});

router.post("/submit-answer", validateRequest(interviewSubmitAnswerSchema), async (req, res) => {
  try {
    const { sessionId, answer, language: languageRaw } = req.body;
    const userId = getAuthenticatedUserId(req);

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!sessionId || typeof answer !== "string" || !answer.trim()) {
      return res.status(400).json({
        error: "sessionId and answer are required",
      });
    }

    const session = await getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.abandonedAt) {
      return res.status(409).json({
        error:
          "This interview was exited mid-way. Continue it from My Interviews after unlocking unlimited AI mocks.",
        abandoned: true,
        code: "INTERVIEW_ABANDONED",
      });
    }

    const wantLang = normalizeExecutionLanguage(languageRaw);
    const { questionSlot } = resolveActiveQuestionContext(session);
    const submitEvalStrategy = String(
      questionSlot?.evaluationStrategy ||
        (String(languageRaw || "").toLowerCase() === "sql" ? "rubric_llm" : "code_execution")
    ).trim();
    if (submitEvalStrategy === "code_execution") {
      const allowed = resolveSupportedCodingLanguages(
        questionSlot,
        submitEvalStrategy,
        null
      );
      if (!allowed.includes(wantLang)) {
        return res.status(400).json({
          error: `Language "${wantLang}" is not enabled for this question.`,
        });
      }
    }

    try {
      await markInterviewProcessing(sessionId);
      await invalidateSessionAndSummaryCaches(userId, sessionId);
      const job = await interviewQueue.add(EVALUATE_ANSWER, {
        sessionId,
        answer: answer.trim(),
        language: wantLang,
      });
      console.log("[submit-answer] BullMQ job enqueued", {
        jobId: job.id,
        name: EVALUATE_ANSWER,
        sessionId,
      });
    } catch (queueError) {
      await clearInterviewProcessing(sessionId);
      console.warn("[submit-answer] BullMQ enqueue failed:", queueError?.message || queueError);
      return res.status(503).json({ error: "Interview queue unavailable" });
    }

    return res.json({
      status: "processing",
      sessionId,
    });
  } catch (error) {
    console.error("❌ Error submitting interview answer:", error?.stack || error?.message || error);
    return res.status(500).json({ error: "Failed to submit answer" });
  }
});

router.post("/run-preview", validateRequest(interviewRunPreviewSchema), async (req, res) => {
  try {
    const { sessionId, code, language } = req.body;
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const session = await getSession(sessionId);
    if (!session) return res.status(404).json({ error: "Session not found" });
    if (!isSessionOwner(session, userId)) return res.status(403).json({ error: "Forbidden" });
    if (session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE) {
      return res.status(400).json({ success: false, message: "Interview already completed." });
    }
    if (session.abandonedAt) {
      return res.status(409).json({
        success: false,
        message:
          "This interview was exited mid-way. Continue it from My Interviews after unlocking unlimited AI mocks.",
        abandoned: true,
        code: "INTERVIEW_ABANDONED",
      });
    }

    const cooldownKey = `${userId}:${sessionId}`;
    const now = Date.now();
    const lastRunAt = Number(previewCooldownBySessionUser.get(cooldownKey) || 0);
    if (lastRunAt && now - lastRunAt < PREVIEW_COOLDOWN_MS) {
      return res.status(429).json({
        success: false,
        message: "Please wait before running another preview.",
      });
    }

    const { currentRoundIndex, currentQuestionIndex, questionSlot } = resolveActiveQuestionContext(session);
    if (!questionSlot || typeof questionSlot.question !== "string" || !questionSlot.question.trim()) {
      return res.status(400).json({ success: false, message: "No active question available." });
    }

    const strategy = String(
      questionSlot.evaluationStrategy ||
        (String(language || "").toLowerCase() === "sql" ? "rubric_llm" : "code_execution")
    ).trim();
    const questionId = String(questionSlot.questionId || "").trim();
    const questionText = String(questionSlot.question || session?.currentQuestion || "").trim();
    const roundTypeForLookup =
      session?.rounds?.[currentRoundIndex]?.type ||
      session?.roundsDetails?.[currentRoundIndex]?.questionType ||
      "";
    const questionDoc = await resolveQuestionDisplayDoc({
      slot: questionSlot,
      questionId,
      questionText,
      roundType: roundTypeForLookup,
      includeFullDoc: true,
    });
    const previewQuestionDoc = questionDoc.doc;
    if (!previewQuestionDoc) {
      console.warn(
        "[previewQuestionLookup] run-preview: no questionDoc",
        buildPreviewLookupLogContext({
          route: "run-preview",
          sessionId,
          currentRoundIndex,
          currentQuestionIndex,
          roundType: roundTypeForLookup,
          slotQuestionId: questionId,
          slotQuestionText: questionSlot?.question || "",
          rootQuestionText: session?.currentQuestion || "",
          strategy,
          visibleCount: 0,
          totalTestCases: 0,
          hasSqlMetadata: false,
        })
      );
      return res.status(400).json({
        success: false,
        message: "Preview is unavailable for this question.",
      });
    }

    if (strategy === "code_execution") {
      const wantLang = normalizeExecutionLanguage(language);
      const allowedLangs = resolveSupportedCodingLanguages(
        questionSlot,
        strategy,
        previewQuestionDoc?.dsaMetadata || null
      );
      if (!allowedLangs.includes(wantLang)) {
        return res.status(400).json({
          success: false,
          message: `Language "${wantLang}" is not enabled for this question.`,
        });
      }
    }

    if (!questionId && previewQuestionDoc?.questionId) {
      const slotQuestionIdPath = `rounds.${currentRoundIndex}.questions.${currentQuestionIndex}.questionId`;
      await mongoose.connection.collection("interviewsessions").updateOne(
        {
          _id: session._id,
          [slotQuestionIdPath]: { $exists: false },
        },
        {
          $set: { [slotQuestionIdPath]: String(previewQuestionDoc.questionId).trim() },
        }
      );
    }

    previewCooldownBySessionUser.set(cooldownKey, now);

    let executionPayload;
    if (strategy === "code_execution") {
      const visibleTestCases = visibleTestCasesFromDoc(previewQuestionDoc.testCases);
      console.log(
        "[previewQuestionLookup] run-preview: resolved coding question",
        buildPreviewLookupLogContext({
          route: "run-preview",
          sessionId,
          currentRoundIndex,
          currentQuestionIndex,
          roundType: roundTypeForLookup,
          slotQuestionId: questionId,
          slotQuestionText: questionSlot?.question || "",
          rootQuestionText: session?.currentQuestion || "",
          resolvedQuestionId: previewQuestionDoc?.questionId || "",
          resolvedQuestionText: previewQuestionDoc?.question || "",
          strategy,
          visibleCount: visibleTestCases.length,
          totalTestCases: Array.isArray(previewQuestionDoc?.testCases)
            ? previewQuestionDoc.testCases.length
            : 0,
          hasSqlMetadata: Boolean(previewQuestionDoc?.sqlMetadata),
        })
      );
      if (visibleTestCases.length === 0) {
        console.warn(
          "[previewQuestionLookup] run-preview: zero visible coding testcases",
          buildPreviewLookupLogContext({
            route: "run-preview",
            sessionId,
            currentRoundIndex,
            currentQuestionIndex,
            roundType: roundTypeForLookup,
            slotQuestionId: questionId,
            slotQuestionText: questionSlot?.question || "",
            rootQuestionText: session?.currentQuestion || "",
            resolvedQuestionId: previewQuestionDoc?.questionId || "",
            resolvedQuestionText: previewQuestionDoc?.question || "",
            strategy,
            visibleCount: 0,
            totalTestCases: Array.isArray(previewQuestionDoc?.testCases)
              ? previewQuestionDoc.testCases.length
              : 0,
            hasSqlMetadata: Boolean(previewQuestionDoc?.sqlMetadata),
          })
        );
        return res.status(400).json({
          success: false,
          message: "No visible testcases configured for this question preview.",
        });
      }
      executionPayload = await executeCode({
        language: normalizeExecutionLanguage(language),
        code,
        testCases: visibleTestCases,
        functionSignature: previewQuestionDoc?.dsaMetadata?.functionSignature || "",
        jobId: `preview-${sessionId}-${currentRoundIndex}-${currentQuestionIndex}-${Date.now()}`,
      });
    } else {
      return res.status(400).json({
        success: false,
        message:
          "Code preview is only available for coding (DSA) questions. Theoretical SQL and other text rounds are evaluated after submit.",
      });
    }

    const previewPath = `rounds.${currentRoundIndex}.questions.${currentQuestionIndex}.previewRunCount`;
    await mongoose.connection.collection("interviewsessions").updateOne(
      { _id: session._id },
      { $inc: { [previewPath]: 1 } }
    );

    console.log("[runPreview] completed", {
      sessionId,
      questionId: previewQuestionDoc?.questionId || "",
      strategy,
      status: executionPayload?.status,
    });
    console.log("[previewExecution] status", {
      sessionId,
      questionId: questionDoc?.questionId || "",
      status: executionPayload?.status,
    });

    return res.json({
      success: true,
      remainingRuns: null,
      execution: {
        status: executionPayload?.status,
        error: typeof executionPayload?.error === "string" ? executionPayload.error : "",
        passedCount: Number(executionPayload?.passedCount) || 0,
        failedCount: Number(executionPayload?.failedCount) || 0,
        totalCount: Number(executionPayload?.totalCount) || 0,
        executionTime: Number(executionPayload?.executionTime) || 0,
        userDebugOutput:
          typeof executionPayload?.userDebugOutput === "string" ? executionPayload.userDebugOutput : "",
        results: Array.isArray(executionPayload?.results)
          ? executionPayload.results.map((item) => ({
              passed: item?.passed === true,
              isHidden: Boolean(item?.isHidden),
              input: item?.input,
              expectedOutput: item?.expectedOutput,
              actualOutput: item?.actualOutput,
              error: item?.error || "",
              executionTime: Number(item?.executionTime) || 0,
            }))
          : [],
      },
    });
  } catch (error) {
    console.error("[runPreview] failed", error?.message || error);
    const message = String(error?.message || "");
    if (/\[image-pull\] timed out/i.test(message) || /runtime image/i.test(message)) {
      return res.status(503).json({
        success: false,
        message:
          "Code runtime image is still downloading. Wait a minute and try Run again (first C++/Java/Python setup on this machine can take longer).",
        code: "RUNTIME_IMAGE_NOT_READY",
      });
    }
    return res.status(500).json({ success: false, message: "Failed to run preview." });
  }
});

router.get("/interview-status/:sessionId", async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const session = await getSessionLean(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.abandonedAt) {
      return res.status(409).json({
        error:
          "This interview was exited mid-way. Continue it from My Interviews after unlocking unlimited AI mocks.",
        abandoned: true,
        code: "INTERVIEW_ABANDONED",
      });
    }

    const rounds = Array.isArray(session.rounds) ? session.rounds : [];
    const currentRoundNumber = Number(session.currentRound) || 1;
    const currentRoundIndex = Math.max(0, Math.min(rounds.length - 1, currentRoundNumber - 1));
    const currentQuestionIndex = Number(session.currentQuestionIndex) || 0;
    const currentRoundDoc = rounds[currentRoundIndex];
    const prevQuestion =
      currentQuestionIndex > 0 && currentRoundDoc?.questions
        ? currentRoundDoc.questions[currentQuestionIndex - 1]
        : null;

    const slotNow = currentRoundDoc?.questions?.[currentQuestionIndex];
    const retryPending = isQuestionRetryPendingSlot(slotNow);

    const exposePrevFeedback =
      !retryPending &&
      prevQuestion &&
      typeof prevQuestion.answer === "string" &&
      prevQuestion.answer.trim() !== "";

    const slotQuestion = currentRoundDoc?.questions?.[currentQuestionIndex]?.question;
    const rawCurrentQ = session.currentQuestion;
    const effectiveCurrentQuestion =
      (typeof rawCurrentQ === "string" && rawCurrentQ.trim() !== ""
        ? rawCurrentQ.trim()
        : null) ||
      (typeof slotQuestion === "string" && slotQuestion.trim() !== ""
        ? slotQuestion.trim()
        : null) ||
      null;
    const hasActiveQuestion = Boolean(effectiveCurrentQuestion);

    const roundType = session.rounds[currentRoundIndex]?.type;
    const companyName = await resolveInterviewCompanyName(session, new Map());
    let expectationTopics = [];
    try {
      const expectationCompanyId = String(
        session.companyId?._id || session.companyId || ""
      ).trim();
      let canUseExpectations = true;
      if (String(session.contentScope || "") === "platform" && expectationCompanyId) {
        const cardAccess = await evaluateCompanyCardAccess({
          userId: String(req.user?.userId || ""),
          companyId: expectationCompanyId,
          user: req.user,
        });
        canUseExpectations = cardAccess.allowed === true;
      }
      if (canUseExpectations) {
        const companyPayload = await resolveInterviewMergedCompanyForSession(session);
        expectationTopics =
          companyPayload?.Must_Do_Topics || companyPayload?.must_do_topics || [];
      }
    } catch (expectationErr) {
      console.warn(
        "[interview-status] company expectation lookup failed",
        expectationErr?.message || expectationErr
      );
    }
    const selectedTips = buildInterviewTips({
      roundType,
      difficulty: currentRoundDoc?.difficulty || session.difficultyLevel,
      currentQuestion: effectiveCurrentQuestion || prevQuestion?.question || "",
      companyName,
      currentQuestionIndex,
      mustDoTopics: expectationTopics,
      desiredCount: 8,
    });
    const activeQuestionId = String(slotNow?.questionId || "").trim();
    const activeQuestionText = String(slotNow?.question || effectiveCurrentQuestion || "").trim();
    const questionDisplayResult = await resolveQuestionDisplayDoc({
      slot: slotNow,
      questionId: activeQuestionId,
      questionText: activeQuestionText,
      roundType,
      includeFullDoc: false,
    });
    const previewQuestionDoc = questionDisplayResult.doc;
    console.log(
      "[previewQuestionLookup] interview-status: resolved question",
      buildPreviewLookupLogContext({
        route: "interview-status",
        sessionId,
        currentRoundIndex,
        currentQuestionIndex,
        roundType,
        slotQuestionId: activeQuestionId,
        slotQuestionText: slotNow?.question || "",
        rootQuestionText: effectiveCurrentQuestion || "",
        resolvedQuestionId: previewQuestionDoc?.questionId || "",
        resolvedQuestionText: previewQuestionDoc?.question || "",
        strategy: slotNow?.evaluationStrategy || "",
        visibleCount: Array.isArray(previewQuestionDoc?.testCases)
          ? previewQuestionDoc.testCases.filter((testcase) => testcase?.isHidden !== true).length
          : 0,
        totalTestCases: Array.isArray(previewQuestionDoc?.testCases)
          ? previewQuestionDoc.testCases.length
          : 0,
        hasSqlMetadata: Boolean(previewQuestionDoc?.sqlMetadata),
        displaySource: questionDisplayResult.source,
      })
    );
    if (!activeQuestionId && slotNow && previewQuestionDoc?.questionId) {
      const slotQuestionIdPath = `rounds.${currentRoundIndex}.questions.${currentQuestionIndex}.questionId`;
      await mongoose.connection.collection("interviewsessions").updateOne(
        {
          _id: session._id,
          [slotQuestionIdPath]: { $exists: false },
        },
        {
          $set: { [slotQuestionIdPath]: String(previewQuestionDoc.questionId).trim() },
        }
      );
    }
    const visibleTestCases = visibleTestCasesFromDoc(previewQuestionDoc?.testCases);
    const questionUrl =
      String(slotNow?.questionUrl || "").trim() ||
      String(previewQuestionDoc?.url || "").trim();
    const previewRunCount = Number(slotNow?.previewRunCount) || 0;
    const previewRunsRemaining = null;
    const previewSqlContext = null;

    const sessionInterviewStatus = session.state;
    const roundCompleted =
      sessionInterviewStatus !== INTERVIEW_STATES.INTERVIEW_COMPLETE &&
      session.roundStatus === "COMPLETED" &&
      !hasActiveQuestion;
    const nextRoundAvailable =
      roundCompleted && currentRoundIndex + 1 < rounds.length;
    const fb = currentRoundDoc?.feedback;
    let roundFeedback = null;
    if (roundCompleted && fb) {
      const dsaRaw = fb.dsaRoundStats;
      const dsaRoundStats =
        dsaRaw && typeof dsaRaw === "object"
          ? {
              totalQuestions: Number(dsaRaw.totalQuestions),
              answeredCorrectly: Number(dsaRaw.answeredCorrectly),
              partiallyAnswered: Number(dsaRaw.partiallyAnswered),
              notAnswered: Number(dsaRaw.notAnswered),
            }
          : null;
      const dsaValid =
        dsaRoundStats &&
        Number.isFinite(dsaRoundStats.totalQuestions) &&
        Number.isFinite(dsaRoundStats.answeredCorrectly) &&
        Number.isFinite(dsaRoundStats.partiallyAnswered) &&
        Number.isFinite(dsaRoundStats.notAnswered);

      let topicsCoveredThisRound = Array.isArray(fb.topicsCoveredThisRound)
        ? fb.topicsCoveredThisRound.map((t) => String(t || "").trim()).filter(Boolean)
        : [];

      if (dsaValid && isDsaInterviewRoundType(currentRoundDoc?.type) && topicsCoveredThisRound.length === 0) {
        topicsCoveredThisRound = await collectTopicsForCompletedCodingRound(currentRoundDoc);
      }

      roundFeedback = {
        score: typeof fb.score === "number" ? fb.score : null,
        strengths: Array.isArray(fb.strengths) ? fb.strengths : [],
        weaknesses: Array.isArray(fb.weaknesses) ? fb.weaknesses : [],
        summary: typeof fb.summary === "string" ? fb.summary : "",
        improvementTips: Array.isArray(fb.improvementTips) ? fb.improvementTips : [],
        dsaRoundStats: dsaValid ? dsaRoundStats : null,
        topicsCoveredThisRound,
      };
    }
    const report =
      session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE
        ? session.finalReport || null
        : null;

    if (
      !effectiveCurrentQuestion &&
      Number(currentQuestionIndex) > 0 &&
      session.state !== INTERVIEW_STATES.INTERVIEW_COMPLETE &&
      session.roundStatus !== "COMPLETED"
    ) {
      console.warn("[interview-status] anomaly: in_progress, question index > 0, but no effective question", {
        sessionTail: String(sessionId).slice(-8),
        currentQuestionIndex,
        rawRootLen: typeof session.currentQuestion === "string" ? session.currentQuestion.length : 0,
        slotLen: typeof slotQuestion === "string" ? slotQuestion.length : 0,
        roundIndex: currentRoundIndex,
      });
    }
    if (process.env.DEBUG_INTERVIEW_STATUS === "1") {
      console.info("[interview-status] trace", {
        sessionTail: String(sessionId).slice(-8),
        currentQuestionIndex,
        effectiveLen: effectiveCurrentQuestion ? effectiveCurrentQuestion.length : 0,
        roundCompleted,
        status: toClientStatus(session.state),
      });
    }

    const isProcessing =
      session.state === INTERVIEW_STATES.EVALUATING ||
      (await isInterviewProcessing(sessionId));

    const roundsQuestionSummary = rounds.map((r, idx) => {
      const roundNumber = typeof r.roundNumber === "number" ? r.roundNumber : idx + 1;
      const slots = Array.isArray(r.questions) ? r.questions.length : 0;
      const questionCount = clampQuestionCountForRound(r.type, r.questionCount, slots);
      return { roundNumber, questionCount };
    });

    const currentRoundSlots = Array.isArray(currentRoundDoc?.questions)
      ? currentRoundDoc.questions.length
      : 0;
    const questionsPlannedThisRound = clampQuestionCountForRound(
      currentRoundDoc?.type,
      currentRoundDoc?.questionCount ??
        roundsQuestionSummary[currentRoundIndex]?.questionCount,
      currentRoundSlots
    );

    const currentQuestionNumberWithinRound = currentQuestionIndex + 1;

    const lastQuestionCanReattempt =
      exposePrevFeedback &&
      normalizedQuestionAttempts(prevQuestion).length === 1 &&
      session.state !== INTERVIEW_STATES.INTERVIEW_COMPLETE &&
      !isProcessing;

    const slotEvalStrat = String(slotNow?.evaluationStrategy || "").toLowerCase();
    const hasCodingTests =
      Array.isArray(previewQuestionDoc?.testCases) && previewQuestionDoc.testCases.length > 0;
    const roundLooksDsa = String(roundType || "").toLowerCase().includes("dsa");
    const treatSlotAsCodeExecution =
      slotEvalStrat === "code_execution" ||
      (slotEvalStrat === "" && hasCodingTests && roundLooksDsa);

    const supportedCodingLanguages = treatSlotAsCodeExecution
      ? resolveSupportedCodingLanguages(
          slotNow,
          "code_execution",
          previewQuestionDoc?.dsaMetadata || null
        )
      : [];

    const slotExpectedAnswerMode = toSafeString(slotNow?.expectedAnswerMode);
    const expectedAnswerMode =
      slotExpectedAnswerMode ||
      (slotEvalStrat === "mcq_exact" ? "mcq" : "") ||
      (previewQuestionDoc?.mcq ? "mcq" : "") ||
      "conceptual";
    const mcqPayload =
      previewQuestionDoc?.mcq ||
      buildClientMcqPayload(slotNow?.resolvedMcqMetadata) ||
      null;

    return res.json({
      status: toClientStatus(session.state),
      currentRound: session.currentRound,
      currentQuestion: effectiveCurrentQuestion,
      questionUrl,
      currentQuestionIndex: session.currentQuestionIndex,
      lastScore: exposePrevFeedback ? prevQuestion?.score ?? null : null,
      lastFeedback: exposePrevFeedback ? prevQuestion?.feedback ?? null : null,
      lastQuestion:
        exposePrevFeedback &&
        typeof prevQuestion?.question === "string" &&
        prevQuestion.question.trim() !== ""
          ? prevQuestion.question.trim()
          : null,
      lastCorrectness: exposePrevFeedback ? prevQuestion?.evaluationTrace?.verdict ?? null : null,
      lastAnswer: exposePrevFeedback ? toSafeString(prevQuestion?.answer) || null : null,
      lastMcqFeedback: exposePrevFeedback ? buildLastMcqFeedback(prevQuestion) : null,
      lastRelevance: exposePrevFeedback
        ? toRelevanceLabel(prevQuestion?.evaluationTrace?.relevance)
        : null,
      lastCodeExecutionSummary: exposePrevFeedback
        ? buildLastCodeExecutionSummary(prevQuestion?.evaluationTrace)
        : null,
      lastQuestionCanReattempt,
      roundStatus: currentRoundDoc?.status ?? session.roundStatus ?? null,
      interviewStatus: toClientInterviewStatus(session.state),
      roundType: roundType ?? null,
      roundsQuestionSummary,
      questionsPlannedThisRound,
      currentQuestionNumberWithinRound,
      previewRunCount,
      previewRunsRemaining,
      visibleTestCases,
      supportedCodingLanguages,
      codingFunctionSignature: previewQuestionDoc?.dsaMetadata?.functionSignature || "",
      codingStarterCode: previewQuestionDoc?.dsaMetadata?.starterCode || "",
      codingQuestionId: activeQuestionId || "",
      questionTopics: Array.isArray(previewQuestionDoc?.topics) ? previewQuestionDoc.topics : [],
      questionSubtopics: Array.isArray(previewQuestionDoc?.subtopics) ? previewQuestionDoc.subtopics : [],
      questionCompanyTags: Array.isArray(previewQuestionDoc?.companyTags)
        ? previewQuestionDoc.companyTags
        : [],
      questionComplexity: extractQuestionComplexityForClient(previewQuestionDoc?.complexity),
      expectedAnswerMode,
      mcq: mcqPayload,
      previewSqlContext,
      isProcessing,
      tips: selectedTips.tips,
      tipsCompanySpecific: selectedTips.companySpecific === true,
      totalRounds: session.totalRounds || 0,
      roundCompleted,
      nextRoundAvailable,
      roundFeedback,
      report,
    });
  } catch (error) {
    console.error("❌ Error fetching interview status:", error?.message || error);
    return res.status(500).json({ error: "Failed to fetch interview status" });
  }
});

router.post("/begin-question-reattempt", validateRequest(interviewMoveRoundSchema), async (req, res) => {
  try {
    const { sessionId } = req.body;
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const session = await getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE) {
      return res.status(400).json({ error: "Interview is complete; cannot reattempt questions." });
    }
    if (await isInterviewProcessing(sessionId)) {
      return res.status(409).json({ error: "Wait until evaluation finishes before reattempting." });
    }

    const rounds = Array.isArray(session.rounds) ? session.rounds : [];
    const ri = roundIndexFromCurrentRound(session);
    const round = rounds[ri];
    if (!round) {
      return res.status(400).json({ error: "Round not found" });
    }

    const idx = Number(session.currentQuestionIndex) || 0;
    if (idx < 1) {
      return res.status(400).json({ error: "There is no previous question to reattempt yet." });
    }
    const prevIdx = idx - 1;
    const qs = Array.isArray(round.questions) ? round.questions : [];
    const prevSlot = qs[prevIdx];
    if (!prevSlot || typeof prevSlot.question !== "string" || !prevSlot.question.trim()) {
      return res.status(400).json({ error: "Could not resolve the question to reattempt." });
    }

    mirrorLegacyAttemptsIntoSlot(prevSlot);
    const attemptsNorm = normalizedQuestionAttempts(prevSlot);
    if (attemptsNorm.length !== 1) {
      return res.status(400).json({
        error:
          attemptsNorm.length >= 2
            ? "You already used your one reattempt for this question."
            : "No graded attempt found for this question yet.",
      });
    }

    prevSlot.answer = "";
    prevSlot.feedback = "";
    prevSlot.score = null;
    prevSlot.evaluationTrace = null;

    session.currentQuestionIndex = prevIdx;
    session.currentQuestion = prevSlot.question.trim();

    if (round.status === "COMPLETED") {
      round.status = "IN_PROGRESS";
      session.roundStatus = "IN_PROGRESS";
      round.feedback = {
        summary: "",
        strengths: [],
        weaknesses: [],
        improvementTips: [],
      };
    }

    if (session.state === INTERVIEW_STATES.ROUND_COMPLETE) {
      assertValidTransition(session.state, INTERVIEW_STATES.ROUND_ACTIVE);
      session.state = INTERVIEW_STATES.ROUND_ACTIVE;
    }

    session.currentRoundIndex = ri;
    session.markModified("rounds");
    session.markModified("currentQuestion");
    session.markModified("currentQuestionIndex");
    session.markModified("roundStatus");
    session.markModified("state");
    session.markModified("currentRoundIndex");

    await session.save();
    await invalidateInterviewDetail(sessionId);
    await invalidateInterviewSummaries(userId);

    return res.json({ ok: true });
  } catch (error) {
    console.error("❌ Error beginning question reattempt:", error?.stack || error?.message || error);
    return res.status(500).json({ error: "Failed to begin question reattempt" });
  }
});

router.post("/move-to-next-round", validateRequest(interviewMoveRoundSchema), async (req, res) => {
  try {
    const { sessionId } = req.body;
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const session = await getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE) {
      return res.status(400).json({ error: "Interview already completed" });
    }

    const rounds = Array.isArray(session.rounds) ? session.rounds : [];
    if (rounds.length === 0) {
      return res.status(400).json({ error: "Rounds are not initialized" });
    }

    const currentRoundNumber = Number(session.currentRound) || 1;
    const currentRoundIndex = Math.max(0, Math.min(rounds.length - 1, currentRoundNumber - 1));
    const currentRound = rounds[currentRoundIndex];
    if (!currentRound || currentRound.status !== "COMPLETED") {
      return res.status(400).json({
        error: "Current round is not completed. Cannot move to next round.",
      });
    }

    const nextRoundIndex = currentRoundIndex + 1;
    if (nextRoundIndex >= rounds.length) {
      return res.status(400).json({ error: "No further rounds available" });
    }

    session.currentRound = nextRoundIndex + 1;
    session.currentRoundIndex = nextRoundIndex;
    session.currentQuestionIndex = 0;
    session.roundStatus = "IN_PROGRESS";
    session.state = INTERVIEW_STATES.IN_PROGRESS;
    session.currentQuestion = null;
    await session.save();
    await invalidateSessionAndSummaryCaches(userId, sessionId);

    const roundStart = await startRound(sessionId);

    return res.json({
      question: roundStart.question,
      questionUrl: String(roundStart.questionUrl || "").trim(),
      status: "in_progress",
      interviewStatus: toClientInterviewStatus(session.state),
      roundStatus: session.roundStatus,
      currentRound: session.currentRound,
      currentQuestionIndex: session.currentQuestionIndex,
      roundType: roundStart.roundType,
      difficulty: roundStart.difficulty,
    });
  } catch (error) {
    console.error("❌ Error moving to next round:", error.message);
    return res.status(500).json({ error: "Failed to move to next round" });
  }
});

router.delete("/discard/:sessionId", async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const session = await getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // Keep the session for My Interviews history; mark as exited mid-way.
    const abandoned = await abandonInProgressSession(sessionId);
    await Promise.all([
      invalidateSessionAndSummaryCaches(userId, sessionId),
      clearInterviewProcessing(sessionId),
    ]);
    if (!abandoned) {
      // Idempotent: already completed / missing in-progress session.
      return res.json({ success: true, message: "No in-progress interview found to exit" });
    }

    return res.json({
      success: true,
      abandoned: true,
      message: "In-progress interview marked as exited",
    });
  } catch (error) {
    console.error("❌ Error discarding interview:", error.message);
    return res.status(500).json({ error: "Failed to discard interview" });
  }
});

router.post("/continue/:sessionId", async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId is required" });
    }

    const session = await getSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    if (!isSessionOwner(session, userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE) {
      return res.status(400).json({ error: "This interview is already completed." });
    }

    if (isPlatformSession(session)) {
      const snapshot = await getGeneralAccessSnapshot(userId, new Date(), req.user);
      if (!snapshot.unlimitedMocks && !isBillingAdmin(req.user)) {
        return res.status(402).json({
          code: PAYWALL_CODE,
          ...paywallPayload(
            createPaywallError({
              feature: PAYWALL_FEATURES.MOCKS,
              message:
                "Continuing an exited free mock requires unlimited AI mock interviews. Unlock mocks to pick up where you left off.",
              suggestedPlans: [PLAN_IDS.MOCKS, PLAN_IDS.ALL_PREMIUM],
              categoryId: "",
            })
          ),
        });
      }
    }

    // Incomplete sessions may lack abandonedAt if an earlier quit request was aborted.
    const resumed = session.abandonedAt
      ? await resumeAbandonedSession(sessionId)
      : session;
    if (!resumed) {
      return res.status(400).json({ error: "Could not continue this interview." });
    }
    await invalidateSessionAndSummaryCaches(userId, sessionId);

    return res.json({
      success: true,
      sessionId: String(resumed._id),
      companyId: resumed.companyId ? String(resumed.companyId) : null,
      contentScope: resumed.contentScope || "",
      roundsPlan: resumed.roundsPlan || [],
      roundsDetails: resumed.roundsDetails || [],
      difficultyLevel:
        resumed.rounds?.[roundIndexFromCurrentRound(resumed)]?.difficulty ||
        resumed.difficultyLevel ||
        "",
      message: "Interview ready to continue",
    });
  } catch (error) {
    console.error("❌ Error continuing interview:", error.message);
    return res.status(500).json({ error: "Failed to continue interview" });
  }
});

router.get("/slot-bookings/availability", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const availability = await getSlotAvailability();
    return res.json({
      success: true,
      slots: availability?.slots || [],
      dayCounts: availability?.dayCounts || {},
    });
  } catch (error) {
    console.error("[slot-bookings] availability failed", error?.message || error);
    return res.status(500).json({ error: "Failed to load slot availability." });
  }
});

router.get("/slot-bookings/mine", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const bookings = await listUserBookings(userId, { includePast: true });
    return res.json({ success: true, bookings });
  } catch (error) {
    console.error("[slot-bookings] mine failed", error?.message || error);
    return res.status(500).json({ error: "Failed to load your bookings." });
  }
});

router.post(
  "/slot-bookings/status",
  validateRequest(interviewSlotStatusSchema),
  async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) return res.status(401).json({ error: "Unauthorized" });
      const status = await getSlotBookingStatus(userId, req.body.customRounds || []);
      return res.json({ success: true, ...status });
    } catch (error) {
      console.error("[slot-bookings] status failed", error?.message || error);
      return res.status(500).json({ error: "Failed to check slot status." });
    }
  }
);

router.post("/slot-bookings", validateRequest(interviewSlotBookSchema), async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const booking = await bookSlot(userId, req.body.slotKey);
    return res.status(201).json({ success: true, booking });
  } catch (error) {
    const code = error?.code;
    if (
      code === "INVALID_SLOT" ||
      code === "SLOT_NOT_BOOKABLE" ||
      code === "SLOT_FULL" ||
      code === "ALREADY_BOOKED"
    ) {
      return res.status(400).json({ success: false, code, error: error.message });
    }
    console.error("[slot-bookings] book failed", error?.message || error);
    return res.status(500).json({ error: "Failed to book slot." });
  }
});

router.post(
  "/slot-bookings/reschedule",
  validateRequest(interviewSlotRescheduleSchema),
  async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) return res.status(401).json({ error: "Unauthorized" });
      const booking = await rescheduleBooking(userId, req.body.bookingId, req.body.newSlotKey);
      return res.json({ success: true, booking });
    } catch (error) {
      const code = error?.code;
      if (
        code === "NOT_FOUND" ||
        code === "CANCEL_TOO_LATE" ||
        code === "SLOT_NOT_BOOKABLE" ||
        code === "SLOT_FULL" ||
        code === "ALREADY_BOOKED"
      ) {
        const status = code === "NOT_FOUND" ? 404 : 400;
        return res.status(status).json({ success: false, code, error: error.message });
      }
      console.error("[slot-bookings] reschedule failed", error?.message || error);
      return res.status(500).json({ error: "Failed to reschedule slot." });
    }
  }
);

router.delete("/slot-bookings/:bookingId", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const booking = await cancelBooking(userId, req.params.bookingId);
    return res.json({ success: true, booking });
  } catch (error) {
    const code = error?.code;
    if (code === "NOT_FOUND") {
      return res.status(404).json({ success: false, code, error: error.message });
    }
    if (code === "CANCEL_TOO_LATE") {
      return res.status(400).json({ success: false, code, error: error.message });
    }
    console.error("[slot-bookings] cancel failed", error?.message || error);
    return res.status(500).json({ error: "Failed to cancel booking." });
  }
});

router.post(
  "/behavioral-coach/start",
  validateRequest(behavioralCoachStartSchema),
  async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const consented = await hasFeatureConsent(
        req.user?._id,
        FEATURE_CONSENT_IDS.BEHAVIORAL_COACH
      );
      if (!consented) {
        return res.status(403).json({
          error:
            "Consent is required to store and evaluate behavioural coach answers. Accept the coach consent and try again.",
          code: "FEATURE_CONSENT_REQUIRED",
          feature: FEATURE_CONSENT_IDS.BEHAVIORAL_COACH,
        });
      }
      const gate = await evaluateBehavioralCoachAccess({
        userId,
        user: req.user,
      });
      if (!gate.allowed) {
        if (gate.error?.code === BEHAVIORAL_HOURLY_LIMIT_CODE) {
          return res.status(429).json({
            error: gate.error.message,
            code: BEHAVIORAL_HOURLY_LIMIT_CODE,
            retryAfterSec: gate.error.retryAfterSec || 0,
          });
        }
        if (gate.error?.code === TEST_EMAIL_LIMIT_CODE) {
          return res.status(402).json({
            error: gate.error.message,
            code: TEST_EMAIL_LIMIT_CODE,
          });
        }
        return res.status(402).json(paywallPayload(gate.error));
      }
      const result = await startBehavioralCoachPractice({
        userId,
        focus: req.body.focus,
      });
      if (gate.consumeFree) {
        await markFreeBehavioralConsumed(userId).catch(() => {});
      }
      recordDauActivitySafe(req.user, { action: "behavioral_coach" });
      return res.status(201).json({
        success: true,
        ...result,
        unlimitedBehavioralCoach: gate.unlimited === true,
        freeBehavioralRemaining: gate.consumeFree
          ? 0
          : gate.snapshot?.freeBehavioralRemaining ?? null,
      });
    } catch (error) {
      const code = error?.code;
      if (code === "UNAUTHORIZED") {
        return res.status(401).json({ error: error.message });
      }
      if (code === "QUESTION_UNAVAILABLE") {
        return res.status(503).json({ error: error.message, code });
      }
      if (code === "PERSIST_FAILED") {
        return res.status(500).json({ error: error.message, code });
      }
      console.error("[behavioral-coach] start failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to start behavioral practice" });
    }
  }
);

router.post("/behavioral-coach/attempts/:attemptId/resume", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const consented = await hasFeatureConsent(
      req.user?._id,
      FEATURE_CONSENT_IDS.BEHAVIORAL_COACH
    );
    if (!consented) {
      return res.status(403).json({
        error:
          "Consent is required to store and evaluate behavioural coach answers. Accept the coach consent and try again.",
        code: "FEATURE_CONSENT_REQUIRED",
        feature: FEATURE_CONSENT_IDS.BEHAVIORAL_COACH,
      });
    }
    const attemptId = String(req.params?.attemptId || "").trim();
    const { error: validationError } = behavioralCoachResumeSchema.validate({ attemptId });
    if (validationError) {
      return res.status(400).json({ error: "attemptId is required", code: "INVALID_ID" });
    }
    const result = await resumeBehavioralCoachAttempt({ userId, attemptId });
    return res.json({ success: true, ...result });
  } catch (error) {
    const code = error?.code;
    if (code === "UNAUTHORIZED") {
      return res.status(401).json({ error: error.message });
    }
    if (code === "INVALID_ID") {
      return res.status(400).json({ error: error.message, code });
    }
    if (code === "PRACTICE_NOT_FOUND") {
      return res.status(404).json({ error: error.message, code });
    }
    if (code === "ALREADY_EVALUATED") {
      return res.status(409).json({ error: error.message, code });
    }
    console.error("[behavioral-coach] resume failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to resume behavioral practice" });
  }
});

router.post(
  "/behavioral-coach/evaluate",
  validateRequest(behavioralCoachEvaluateSchema),
  async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const result = await evaluateBehavioralCoachPractice({
        userId,
        practiceId: req.body.practiceId,
        answer: req.body.answer,
      });
      return res.json({ success: true, ...result });
    } catch (error) {
      const code = error?.code;
      if (code === "UNAUTHORIZED") {
        return res.status(401).json({ error: error.message });
      }
      if (
        code === "ANSWER_TOO_SHORT" ||
        code === "ANSWER_PLACEHOLDER" ||
        code === "ANSWER_INCOMPLETE" ||
        code === "INVALID_PRACTICE"
      ) {
        return res.status(400).json({ error: error.message, code });
      }
      if (code === "PRACTICE_NOT_FOUND") {
        return res.status(404).json({ error: error.message, code });
      }
      if (code === "ALREADY_EVALUATED") {
        return res.status(409).json({ error: error.message, code });
      }
      console.error("[behavioral-coach] evaluate failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to evaluate behavioral answer" });
    }
  }
);

router.get("/behavioral-coach/analytics", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const limitRaw = Number(req.query?.limit);
    const data = await getBehavioralCoachAnalytics({
      userId,
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
    });
    return res.json({ success: true, ...data });
  } catch (error) {
    if (error?.code === "UNAUTHORIZED") {
      return res.status(401).json({ error: error.message });
    }
    console.error("[behavioral-coach] analytics failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to load behavioral coach analytics" });
  }
});

/** DPDP: permanently erase one behavioural coach attempt owned by the signed-in user. */
router.delete("/behavioral-coach/attempts/:attemptId", async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const attemptId = String(req.params?.attemptId || "").trim();
    if (!attemptId) {
      return res.status(400).json({ error: "attemptId is required", code: "INVALID_ID" });
    }

    const result = await deleteBehavioralCoachAttemptForUser(userId, attemptId);
    if (!result.deleted) {
      return res.status(404).json({ error: "Attempt not found", code: "NOT_FOUND" });
    }

    const limitRaw = Number(req.query?.limit);
    const data = await getBehavioralCoachAnalytics({
      userId,
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
    });
    return res.json({
      success: true,
      deleted: true,
      deletedCount: result.deletedCount,
      attemptId: result.attemptId,
      ...data,
    });
  } catch (error) {
    console.error("[behavioral-coach] delete attempt failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to delete behavioural coach attempt" });
  }
});

function mapPeerSessionError(res, error) {
  const code = error?.code;
  const status = error?.status || 400;
  if (code === PAYWALL_CODE) {
    return res.status(402).json(paywallPayload(error));
  }
  if (code === "UNAUTHORIZED") {
    return res.status(401).json({ error: error.message, code });
  }
  if (code === "NOT_FOUND") {
    return res.status(404).json({ error: error.message, code });
  }
  if (code === "FORBIDDEN") {
    return res.status(403).json({ error: error.message, code });
  }
  if (code) {
    return res.status(status).json({ error: error.message, code });
  }
  return null;
}

async function requirePeerSessionAccess(req, res) {
  const userId = String(req.user?.userId || req.user?._id || "").trim();
  if (!userId) {
    res.status(401).json({ error: "Unauthorized", code: "UNAUTHORIZED" });
    return null;
  }
  const access = await evaluatePeerSessionAccess({ userId, user: req.user });
  if (!access.allowed) {
    res.status(402).json(paywallPayload(access.error));
    return null;
  }
  return access;
}

router.get("/peer-sessions/types", (_req, res) => {
  return res.json({
    success: true,
    types: Object.values(PEER_SESSION_TYPES).map((t) => ({
      id: t.id,
      label: t.label,
      defaultMax: t.defaultMax,
      maxCap: t.maxCap,
    })),
  });
});

router.get("/peer-sessions/open", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const sessions = await listOpenPeerSessions({
      user: req.user,
      sessionType: req.query?.sessionType,
    });
    return res.json({ success: true, sessions });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] open failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to list open sessions" });
  }
});

router.get("/peer-sessions/mine", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const sessions = await listMyPeerSessions({ user: req.user });
    return res.json({ success: true, sessions });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] mine failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to list your sessions" });
  }
});

router.get("/peer-sessions/by-code/:inviteCode", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const session = await findPeerSessionByInviteCode({
      user: req.user,
      inviteCode: req.params.inviteCode,
    });
    return res.json({ success: true, session });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] by-code failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to find session by code" });
  }
});

router.get("/peer-sessions/:sessionId", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const session = await getPeerSession({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    return res.json({ success: true, session });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] get failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to load session" });
  }
});

router.post(
  "/peer-sessions",
  validateRequest(peerSessionCreateSchema),
  async (req, res) => {
    try {
      if (!(await requirePeerSessionAccess(req, res))) return undefined;
      const session = await createPeerSession({
        user: req.user,
        sessionType: req.body.sessionType,
        topic: req.body.topic,
        notes: req.body.notes,
        slotStart: req.body.slotStart,
        slotEnd: req.body.slotEnd,
        maxParticipants: req.body.maxParticipants,
        meetLink: req.body.meetLink,
      });
      recordDauActivitySafe(req.user, { action: "peer_session_create" });
      return res.status(201).json({ success: true, session });
    } catch (error) {
      if (mapPeerSessionError(res, error)) return undefined;
      console.error("[peer-sessions] create failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to create peer session" });
    }
  }
);

router.post(
  "/peer-sessions/join",
  validateRequest(peerSessionJoinSchema),
  async (req, res) => {
    try {
      if (!(await requirePeerSessionAccess(req, res))) return undefined;
      const session = await requestJoinPeerSession({
        user: req.user,
        sessionId: req.body.sessionId,
        note: req.body.note,
      });
      recordDauActivitySafe(req.user, { action: "peer_session_request" });
      return res.json({ success: true, session });
    } catch (error) {
      if (mapPeerSessionError(res, error)) return undefined;
      console.error("[peer-sessions] request join failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to request join" });
    }
  }
);

router.post(
  "/peer-sessions/:sessionId/accept",
  validateRequest(peerSessionRequestActionSchema),
  async (req, res) => {
    try {
      if (!(await requirePeerSessionAccess(req, res))) return undefined;
      const session = await acceptJoinRequest({
        user: req.user,
        sessionId: req.params.sessionId,
        requesterUserId: req.body.requesterUserId,
      });
      return res.json({ success: true, session });
    } catch (error) {
      if (mapPeerSessionError(res, error)) return undefined;
      console.error("[peer-sessions] accept failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to accept join request" });
    }
  }
);

router.post(
  "/peer-sessions/:sessionId/reject",
  validateRequest(peerSessionRequestActionSchema),
  async (req, res) => {
    try {
      if (!(await requirePeerSessionAccess(req, res))) return undefined;
      const session = await rejectJoinRequest({
        user: req.user,
        sessionId: req.params.sessionId,
        requesterUserId: req.body.requesterUserId,
      });
      return res.json({ success: true, session });
    } catch (error) {
      if (mapPeerSessionError(res, error)) return undefined;
      console.error("[peer-sessions] reject failed:", error?.message || error);
      return res.status(500).json({ error: "Failed to reject join request" });
    }
  }
);

router.post("/peer-sessions/:sessionId/cancel-request", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const session = await cancelJoinRequest({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    return res.json({ success: true, session });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] cancel-request failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to cancel join request" });
  }
});

router.post("/peer-sessions/:sessionId/cancel", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const session = await cancelPeerSession({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    return res.json({ success: true, session });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] cancel failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to cancel session" });
  }
});

router.post("/peer-sessions/:sessionId/leave", async (req, res) => {
  try {
    if (!(await requirePeerSessionAccess(req, res))) return undefined;
    const session = await leavePeerSession({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    return res.json({ success: true, session });
  } catch (error) {
    if (mapPeerSessionError(res, error)) return undefined;
    console.error("[peer-sessions] leave failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to leave session" });
  }
});

export default router;

