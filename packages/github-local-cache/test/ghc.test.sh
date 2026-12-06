#!/usr/bin/env bash
# Offline tests: a stub gh exercises cache hits, 304 revalidation, mutation
# passthrough, command caching and sweep invalidation. No network needed.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
ghc="$here/../bin/ghc"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/ghc-test.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

export GHC_CACHE_DIR="$tmp/cache"
export GHC_GH="$tmp/gh"
export STUB_LOG="$tmp/stub"
export GHC_TIMEOUT=10
export GHC_LOW_CORE=0
export GHC_FRESH_TTL=300

cat > "$tmp/gh" <<'STUB'
#!/usr/bin/env bash
set -u
n=0
[ -f "${STUB_LOG}.count" ] && n=$(cat "${STUB_LOG}.count")
n=$((n + 1))
printf '%s' "$n" > "${STUB_LOG}.count"
printf '%s\n' "$*" >> "${STUB_LOG}.args"

if [ "${1:-}" != "api" ]; then
  printf '%s\n' '{"state":"OPEN","title":"cached"}'
  exit 0
fi
shift

ep=""
skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -H|--header|--hostname|-p|--preview|--jq|-q|-X|--method|-f|-F|--field|--raw-field|--input)
      skip=1; continue ;;
  esac
  case "$a" in -*) continue ;; *) ep=$a; break ;; esac
done

case "$ep" in
  rate_limit)
    printf '%s\n' '{"resources":{"core":{"remaining":5000},"search":{"remaining":30}}}'
    exit 0
    ;;
  *"issues?"*)
    printf '1\n2\n'
    exit 0
    ;;
esac

case " $* " in
  *" -X POST "*)
    printf '%s\n' '{"created":true}'
    exit 0
    ;;
esac

case " $* " in
  *"If-None-Match"*|*"If-Modified-Since"*)
    printf 'HTTP/2.0 304 Not Modified\r\nEtag: W/"v1"\r\n\r\n'
    printf 'gh: HTTP 304\n' >&2
    exit 1
    ;;
esac

printf 'HTTP/2.0 200 OK\r\nEtag: W/"v1"\r\nLast-Modified: Tue, 24 Nov 2026 12:59:34 GMT\r\n\r\n'
printf '%s\n' '{"number":1,"state":"open","title":"hello","body":"world"}'
STUB
chmod +x "$tmp/gh"

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
count() { cat "${STUB_LOG}.count" 2>/dev/null || printf '0'; }
eq() { [ "$1" = "$2" ] || fail "$3 (got [$1], want [$2])"; }

# 1. cold fetch, jq applied locally
out=$("$ghc" api repos/o/r/issues/1 --jq .title)
eq "$out" "hello" "cold fetch"
eq "$(count)" "1" "exactly one upstream call"

# 2. a different jq filter reuses the same entry
out=$("$ghc" api repos/o/r/issues/1 --jq .number)
eq "$out" "1" "second filter served from cache"
eq "$(count)" "1" "no new upstream call"

# 3. forced revalidation uses If-None-Match and accepts the 304
out=$(GHC_FRESH_TTL=0 "$ghc" --refresh api repos/o/r/issues/1 --jq .title)
eq "$out" "hello" "304 output"
eq "$(count)" "2" "one conditional call"

# 3b. the counter records the 304 as saved, not spent
st=$("$ghc" cache stats)
case "$st" in
  *"1 from cache, 1 revalidated free, 1 fetched"*) ;;
  *) fail "unexpected stats: $st" ;;
esac
case "$st" in
  *"points:"*) ;;
  *) fail "points line missing: $st" ;;
esac

# 4. mutations never cached (two calls, two upstream invocations)
before=$(count)
out=$("$ghc" api repos/o/r/issues -X POST -f title=x)
eq "$out" '{"created":true}' "mutation passthrough"
"$ghc" api repos/o/r/issues -X POST -f title=x >/dev/null
[ "$(count)" -eq $((before + 2)) ] || fail "mutation was cached"

# 5. command-level cache: first call fetches, second is free
before=$(count)
out=$("$ghc" pr view 1 --json title)
eq "$out" '{"state":"OPEN","title":"cached"}' "pr view output"
"$ghc" pr view 1 --json title >/dev/null
[ "$(count)" -eq $((before + 1)) ] || fail "pr view was not cached"

# 6. sweep invalidates the per-issue entry: one sweep call + one refetch
before=$(count)
"$ghc" sweep o/r >/dev/null 2>&1
out=$("$ghc" api repos/o/r/issues/1 --jq .title)
eq "$out" "hello" "refetch after sweep"
[ "$(count)" -eq $((before + 2)) ] || fail "sweep did not invalidate cleanly"

# 7. cache introspection
[ -d "$("$ghc" cache path)" ] || fail "cache path missing"
"$ghc" cache stats >/dev/null || fail "cache stats"

printf 'ok: ghc tests passed\n'