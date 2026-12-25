#!/usr/bin/env bash
# The minute bank's recurring backup (R0b).
#
# WHY THIS EXISTS AND WHY A COPY WAS NOT ENOUGH. `.minute-bank/` holds
# 2,067,013 one-minute bars across 100 symbols, and FMP re-serves 1-minute bars
# only about three days deep — measured 2026-08-31, 100% of the bank is already
# beyond that window. It is unrecoverable at any price, which is the one
# property nothing else in this repo has.
#
# R0b's deliverable was always "a recurring mechanism, not that copy", and the
# reason is in the record: two manual snapshots were taken two days apart and
# then nothing for six days, while 121,669 irreplaceable bars accumulated in a
# single location. A point-in-time copy starts going stale the moment it is
# made.
#
# NO PROVIDER TRAFFIC. This reads local files and writes local files. It is
# safe to run while the allowance is exhausted, which is exactly when the bank
# is frozen and most in need of protecting.
#
# OFF-BOX, since 2026-09-01. These snapshots sit on the same disk as the bank,
# so on their own they protect against an accidental delete, a bad script or a
# scratch-clone mishap — never against losing the machine. That was 6b-1 item
# G, and the owner ruled Cloudflare R2 as the destination. This script now
# hands each placed snapshot to `push-minute-bank-offbox.sh`, which archives,
# uploads, and VERIFIES THE REMOTE COPY before reporting success.
#
# The push is not optional and does not fail quietly. If it cannot run, this
# script exits non-zero, because ops/agent-exit-status.sh reads that exit and a
# silent skip would render as a healthy backup — the exact failure item G was
# opened to close.
set -euo pipefail

# Derived from this script's own location, never hardcoded: the launchd plist
# invokes it by absolute path inside the checkout, and CI runs the same script
# from a different checkout root — a literal here made the off-box branch
# unreachable there (2026-09-02, the first test to exercise it).
REPO="${LEVELFLOW_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
# Overridable so the behaviour can be EXERCISED rather than read. A backup
# script whose only test is a source match is the shape this repo has spent the
# week removing: the verify branch and the protected-name branch are the two
# that matter, and neither is provable without running them.
BANK="${LEVELFLOW_BANK_DIR:-$REPO/.minute-bank}"
# WHERE THE SNAPSHOTS LIVE. Until 2026-09-21 the default was the home folder
# itself, and a new dated directory appeared there every day beside the
# owner's own files — fifteen of them when the owner asked what they were,
# fourteen dailies plus the protected 20260823. ~/.local/share is the per-user
# data directory: same disk, outside the repository (no `git clean -dfx`
# reaches it), out of the owner's way. The path has no spaces because the
# plist hands its whole command to `zsh -lc` as one string, and an override
# set there would split on one. The default is created below if absent; an
# override is not (see there). LEVELFLOW_BACKUP_ROOT is how the tests run it.
DEST_ROOT="${LEVELFLOW_BACKUP_ROOT:-$HOME/.local/share/levelflow-cloud/minute-bank-snapshots}"
STAMP="$(date -u +%Y%m%d)"
DEST="$DEST_ROOT/levelflow-minute-bank-snapshot-$STAMP"
# ONE LOCAL DAILY, plus the protected snapshot below. Depth lives off-box: R2
# keeps 60 verified archives, so the local copy is the staging copy the push
# archives from and one offline restore point, not the history. The bank only
# ever grows, so an older snapshot is a strict subset of a newer one; the
# fourteen kept here until 2026-09-21 duplicated what R2 already held.
#
# R2's copy of 20260823 IS NOT PERMANENT. The push spares it by name in its
# own prune, but the bucket's lifecycle rule expires every object 365 days
# after upload whatever its name (windwardline FLEET.md, set 2026-09-03). That
# copy was uploaded 2026-09-02 15:40:42Z, so it lapses about 2027-09-02. From
# that day parity fails naming 20260823, this job exits 1 before the prune,
# dailies accumulate here again, and the local copy is the naive-era corpus's
# only custodian of the daily. The permanent copy is in windwardline-archives
# since 2026-09-22 (#677, docs/offbox-archives.md); HANDOFF §6b-1 item I still
# owes the ruling on whether parity should stop requiring 20260823 here.
#
# The local prune cannot outrun the push. It runs only after the push has
# verified the remote object AND the parity check has found every local
# snapshot in the remote listing; a failure of either exits before the prune,
# and a skipped push skips the prune with it. A daily that never made it off
# the machine is never the one this prune deletes.
KEEP="${LEVELFLOW_BACKUP_KEEP:-1}"

log() { echo "$(date -u +%FT%TZ) $*"; }

