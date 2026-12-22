/**
 * Add 20 MCQs to Devomation AI's OA tab (role: Full Stack Developer (MERN)).
 * 10 are copied verbatim from online_test_questions, 10 are tweaked versions.
 * Reads online_test_questions only; writes only Devomation AI's company_platform_content.
 *
 * Usage:
 *   node scripts/addDevomationAiMcqs.js
 *   node scripts/addDevomationAiMcqs.js --write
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
const ROLE_KEY = "full-stack-developer-mern";

const COPIED = [
  {
    id: "6b266c19eb811afb823638a5",
    answer: "B",
    explanation:
      "Inside an I/O callback the loop is in the poll phase, so the check phase (setImmediate) always runs before the next timers phase (setTimeout).",
  },
  {
    id: "6b266c19eb811afb823638db",
    answer: "B",
    explanation:
      "The third argument true is useCapture, so the listener fires during the capturing phase instead of the bubbling phase.",
  },
  {
    id: "6b266c19eb811afb823638ae",
    answer: "B",
    explanation:
      "Express treats any middleware declared with four parameters (err, req, res, next) as an error handler.",
  },
  {
    id: "6b266c19eb811afb82363898",
    answer: "B",
    explanation:
      "The module wrapper gives every file its own function scope, so top-level variables stay private to that module.",
  },
  {
    id: "6b266c19eb811afb823638aa",
    answer: "B",
    explanation:
      "The event loop only pushes a queued callback once the call stack is empty, so running synchronous code is never interrupted.",
  },
  {
    id: "6b266c19eb811afb823638a1",
    answer: "A",
    explanation:
      "Each loop iteration runs timers (setTimeout/setInterval) → poll (I/O) → check (setImmediate) → close callbacks.",
  },
  {
    id: "6b266c19eb811afb823638be",
    answer: "A",
    explanation:
      "finally runs first and does not handle the rejection, so the error passes through to catch, which logs 'oops'.",
  },
  {
    id: "6b266c19eb811afb823638bb",
    answer: "A",
    explanation:
      "A promise settles only once; resolve(1) wins and the later reject and resolve calls are ignored.",
  },
  {
    id: "6b266c19eb811afb823638d3",
    answer: "B",
    explanation:
      "inner is a closure, so it keeps access to outer's variable a even after outer has returned.",
  },
  {
    id: "6b266c19eb811afb823638cd",
    answer: "A",
    explanation:
      "var x is hoisted and initialised to undefined, so the first log prints undefined and the second prints 5.",
  },
];

const TWEAKED = [
  {
    question: `What is the output?

const total = [5, 10, 15].reduce((acc, n) => acc + n, 20);
console.log(total);`,
    options: ["20", "30", "50", '"2051015"'],
    answer: "C",
    explanation: "reduce starts from the initial value 20 and adds 5, 10 and 15, giving 50.",
  },
  {
    question: `What is the output?

const count = 10;
function show() {
  console.log(count);
  const count = 20;
}
show();`,
    options: ["10", "20", "undefined", "ReferenceError"],
    answer: "D",
    explanation:
      "The inner const count shadows the outer one and is in the temporal dead zone until its declaration, so reading it first throws a ReferenceError.",
  },
  {
    question: `What is the output? (Assume Node.js 11 or later.)

setTimeout(() => {
  console.log('A');
  Promise.resolve().then(() => console.log('B'));
}, 0);
setTimeout(() => console.log('C'), 0);`,
    options: ["A C B", "C A B", "A B C", "B A C"],
    answer: "C",
    explanation:
      "Since Node.js 11, the microtask queue is drained after each timer callback, so B prints before the second timer logs C.",
  },
  {
    question: `What is the output?

for (var i = 1; i <= 3; i++) {
  setTimeout(() => console.log(i * 2), 0);
}`,
    options: ["2 4 6", "8 8 8", "6 6 6", "2 2 2"],
    answer: "B",
    explanation:
      "var is function-scoped, so all three callbacks share one i, which is 4 when they run, and each prints 4 * 2 = 8.",
  },
  {
    question: `What is the output?

const p = new Promise((resolve) => {
  console.log('1');
  resolve('2');
  console.log('3');
});
p.then((v) => console.log(v));
console.log('4');`,
    options: ["1 2 3 4", "1 3 4 2", "4 1 3 2", "1 4 3 2"],
    answer: "B",
    explanation:
      "The executor runs synchronously (1, 3), then 4 logs, and the then callback runs later as a microtask (2).",
  },
  {
    question: `What is the output?

Promise.resolve(5)
  .finally(() => 10)
  .then((v) => console.log(v));`,
    options: ["10", "5", "undefined", "15"],
    answer: "B",
    explanation:
      "The return value of a finally callback is ignored, so the original value 5 passes through to then.",
  },
  {
    question: "Which statement about JWTs is FALSE?",
    options: [
      "The payload is Base64URL-encoded, not encrypted, so anyone holding the token can read it",
      "The signature lets the server detect whether the token was tampered with",
      "A token signed with HS256 can be verified without knowing the secret",
      "The exp claim sets when the token expires",
    ],
    answer: "C",
    explanation:
      "HS256 is a symmetric HMAC, so verifying the signature requires the same secret that was used to sign it.",
  },
  {
    question: "Which of these operations does NOT use libuv's thread pool?",
    options: [
      "fs.readFile",
      "crypto.pbkdf2",
      "zlib.gzip",
      "Receiving HTTP requests on a TCP socket",
    ],
    answer: "D",
    explanation:
      "Network I/O uses the OS's non-blocking mechanisms (epoll, kqueue, IOCP) directly, while file system, crypto and zlib work runs on the thread pool.",
  },
  {
    question: "Which statement about Express middleware is FALSE?",
    options: [
      "Middleware runs in the order it is registered",
      "app.use('/api', fn) runs fn for /api and for paths under it, like /api/users",
      "Middleware can change req and res before passing control on",
      "Middleware registered after a route that has already sent a response still runs for that request",
    ],
    answer: "D",
    explanation:
      "Once a route sends a response without calling next(), the chain stops, so middleware registered after it does not run for that request.",
  },
  {
    question: "Which statement about reconciliation in React is FALSE?",
    options: [
      "If an element's type changes (for example <div> to <span>), React tears down the old subtree and builds a new one",
      "Using the array index as a key can cause bugs when items are reordered or inserted",
      "React rebuilds the entire real DOM on every state change",
      "Keys only need to be unique among siblings",
    ],
    answer: "C",
    explanation:
      "React diffs the new element tree against the previous one and applies only the minimal changes to the real DOM.",
  },
];

/** Interleave copied and tweaked items so the tab alternates between them. */
const ORDER = COPIED.flatMap((_, i) => [["copied", i], ["tweaked", i]]);

