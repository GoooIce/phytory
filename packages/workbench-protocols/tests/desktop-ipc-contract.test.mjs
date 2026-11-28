import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_SCHEME,
  DESKTOP_BUNDLE_ID,
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  isValidActiveTaskSummary,
  isValidHostToMainMessage,
  isValidMainToHostMessage,
  toSafeCredentialInfo,
} from '../src/desktop-ipc-contract.mjs';

test('locks ADR 0039-0043 desktop identity and contract constants', () => {
  assert.equal(DESKTOP_HOST_CONTRACT_VERSION, '1.0.0');
  assert.equal(DESKTOP_PYTHON_MINOR, '3.13');
  assert.equal(DESKTOP_APP_NAME, 'Phytory');
  assert.equal(DESKTOP_BUNDLE_ID, 'org.phytory.desktop');
  assert.equal(DESKTOP_APP_SCHEME, 'phytory-app');
  assert.equal(DESKTOP_APP_ORIGIN, 'phytory-app://app');
  assert.equal(DESKTOP_SHELL_ORIGIN, 'phytory-app://shell');
  assert.equal(DESKTOP_DATA_SCHEMA_VERSION, 1);
  assert.ok(DESKTOP_PRELOAD_CHANNELS.UPDATER_REQUEST_INSTALL);
  assert.ok(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_IMPORT);
  assert.ok(DESKTOP_PRELOAD_CHANNELS.DRAFTS_FLUSH_REQUEST);
});

test('validates shared Main <-> Host IPC messages cleanly', () => {
  assert.equal(isValidMainToHostMessage({ type: 'update-tasks', requestId: 1, action: 'lock' }), true);
  assert.equal(isValidMainToHostMessage({ type: 'update-tasks', requestId: 1, action: 'bogus' }), false);
  assert.equal(
    isValidMainToHostMessage({
      type: 'sidecar-endpoint-update',
      requestId: 2,
      packId: 'smoke-fixture-pack',
      baseUrl: 'http://127.0.0.1:41234',
      status: 'ready',
    }),
    true,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'update-tasks',
      requestId: 1,
      action: 'lock',
      locked: true,
      active: true,
      tasks: [{ id: 't1', kind: 'research_turn', label: 'turn 1', status: 'awaiting_approval' }],
    }),
    true,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'update-task-event',
      taskId: 't1',
      kind: 'python_tool',
      label: 'stat_charts',
      event: 'completed',
    }),
    true,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'credentials-rpc',
      requestId: 7,
      op: 'resolve',
      ref: 'DEEPSEEK_API_KEY',
    }),
    true,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: 'x', kind: 'unknown', label: 'bad', status: 'running' }),
    false,
  );
});

test('toSafeCredentialInfo strips plaintext values and returns minimal metadata', () => {
  assert.deepEqual(
    toSafeCredentialInfo({ configured: true, source: 'vault', writable: true, value: 'sk-secret' }),
    { configured: true, source: 'vault', writable: true },
  );
  assert.deepEqual(toSafeCredentialInfo({ configured: false, writable: true, source: '' }), {
    configured: false,
    writable: true,
  });
});
