import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import keys from "../config/keys.js";
import Student from "../models/Student.js";
import User1 from "../models/User1.js";
import { urls } from "../config/constants.js";
import { sendWelcomeEmailWebhook } from "./webhookService.js";
import { isAllowedCollegeEmail, isRvceCollegeEmail } from "../utils/collegeScope.js";
import { isAdminEmail, isPlatformOwnerEmail } from "../config/constants.js";
import { isProductionLoginAllowed } from "../utils/productionLoginLock.js";
import {
  isDisposableEmail,
  isGoogleEmailVerified,
} from "../utils/emailSignupGuards.js";
import { recordDauActivitySafe } from "./dau/recordDauActivity.js";
import { recordBlockedLoginAttempt } from "./blockedLoginAttempts.js";
import { assertGeneralLoginDomainAllowed } from "./generalLoginDomainService.js";
import { isGeneralDashboardOAuthFlow } from "../utils/generalLoginDomains.js";
import {
  LOGIN_QUOTA_EXCEEDED_REASON,
  loginQuota,
  shouldEnforceLoginQuota,
} from "./loginQuota.js";
import { applyAge18PlusFromOAuthFlag } from "./ageConfirmationService.js";
import { PENDING_PRIVACY_REASON } from "./pendingPrivacyRegistration.js";
import { hasCurrentGeneralLegalConsent } from "./privacyConsentService.js";

function oauthAge18Affirmed(req) {
  const cookie = String(req?.cookies?.age18_confirmed || "")
    .trim()
    .toLowerCase();
  return cookie === "1" || cookie === "true" || cookie === "yes";
}

/** General / signup: defer User1 create until privacy Accept & Continue. */
function shouldDeferNewUserForPrivacyConsent(req, email) {
  // Platform owners and campus admins must receive an admin session even when
  // they sign in from the general dashboard Google button.
  if (isAdminEmail(email)) return false;
  const flow = String(req?.cookies?.oauth_flow || "")
    .trim()
    .toLowerCase();
  // Campus / SPC / admin create immediately. Empty flow and signup defer.
  if (flow === "campus" || flow === "spc") return false;
  if (flow === "admin" || flow === "platform_admin") return false;
  return true;
}

/** Google may expose the avatar on photos[], _json.picture, or legacy profile.picture */
function pictureFromGoogleProfile(profile) {
  if (!profile) return "";
  const fromPhotos = profile.photos?.[0]?.value?.trim();
  if (fromPhotos) return fromPhotos;
  const fromJson = profile._json?.picture;
  if (typeof fromJson === "string" && fromJson.trim()) return fromJson.trim();
  const legacy = typeof profile.picture === "string" ? profile.picture.trim() : "";
  return legacy || "";
}

