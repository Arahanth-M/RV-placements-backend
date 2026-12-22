import {
  classifyExperienceLevel,
  isJunkListing,
  normalizeAdzunaJob,
} from "../../services/jobs/jobNormalizer.js";

const RAW = {
  id: "6016555175",
  title: "UI/UX Design Intern",
  company: { display_name: "Papigen" },
  location: { display_name: "Gurgaon, Haryana", area: ["India", "Haryana", "Gurgaon"] },
  description: "<b>Location:</b> Remote   Duration: 3 to 6 months",
  category: { tag: "it-jobs", label: "IT Jobs" },
  created: "2026-12-22T10:04:31Z",
  redirect_url: "https://www.adzuna.in/details/6016555175?utm_medium=api",
  salary_min: 120000,
  salary_is_predicted: "0",
  contract_time: "full_time",
};

describe("classifyExperienceLevel", () => {
  it.each([
    ["Software Engineering Intern", "intern"],
    ["Java developer fresher", "entry"],
    ["Graduate Engineer Trainee", "entry"],
    ["SDE 1 - Backend", "entry"],
    ["Sr. Process Analyst Human Resource Operations", "senior"],
    ["Engineering Manager", "senior"],
    ["Data Analyst (3-5 years)", "mid"],
    ["Backend Developer 7+ years", "senior"],
    ["Management Trainee", "entry"],
    ["Data Analyst", "unknown"],
  ])("%s -> %s", (title, level) => {
    expect(classifyExperienceLevel(title)).toBe(level);
  });
});

describe("isJunkListing", () => {
  it("drops test companies and empty titles", () => {
    expect(isJunkListing({ title: "Java developer fresher", companyName: "Test" })).toBe(true);
    expect(isJunkListing({ title: "", companyName: "IBM" })).toBe(true);
    expect(isJunkListing({ title: "Java developer", companyName: "IBM" })).toBe(false);
  });
});

describe("normalizeAdzunaJob", () => {
  it("maps Adzuna fields to JobOpening fields", () => {
    const doc = normalizeAdzunaJob(RAW);
    expect(doc).toMatchObject({
      source: "adzuna",
      externalId: "6016555175",
      title: "UI/UX Design Intern",
      company: { name: "Papigen" },
      location: { display: "Gurgaon, Haryana", city: "Gurgaon", state: "Haryana", country: "India" },
      category: { tag: "it-jobs", label: "IT Jobs" },
      experienceLevel: "intern",
      contractTime: "full_time",
      salary: { min: 120000, max: null, isPredicted: false },
      applyUrl: RAW.redirect_url,
    });
    expect(doc.descriptionSnippet).toBe("Location: Remote Duration: 3 to 6 months");
    expect(doc.postedAt.toISOString()).toBe("2026-12-22T10:04:31.000Z");
    expect(doc.dedupeKey).toHaveLength(40);
  });

  it("handles country-only locations and remote titles", () => {
    const doc = normalizeAdzunaJob({
      ...RAW,
      title: "Remote Frontend Developer",
      location: { display_name: "India", area: ["India"] },
    });
    expect(doc.location).toMatchObject({ display: "India", city: "", state: "", isRemote: true });
  });

  it("rejects listings without id, date, https link, or with junk companies", () => {
    expect(normalizeAdzunaJob({ ...RAW, id: "" })).toBeNull();
    expect(normalizeAdzunaJob({ ...RAW, created: "not-a-date" })).toBeNull();
    expect(normalizeAdzunaJob({ ...RAW, redirect_url: "http://example.com" })).toBeNull();
    expect(normalizeAdzunaJob({ ...RAW, company: { display_name: "Test" } })).toBeNull();
  });

  it("flags predicted salaries", () => {
    expect(normalizeAdzunaJob({ ...RAW, salary_is_predicted: "1" }).salary.isPredicted).toBe(true);
  });
});
