import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { scratchDir } from "./support/scratchDir.ts";

/**
 * LOCAL/OFF-BOX PARITY.
 *
 * The off-box push verifies the object it just wrote. Nothing verified that
 * the two SIDES agree, so drift had no way to announce itself: an archive
 * deleted out-of-band, a prune that ran on one side only, or — the case that
 * actually happened on 2026-09-02T05:36Z — a push that failed while the local
 * snapshot was placed anyway, leaving a local stamp with no archive behind it
 * and the next day's successful run reporting nothing wrong.
 *
 * The invariant is deliberately one-directional. Local keeps one daily plus
 * the protected 20260823 and remote keeps 60, so the steady state is
 * local ⊆ remote: every local snapshot must have an off-box archive, and
 * remote archives with no local snapshot are expected rather than drift.
 *
 * NOTHING HERE TOUCHES R2. The checker reads the remote listing from stdin
 * precisely so the comparison can be EXERCISED rather than read — the caller
 * supplies the listing, the network lives in the caller, and every case below
 * runs the real script against real directories.
 */

const SCRIPT = "scripts/ops/check-minute-bank-parity.sh";

/** A snapshot root holding one directory per stamp, as the backup writes them. */
function rootWith(stamps: string[], extras: string[] = []) {
  const root = scratchDir("parity-");
  for (const stamp of stamps) {
    const snap = join(root, `levelflow-minute-bank-snapshot-${stamp}`);
    mkdirSync(snap);
    writeFileSync(join(snap, "AAA.jsonl"), "{}\n");
  }
  for (const name of extras) mkdirSync(join(root, name));
  return root;
}

/** The remote listing as `rclone lsf -R --files-only` emits it. */
function listing(stamps: string[]) {
  return stamps.map((s) => `levelflow-cloud/minute-bank/${s.slice(0, 4)}/${s.slice(4, 6)}/minute-bank-${s}.tar.zst\n`).join("");
}

function check(root: string, remote: string) {
  try {
    const out = execFileSync("bash", [SCRIPT, root], { encoding: "utf8", input: remote });
    return { code: 0, out };
  } catch (error) {
    const shell = error as { status?: number; stdout?: string; stderr?: string };
    return { code: shell.status ?? -1, out: `${shell.stdout ?? ""}${shell.stderr ?? ""}` };
  }
}

describe("local/off-box parity", () => {
  it("passes when every local snapshot has an off-box archive", () => {
    const root = rootWith(["20260831", "20260902"]);
    const { code, out } = check(root, listing(["20260831", "20260902"]));
    assert.equal(code, 0);
    assert.match(out, /parity ok: 2 local snapshot\(s\), all present off-box/);
  });

  it("fails and NAMES the stamp when a local snapshot has no off-box archive", () => {
    // The 2026-09-02T05:36Z shape: the snapshot was placed, the push failed.
    const root = rootWith(["20260831", "20260902"]);
    const { code, out } = check(root, listing(["20260902"]));
    assert.equal(code, 1);
    assert.match(out, /PARITY FAILED/);
    assert.match(out, /20260831/);
    // Naming it is the whole point — a count alone cannot be acted on.
    assert.doesNotMatch(out, /parity ok/);
  });

  it("accepts remote archives with no local snapshot, because retention differs by design", () => {
    // Local keeps one daily plus 20260823, remote keeps 60. Depth off-box is
    // the point of off-box.
    const root = rootWith(["20260902"]);
    const { code, out } = check(root, listing(["20260823", "20260825", "20260902"]));
    assert.equal(code, 0);
    assert.match(out, /parity ok: 1 local snapshot\(s\)/);
  });

  it("refuses to report a pass when it examined nothing", () => {
    // An empty root means the glob found no snapshots, which is never a
    // healthy state on a machine that just wrote one — and a checker that
    // reports success over zero comparisons is the silent failure this whole
    // file exists to prevent.
    const root = rootWith([]);
    const { code, out } = check(root, listing(["20260902"]));
    assert.equal(code, 1);
    assert.match(out, /no local snapshots/);
  });

  it("ignores directories that are not snapshots", () => {
    const root = rootWith(["20260902"], ["levelflow-minute-bank-snapshot-partial", "unrelated"]);
    const { code } = check(root, listing(["20260902"]));
    assert.equal(code, 0);
  });

  it("ignores an interrupted copy, which carries a real stamp plus a suffix", () => {
    // `backup-minute-bank.sh` copies to `<dest>.partial` and moves it into
    // place, so a run killed mid-copy leaves exactly this name behind. Read
    // loosely it parses as stamp 20260903 and would report a phantom missing
    // archive for a snapshot that was never placed.
    const root = rootWith(["20260902"], ["levelflow-minute-bank-snapshot-20260903.partial"]);
    const { code, out } = check(root, listing(["20260902"]));
    assert.equal(code, 0);
    assert.doesNotMatch(out, /20260903/);
  });

  it("refuses a snapshot root that does not exist, rather than passing vacuously", () => {
    const { code, out } = check(join(scratchDir("parity-"), "no-such-root"), listing([]));
    assert.equal(code, 1);
    assert.match(out, /snapshot root does not exist/);
  });
});

