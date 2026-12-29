/**
 * Insert-only, re-runnable seed for the mock test question banks.
 * Writes only to `online_test_questions` and never updates or deletes.
 * A question is skipped when the same text already exists in any bank.
 *
 * Usage:
 *   npm run mock-tests:seed-questions -- --dry-run
 *   npm run mock-tests:seed-questions
 */
import dotenv from "dotenv";
import fs from "fs";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import OnlineTestQuestion from "../models/OnlineTestQuestion.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const SEED_FILES = ["mock-cs-questions.json", "mock-cs-questions-v2.json"];
const LETTERS = ["a", "b", "c", "d", "e", "f"];

const normalize = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

function loadSeedQuestions() {
  const seen = new Set();
  const docs = [];
  for (const file of SEED_FILES) {
    const items = JSON.parse(fs.readFileSync(path.join(__dirname, "data", file), "utf8"));
    for (const item of items) {
      const key = normalize(item.text);
      if (seen.has(key)) throw new Error(`Duplicate question in ${file}: ${item.text}`);
      seen.add(key);
      const doc = new OnlineTestQuestion({
        text: item.text,
        options: item.options.map((text, i) => ({ id: LETTERS[i], text })),
        correctOptionIds: item.correct.map((c) => c.toLowerCase()),
        bankTag: item.bankTag,
      });
      const error = doc.validateSync();
      if (error) throw new Error(`${file}: "${item.text}": ${error.message}`);
      docs.push(doc.toObject());
    }
  }
  return docs;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const docs = loadSeedQuestions();

  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set.");
  const dbName = String(process.env.MONGODB_DB_NAME || "").trim();
  await mongoose.connect(uri, {
    ...(dbName ? { dbName } : {}),
    ...(dryRun ? { autoIndex: false, autoCreate: false } : {}),
  });
  try {
    const existing = await OnlineTestQuestion.find({}).select({ text: 1 }).lean();
    const present = new Set(existing.map((q) => normalize(q.text)));
    const missing = docs.filter((doc) => !present.has(normalize(doc.text)));

    const byBank = {};
    for (const doc of missing) byBank[doc.bankTag] = (byBank[doc.bankTag] || 0) + 1;
    console.log(`Skipping ${docs.length - missing.length} existing questions. New: ${missing.length}`, byBank);

    if (dryRun) {
      console.log("Dry run: nothing written.");
    } else if (missing.length) {
      const inserted = await OnlineTestQuestion.insertMany(missing, { ordered: true });
      console.log(`Inserted ${inserted.length} questions into online_test_questions.`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
