/**
 * The typed bridge between the panel (a desktop window) and the machine: the
 * window cannot spawn a process, so `main` runs `luau` and the panel asks it
 * over this Ipc.
 *
 * The id must sit under the package name, which is the plugin's id: the GUI
 * bundle declares none.
 */

import { Schema } from "effect";
import { Ipc } from "@opencode/plugin/gui";

export const Luau = Ipc.define({
  id: "@jakedowns/opencode-rune-test.luau",
  methods: {
    /** Whether `luau` is on PATH, where, and which Homebrew version (if it can tell). */
    status: {
      output: Schema.Struct({
        installed: Schema.Boolean,
        path: Schema.optional(Schema.String),
        version: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    },
    /** Writes a snippet to a real file, runs it, and returns everything the CLI said. */
    run: {
      input: Schema.Struct({
        code: Schema.String,
        /** The session directory, so the snippet lands in the project instead of a temp folder. */
        directory: Schema.optional(Schema.String),
        /** 0, 1 (default) or 2, passed as `-O<n>`. */
        optimize: Schema.optional(Schema.Number),
      }),
      output: Schema.Struct({
        ok: Schema.Boolean,
        stdout: Schema.String,
        stderr: Schema.String,
        ms: Schema.Number,
        exitCode: Schema.optional(Schema.Number),
        timedOut: Schema.Boolean,
        /** The snippet's absolute path, which `luau` ran. */
        file: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    },
  },
});

export type LuauStatus = {
  installed: boolean;
  path?: string;
  version?: string;
  error?: string;
};

export type RunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  ms: number;
  exitCode?: number;
  timedOut: boolean;
  file?: string;
  error?: string;
};
