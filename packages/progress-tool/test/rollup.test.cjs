/**
 * Roll-up semantics for the desktop pill: done trees read 100%, while a
 * failed descendant keeps an honest partial bar.
 *
 * tree.ts is TypeScript, so transpile it to CJS with esbuild first (same
 * approach as dismissal.test.cjs). Run via: cd plugin && npm test
 */

'use strict';

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(os.tmpdir(), `progress-rollup-test-${process.pid}`);
fs.mkdirSync(OUT, { recursive: true });
execFileSync(
  path.join(path.dirname(require.resolve('esbuild/package.json')), 'bin', 'esbuild'),
  [path.join(ROOT, 'src', 'tree.ts'), '--bundle', '--format=cjs', `--outfile=${path.join(OUT, 'tree.cjs')}`],
  { stdio: 'pipe' }
);
const { buildTree, compactTreeSuffix, normalizeTreeTheme } = require(path.join(OUT, 'tree.cjs'));

function rootOf(entries) {
  const map = {};
  for (const entry of entries) map[entry.id] = { ...entry };
  const roots = buildTree(map);
  return roots.find((node) => node.id === 'root') ?? roots[0];
}

test('a done tree rolls up to 100% even when stored child progress is partial', () => {
  const root = rootOf([
    { id: 'root', status: 'done', progress: null, title: 'Root', updatedAt: 1000 },
    { id: 'child', status: 'done', progress: 0.4, parentId: 'root', title: 'Child', updatedAt: 900 },
    { id: 'grand', status: 'done', progress: 0.7, parentId: 'child', title: 'Grand', updatedAt: 800 },
  ]);

  assert.equal(root.status, 'done');
  assert.equal(root.progress, 1, 'done root displays a full bar');
  assert.equal(root.children[0].progress, 1, 'done node also displays full');
});

test('an explicit stale parent progress cannot make a done tree read partial', () => {
  const root = rootOf([
    { id: 'root', status: 'done', progress: 0.6, title: 'Root', updatedAt: 1000 },
    { id: 'child', status: 'done', progress: 1, parentId: 'root', title: 'Child', updatedAt: 900 },
  ]);

  assert.equal(root.status, 'done');
  assert.equal(root.progress, 1);
});

test('an errored descendant overrides parent progress with the child mean', () => {
  const root = rootOf([
    // Parent was marked done (store normalizes it to 1) with a failed child.
    { id: 'root', status: 'done', progress: 1, title: 'Root', updatedAt: 1000 },
    { id: 'failed', status: 'error', progress: 0.3, parentId: 'root', title: 'Failed', updatedAt: 900 },
    { id: 'ok', status: 'done', progress: 1, parentId: 'root', title: 'OK', updatedAt: 800 },
  ]);

  assert.equal(root.status, 'error', 'root surfaces the failure');
  assert.equal(root.progress, 0.65, 'mean of child progress, not the forced parent 100%');
});

test('an error grandchild propagates its partial bar through a done child', () => {
  const root = rootOf([
    { id: 'root', status: 'done', progress: 1, title: 'Root', updatedAt: 1000 },
    { id: 'child', status: 'done', progress: 1, parentId: 'root', title: 'Child', updatedAt: 900 },
    { id: 'grand', status: 'error', progress: 0.25, parentId: 'child', title: 'Grand', updatedAt: 800 },
  ]);

  assert.equal(root.status, 'error');
  assert.equal(root.progress, 0.25);
});

test('a pending child keeps a non-active parent pending until real work starts', () => {
  const root = rootOf([
    { id: 'root', status: 'running', progress: 0.2, title: 'Root', updatedAt: 1000 },
    { id: 'queued', status: 'pending', progress: null, parentId: 'root', title: 'Queued', updatedAt: 900 },
    { id: 'finished', status: 'done', progress: 1, parentId: 'root', title: 'Finished', updatedAt: 800 },
  ]);

  assert.equal(root.status, 'pending', 'pending outranks a stale running parent');
});

test('running and waiting children outrank pending', () => {
  const running = rootOf([
    { id: 'root', status: 'done', title: 'Root', updatedAt: 1000 },
    { id: 'queued', status: 'pending', parentId: 'root', title: 'Queued', updatedAt: 900 },
    { id: 'live', status: 'running', parentId: 'root', title: 'Live', updatedAt: 800 },
  ]);
  assert.equal(running.status, 'running');

  const waiting = rootOf([
    { id: 'root', status: 'done', title: 'Root', updatedAt: 1000 },
    { id: 'queued', status: 'pending', parentId: 'root', title: 'Queued', updatedAt: 900 },
    { id: 'blocked', status: 'waiting', parentId: 'root', title: 'Blocked', updatedAt: 800 },
  ]);
  assert.equal(waiting.status, 'waiting');
});

test('a node that failed itself keeps its own progress when children all succeeded', () => {
  const root = rootOf([
    // The error belongs to root, not a descendant: no child-mean override.
    { id: 'root', status: 'error', progress: 0.3, title: 'Root', updatedAt: 1000 },
    { id: 'child', status: 'done', progress: 1, parentId: 'root', title: 'Child', updatedAt: 900 },
  ]);

  assert.equal(root.status, 'error');
  assert.equal(root.progress, 0.3, 'own failure progress is preserved');
});

test('treeTheme normalizes to default unless exactly compact', () => {
  assert.equal(normalizeTreeTheme('compact'), 'compact');
  assert.equal(normalizeTreeTheme('ultra-compact'), 'ultra-compact');
  assert.equal(normalizeTreeTheme('default'), 'default');
  assert.equal(normalizeTreeTheme('COMPACT'), 'ultra-compact');
  assert.equal(normalizeTreeTheme('nope'), 'ultra-compact');
  assert.equal(normalizeTreeTheme(undefined), 'ultra-compact');
  assert.equal(normalizeTreeTheme(true), 'ultra-compact');
});

test('compact tree suffix renders pct, hidden count, both, or nothing', () => {
  assert.equal(compactTreeSuffix(0.4, 0), '40%');
  assert.equal(compactTreeSuffix(0.4, 3), '40% · & 3 more');
  assert.equal(compactTreeSuffix(undefined, 2), '& 2 more');
  assert.equal(compactTreeSuffix(null, 1), '& 1 more');
  assert.equal(compactTreeSuffix(undefined, 0), '');
  assert.equal(compactTreeSuffix(null), '');
  // Whole-number rounding matches the default progress label.
  assert.equal(compactTreeSuffix(1), '100%');
  assert.equal(compactTreeSuffix(0), '0%');
});
