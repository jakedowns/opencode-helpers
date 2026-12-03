# PsychoScript plugin contract — reference material

Snapshot of the OpenCode (Rune) plugin contract **1.15**, kept here so a port can be done
without network access and so a future contract bump has something to diff against.

**Provenance:** `anomalyco/opencode-rune` at `484bba8` (2026-12-03), which is what app
`0.0.0-dev-528` ships and what CLI `0.0.0-dev-1391` implements. The `.d.ts` files were also
regenerated locally from the installed app — they agree with the repo.

| path | what it is | source |
| --- | --- | --- |
| `api.md` | the full contract, section per service | `crates/opencode-plugin-spec/docs/api.md` |
| `writing-a-plugin.md` | folder layout, `plugin.toml`, `entry`, requires | same dir |
| `opencode.d.ts` | ambient contract types (UiNode, props, globals) | `--write-plugin-types` |
| `types/plugin.d.ts` | `require("@opencode/plugin")` — contexts, contributions | `--write-plugin-types` |
| `types/ui.d.ts` | `require("@opencode/ui")` — the node builders | `--write-plugin-types` |
| `plugin.schema.json` | `plugin.toml` schema | `--write-plugin-types` |
| `tsconfig.json` | the project the generated types expect | `--write-plugin-types` |
| `examples/` | six shipped window halves, as house style | `plugins/<id>/` |

`examples/` is trimmed: only `init.js`, sibling modules, `plugin.toml` and `locales/en.json` are
kept. The other ~360 locale files carried nothing a port needs.

## Regenerate the generated half

```sh
"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" \
  --write-plugin-types /tmp/ps-types     # writes .d.ts, schema, tsconfig; prints the contract
```

Cross-check `api.md` against the app by cloning the repo at the tag matching
`rune.installedRelease` in `~/Library/Application Support/rune-opencode/opencode.sqlite`
(state key `rune.installedRelease`).

## Using it

See [`../rune-psychoscript.md`](../rune-psychoscript.md) for the porting recipe and
[`../rune-variants.md`](../rune-variants.md) for the packaging status and host gaps.

These files are **not** edited here. If a port needs something the contract doesn't have, that is
an upstream issue — not a reason to patch the snapshot.
