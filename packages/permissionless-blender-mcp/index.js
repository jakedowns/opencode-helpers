#!/usr/bin/env node
/**
 * permissionless-blender-mcp — drive a `bt` project from an agent that has no shell.
 *
 * Why: shell commands are gated by pattern, and Blender work needs a lot of them
 * (`blender -b …`, `ffmpeg …`, `python3 …`). A project's fixed-verb runner (`bt`)
 * collapses all of that into five constant words, but a session whose toolset has
 * no `shell` tool at all still cannot call them. This server exposes those verbs —
 * and the media checks that go with a render — as MCP tools.
 *
 * It adds no authority of its own:
 *   - every verb call is `spawn(<bt>, [verb])`, and `bt` is what validates the job;
 *   - every path argument is resolved and refused unless it stays inside the project;
 *   - `bt_encode` builds a fixed ffmpeg argv with numeric clamps, never a shell string.
 *
 * Configuration (environment, since MCP servers get no argv of their own here):
 *   BT_PROJECT  project root that owns the `bt` script     (default: cwd)
 *   BT_BIN      path to the runner                          (default: <root>/bin/bt)
 *   FFMPEG      ffmpeg binary                               (default: /opt/homebrew/bin/ffmpeg)
 *   FFPROBE     ffprobe binary                              (default: /opt/homebrew/bin/ffprobe)
 *
 * Optional argv: --root <dir>  --bt <path>  (both override the env)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

function argFlag(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ROOT = path.resolve(argFlag("--root") || process.env.BT_PROJECT || process.cwd());
const BT = path.resolve(argFlag("--bt") || process.env.BT_BIN || path.join(ROOT, "bin", "bt"));
const FFMPEG = process.env.FFMPEG || "/opt/homebrew/bin/ffmpeg";
const FFPROBE = process.env.FFPROBE || "/opt/homebrew/bin/ffprobe";
const JOB = path.join(ROOT, ".bt", "job.json");
const RUNS = path.join(ROOT, ".bt", "runs");
const VERBS = ["status", "build", "render", "preflight", "clean"];
const LONG_VERBS = new Set(["build", "render", "preflight", "clean"]);

const log = (...a) => console.error("[blender-mcp]", ...a);

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

/** Resolve a caller-supplied path, refusing anything outside the project. */
function inProject(value, what) {
  if (typeof value !== "string" || !value.trim()) throw new Error(what + " is required");
  const abs = path.resolve(ROOT, value);
  const rel = path.relative(ROOT, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    if (!rel) return abs; // the project root itself
    throw new Error(what + " escapes the project: " + value);
  }
  return abs;
}

