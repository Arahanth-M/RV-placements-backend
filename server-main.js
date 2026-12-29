/**
 * Phase 2 — backend-main: main REST API (no /api/interview). Default local port 7778.
 * Legacy monolith remains at server.js on port 7779.
 */
import "./config/mongoCollections.js";
import { connectDB } from "./config/db.js";
import { connectRedis } from "./src/utils/redisClient.js";
import { config, routes } from "./config/constants.js";
import {
  createExpressApp,
  applySharedHttpMiddleware,
  attachMainRouteRateLimiters,
} from "./server/bootstrapExpressApp.js";

import authRouter from "./routes/authRoutes.js";
import submissionRouter from "./routes/submissionsRoutes.js";
import companyRouter from "./routes/companyRoutes.js";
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
import resumeRouter from "./routes/resumeRoutes.js";
import prepPathRouter from "./routes/prepPathRoutes.js";
import dauRouter from "./routes/dauRoutes.js";
import logoRouter from "./routes/logo.js";
import experienceRouter from "./routes/experienceRoutes.js";
import billingRouter from "./routes/billingRoutes.js";
import interviewQuestionBankRouter from "./routes/interviewQuestionBankRoutes.js";
import practiceChallengeRouter from "./routes/practiceChallengeRoutes.js";
import driveCalendarRouter from "./routes/driveCalendarRoutes.js";
import onlineTestRouter from "./routes/onlineTestRoutes.js";
import onlineTestAdminRouter from "./routes/onlineTestAdminRoutes.js";
import mockTestRouter from "./routes/mockTestRoutes.js";
import mockTestAdminRouter from "./routes/mockTestAdminRoutes.js";
import jobRouter from "./routes/jobRoutes.js";
import { createHealthHandler } from "./server/healthHandler.js";

const app = createExpressApp();
applySharedHttpMiddleware(app, { bypassGlobalLimiterForInterviewPrefix: false });
attachMainRouteRateLimiters(app);

app.get("/health", createHealthHandler("backend-main"));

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
app.use(routes.RESUME, resumeRouter);
app.use(routes.PREP_PATH, prepPathRouter);
app.use(routes.DAU, dauRouter);
app.use(routes.BILLING, billingRouter);
app.use(routes.INTERVIEW_QUESTION_BANK, interviewQuestionBankRouter);
// Live clients still call this path. Edge nginx sends it here, not to backend-interview.
app.use(routes.PRACTICE_CHALLENGES_LEGACY, practiceChallengeRouter);
app.use(routes.DRIVE_CALENDAR, driveCalendarRouter);
app.use(routes.ONLINE_TESTS, onlineTestRouter);
app.use(routes.MOCK_TESTS, mockTestRouter);
app.use(routes.JOBS, jobRouter);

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

    const port = Number(process.env.PORT || 7778);
    app.listen(port, () => {
      console.log(`[backend-main] listening on port ${port}`);
    });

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

export default app;
