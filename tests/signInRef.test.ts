import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { newSignInRef, returnAddress, urlWithoutSignInRef } from "../src/lib/signInRef";

const SITE = "https://levelflow.windwardline.com/";
const script = readFileSync("scripts/ops/update-auth-brand.sh", "utf8");

// Gmail groups mail that shares a subject and folds away the part that repeats,
// which for a second sign-in email is the button.
describe("each sign-in email gets a reference of its own", () => {
  it("adds it to the production address, with or without the trailing slash", () => {
    assert.equal(returnAddress(SITE, "7f3a"), `${SITE}?ref=7f3a`);
    assert.equal(returnAddress("https://levelflow.windwardline.com", "7f3a"), `${SITE}?ref=7f3a`);
  });

  it("leaves every other address alone, because the allow list may hold it exactly", () => {
    for (const url of ["http://localhost:5173", "https://levelflow.example.com/"]) {
      assert.equal(returnAddress(url, "7f3a"), url);
    }
  });

  it("makes four hex characters, and not the same four each time", () => {
    const refs = Array.from({ length: 50 }, newSignInRef);
    for (const ref of refs) assert.match(ref, /^[0-9a-f]{4}$/);
    assert.ok(new Set(refs).size > 25);
  });

  it("is where the subject template looks for it", () => {
    const at = returnAddress(SITE, "").length;
    assert.ok(script.includes(
      `{{ if eq (len .RedirectTo) ${at + 4} }} ({{ slice .RedirectTo ${at} }}){{ end }}`,
    ));
    const subject = /^export SUBJECT='(.+)'$/m.exec(script)?.[1] ?? "";
    assert.match(subject, /^Your Levelflow sign-in link\{\{/);
    // Supabase's token hash covers the address and a six-digit code, so four of
    // its characters would leave about fifteen codes to guess.
    assert.doesNotMatch(subject, /Token/);
  });

  // The check after the change runs Python inside a quoted shell string. From
  // 2026-08-02 the shell ate the quotes around one color, and a good change was
  // reported as a mismatch. So run the real check on the real settings.
  it("accepts the settings it sends, and refuses the old subject", () => {
    const subject = /^export SUBJECT=.+$/m.exec(script)?.[0];
    const payload = /<<'PY'\n([\s\S]*?)\nPY\n/.exec(script)?.[1];
    const verify = /^verify\(\) \{[\s\S]*?^\}$/m.exec(script)?.[0];
    assert.ok(subject && payload && verify);
    const check = (change: string) => spawnSync("bash", ["-c", [
      subject,
      "sent=$(RESEND_KEY=x python3 -c \"$PAYLOAD\")",
      change,
      "curl() { printf '%s' \"$sent\"; }",
      "API=x AUTH_FILE=x",
      verify,
      "verify",
    ].join("\n")], { encoding: "utf8", env: { ...process.env, PAYLOAD: payload } });

    const good = check("");
    assert.equal(good.stdout.trim(), "VERIFIED", good.stderr);
    assert.equal(good.status, 0);
    const old = check("export SUBJECT='Your Levelflow sign-in link'");
    assert.match(old.stdout, /MISMATCH/);
    assert.equal(old.status, 1);
  });
});

describe("the reference leaves the address bar on arrival", () => {
  it("takes out the reference and keeps what signs the reader in", () => {
    assert.equal(urlWithoutSignInRef(`${SITE}?ref=7f3a&code=abc`), "/?code=abc");
    assert.equal(urlWithoutSignInRef(`${SITE}?ref=7f3a&error=x#error=x`), "/?error=x#error=x");
    assert.equal(urlWithoutSignInRef(`${SITE}?ref=7f3a`), "/");
  });

  it("says there is nothing to do when the address has no reference of ours", () => {
    for (const url of [SITE, `${SITE}?code=abc`, `${SITE}?ref=newsletter`]) {
      assert.equal(urlWithoutSignInRef(url), null);
    }
  });

  it("runs before the first render", () => {
    const main = readFileSync("src/main.tsx", "utf8");
    assert.match(main, /clearSignInRef\(\);[\s\S]*createRoot/);
  });
});
