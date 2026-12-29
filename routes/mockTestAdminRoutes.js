import express from "express";
import authJWT from "../middleware/authJWT.js";
import authorize from "../middleware/authorize.js";
import requireAdmin from "../middleware/requireAdmin.js";
import requirePlatformAdmin from "../middleware/requirePlatformAdmin.js";
import { getMockAttemptDetail, getMockResults, listMocksForAdmin } from "../services/mockTestService.js";

const router = express.Router();
router.use(authJWT);
router.use(authorize(["admin"]));
router.use(requireAdmin);
router.use(requirePlatformAdmin);

function sendError(res, error, fallback, label) {
  if (error?.code && error?.status) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  console.error(`[mock-tests admin] ${label} failed:`, error?.message || error);
  return res.status(500).json({ error: fallback });
}

router.get("/tests", async (_req, res) => {
  try {
    return res.json({ success: true, tests: await listMocksForAdmin() });
  } catch (error) {
    return sendError(res, error, "Could not load mock tests.", "list tests");
  }
});

router.get("/tests/:testId/results", async (req, res) => {
  try {
    const data = await getMockResults(req.params.testId);
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, "Could not load results.", "results");
  }
});

router.get("/tests/:testId/attempts/:attemptId", async (req, res) => {
  try {
    const attempt = await getMockAttemptDetail(req.params.testId, req.params.attemptId);
    return res.json({ success: true, attempt });
  } catch (error) {
    return sendError(res, error, "Could not load the attempt.", "attempt detail");
  }
});

export default router;
