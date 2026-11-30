#!/usr/bin/env bash
# End the package-manager processes a cut-off install attempt left behind, then
# run a repair command.
#
#   end-orphaned-apt.sh [--sudo] [--grace <seconds>] [--pattern <regex>] -- <repair> [args...]
#
# CI runs this between browser-install attempts (see retry-with-timeout.sh).
# Playwright installs system packages through `sudo apt-get`, and sudo runs the
# command in its own session, outside the process group `timeout` signals. On
# 2026-11-30 an attempt was cut off at 240s while that apt-get kept downloading
# and held the dpkg lock; the repair ran 10ms later, failed, and ended the job.
# The orphan cannot finish anything useful once its attempt is abandoned, so it
# is sent TERM, given <grace> seconds, then KILL. `dpkg --configure -a`, the
# usual repair, finishes whatever an interrupted dpkg left half-done.
#
# Exit: the repair's own status; 1 if a matched process survives KILL (the
# repair is not run); 64 on bad usage.

set -uo pipefail

usage() { echo "usage: ${0##*/} [--sudo] [--grace <seconds>] [--pattern <regex>] -- <repair> [args...]" >&2; exit 64; }

pattern='(^|/)(apt-get|apt|dpkg)( |$)'
grace=10
priv=()
while [ $# -gt 0 ]; do
  case "$1" in
    --sudo) priv=(sudo -n); shift ;;
    --grace) [ $# -ge 2 ] || usage; grace=$2; shift 2 ;;
    --pattern) [ $# -ge 2 ] && [ -n "$2" ] || usage; pattern=$2; shift 2 ;;
    --) shift; break ;;
    *) usage ;;
  esac
done
[[ "$grace" =~ ^[0-9]+$ ]] || usage
[ $# -ge 1 ] || usage

# Matching processes as "pid args" lines. This script's own command line, and
# every subshell it forks, carries the pattern when --pattern is given, and
# Linux pgrep -f matched and killed it (pathfinder#154). So candidates come from
# ps, any line naming this script is dropped, and the pattern reaches awk
# through the environment, where awk's own argv cannot match it.
targets() {
  ps -A -o pid= -o args= 2>/dev/null | PAT="$pattern" awk -v self="end-orphaned-apt" '
    index($0, self) == 0 {
      pid = $1; args = $0; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", args)
      if (args ~ ENVIRON["PAT"]) print pid " " args
    }'
}
alive() { [ -n "$(targets)" ]; }
signal() { # TERM|KILL
  local pids
  pids=$(targets | awk '{print $1}')
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086 # one word per pid, deliberately
  ${priv[@]+"${priv[@]}"} kill -"$1" $pids 2>/dev/null || true
}

wait_gone() { # seconds
  local deadline=$((SECONDS + $1))
  while alive && [ "$SECONDS" -lt "$deadline" ]; do sleep 0.2; done
  ! alive
}

if alive; then
  echo "ending processes left by the cut-off attempt:" >&2
  targets | sed 's/^/  /' >&2
  signal TERM
  if ! wait_gone "$grace"; then
    signal KILL
    wait_gone 5 || { echo "a matched process survived KILL; not repairing" >&2; exit 1; }
  fi
fi

"$@" || exit 1
