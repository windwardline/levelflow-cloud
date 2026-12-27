import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import test from "node:test";

// The check runs as the workflow runs it, a process judged by its exit code,
// against a stand-in for the site and for Supabase.
const RUNNER = new URL("../scripts/verify-production-health.mjs", import.meta.url).pathname;

type Answer = { status: number; body?: string; type?: string };
const HEALTHY: Record<string, Answer> = {
  "GET /": {
    status: 200,
    type: "text/html",
    body: '<div id="root"></div><script type="module" src="/assets/index-abc.js"></script>',
  },
  "GET /assets/index-abc.js": { status: 200, type: "text/javascript", body: "1" },
  "GET /auth/v1/health": { status: 200, type: "application/json", body: '{"name":"GoTrue"}' },
  "GET /rest/v1/profiles": { status: 200, type: "application/json", body: "[]" },
  "OPTIONS /functions/v1/market-data": { status: 204 },
  "OPTIONS /functions/v1/trade-analyzer": { status: 204 },
  "GET /functions/v1/news-calendar": { status: 401 },
  "GET /functions/v1/outcome-sync": { status: 405 },
};

async function verify(change: Record<string, Answer[]> = {}, env: Record<string, string> = {}) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const route = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    seen.push(route);
    const queue = change[route];
    const answer = (queue && (queue.length > 1 ? queue.shift() : queue[0])) ?? HEALTHY[route] ?? { status: 404 };
    res.writeHead(answer.status, answer.type ? { "content-type": answer.type } : {});
    res.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [RUNNER], {
    env: {
      PATH: process.env.PATH,
      SITE_URL: base,
      SUPABASE_URL: base,
      SUPABASE_PUBLISHABLE_KEY: "test-key",
      HEALTH_RETRY_DELAY_MS: "1",
      ...env,
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  server.close();
  return { code, output, seen };
}

test("a healthy production passes and every part is asked", async () => {
  const { code, output, seen } = await verify();
  assert.equal(code, 0, output);
  assert.deepEqual([...new Set(seen)].sort(), Object.keys(HEALTHY).sort());
});

test("no request can spend the market-data budget", async () => {
  const { seen } = await verify();
  assert.deepEqual(seen.filter((route) => !/^(GET|OPTIONS) /.test(route)), []);
});

for (const [name, route, answer] of [
  ["the site is down", "GET /", { status: 500 }],
  ["the page is not the app", "GET /", { status: 200, type: "text/html", body: "<h1>Parked</h1>" }],
  ["the bundle is answered with a page", "GET /assets/index-abc.js", { status: 200, type: "text/html", body: "<div>" }],
  ["sign-in is down", "GET /auth/v1/health", { status: 503 }],
  ["the database does not answer", "GET /rest/v1/profiles", { status: 503, body: "{}" }],
  ["an anonymous read returns someone's row", "GET /rest/v1/profiles", { status: 200, body: '[{"id":1}]' }],
  ["a function is not deployed", "OPTIONS /functions/v1/trade-analyzer", { status: 404 }],
  ["a function fails to boot", "GET /functions/v1/outcome-sync", { status: 503 }],
  ["a protected function lets a stranger in", "GET /functions/v1/news-calendar", { status: 200, body: "{}" }],
] as [string, string, Answer][]) {
  test(`it fails when ${name}`, async () => {
    const { code, output } = await verify({ [route]: [answer] });
    assert.equal(code, 1, output);
    assert.match(output, /"outcome":"failed"/);
  });
}

test("one slow start is retried, logged and forgiven", async () => {
  const route = "GET /rest/v1/profiles";
  const { code, output } = await verify({ [route]: [{ status: 503 }, HEALTHY[route]] });
  assert.equal(code, 0, output);
  assert.match(output, /"outcome":"retrying"/);
});

test("missing configuration fails instead of checking less", async () => {
  for (const name of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]) {
    const { code, seen } = await verify({}, { [name]: "" });
    assert.equal(code, 1);
    assert.deepEqual(seen, []);
  }
});

test("the key is never logged", async () => {
  const { output } = await verify({ "GET /auth/v1/health": [{ status: 500, body: "test-key" }] });
  assert.doesNotMatch(output, /test-key/);
});

test("the workflow runs it every fifteen minutes", () => {
  const workflow = readFileSync(".github/workflows/production-health.yml", "utf8");
  assert.match(workflow, /cron: "7,22,37,52 \* \* \* \*"/);
  assert.match(workflow, /run: node scripts\/verify-production-health\.mjs/);
});

test("a run GitHub's own outage killed is retried, not reported as production", () => {
  const name = readFileSync(".github/workflows/production-health.yml", "utf8").match(/^name: (.+)$/m)?.[1];
  const retried = readFileSync(".github/workflows/retry-infra-failures.yml", "utf8").match(/workflows: \[(.+)\]/)?.[1];
  assert.ok(name && retried?.split(", ").includes(name));
});
