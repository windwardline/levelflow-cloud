#!/usr/bin/env bash
# Tests for end-orphaned-apt.sh, the repair CI runs between browser-install
# attempts. On 2026-11-30 an attempt was cut off at 240s, but the apt-get that
# Playwright started under sudo sat in its own session, outside timeout's
# process group. It kept downloading, held the dpkg lock, and the repair that
# ran 10ms later failed, ending the job (pathfinder#153).
#
# Every case runs real processes under a pattern unique to this run, so no real
# package manager is ever matched.

set -uo pipefail

SUBJECT=$(cd "$(dirname "$0")" && pwd)/end-orphaned-apt.sh
TMP=$(mktemp -d -t end-orphaned-apt-test.XXXXXX)
TAG="fake-apt-$$-$RANDOM"
trap 'pkill -KILL -f "$TAG" 2>/dev/null; rm -rf "$TMP"' EXIT HUP INT TERM
pass=0; fail=0

ok() { pass=$((pass + 1)); }
no() { fail=$((fail + 1)); echo "FAIL $*"; }

# An orphan whose command line carries the tag. With "ignore" it ignores TERM,
# which survives exec, so only KILL ends it.
orphan() {
  if [ "${1:-}" = ignore ]; then
    bash -c "trap '' TERM; exec -a '$TAG apt-get install' sleep 300" &
  else
    bash -c "exec -a '$TAG apt-get install' sleep 300" &
  fi
  sleep 0.3
  pgrep -f "$TAG" >/dev/null || { no "fixture orphan did not start"; return 1; }
}
alive() { pgrep -f "$TAG" >/dev/null; }

run() { # subject args... ; records rc and whether the repair ran
  rm -f "$TMP/repaired"
  "$@" >"$TMP/out" 2>&1
  rc=$?
  repaired=no; [ -f "$TMP/repaired" ] && repaired=yes
}

# 1. Nothing left behind: the repair runs at once.
run "$SUBJECT" --pattern "$TAG" --grace 2 -- touch "$TMP/repaired"
[ "$rc" = 0 ] && [ "$repaired" = yes ] && ok || no "no orphan: rc=$rc repaired=$repaired"

# 2. An orphan that honours TERM is ended before the repair runs.
orphan && {
  run "$SUBJECT" --pattern "$TAG" --grace 2 -- touch "$TMP/repaired"
  [ "$rc" = 0 ] && [ "$repaired" = yes ] && ! alive && ok || no "TERM orphan: rc=$rc repaired=$repaired alive=$(alive && echo yes || echo no)"
}
pkill -KILL -f "$TAG" 2>/dev/null; sleep 0.3

# 3. An orphan that ignores TERM is escalated to KILL.
orphan ignore && {
  run "$SUBJECT" --pattern "$TAG" --grace 2 -- touch "$TMP/repaired"
  [ "$rc" = 0 ] && [ "$repaired" = yes ] && ! alive && ok || no "TERM-ignoring orphan: rc=$rc repaired=$repaired alive=$(alive && echo yes || echo no)"
}
pkill -KILL -f "$TAG" 2>/dev/null; sleep 0.3

# 4. A failing repair is reported, not swallowed.
run "$SUBJECT" --pattern "$TAG" --grace 2 -- false
[ "$rc" = 1 ] && ok || no "failing repair: rc=$rc (want 1)"

# 5. Bad usage.
run "$SUBJECT" --pattern "$TAG" -- ; [ "$rc" = 64 ] && ok || no "empty repair: rc=$rc (want 64)"
run "$SUBJECT" --grace x -- true;     [ "$rc" = 64 ] && ok || no "non-numeric grace: rc=$rc (want 64)"
run "$SUBJECT" touch "$TMP/repaired"; [ "$rc" = 64 ] && [ "$repaired" = no ] && ok || no "missing --: rc=$rc repaired=$repaired"

# Mutation: with the kill removed, the orphan must survive and the repair must
# not run. A kill whose removal changes nothing was never what ended it.
mutant="$TMP/end-orphaned-apt-mutant.sh"
sed '/^    signal KILL$/d; /^  signal TERM$/d' "$SUBJECT" > "$mutant"
if grep -qE '^ *signal (TERM|KILL)$' "$mutant"; then
  no "mutation did not land"
else
  orphan && {
    run bash "$mutant" --pattern "$TAG" --grace 1 -- touch "$TMP/repaired"
    [ "$rc" = 1 ] && [ "$repaired" = no ] && alive && ok || no "mutant: rc=$rc repaired=$repaired (want 1, no)"
  }
  pkill -KILL -f "$TAG" 2>/dev/null
fi

# Mutation: without the self-exclusion the script matches its own command line,
# which carries the pattern, and kills itself (rc 143). Linux pgrep did exactly
# this on pathfinder#154 while macOS hid it, so the guard is proven here.
selfmut="$TMP/self/end-orphaned-apt.sh"
mkdir -p "$TMP/self"
sed 's/index(\$0, self) == 0 {/{/' "$SUBJECT" > "$selfmut"
if grep -q 'index($0, self)' "$selfmut"; then
  no "self-exclusion mutation did not land"
else
  run bash "$selfmut" --pattern "$TAG" --grace 1 -- touch "$TMP/repaired"
  [ "$rc" != 0 ] && [ "$repaired" = no ] && ok || no "self-exclusion mutant: rc=$rc repaired=$repaired (want non-zero, no)"
fi

echo "end-orphaned-apt: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
