import CompanyStatic from "../../models/CompanyStatic.js";
import InterviewSession from "../../models/InterviewSession.js";
import PrepPathPlan from "../../models/PrepPathPlan.js";
import BillingTrialUsage from "../../models/BillingTrialUsage.js";
import PracticeChallengeAttempt from "../../models/PracticeChallengeAttempt.js";
import BehavioralCoachAttempt from "../../models/BehavioralCoachAttempt.js";
import { classifyGeneralCompanyCategory } from "../../utils/generalCompanyCategory.js";
import {
  BEHAVIORAL_COACH_HOURLY_LIMIT,
  BEHAVIORAL_HOURLY_LIMIT_CODE,
  FREE_TIER_BEHAVIORAL_LIMIT,
  FREE_TIER_MOCK_LIMIT,
  FREE_TIER_PREP_PATH_LIMIT,
  MONTHLY_QUOTA_CODE,
  PAID_MOCKS_MONTHLY_LIMIT,
  PAID_PREP_PATH_MONTHLY_LIMIT,
  PAID_QUOTA_WINDOW_DAYS,
  PAYWALL_CODE,
  PAYWALL_FEATURES,
  PLAN_IDS,
  TEST_EMAIL_PREP_PATH_LIMIT,
} from "../../config/billingPlans.js";
import { listActiveEntitlements, summarizeEntitlements } from "./entitlementService.js";
import { isTeaserCompanyId } from "./teaserCompanies.js";
import { checkBehavioralCoachHourlyLimit } from "./behavioralCoachRateLimit.js";
import {
  TEST_EMAIL_LIMIT_CODE,
  getActiveTestEmail,
  usageAnchorFromGrant,
} from "../testEmailService.js";

const PAID_QUOTA_WINDOW_MS = PAID_QUOTA_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function asDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Earliest `startsAt` among active entitlements that grant `grantKey` (`mocks` | `prepPath`). */
export function earliestPaidGrantStartsAt(entitlements, grantKey, now = new Date()) {
  const key = String(grantKey || "").trim();
  if (!key) return null;
  let earliest = null;
  for (const row of Array.isArray(entitlements) ? entitlements : []) {
    const expiresAt = asDate(row?.expiresAt);
    if (!expiresAt || expiresAt <= now) continue;
    if (!row?.grants?.[key]) continue;
    const startsAt = asDate(row?.startsAt);
    if (!startsAt) continue;
    if (!earliest || startsAt < earliest) earliest = startsAt;
  }
  return earliest;
}

/**
 * Rolling 30-day window anchored at purchase (`startsAt`).
 * Period 0: [startsAt, startsAt+30d), period 1: next 30d, etc.
 */
export function paidQuotaWindow(anchorStart, now = new Date(), windowMs = PAID_QUOTA_WINDOW_MS) {
  const start = asDate(anchorStart);
  const current = asDate(now) || new Date();
  if (!start || !(windowMs > 0)) {
    return { windowStart: null, windowEnd: null, periodIndex: 0 };
  }
  const startMs = start.getTime();
  const nowMs = Math.max(current.getTime(), startMs);
  const periodIndex = Math.floor((nowMs - startMs) / windowMs);
  const windowStart = new Date(startMs + periodIndex * windowMs);
  const windowEnd = new Date(startMs + (periodIndex + 1) * windowMs);
  return { windowStart, windowEnd, periodIndex };
}

export function isBillingAdmin(user) {
  if (!user) return false;
  if (user.isAdminSession === true) return true;
  return String(user.role || "").trim().toLowerCase() === "admin";
}

export function createPaywallError({
  feature,
  message,
  suggestedPlans = [],
  categoryId = "",
} = {}) {
  const err = new Error(message || "This feature requires a paid plan.");
  err.code = PAYWALL_CODE;
  err.feature = feature;
  err.suggestedPlans = suggestedPlans;
  err.categoryId = categoryId;
  err.status = 402;
  return err;
}

