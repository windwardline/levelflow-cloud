import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";

// Vercel sets VITE_VERCEL_GIT_* at build time, the commit author's name among
// them. Vite inlines the whole env object wherever `import.meta.env` is read as
// a value rather than by key, which published that name in the live bundle until
// 2026-12-31. CI has no such variables, so this build supplies its own.

const published = {
  VITE_DONATION_PAYPAL_URL: "https://paypal.example/canary-published",
};
const withheld = {
  VITE_VERCEL_GIT_COMMIT_AUTHOR_LOGIN: "canary-author-login",
  VITE_VERCEL_GIT_COMMIT_AUTHOR_NAME: "canary-author-name",
  VITE_VERCEL_GIT_COMMIT_MESSAGE: "canary-commit-message",
  VITE_VERCEL_GIT_COMMIT_SHA: "canary-commit-sha",
  VITE_UNDECLARED_BY_THE_APP: "canary-undeclared",
};

test("the bundle carries only the variables the app reads by name", async () => {
  Object.assign(process.env, published, withheld);

  const result = await build({
    build: { write: false },
    logLevel: "silent",
    root: fileURLToPath(new URL("..", import.meta.url)),
  });
  assert.ok("output" in result, "expected one build output");

  const bundle = result.output
    .map((file) => file.type === "chunk" ? file.code : String(file.source))
    .join("\n");

  for (const value of Object.values(published)) {
    assert.ok(bundle.includes(value), `${value} is missing, so this build did not read the variables set here`);
  }
  for (const [name, value] of Object.entries(withheld)) {
    assert.ok(!bundle.includes(name), `${name} is in the bundle`);
    assert.ok(!bundle.includes(value), `the value of ${name} is in the bundle`);
  }
  assert.ok(!bundle.includes("VITE_VERCEL_"), "a VITE_VERCEL_ variable is in the bundle");
});
