import express from "express";
import jwt from "jsonwebtoken";
import passport from "passport";
import { config, urls, messages, adminIdentityFromEmail, isPlatformOwnerEmail } from "../config/constants.js";
import { isRvceCollegeEmail } from "../utils/collegeScope.js";
import authJWT from "../middleware/authJWT.js";
import validateRequest from "../middleware/validateRequest.js";
import { buildJwtPayloadFromUser } from "../utils/jwtUserClaims.js";
import User1 from "../models/User1.js";
import { normalizePlacementClusterQuery } from "../utils/placementCluster.js";
import {
  blockedLoginInterestSchema,
  collegeEnrollmentInterestSchema,
  collegeOnboardingRequestSchema,
  privacyConsentAcceptSchema,
  featureConsentAcceptSchema,
  age18PlusConfirmSchema,
  completePendingPrivacySchema,
} from "../validations/auth.validation.js";
import {
  signBlockedLoginIntentToken,
  submitBlockedLoginInterest,
  submitCollegeEnrollmentInterest,
} from "../services/blockedLoginAttempts.js";
import { signGeneralWhitelistIntent } from "../utils/generalWhitelistIntent.js";
import {
  GENERAL_WHITELIST_STORAGE_CONSENT_LABEL,
  submitGeneralWhitelistRequest,
} from "../services/generalLoginDomainService.js";
import { createCollegeOnboardingRequest } from "../services/collegeOnboardingService.js";
import { getCollegeFeaturesForUser } from "../services/collegeFeatureConfigService.js";
import { isProductionLoginAllowed } from "../utils/productionLoginLock.js";
import { loadTestEmailAccess } from "../services/billing/accessService.js";
import { resolveCampusAccess } from "../services/campusAccessService.js";
import {
  acceptPrivacyConsent,
  buildPrivacyConsentStatus,
  buildTermsConsentStatus,
  getPrivacyConsentStatus,
  getTermsConsentStatus,
} from "../services/privacyConsentService.js";
import {
  acceptFeatureConsent,
  buildAllFeatureConsentStatuses,
  getFeatureConsentStatuses,
} from "../services/featureConsentService.js";
import {
  acceptAge18PlusConfirmation,
  buildAgeConfirmationStatus,
  getAgeConfirmationStatus,
} from "../services/ageConfirmationService.js";
import {
  PENDING_PRIVACY_COOKIE,
  PENDING_PRIVACY_REASON,
  completePendingPrivacyRegistration,
  pendingPrivacyCookieOptions,
  signPendingPrivacyRegistration,
} from "../services/pendingPrivacyRegistration.js";
import {
  SESSION_COOKIE_MAX_AGE_MS,
  SESSION_JWT_EXPIRES_IN,
  bumpTokenVersionByUserId,
} from "../utils/sessionAuth.js";

const router = express.Router();

const OAUTH_COOKIE_MAX_AGE_MS = 10 * 60 * 1000;

const oauthCookieOptions = () => ({
  httpOnly: true,
  maxAge: OAUTH_COOKIE_MAX_AGE_MS,
  sameSite: "lax",
  path: "/",
  secure: config.NODE_ENV === "production",
});

const getClientBaseUrl = (req) => {
  const cookieOrigin = req.cookies?.oauth_client_origin;
  if (cookieOrigin && config.CORS_ORIGINS.includes(cookieOrigin)) {
    return cookieOrigin;
  }

  const host = req.get("x-forwarded-host") || req.get("host");
  const proto = req.get("x-forwarded-proto") || req.protocol;

  if (!host) {
    return urls.CLIENT_URL;
  }

  // Local dev: OAuth callback hits the API host (legacy :7779 or split :7778/:7777); send the browser to Vite.
  if (
    host.includes("localhost:7779") ||
    host.includes("127.0.0.1:7779") ||
    host.includes("localhost:7778") ||
    host.includes("127.0.0.1:7778") ||
    host.includes("localhost:7777") ||
    host.includes("127.0.0.1:7777")
  ) {
    return config.FRONTEND_URL;
  }

  return `${proto}://${host}`;
};

