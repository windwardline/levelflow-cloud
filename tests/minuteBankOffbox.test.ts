import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { scratchDir } from "./support/scratchDir.ts";

/**
 * 6b-1 item G: the minute bank's OFF-BOX copy.
 *
 * The bank and every local snapshot live on one disk, and FMP re-serves
 * 1-minute bars about three days deep — 100% of the bank is already past that
 * window. Local snapshots protect against a bad script; nothing protected
 * against losing the machine until 2026-09-01.
 *
 * NOTHING HERE TOUCHES R2. Every case below reads the source, exercises a
 * REFUSAL path, which returns before any network call, or runs the push with a
 * stub rclone first on PATH whose bucket is a local directory. A test that
 * needed the real bucket to prove itself would be the very defect this file
 * was written after.
 */

const SCRIPT = "scripts/ops/push-minute-bank-offbox.sh";
const SOURCE = readFileSync(SCRIPT, "utf8");
const CALLER = readFileSync("scripts/ops/backup-minute-bank.sh", "utf8");

function run(snapshot: string, env: Record<string, string> = {}) {
  try {
    const out = execFileSync("bash", [SCRIPT, snapshot], {
      encoding: "utf8",
      env: { ...process.env, R2_TOKEN: "", ...env },
    });
    return { code: 0, out };
  } catch (error) {
    const shell = error as { status?: number; stdout?: string; stderr?: string };
    return { code: shell.status ?? -1, out: `${shell.stdout ?? ""}${shell.stderr ?? ""}` };
  }
}

describe("the off-box push refuses before it can do harm", () => {
  it("refuses a snapshot under a temp directory, because that is a sandbox", () => {
    // The case that actually happened. On 2026-09-01 the backup tests ran the
    // real script against a sandbox bank whose snapshot carried the SAME
    // YYYYMMDD stamp as production, so the key collided exactly and a
    // 450-byte fixture replaced the real 17,461,396-byte archive. The env
    // flag added afterwards is barrier 1; this is barrier 2, and it is the one
    // that does not depend on a caller remembering anything.
    const root = scratchDir("offbox-");
    const snap = join(root, "levelflow-minute-bank-snapshot-20260902");
    mkdirSync(snap);
    writeFileSync(join(snap, "AAA.jsonl"), "{}\n");

    const { code, out } = run(snap, { R2_TOKEN: "not-a-real-token" });
    assert.equal(code, 1);
    assert.match(out, /refusing to push a snapshot under a temp directory/);
    // And it refused BEFORE reading the token, so ordering is part of the guard.
    assert.doesNotMatch(out, /R2_TOKEN is unset/);
  });

  it("refuses a snapshot that does not exist", () => {
    const { code, out } = run(join(process.cwd(), "no-such-snapshot-20260902"));
    assert.equal(code, 1);
    assert.match(out, /snapshot directory does not exist/);
  });

  it("refuses when the token was not injected, naming how to invoke it", () => {
    // A real directory that exists on every machine and sits outside every temp
    // root, because the guards run existence, then sandbox, then token: only such
    // a path reaches the token check. Two earlier choices each proved the wrong
    // refusal somewhere. A hardcoded "/Users/peacock" did not exist on CI, so the
    // existence guard fired. process.cwd() failed from any copy under a temp root
    // — scripts/scratch-clone.sh into the session scratchpad under /private/tmp —
    // where the sandbox guard, which matches /tmp, /private/tmp and /var/folders
    // literally, fired first (2026-09-21, 1 fail in 14).
    //
    // So a fresh directory under the home directory's .cache: the home directory
    // exists on macOS and on ubuntu-latest, a dot-directory is outside what
    // ops/home-tidy-check.sh watches, and the directory is removed afterwards.
    // TMPDIR stays pinned to a sentinel so a runner whose temp root prefixes the
    // home directory cannot trip the sandbox guard either. R2_TOKEN stays empty
    // (run() forces it), so the script stops at the token check: no archive, no
    // rclone, no network. Even without that guard it could not reach one — a
    // mkdtemp suffix is six characters and never the eight-digit stamp the next
    // guard requires.
    const cacheRoot = join(homedir(), ".cache", "levelflow-tests");
    mkdirSync(cacheRoot, { recursive: true });
    const snapshot = realpathSync(mkdtempSync(join(cacheRoot, "offbox-token-")));
    // Exactly the roots the script's sandbox guard consults: its three literal
    // patterns and the TMPDIR this run hands it (pinned below), never this
    // process's own tmpdir, which the script does not see.
    const SENTINEL_TMPDIR = "/nonexistent-tmp-for-this-test";
    try {
      for (const root of ["/tmp/", "/private/tmp/", "/var/folders/", SENTINEL_TMPDIR]) {
        assert.ok(
          !`${snapshot}/`.startsWith(root),
          `${snapshot} sits under the temp root ${root}, so the sandbox guard would fire before the token check`,
        );
      }
      const { code, out } = run(snapshot, { TMPDIR: SENTINEL_TMPDIR });
      assert.equal(code, 1);
      assert.match(out, /R2_TOKEN is unset/);
      assert.match(out, /wl-secret cloudflare-r2-backup=R2_TOKEN/);
      assert.doesNotMatch(out, /refusing to push a snapshot under a temp directory/);
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
      // The parent too, when this run left it empty, so the home directory
      // keeps nothing of the suite's.
      try {
        if (readdirSync(cacheRoot).length === 0) rmdirSync(cacheRoot);
      } catch {
        // A concurrent run still holds a directory in it; that run removes it.
      }
    }
  });

  it("orders its guards so each one can actually be reached", () => {
    // The ordering IS the contract: a non-existent path under a temp root must
    // report the missing directory, not the sandbox refusal, or the sandbox
    // barrier would be unreachable for any path that also fails to exist.
    const { out } = run(join(tmpdir(), "no-such-snapshot-20260902"));
    assert.match(out, /snapshot directory does not exist/);
    assert.doesNotMatch(out, /refusing to push a snapshot under a temp directory/);
  });
});