function mcqItem({ question, options, answer, explanation }, now) {
  const letters = ["A", "B", "C", "D"];
  if (options.length !== 4) throw new Error(`Expected 4 options: ${question}`);
  if (!letters.includes(answer)) throw new Error(`Bad answer ${answer}: ${question}`);
  const mcqOptions = options.map((text, i) => ({ id: letters[i], text }));
  return {
    prepRoleKey: ROLE_KEY,
    question,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    answer,
    intuition: explanation,
    mcqMetadata: { options: mcqOptions, correctOptionId: answer, explanation },
    status: "approved",
    isAnonymous: false,
    approvedAt: now,
  };
}

function fingerprint(rows) {
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

async function snapshot(db, keepId) {
  const bank = await db
    .collection("online_test_questions")
    .find({})
    .sort({ _id: 1 })
    .toArray();
  const others = await db
    .collection("company_platform_content")
    .find({ companyId: { $ne: keepId } })
    .sort({ _id: 1 })
    .toArray();
  return {
    bankCount: bank.length,
    bank: fingerprint(bank),
    othersCount: others.length,
    others: fingerprint(others),
  };
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  await mongoose.connect(process.env.MONGO_URI, {
    dbName: process.env.MONGODB_DB_NAME,
    serverSelectionTimeoutMS: 20000,
  });
  const db = mongoose.connection.db;
  const col = db.collection("company_platform_content");

  const rows = await db.collection("companies").find({ name: COMPANY_NAME }).project({ name: 1 }).toArray();
  if (rows.length !== 1) throw new Error(`Expected one ${COMPANY_NAME}, found ${rows.length}`);
  const company = rows[0];

  const doc = await col.findOne({ companyId: company._id });
  if (!doc) throw new Error(`${COMPANY_NAME} has no platform content document`);
  if (!(doc.prepRoles || []).some((role) => role?.key === ROLE_KEY)) {
    throw new Error(`${COMPANY_NAME} has no prep role ${ROLE_KEY}`);
  }

  const bankRows = await db
    .collection("online_test_questions")
    .find({ _id: { $in: COPIED.map((c) => new mongoose.Types.ObjectId(c.id)) } })
    .toArray();
  const bankById = new Map(bankRows.map((row) => [String(row._id), row]));

  const now = new Date();
  const copied = COPIED.map((c) => {
    const row = bankById.get(c.id);
    if (!row) throw new Error(`Bank question ${c.id} not found`);
    const ids = (row.options || []).map((opt) => String(opt.id).toUpperCase());
    if (ids.join("") !== "ABCD") throw new Error(`Unexpected option ids for ${c.id}: ${ids}`);
    const correct = (row.correctOptionIds || []).map((id) => String(id).toUpperCase());
    if (correct.length !== 1 || correct[0] !== c.answer) {
      throw new Error(`Answer mismatch for ${c.id}: bank=${correct} expected=${c.answer}`);
    }
    return mcqItem(
      { question: row.text, options: row.options.map((opt) => opt.text), answer: c.answer, explanation: c.explanation },
      now
    );
  });
  const tweaked = TWEAKED.map((t) => mcqItem(t, now));
  const items = ORDER.map(([kind, i]) => (kind === "copied" ? copied[i] : tweaked[i]));

  const existing = new Set((doc.mcqQuestions || []).map((q) => String(q?.question || "").trim()));
  const dupes = items.filter((item) => existing.has(item.question.trim()));
  if (dupes.length) throw new Error(`${dupes.length} MCQ(s) already present; refusing to add twice`);

  items.forEach((item, i) => {
    console.log(`\n${i + 1}. ${item.question}`);
    item.mcqMetadata.options.forEach((opt) => console.log(`   ${opt.id}) ${opt.text}`));
    console.log(`   Answer: ${item.answer} | ${item.intuition}`);
  });
  console.log(`\n${items.length} MCQs ready (existing MCQs: ${(doc.mcqQuestions || []).length})`);

  if (!WRITE) {
    console.log("Dry run only. Re-run with --write.");
    await mongoose.disconnect();
    return;
  }

  const before = await snapshot(db, company._id);
  const result = await col.updateOne(
    { _id: doc._id, companyId: company._id },
    { $push: { mcqQuestions: { $each: items } }, $set: { updatedAt: now } }
  );
  if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
    throw new Error(`Update failed for ${COMPANY_NAME}`);
  }
  const after = await snapshot(db, company._id);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`Other data changed: ${JSON.stringify({ before, after })}`);
  }

  const saved = await col.findOne({ _id: doc._id }, { projection: { mcqQuestions: 1 } });
  const forRole = (saved.mcqQuestions || []).filter((q) => q?.prepRoleKey === ROLE_KEY);
  console.log(`${COMPANY_NAME} MCQs for ${ROLE_KEY}: ${forRole.length}`);
  console.log(`online_test_questions unchanged: ${before.bankCount} docs`);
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
