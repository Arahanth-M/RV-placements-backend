import express from "express";
import rateLimit from "express-rate-limit";
import authJWT from "../middleware/authJWT.js";
import validateRequest from "../middleware/validateRequest.js";
import {
  getMockAttemptView,
  getMockForStudent,
  listMocksForStudent,
  recordMockViolation,
  saveMockAnswer,
  startMockAttempt,
  submitMockAttempt,
} from "../services/mockTestService.js";
import {
  mockTestAnswerSchema,
  mockTestStartSchema,
  mockTestViolationSchema,
} from "../validations/mockTest.validation.js";
import { PAYWALL_CODE } from "../config/billingPlans.js";
import { paywallPayload } from "../services/billing/accessService.js";

const router = express.Router();

const mockTestUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `mock-test:${req.user?.userId || "anon"}`,
  skip: () => process.env.NODE_ENV === "test",
  handler: (_req, res) =>
    res.status(429).json({ error: "Too many requests. Please wait a moment and try again." }),
});

function sendError(res, error, fallback, label) {
  if (error?.code === PAYWALL_CODE) {
    return res.status(error.status || 402).json(paywallPayload(error));
  }
  if (error?.code && error?.status) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  console.error(`[mock-tests] ${label} failed:`, error?.message || error);
  return res.status(500).json({ error: fallback });
}

router.use(authJWT);
router.use(mockTestUserLimiter);

router.get("/", async (req, res) => {
  try {
    const tests = await listMocksForStudent(req.user);
    return res.json({ success: true, tests });
  } catch (error) {
    return sendError(res, error, "Could not load mock tests.", "list");
  }
});

router.get("/:testId", async (req, res) => {
  try {
    const data = await getMockForStudent(req.user, req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load the mock test.", "detail");
  }
});

router.post("/:testId/start", validateRequest(mockTestStartSchema), async (req, res) => {
  try {
    const result = await startMockAttempt(req.user, req.params.testId, req.body, {
      userAgent: req.get("user-agent"),
    });
    return res.status(result.resumed ? 200 : 201).json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, "Could not start the mock test.", "start");
  }
});

router.get("/:testId/attempt", async (req, res) => {
  try {
    const data = await getMockAttemptView(req.user, req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load your mock test.", "attempt");
  }
});

router.put(
  "/:testId/attempt/answers/:questionId",
  validateRequest(mockTestAnswerSchema),
  async (req, res) => {
    try {
      const result = await saveMockAnswer(req.user, req.params.testId, req.params.questionId, req.body);
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not save your answer.", "save answer");
    }
  }
);

router.post(
  "/:testId/attempt/violations",
  validateRequest(mockTestViolationSchema),
  async (req, res) => {
    try {
      const result = await recordMockViolation(req.user, req.params.testId, req.body);
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not record the event.", "violation");
    }
  }
);

router.post("/:testId/attempt/submit", async (req, res) => {
  try {
    const result = await submitMockAttempt(req.user, req.params.testId);
    return res.json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, "Could not submit the mock test.", "submit");
  }
});

export default router;