describe("the remote layout is a contract, not a convenience", () => {
  it("builds exactly <prefix>/<YYYY>/<MM>/minute-bank-<stamp>.tar.zst", () => {
    // The owner's requirement was a consistent hierarchy with durable
    // callbacks. Pinned here so a second dataset joins this tree rather than
    // inventing one beside it.
    assert.match(
      SOURCE,
      /KEY="\$PREFIX\/\$\{STAMP:0:4\}\/\$\{STAMP:4:2\}\/minute-bank-\$STAMP\.tar\.zst"/,
    );
    assert.match(SOURCE, /LEVELFLOW_R2_BUCKET:-windwardline-backups/);
    assert.match(SOURCE, /LEVELFLOW_R2_PREFIX:-levelflow-cloud\/minute-bank/);
  });

  it("lists with --files-only, or the prune deletes a directory first", () => {
    // Measured 2026-09-01: `lsf -R` emits the year and month directory entries
    // even under --include, and they sort BEFORE the archives beneath them. One
    // object listed as three, and the prune would have reached for `2026/`.
    assert.match(SOURCE, /rclone lsf -R --files-only/);
  });

  it("verifies the REMOTE copy rather than the upload's exit code", () => {
    assert.match(SOURCE, /rclone hashsum md5/);
    assert.match(SOURCE, /remote md5 \$REMOTE_MD5 != local \$LOCAL_MD5/);
    assert.match(SOURCE, /no object at R2:\$BUCKET\/\$KEY after upload/);
  });

  it("keeps the protected naive-era archive out of the remote prune", () => {
    assert.match(SOURCE, /PROTECTED="20260823"/);
    assert.match(SOURCE, /protected: the naive-era corpus, owner decision/);
  });
});

