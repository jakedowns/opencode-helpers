'use strict';

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(os.tmpdir(), `progress-nudge-log-test-${process.pid}`);
fs.mkdirSync(OUT, { recursive: true });
process.env.NUDGE_LOG = path.join(OUT, 'events.log');
execFileSync(
  require.resolve('esbuild/bin/esbuild'),
  [
    path.join(ROOT, 'src', 'log.ts'),
    '--bundle',
    '--format=cjs',
    '--platform=node',
    `--outfile=${path.join(OUT, 'log.cjs')}`,
  ],
  { stdio: 'pipe' }
);
const { logNudge, readNudgeTail } = require(path.join(OUT, 'log.cjs'));

test('tail filters by session, newest first, and summarizes gate results', () => {
  logNudge({ event: 'nudge', sessionID: 's1', producer: 'say', delivery: 'context' });
  logNudge({ event: 'nudge', sessionID: 's1', producer: 'say', reason: 'grace' });
  logNudge({ event: 'nudge', sessionID: 's2', producer: 'progress.tree', delivery: 'context' });
  logNudge({ event: 'nudge-touch', sessionID: 's1', producer: 'progress' });

  const tail = readNudgeTail('s1', 10);
  assert.deepEqual(
    tail.events.map((event) => event.event),
    ['nudge-touch', 'nudge', 'nudge']
  );
  assert.equal(tail.counts.nudge, 2);
  assert.deepEqual(tail.health.sources.say, {
    attempts: 2,
    applied: 1,
    suppressed: { grace: 1 },
  });
  assert.equal(tail.health.compliance.samples, 1);
});
