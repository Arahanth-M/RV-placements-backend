/**
 * Print Adzuna category tags for ADZUNA_COUNTRY (uses one API call) and flag
 * any tag in config/jobSync.js that Adzuna does not recognise.
 * Usage: npm run jobs:categories
 */
import dotenv from "dotenv";

dotenv.config();

const { listAdzunaCategories } = await import("../services/jobs/adzunaClient.js");
const { ADZUNA_SYNC_CATEGORIES } = await import("../config/jobSync.js");

const categories = await listAdzunaCategories();
const live = new Set(categories.map((c) => c.tag));
for (const c of categories) {
  const marker = ADZUNA_SYNC_CATEGORIES.includes(c.tag) ? "[synced]" : "        ";
  console.log(`${marker} ${c.tag} — ${c.label}`);
}
const unknown = ADZUNA_SYNC_CATEGORIES.filter((tag) => !live.has(tag));
if (unknown.length) {
  console.warn(`\nNot recognised by Adzuna (remove from config/jobSync.js): ${unknown.join(", ")}`);
}
