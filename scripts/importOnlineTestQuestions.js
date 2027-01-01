/**
 * Insert-only import of MCQs into the `online_test_questions` collection.
 * Never updates or deletes anything, and touches no other collection.
 *
 * Usage:
 *   node scripts/importOnlineTestQuestions.js --file questions.json --bank aptitude-dec-2026 [--dry-run]
 *   node scripts/importOnlineTestQuestions.js --demo 50 --bank demo [--dry-run]
 *
 * File format (JSON array):
 *   [
 *     {
 *       "text": "What is 2 + 2?",
 *       "options": ["3", "4", "5", "22"],
 *       "correct": ["B"]            // one or more option letters
 *     }
 *   ]
 * An item may carry its own "bankTag"; otherwise --bank is used.
 */
import dotenv from "dotenv";
import fs from "fs";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import OnlineTestQuestion, { MAX_OPTIONS, MIN_OPTIONS } from "../models/OnlineTestQuestion.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const LETTERS = "ABCDEF";

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function normalizeItem(raw, index, defaultBank) {
  const where = `Item ${index + 1}`;
  const text = String(raw?.text || "").trim();
  if (!text) throw new Error(`${where}: "text" is required.`);
  const options = Array.isArray(raw?.options) ? raw.options.map((o) => String(o ?? "").trim()) : [];
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS || options.some((o) => !o)) {
    throw new Error(`${where}: needs ${MIN_OPTIONS}-${MAX_OPTIONS} non-empty options.`);
  }
  const correct = (Array.isArray(raw?.correct) ? raw.correct : [raw?.correct])
    .map((c) => String(c ?? "").trim().toUpperCase())
    .filter(Boolean);
  const unique = [...new Set(correct)];
  if (!unique.length || unique.some((c) => LETTERS.indexOf(c) < 0 || LETTERS.indexOf(c) >= options.length)) {
    throw new Error(`${where}: "correct" must list option letters A-${LETTERS[options.length - 1]}.`);
  }
  const bankTag = String(raw?.bankTag || defaultBank || "").trim().toLowerCase();
  if (!bankTag) throw new Error(`${where}: no bankTag (pass --bank).`);
  return {
    text,
    options: options.map((t, i) => ({ id: LETTERS[i].toLowerCase(), text: t })),
    correctOptionIds: unique.map((c) => c.toLowerCase()),
    bankTag,
    topic: String(raw?.topic || "").trim().toLowerCase(),
    explanation: String(raw?.explanation || "").trim(),
  };
}

function demoItems(count) {
  return Array.from({ length: count }, (_, i) => {
    const a = 7 + i;
    const b = 3 + (i % 9);
    if (i % 10 === 9) {
      return {
        text: `Demo Q${i + 1}: Which of these numbers are divisible by ${b}?`,
        options: [String(b * 2), String(b * 3 + 1), String(b * 5), String(b * 7 - 1)],
        correct: ["A", "C"],
      };
    }
    const answer = a * b;
    return {
      text: `Demo Q${i + 1}: What is ${a} × ${b}?`,
      options: [String(answer - b), String(answer), String(answer + 1), String(answer + b)],
      correct: ["B"],
    };
  });
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const bank = argValue("--bank");
  const file = argValue("--file");
  const demo = argValue("--demo");

  let rawItems;
  if (file) {
    rawItems = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), file), "utf8"));
    if (!Array.isArray(rawItems)) throw new Error("The file must contain a JSON array.");
  } else if (demo) {
    rawItems = demoItems(Math.max(1, Math.min(200, Number(demo) || 50)));
  } else {
    throw new Error("Pass --file <questions.json> or --demo <count>.");
  }

  const docs = rawItems.map((item, i) => normalizeItem(item, i, bank));
  const byBank = docs.reduce((acc, d) => ({ ...acc, [d.bankTag]: (acc[d.bankTag] || 0) + 1 }), {});
  console.log(`Validated ${docs.length} questions:`, byBank);

  if (dryRun) {
    console.log("Dry run: nothing written.");
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set.");
  const dbName = String(process.env.MONGODB_DB_NAME || "").trim();
  await mongoose.connect(uri, dbName ? { dbName } : undefined);
  try {
    const inserted = await OnlineTestQuestion.insertMany(docs, { ordered: true });
    console.log(`Inserted ${inserted.length} questions into online_test_questions.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
