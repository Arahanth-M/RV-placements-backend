import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import passport from "passport";
import helmet from "helmet";
import { connectDB } from "./config/db.js";
import { connectRedis } from "./src/utils/redisClient.js";
import { config, routes } from "./config/constants.js";
import "./config/mongoCollections.js";
import {
  globalLimiter,
  authLimiter,
  adminLimiter,
  submissionLimiter,
  resumeLimiter,
  prepPathLimiter,
  jobsLimiter,
} from "./middleware/rateLimiter.js";
import sanitizeInput from "./middleware/sanitizeInput.js";
import csrfOriginCheck from "./middleware/csrfOriginCheck.js";

import companyRouter from "./routes/companyRoutes.js";
import logoRouter from "./routes/logo.js";
import submissionRouter from "./routes/submissionsRoutes.js";
import experienceRouter from "./routes/experienceRoutes.js";
import authRouter from "./routes/authRoutes.js";
import adminRouter from "./routes/adminRoutes.js";
import platformAdminRouter from "./routes/platformAdminRoutes.js";
import companyResearchRouter from "./routes/companyResearchRoutes.js";
import eventRouter from "./routes/eventRoutes.js";
import yearStatsRouter from "./routes/yearStatsRoutes.js";
import placementGeneralStatsRouter from "./routes/placementGeneralStatsRoutes.js";
import notificationRouter from "./routes/notificationRoutes.js";
import studentRouter from "./routes/studentRoutes.js";
import placementRouter from "./routes/placementRoutes.js";
import leaderboardRouter from "./routes/leaderboardRoutes.js";
import interviewRouter from "./routes/interviewRoutes.js";
import practiceChallengeRouter from "./routes/practiceChallengeRoutes.js";
import resumeRouter from "./routes/resumeRoutes.js";
import prepPathRouter from "./routes/prepPathRoutes.js";
import dauRouter from "./routes/dauRoutes.js";
import billingRouter from "./routes/billingRoutes.js";
import interviewQuestionBankRouter from "./routes/interviewQuestionBankRoutes.js";
import driveCalendarRouter from "./routes/driveCalendarRoutes.js";
import onlineTestRouter from "./routes/onlineTestRoutes.js";
import onlineTestAdminRouter from "./routes/onlineTestAdminRoutes.js";
import mockTestRouter from "./routes/mockTestRoutes.js";
import mockTestAdminRouter from "./routes/mockTestAdminRoutes.js";
import jobRouter from "./routes/jobRoutes.js";

import "./services/passport.js";

dotenv.config();
const app = express();

// Trust proxy for rate limiting behind load balancers/proxies
app.set("trust proxy", 1);

const allowedOrigins = config.CORS_ORIGINS;

/**
 * 1. CORS Configuration
 * Applied early to ensure all cross-origin requests are handled first.
 */
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      // Do not throw — cors Error callbacks become Express 500 HTML responses
      // that the browser reports as failed POSTs (e.g. /api/billing/quote).
      console.log('🚫 CORS rejected origin:', origin);
      return callback(null, false);
    },
    credentials: true,
  })
);

/**
 * 2. Security Headers (Helmet)
 * Configured with a custom Content Security Policy (CSP) to allow external integrations 
 * like Voiceflow and Google profile images while maintaining high security.
 */
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'", 
          "'unsafe-inline'", 
          "https://cdn.voiceflow.com",
          "https://*.voiceflow.com",
          "https://checkout.razorpay.com",
        ],
        connectSrc: [
          "'self'", 
          "https://general-runtime.voiceflow.com",
          "https://*.voiceflow.com",
          "https://api.razorpay.com",
          "https://lumberjack.razorpay.com",
        ],
        imgSrc: [
          "'self'", 
          "data:", 
          "https://*.googleusercontent.com",
          "https://cdn.voiceflow.com",
          "https://*.voiceflow.com"
        ],
        frameSrc: ["'self'", "https://*.voiceflow.com", "https://api.razorpay.com", "https://checkout.razorpay.com"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
      },
    },
  })
);

/**
 * 3. Rate Limiting
 * Applied globally to prevent DoS, with route-specific overrides below.
 */
if (process.env.NODE_ENV !== "test") {
  app.use((req, res, next) => {
    // Temporarily bypass global throttling for AI interview load testing.
    if (req.path.startsWith("/api/interview")) {
      return next();
    }
    // Helpful-status batch is UI-polled and auth-protected; avoid tripping the
    // global limiter and surfacing it as a misleading browser "CORS" error.
    if (req.path === "/api/companies/helpful/status/batch") {
      return next();
    }
    if (req.path === "/api/dau/heartbeat") {
      return next();
    }
    if (req.path === "/api/billing/webhook") {
      return next();
    }
    // Has its own per-user limiter; a whole college may share one NAT IP mid-test.
    if (req.path.startsWith("/api/online-tests") || req.path.startsWith("/api/mock-tests")) {
      return next();
    }
    return globalLimiter(req, res, next);
  });
}