const redirectToAuthCallback = (req, res, query) => {
  const clientUrl = getClientBaseUrl(req);
  res.clearCookie("oauth_client_origin", { path: "/" });
  res.clearCookie("oauth_flow", { path: "/" });
  res.clearCookie("age18_confirmed", { path: "/" });
  return res.redirect(`${clientUrl}${urls.FRONTEND_AUTH_CALLBACK_PATH}?${query}`);
};

const parseAge18QueryFlag = (req) => {
  const raw = String(req.query?.age18 || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
};

const JWT_COOKIE_MAX_AGE_MS = SESSION_COOKIE_MAX_AGE_MS;

/** Must match set + clear options or browsers keep the JWT after logout. */
const tokenCookieOptions = (overrides = {}) => ({
  httpOnly: true,
  secure: config.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
  ...overrides,
});

const clearTokenCookie = (res) => {
  const base = tokenCookieOptions();
  res.clearCookie("token", base);
  // Extra expire for stubborn browsers / mismatched prior Set-Cookie attrs.
  res.cookie("token", "", { ...base, maxAge: 0, expires: new Date(0) });
  // Cover secure-flag mismatches (e.g. cookie set in prod, cleared in mixed envs).
  res.clearCookie("token", { path: "/", sameSite: "lax", secure: true });
  res.clearCookie("token", { path: "/", sameSite: "lax", secure: false });
  res.clearCookie("token", { path: "/" });
};

const setTokenCookie = (res, user, options = {}) => {
  if (!config.JWT_SECRET) {
    console.warn("JWT_SECRET is not set; skipping token cookie");
    return;
  }
  const previousLastLoginAt =
    options.previousLastLoginAt ?? user?.$locals?.previousLastLoginAt ?? null;
  const payload = buildJwtPayloadFromUser(user, {
    ...options,
    previousLastLoginAt,
  });
  const token = jwt.sign(payload, config.JWT_SECRET, {
    expiresIn: SESSION_JWT_EXPIRES_IN,
  });
  res.cookie(
    "token",
    token,
    tokenCookieOptions({ maxAge: JWT_COOKIE_MAX_AGE_MS })
  );
  console.log("JWT issued for user");
};

const captureOAuthClientOrigin = (req, res, next) => {
  const referer = req.get("referer");
  if (referer) {
    try {
      const origin = new URL(referer).origin;
      if (config.CORS_ORIGINS.includes(origin)) {
        res.cookie("oauth_client_origin", origin, oauthCookieOptions());
      }
    } catch {
      // Ignore invalid referer values.
    }
  }
  next();
};

const setOAuthFlowCookie = (flow) => (req, res, next) => {
  res.cookie("oauth_flow", flow, oauthCookieOptions());
  next();
};

const clearOAuthFlow = (req, res, next) => {
  res.clearCookie("oauth_flow", { path: "/" });
  next();
};


router.get("/google", captureOAuthClientOrigin, (req, res, next) => {
  const intent = String(req.query?.intent || "")
    .trim()
    .toLowerCase();
  const campusFlow = intent === "campus" || intent === "spc";
  if (campusFlow) {
    res.cookie("oauth_flow", intent, oauthCookieOptions());
  } else {
    res.clearCookie("oauth_flow", { path: "/" });
  }
  if (parseAge18QueryFlag(req)) {
    res.cookie("age18_confirmed", "1", oauthCookieOptions());
  } else {
    res.clearCookie("age18_confirmed", { path: "/" });
  }
  const googleOpts = {
    session: false,
    scope: ["profile", "email"],
    // Default to account picker so an existing Google session cannot silently
    // complete login. Callers may pass prompt=none only if they truly want SSO.
    prompt:
      String(req.query?.prompt || "select_account").trim() || "select_account",
  };
  return passport.authenticate("google", googleOpts)(req, res, next);
});

router.get("/google/admin", captureOAuthClientOrigin, (req, res, next) => {
  const intent = String(req.query?.intent || "")
    .trim()
    .toLowerCase();
  const flow = intent === "platform" ? "platform_admin" : "admin";
  res.cookie("oauth_flow", flow, oauthCookieOptions());
  if (parseAge18QueryFlag(req)) {
    res.cookie("age18_confirmed", "1", oauthCookieOptions());
  } else {
    res.clearCookie("age18_confirmed", { path: "/" });
  }
  return passport.authenticate("google", {
    session: false,
    scope: ["profile", "email"],
    prompt:
      String(req.query?.prompt || "select_account").trim() || "select_account",
  })(req, res, next);
});

router.get(
  "/google/signup",
  captureOAuthClientOrigin,
  setOAuthFlowCookie("signup"),
  (req, res, next) => {
    if (parseAge18QueryFlag(req)) {
      res.cookie("age18_confirmed", "1", oauthCookieOptions());
    } else {
      res.clearCookie("age18_confirmed", { path: "/" });
    }
    return next();
  },
  passport.authenticate("google", {
    session: false,
    scope: ["profile", "email"],
    prompt: "select_account",
  })
);


router.get(
  "/google/callback",
  (req, res, next) => {
    passport.authenticate("google", { session: false }, async (err, user, info) => {
      if (err) {
        return redirectToAuthCallback(req, res, "login=failed");
      }
      if (!user) {
        if (info && info.reason === "closed") {
          return redirectToAuthCallback(req, res, "login=failed&reason=closed");
        }
        if (info && info.reason === "email_unverified") {
          return redirectToAuthCallback(
            req,
            res,
            "login=failed&reason=email_unverified"
          );
        }
        if (info && info.reason === "disposable_email") {
          return redirectToAuthCallback(
            req,
            res,
            "login=failed&reason=disposable_email"
          );
        }
        if (info && info.reason === "login_limit") {
          return redirectToAuthCallback(
            req,
            res,
            "login=failed&reason=login_limit"
          );
        }
        if (info && info.reason === "general_domain") {
          let query = "login=failed&reason=general_domain";
          try {
            const intent = signGeneralWhitelistIntent(info.whitelistProfile || {});
            query += `&whitelist_intent=${encodeURIComponent(intent)}`;
          } catch (signErr) {
            console.warn(
              "[general-whitelist] intent token skipped",
              signErr?.message || signErr
            );
          }
          return redirectToAuthCallback(req, res, query);
        }
        if (info && info.reason === "domain") {
          let query = "login=failed&reason=domain";
          const attemptId = info.attemptId ? String(info.attemptId).trim() : "";
          if (attemptId) {
            try {
              const intent = signBlockedLoginIntentToken(attemptId);
              query += `&blocked_intent=${encodeURIComponent(intent)}`;
            } catch (signErr) {
              console.warn(
                "[blocked-login] intent token skipped",
                signErr?.message || signErr
              );
            }
          }
          return redirectToAuthCallback(req, res, query);
        }
        if (info && info.reason === "not_allowed") {
          return redirectToAuthCallback(req, res, "login=failed&reason=not_allowed");
        }
        if (info && info.reason === "not_found") {
          return redirectToAuthCallback(req, res, "login=failed&reason=not_found");
        }
        if (info && info.reason === PENDING_PRIVACY_REASON) {
          try {
            const pendingToken = signPendingPrivacyRegistration(
              info.pendingProfile || {}
            );
            res.cookie(
              PENDING_PRIVACY_COOKIE,
              pendingToken,
              pendingPrivacyCookieOptions()
            );
            return redirectToAuthCallback(req, res, "pending_privacy=1");
          } catch (pendingErr) {
            console.error(
              "pending privacy registration cookie failed:",
              pendingErr?.message || pendingErr
            );
            return redirectToAuthCallback(
              req,
              res,
              "login=failed&reason=privacy_pending_failed"
            );
          }
        }
        return redirectToAuthCallback(req, res, "login=failed");
      }

      if (!(await isProductionLoginAllowed(user.email))) {
        return redirectToAuthCallback(req, res, "login=failed&reason=closed");
      }

      const signedInIdentity = adminIdentityFromEmail(user.email);
      if (signedInIdentity) {
        setTokenCookie(res, user, {
          isAdminSession: true,
          adminScope: signedInIdentity.adminScope,
          isSuperAdmin: signedInIdentity.isSuperAdmin,
        });
        return redirectToAuthCallback(
          req,
          res,
          signedInIdentity.isSuperAdmin
            ? "login=success&admin=true&scope=platform"
            : "login=success&admin=true"
        );
      }

      const flow = req.cookies?.oauth_flow || "";
      const isPlatformAdminLogin = flow === "platform_admin";
      const isAdminLogin = flow === "admin" || isPlatformAdminLogin;
      const isSignup = flow === "signup";

      if (isAdminLogin) {
        const identity = adminIdentityFromEmail(user.email);
        if (!identity) {
          return redirectToAuthCallback(req, res, "login=failed&reason=not_admin");
        }
        if (isPlatformAdminLogin && !identity.isSuperAdmin) {
          return redirectToAuthCallback(req, res, "login=failed&reason=not_admin");
        }
        setTokenCookie(res, user, {
          isAdminSession: true,
          adminScope: identity.adminScope,
          isSuperAdmin: identity.isSuperAdmin,
        });
        return redirectToAuthCallback(
          req,
          res,
          identity.isSuperAdmin
            ? "login=success&admin=true&scope=platform"
            : "login=success&admin=true"
        );
      }

      setTokenCookie(res, user, { isAdminSession: false });

      const campusCollegeUnlisted =
        flow === "campus" &&
        !isRvceCollegeEmail(user.email) &&
        !isPlatformOwnerEmail(user.email);
      const campusQuery = campusCollegeUnlisted ? "&campus=unlisted" : "";

      if (isSignup) {
        return redirectToAuthCallback(req, res, `signup=success${campusQuery}`);
      }
      return redirectToAuthCallback(req, res, `login=success${campusQuery}`);
    })(req, res, next);
  }
);


router.post(
  "/blocked-login-interest",
  validateRequest(blockedLoginInterestSchema),
  async (req, res) => {
    try {
      const result = await submitBlockedLoginInterest({
        token: req.body.token,
        collegeName: req.body.collegeName,
        wantsPlatformAtCollege: req.body.wantsPlatformAtCollege,
      });
      return res.json({ success: true, ...result });
    } catch (err) {
      const code = err?.code;
      if (code === "INVALID_TOKEN") {
        return res.status(401).json({ error: "This form link has expired. Please try signing in again." });
      }
      if (code === "INVALID_COLLEGE") {
        return res.status(400).json({ error: err.message || "Invalid response" });
      }
      if (code === "NOT_FOUND") {
        return res.status(404).json({ error: err.message || "Attempt not found" });
      }
      console.error("POST /api/auth/blocked-login-interest:", err?.message || err);
      return res.status(500).json({ error: "Failed to save your response" });
    }
  }
);

/** General-dashboard domain reject → optional whitelist request (consent required). */
router.post("/general-whitelist-request", async (req, res) => {
  try {
    const result = await submitGeneralWhitelistRequest({
      token: req.body?.token,
      storageConsent: req.body?.storageConsent,
    });
    return res.json({
      success: true,
      consentLabel: GENERAL_WHITELIST_STORAGE_CONSENT_LABEL,
      ...result,
    });
  } catch (err) {
    const code = err?.code;
    const status = Number(err?.status) || 500;
    if (code === "INVALID_TOKEN") {
      return res
        .status(401)
        .json({ error: "This request link has expired. Please try signing in again." });
    }
    if (code === "CONSENT_REQUIRED") {
      return res.status(400).json({ error: err.message });
    }
    if (status < 500) {
      return res.status(status).json({ error: err.message || "Could not submit request" });
    }
    console.error("POST /api/auth/general-whitelist-request:", err?.message || err);
    return res.status(500).json({ error: "Failed to submit whitelist request" });
  }
});

router.post(
  "/college-enrollment-interest",
  authJWT,
  validateRequest(collegeEnrollmentInterestSchema),
  async (req, res) => {
    try {
      const result = await submitCollegeEnrollmentInterest({
        collegeName: req.body.collegeName,
        email: req.body.email,
        contactName: req.body.contactName,
      });
      return res.json({ success: true, ...result });
    } catch (err) {
      const code = err?.code;
      if (code === "INVALID_COLLEGE" || code === "INVALID_EMAIL") {
        return res.status(400).json({ error: err.message || "Invalid enrollment details" });
      }
      console.error("POST /api/auth/college-enrollment-interest:", err?.message || err);
      return res.status(500).json({ error: "Failed to save enrollment interest" });
    }
  }
);

router.post(
  "/college-onboarding",
  authJWT,
  validateRequest(collegeOnboardingRequestSchema),
  async (req, res) => {
    try {
      const result = await createCollegeOnboardingRequest(req.body);
      return res.status(201).json({ success: true, ...result });
    } catch (err) {
      const code = err?.code;
      if (
        code === "INVALID_PATH" ||
        code === "INVALID_COLLEGE" ||
        code === "INVALID_POC" ||
        code === "INVALID_EMAIL" ||
        code === "INVALID_FEATURES" ||
        code === "INVALID_DATA_EXTENT"
      ) {
        return res.status(400).json({ error: err.message || "Invalid onboarding details" });
      }
      console.error("POST /api/auth/college-onboarding:", err?.message || err);
      return res.status(500).json({ error: "Failed to save onboarding request" });
    }
  }
);

router.get("/college-features", authJWT, async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
    }
    const config = await getCollegeFeaturesForUser(req.user);
    return res.json({ success: true, ...config });
  } catch (err) {
    console.error("GET /api/auth/college-features:", err?.message || err);
    return res.status(500).json({ error: "Failed to load campus features" });
  }
});

