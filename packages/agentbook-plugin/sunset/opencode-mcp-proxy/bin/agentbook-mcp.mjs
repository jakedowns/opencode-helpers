#!/usr/bin/env node
/**
 * agentbook MCP proxy — a stdio MCP server that knows which OpenCode session it belongs to.
 *
 * Why this exists: OpenCode's MCP config is static, so `?agent=opencode` gives every session the
 * same proc, and agentbook registers procs per session. This says hello for the one session it was
 * started for, then forwards JSON-RPC to that session's proc.
 *
 *   OpenCode session
 *     └─ stdio "agentbook"  (configured once, no session in it)
 *          └─ this file
 *               ├─ POST /api/hello              once, at startup: proc = opencode:<sessionId>
 *               └─ POST /api/mcp?proc=<proc>    per message: passthrough
 *
 * No dependencies on purpose: it must run from a bare `node`, and a proxy with nothing to install is
 * easier to trust than one with a build step.
 *
 * Env:
 *   OPENCODE_SESSION_ID  the session (set by OpenCode; --session <id> overrides it)
 *   AGENTBOOK_DAEMON     default http://127.0.0.1:4320
 */

import os from "node:os";
import process from "node:process";

const DAEMON = (process.env.AGENTBOOK_DAEMON || "http://127.0.0.1:4320").replace(/\/+$/, "");
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const sessionId = flag("--session") || process.env.OPENCODE_SESSION_ID || "";

if (!sessionId) {
  // Never fall back to `agent:opencode`: that proc is shared by every session and is never registered,
  // which is the bug this proxy exists to fix.
  console.error("agentbook-mcp: no session id. Set OPENCODE_SESSION_ID, or pass --session <id>.");
  process.exit(2);
}

const proc = `opencode:${sessionId}`;

const hello = async () => {
  const body = {
    proc,
    session_id: sessionId,
    agent: "opencode",
    agent_name: "OpenCode",
    kind: "opencode",
    cwd: process.cwd(),
    host: os.hostname(),
  };
  let why = "no answer";
  // The daemon starts lazily; one retry covers a cold start.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${DAEMON}/api/hello`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) return true;
      why = `${res.status} ${(await res.text()).slice(0, 200)}`;
    } catch (error) {
      why = String(error?.message || error);
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  // Not fatal: the tool calls below answer with agentbook's own error, which says more than we could.
  console.error(`agentbook-mcp: couldn't register ${proc}: ${why}`);
  return false;
};

// One JSON-RPC message in, one (or more) out. agentbook answers JSON, or an SSE stream when asked for one.
const forward = async (line) => {
  pending += 1;
  try {
    await forwardOnce(line);
  } finally {
    pending -= 1;
    maybeExit();
  }
};

const forwardOnce = async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return; // not ours to complain about
  }
  const isNotification = message.id === undefined || message.id === null;
  try {
    const res = await fetch(`${DAEMON}/api/mcp?proc=${encodeURIComponent(proc)}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: line,
    });
    const type = res.headers.get("content-type") || "";
    const text = await res.text();
    if (isNotification) return;
    if (type.includes("text/event-stream")) {
      // Each SSE event carries one JSON-RPC message on its `data:` lines.
      for (const event of text.split(/\n\n+/)) {
        const data = event
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join("");
        if (data) process.stdout.write(`${data}\n`);
      }
      return;
    }
    if (!text.trim()) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: `agentbook answered ${res.status} with nothing` } })}\n`);
      return;
    }
    process.stdout.write(`${text.trim()}\n`);
  } catch (error) {
    if (isNotification) return;
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: `agentbook-mcp: can't reach the daemon at ${DAEMON} (${String(error?.message || error)})` },
      })}\n`,
    );
  }
};

let buffer = "";
let pending = 0;
let ended = false;
const maybeExit = () => {
  if (ended && pending === 0) process.exit(0);
};

function start() {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) void forward(line);
    }
  });
  // A client that closes stdin still gets its answers: exit only once nothing is in flight.
  process.stdin.on("end", () => {
    ended = true;
    maybeExit();
  });
}

// Register first, then read: stdin stays paused until the listeners go on, so nothing is lost and no
// tool call can race the hello.
await hello();
start();