# Bash `[[ ]]` here, not the POSIX bracket form with a quoted variable, and
# the reason is a guard rather than a preference. `tests/securityHardening.md`
# — the sweep in `tests/securityHardening.test.ts` — scans every TRACKED shell
# script for a request-body flag whose double-quoted argument interpolates,
# which is the shape of a credential on argv. A POSIX directory test spells its
# flag the same way curl spells its data flag, so it false-fires; the sweep's
# own comment says it is deliberately eager because "a cheap false red is the
# right side to err on", and it is right. `[[ ]]` does not word-split, so the
# quotes are unnecessary and their absence keeps the sweep quiet.
#
# The comment itself had to be reworded for the same reason: the sweep reads
# the whole file, so an explanation that SPELLS the offending shape trips the
# guard it is explaining.
if [[ ! -d $BANK ]]; then
  log "no .minute-bank at $BANK — nothing to back up"
  exit 0
fi

# COUNT BEFORE, COUNT AFTER, COMPARE. A copy that is not verified is not a
# backup; it is a directory that looks like one. `cp -R` can fail partway on a
# full disk and still exit 0 for the files it managed.
count_bank() {
  local dir="$1"
  local files bars
  files="$(find "$dir" -name '*.jsonl' -type f | wc -l | tr -d ' ')"
  bars="$(find "$dir" -name '*.jsonl' -type f -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')"
  echo "$files $bars"
}

# THE LOCK COMES BEFORE THE FIRST COUNT. Between 2026-09-17 and 2026-09-21
# this script failed eight times with `copied 100/3332370 against 100/3326559`
# — a reference count read here, a bank run appending underneath, and a copy
# that legitimately held more than the number it was compared against. R2
# stopped advancing on 2026-09-19 while the bank grew by another 107,000 bars.
#
# The verify below is NOT what was wrong and has not been loosened. Accepting
# the larger copy would have shipped a torn line or a mismatched sidecar
# off-box and called it a success, because the bank appends its data file and
# writes its sidecar as two separate steps. What was missing is the guarantee
# that nothing is writing while this reads, and that is what the lock is.
. "$(dirname "${BASH_SOURCE[0]}")/bank-lock.sh"
acquire_bank_lock "$BANK"

read -r SRC_FILES SRC_BARS <<<"$(count_bank "$BANK")"
if [ "$SRC_FILES" -eq 0 ]; then
  log "the bank holds no .jsonl files — refusing to write an empty snapshot over a good one"
  exit 1
fi
log "bank: $SRC_FILES symbols, $SRC_BARS bars"

# Today's snapshot is REPLACED rather than skipped: the bank grows through the
# day, so a second run should capture the later state. Written to a temporary
# path and moved into place, so an interrupted copy never replaces a good
# snapshot with a partial one.
TMP="$DEST.partial"
# The DEFAULT root is created, not assumed: it sits under ~/.local/share,
# which a fresh machine need not have. A NAMED root never is. A mistyped
# LEVELFLOW_BACKUP_ROOT created here would hold one snapshot, pass parity over
# it, and leave the real root abandoned with nothing to say so.
if [[ -n ${LEVELFLOW_BACKUP_ROOT:-} ]]; then
  [[ -d $DEST_ROOT ]] || { log "FAIL the snapshot root does not exist: $DEST_ROOT (named by LEVELFLOW_BACKUP_ROOT, so it is not created)"; exit 1; }
elif [[ ! -d $DEST_ROOT ]]; then
  log "creating the snapshot root $DEST_ROOT"
  mkdir -p "$DEST_ROOT" || { log "FAIL cannot create the snapshot root $DEST_ROOT"; exit 1; }
fi

# AN UNCHANGED BANK IS NOT COPIED AGAIN. Collection stopped on 2026-10-13, and
# this job went on placing the same bars under a new date and pushing each one:
# 54 identical archives stood in R2 by 2026-12-25. The newest snapshot is kept
# instead when it equals the bank byte for byte, sidecars included, which is a
# stronger check than the counts below. The push still runs on it, so an
# archive missing off-box is still found and healed.
#
# Never the protected corpus, which is not a daily, and never a directory
# stamped later than today, which a skewed clock or a hand copy leaves.
LATEST=""
for dir in "$DEST_ROOT"/levelflow-minute-bank-snapshot-*; do
  [[ -d $dir ]] || continue
  stamp="${dir##*-}"
  [[ $stamp =~ ^[0-9]{8}$ && $stamp != 20260823 && ! $stamp > $STAMP ]] || continue
  LATEST="$dir"
done
if [[ -n $LATEST ]] && diff -rq "$BANK" "$LATEST" >/dev/null 2>&1; then
  DEST="$LATEST"
  log "bank unchanged since $DEST; no new snapshot"
else
  rm -rf "$TMP"
  cp -R "$BANK" "$TMP"

  read -r DST_FILES DST_BARS <<<"$(count_bank "$TMP")"
  if [ "$DST_FILES" != "$SRC_FILES" ] || [ "$DST_BARS" != "$SRC_BARS" ]; then
    log "VERIFY FAILED: copied $DST_FILES/$DST_BARS against $SRC_FILES/$SRC_BARS — leaving the previous snapshot intact"
    rm -rf "$TMP"
    exit 1
  fi

  rm -rf "$DEST"
  mv "$TMP" "$DEST"
  log "snapshot verified and placed: $DEST ($DST_FILES symbols, $DST_BARS bars)"
