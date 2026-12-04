'use strict';

const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const INDEX = path.join(__dirname, '..', 'index.js');

/** A throwaway project with a stand-in `bt` that never touches Blender. */
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbm-'));
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.bt'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'bin', 'bt'),
    `#!/usr/bin/env node
const verb = process.argv[2];
if (verb === 'status') {
  console.log('project  ' + __dirname);
  console.log('job      .bt/job.json');
  process.exit(0);
}
console.log('ran ' + verb);
setTimeout(() => { console.log('done ' + verb); process.exit(0); }, 150);
`,
    { mode: 0o755 },
  );
  return dir;
}

function client(project) {
  const child = spawn(process.execPath, [INDEX], {
    env: Object.assign({}, process.env, { BT_PROJECT: project }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error('timeout on ' + method)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const callTool = async (name, args = {}) => {
    const msg = await request('tools/call', { name, arguments: args });
    return msg.result.content[0].text;
  };
  return {
    request,
    callTool,
    async init() {
      await request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    close() {
      child.kill('SIGKILL');
    },
  };
}

test('tools/list exposes the verb and media surface', async () => {
  const c = client(fixture());
  try {
    await c.init();
    const res = await c.request('tools/list', {});
    const names = res.result.tools.map((t) => t.name).sort();
    assert.deepStrictEqual(names, [
      'bt_build', 'bt_clean', 'bt_encode', 'bt_frames', 'bt_job_read',
      'bt_job_write', 'bt_preflight', 'bt_probe', 'bt_render', 'bt_status',
      'bt_stop', 'bt_watch',
    ]);
  } finally {
    c.close();
  }
});

test('bt_status runs the project runner', async () => {
  const c = client(fixture());
  try {
    await c.init();
    const out = await c.callTool('bt_status');
    assert.match(out, /job {6}\.bt\/job\.json/);
  } finally {
    c.close();
  }
});

test('bt_job_write then bt_job_read round-trips the job', async () => {
  const project = fixture();
  const c = client(project);
  try {
    await c.init();
    await c.callTool('bt_job_write', { job: { script: 'render/a.py', frames: [1, 2] } });
    const text = await c.callTool('bt_job_read');
    assert.deepStrictEqual(JSON.parse(text), { script: 'render/a.py', frames: [1, 2] });
    assert.ok(fs.existsSync(path.join(project, '.bt', 'job.json')));
  } finally {
    c.close();
  }
});

test('bt_job_write refuses non-objects', async () => {
  const c = client(fixture());
  try {
    await c.init();
    assert.match(await c.callTool('bt_job_write', { job: '[1,2]' }), /must be a JSON object/);
  } finally {
    c.close();
  }
});

test('bt_build starts detached and bt_watch reports the exit code', async () => {
  const c = client(fixture());
  try {
    await c.init();
    const started = await c.callTool('bt_build');
    const run = started.match(/run (\S+)/)[1];
    assert.match(started, /Next: bt_watch/);
    let out = '';
    for (let i = 0; i < 40; i++) {
      out = await c.callTool('bt_watch', { run });
      if (/FINISHED/.test(out)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(out, /FINISHED {2}exit 0/);
    assert.match(out, /done build/);
  } finally {
    c.close();
  }
});

test('bt_probe refuses paths outside the project without spawning ffprobe', async () => {
  const c = client(fixture());
  try {
    await c.init();
    const out = await c.callTool('bt_probe', { file: '../../etc/passwd' });
    assert.match(out, /escapes the project/);
  } finally {
    c.close();
  }
});

test('bt_frames audits a sequence and reports gaps', async () => {
  const project = fixture();
  fs.mkdirSync(path.join(project, 'frames'));
  for (const f of ['p_0000.png', 'p_0002.png', 'p_0006.png']) {
    fs.writeFileSync(path.join(project, 'frames', f), 'x');
  }
  const c = client(project);
  try {
    await c.init();
    const out = await c.callTool('bt_frames', { dir: 'frames' });
    assert.match(out, /frames {4}3 {2}\(0 … 6\)/);
    assert.match(out, /stride {4}2/);
    assert.match(out, /missing {3}4/);
  } finally {
    c.close();
  }
});

test('bt_encode validates its inputs before running anything', async () => {
  const c = client(fixture());
  try {
    await c.init();
    assert.match(
      await c.callTool('bt_encode', { dir: 'frames', out: 'out/clip.mov' }),
      /out must be a \.mp4 path/,
    );
    assert.match(
      await c.callTool('bt_encode', { dir: 'frames', out: 'out/clip.mp4', crf: 99 }),
      /crf 0-51/,
    );
  } finally {
    c.close();
  }
});
test('shipped guard kills a job that overruns the per-frame cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbm-guard-'));
  fs.mkdirSync(path.join(dir, 'guard'));
  fs.copyFileSync(path.join(__dirname, '..', 'guard', 'guard.py'), path.join(dir, 'guard', 'guard.py'));
  fs.writeFileSync(
    path.join(dir, 'guard', 'guard.toml'),
    [
      '[phases]',
      'phase0 = 0.3',
      '[guard]',
      'overrun_factor = 1.0',
      'startup_s = 1.0',
      'poll_s = 0.05',
      'frames_dir = "frames"',
      'report = "guard_report.json"',
      '',
    ].join('\n'),
  );
  const started = Date.now();
  const res = spawnSync(
    'python3',
    [
      path.join(dir, 'guard', 'guard.py'), '--phase', 'phase0',
      '--config', path.join(dir, 'guard', 'guard.toml'),
      '--frames-dir', path.join(dir, 'frames'),
      '--frames', '1',
      '--', 'node', '-e', 'setTimeout(() => {}, 5000)',
    ],
    { encoding: 'utf8', timeout: 15000 },
  );
  const wall = (Date.now() - started) / 1000;
  assert.strictEqual(res.status, 4, res.stderr);
  assert.match(res.stderr, /no_first_frame/);
  assert.ok(wall < 5, 'guard should stop the job near startup_s, took ' + wall + 's');
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'guard_report.json'), 'utf8'));
  assert.strictEqual(report.verdict, 'no_first_frame');
  assert.strictEqual(report.exit_code, 4);
});