export function createMonthlyQuotaError({ feature, message } = {}) {
  const err = new Error(
    message ||
      `Usage limit reached for this ${PAID_QUOTA_WINDOW_DAYS}-day period. Try again when your next window starts.`
  );
  err.code = MONTHLY_QUOTA_CODE;
  err.feature = feature;
  err.status = 429;
  return err;
}

export async function countPlatformMockStarts(userId) {
  const id = String(userId || "").trim();
  if (!id) return 0;
  return InterviewSession.countDocuments({
    userId: id,
    contentScope: "platform",
  });
}

export async function countPrepPathPlans(userId) {
  const id = String(userId || "").trim();
  if (!id) return 0;
  return PrepPathPlan.countDocuments({ userId: id });
}

export async function countPlatformMockStartsSince(userId, since) {
  const id = String(userId || "").trim();
  if (!id || !since) return 0;
  return InterviewSession.countDocuments({
    userId: id,
    contentScope: "platform",
    createdAt: { $gte: since },
  });
}

export async function countPrepPathPlansSince(userId, since) {
  const id = String(userId || "").trim();
  if (!id || !since) return 0;
  return PrepPathPlan.countDocuments({
    userId: id,
    createdAt: { $gte: since },
  });
}

export async function loadCompanyCategoryMeta(companyId) {
  const id = String(companyId || "").trim();
  if (!id) return null;
  const row = await CompanyStatic.findById(id)
    .select({ _id: 1, name: 1, logo: 1, business_model: 1 })
    .lean();
  if (!row) return null;
  const categoryId = classifyGeneralCompanyCategory(row.business_model);
  return {
    _id: String(row._id),
    name: String(row.name || "").trim(),
    logo: row.logo || "",
    business_model: row.business_model || "",
    categoryId,
  };
}

export function hasCategoryAccess(summary, categoryId) {
  if (summary?.allCards) return true;
  const cat = String(categoryId || "").trim();
  if (!cat) return false;
  return Boolean(summary?.categories?.[cat]);
}

export async function markFreeMockConsumed(userId) {
  const id = String(userId || "").trim();
  if (!id) return;
  await BillingTrialUsage.findOneAndUpdate(
    { userId: id },
    { $set: { freeMockConsumed: true, freeMockConsumedAt: new Date() } },
    { upsert: true }
  );
}

export async function markFreePrepConsumed(userId) {
  const id = String(userId || "").trim();
  if (!id) return;
  await BillingTrialUsage.findOneAndUpdate(
    { userId: id },
    { $set: { freePrepConsumed: true, freePrepConsumedAt: new Date() } },
    { upsert: true }
  );
}

export async function markFreeBehavioralConsumed(userId) {
  const id = String(userId || "").trim();
  if (!id) return;
  await BillingTrialUsage.findOneAndUpdate(
    { userId: id },
    { $set: { freeBehavioralConsumed: true, freeBehavioralConsumedAt: new Date() } },
    { upsert: true }
  );
}

function summaryWithoutPaidGrants() {
  return {
    allCards: false,
    allCardsUntil: null,
    mocks: false,
    mocksUntil: null,
    prepPath: false,
    prepPathUntil: null,
    behavioralCoach: false,
    behavioralCoachUntil: null,
    peerSessions: false,
    peerSessionsUntil: null,
    categories: {},
    unlockedCompanyIds: [],
  };
}

export function hasUnlockedCompanyId(summary, companyId) {
  const id = String(companyId || "").trim();
  if (!id) return false;
  const ids = Array.isArray(summary?.unlockedCompanyIds) ? summary.unlockedCompanyIds : [];
  return ids.some((value) => String(value) === id);
}

/** Unlimited behavioural coach: paid category unlock, all-cards plans, or explicit grant. */
export function hasBehavioralCoachAccess(summary) {
  if (summary?.behavioralCoach) return true;
  if (summary?.allCards) return true;
  const cats = summary?.categories || {};
  return Object.keys(cats).some((key) => Boolean(cats[key]));
}

