import express from "express";
import rateLimit from "express-rate-limit";
import authJWT from "../middleware/authJWT.js";
import validateRequest from "../middleware/validateRequest.js";
import {
  getAttemptView,
  getTestForStudent,
  listTestsForStudent,
  recordViolation,
  saveAnswer,
  startAttempt,
  submitAttempt,
} from "../services/onlineTestService.js";
import {
  onlineTestAnswerSchema,
  onlineTestStartSchema,
  onlineTestViolationSchema,
} from "../validations/onlineTest.validation.js";

const router = express.Router();

/**
 * Keyed per user (not IP): a whole college can share one NAT IP during a
 * test, and every option click is an autosave request.
 */
const onlineTestUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `online-test:${req.user?.userId || "anon"}`,
  skip: () => process.env.NODE_ENV === "test",
  handler: (_req, res) =>
    res.status(429).json({ error: "Too many requests. Please wait a moment and try again." }),
});

/** Each test has its own 6-digit code, so failed starts are capped to stop code guessing. */
const onlineTestStartLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `online-test-start:${req.user?.userId || "anon"}`,
  skip: () => process.env.NODE_ENV === "test",
  handler: (_req, res) =>
    res.status(429).json({
      error: "Too many unsuccessful attempts. Please wait 15 minutes and try again.",
    }),
});

function sendError(res, error, fallback, label) {
  if (error?.code && error?.status) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  console.error(`[online-tests] ${label} failed:`, error?.message || error);
  return res.status(500).json({ error: fallback });
}

router.use(authJWT);
router.use(onlineTestUserLimiter);

router.get("/", async (req, res) => {
  try {
    const tests = await listTestsForStudent(req.user);
    return res.json({ success: true, tests });
  } catch (error) {
    return sendError(res, error, "Could not load online tests.", "list");
  }
});

router.get("/:testId", async (req, res) => {
  try {
    const data = await getTestForStudent(req.user, req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load the test.", "detail");
  }
});

router.post(
  "/:testId/start",
  onlineTestStartLimiter,
  validateRequest(onlineTestStartSchema),
  async (req, res) => {
    try {
      const result = await startAttempt(req.user, req.params.testId, req.body, {
        userAgent: req.get("user-agent"),
      });
      return res.status(result.resumed ? 200 : 201).json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not start the test.", "start");
    }
  }
);

router.get("/:testId/attempt", async (req, res) => {
  try {
    const data = await getAttemptView(req.user, req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load your test.", "attempt");
  }
});

router.put(
  "/:testId/attempt/answers/:questionId",
  validateRequest(onlineTestAnswerSchema),
  async (req, res) => {
    try {
      const result = await saveAnswer(req.user, req.params.testId, req.params.questionId, req.body);
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not save your answer.", "save answer");
    }
  }
);

router.post(
  "/:testId/attempt/violations",
  validateRequest(onlineTestViolationSchema),
  async (req, res) => {
    try {
      const result = await recordViolation(req.user, req.params.testId, req.body);
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not record the event.", "violation");
    }
  }
);

router.post("/:testId/attempt/submit", async (req, res) => {
  try {
    const result = await submitAttempt(req.user, req.params.testId);
    return res.json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, "Could not submit the test.", "submit");
  }
});

export default router;
