/**
 * One-off Adzuna sync without Redis/BullMQ. Respects the same call budgets as the scheduler.
 * Usage: npm run jobs:sync
 */
import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const { connectDB } = await import("../config/db.js");
const { config } = await import("../config/constants.js");
const { runAdzunaSync } = await import("../services/jobs/jobSyncService.js");

await connectDB(config.MONGO_URI);
try {
  const summary = await runAdzunaSync({ trigger: "script" });
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await mongoose.disconnect();
}