/** ₹249 all-cards plan, and every higher paid plan, unlock Mock Tests 2 to 5. */
export function hasPaidCsMockTestAccess(summary) {
  return Boolean(summary?.allCards || summary?.mocks || summary?.prepPath);
}

export async function evaluateCsMockTestAccess({ userId, user, now = new Date() } = {}) {
  if (isBillingAdmin(user)) return { allowed: true, bypass: true, snapshot: null };
  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  if (hasPaidCsMockTestAccess(snapshot.summary)) {
    return { allowed: true, bypass: false, snapshot };
  }
  return {
    allowed: false,
    bypass: false,
    snapshot,
    error: createPaywallError({
      feature: PAYWALL_FEATURES.CS_MOCK_TESTS,
      message:
        "Mock Test 1 is free. Unlock Mock Tests 2 to 5 with the ₹249 plan, or any higher plan.",
      suggestedPlans: [PLAN_IDS.CATEGORY, PLAN_IDS.PREP_PATH, PLAN_IDS.MOCKS, PLAN_IDS.ALL_PREMIUM],
    }),
  };
}

function testEmailAccessPayload(grant, snapshot) {
  if (!grant || !snapshot?.isTestEmail) return null;
  return {
    active: true,
    expiresAt: grant.expiresAt,
    durationHours: Number(grant.durationHours) || null,
    mockRemaining: snapshot.freeMockRemaining,
    prepRemaining: snapshot.freePrepRemaining,
    challengeRemaining: snapshot.freeChallengeRemaining,
    behavioralRemaining: snapshot.freeBehavioralRemaining,
  };
}

export async function loadTestEmailAccess(user, now = new Date()) {
  if (isBillingAdmin(user) || !user?.email) return null;
  const grant = await getActiveTestEmail(user.email, now);
  if (!grant) return null;
  const userId = String(user.userId || user._id || "").trim();
  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  return testEmailAccessPayload(grant, snapshot);
}

