import express from "express";
import authJWT from "../middleware/authJWT.js";
import authorize from "../middleware/authorize.js";
import requireAdmin from "../middleware/requireAdmin.js";
import requirePlatformAdmin from "../middleware/requirePlatformAdmin.js";
import validateRequest from "../middleware/validateRequest.js";
import {
  createTest,
  deleteTest,
  getAttemptDetail,
  getTestResults,
  listInstitutionNames,
  listQuestionBanks,
  listTestsForAdmin,
  setShortlisted,
  updateTest,
} from "../services/onlineTestService.js";
import {
  onlineTestCreateSchema,
  onlineTestShortlistSchema,
  onlineTestUpdateSchema,
} from "../validations/onlineTest.validation.js";

const router = express.Router();
router.use(authJWT);
router.use(authorize(["admin"]));
router.use(requireAdmin);
router.use(requirePlatformAdmin);

function sendError(res, error, fallback, label) {
  if (error?.code && error?.status) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  if (error?.name === "ValidationError") {
    return res.status(400).json({ error: error.message });
  }
  console.error(`[online-tests admin] ${label} failed:`, error?.message || error);
  return res.status(500).json({ error: fallback });
}

const adminEmail = (req) => String(req.user?.email || "");

router.get("/institution-names", async (_req, res) => {
  try {
    return res.json({ success: true, names: await listInstitutionNames() });
  } catch (error) {
    return sendError(res, error, "Could not load institution names.", "institution names");
  }
});

router.get("/question-banks", async (_req, res) => {
  try {
    return res.json({ success: true, banks: await listQuestionBanks() });
  } catch (error) {
    return sendError(res, error, "Could not load question banks.", "list banks");
  }
});

router.get("/tests", async (_req, res) => {
  try {
    return res.json({ success: true, tests: await listTestsForAdmin() });
  } catch (error) {
    return sendError(res, error, "Could not load tests.", "list tests");
  }
});

router.post("/tests", validateRequest(onlineTestCreateSchema), async (req, res) => {
  try {
    const test = await createTest(req.body, adminEmail(req));
    return res.status(201).json({ success: true, test });
  } catch (error) {
    return sendError(res, error, "Could not create the test.", "create test");
  }
});

router.patch("/tests/:testId", validateRequest(onlineTestUpdateSchema), async (req, res) => {
  try {
    const test = await updateTest(req.params.testId, req.body);
    return res.json({ success: true, test });
  } catch (error) {
    return sendError(res, error, "Could not update the test.", "update test");
  }
});

router.delete("/tests/:testId", async (req, res) => {
  try {
    const result = await deleteTest(req.params.testId);
    return res.json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, "Could not delete the test.", "delete test");
  }
});

router.get("/tests/:testId/results", async (req, res) => {
  try {
    const data = await getTestResults(req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load results.", "results");
  }
});

router.get("/tests/:testId/attempts/:attemptId", async (req, res) => {
  try {
    const attempt = await getAttemptDetail(req.params.testId, req.params.attemptId);
    return res.json({ success: true, attempt });
  } catch (error) {
    return sendError(res, error, "Could not load the attempt.", "attempt detail");
  }
});

router.patch(
  "/tests/:testId/attempts/:attemptId/shortlist",
  validateRequest(onlineTestShortlistSchema),
  async (req, res) => {
    try {
      const result = await setShortlisted(
        req.params.testId,
        req.params.attemptId,
        req.body.isShortlisted,
        adminEmail(req)
      );
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not update shortlist.", "shortlist");
    }
  }
);

export default router;
