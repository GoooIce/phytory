import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_EXTERNAL_SET_STATE_CALLS, scanGraphWriteSeam } from './check_graph_write_seam.mjs';

function withTempRepo(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'phytory-seam-check-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('passes when external setState stays within non-graph ceiling and coordinator owns projection-refresh', () => {
  withTempRepo(
    {
      'workbench/src/store.ts': 'useWorkbench.setState({ nodes: [], edges: [] });',
      'workbench/src/App.tsx': 'useWorkbench.setState({ theme: "light" });\nuseWorkbench.setState({ saveError: null });',
      'workbench/src/lib/workspace-binding-coordinator.ts': "store.getState().transactGraph('projection-refresh', {}, () => null);",
      'workbench/src/lib/some.test.ts': 'useWorkbench.setState({ nodes: [] }); applyPhytorySnapshot(null);',
      'workbench/src/lib/test-adapters.ts': 'useWorkbench.setState(partial);',
    },
    (root) => {
      const report = scanGraphWriteSeam(root);
      assert.equal(report.ok, true);
      assert.equal(report.directGraphWrites.length, 0);
      assert.equal(report.externalSetStateCalls.length, 2);
      assert.equal(report.maxExternalSetState, MAX_EXTERNAL_SET_STATE_CALLS);
    },
  );
});

test('fails on direct external nodes or edges write via useWorkbench.setState', () => {
  withTempRepo(
    {
      'workbench/src/canvas/EvilCard.tsx': 'export function f() { useWorkbench.setState((s) => ({ nodes: [...s.nodes], dirty: true })); }',
    },
    (root) => {
      const report = scanGraphWriteSeam(root);
      assert.equal(report.ok, false);
      assert.equal(report.directGraphWrites.length, 1);
      assert.match(report.violations[0], /direct graph write/);
    },
  );
});

test('fails when external non-test useWorkbench.setState exceeds ratcheted ceiling', () => {
  withTempRepo(
    {
      'workbench/src/App.tsx': 'useWorkbench.setState({ theme: "a" });\nuseWorkbench.setState({ saveError: null });',
      'workbench/src/canvas/Extra.tsx': 'useWorkbench.setState({ locale: "en" });',
    },
    (root) => {
      const report = scanGraphWriteSeam(root);
      assert.equal(report.ok, false);
      assert.equal(report.externalSetStateCalls.length, 3);
      assert.ok(report.violations.some((v) => v.includes('ceiling exceeded')));
    },
  );
});

test('fails on applyPhytorySnapshot, unauthorized projection-refresh, or legacy private lock helpers', () => {
  withTempRepo(
    {
      'workbench/src/canvas/Panel.tsx': [
        'function isWritableProjectCanvas() { return true; }',
        'useWorkbench.getState().applyPhytorySnapshot(null);',
        "useWorkbench.getState().transactGraph('projection-refresh', {}, () => null);",
      ].join('\n'),
    },
    (root) => {
      const report = scanGraphWriteSeam(root);
      assert.equal(report.ok, false);
      assert.equal(report.legacyLockHelpers.length, 1);
      assert.equal(report.forbiddenApplySnapshots.length, 1);
      assert.equal(report.unauthorizedProjectionRefreshes.length, 1);
    },
  );
});

test('ignores comment mentions of legacy helpers or setState', () => {
  withTempRepo(
    {
      'workbench/src/canvas/DocOnly.tsx': [
        '// Replaced function writableCanvas() and useWorkbench.setState({ nodes: [] })',
        '/* Do not call applyPhytorySnapshot here */',
        'export const ok = true;',
      ].join('\n'),
    },
    (root) => {
      const report = scanGraphWriteSeam(root);
      assert.equal(report.ok, true);
    },
  );
});
