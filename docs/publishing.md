# Publishing the shared packages

Current package names:

| Package | Directory | Tag |
|---|---|---|
| `@jakedowns/opencode-nudge-core` | `packages/nudge-core` | `nudge-core@0.1.2` |
| `@jakedowns/opencode-nudge` | `packages/nudge-opencode` | `nudge-opencode@0.1.2` |
| `@jakedowns/progress-tool-opencode-plugin` | `packages/progress-tool` | `progress-tool@2.28.1` |
| `@jakedowns/progress-tool-mcp` | `packages/progress-tool-mcp` | `progress-tool-mcp@2.12.0` |

The two progress packages were imported from the standalone
[jakedowns/progress-tool](https://github.com/jakedowns/progress-tool) repository,
which is being archived: the names, versions and npm listing are unchanged, only
the source moved. Their trusted publishers must point at **this** repository
before the next release (npmjs.com → package → Settings → Trusted publishing →
Repository: `opencode-helpers`, Workflow: `release.yml`). A local
`npm publish` from `packages/progress-tool` still works in the meantime if
the package already exists.

Publishing order for a progress release: the MCP server first
(`progress-tool-mcp@<version>`), then the plugin (`progress-tool@<version>`),
because the plugin depends on `@jakedowns/progress-tool-mcp`.

`packages/progress-tool/dist/` (the GUI bundle and the compiled TUI entry) is
tracked even though the root .gitignore covers `dist/`:

```bash
git add -f packages/progress-tool/dist/gui-experimental.cjs packages/progress-tool/dist/tui.js
```

The release workflow is `.github/workflows/release.yml`. It uses npm trusted
publishing (OIDC), so no `NPM_TOKEN` secret is needed.

## 1. Manual setup (one-time)

### GitHub

- Create `github.com/jakedowns/opencode-helpers`.
- Push this repository and its tags.
- The workflow's `if:` checks `github.repository == 'jakedowns/opencode-helpers'`;
  change it if the repo name differs.

### npm

The `@jakedowns` scope already exists (the plugin is published under it).

For **each** package:

1. Open the package on npmjs.com.
2. Settings → Trusted publishing → GitHub Actions.
3. Set:
   - Organization/user: `jakedowns`
   - Repository: `opencode-helpers`
   - Workflow filename: `release.yml`
   - Environment: blank
4. Confirm 2FA is enabled on the npm account.

If npm does not offer trusted publishing until the package exists, do a
one-time local publish first:

```bash
cd packages/nudge-core
npm publish --access public
cd ../nudge-opencode
npm publish --access public
```

Then add the trusted publisher to both packages. Future releases should use the
tag workflow.

## 2. Publish

Progress releases use the same flow, with their own tags:

```bash
git tag -a progress-tool-mcp@2.12.0 -m "progress-tool-mcp 2.12.0" && git push origin progress-tool-mcp@2.12.0
# wait for the workflow, then:
git tag -a progress-tool@2.28.1 -m "progress-tool 2.28.1" && git push origin progress-tool@2.28.1
```

Bundle builds pick their `-dev` suffix from that tag: a build is a release
build only when HEAD carries `progress-tool@<package version>`
(`scripts/dev-version-flag.mjs`).

Core first, adapter second:

```bash
git tag -a nudge-core@0.1.2 -m "nudge-core 0.1.2" && git push origin nudge-core@0.1.2
# wait for the workflow, then:
git tag -a nudge-opencode@0.1.2 -m "nudge-opencode 0.1.2" && git push origin nudge-opencode@0.1.2
```

Verify:

```bash
npm view @jakedowns/opencode-nudge-core@0.1.2 version
npm view @jakedowns/opencode-nudge@0.1.2 version
```

## 3. Then the progress plugin

The plugin depends on `@jakedowns/opencode-nudge` and uses it behind the
`nudgeEngine` option (default `"legacy"`, then `"shadow"`, then `"shared"`).
When bumping that dependency in `packages/progress-tool/package.json`, run a
clean install plus
`npm test --workspace @jakedowns/progress-tool-opencode-plugin` and only then
tag `progress-tool@<version>`. Do not tag a progress release while the new
nudge dependency version is unpublished.

## Verified

The tag-driven trusted-publishing flow was verified on 2026-11-26 with
`nudge-core@0.1.2` and `nudge-opencode@0.1.2`. A clean install of the adapter
resolves core `0.1.2` and imports `attachNudge`/`createNudgeTool`.
