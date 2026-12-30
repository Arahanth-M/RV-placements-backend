/**
 * Writes explanations onto existing `online_test_questions` documents.
 * Updates only the `explanation` field. Never inserts, deletes, or touches
 * any other collection.
 *
 * Usage:
 *   node scripts/backfillOnlineTestQuestionExplanations.js --dry-run
 *   node scripts/backfillOnlineTestQuestionExplanations.js
 */
import dotenv from "dotenv";
import fs from "fs";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import OnlineTestQuestion from "../models/OnlineTestQuestion.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const EXPLANATION_DIR = path.join(__dirname, "data", "explanations");
const MIN_EXPLANATION_LENGTH = 40;

function loadExplanations() {
  const files = fs.readdirSync(EXPLANATION_DIR).filter((name) => name.endsWith(".json")).sort();
  if (!files.length) throw new Error(`No explanation JSON files in ${EXPLANATION_DIR}`);
  const byId = new Map();
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(EXPLANATION_DIR, file), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`${file} must be an object of questionId -> explanation.`);
    }
    for (const [id, text] of Object.entries(raw)) {
      const explanation = String(text || "").trim();
      if (!mongoose.Types.ObjectId.isValid(id)) throw new Error(`${file}: invalid id ${id}`);
      if (explanation.length < MIN_EXPLANATION_LENGTH) {
        throw new Error(`${file}: explanation for ${id} is too short.`);
      }
      if (byId.has(id)) throw new Error(`Duplicate explanation id ${id} in ${file}`);
      byId.set(id, explanation);
    }
  }
  return byId;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const explanations = loadExplanations();

  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set.");
  const dbName = String(process.env.MONGODB_DB_NAME || "").trim();
  await mongoose.connect(uri, {
    ...(dbName ? { dbName } : {}),
    ...(dryRun ? { autoIndex: false, autoCreate: false } : {}),
  });

  try {
    const questions = await OnlineTestQuestion.find({}).select({ _id: 1, bankTag: 1, explanation: 1 }).lean();
    const dbIds = new Set(questions.map((q) => String(q._id)));
    const missingInFiles = questions.filter((q) => !explanations.has(String(q._id)));
    const extraInFiles = [...explanations.keys()].filter((id) => !dbIds.has(id));
    if (missingInFiles.length || extraInFiles.length) {
      throw new Error(
        `Explanation coverage mismatch. Missing in files: ${missingInFiles.length}. Extra ids: ${extraInFiles.length}.`
      );
    }

    let unchanged = 0;
    let toUpdate = 0;
    const ops = [];
    for (const question of questions) {
      const next = explanations.get(String(question._id));
      if (String(question.explanation || "").trim() === next) {
        unchanged += 1;
        continue;
      }
      toUpdate += 1;
      ops.push({
        updateOne: {
          filter: { _id: question._id },
          update: { $set: { explanation: next } },
        },
      });
    }

    console.log(
      `Questions: ${questions.length}. Already matching: ${unchanged}. To update: ${toUpdate}.`
    );
    if (dryRun) {
      console.log("Dry run: nothing written.");
      return;
    }
    if (ops.length) {
      const result = await OnlineTestQuestion.bulkWrite(ops, { ordered: true });
      console.log(`Updated explanation on ${result.modifiedCount} online_test_questions documents.`);
    }

    const missingAfter = await OnlineTestQuestion.countDocuments({
      $or: [{ explanation: { $exists: false } }, { explanation: "" }, { explanation: null }],
    });
    if (missingAfter) throw new Error(`${missingAfter} questions still have no explanation.`);
    console.log("Every online_test_questions document now has an explanation.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