router.get("/current_user", authJWT, async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
  }

  const { iat, exp, ...claims } = req.user;
  const identity = adminIdentityFromEmail(claims.email);
  if (identity && claims.isAdminSession !== true) {
    try {
      const dbUser = await User1.findById(claims._id);
      if (dbUser) {
        setTokenCookie(res, dbUser, {
          isAdminSession: true,
          adminScope: identity.adminScope,
          isSuperAdmin: identity.isSuperAdmin,
        });
      }
    } catch (error) {
      console.error("current_user admin session upgrade:", error?.message || error);
    }
    claims.isAdminSession = true;
    claims.isSuperAdmin = identity.isSuperAdmin;
    claims.adminScope = identity.adminScope;
    claims.role = "admin";
  }
  const createdAt = claims.createdAt ? new Date(claims.createdAt) : null;
  const isNewUser =
    createdAt &&
    Date.now() - createdAt.getTime() < 60 * 60 * 1000;

  let spcCluster = null;
  if (String(claims.role || "").toLowerCase() === "spc" && claims.isAdminSession !== true) {
    try {
      const doc = await User1.findById(claims._id).select("spcCluster role").lean();
      if (doc && String(doc.role || "").toLowerCase() === "spc") {
        spcCluster = normalizePlacementClusterQuery(doc.spcCluster);
      }
    } catch (error) {
      console.error("current_user spcCluster:", error?.message || error);
    }
  }

  let testEmailAccess = null;
  try {
    testEmailAccess = await loadTestEmailAccess(claims);
  } catch (error) {
    console.error("current_user testEmailAccess:", error?.message || error);
  }

  let privacyConsent = buildPrivacyConsentStatus(null);
  try {
    privacyConsent = await getPrivacyConsentStatus(claims._id);
  } catch (error) {
    console.error("current_user privacyConsent:", error?.message || error);
  }

  let termsConsent = buildTermsConsentStatus(null);
  try {
    termsConsent = await getTermsConsentStatus(claims._id);
  } catch (error) {
    console.error("current_user termsConsent:", error?.message || error);
  }

  let ageConfirmation = buildAgeConfirmationStatus(null);
  try {
    ageConfirmation = await getAgeConfirmationStatus(claims._id);
  } catch (error) {
    console.error("current_user ageConfirmation:", error?.message || error);
  }

  let featureConsents = buildAllFeatureConsentStatuses(null);
  try {
    featureConsents = await getFeatureConsentStatuses(claims._id);
  } catch (error) {
    console.error("current_user featureConsents:", error?.message || error);
  }

  const campusAccess = await resolveCampusAccess(claims);

  res.json({
    ...claims,
    createdAt: createdAt || claims.createdAt,
    isNewUser: isNewUser || false,
    campusAccess,
    spcCluster,
    testEmailAccess,
    privacyConsent,
    termsConsent,
    ageConfirmation,
    featureConsents,
  });
});

