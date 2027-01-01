import {
  hasBehavioralCoachAccess,
  hasCategoryAccess,
  hasPaidCsMockTestAccess,
  alreadyOwnsPlan,
} from "../../services/billing/accessService.js";
import { PLAN_IDS } from "../../config/billingPlans.js";
import { summarizeEntitlements } from "../../services/billing/entitlementService.js";

describe("billing access helpers", () => {
  it("treats all-cards as every category", () => {
    expect(hasCategoryAccess({ allCards: true, categories: {} }, "fintech")).toBe(true);
  });

  it("unlocks every category for an active one-category purchase", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 86400000);
    const summary = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.CATEGORY,
          grants: { allCards: false, mocks: false, prepPath: false },
          categoryId: "fintech",
          expiresAt: later,
        },
      ],
      now
    );
    expect(summary.allCards).toBe(true);
    expect(hasCategoryAccess(summary, "fintech")).toBe(true);
    expect(hasCategoryAccess(summary, "product")).toBe(true);
  });

  it("treats an active PrepPath or mocks entitlement as covering all company cards", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 86400000);
    const summary = summarizeEntitlements(
      [
        {
          grants: { allCards: false, mocks: false, prepPath: true },
          expiresAt: later,
        },
      ],
      now
    );
    expect(summary.prepPath).toBe(true);
    expect(summary.allCards).toBe(true);
    expect(hasCategoryAccess(summary, "fintech")).toBe(true);
  });

  it("treats mocks or PrepPath catalog plans as already covering all cards", () => {
    expect(
      alreadyOwnsPlan(
        { allCards: true, mocks: true, prepPath: false, categories: {} },
        PLAN_IDS.CATEGORY
      )
    ).toBe(true);
    expect(
      alreadyOwnsPlan(
        { allCards: true, mocks: false, prepPath: true, categories: {} },
        PLAN_IDS.ALL_CARDS
      )
    ).toBe(true);
  });

  it("detects all-premium ownership only when every grant is active", () => {
    expect(
      alreadyOwnsPlan({ allCards: true, mocks: true, prepPath: false, categories: {} }, PLAN_IDS.ALL_PREMIUM)
    ).toBe(false);
    expect(
      alreadyOwnsPlan(
        { allCards: true, mocks: true, prepPath: true, peerSessions: false, categories: {} },
        PLAN_IDS.ALL_PREMIUM
      )
    ).toBe(false);
    expect(
      alreadyOwnsPlan(
        { allCards: true, mocks: true, prepPath: true, peerSessions: true, categories: {} },
        PLAN_IDS.ALL_PREMIUM
      )
    ).toBe(true);
  });

  it("unlocks peer sessions for All premium plan entitlements", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 86400000);
    const summary = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.ALL_PREMIUM,
          grants: { allCards: true, mocks: true, prepPath: true, peerSessions: true },
          expiresAt: later,
        },
      ],
      now
    );
    expect(summary.peerSessions).toBe(true);

    const legacy = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.ALL_PREMIUM,
          grants: { allCards: true, mocks: true, prepPath: true },
          expiresAt: later,
        },
      ],
      now
    );
    expect(legacy.peerSessions).toBe(true);

    const mocksOnly = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.MOCKS,
          grants: { allCards: true, mocks: true, prepPath: false, peerSessions: false },
          expiresAt: later,
        },
      ],
      now
    );
    expect(mocksOnly.peerSessions).toBe(false);
  });

  it("unlocks behavioural coach for category or all-cards entitlements", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 86400000);
    const categorySummary = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.CATEGORY,
          grants: { allCards: false, mocks: false, prepPath: false },
          categoryId: "fintech",
          expiresAt: later,
        },
      ],
      now
    );
    expect(categorySummary.behavioralCoach).toBe(true);
    expect(hasBehavioralCoachAccess(categorySummary)).toBe(true);
    expect(hasBehavioralCoachAccess({ allCards: true, categories: {} })).toBe(true);
    expect(hasBehavioralCoachAccess({ behavioralCoach: false, allCards: false, categories: {} })).toBe(
      false
    );
  });

  it("keeps a hiring-test review grant from unlocking every company card", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 86400000);
    const summary = summarizeEntitlements(
      [
        {
          planId: PLAN_IDS.ONLINE_TEST_REVIEW,
          grants: { allCards: false, mocks: false, prepPath: false },
          unlockedCompanyIds: ["6b0e67d7c5813c60bd730bac"],
          expiresAt: later,
        },
      ],
      now
    );
    expect(summary.allCards).toBe(false);
    expect(summary.unlockedCompanyIds).toEqual(["6b0e67d7c5813c60bd730bac"]);
    expect(hasCategoryAccess(summary, "fintech")).toBe(false);
  });

  it("unlocks paid CS mock tests for the ₹249 plan and every higher plan", () => {
    expect(hasPaidCsMockTestAccess({ allCards: true })).toBe(true);
    expect(hasPaidCsMockTestAccess({ prepPath: true })).toBe(true);
    expect(hasPaidCsMockTestAccess({ mocks: true })).toBe(true);
    expect(hasPaidCsMockTestAccess({ allCards: false, mocks: false, prepPath: false })).toBe(false);
  });
});
