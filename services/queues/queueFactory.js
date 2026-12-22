import { Queue, QueueEvents } from "bullmq";
import { redisUrl } from "../../src/utils/redisClient.js";

/**
 * BullMQ connects to Redis as soon as a Queue/QueueEvents is constructed. Tests have no
 * Redis, and those retrying connections keep every test file's modules alive (heap OOM),
 * so under NODE_ENV=test queues are inert stand-ins that never touch Redis.
 */
export const queuesOffline = process.env.NODE_ENV === "test";

export const queueConnection = redisUrl ? { url: redisUrl } : {};

class OfflineQueue {
  constructor(name) {
    this.name = name;
  }

  async add(jobName, data, opts = {}) {
    return {
      id: opts.jobId || `offline-${jobName}-${Date.now()}`,
      name: jobName,
      data,
      waitUntilFinished: async () => ({ status: "offline" }),
    };
  }

  async getJob() {
    return null;
  }

  async upsertJobScheduler() {
    return null;
  }

  on() {
    return this;
  }

  async close() {}
}

class OfflineQueueEvents {
  on() {
    return this;
  }

  async close() {}
}

/** @param {string} name @param {object} [opts] BullMQ Queue options (connection is filled in). */
export function createQueue(name, opts = {}) {
  if (queuesOffline) return new OfflineQueue(name);
  return new Queue(name, { connection: queueConnection, ...opts });
}

/** @param {string} name */
export function createQueueEvents(name) {
  if (queuesOffline) return new OfflineQueueEvents();
  return new QueueEvents(name, { connection: queueConnection });
}
