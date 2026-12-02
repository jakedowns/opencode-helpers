#!/bin/sh
# Add agentbook's MCP server to OpenCode's config, with a health check.
#
#   docs/opencode-mcp/add-mcp.sh             # global config (~/.config/opencode)
#   docs/opencode-mcp/add-mcp.sh --project   # this folder's opencode.json (and below it)
#   docs/opencode-mcp/add-mcp.sh --one-run   # print a command that scopes it to one launch
#   AGENTBOOK_PORT=4331 docs/opencode-mcp/add-mcp.sh
#   docs/opencode-mcp/add-mcp.sh --url=http://127.0.0.1:4399/api/mcp?agent=opencode
#
# It never uses ?proc=: OpenCode shares one connection per folder, so the
# address has to let each call name its own session (?agent=opencode).
#
# Parked with the rest of the hand-wired path (see ../README.md). agentbook's ACP adapter attaches
# the MCP server to every thread it starts, so this is only for a session it doesn't drive — and
# `?agent=opencode` still 404s from such a session unless bin/agentbook-mcp.mjs registers it first.
set -eu

PORT="${AGENTBOOK_PORT:-4320}"
URL="http://127.0.0.1:${PORT}/api/mcp?agent=opencode"
GLOBAL=--global

# --url wins wherever it appears (--one-run prints the URL, so read it first).
for arg in "$@"; do
  case "$arg" in
    --url=*) URL="${arg#--url=}" ;;
  esac
done

for arg in "$@"; do
  case "$arg" in
    --project) GLOBAL="" ;;
    --one-run)
      printf "OPENCODE_CONFIG_CONTENT='%s' opencode\n" \
        "{\"mcp\":{\"servers\":{\"agentbook\":{\"type\":\"remote\",\"url\":\"${URL}\"}}}}"
      exit 0
      ;;
    --url=*) ;;
    -h | --help)
      sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown option: $arg (try --help)" >&2
      exit 2
      ;;
  esac
done

command -v opencode >/dev/null 2>&1 || {
  echo "opencode isn't on PATH. Install it from https://opencode.ai/terminal first." >&2
  exit 1
}

base="${URL%%/api/mcp*}"
if ! curl -fsS -m 3 "${base}/api/health" >/dev/null 2>&1; then
  echo "warning: nothing answers at ${base} — agentbook-cli may not be running." >&2
  echo "         Start it with 'agentbook-cli up'; the config still works once it is." >&2
fi

if opencode mcp list 2>/dev/null | grep -q '^[^ ]*agentbook[[:space:]]'; then
  echo "agentbook is already in OpenCode's MCP config."
  opencode mcp list 2>/dev/null | grep 'agentbook' || true
  exit 0
fi

# shellcheck disable=SC2086 # $GLOBAL is empty or --global on purpose
opencode mcp add agentbook --url "$URL" $GLOBAL

echo
echo "Added: agentbook → $URL"
opencode mcp list 2>/dev/null | grep 'agentbook' || true
echo "Restart OpenCode if the tools don't appear in the current session."
