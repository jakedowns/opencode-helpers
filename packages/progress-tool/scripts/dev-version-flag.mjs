/**
 * Decide whether a build should display `<version>-dev`.
 *
 * Detection: a build is a release build only when HEAD carries this package's
 * release tag, `<prefix>@<package version>`. In the opencode-helpers monorepo
 * that tag is `progress-tool@2.28.1`; the `plugin@<version>` tag from the old
 * standalone progress-tool repo still counts as a release. `PROGRESS_DEV=1`
 * forces dev, `PROGRESS_DEV=0` forces release. A tree without `.git`
 * (npm install) falls back to release.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Tag prefixes that mark a release build of this package. */
export const RELEASE_TAG_PREFIXES = ["progress-tool", "plugin"];

/**
 * The git work tree that contains `dir`.
 *
 * The package lives at `packages/progress-tool`, so the repo root is not the
 * package's parent; ask git. Staged builds have no `.git` and fall back to the
 * parent directory (they force `PROGRESS_DEV` instead).
 */
export function gitTopLevel(dir) {
  try {
    const top = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return top || path.resolve(dir, "..");
  } catch {
    return path.resolve(dir, "..");
  }
}

export function resolveDevFlag(
  repoRoot,
  pluginDir,
  env = process.env,
  prefixes = RELEASE_TAG_PREFIXES
) {
  const forced = String(env.PROGRESS_DEV ?? "").trim();
  if (forced === "1" || forced === "true") return true;
  if (forced === "0" || forced === "false") return false;

  let version;
  try {
    version = JSON.parse(readFileSync(path.join(pluginDir, "package.json"), "utf8")).version;
  } catch {
    return false;
  }
  const releaseTags = new Set(prefixes.map((prefix) => `${prefix}@${version}`));
  try {
    const tags = execFileSync("git", ["-C", repoRoot, "tag", "--points-at", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return !tags
      .split("\n")
      .map((tag) => tag.trim())
      .some((tag) => releaseTags.has(tag));
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repoRoot, pluginDir] = process.argv.slice(2);
  if (!repoRoot || !pluginDir) {
    process.stderr.write("usage: dev-version-flag.mjs <repo-root> <package-dir>\n");
    process.exit(2);
  }
  process.stdout.write(resolveDevFlag(repoRoot, pluginDir) ? "1" : "0");
}
