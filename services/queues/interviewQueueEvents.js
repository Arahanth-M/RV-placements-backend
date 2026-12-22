import { createQueueEvents } from "./queueFactory.js";
import { INTERVIEW_QUEUE } from "./jobTypes.js";

export const interviewQueueEvents = createQueueEvents(INTERVIEW_QUEUE);
