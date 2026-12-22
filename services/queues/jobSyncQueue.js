import { createQueue } from "./queueFactory.js";
import { adzunaSyncSettings } from "../../config/jobSync.js";

/** Separate from interview, execution, notification, and company-research queues. */
export const JOB_SYNC_QUEUE = "job-sync-queue";
export const RUN_ADZUNA_SYNC = "run-adzuna-sync";
const ADZUNA_SCHEDULER_ID = "adzuna-sync-every";

let queue = null;

export function jobSyncQueue() {
  if (!queue) {
    queue = createQueue(JOB_SYNC_QUEUE, {
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: 50,
        removeOnFail: 50,
      },
    });
  }
  return queue;
}

/** Idempotent across restarts and multiple API instances. */
export async function scheduleAdzunaSync() {
  const { intervalHours } = adzunaSyncSettings();
  return jobSyncQueue().upsertJobScheduler(
    ADZUNA_SCHEDULER_ID,
    { every: intervalHours * 60 * 60 * 1000 },
    { name: RUN_ADZUNA_SYNC, data: { trigger: "schedule" } }
  );
}

/** @param {string} trigger e.g. "startup" or "admin" */
export async function enqueueAdzunaSyncNow(trigger = "manual") {
  return jobSyncQueue().add(
    RUN_ADZUNA_SYNC,
    { trigger },
    { jobId: `adzuna-${trigger}-${Date.now()}` }
  );
}
