'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');

function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'progress-origin-'));
  return {
    dir,
    file: path.join(dir, 'state.json'),
    origins: path.join(dir, 'origins'),
  };
}

function writeOrigin(origins, sessionId, messageId, at = 123) {
  fs.mkdirSync(origins, { recursive: true });
  fs.writeFileSync(
    path.join(origins, `${sessionId}.json`),
    JSON.stringify({ sessionId, messageId, at })
  );
}

test('origin sidecar stamps new entries and relay updates keep it', () => {
  const { dir, file, origins } = temp();
  const saved = {
    origin: process.env.PROGRESS_ORIGIN_DIR,
    session: process.env.PROGRESS_SESSION_ID,
    opencode: process.env.OPENCODE_SESSION_ID,
  };
  process.env.PROGRESS_ORIGIN_DIR = origins;
  delete process.env.PROGRESS_SESSION_ID;
  delete process.env.OPENCODE_SESSION_ID;
  const store = require(path.join(ROOT, 'state-store'));

  try {
    writeOrigin(origins, 'ses_a', 'msg_prompt_a');
    const created = store.upsertProgress(
      { id: 'task', status: 'running', title: 'Task', sessionId: 'ses_a' },
      file
    );
    assert.deepStrictEqual(created.origin, {
      sessionId: 'ses_a',
      messageId: 'msg_prompt_a',
      at: 123,
    });

    // A relay tick with no origin keeps the target.
    const updated = store.upsertProgress(
      { id: 'task', progress: 0.5, sessionId: 'ses_a', source: 'relay' },
      file
    );
    assert.strictEqual(updated.origin.messageId, 'msg_prompt_a');

    // A newer prompt must not move an entry that already has a target.
    writeOrigin(origins, 'ses_a', 'msg_prompt_b');
    const later = store.upsertProgress(
      { id: 'task', progress: 0.7, sessionId: 'ses_a', source: 'relay' },
      file
    );
    assert.strictEqual(later.origin.messageId, 'msg_prompt_a');
  } finally {
    if (saved.origin === undefined) delete process.env.PROGRESS_ORIGIN_DIR;
    else process.env.PROGRESS_ORIGIN_DIR = saved.origin;
    if (saved.session === undefined) delete process.env.PROGRESS_SESSION_ID;
    else process.env.PROGRESS_SESSION_ID = saved.session;
    if (saved.opencode === undefined) delete process.env.OPENCODE_SESSION_ID;
    else process.env.OPENCODE_SESSION_ID = saved.opencode;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an explicit origin wins, and null clears it', () => {
  const { dir, file, origins } = temp();
  const saved = process.env.PROGRESS_ORIGIN_DIR;
  process.env.PROGRESS_ORIGIN_DIR = origins;
  const store = require(path.join(ROOT, 'state-store'));

  try {
    const created = store.upsertProgress(
      {
        id: 'task',
        status: 'running',
        title: 'Task',
        sessionId: 'ses_a',
        origin: { sessionId: 'ses_a', messageId: 'msg_explicit' },
      },
      file
    );
    assert.strictEqual(created.origin.messageId, 'msg_explicit');

    const cleared = store.upsertProgress(
      { id: 'task', progress: 0.4, sessionId: 'ses_a', origin: null },
      file
    );
    assert.strictEqual(cleared.origin, undefined);
  } finally {
    if (saved === undefined) delete process.env.PROGRESS_ORIGIN_DIR;
    else process.env.PROGRESS_ORIGIN_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a writer with no prompt sidecar records no origin', () => {
  const { dir, file, origins } = temp();
  const saved = process.env.PROGRESS_ORIGIN_DIR;
  process.env.PROGRESS_ORIGIN_DIR = origins;
  const store = require(path.join(ROOT, 'state-store'));

  try {
    const entry = store.upsertProgress(
      { id: 'task', status: 'running', title: 'Task', sessionId: 'ses_b' },
      file
    );
    assert.strictEqual(entry.origin, undefined);
  } finally {
    if (saved === undefined) delete process.env.PROGRESS_ORIGIN_DIR;
    else process.env.PROGRESS_ORIGIN_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
