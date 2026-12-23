#!/usr/bin/env bash
# Cloud sessions only: Claude can't finish while scripts/check.sh fails.
# Hooks run outside the sandbox, so on your own machine run `pnpm check`.
#
# Exit 2 sends Claude back to work with whatever is on stderr. Any other
# non-zero code only reports a broken hook and lets Claude stop.
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:?}" || exit 2

# The cloud machine defaults to Node 22, this repo needs 24
if [ -d /opt/node24/bin ]; then export PATH="/opt/node24/bin:$PATH"; fi

log=/tmp/check.log
tries=/tmp/check.tries

if bash scripts/check.sh >"$log" 2>&1 </dev/null; then
  rm -f "$tries"
  exit 0
fi

# Give up after three tries, so a check that can't pass doesn't loop forever.
# CI still blocks the merge.
echo try >>"$tries"
if [ "$(wc -l <"$tries")" -gt 3 ]; then
  rm -f "$tries"
  echo '{"systemMessage": "scripts/check.sh is still failing after three tries"}'
  exit 0
fi

{
  echo "scripts/check.sh failed:"
  tail -n 80 "$log" | tail -c 8000
  echo "If a check is wrong or you can't reach something, don't work around it. Say what's blocking you."
} >&2
echo "Checks failed"
exit 2