function tail(file, lines = 40, max = 6000) {
  try {
    const text = fs.readFileSync(file, "utf8");
    const rows = text.split(/\r?\n/);
    const out = rows.slice(-lines).join("\n");
    return out.length > max ? "…" + out.slice(-max) : out;
  } catch {
    return "(no log yet)";
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function records() {
  try {
    return fs
      .readdirSync(RUNS)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const file = path.join(RUNS, f);
        try {
          return Object.assign({ file }, JSON.parse(fs.readFileSync(file, "utf8")));
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.startedAt - a.startedAt);
  } catch {
    return [];
  }
}

function isRunning(rec) {
  return rec.exitCode === undefined && rec.signal === undefined && alive(rec.pid);
}

function current() {
  return records().find(isRunning) || null;
}

function startRun(argv, label) {
  const busy = current();
  if (busy) {
    return (
      "a job is already running: " + busy.verb + " (" + busy.id + ", pid " + busy.pid +
      "). Use bt_watch, or bt_stop first."
    );
  }
  fs.mkdirSync(RUNS, { recursive: true });
  const id = label + "-" + new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = path.join(RUNS, id + ".log");
  const recordPath = path.join(RUNS, id + ".json");
  const record = {
    id,
    verb: label,
    argv,
    pid: null,
    startedAt: Date.now(),
    log: path.relative(ROOT, logPath),
  };
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  const fd = fs.openSync(logPath, "a");
  // Self-hosting wrapper: it runs the command and writes the real exit code into
  // the record, so bt_watch can report a verdict even after this server restarts.
  const child = spawn(process.execPath, [__filename, "--exec", recordPath].concat(argv), {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  fs.closeSync(fd);
  child.unref();
  record.pid = child.pid;
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  return (
    "started " + argv.join(" ") + "\nrun " + id + " (pid " + child.pid + ")\nlog " +
    record.log + "\nNext: bt_watch { run: \"" + id + "\" }"
  );
}

function watchRun(id) {
  const all = records();
  const run = id ? all.find((r) => r.id === id) : all[0];
  if (!run) return "no runs recorded yet";
  const running = isRunning(run);
  const verdict = running
    ? "RUNNING"
    : "FINISHED" + (run.exitCode !== undefined ? "  exit " + run.exitCode : "")
      + (run.signal ? "  signal " + run.signal : "");
  return verdict + "  " + run.verb + "  (" + run.id + ")\n" + tail(path.join(ROOT, run.log), 40);
}

function stopRun(id) {
  const all = records();
  const run = id ? all.find((r) => r.id === id) : all.find(isRunning);
  if (!run) return "no run to stop";
  if (!isRunning(run)) return run.verb + " " + run.id + " already finished";
  try {
    process.kill(-run.pid, "SIGTERM");
  } catch (e) {
    return "could not stop " + run.id + ": " + e.message;
  }
  return "sent SIGTERM to " + run.id + " (pid " + run.pid + ")";
}

function statusOutput() {
  return new Promise((resolve) => {
    const child = spawn(BT, ["status"], { cwd: ROOT });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve("could not run " + BT + ": " + e.message));
    child.on("close", (code) => resolve(out + (code ? "\nexit " + code : "")));
  });
}

function probe(file) {
  return new Promise((resolve) => {
    let abs;
    try {
      abs = inProject(file, "file");
    } catch (e) {
      return resolve("bt_probe: " + e.message);
    }
    if (!fs.existsSync(abs)) return resolve("no such file: " + file);
    const child = spawn(FFPROBE, [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", abs,
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve("ffprobe unavailable: " + e.message));
    child.on("close", (code) => {
      if (code) return resolve("ffprobe failed (" + code + "): " + err.trim().slice(0, 600));
      let j;
      try {
        j = JSON.parse(out);
      } catch {
        return resolve(out.slice(0, 4000));
      }
      const fmt = j.format || {};
      const video = (j.streams || []).find((s) => s.codec_type === "video");
      const rows = ["file      " + path.relative(ROOT, abs)];
      if (fmt.duration) {
        rows.push(
          "duration  " + Number(fmt.duration).toFixed(3) + " s   size " +
          (Number(fmt.size) / 1048576).toFixed(2) + " MiB   bitrate " +
          Math.round(Number(fmt.bit_rate) / 1000) + " kb/s",
        );
      }
      if (video) {
        rows.push(
          "video     " + video.codec_name + "  " + video.width + "x" + video.height +
          "  " + video.r_frame_rate + " fps  " + (video.nb_frames || "?") +
          " frames  " + (video.pix_fmt || ""),
        );
      }
      for (const s of j.streams || []) {
        if (s.codec_type === "audio") {
          rows.push("audio     " + s.codec_name + "  " + s.sample_rate + " Hz  " + (s.channels || "?") + " ch");
        }
      }
      resolve(rows.join("\n"));
    });
  });
}

function frames(args) {
  let dir;
  try {
    dir = inProject(args.dir, "dir");
  } catch (e) {
    return "bt_frames: " + e.message;
  }
  if (!fs.existsSync(dir)) return "no directory " + args.dir;
  const nums = fs
    .readdirSync(dir)
    .map((f) => {
      const m = f.match(/^p_(\d{4,})\.png$/);
      return m ? Number(m[1]) : null;
    })
    .filter((n) => n !== null)
    .sort((a, b) => a - b);
  if (!nums.length) return "no p_####.png frames in " + args.dir;
  const step = Number(args.step) || (nums.length > 1 ? nums[1] - nums[0] : 1);
  const seen = new Set(nums);
  const missing = [];
  for (let f = nums[0]; f <= nums[nums.length - 1]; f += step) {
    if (!seen.has(f)) missing.push(f);
  }
  return [
    "dir       " + args.dir,
    "frames    " + nums.length + "  (" + nums[0] + " … " + nums[nums.length - 1] + ")",
    "stride    " + step,
    "expected  " + (Math.floor((nums[nums.length - 1] - nums[0]) / step) + 1),
    missing.length
      ? "missing   " + missing.slice(0, 20).join(", ") +
        (missing.length > 20 ? " … (" + missing.length + " total)" : "")
      : "missing   none",
  ].join("\n");
}

function encode(args) {
  let dir;
  let out;
  try {
    dir = inProject(args.dir, "dir");
    out = inProject(args.out, "out");
  } catch (e) {
    return "bt_encode: " + e.message;
  }
  const fps = Number(args.fps === undefined ? 30 : args.fps);
  const playback = Number(args.playback === undefined ? 60 : args.playback);
  const crf = Number(args.crf === undefined ? 20 : args.crf);
  const inRange = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  if (!inRange(fps, 1, 120) || !inRange(playback, 1, 240) || !inRange(crf, 0, 51)) {
    return "bt_encode: fps 1-120, playback 1-240, crf 0-51";
  }
  if (!/\.mp4$/i.test(out)) return "bt_encode: out must be a .mp4 path";
  if (!fs.existsSync(dir) || !fs.readdirSync(dir).some((f) => /^p_\d{4,}\.png$/.test(f))) {
    return "bt_encode: no p_####.png frames in " + args.dir;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return startRun(
    [
      FFMPEG, "-y", "-loglevel", "error",
      "-framerate", String(fps), "-pattern_type", "glob",
      "-i", path.join(dir, "p_*.png"),
      "-r", String(playback), "-c:v", "libx264", "-crf", String(crf),
      "-pix_fmt", "yuv420p", out,
    ],
    "encode",
  );
}

const tools = [
  {
    name: "bt_status",
    description: "Show the active .bt/job.json and what it would do. Launches nothing.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_job_read",
    description: "Read .bt/job.json (the variable part of every bt verb).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_job_write",
    description:
      "Replace .bt/job.json. Pass the whole job object as JSON text (or an object). " +
      "bt validates paths and file types when the verb runs.",
    inputSchema: {
      type: "object",
      properties: {
        job: { type: ["string", "object"], description: "The job object, or its JSON text." },
      },
      required: ["job"],
      additionalProperties: false,
    },
  },
  {
    name: "bt_build",
    description:
      "Run bt build (headless Blender --python job.script). Returns immediately; follow " +
      "it with bt_watch. The runner applies its own latch marker and build timeout.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_preflight",
    description: "Run bt preflight (one cheap frame, through the runner's render guard).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_render",
    description: "Run bt render (job.frames from job.scene, through the render guard).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_clean",
    description: "Run bt clean (delete job.out, inside the project only).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bt_watch",
    description:
      "Status of a run: RUNNING/FINISHED with exit code, plus the last 40 log lines. " +
      "Omit run for the newest.",
    inputSchema: {
      type: "object",
      properties: { run: { type: "string", description: "Run id from bt_build/bt_render/etc." } },
      additionalProperties: false,
    },
  },
  {
    name: "bt_stop",
    description: "Stop the newest (or named) run's whole process group.",
    inputSchema: {
      type: "object",
      properties: { run: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "bt_probe",
    description:
      "ffprobe a media file inside the project (fixed flags, read-only): duration, size, " +
      "codec, resolution, fps and frame count.",
    inputSchema: {
      type: "object",
      properties: { file: { type: "string", description: "Path relative to the project root." } },
      required: ["file"],
      additionalProperties: false,
    },
  },
  {
    name: "bt_frames",
    description:
      "Audit a rendered frame directory (p_####.png): count, first/last frame and any gaps. " +
      "Read-only, no subprocess.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Frame directory, relative to the project root." },
        step: { type: "number", description: "Expected frame stride (default: inferred)." },
      },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "bt_encode",
    description:
      "Encode a frame directory to mp4 with fixed libx264 settings (yuv420p). Runs detached; " +
      "follow with bt_watch. Paths must stay inside the project.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Frame directory with p_*.png." },
        out: { type: "string", description: "Output .mp4 path inside the project." },
        fps: { type: "number", description: "Source frame rate (default 30)." },
        playback: { type: "number", description: "Output frame rate (default 60)." },
        crf: { type: "number", description: "x264 CRF, 0-51 (default 20)." },
      },
      required: ["dir", "out"],
      additionalProperties: false,
    },
  },
];

async function call(name, args) {
  args = args || {};
  if (name === "bt_status") return statusOutput();
  if (name === "bt_job_read") {
    try {
      return fs.readFileSync(JOB, "utf8");
    } catch (e) {
      return "no job.json: " + e.message;
    }
  }
  if (name === "bt_job_write") {
    let job = args.job;
    if (typeof job === "string") {
      try {
        job = JSON.parse(job);
      } catch (e) {
        return "job is not valid JSON: " + e.message;
      }
    }
    if (!job || typeof job !== "object" || Array.isArray(job)) return "job must be a JSON object";
    const text = JSON.stringify(job, null, 2) + "\n";
    fs.mkdirSync(path.dirname(JOB), { recursive: true });
    const tmp = JOB + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, JOB);
    return "wrote .bt/job.json\n" + text;
  }
  if (name === "bt_watch") return watchRun(args.run);
  if (name === "bt_stop") return stopRun(args.run);
  if (name === "bt_probe") return probe(args.file);
  if (name === "bt_frames") return frames(args);
  if (name === "bt_encode") return encode(args);
  const verb = name.replace(/^bt_/, "");
  if (!VERBS.includes(verb)) return "unknown tool " + name;
  if (LONG_VERBS.has(verb)) return startRun([BT, verb], verb);
  return "unsupported verb " + verb;
}

function handle(req) {
  const id = req.id;
  const method = req.method;
  const params = req.params || {};
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "permissionless-blender", version: "0.1.0" },
      },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
  if (method === "tools/call") {
    Promise.resolve()
      .then(() => call(params.name, params.arguments || {}))
      .then((text) => {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: String(text) }], isError: false },
        });
      })
      .catch((e) => {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: "error: " + e.message }], isError: true },
        });
      });
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
  }
}