passport.use(
  new GoogleStrategy(
    {
      clientID: keys.googleClientID,
      clientSecret: keys.googleClientSecret,
      // Use relative callback URL so it works for localhost, root domain, and www domain.
      callbackURL: urls.GOOGLE_CALLBACK_PATH,
      proxy: true,
      passReqToCallback: true,
    },
    async (req, accessToken, refreshToken, profile, done) => {
      console.time("auth:total");
      try {
        const primaryEmail = profile?.emails?.[0]?.value || "";
        const normalizedEmail = primaryEmail.trim().toLowerCase();
        const picture = pictureFromGoogleProfile(profile);
        const displayName = profile.displayName?.trim() || "";
        const flow = req?.cookies?.oauth_flow || "";
        const isPlatformAdminLogin = flow === "platform_admin";
        const isAdminLogin = flow === "admin" || isPlatformAdminLogin;

        // 1. Basic Email Validation
        if (!normalizedEmail) {
          return done(null, false, { reason: "not_allowed" });
        }

        // 2. Require Google-verified email (blocks unverified addresses)
        if (!isGoogleEmailVerified(profile)) {
          return done(null, false, { reason: "email_unverified" });
        }

        // 3. Reject known disposable / temporary mail domains
        if (isDisposableEmail(normalizedEmail)) {
          return done(null, false, { reason: "disposable_email" });
        }

        if (!(await isProductionLoginAllowed(normalizedEmail))) {
          return done(null, false, { reason: "closed" });
        }

        // Campus admin stays college-email gated. Platform owners may use any Google account
        // on the owner allowlist. Student campus login is not domain-gated: an email whose
        // college has no campus shell still signs in, and the client sends them to /general.
        // /general student Google login may use an optional platform-admin domain allowlist.
        if (
          isAdminLogin &&
          !isPlatformAdminLogin &&
          !isAllowedCollegeEmail(normalizedEmail) &&
          !isPlatformOwnerEmail(normalizedEmail)
        ) {
          let attemptId = "";
          try {
            attemptId = await recordBlockedLoginAttempt({
              email: normalizedEmail,
              googleId: profile.id,
              displayName,
              flow: "admin",
              reason: "domain",
            });
          } catch (recordErr) {
            console.warn(
              "[blocked-login] record failed",
              recordErr?.message || recordErr
            );
          }
          return done(null, false, { reason: "domain", attemptId });
        }

        if (
          flow === "spc" &&
          !isRvceCollegeEmail(normalizedEmail) &&
          !isPlatformOwnerEmail(normalizedEmail)
        ) {
          let attemptId = "";
          try {
            attemptId = await recordBlockedLoginAttempt({
              email: normalizedEmail,
              googleId: profile.id,
              displayName,
              flow,
              reason: "domain",
            });
          } catch (recordErr) {
            console.warn(
              "[blocked-login] record failed",
              recordErr?.message || recordErr
            );
          }
          return done(null, false, { reason: "domain", attemptId });
        }

        // /general Google login: optional platform-admin domain allowlist.
        // Empty list ⇒ no restriction. Existing users1 accounts are not exempt.
        // DPDP: do NOT write blocked profiles here — only after user consent + request.
        // Campus / SPC / admin / platform_admin flows are not gated here.
        if (isGeneralDashboardOAuthFlow(flow)) {
          const domainGate = await assertGeneralLoginDomainAllowed(
            normalizedEmail,
            profile.id
          );
          if (!domainGate.allowed) {
            return done(null, false, {
              reason: "general_domain",
              whitelistProfile: {
                email: normalizedEmail,
                googleId: profile.id,
                displayName,
              },
            });
          }
        }

        // Rolling 24h login cap — paid users only (free + platform owners exempt).
        // After domain gates so blocked attempts do not consume a slot.
        if (await shouldEnforceLoginQuota(normalizedEmail)) {
          const quota = await loginQuota.consume(normalizedEmail);
          if (quota.exceeded) {
            return done(null, false, {
              reason: LOGIN_QUOTA_EXCEEDED_REASON,
              retryAfterSeconds: quota.retryAfterSeconds,
            });
          }
        }

        if (isAdminLogin) {
          const age18Affirmed = oauthAge18Affirmed(req);
          const [existingAdminByGoogleId, existingAdminByEmail] = await Promise.all([
            User1.findOne({ googleId: profile.id }),
            User1.findOne({ email: normalizedEmail }),
          ]);
          const adminUser = existingAdminByGoogleId || existingAdminByEmail;

          if (adminUser) {
            adminUser.googleId = profile.id;
            adminUser.email = normalizedEmail;
            if (displayName) adminUser.username = displayName;
            if (picture) adminUser.profilePicture = picture;
            adminUser.lastLoginAt = new Date();
            applyAge18PlusFromOAuthFlag(adminUser, age18Affirmed);
            await adminUser.save();
            recordDauActivitySafe(adminUser, { action: "login" });
            return done(null, adminUser);
          }

          const createdAdminUser = await new User1({
            googleId: profile.id,
            username: displayName,
            email: normalizedEmail,
            profilePicture: picture,
            lastLoginAt: new Date(),
            ...(age18Affirmed
              ? {
                  age18PlusConfirmed: true,
                  age18PlusConfirmedAt: new Date(),
                }
              : {}),
          }).save();

          recordDauActivitySafe(createdAdminUser, { action: "login" });
          return done(null, createdAdminUser);
        }

        console.time("auth:db_parallel");
        const [existingUserByGoogleId, existingUserByEmail, studentRecord] = await Promise.all([
          User1.findOne({ googleId: profile.id }),
          User1.findOne({ email: normalizedEmail }),
          Student.findOne({ email: normalizedEmail }).select("_id name email").lean(),
        ]);
        console.timeEnd("auth:db_parallel");

        const existingUser = existingUserByGoogleId || existingUserByEmail;
        const age18Affirmed = oauthAge18Affirmed(req);
        const age18Fields = age18Affirmed
          ? {
              age18PlusConfirmed: true,
              age18PlusConfirmedAt: new Date(),
            }
          : {};

        if (existingUser) {
          // General: do not issue a session until current Terms + Privacy are accepted.
          // Existing records are left unchanged until the user accepts.
          if (
            shouldDeferNewUserForPrivacyConsent(req, normalizedEmail) &&
            !hasCurrentGeneralLegalConsent(existingUser)
          ) {
            const username =
              displayName ||
              existingUser.username ||
              studentRecord?.name ||
              (normalizedEmail.includes("@")
                ? normalizedEmail.split("@")[0]
                : "Student");
            return done(null, false, {
              reason: PENDING_PRIVACY_REASON,
              pendingProfile: {
                googleId: profile.id,
                email: normalizedEmail,
                username,
                profilePicture: picture || existingUser.profilePicture || "",
                age18Confirmed:
                  age18Affirmed || Boolean(existingUser.age18PlusConfirmed),
                sendWelcome: false,
                displayNameForWelcome: username,
              },
            });
          }

          const previousLastLoginAt = existingUser.lastLoginAt
            ? new Date(existingUser.lastLoginAt)
            : null;
          existingUser.googleId = profile.id;
          existingUser.email = normalizedEmail;
          if (displayName) {
            existingUser.username = displayName;
          } else if (!existingUser.username) {
            existingUser.username = studentRecord?.name || "";
          }
          if (picture) {
            existingUser.profilePicture = picture;
          }
          existingUser.lastLoginAt = new Date();
          if (!existingUser.role) {
            existingUser.role = "student";
          }
          applyAge18PlusFromOAuthFlag(existingUser, age18Affirmed);

          console.time("auth:user_update_save");
          try {
            await existingUser.save();
          } finally {
            console.timeEnd("auth:user_update_save");
          }

          // In-memory only — mongoose $locals is never persisted.
          existingUser.$locals.previousLastLoginAt = previousLastLoginAt;

          recordDauActivitySafe(existingUser, { action: "login" });
          return done(null, existingUser);
        }

        // General dashboard: do not create User1 (store email) until the user
        // accepts the Privacy Policy via Accept & Continue.
        if (shouldDeferNewUserForPrivacyConsent(req, normalizedEmail)) {
          const username =
            displayName ||
            studentRecord?.name ||
            (normalizedEmail.includes("@")
              ? normalizedEmail.split("@")[0]
              : "Student");
          return done(null, false, {
            reason: PENDING_PRIVACY_REASON,
            pendingProfile: {
              googleId: profile.id,
              email: normalizedEmail,
              username,
              profilePicture: picture,
              age18Confirmed: age18Affirmed,
              sendWelcome: Boolean(studentRecord),
              displayNameForWelcome:
                displayName || studentRecord?.name || "Student",
            },
          });
        }

        if (!studentRecord) {
          console.time("auth:user_create_no_profile");
          let userWithoutProfile;
          try {
            userWithoutProfile = await new User1({
              googleId: profile.id,
              username:
                displayName ||
                (normalizedEmail.includes("@")
                  ? normalizedEmail.split("@")[0]
                  : "Student"),
              email: normalizedEmail,
              profilePicture: picture,
              role: "student",
              lastLoginAt: new Date(),
              ...age18Fields,
            }).save();
          } finally {
            console.timeEnd("auth:user_create_no_profile");
          }

          recordDauActivitySafe(userWithoutProfile, { action: "login" });
          return done(null, userWithoutProfile);
        }

        console.time("auth:user_create");
        let user;
        try {
          user = await new User1({
            googleId: profile.id,
            username: displayName || studentRecord?.name || "",
            email: normalizedEmail,
            profilePicture: picture,
            role: "student",
            lastLoginAt: new Date(),
            ...age18Fields,
          }).save();
        } finally {
          console.timeEnd("auth:user_create");
        }

        console.log(
          `👤 New User1 Created: ${displayName || studentRecord?.name || "User"} (${normalizedEmail})`
        );

        sendWelcomeEmailWebhook(
          primaryEmail,
          displayName || studentRecord?.name || "Student"
        ).catch((err) => {
          console.error("Webhook error:", err);
        });

        recordDauActivitySafe(user, { action: "login" });
        return done(null, user);
      } catch (err) {
        console.error("Passport strategy error:", err);
        done(err, null);
      } finally {
        console.timeEnd("auth:total");
      }
    }
  )
);
