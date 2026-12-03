/**
 * Persistent nudge scopes: session > workspace > global > default on.
 */

'use strict';

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(os.tmpdir(), `progress-nudge-scopes-test-${process.pid}`);
fs.mkdirSync(OUT, { recursive: true });
for (const name of ['state', 'nudge-scopes']) {
  execFileSync(
    path.join(path.dirname(require.resolve('esbuild/package.json')), 'bin', 'esbuild'),
    [
      path.join(ROOT, 'src', `${name}.ts`),
      '--bundle',
      '--format=cjs',
      '--platform=node',
      `--outfile=${path.join(OUT, `${name}.cjs`)}`,
    ],
    { stdio: 'pipe' }
  );
}
const {
  effectiveNudgeScope,
  forgetAllSessionNudgeScopes,
  forgetSessionNudgeScopes,
  nudgeScopesPath,
  nudgesEnabled,
  normalizeNudgeDirectory,
  readNudgeScopePrefs,
  recordSessionDirectory,
  resolveNudgeScope,
  setNudgeScope,
  writeNudgeScopePrefs,
} = require(path.join(OUT, 'nudge-scopes.cjs'));
const { hardDeleteAll, hardDeleteSession } = require(path.join(OUT, 'state.cjs'));

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'progress-nudge-scopes-'));
}

function tempState() {
  return path.join(tempDir(), 'state.json');
}

test('defaults to on when no scope is set', () => {
  const stateFile = tempState();
  const view = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.deepEqual(view, {
    effective: true,
    session: null,
    workspace: null,
    global: true,
    scope: 'default',
  });
  assert.equal(nudgesEnabled('ses_a', undefined, stateFile), true);
  assert.equal(
    nudgeScopesPath(stateFile),
    path.join(path.dirname(stateFile), '.opencode-progress-nudge-scopes.json')
  );
});

test('global off applies everywhere without a narrower override', () => {
  const stateFile = tempState();
  writeNudgeScopePrefs({ global: false }, stateFile);
  const view = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.equal(view.effective, false);
  assert.equal(view.global, false);
  assert.equal(view.scope, 'global');
  assert.equal(nudgesEnabled('ses_a', undefined, stateFile), false);
});

test('workspace on overrides global off', () => {
  const stateFile = tempState();
  const workspace = tempDir();
  writeNudgeScopePrefs(
    {
      global: false,
      workspaces: { [normalizeNudgeDirectory(workspace)]: true },
      sessionDirs: { ses_a: workspace },
    },
    stateFile
  );
  const view = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.equal(view.effective, true);
  assert.equal(view.workspace, true);
  assert.equal(view.scope, 'workspace');
  assert.equal(view.directory, normalizeNudgeDirectory(workspace));

  // A session without a recorded directory still resolves the workspace via
  // the caller-supplied fallback directory.
  const fallback = effectiveNudgeScope('ses_b', workspace, stateFile);
  assert.equal(fallback.effective, true);
  assert.equal(fallback.scope, 'workspace');
});

test('session scope wins over workspace and global', () => {
  const stateFile = tempState();
  const workspace = tempDir();
  writeNudgeScopePrefs(
    {
      global: false,
      workspaces: { [normalizeNudgeDirectory(workspace)]: false },
      sessions: { ses_a: true },
      sessionDirs: { ses_a: workspace },
    },
    stateFile
  );
  const on = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.equal(on.effective, true);
  assert.equal(on.session, true);
  assert.equal(on.scope, 'session');

  writeNudgeScopePrefs(
    { global: true, sessions: { ses_a: false } },
    stateFile
  );
  const off = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.equal(off.effective, false);
  assert.equal(off.session, false);
  assert.equal(off.scope, 'session');
});

test('clearing a scope returns to inherit', () => {
  const stateFile = tempState();
  let view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'session', value: false },
    stateFile
  );
  assert.equal(view.effective, false);
  assert.equal(view.scope, 'session');

  view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'session', value: null },
    stateFile
  );
  assert.equal(view.session, null);
  assert.equal(view.effective, true);
  assert.equal(view.scope, 'default');

  writeNudgeScopePrefs({ global: false }, stateFile);
  view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'session', value: true },
    stateFile
  );
  assert.equal(view.effective, true);
  view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'session', value: null },
    stateFile
  );
  assert.equal(view.effective, false);
  assert.equal(view.scope, 'global');

  // Global null means the default (on), not a stored boolean.
  view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'global', value: false },
    stateFile
  );
  assert.equal(view.effective, false);
  view = setNudgeScope(
    { sessionID: 'ses_a', scope: 'global', value: null },
    stateFile
  );
  assert.equal(view.global, true);
  assert.equal(view.effective, true);
  assert.equal(view.scope, 'default');
  assert.equal(readNudgeScopePrefs(stateFile).global, undefined);
});