export async function getGeneralAccessSnapshot(userId, now = new Date(), user = null) {
  const id = String(userId || "").trim();
  const grant =
    user?.email && !isBillingAdmin(user) ? await getActiveTestEmail(user.email, now) : null;
  const anchor = grant ? usageAnchorFromGrant(grant) : null;
  const sinceGrant = anchor ? { $gte: anchor } : null;

  const [entitlements, mockStarts, prepPlans, trial, challengeStarts, behavioralStarts] =
    await Promise.all([
      listActiveEntitlements(id, now),
      grant
        ? InterviewSession.countDocuments({
            userId: id,
            contentScope: "platform",
            createdAt: sinceGrant,
          })
        : countPlatformMockStarts(id),
      grant
        ? PrepPathPlan.countDocuments({ userId: id, createdAt: sinceGrant })
        : countPrepPathPlans(id),
      BillingTrialUsage.findOne({ userId: id }).lean(),
      grant
        ? PracticeChallengeAttempt.countDocuments({
            userId: id,
            status: "submitted",
            createdAt: sinceGrant,
          })
        : Promise.resolve(0),
      grant
        ? BehavioralCoachAttempt.countDocuments({ userId: id, createdAt: sinceGrant })
        : BehavioralCoachAttempt.countDocuments({ userId: id }),
    ]);

  const summary = grant ? summaryWithoutPaidGrants() : summarizeEntitlements(entitlements, now);
  const unlimitedBehavioralCoach = grant ? false : hasBehavioralCoachAccess(summary);
  const behavioralMarked =
    Boolean(grant) &&
    trial?.freeBehavioralConsumedAt &&
    new Date(trial.freeBehavioralConsumedAt) >= anchor;
  // Free tier: ONLY BillingTrialUsage.freeMockConsumed === true counts.
  // Do not treat existing/abandoned InterviewSession rows as consuming the free mock.
  // Test-email grants still use platform session starts within the grant window.
  const freeMockConsumed = trial?.freeMockConsumed === true;
  const mockUsed = grant ? mockStarts > 0 : freeMockConsumed;
  const freeMockRemaining = summary.mocks
    ? 0
    : mockUsed
      ? 0
      : FREE_TIER_MOCK_LIMIT;
  const freePrepLimit = grant ? TEST_EMAIL_PREP_PATH_LIMIT : FREE_TIER_PREP_PATH_LIMIT;
  const freePrepRemaining = summary.prepPath
    ? 0
    : Math.max(0, freePrepLimit - Math.max(0, Number(prepPlans) || 0));
  const challengeUsed = grant ? challengeStarts > 0 : false;
  const behavioralUsed = grant
    ? behavioralStarts > 0 || behavioralMarked
    : Boolean(trial?.freeBehavioralConsumed) || behavioralStarts > 0;
  const freeBehavioralRemaining = unlimitedBehavioralCoach
    ? 0
    : behavioralUsed
      ? 0
      : FREE_TIER_BEHAVIORAL_LIMIT;

  const mocksPurchaseAt = grant ? null : earliestPaidGrantStartsAt(entitlements, "mocks", now);
  const prepPurchaseAt = grant ? null : earliestPaidGrantStartsAt(entitlements, "prepPath", now);
  const mocksWindow =
    summary.mocks && mocksPurchaseAt ? paidQuotaWindow(mocksPurchaseAt, now) : null;
  const prepWindow =
    summary.prepPath && prepPurchaseAt ? paidQuotaWindow(prepPurchaseAt, now) : null;

  const [windowMocks, windowPrep] = await Promise.all([
    mocksWindow?.windowStart
      ? countPlatformMockStartsSince(id, mocksWindow.windowStart)
      : Promise.resolve(0),
    prepWindow?.windowStart
      ? countPrepPathPlansSince(id, prepWindow.windowStart)
      : Promise.resolve(0),
  ]);

  const paidMocksMonthlyUsed = Math.max(0, Number(windowMocks) || 0);
  const paidPrepMonthlyUsed = Math.max(0, Number(windowPrep) || 0);
  const paidMocksMonthlyRemaining = summary.mocks
    ? Math.max(0, PAID_MOCKS_MONTHLY_LIMIT - paidMocksMonthlyUsed)
    : null;
  const paidPrepMonthlyRemaining = summary.prepPath
    ? Math.max(0, PAID_PREP_PATH_MONTHLY_LIMIT - paidPrepMonthlyUsed)
    : null;
  return {
    entitlements: grant ? [] : entitlements,
    summary,
    mockStarts,
    prepPlans,
    freeMockRemaining,
    freeMockConsumed: grant ? mockUsed : freeMockConsumed,
    freePrepRemaining,
    /** Has paid mocks entitlement (still subject to rolling 30-day cap). */
    unlimitedMocks: summary.mocks,
    /** Has paid PrepPath entitlement (still subject to rolling 30-day cap). */
    unlimitedPrepPath: summary.prepPath,
    paidQuotaWindowDays: PAID_QUOTA_WINDOW_DAYS,
    paidMocksMonthlyLimit: summary.mocks ? PAID_MOCKS_MONTHLY_LIMIT : null,
    paidMocksMonthlyUsed: summary.mocks ? paidMocksMonthlyUsed : null,
    paidMocksMonthlyRemaining,
    paidMocksQuotaWindowStart: mocksWindow?.windowStart || null,
    paidMocksQuotaWindowEnd: mocksWindow?.windowEnd || null,
    paidPrepMonthlyLimit: summary.prepPath ? PAID_PREP_PATH_MONTHLY_LIMIT : null,
    paidPrepMonthlyUsed: summary.prepPath ? paidPrepMonthlyUsed : null,
    paidPrepMonthlyRemaining,
    paidPrepQuotaWindowStart: prepWindow?.windowStart || null,
    paidPrepQuotaWindowEnd: prepWindow?.windowEnd || null,
    unlimitedBehavioralCoach,
    unlimitedPeerSessions: summary.peerSessions === true,
    isTestEmail: Boolean(grant),
    testEmailExpiresAt: grant?.expiresAt || null,
    testEmailDurationHours: grant ? Number(grant.durationHours) || null : null,
    freeChallengeRemaining: grant ? (challengeUsed ? 0 : 1) : null,
    freeBehavioralRemaining,
    hasAnyPaidPlan:
      Boolean(
        (entitlements || []).some((row) => String(row?.planId || "") !== PLAN_IDS.ONLINE_TEST_REVIEW)
      ) && !grant,
  };
}

