import { describe, expect, it } from "@jest/globals";
import User1 from "../../models/User1.js";
import {
  PRIVACY_POLICY_VERSION,
  TERMS_VERSION,
} from "../../config/privacyPolicy.js";
import {
  acceptPrivacyConsent,
  buildPrivacyConsentStatus,
  buildTermsConsentStatus,
  getPrivacyConsentStatus,
  getTermsConsentStatus,
  hasCurrentGeneralLegalConsent,
} from "../../services/privacyConsentService.js";

const currentLegal = {
  termsVersion: TERMS_VERSION,
};

describe("privacyConsentService", () => {
  it("buildPrivacyConsentStatus marks missing consent as needed", () => {
    const status = buildPrivacyConsentStatus(null);
    expect(status.needsConsent).toBe(true);
    expect(status.requiredPolicyVersion).toBe(PRIVACY_POLICY_VERSION);
    expect(status.acceptedAt).toBeNull();
  });

  it("buildTermsConsentStatus marks missing terms acceptance as needed without requiring stored defaults", () => {
    const status = buildTermsConsentStatus({
      privacyPolicyVersion: "2026-12-03c",
      privacyConsentAcceptedAt: new Date(),
    });
    expect(status.needsConsent).toBe(true);
    expect(status.requiredTermsVersion).toBe(TERMS_VERSION);
    expect(status.acceptedAt).toBeNull();
  });

  it("treats an existing record with only the previous privacy version as still needing consent", () => {
    const existing = {
      privacyConsentAcceptedAt: new Date(),
      privacyPolicyVersion: "2026-12-03c",
    };
    expect(buildPrivacyConsentStatus(existing).needsConsent).toBe(true);
    expect(hasCurrentGeneralLegalConsent(existing)).toBe(false);
  });

  it("acceptPrivacyConsent stores proof and clears needsConsent", async () => {
    const user = await User1.create({
      email: "privacy-student@example.com",
      username: "privacy-student",
      googleId: "g-privacy-1",
    });

    const before = await getPrivacyConsentStatus(user._id);
    expect(before.needsConsent).toBe(true);
    const beforeTerms = await getTermsConsentStatus(user._id);
    expect(beforeTerms.needsConsent).toBe(true);

    const result = await acceptPrivacyConsent(
      user._id,
      PRIVACY_POLICY_VERSION,
      currentLegal
    );
    expect(result.ok).toBe(true);
    expect(result.privacyConsent.needsConsent).toBe(false);
    expect(result.privacyConsent.policyVersion).toBe(PRIVACY_POLICY_VERSION);
    expect(result.privacyConsent.acceptedAt).toBeTruthy();
    expect(result.termsConsent.needsConsent).toBe(false);
    expect(result.termsConsent.termsVersion).toBe(TERMS_VERSION);

    const stored = await User1.findById(user._id)
      .select(
        "privacyConsentAcceptedAt privacyPolicyVersion termsAcceptedAt termsVersion"
      )
      .lean();
    expect(stored.privacyPolicyVersion).toBe(PRIVACY_POLICY_VERSION);
    expect(stored.privacyConsentAcceptedAt).toBeTruthy();
    expect(stored.termsVersion).toBe(TERMS_VERSION);
    expect(stored.termsAcceptedAt).toBeTruthy();
  });

  it("rejects mismatched policy version", async () => {
    const user = await User1.create({
      email: "privacy-student2@example.com",
      username: "privacy-student2",
      googleId: "g-privacy-2",
    });

    const result = await acceptPrivacyConsent(user._id, "1999-01-01", currentLegal);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("version_mismatch");
    expect(result.privacyConsent.needsConsent).toBe(true);
    expect(result.termsConsent.needsConsent).toBe(true);
  });

  it("rejects mismatched terms version", async () => {
    const user = await User1.create({
      email: "privacy-student2b@example.com",
      username: "privacy-student2b",
      googleId: "g-privacy-2b",
    });

    const result = await acceptPrivacyConsent(user._id, PRIVACY_POLICY_VERSION, {
      termsVersion: "1999-01-01",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("version_mismatch");
  });

  it("stores 18+ confirmation on the same user record as the privacy consent", async () => {
    const user = await User1.create({
      email: "privacy-student3@example.com",
      username: "privacy-student3",
      googleId: "g-privacy-3",
    });

    const result = await acceptPrivacyConsent(user._id, PRIVACY_POLICY_VERSION, {
      age18Confirmed: true,
      termsVersion: TERMS_VERSION,
    });
    expect(result.ok).toBe(true);
    expect(result.ageConfirmation.needsAgeConfirmation).toBe(false);

    const stored = await User1.findById(user._id)
      .select("age18PlusConfirmed age18PlusConfirmedAt privacyConsentAcceptedAt")
      .lean();
    expect(stored.age18PlusConfirmed).toBe(true);
    expect(stored.age18PlusConfirmedAt).toBeTruthy();
    expect(stored.privacyConsentAcceptedAt).toBeTruthy();
  });

  it("does not set 18+ when it was not affirmed", async () => {
    const user = await User1.create({
      email: "privacy-student4@example.com",
      username: "privacy-student4",
      googleId: "g-privacy-4",
    });
    const result = await acceptPrivacyConsent(
      user._id,
      PRIVACY_POLICY_VERSION,
      currentLegal
    );
    expect(result.ok).toBe(true);
    expect(result.ageConfirmation.needsAgeConfirmation).toBe(true);
  });

  it("does not rewrite an existing user's stored consent until they accept again", async () => {
    const user = await User1.create({
      email: "privacy-student5@example.com",
      username: "privacy-student5",
      googleId: "g-privacy-5",
      privacyConsentAcceptedAt: new Date("2026-12-03T00:00:00.000Z"),
      privacyPolicyVersion: "2026-12-03c",
    });

    const before = await User1.findById(user._id).lean();
    expect(before.privacyPolicyVersion).toBe("2026-12-03c");
    expect(before.termsVersion || "").toBe("");
    expect((await getPrivacyConsentStatus(user._id)).needsConsent).toBe(true);
    expect((await getTermsConsentStatus(user._id)).needsConsent).toBe(true);

    const afterRead = await User1.findById(user._id).lean();
    expect(afterRead.privacyPolicyVersion).toBe("2026-12-03c");
    expect(String(afterRead.privacyConsentAcceptedAt)).toBe(
      String(before.privacyConsentAcceptedAt)
    );
    expect(afterRead.termsAcceptedAt || null).toBe(before.termsAcceptedAt || null);
    expect(afterRead.termsVersion || "").toBe(before.termsVersion || "");
  });
});
