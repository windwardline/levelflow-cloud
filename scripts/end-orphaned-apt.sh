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

alive() { pgrep -f "$pattern" >/dev/null 2>&1; }

wait_gone() { # seconds
  local deadline=$((SECONDS + $1))
  while alive && [ "$SECONDS" -lt "$deadline" ]; do sleep 0.2; done
  ! alive
}

if alive; then
  echo "ending processes left by the cut-off attempt:" >&2
  pgrep -fl "$pattern" | sed 's/^/  /' >&2
  ${priv[@]+"${priv[@]}"} pkill -TERM -f "$pattern"
  if ! wait_gone "$grace"; then
    ${priv[@]+"${priv[@]}"} pkill -KILL -f "$pattern"
    wait_gone 5 || { echo "a matched process survived KILL; not repairing" >&2; exit 1; }
  fi
fi

"$@" || exit 1