app.use((req, res, next) => {
  const path = String(req.originalUrl || req.url || "").split("?")[0];
  if (path === "/api/billing/webhook") {
    return express.raw({ type: "application/json" })(req, res, next);
  }
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (contentType.includes("multipart/form-data")) {
    return next();
  }
  return express.json({ limit: "10mb" })(req, res, next);
});
app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === "entity.too.large" || err.status === 413) {
    return res.status(413).json({ error: "Request body too large." });
  }
  if (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400)) {
    return res.status(400).json({ error: "Invalid JSON body." });
  }
  return next(err);
});
app.use((req, res, next) => {
  const path = String(req.originalUrl || req.url || "").split("?")[0];
  if (path === "/api/billing/webhook") return next();
  return sanitizeInput(req, res, next);
});
app.use(cookieParser());
app.use(csrfOriginCheck);
app.use(passport.initialize());

/**
 * 4. Route-Specific Rate Limiters
 */
if (process.env.NODE_ENV !== "test") {
  app.use(routes.AUTH, authLimiter);
  app.use(routes.ADMIN, adminLimiter);
  app.use(routes.SUBMISSIONS, submissionLimiter);
  app.use(routes.RESUME, resumeLimiter);
  app.use(routes.PREP_PATH, prepPathLimiter);
  app.use(routes.JOBS, jobsLimiter);
}

/**
 * 5. Application Routes
 */
app.use(routes.AUTH, authRouter);
app.use(routes.LOGO, logoRouter);
app.use(routes.SUBMISSIONS, submissionRouter);
app.use(routes.COMPANIES, companyRouter);
app.use(routes.EXPERIENCES, experienceRouter);
app.use(routes.ONLINE_TESTS_ADMIN, onlineTestAdminRouter);
app.use(routes.MOCK_TESTS_ADMIN, mockTestAdminRouter);
app.use(`${routes.ADMIN}/platform`, platformAdminRouter);
app.use(`${routes.ADMIN}/platform`, companyResearchRouter);
app.use(routes.ADMIN, adminRouter);
app.use(routes.EVENTS, eventRouter);
app.use(routes.YEAR_STATS, yearStatsRouter);
app.use(routes.PLACEMENT_STATS, placementGeneralStatsRouter);
app.use(routes.NOTIFICATIONS, notificationRouter);
app.use(routes.STUDENTS, studentRouter);
app.use(routes.PLACEMENT, placementRouter);
app.use(routes.LEADERBOARD, leaderboardRouter);
app.use(routes.PRACTICE_CHALLENGES, practiceChallengeRouter);
app.use(routes.PRACTICE_CHALLENGES_LEGACY, practiceChallengeRouter);
app.use(routes.INTERVIEW, interviewRouter);
app.use(routes.RESUME, resumeRouter);
app.use(routes.PREP_PATH, prepPathRouter);
app.use(routes.DAU, dauRouter);
app.use(routes.BILLING, billingRouter);
app.use(routes.INTERVIEW_QUESTION_BANK, interviewQuestionBankRouter);
app.use(routes.DRIVE_CALENDAR, driveCalendarRouter);
app.use(routes.ONLINE_TESTS, onlineTestRouter);
app.use(routes.MOCK_TESTS, mockTestRouter);
app.use(routes.JOBS, jobRouter);

/**
 * 6. Server Initialization
 * Wrapped in NODE_ENV check to prevent port/connection conflicts during tests.
 */
if (process.env.NODE_ENV !== "test") {
  connectDB(config.MONGO_URI).then(async () => {
    await connectRedis().catch(() => {});
    const { ensureMockTests } = await import("./services/mockTestService.js");
    await ensureMockTests().catch((error) =>
      console.error("[mock-tests] seed failed:", error?.message || error)
    );
    const { loadRuntimeSecrets } = await import("./services/platformRuntimeSecrets.js");
    await loadRuntimeSecrets().catch((error) =>
      console.error("[runtime-secrets] load failed:", error?.message || error)
    );
    const { startNotificationSseSubscriber } = await import(
      "./services/realtime/notificationEmitter.js"
    );
    await startNotificationSseSubscriber().catch((e) =>
      console.error("[notifications] SSE subscriber startup:", e?.message || e)
    );

    app.listen(config.PORT, () =>
      console.log(`🚀 Server running on ${config.BACKEND_URL}`)
    );

    const skipEmbeddedWorker = process.env.DISABLE_EMBEDDED_INTERVIEW_WORKER === "1";

    if (skipEmbeddedWorker) {
      console.log("[interview] Embedded BullMQ worker disabled.");
    } else {
      try {
        await import("./workers/interviewWorker.js");
        console.log("[interview] BullMQ interview worker started.");
      } catch (err) {
        console.error("[interview] Failed to start embedded worker:", err?.message || err);
      }
    }

    if (process.env.DISABLE_EMBEDDED_COMPANY_RESEARCH_WORKER === "1") {
      console.log("[company-research] Embedded BullMQ worker disabled.");
    } else {
      try {
        const { startCompanyResearchWorker } = await import("./workers/companyResearchWorker.js");
        await startCompanyResearchWorker();
        console.log("[company-research] BullMQ worker started.");
      } catch (err) {
        console.error("[company-research] Failed to start embedded worker:", err?.message || err);
      }
    }

    if (process.env.DISABLE_EMBEDDED_JOB_SYNC_WORKER === "1") {
      console.log("[job-sync] Embedded BullMQ worker disabled.");
    } else {
      try {
        const { startJobSyncWorker } = await import("./workers/jobSyncWorker.js");
        await startJobSyncWorker();
      } catch (err) {
        console.error("[job-sync] Failed to start embedded worker:", err?.message || err);
      }
    }
  });
}

// Export for Supertest
export default app;
