process.env.REDIS_URL = "redis://127.0.0.1:6379/15";
const DB = `rv_counts_e2e_${Date.now()}`;

const mongoose = (await import("mongoose")).default;
const express = (await import("express")).default;
const { connectRedis, default: redis } = await import("./src/utils/redisClient.js");
const { default: companyRouter } = await import("./routes/companyRoutes.js");
const { default: CompanyStatic } = await import("./models/CompanyStatic.js");
const { invalidateCompanyListCache } = await import("./services/companyListCache.js");
const { groupCompaniesByGeneralCategory, GENERAL_COMPANY_CATEGORIES } = await import(
  "./utils/generalCompanyCategory.js"
);

let pass = 0;
let fail = 0;
const check = (label, ok, extra = "") => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  ${extra}` : ""}`);
};

await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`);
await connectRedis();
await redis.flushDb();

const seed = [
  ["Alpha Pay", "Fintech"],
  ["Beta Bank", "Banking and financial services"],
  ["Gamma Shop", "E-commerce"],
  ["Delta Chips", "Semiconductors"],
  ["Epsilon", ""],
  ["Zeta Labs", "Startup"],
];
await CompanyStatic.collection.insertMany(
  seed.map(([name, business_model]) => ({
    name,
    nameKey: name.toLowerCase(),
    business_model,
    platformListed: true,
  }))
);

const app = express();
app.use("/api/companies", companyRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/companies`;
const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
};

try {
  const first = await get("/general-category-counts");
  check("counts endpoint returns 200", first.status === 200, JSON.stringify(first.body));

  const [list, listed] = await Promise.all([get("/"), get("/platform-listed")]);
  check("GET / still works", list.status === 200 && Array.isArray(list.body));
  const seen = new Set();
  const merged = [...list.body, ...listed.body].filter((c) => {
    const id = String(c._id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const grouped = groupCompaniesByGeneralCategory(merged);
  const expected = Object.fromEntries(
    GENERAL_COMPANY_CATEGORIES.map((c) => [c.id, grouped[c.id].length])
  );
  check(
    "counts match what the page computes from the full lists",
    JSON.stringify(first.body.counts) === JSON.stringify(expected),
    JSON.stringify(expected)
  );
  check("total matches", first.body.total === merged.length);

  const keys = await redis.keys("companies:list:*general-counts*");
  check("counts cached in Redis under the list prefix", keys.length === 1, keys.join(","));
  const ttl = keys[0] ? await redis.ttl(keys[0]) : -1;
  check("cache TTL is about 2 minutes", ttl > 100 && ttl <= 120, `ttl=${ttl}`);

  await CompanyStatic.collection.insertOne({
    name: "Eta Pay",
    nameKey: "eta pay",
    business_model: "Fintech",
    platformListed: true,
  });
  const cachedHit = await get("/general-category-counts");
  check("second call served from cache", cachedHit.body.counts.fintech === first.body.counts.fintech);

  await invalidateCompanyListCache();
  const fresh = await get("/general-category-counts");
  check(
    "invalidateCompanyListCache clears counts too",
    fresh.body.counts.fintech === first.body.counts.fintech + 1,
    `fintech=${fresh.body.counts.fintech}`
  );
} catch (e) {
  fail++;
  console.log("FAIL  crashed:", e?.stack || e);
} finally {
  server.close();
  await mongoose.connection.db.dropDatabase();
  await redis.flushDb();
  await mongoose.disconnect();
  await redis.quit();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