describe("an archive R2 already holds is not sent again", () => {
  /** Run the real push against a stub rclone whose bucket is a directory. */
  function push(remote: "absent" | "same" | "stale") {
    const cacheRoot = join(homedir(), ".cache", "levelflow-tests");
    mkdirSync(cacheRoot, { recursive: true });
    const root = realpathSync(mkdtempSync(join(cacheRoot, "offbox-dedupe-")));
    try {
      const snapRoot = join(root, "snaps");
      const snap = join(snapRoot, "levelflow-minute-bank-snapshot-20260901");
      const bin = join(root, "bin");
      const object = join(root, "r2/b/p/2026/09/minute-bank-20260901.tar.zst");
      mkdirSync(snap, { recursive: true });
      const tmp = join(root, "tmp");
      mkdirSync(bin);
      mkdirSync(tmp);
      mkdirSync(dirname(object), { recursive: true });
      writeFileSync(join(snap, "EURUSD.jsonl"), '{"date":"2026-08-01"}\n');
      const uploads = join(root, "uploads");
      writeFileSync(uploads, "");
      writeFileSync(join(bin, "md5"), `#!/bin/sh\nnode -e 'process.stdout.write(require("crypto").createHash("md5").update(require("fs").readFileSync(process.argv[1])).digest("hex")+"\\n")' "$2"\n`, { mode: 0o755 });
      writeFileSync(
        join(bin, "rclone"),
        `#!/bin/bash
R='${root}/r2'
case "$1" in
  copyto) echo "$3" >> '${uploads}'; cp "$2" "$R/\${3#R2:}" ;;
  hashsum) f="$R/\${3#R2:}"; [ -f "$f" ] || exit 3; echo "$(md5 -q "$f")  x" ;;
  lsf) cd "$R/b/p" && find . -type f -name '*.tar.zst' | sed 's|^[.]/||' ;;
  *) echo "stub rclone: unexpected $1" >&2; exit 99 ;;
esac
`,
        { mode: 0o755 },
      );
      if (remote === "same") {
        execFileSync("bash", ["-c", `set -o pipefail; tar -C '${snapRoot}' -cf - '${basename(snap)}' | zstd -q -19 -T0 -o '${object}'`]);
      } else if (remote === "stale") {
        writeFileSync(object, "an earlier state of the same day");
      }
      const r = spawnSync("bash", [SCRIPT, snap], {
        encoding: "utf8",
        env: {
          ...process.env,
          LEVELFLOW_R2_BUCKET: "b",
          LEVELFLOW_R2_PREFIX: "p",
          PATH: `${bin}:${process.env.PATH}`,
          R2_TOKEN: "stub",
          // Beside the snapshot, never above it, or the sandbox guard fires.
          TMPDIR: tmp,
        },
      });
      return { code: r.status, out: r.stdout + r.stderr, uploads: readFileSync(uploads, "utf8").split("\n").filter(Boolean).length };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("uploads when R2 has no such archive", () => {
    const r = push("absent");
    assert.equal(r.code, 0, r.out);
    assert.equal(r.uploads, 1, r.out);
  });

  it("uploads nothing when R2's copy has the same md5", () => {
    const r = push("same");
    assert.equal(r.code, 0, r.out);
    assert.equal(r.uploads, 0, r.out);
    assert.match(r.out, /already off-box/);
  });

  it("replaces a same-day archive whose bytes differ, rather than trusting its name", () => {
    const r = push("stale");
    assert.equal(r.code, 0, r.out);
    assert.equal(r.uploads, 1, r.out);
  });
});

describe("the daily job cannot report success on a failed push", () => {
  it("exits non-zero when the push fails", () => {
    assert.match(CALLER, /FAIL off-box push did not complete/);
    // By absolute path since 2026-09-02: launchd's login shell never sees
    // ~/.local/bin, so the launcher is named, not looked up.
    assert.match(CALLER, /"\$WL_SECRET" cloudflare-r2-backup=R2_TOKEN -- "\$OFFBOX" "\$DEST" \|\| \{/);
  });

  it("has exactly one skip, and it announces itself", () => {
    assert.match(CALLER, /off-box SKIPPED by LEVELFLOW_SKIP_OFFBOX=1/);
    const skips = [...CALLER.matchAll(/LEVELFLOW_SKIP_OFFBOX/g)];
    assert.equal(skips.length, 2, "the skip flag is read in more than one place");
  });

  it("refuses to run at all when wl-secret is absent", () => {
    // Otherwise the token would have to come from somewhere that persists,
    // which is the thing the credential policy exists to prevent.
    assert.match(CALLER, /wl-secret is not executable at \$WL_SECRET; the R2 token cannot be read/);
    assert.match(CALLER, /WL_SECRET="\$\{LEVELFLOW_WL_SECRET:-\$HOME\/\.local\/bin\/wl-secret\}"/);
  });
});

describe("the backup job is pinned to origin/main", () => {
  const PLIST = readFileSync("scripts/ops/com.windwardline.levelflow-minute-bank-backup.plist", "utf8");

  it("runs through wl-repo-script, not the shared working checkout", () => {
    // ~/Projects checkouts are shared and concurrent agents move them onto
    // feature branches. The dangerous half is not the missing script (exit 127,
    // loud) but the stale one, which runs a superseded version and exits 0.
    assert.match(PLIST, /wl-repo-script/);
    assert.doesNotMatch(
      PLIST,
      /<string>\/Users\/peacock\/Projects\/levelflow-cloud\/scripts\/ops\/backup-minute-bank\.sh<\/string>/,
      "the plist must not invoke the working-tree path directly",
    );
  });

  it("names the bank explicitly, because the extracted tree cannot supply it", () => {
    // wl-repo-script extracts CODE from origin/main. `.minute-bank` is ignored
    // data and is absent from that tree. Letting BANK default to the extracted
    // root finds an empty directory, logs "nothing to back up" and exits 0 — a
    // backup that silently stopped while reporting healthy.
    assert.match(PLIST, /LEVELFLOW_BANK_DIR=\/Users\/peacock\/Projects\/levelflow-cloud\/\.minute-bank/);
  });

  it("still reads its bank from an override rather than a fixed path", () => {
    // The pin depends on this override existing; if it were ever inlined the
    // plist's LEVELFLOW_BANK_DIR would go quietly ignored.
    assert.match(CALLER, /BANK="\$\{LEVELFLOW_BANK_DIR:-/);
  });
});
