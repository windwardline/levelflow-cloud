#!/usr/bin/env node
// Is production up, as someone who is not signed in can see it? Run every
// fifteen minutes by .github/workflows/production-health.yml.
//
// It never POSTs. The functions reach the metered market-data provider only
// after a signed-in POST, so an OPTIONS or a refused GET proves that each one is
// deployed and boots without spending any of that budget.

const SITE = process.env.SITE_URL || "https://levelflow.windwardline.com";
const SUPABASE = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const MAX_ATTEMPTS = 2; // absorbs one cold start; an outage still fails
const RETRY_DELAY_MS = Number(process.env.HEALTH_RETRY_DELAY_MS ?? 5_000);

function emit(severity, outcome, details) {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    service: "levelflow-production",
    severity,
    outcome,
    ...details,
  });
  (severity === "error" ? console.error : console.log)(line);
}

const request = (url, options = {}) =>
  fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });

const expectStatus = (path, method, status) => async () => {
  const response = await request(`${SUPABASE}/functions/v1/${path}`, { method });
  return response.status === status ? null : `expected ${status}, got ${response.status}`;
};

/** Each check returns null, or what is wrong. */
const checks = {
  site: async () => {
    const page = await request(SITE);
    if (!page.ok) return `page answered ${page.status}`;
    const script = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    if (!script) return "page does not load the app";
    const bundle = await request(SITE + script);
    const type = bundle.headers.get("content-type") ?? "";
    return bundle.ok && type.includes("javascript") ? null : `bundle answered ${bundle.status} ${type}`;
  },
  sign_in: async () => {
    const response = await request(`${SUPABASE}/auth/v1/health`, { headers: { apikey: KEY } });
    return response.ok ? null : `answered ${response.status}`;
  },
  // A real read through Postgres. Row-level security must return no rows here.
  database: async () => {
    const response = await request(`${SUPABASE}/rest/v1/profiles?select=id&limit=1`, { headers: { apikey: KEY } });
    if (!response.ok) return `answered ${response.status}`;
    const rows = await response.json();
    return Array.isArray(rows) && rows.length === 0 ? null : "an anonymous read did not come back empty";
  },
  market_data: expectStatus("market-data", "OPTIONS", 204),
  trade_analyzer: expectStatus("trade-analyzer", "OPTIONS", 204),
  news_calendar: expectStatus("news-calendar", "GET", 401),
  outcome_sync: expectStatus("outcome-sync", "GET", 405),
};

async function verify([name, check]) {
  for (let attempt = 1; ; attempt++) {
    const problem = await check().catch((error) => `request failed: ${error?.name ?? "unknown"}`);
    if (problem === null) return true;
    if (attempt === MAX_ATTEMPTS) {
      emit("error", "failed", { check: name, problem, attempt });
      return false;
    }
    emit("warning", "retrying", { check: name, problem, attempt });
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  }
}

if (!SUPABASE || !KEY) {
  emit("error", "failed", { problem: "SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required" });
  process.exitCode = 1;
} else {
  const results = await Promise.all(Object.entries(checks).map(verify));
  if (results.every(Boolean)) emit("info", "ready", { checks: Object.keys(checks) });
  else process.exitCode = 1;
}
