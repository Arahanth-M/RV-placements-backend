import { createQueue } from "./queueFactory.js";
import { INTERVIEW_QUEUE } from "./jobTypes.js";

/**
 * BullMQ uses its own ioredis connections; `connection` reuses the same REDIS_URL as redisClient.
 */
export const interviewQueue = createQueue(INTERVIEW_QUEUE);