/**
 * Peer sessions are All premium (₹599) only — no free tier.
 */
export async function evaluatePeerSessionAccess({ userId, user, now = new Date() }) {
  if (isBillingAdmin(user)) {
    return { allowed: true, bypass: true, snapshot: null };
  }
  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  if (snapshot.unlimitedPeerSessions) {
    return { allowed: true, bypass: false, snapshot };
  }
  return {
    allowed: false,
    bypass: false,
    snapshot,
    error: createPaywallError({
      feature: PAYWALL_FEATURES.PEER_SESSIONS,
      message:
        "Peer sessions are included in All premium features. Unlock the ₹599 plan to create and join peer sessions.",
      suggestedPlans: [PLAN_IDS.ALL_PREMIUM],
    }),
  };
}

export async function evaluateCompanyCardAccess({ userId, companyId, user, now = new Date() }) {
  if (isBillingAdmin(user)) {
    return { allowed: true, isTeaser: false, bypass: true, company: null, snapshot: null };
  }
  const company = await loadCompanyCategoryMeta(companyId);
  if (!company) {
    const err = new Error("Company not found");
    err.code = "COMPANY_NOT_FOUND";
    err.status = 404;
    throw err;
  }
  const isTeaser = await isTeaserCompanyId(company._id);
  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  if (
    isTeaser ||
    hasCategoryAccess(snapshot.summary, company.categoryId) ||
    hasUnlockedCompanyId(snapshot.summary, company._id)
  ) {
    return { allowed: true, isTeaser, bypass: false, company, snapshot };
  }
  return {
    allowed: false,
    isTeaser: false,
    bypass: false,
    company,
    snapshot,
    error: createPaywallError({
      feature: PAYWALL_FEATURES.COMPANY_DETAIL,
      message:
        "Unlock all company cards. The first card in each category stays free.",
      suggestedPlans: [
        PLAN_IDS.CATEGORY,
        PLAN_IDS.PREP_PATH,
        PLAN_IDS.MOCKS,
        PLAN_IDS.ALL_PREMIUM,
      ],
      categoryId: company.categoryId,
    }),
  };
}

export async function evaluateMockAccess({ userId, companyId, user, now = new Date() }) {
  const card = await evaluateCompanyCardAccess({ userId, companyId, user, now });
  if (card.bypass) {
    return { ...card, mockAllowed: true, error: null };
  }
  if (card.snapshot?.unlimitedMocks) {
    const left = Number(card.snapshot?.paidMocksMonthlyRemaining);
    if (Number.isFinite(left) && left <= 0) {
      return {
        ...card,
        mockAllowed: false,
        error: createMonthlyQuotaError({
          feature: PAYWALL_FEATURES.MOCKS,
          message: `AI mock limit reached (${PAID_MOCKS_MONTHLY_LIMIT} every ${PAID_QUOTA_WINDOW_DAYS} days from purchase). Try again when your next ${PAID_QUOTA_WINDOW_DAYS}-day window starts.`,
        }),
      };
    }
    return { ...card, mockAllowed: true, error: null };
  }
  // Free tier / test-email: one mock of any company while remaining > 0.
  const remaining = Number(card.snapshot?.freeMockRemaining);
  if (Number.isFinite(remaining) && remaining > 0) {
    return { ...card, mockAllowed: true, error: null };
  }
  // Belt-and-suspenders: never tell a free user their mock is used if the flag is still false.
  if (!card.snapshot?.isTestEmail && card.snapshot?.freeMockConsumed !== true) {
    return { ...card, mockAllowed: true, error: null };
  }
  return {
    ...card,
    mockAllowed: false,
    error: createPaywallError({
      feature: PAYWALL_FEATURES.MOCKS,
      message: card.snapshot?.isTestEmail
        ? "This test email includes one AI mock interview, and that interview has already been used."
        : "Your free AI mock interview has been used. Unlock AI mocks (up to 10 every 30 days) to continue.",
      suggestedPlans: card.snapshot?.isTestEmail ? [] : [PLAN_IDS.MOCKS, PLAN_IDS.ALL_PREMIUM],
      categoryId: card.company?.categoryId || "",
    }),
  };
}

