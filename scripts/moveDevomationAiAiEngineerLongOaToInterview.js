/**
 * Move Devomation AI's AI Engineer "Long answer" OA questions (kind other than "coding")
 * from onlineQuestions to interviewQuestions, keeping each item unchanged.
 * Writes only Devomation AI's company_platform_content.
 *
 * Usage:
 *   node scripts/moveDevomationAiAiEngineerLongOaToInterview.js
 *   node scripts/moveDevomationAiAiEngineerLongOaToInterview.js --write
 */
import crypto from "crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const WRITE = process.argv.includes("--write");
const COMPANY_NAME = "Devomation AI";
const ROLE_KEY = "ai-engineer";

const isLongAnswer = (q) => q?.prepRoleKey === ROLE_KEY && String(q?.kind || "").trim() !== "coding";

function fingerprint(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function snapshot(col, keepId) {
  const others = await col.find({ companyId: { $ne: keepId } }).sort({ _id: 1 }).toArray();
  const own = await col.findOne({ companyId: keepId });
  const { onlineQuestions = [], interviewQuestions = [], updatedAt, ...ownRest } = own;
  return {
    othersCount: others.length,
    others: fingerprint(others),
    ownOtherFields: fingerprint(ownRest),
    oaKept: fingerprint(onlineQuestions.filter((q) => !isLongAnswer(q))),
    interviewKept: fingerprint(
      interviewQuestions.filter((q) => !(q?.prepRoleKey === ROLE_KEY && moved.has(String(q._id))))
    ),
  };
}

const moved = new Set();

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  await mongoose.connect(process.env.MONGO_URI, {
    dbName: process.env.MONGODB_DB_NAME,
    serverSelectionTimeoutMS: 20000,
  });
  const db = mongoose.connection.db;
  const col = db.collection("company_platform_content");

  const rows = await db
    .collection("companies")
    .find({ name: COMPANY_NAME })
    .project({ name: 1, business_model: 1 })
    .toArray();
  if (rows.length !== 1) throw new Error(`Expected one ${COMPANY_NAME}, found ${rows.length}`);
  const company = rows[0];
  console.log(`${COMPANY_NAME} business_model=${JSON.stringify(company.business_model)}`);

  const doc = await col.findOne({ companyId: company._id });
  if (!doc) throw new Error(`${COMPANY_NAME} has no platform content document`);

  const items = (doc.onlineQuestions || []).filter(isLongAnswer);
  if (items.some((q) => !q._id)) throw new Error("An item has no _id; refusing to move");
  items.forEach((q) => moved.add(String(q._id)));
  const already = (doc.interviewQuestions || []).filter((q) => moved.has(String(q._id)));
  if (already.length) throw new Error(`${already.length} item(s) already in interviewQuestions`);

  items.forEach((q, i) =>
    console.log(`${i + 1}. [${q.kind} ${q.status}] ${String(q.question).slice(0, 100).replace(/\n/g, " ")}`)
  );
  console.log(
    `\nTo move: ${items.length} | OA now: ${(doc.onlineQuestions || []).length} | Interview now: ${(doc.interviewQuestions || []).length}`
  );
  if (!items.length) {
    console.log("Nothing to move.");
    await mongoose.disconnect();
    return;
  }
  if (!WRITE) {
    console.log("Dry run only. Re-run with --write.");
    await mongoose.disconnect();
    return;
  }

  const ids = items.map((q) => q._id);
  const before = await snapshot(col, company._id);
  const result = await col.updateOne(
    { _id: doc._id, companyId: company._id, "onlineQuestions._id": { $all: ids } },
    {
      $pull: { onlineQuestions: { _id: { $in: ids } } },
      $push: { interviewQuestions: { $each: items } },
      $set: { updatedAt: new Date() },
    }
  );
  if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
    throw new Error(`Update failed for ${COMPANY_NAME}`);
  }
  const after = await snapshot(col, company._id);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`Other data changed: ${JSON.stringify({ before, after })}`);
  }

  const saved = await col.findOne({ _id: doc._id });
  const movedNow = (saved.interviewQuestions || []).filter((q) => moved.has(String(q._id)));
  if (fingerprint(movedNow) !== fingerprint(items)) throw new Error("Moved items differ from originals");
  if ((saved.onlineQuestions || []).some((q) => moved.has(String(q._id)))) {
    throw new Error("Some items are still in onlineQuestions");
  }
  console.log(
    `Moved ${movedNow.length} unchanged. OA now: ${(saved.onlineQuestions || []).length} | Interview now: ${(saved.interviewQuestions || []).length} | MCQs: ${(saved.mcqQuestions || []).length}`
  );
  console.log(`Other companies unchanged: ${before.othersCount} docs`);
  await mongoose.disconnect();
}

main()
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore
    }
    process.exit(1);
  });