// Wrapper mode: run one command, then stamp its verdict into the run record.
if (process.argv[2] === "--exec") {
  const recordPath = process.argv[3];
  const argv = process.argv.slice(4);
  const child = spawn(argv[0], argv.slice(1), { cwd: ROOT, stdio: "inherit", env: process.env });
  const done = (code, signal) => {
    try {
      const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
      rec.exitCode = code === null ? undefined : code;
      rec.signal = signal || undefined;
      rec.endedAt = Date.now();
      fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2));
    } catch (e) {
      log("could not stamp record:", e.message);
    }
    process.exit(0);
  };
  child.on("error", (e) => {
    log("spawn failed:", e.message);
    done(127, null);
  });
  child.on("exit", done);
} else {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      if (process.env.BT_MCP_DEBUG) log("<-", line.slice(0, 400));
      try {
        handle(JSON.parse(line));
      } catch (e) {
        log("bad line:", e.message);
      }
    }
  });
  process.stdin.resume();
  // A client that closes stdin is done with us; give buffered stdout a moment to
  // drain before exiting so a health-check probe does not see a truncated stream.
  process.stdin.on("end", () => setTimeout(() => process.exit(0), 1500));
  process.stdout.on("error", (e) => {
    if (e && e.code === "EPIPE") process.exit(0);
  });
  log("up, project " + ROOT + ", bt " + BT);
}