export async function evaluatePrepPathAccess({ userId, companyId, user, now = new Date() }) {
  const card = await evaluateCompanyCardAccess({ userId, companyId, user, now });
  if (!card.allowed) {
    const prepOwned = Boolean(card.snapshot?.unlimitedPrepPath);
    return {
      ...card,
      prepAllowed: false,
      error: createPaywallError({
        feature: PAYWALL_FEATURES.COMPANY_DETAIL,
        message: prepOwned
          ? "Your PrepPath subscription is active. Unlock all company cards to generate a plan for this company. The first card in each category stays free."
          : "Unlock all company cards, or PrepPath (that plan includes every company). The first card in each category stays free.",
        suggestedPlans: [PLAN_IDS.CATEGORY, PLAN_IDS.PREP_PATH, PLAN_IDS.ALL_PREMIUM],
        categoryId: card.company?.categoryId || card.error?.categoryId || "",
      }),
    };
  }
  if (card.bypass) {
    return { ...card, prepAllowed: true };
  }
  if (card.snapshot?.unlimitedPrepPath) {
    const left = Number(card.snapshot?.paidPrepMonthlyRemaining);
    if (Number.isFinite(left) && left <= 0) {
      return {
        ...card,
        prepAllowed: false,
        error: createMonthlyQuotaError({
          feature: PAYWALL_FEATURES.PREP_PATH,
          message: `PrepPath limit reached (${PAID_PREP_PATH_MONTHLY_LIMIT} plans every ${PAID_QUOTA_WINDOW_DAYS} days from purchase). Try again when your next ${PAID_QUOTA_WINDOW_DAYS}-day window starts.`,
        }),
      };
    }
    return { ...card, prepAllowed: true };
  }
  if (card.snapshot?.freePrepRemaining > 0) {
    return { ...card, prepAllowed: true };
  }
  return {
    ...card,
    prepAllowed: false,
    error: createPaywallError({
      feature: PAYWALL_FEATURES.PREP_PATH,
      message: card.snapshot?.isTestEmail
        ? "This test email includes one PrepPath, and that plan has already been generated."
        : "Your free PrepPath plans have been used. Unlock PrepPath (up to 10 every 30 days) to generate more.",
      suggestedPlans: card.snapshot?.isTestEmail ? [] : [PLAN_IDS.PREP_PATH, PLAN_IDS.ALL_PREMIUM],
      categoryId: card.company?.categoryId || "",
    }),
  };
}

export function alreadyOwnsPlan(summary, planId, categoryId = "") {
  const id = String(planId || "").trim();
  if (id === PLAN_IDS.ALL_PREMIUM) {
    return Boolean(
      summary.allCards && summary.mocks && summary.prepPath && summary.peerSessions
    );
  }
  if (id === PLAN_IDS.ALL_CARDS) return Boolean(summary.allCards);
  if (id === PLAN_IDS.MOCKS) return Boolean(summary.mocks);
  if (id === PLAN_IDS.PREP_PATH) return Boolean(summary.prepPath);
  if (id === PLAN_IDS.MOCKS_PREP) return Boolean(summary.mocks && summary.prepPath);
  if (id === PLAN_IDS.CATEGORY) {
    return Boolean(summary.allCards);
  }
  return false;
}

