/**
 * Builds the bundled WebP logos shown on the /general Company Prep Hub category cards.
 *
 * Reads RV-placements-frontend/src/assets/company-logos/hub/hubLogos.json
 * ({ [categoryId]: [{ name, domain, file }] }), downloads each logo once through
 * the site's /api/logo proxy, and writes 144×144 WebP files next to the manifest.
 *
 * Usage (from RV-placements-backend):
 *   node scripts/buildHubCategoryLogos.js [--base https://onestopplacementprep.in] [--force]
 *
 * Existing files are skipped unless --force is given. Logos that cannot be fetched are
 * reported and left out; the card then shows the same letter avatar the site uses today.
 */
import fs from "fs";
import path from "path";
import sharp from "sharp";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_DIR = path.resolve(__dirname, "../../RV-placements-frontend/src/assets/company-logos/hub");
const MANIFEST = path.join(HUB_DIR, "hubLogos.json");
const SIZE = 144;

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const base = argValue("--base", "https://onestopplacementprep.in").replace(/\/+$/, "");
const force = process.argv.includes("--force");

async function fetchLogo(domain) {
  const url = `${base}/api/logo?domain=${encodeURIComponent(domain)}&size=${SIZE}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function toWebp(input, outFile) {
  await sharp(input)
    .resize(SIZE, SIZE, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 1 } })
    .webp({ quality: 82, effort: 6 })
    .toFile(outFile);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
const entries = Object.values(manifest).flat();
const wanted = new Set(entries.map((entry) => entry.file));
let written = 0;
let skipped = 0;
const failed = [];

for (const entry of entries) {
  const outFile = path.join(HUB_DIR, entry.file);
  if (!force && fs.existsSync(outFile)) {
    skipped += 1;
    continue;
  }
  try {
    await toWebp(await fetchLogo(entry.domain), outFile);
    written += 1;
    console.log(`ok    ${entry.file.padEnd(48)} ${entry.domain}`);
  } catch (error) {
    failed.push(entry);
    console.log(`FAIL  ${entry.file.padEnd(48)} ${entry.domain} (${error.message})`);
  }
}

const orphans = fs
  .readdirSync(HUB_DIR)
  .filter((file) => file.endsWith(".webp") && !wanted.has(file));

console.log(`\nWritten ${written}, skipped ${skipped} existing, failed ${failed.length}.`);
if (failed.length) {
  console.log("Failed logos fall back to a letter avatar. Fix their domain in hubLogos.json and re-run.");
}
if (orphans.length) {
  console.log(`Not in the manifest any more (safe to delete): ${orphans.join(", ")}`);
}