/** Record DPDP feature-level consent (AI interview / checkout). */
router.post(
  "/feature-consent",
  authJWT,
  validateRequest(featureConsentAcceptSchema),
  async (req, res) => {
    try {
      if (!req.user?._id) {
        return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
      }

      const result = await acceptFeatureConsent(
        req.user._id,
        req.body.feature,
        req.body.version
      );

      if (!result.ok) {
        const status =
          result.reason === "not_found"
            ? 404
            : result.reason === "version_mismatch"
              ? 409
              : 400;
        return res.status(status).json({
          error:
            result.reason === "version_mismatch"
              ? "Feature consent version is out of date. Refresh and try again."
              : result.reason === "not_found"
                ? "User not found"
                : "Could not record feature consent",
          reason: result.reason,
          featureConsents: result.featureConsents,
        });
      }

      return res.json({
        success: true,
        featureConsents: result.featureConsents,
      });
    } catch (err) {
      console.error("POST /api/auth/feature-consent:", err?.message || err);
      return res.status(500).json({ error: "Failed to record feature consent" });
    }
  }
);

/**
 * Finish general registration only after Privacy Policy Accept & Continue.
 * Until this succeeds, no User1 (email) row is created for new general users.
 */
router.post(
  "/complete-pending-privacy",
  validateRequest(completePendingPrivacySchema),
  async (req, res) => {
    try {
      const token = req.cookies?.[PENDING_PRIVACY_COOKIE];
      const result = await completePendingPrivacyRegistration({
        token,
        privacyPolicyVersion: req.body.privacyPolicyVersion,
        termsVersion: req.body.termsVersion,
        age18Confirmed: req.body.age18Confirmed === true,
      });

      if (!result.ok) {
        const status =
          result.reason === "version_mismatch"
            ? 409
            : result.reason === "age_required"
              ? 400
              : 401;
        return res.status(status).json({
          error:
            result.reason === "version_mismatch"
              ? "Terms or Privacy Policy version is out of date. Refresh and try again."
              : result.reason === "age_required"
                ? "Please confirm you are 18 or older to continue."
                : "Your sign-in session expired. Please sign in again.",
          reason: result.reason,
        });
      }

      res.clearCookie(PENDING_PRIVACY_COOKIE, { path: "/" });
      res.clearCookie("age18_confirmed", { path: "/" });
      const identity = adminIdentityFromEmail(result.user.email);
      if (identity) {
        setTokenCookie(res, result.user, {
          isAdminSession: true,
          adminScope: identity.adminScope,
          isSuperAdmin: identity.isSuperAdmin,
        });
      } else {
        setTokenCookie(res, result.user, { isAdminSession: false });
      }

      return res.json({
        success: true,
        user: {
          _id: result.user._id,
          email: result.user.email,
          username: result.user.username,
          profilePicture: result.user.profilePicture,
          role: identity ? "admin" : result.user.role,
          isAdminSession: Boolean(identity),
          isSuperAdmin: identity?.isSuperAdmin === true,
          adminScope: identity?.adminScope || null,
        },
        privacyConsent: result.privacyConsent,
        termsConsent: result.termsConsent,
        ageConfirmation: result.ageConfirmation,
      });
    } catch (err) {
      console.error(
        "POST /api/auth/complete-pending-privacy:",
        err?.message || err
      );
      return res
        .status(500)
        .json({ error: "Failed to complete registration" });
    }
  }
);