test('workspace scope is set for the resolved directory and persists', () => {
  const stateFile = tempState();
  const workspace = tempDir();
  const view = setNudgeScope(
    { sessionID: 'ses_a', directory: workspace, scope: 'workspace', value: false },
    stateFile
  );
  assert.equal(view.workspace, false);
  assert.equal(view.scope, 'workspace');
  assert.equal(view.effective, false);

  // A fresh read from disk sees the same values (no in-memory cache).
  const persisted = readNudgeScopePrefs(stateFile);
  assert.equal(persisted.workspaces[normalizeNudgeDirectory(workspace)], false);
  assert.equal(persisted.sessionDirs.ses_a, normalizeNudgeDirectory(workspace));
  const reread = effectiveNudgeScope('ses_a', undefined, stateFile);
  assert.equal(reread.effective, false);
  assert.equal(reread.scope, 'workspace');
});

test('recordSessionDirectory writes only when the directory changes', () => {
  const stateFile = tempState();
  const first = tempDir();
  const second = tempDir();
  assert.equal(recordSessionDirectory('ses_a', first, stateFile), true);
  assert.equal(readNudgeScopePrefs(stateFile).sessionDirs.ses_a, normalizeNudgeDirectory(first));
  assert.equal(recordSessionDirectory('ses_a', first, stateFile), false);
  assert.equal(recordSessionDirectory('ses_a', second, stateFile), true);
  assert.equal(readNudgeScopePrefs(stateFile).sessionDirs.ses_a, normalizeNudgeDirectory(second));
  assert.equal(recordSessionDirectory('ses_a', '', stateFile), false);
});

test('normalizes trailing slashes so a workspace key is stable', () => {
  const dir = tempDir();
  const withSlash = `${dir}/`;
  assert.equal(normalizeNudgeDirectory(withSlash), normalizeNudgeDirectory(dir));
  assert.equal(normalizeNudgeDirectory('   '), undefined);
  const prefs = {
    workspaces: { [normalizeNudgeDirectory(withSlash)]: false },
  };
  const view = resolveNudgeScope(prefs, 'ses_a', dir);
  assert.equal(view.workspace, false);
});

test('hard delete cleans up that session only; hard delete all clears session scopes', () => {
  const saved = process.env.PROGRESS_STATE_PATH;
  const dir = tempDir();
  const stateFile = path.join(dir, 'state.json');
  process.env.PROGRESS_STATE_PATH = stateFile;
  try {
    const workspace = tempDir();
    writeNudgeScopePrefs(
      {
        global: false,
        workspaces: { [normalizeNudgeDirectory(workspace)]: true },
        sessions: { ses_a: true, ses_b: false },
        sessionDirs: { ses_a: workspace, ses_b: workspace },
      },
      stateFile
    );

    hardDeleteSession('ses_a');
    let prefs = readNudgeScopePrefs(stateFile);
    assert.deepEqual(prefs.sessions, { ses_b: false });
    assert.deepEqual(prefs.sessionDirs, { ses_b: normalizeNudgeDirectory(workspace) });
    assert.equal(prefs.global, false);
    assert.equal(prefs.workspaces[normalizeNudgeDirectory(workspace)], true);

    forgetSessionNudgeScopes('ses_b', stateFile);
    prefs = readNudgeScopePrefs(stateFile);
    assert.equal(prefs.sessions, undefined);
    assert.equal(prefs.sessionDirs, undefined);

    writeNudgeScopePrefs(
      { sessions: { ses_c: true }, sessionDirs: { ses_c: workspace } },
      stateFile
    );
    hardDeleteAll();
    prefs = readNudgeScopePrefs(stateFile);
    assert.equal(prefs.sessions, undefined);
    assert.equal(prefs.sessionDirs, undefined);
  } finally {
    forgetAllSessionNudgeScopes(stateFile);
    if (saved === undefined) delete process.env.PROGRESS_STATE_PATH;
    else process.env.PROGRESS_STATE_PATH = saved;
  }
});