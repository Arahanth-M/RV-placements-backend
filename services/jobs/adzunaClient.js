import { ADZUNA_API_BASE, adzunaSyncSettings } from "../../config/jobSync.js";

export function adzunaCredentials() {
  return {
    appId: String(process.env.ADZUNA_APP_ID || "").trim(),
    appKey: String(process.env.ADZUNA_APP_KEY || "").trim(),
  };
}

export function isAdzunaConfigured() {
  const { appId, appKey } = adzunaCredentials();
  return Boolean(appId && appKey);
}

export class AdzunaApiError extends Error {
  constructor(message, { status = 0, code = "adzuna_error" } = {}) {
    super(message);
    this.name = "AdzunaApiError";
    this.status = status;
    this.code = code;
  }
}

function adzunaUrl(path, params) {
  const { appId, appKey } = adzunaCredentials();
  const url = new URL(`${ADZUNA_API_BASE}${path}`);
  url.searchParams.set("app_id", appId);
  url.searchParams.set("app_key", appKey);
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

/** Never log the URL: it carries app_key. */
async function adzunaGet(path, params, { fetchImpl = fetch, timeoutMs } = {}) {
  if (!isAdzunaConfigured()) {
    throw new AdzunaApiError("Adzuna credentials are not configured", { code: "not_configured" });
  }
  const settings = adzunaSyncSettings();
  let res;
  try {
    res = await fetchImpl(adzunaUrl(path, params), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs || settings.requestTimeoutMs),
    });
  } catch (err) {
    throw new AdzunaApiError(`Adzuna request failed: ${err?.name || "network_error"}`, {
      code: "network_error",
    });
  }
  if (!res.ok) {
    const code =
      res.status === 401 || res.status === 403
        ? "auth_failed"
        : res.status === 429
          ? "rate_limited"
          : "http_error";
    throw new AdzunaApiError(`Adzuna responded with HTTP ${res.status}`, {
      status: res.status,
      code,
    });
  }
  try {
    return await res.json();
  } catch {
    throw new AdzunaApiError("Adzuna returned invalid JSON", { status: res.status, code: "bad_json" });
  }
}

/**
 * One page of job ads (one API call).
 * @param {{ country?: string, page?: number, category?: string, what?: string, resultsPerPage?: number, maxDaysOld?: number }} query
 * @returns {Promise<{ count: number, results: object[] }>}
 */
export async function searchAdzunaJobs(query = {}, opts = {}) {
  const settings = adzunaSyncSettings();
  const country = query.country || settings.country;
  const page = Number(query.page) > 0 ? Math.floor(Number(query.page)) : 1;
  const data = await adzunaGet(
    `/jobs/${encodeURIComponent(country)}/search/${page}`,
    {
      results_per_page: query.resultsPerPage || settings.resultsPerPage,
      category: query.category,
      what: query.what,
      max_days_old: query.maxDaysOld,
      sort_by: "date",
      "content-type": "application/json",
    },
    opts
  );
  return {
    count: Number(data?.count) || 0,
    results: Array.isArray(data?.results) ? data.results : [],
  };
}

/** @returns {Promise<{ tag: string, label: string }[]>} */
export async function listAdzunaCategories(opts = {}) {
  const settings = adzunaSyncSettings();
  const data = await adzunaGet(
    `/jobs/${encodeURIComponent(settings.country)}/categories`,
    { "content-type": "application/json" },
    opts
  );
  return (Array.isArray(data?.results) ? data.results : []).map((c) => ({
    tag: String(c?.tag || ""),
    label: String(c?.label || ""),
  }));
}
