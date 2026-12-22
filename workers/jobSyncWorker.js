import { runAdzunaSync, latestSuccessfulSync } from "../services/jobs/jobSyncService.js";
import { isAdzunaConfigured } from "../services/jobs/adzunaClient.js";
import { adzunaSyncSettings } from "../config/jobSync.js";

/** Scheduled/startup runs inside this fraction of the interval after a good sync are skipped. */
const MIN_GAP_FRACTION = 0.5;

/** Exported for tests. */
export async function processJobSyncJob(job) {
  const trigger = job?.data?.trigger || "schedule";
  if (trigger !== "admin") {
    const { intervalHours } = adzunaSyncSettings();
    const last = await latestSuccessfulSync();
    const lastAt = last?.finishedAt ? new Date(last.finishedAt).getTime() : 0;
    if (Date.now() - lastAt < intervalHours * 60 * 60 * 1000 * MIN_GAP_FRACTION) {
      return { status: "skipped_recent", trigger };
    }
  }
  const summary = await runAdzunaSync({ trigger });
  console.log("[jobSyncWorker] adzuna sync", summary);
  return summary;
}

let startPromise = null;

/**
 * Start the job-sync consumer + schedule inside the API process. Safe to call once.
 * Concurrency 1 so two syncs never overlap and double-spend the Adzuna quota.
 */
export function startJobSyncWorker() {
  if (!startPromise) {
    startPromise = (async () => {
      if (!isAdzunaConfigured()) {
        console.log("[jobSyncWorker] ADZUNA_APP_ID / ADZUNA_APP_KEY not set; job sync disabled.");
        return null;
      }
      const { Worker } = await import("bullmq");
      const { JOB_SYNC_QUEUE, scheduleAdzunaSync, enqueueAdzunaSyncNow } = await import(
        "../services/queues/jobSyncQueue.js"
      );
      const { redisUrl } = await import("../src/utils/redisClient.js");
      const connection = redisUrl ? { url: redisUrl } : {};

      const worker = new Worker(JOB_SYNC_QUEUE, processJobSyncJob, { connection, concurrency: 1 });
      worker.on("failed", (job, err) => {
        console.error("[jobSyncWorker] failed", { id: job?.id, error: err?.message || err });
      });
      worker.on("error", (err) => {
        console.error("[jobSyncWorker] worker error:", err?.message || err);
      });

      await scheduleAdzunaSync();

      const { intervalHours } = adzunaSyncSettings();
      const last = await latestSuccessfulSync();
      const lastAt = last?.finishedAt ? new Date(last.finishedAt).getTime() : 0;
      if (Date.now() - lastAt > intervalHours * 60 * 60 * 1000) {
        await enqueueAdzunaSyncNow("startup");
      }
      return worker;
    })();
  }
  return startPromise;
}
