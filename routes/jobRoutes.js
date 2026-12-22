import express from "express";
import authJWT from "../middleware/authJWT.js";
import requirePlatformAdmin from "../middleware/requirePlatformAdmin.js";
import {
  listPublicJobs,
  getPublicJobFilters,
  recordJobApplyClick,
  setJobHidden,
  toPublicJob,
} from "../services/jobs/jobListingService.js";
import { recentSyncRuns } from "../services/jobs/jobSyncService.js";

const router = express.Router();

/** Public: no login, so anonymous visitors see every open listing (Adzuna free-use terms). */
router.get("/", async (req, res) => {
  try {
    const result = await listPublicJobs(req.query || {});
    res.set("Cache-Control", "public, max-age=60");
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error("[jobs] list failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to load job openings" });
  }
});

router.get("/filters", async (req, res) => {
  try {
    const filters = await getPublicJobFilters();
    res.set("Cache-Control", "public, max-age=300");
    return res.json({ success: true, ...filters });
  } catch (error) {
    console.error("[jobs] filters failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to load job filters" });
  }
});

router.post("/:jobId/click", async (req, res) => {
  try {
    const counted = await recordJobApplyClick(req.params.jobId);
    if (!counted) return res.status(404).json({ error: "Job not found" });
    return res.json({ success: true });
  } catch (error) {
    console.error("[jobs] click failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to record click" });
  }
});

router.get("/admin/sync-runs", authJWT, requirePlatformAdmin, async (req, res) => {
  try {
    const runs = await recentSyncRuns(req.query?.limit);
    return res.json({ success: true, runs });
  } catch (error) {
    console.error("[jobs] sync runs failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to load sync runs" });
  }
});

router.post("/admin/sync", authJWT, requirePlatformAdmin, async (req, res) => {
  try {
    const { enqueueAdzunaSyncNow } = await import("../services/queues/jobSyncQueue.js");
    const job = await enqueueAdzunaSyncNow("admin");
    return res.status(202).json({ success: true, queuedJobId: job?.id || null });
  } catch (error) {
    console.error("[jobs] enqueue sync failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to queue job sync" });
  }
});

router.patch("/admin/:jobId/visibility", authJWT, requirePlatformAdmin, async (req, res) => {
  try {
    if (typeof req.body?.hidden !== "boolean") {
      return res.status(400).json({ error: "Body must include hidden: true|false" });
    }
    const doc = await setJobHidden(req.params.jobId, req.body.hidden);
    if (!doc) return res.status(404).json({ error: "Job not found" });
    return res.json({ success: true, job: { ...toPublicJob(doc), status: doc.status } });
  } catch (error) {
    console.error("[jobs] visibility failed:", error?.message || error);
    return res.status(500).json({ error: "Failed to update job visibility" });
  }
});

export default router;