/** Clear deferred privacy registration without creating an account. */
router.post("/cancel-pending-privacy", (req, res) => {
  res.clearCookie(PENDING_PRIVACY_COOKIE, { path: "/" });
  res.clearCookie("age18_confirmed", { path: "/" });
  return res.json({ success: true });
});

/** Record affirmative 18+ age confirmation (general platform). */
router.post(
  "/age-confirmation",
  authJWT,
  validateRequest(age18PlusConfirmSchema),
  async (req, res) => {
    try {
      if (!req.user?._id) {
        return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
      }

      const result = await acceptAge18PlusConfirmation(req.user._id);

      if (!result.ok) {
        const status = result.reason === "not_found" ? 404 : 400;
        return res.status(status).json({
          error:
            result.reason === "not_found"
              ? "User not found"
              : "Could not record age confirmation",
          reason: result.reason,
          ageConfirmation: result.ageConfirmation,
        });
      }

      return res.json({
        success: true,
        ageConfirmation: result.ageConfirmation,
      });
    } catch (err) {
      console.error("POST /api/auth/age-confirmation:", err?.message || err);
      return res.status(500).json({ error: "Failed to record age confirmation" });
    }
  }
);

/** Record DPDP privacy-notice acceptance (general platform). */
router.post(
  "/privacy-consent",
  authJWT,
  validateRequest(privacyConsentAcceptSchema),
  async (req, res) => {
    try {
      if (!req.user?._id) {
        return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
      }

      const result = await acceptPrivacyConsent(
        req.user._id,
        req.body.privacyPolicyVersion,
        {
          age18Confirmed: req.body.age18Confirmed === true,
          termsVersion: req.body.termsVersion,
        }
      );

      if (!result.ok) {
        const status =
          result.reason === "not_found"
            ? 404
            : result.reason === "version_mismatch"
              ? 409
              : 400;
        return res.status(status).json({
          error:
            result.reason === "version_mismatch"
              ? "Terms or Privacy Policy version is out of date. Refresh and try again."
              : result.reason === "not_found"
                ? "User not found"
                : "Could not record privacy consent",
          reason: result.reason,
          privacyConsent: result.privacyConsent,
          termsConsent: result.termsConsent,
        });
      }

      return res.json({
        success: true,
        privacyConsent: result.privacyConsent,
        termsConsent: result.termsConsent,
        ageConfirmation: result.ageConfirmation,
      });
    } catch (err) {
      console.error("POST /api/auth/privacy-consent:", err?.message || err);
      return res.status(500).json({ error: "Failed to record privacy consent" });
    }
  }
);