fi

# RELEASED HERE, not at exit. Everything below works from $DEST, which is a
# frozen copy — holding the lock through the archive and the upload would block
# the next bank run for a minute or more against a three-day window, for no
# benefit. The trap in the helper stays armed as a backstop.
release_bank_lock

# Off-box, before the prune. Order matters: a local snapshot that is about to
# be pruned should never be the only one that made it off the machine.
OFFBOX="$REPO/scripts/ops/push-minute-bank-offbox.sh"
if [ "${LEVELFLOW_SKIP_OFFBOX:-0}" = "1" ]; then
  # The only way to skip, and it is loud. Used by the test harness, which has
  # no business writing to the real bucket. The prune goes with it: nothing
  # was pushed or parity-checked, and with one daily kept a prune here would
  # delete a daily whose push failed yesterday, which exists nowhere off-box.
  log "off-box SKIPPED by LEVELFLOW_SKIP_OFFBOX=1"
  log "prune SKIPPED with the off-box push; the snapshot stands"
  exit 0
else
  [[ -x $OFFBOX ]] || { log "FAIL off-box script missing or not executable: $OFFBOX"; exit 1; }
  # BY ABSOLUTE PATH, never from an inherited PATH. The plist runs this under
  # `/bin/zsh -lc` — a login shell that never sources ~/.zshrc, which is where
  # ~/.local/bin joins PATH — so a PATH lookup of the launcher succeeded from
  # every interactive shell it was tried in and failed in the one environment the
  # schedule runs from: 2026-09-02T05:36:29Z, "wl-secret is not on PATH", exit 1,
  # with the local snapshot placed and nothing off-box. The launcher itself
  # then hands the push script a known PATH (/opt/homebrew/bin included), so
  # rclone and zstd resolve inside it whatever launchd provided.
  WL_SECRET="${LEVELFLOW_WL_SECRET:-$HOME/.local/bin/wl-secret}"
  [[ -x $WL_SECRET ]] || { log "FAIL wl-secret is not executable at $WL_SECRET; the R2 token cannot be read (set LEVELFLOW_WL_SECRET to relocate it)"; exit 1; }
  "$WL_SECRET" cloudflare-r2-backup=R2_TOKEN -- "$OFFBOX" "$DEST" || {
    log "FAIL off-box push did not complete; the local snapshot stands but the machine is still a single point of failure"
    exit 1
  }
fi

# PROTECTED SNAPSHOTS, and this list is why the prune is not a one-liner.
#
# Pruning oldest-first would delete `levelflow-minute-bank-snapshot-20260823`
# FIRST — and that one is not an ordinary daily. It is the only real naive-era
# corpus in existence, it was used on 2026-08-24 to validate the clock-witness
# redesign against real data rather than fixtures, and whether it is ever
# deleted is an explicit owner decision recorded in HANDOFF's R0b row.
#
# A retention count cannot protect it: the whole point of oldest-first is that
# the oldest goes first, so "KEEP is large enough" is true right up until it
# is not. Naming it is the only guard that does not depend on arithmetic
# nobody re-checks.
PROTECTED="20260823"

# Prune oldest-first, over this script's own naming, skipping the protected.
# Portable to bash 3.2 (what macOS ships) — no mapfile, no arrays of unknown
# shell vintage.
PRUNABLE=""
for dir in "$DEST_ROOT"/levelflow-minute-bank-snapshot-*; do
  [[ -d $dir ]] || continue
  case "$dir" in
    *"-$PROTECTED") log "keeping $dir (protected: the naive-era corpus, owner decision)"; continue ;;
  esac
  PRUNABLE="$PRUNABLE$dir\n"
done

TOTAL="$(printf "%b" "$PRUNABLE" | grep -c . || true)"
EXCESS=$(( TOTAL - KEEP ))
if [ "$EXCESS" -gt 0 ]; then
  printf "%b" "$PRUNABLE" | sort | head -n "$EXCESS" | while IFS= read -r old; do
    [ -n "$old" ] || continue
    # Never the snapshot this run just pushed, whether placed now or kept
    # unchanged. Oldest-first keeps the newest NAME, and with one daily kept a directory stamped later than
    # today — a skewed clock, a hand copy — would make today's the one
    # deleted, leaving a snapshot nobody verified as the only local copy.
    if [ "$old" = "$DEST" ]; then
      log "keeping $old (placed and pushed by this run)"
      continue
    fi
    log "pruning $old"
    rm -rf "$old"
  done
fi

log "backup complete; $TOTAL prunable snapshot(s), keeping $KEEP"
