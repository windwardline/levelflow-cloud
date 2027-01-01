import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const script = readFileSync("scripts/ops/update-auth-brand.sh", "utf8");

// The check after the change runs Python inside a quoted shell string. From
// 2026-08-02 the shell ate the quotes around one color, and a good change was
// reported as a mismatch. So run the real check on the real settings.
describe("the auth email script checks what it sent", () => {
  const payload = /<<'PY'\n([\s\S]*?)\nPY\n/.exec(script)?.[1];
  const verify = /^verify\(\) \{[\s\S]*?^\}$/m.exec(script)?.[0];
  const run = (command: string, args: string[], env: Record<string, string>) =>
    spawnSync(command, args, { encoding: "utf8", env: { ...process.env, ...env } });

  it("accepts its own settings, and refuses a changed subject", () => {
    assert.ok(payload && verify);
    const sent = run("python3", ["-c", payload], { RESEND_KEY: "x" }).stdout;
    const check = (settings: string) =>
      run("bash", ["-c", `curl() { printf '%s' "$SENT"; }\nAPI=x AUTH_FILE=x\n${verify}\nverify`], { SENT: settings });

    assert.equal(JSON.parse(sent).mailer_subjects_magic_link, "Your Levelflow sign-in link");
    const good = check(sent);
    assert.equal(good.stdout.trim(), "VERIFIED", good.stderr);
    assert.equal(good.status, 0);
    const changed = check(sent.replace("Your Levelflow sign-in link", "Your Levelflow sign-in link (7f3a)"));
    assert.match(changed.stdout, /MISMATCH/);
    assert.equal(changed.status, 1);
  });
});