router.get("/is_admin", authJWT, (req, res) => {
  try {
    const identity = adminIdentityFromEmail(req.user?.email);
    const isAdmin = req.user?.isAdminSession === true || Boolean(identity);
    const isSuperAdmin =
      isAdmin &&
      (req.user?.isSuperAdmin === true ||
        identity?.isSuperAdmin === true ||
        String(req.user?.adminScope || identity?.adminScope || "").toLowerCase() ===
          "platform");
    res.json({
      isAdmin,
      isSuperAdmin,
      adminScope: isSuperAdmin ? "platform" : isAdmin ? "campus" : null,
    });
  } catch (error) {
    console.error("❌ Error checking admin status:", error);
    res.status(500).json({ error: "Server error", isAdmin: false, isSuperAdmin: false });
  }
});

router.get("/accounts", authJWT, async (req, res) => {
  try {
    if (req.user) {
      res.json({
        accounts: [{
          id: req.user.userId,
          email: req.user.email,
          name: req.user.username,
          picture: req.user.picture,
          isCurrent: true
        }],
        canAddMore: true
      });
    } else {
      res.json({
        accounts: [],
        canAddMore: true
      });
    }
  } catch (error) {
    console.error('Error fetching accounts:', error);
    res.status(500).json({ error: 'Failed to fetch accounts' });
  }
});

router.get("/logout", (_req, res) => {
  return res.status(405).json({ error: "Use POST to log out" });
});

router.post("/logout", async (req, res) => {
  try {
    const token = req.cookies?.token;
    if (token && config.JWT_SECRET) {
      const decoded = jwt.verify(token, config.JWT_SECRET);
      if (decoded?._id) {
        await bumpTokenVersionByUserId(decoded._id);
      }
    }
  } catch {
    // Cookie may already be expired or revoked; still clear it below.
  }
  clearTokenCookie(res);
  const accept = String(req.get("Accept") || "");
  // Axios logout sends Accept: application/json — avoid HTML redirect so the
  // Set-Cookie clear is applied reliably on the XHR response.
  if (accept.includes("application/json")) {
    return res.status(200).json({ ok: true });
  }
  return res.redirect(`${getClientBaseUrl(req)}?logout=success`);
});

export default router;