function missing(root: string, remote: string) {
  try {
    const out = execFileSync("bash", [SCRIPT, "--missing", root], { encoding: "utf8", input: remote });
    return { code: 0, out };
  } catch (error) {
    const shell = error as { status?: number; stdout?: string; stderr?: string };
    return { code: shell.status ?? -1, out: `${shell.stdout ?? ""}${shell.stderr ?? ""}` };
  }
}

describe("--missing names the stamps a push must heal", () => {
  // 2026-12-11T01:12Z: a DNS failure stopped that day's upload. Every later
  // run pushed only its own snapshot, so parity named 20261211 and failed the
  // job daily for four days. The push heals from this list before it checks.
  it("prints each local stamp with no archive, one per line, and exits 0", () => {
    const root = rootWith(["20261211", "20261212", "20261213"]);
    const { code, out } = missing(root, listing(["20261212"]));
    assert.equal(code, 0);
    assert.equal(out, "20261211\n20261213\n");
  });

  it("prints nothing when every local snapshot is archived", () => {
    const root = rootWith(["20261212"]);
    const { code, out } = missing(root, listing(["20261212", "20260823"]));
    assert.equal(code, 0);
    assert.equal(out, "");
  });

  it("skips an interrupted copy, so it never heals a phantom stamp", () => {
    const root = rootWith(["20261212"], ["levelflow-minute-bank-snapshot-20261213.partial"]);
    assert.equal(missing(root, listing(["20261212"])).out, "");
  });

  it("refuses a missing root rather than reporting nothing to heal", () => {
    const { code } = missing(join(scratchDir("parity-"), "no-such-root"), listing([]));
    assert.equal(code, 1);
  });
});

describe("the off-box push runs the parity check", () => {
  const PUSH = readFileSync("scripts/ops/push-minute-bank-offbox.sh", "utf8");

  it("heals every unarchived local snapshot before it prunes or checks parity", () => {
    const heal = PUSH.indexOf('bash "$PARITY" --missing');
    const prune = PUSH.indexOf("pruning remote");
    const parity = PUSH.indexOf('bash "$PARITY" "$(dirname');
    assert.ok(heal > 0, "the push should ask the checker which stamps lack an archive");
    assert.ok(heal < prune && heal < parity, "healing must come before the prune and the parity check");
    // The heal must not be optional: a failed backfill fails the job.
    assert.doesNotMatch(PUSH, /--missing[^\n]*\|\|\s*true/);
    assert.match(PUSH, /push_one "\$ROOT\/levelflow-minute-bank-snapshot-\$stamp"/);
  });

  it("checks parity AFTER the prune, or it would compare against a stale listing", () => {
    const prune = PUSH.indexOf("pruning remote");
    // The invocation, not the PARITY= definition, which sits above the heal.
    const parity = PUSH.indexOf('bash "$PARITY" "$(dirname');
    assert.ok(parity > 0, "the parity invocation should still be there");
    assert.ok(prune > 0, "the prune should still be there");
    assert.ok(parity > prune, "parity must be checked after the prune, not before");
  });

  it("lets a parity failure fail the job, so the daily exit status carries it", () => {
    // ops/agent-exit-status.sh reads the launchd exit code; a parity failure
    // that exited 0 would render as a healthy backup. Assert the invocation
    // EXISTS before asserting it is not neutered — a `doesNotMatch` alone is
    // vacuously true on a script that never calls the checker at all.
    assert.match(PUSH, /check-minute-bank-parity\.sh/);
    assert.match(PUSH, /set -euo pipefail/);
    assert.doesNotMatch(PUSH, /check-minute-bank-parity\.sh[^\n]*\|\|\s*true/);
  });
});
