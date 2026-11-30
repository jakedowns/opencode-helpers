/**
 * Rune test bench, main-process half: hand a Luau snippet to the `luau` CLI
 * and give the panel back its output.
 *
 * The window cannot spawn a process, so every run crosses the Ipc in
 * `contract.ts`. A snippet is written to a real file first -- `luau` runs files,
 * not stdin -- and kept afterwards so the panel can open or reveal it. In a
 * session whose directory exists on this machine, that file is
 * `<directory>/.rune-test/snippet.luau`; otherwise it goes to a fresh folder in
 * the system temporary directory.
 *
 * Install the interpreter with `brew install luau`.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Plugin } from "@opencode/plugin/gui";
import { Luau, type LuauStatus, type RunResult } from "./contract";

/** A snippet that loops forever is killed here. */
const TIMEOUT_MS = 15_000;
/** Plenty for a print, small enough that a runaway loop cannot exhaust memory. */
const MAX_OUTPUT = 4 * 1024 * 1024;

function findOnPath(bin: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, bin);
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // not here, or not executable
    }
  }
  return undefined;
}

/**
 * `luau` has no `--version`, so read the one Homebrew puts in the path it
 * resolves to (`/opt/homebrew/Cellar/luau/0.748/bin/luau`). Undefined for a
 * build installed any other way.
 */
function versionOf(bin: string): string | undefined {
  try {
    return fs.realpathSync(bin).match(/\/(\d+\.\d+(?:\.\d+)?)\//)?.[1];
  } catch {
    return undefined;
  }
}

function status(): LuauStatus {
  const bin = findOnPath("luau");
  if (!bin) return { installed: false, error: "luau is not on PATH. Install it with `brew install luau`." };
  return { installed: true, path: bin, version: versionOf(bin) };
}

/** The folder a snippet is written to, and whether it is a throwaway temp folder. */
function place(directory: string | undefined): string {
  if (directory) {
    try {
      if (fs.statSync(directory).isDirectory()) return path.join(directory, ".rune-test");
    } catch {
      // a remote session's directory, or one that moved: fall through
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), "rune-test-"));
}

function execute(bin: string, file: string, optimize: number): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    execFile(
      bin,
      [`-O${optimize}`, file],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, cwd: path.dirname(file) },
      (error, stdout, stderr) => {
        const ms = Date.now() - started;
        const timedOut = Boolean(error?.killed);
        const exitCode =
          typeof error?.code === "number" ? error.code : error ? 1 : 0;
        const failure = error
          ? timedOut
            ? `timed out after ${TIMEOUT_MS / 1000}s`
            : String(error.message || error)
          : undefined;
        resolve({
          ok: !error,
          stdout,
          stderr,
          ms,
          exitCode,
          timedOut,
          file,
          ...(failure ? { error: failure } : {}),
        });
      },
    );
  });
}

export const main: Plugin.MainSetup = (ctx) => {
  ctx.provide(Luau, {
    status,

    async run(input) {
      const found = status();
      if (!found.installed || !found.path) {
        return {
          ok: false,
          stdout: "",
          stderr: "",
          ms: 0,
          timedOut: false,
          error: found.error ?? "luau is not installed",
        };
      }

      const dir = place(input.directory);
      const file = path.join(dir, "snippet.luau");
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, input.code.endsWith("\n") ? input.code : input.code + "\n");
      } catch (error) {
        return {
          ok: false,
          stdout: "",
          stderr: "",
          ms: 0,
          timedOut: false,
          error: `could not write ${file}: ${String(error)}`,
        };
      }

      const optimize = input.optimize === 0 || input.optimize === 2 ? input.optimize : 1;
      return execute(found.path, file, optimize);
    },
  });
};
