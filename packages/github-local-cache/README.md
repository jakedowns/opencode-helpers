# @jakedowns/github-local-cache

`ghc` is a drop-in cache in front of the GitHub CLI's read commands. It keeps
issue, PR, search and API responses on disk, and revalidates stale REST entries
with `If-None-Match` — a **304 costs zero primary rate-limit points**, so a
refresh that finds nothing new is free.

```
ghc api repos/anomalyco/opencode/issues/1 --jq .title
ghc issue view 12 -R anomalyco/opencode --json title,state,state_reason,body,url
ghc search issues --repo anomalyco/opencode --include-prs --limit 20 -- "find bar"
ghc sweep anomalyco/opencode
```

## Why

Measured on an authenticated account (2026-12-05):

| request | core points |
| --- | --- |
| `gh api repos/o/r/issues/1` | 1 |
| same request + `If-None-Match` → `304` | **0** |
| `gh api --cache 1h` (second process) | 0, but no revalidation |
| `gh api rate_limit` | 0 (always) |

`gh api --cache` already persists across processes, but it is a blind TTL: it
cannot tell you the response is unchanged, and it does nothing for
`gh issue view`, `gh pr view` or `gh search`. `ghc` adds ETag revalidation,
per-state TTLs, a low-quota fallback and a repo sweep.

## What is cached

- `gh api` **GET** requests (`--jq` is applied locally, so different filters
  share one entry and one ETag).
- `gh issue view|list`, `gh pr view|list|diff`, `gh repo view`,
  `gh release view|list`, `gh search issues|prs|repos|code|commits`.

Everything else goes straight to `gh`: mutations (`-X`, `-f`, `-F`, `--input`),
`graphql`, `--paginate`, `--template` and unknown subcommands. `--no-cache`
bypasses everything; `--refresh` forces revalidation.

## Staleness policy

| entry | served without network for |
| --- | --- |
| open issue/PR (`state=open`) | `GHC_FRESH_TTL` (300 s) |
| closed/merged issue/PR | `GHC_CLOSED_TTL` (86400 s) |
| search results | `GHC_SEARCH_TTL` (600 s) |

Past that window:

1. **REST with an ETag/Last-Modified** → conditional GET (the probe *is* the
   refresh). `304` → touch the timestamp, zero points. `200` → replace.
2. **No validator** (GraphQL `view`, search) → plain refetch, one point.

If core remaining is below `GHC_LOW_CORE` (or search below `GHC_LOW_SEARCH`),
`ghc` serves the stale body and warns instead of probing at all.

## Sweep

When checking many issues in one repo, one repo-wide call beats N probes:

```
ghc sweep anomalyco/opencode
```

It asks `GET /repos/O/R/issues?state=all&since=<watermark>&per_page=100`
(**1 point per 100**), invalidates the matching per-issue cache entries, and
moves the watermark back two minutes to overlap safely. The first sweep with no
watermark looks back 30 days.

## Points counter

Every avoided request is recorded as one point, split by bucket:

```
$ ghc stats
path:     /Users/you/.cache/ghc
entries:  37 (1.2M)
requests: 21 from cache, 9 revalidated free, 14 fetched
points:   30 saved (core 25, search 5) - 14 spent (core 12, search 2)
quota:    core 4971, search 28 remaining now
```

A cache hit and a free `304` both count as saved; `revalidated` separately
shows how many of those were actual conditional requests. Mutations and
passthrough commands are not counted.

## Cache location

`$GHC_CACHE_DIR`, default `${XDG_CACHE_HOME:-$HOME/.cache}/ghc`, mode 700.
`ghc cache path|stats|clear`.

## Known limits

- Search has **no ETag** (GitHub returns none), so search entries are TTL-only.
  That is still the right trade: the search bucket is only 30 requests/minute.
- `--jq` uses `jq` locally rather than gh's embedded gojq. Output is equivalent
  for normal filters; `--template` falls back to uncached.
- Responses are cached per user/machine, not shared.
- `--paginate` is not cached in this version.

## Install

```
ln -s "$PWD/bin/ghc" ~/.local/bin/ghc
```

or run it straight from the checkout. Tests are offline (`sh test/ghc.test.sh`)
and use a stub `gh`. The wrapper needs `bash` (3.2+), `jq` for `--jq`,
and optionally `timeout`/`gtimeout` for the hang guard.