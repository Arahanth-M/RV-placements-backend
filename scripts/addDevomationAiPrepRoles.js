/**
 * Add prep roles for Devomation AI only.
 * Does not edit questions, experiences, or any other company.
 *
 * Usage:
 *   node scripts/addDevomationAiPrepRoles.js
 *   node scripts/addDevomationAiPrepRoles.js --write
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import { normalizePrepRoleKey } from "../utils/prepRole.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const WRITE = process.argv.includes("--write");
const COMPANY_NAME = "Devomation AI";
const ROLE_LABELS = ["Full Stack Developer (MERN)", "AI Engineer"];

function snapshotOthers(col, keepId) {
  return col
    .find({ companyId: { $ne: keepId } }, { projection: { companyId: 1, updatedAt: 1 } })
    .toArray()
    .then((rows) =>
      rows.map((row) => ({
        id: String(row.companyId),
        updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : "",
      }))
    );
}

function sameSnapshot(before, after) {
  if (before.length !== after.length) return false;
  const afterById = new Map(after.map((row) => [row.id, row]));
  return before.every((row) => afterById.get(row.id)?.updatedAt === row.updatedAt);
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  const roles = ROLE_LABELS.map((label) => normalizePrepRoleKey(label));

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
  console.log(`${COMPANY_NAME} id=${company._id} business_model=${JSON.stringify(company.business_model)}`);

  const doc = await col.findOne({ companyId: company._id });
  const existing = doc?.prepRoles || [];
  const existingKeys = new Set(existing.map((role) => String(role?.key ?? "")));
  const toAdd = roles.filter((role) => !existingKeys.has(role.key));
  console.log(`existing prepRoles=${JSON.stringify(existing)}`);
  console.log(`toAdd=${JSON.stringify(toAdd)} (content doc ${doc ? "exists" : "will be created"})`);

  if (!WRITE) {
    console.log("Dry run only. Re-run with --write.");
    await mongoose.disconnect();
    return;
  }
  if (toAdd.length === 0) {
    console.log("Nothing to add.");
    await mongoose.disconnect();
    return;
  }

  const before = await snapshotOthers(col, company._id);
  const now = new Date();
  const result = await col.updateOne(
    { companyId: company._id },
    {
      $push: { prepRoles: { $each: toAdd } },
      $set: { updatedAt: now },
      $setOnInsert: {
        companyId: company._id,
        onlineQuestions: [],
        interviewQuestions: [],
        interviewExperiences: [],
        internshipExperiences: [],
        mustDoTopics: [],
        codingQuestions: [],
        mcqQuestions: [],
        researchSources: [],
        researchLinksSummaries: [],
        createdAt: now,
      },
    },
    { upsert: true }
  );
  if (result.matchedCount + result.upsertedCount !== 1) {
    throw new Error(`Update failed for ${COMPANY_NAME}`);
  }

  const after = await snapshotOthers(col, company._id);
  if (!sameSnapshot(before, after)) throw new Error("Another company document changed");

  const { invalidateCompanyDetailCache } = await import("../services/companyDetailCache.js");
  await invalidateCompanyDetailCache(String(company._id));

  const saved = await col.findOne({ companyId: company._id }, { projection: { prepRoles: 1 } });
  console.log(`${COMPANY_NAME} prepRoles=${JSON.stringify(saved.prepRoles)}`);
  console.log(`Other companies unchanged: ${before.length}`);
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