export async function evaluateTestEmailOnceFeature({ userId, user, feature, now = new Date() }) {
  if (isBillingAdmin(user)) return { limited: false, allowed: true, snapshot: null };
  const grant = await getActiveTestEmail(user?.email, now);
  if (!grant) return { limited: false, allowed: true, snapshot: null };
  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  if (!snapshot.isTestEmail) return { limited: false, allowed: true, snapshot };
  const remaining =
    feature === "challenge" ? snapshot.freeChallengeRemaining : snapshot.freeBehavioralRemaining;
  if (remaining > 0) return { limited: true, allowed: true, snapshot };
  const message =
    feature === "challenge"
      ? "This test email includes one practice challenge, and that challenge has already been submitted."
      : "This test email includes one behavioural coach session, and that session has already been used.";
  const error = createPaywallError({
    feature,
    message,
    suggestedPlans: [],
  });
  error.code = TEST_EMAIL_LIMIT_CODE;
  return { limited: true, allowed: false, snapshot, error };
}

/**
 * Free tier: 1 lifetime question+eval.
 * Paid (category / all-cards / explicit grant): unlimited, rate-limited to 3 starts/hour.
 * Test emails: 1 session for the grant window.
 */
export async function evaluateBehavioralCoachAccess({ userId, user, now = new Date() }) {
  if (isBillingAdmin(user)) {
    return {
      allowed: true,
      limited: false,
      unlimited: true,
      consumeFree: false,
      snapshot: null,
    };
  }

  const testGate = await evaluateTestEmailOnceFeature({
    userId,
    user,
    feature: "behavioral",
    now,
  });
  if (testGate.limited) {
    return {
      allowed: testGate.allowed,
      limited: true,
      unlimited: false,
      consumeFree: testGate.allowed,
      snapshot: testGate.snapshot,
      error: testGate.error,
    };
  }

  const snapshot = await getGeneralAccessSnapshot(userId, now, user);
  if (snapshot.unlimitedBehavioralCoach) {
    const rate = await checkBehavioralCoachHourlyLimit(userId, now);
    if (!rate.allowed) {
      const error = new Error(
        `You can generate up to ${BEHAVIORAL_COACH_HOURLY_LIMIT} behavioural coach questions per hour. Try again in about ${Math.max(1, Math.ceil((rate.retryAfterSec || 0) / 60))} minute(s).`
      );
      error.code = BEHAVIORAL_HOURLY_LIMIT_CODE;
      error.status = 429;
      error.retryAfterSec = rate.retryAfterSec;
      return {
        allowed: false,
        limited: false,
        unlimited: true,
        consumeFree: false,
        snapshot,
        error,
        rate,
      };
    }
    return {
      allowed: true,
      limited: false,
      unlimited: true,
      consumeFree: false,
      snapshot,
      rate,
    };
  }

  if (snapshot.freeBehavioralRemaining > 0) {
    return {
      allowed: true,
      limited: true,
      unlimited: false,
      consumeFree: true,
      snapshot,
    };
  }

  const error = createPaywallError({
    feature: PAYWALL_FEATURES.BEHAVIORAL_COACH,
    message:
      "Your free behavioural coach question has been used. Unlock all company cards (or a higher plan) for unlimited coach practice.",
    suggestedPlans: [PLAN_IDS.CATEGORY, PLAN_IDS.ALL_PREMIUM],
  });
  return {
    allowed: false,
    limited: true,
    unlimited: false,
    consumeFree: false,
    snapshot,
    error,
  };
}

export function paywallPayload(error) {
  return {
    error: error?.message || "This feature requires a paid plan.",
    code: PAYWALL_CODE,
    feature: error?.feature || PAYWALL_FEATURES.COMPANY_DETAIL,
    suggestedPlans: Array.isArray(error?.suggestedPlans) ? error.suggestedPlans : [],
    categoryId: error?.categoryId || "",
  };
}
