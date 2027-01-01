import Entitlement from "../../models/Entitlement.js";
import {
  BILLING_DURATION_MONTHS,
  PLAN_IDS,
  getBillingPlan,
} from "../../config/billingPlans.js";

export function addMonths(date, months) {
  const d = new Date(date);
  const month = d.getMonth() + Number(months);
  d.setMonth(month);
  return d;
}

export async function listActiveEntitlements(userId, now = new Date()) {
  const id = String(userId || "").trim();
  if (!id) return [];
  return Entitlement.find({
    userId: id,
    expiresAt: { $gt: now },
  })
    .sort({ expiresAt: -1 })
    .lean();
}

export function summarizeEntitlements(rows, now = new Date()) {
  const list = Array.isArray(rows) ? rows : [];
  let allCardsUntil = null;
  let mocksUntil = null;
  let prepPathUntil = null;
  let behavioralCoachUntil = null;
  let peerSessionsUntil = null;
  const categories = {};
  const unlockedCompanyIds = new Set();

  const later = (current, next) => {
    if (!next) return current;
    if (!current) return next;
    return next > current ? next : current;
  };

  for (const row of list) {
    if (!(row.expiresAt instanceof Date) && row.expiresAt) {
      row.expiresAt = new Date(row.expiresAt);
    }
    if (!row.expiresAt || row.expiresAt <= now) continue;
    // Current ₹249 plan, and older one-category purchases, unlock every company
    // for the rest of that entitlement's term.
    const unlocksAllCards =
      row.grants?.allCards ||
      row.grants?.mocks ||
      row.grants?.prepPath ||
      row.planId === PLAN_IDS.CATEGORY ||
      Boolean(String(row.categoryId || "").trim());
    if (unlocksAllCards) {
      allCardsUntil = later(allCardsUntil, row.expiresAt);
    }
    if (row.grants?.mocks) mocksUntil = later(mocksUntil, row.expiresAt);
    if (row.grants?.prepPath) prepPathUntil = later(prepPathUntil, row.expiresAt);
    if (
      row.grants?.behavioralCoach ||
      row.grants?.allCards ||
      row.grants?.mocks ||
      row.grants?.prepPath ||
      unlocksAllCards
    ) {
      behavioralCoachUntil = later(behavioralCoachUntil, row.expiresAt);
    }
    // Explicit grant, or legacy All premium purchases before peerSessions existed on grants.
    if (row.grants?.peerSessions || row.planId === PLAN_IDS.ALL_PREMIUM) {
      peerSessionsUntil = later(peerSessionsUntil, row.expiresAt);
    }
    const categoryId = String(row.categoryId || "").trim();
    if (categoryId) {
      categories[categoryId] = later(categories[categoryId] || null, row.expiresAt);
    }
    for (const companyId of Array.isArray(row.unlockedCompanyIds) ? row.unlockedCompanyIds : []) {
      const id = String(companyId || "").trim();
      if (id) unlockedCompanyIds.add(id);
    }
  }

  return {
    allCards: Boolean(allCardsUntil),
    allCardsUntil,
    mocks: Boolean(mocksUntil),
    mocksUntil,
    prepPath: Boolean(prepPathUntil),
    prepPathUntil,
    behavioralCoach: Boolean(behavioralCoachUntil),
    behavioralCoachUntil,
    peerSessions: Boolean(peerSessionsUntil),
    peerSessionsUntil,
    categories,
    unlockedCompanyIds: [...unlockedCompanyIds],
  };
}

export async function grantEntitlementFromPlan({
  userId,
  planId,
  categoryId = "",
  paymentOrderId = null,
  razorpayPaymentId = "",
  now = new Date(),
  source = "razorpay",
}) {
  const plan = getBillingPlan(planId);
  if (!plan) {
    const err = new Error("Unknown plan");
    err.code = "UNKNOWN_PLAN";
    throw err;
  }

  const cat = plan.requiresCategory ? String(categoryId || "").trim() : "";
  if (plan.requiresCategory && !cat) {
    const err = new Error("Category is required");
    err.code = "CATEGORY_REQUIRED";
    throw err;
  }

  const startsAt = now;
  const expiresAt = addMonths(now, plan.durationMonths || BILLING_DURATION_MONTHS);

  return Entitlement.create({
    userId: String(userId),
    planId: plan.id,
    categoryId: cat,
    grants: {
      allCards: Boolean(plan.grants.allCards),
      mocks: Boolean(plan.grants.mocks),
      prepPath: Boolean(plan.grants.prepPath),
      behavioralCoach: Boolean(plan.grants.behavioralCoach),
      peerSessions: Boolean(plan.grants.peerSessions),
    },
    startsAt,
    expiresAt,
    paymentOrderId,
    razorpayPaymentId: String(razorpayPaymentId || ""),
    source,
  });
}
