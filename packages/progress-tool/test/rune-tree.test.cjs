'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// The package is "type": "module" for the Electron half, while Rune loads the
// rune/*.js files as CommonJS. Copy the module to a .cjs file so Node reads it
// the same way the host does.
const source = path.join(__dirname, '..', 'rune', 'tree.js');
const target = path.join(os.tmpdir(), `progress-rune-tree-${process.pid}.cjs`);
fs.copyFileSync(source, target);
const tree = require(target);

test.after(() => {
  try {
    fs.unlinkSync(target);
  } catch {
    // Best-effort cleanup.
  }
});

/** @param {string} key @param {string} status @param {any[]} [children] */
function node(key, status, children = []) {
  return { key, id: key, status, title: key, children, progress: null };
}

test('settled requires the whole branch to be terminal', () => {
  assert.equal(tree.settled(node('a', 'done')), true);
  assert.equal(tree.settled(node('a', 'error')), true);
  assert.equal(tree.settled(node('a', 'running')), false);
  assert.equal(tree.settled(node('a', 'waiting')), false);
  assert.equal(tree.settled(node('a', 'pending')), false);
  assert.equal(tree.settled(node('a', 'done', [node('b', 'done')])), true);
  assert.equal(tree.settled(node('a', 'done', [node('b', 'running')])), false);
  assert.equal(
    tree.settled(node('a', 'error', [node('b', 'done', [node('c', 'error')])])),
    true
  );
});

test('rows accepts a fold predicate as well as a key Set', () => {
  const roots = [
    node('a', 'done', [node('b', 'done', [node('c', 'done')])]),
    node('d', 'running'),
  ];

  assert.deepEqual(
    tree.rows(roots, null).map((row) => row.node.key),
    ['a', 'b', 'c', 'd']
  );
  assert.deepEqual(
    tree.rows(roots, new Set(['a'])).map((row) => row.node.key),
    ['a', 'd']
  );
  assert.deepEqual(
    tree.rows(roots, (item) => item.key === 'b').map((row) => row.node.key),
    ['a', 'b', 'd']
  );
  assert.deepEqual(
    tree.rows(roots, (item) => tree.settled(item)).map((row) => row.node.key),
    ['a', 'd']
  );
});
