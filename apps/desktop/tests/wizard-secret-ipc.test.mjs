import assert from 'node:assert/strict';
import test from 'node:test';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { registerWizardSecretIpcHandlers } from '../src/wizard-secret-ipc.mjs';

test('desktop wizard IPC only registers external URL handler gated to http/https and omits retired secret/probe IPCs', async () => {
  const handlers = new Map();
  const openedUrls = [];
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  };

  registerWizardSecretIpcHandlers({
    ipcMain: fakeIpcMain,
    isAllowedSender: (event) => event?.allowed === true,
    openExternalUrl: async (url) => {
      openedUrls.push(url);
    },
  });

  assert.deepEqual([...handlers.keys()], [DESKTOP_PRELOAD_CHANNELS.WIZARD_OPEN_EXTERNAL_URL]);
  assert.equal(handlers.has('phytory:wizard:write-secret'), false);
  assert.equal(handlers.has('phytory:wizard:probe-keys'), false);

  const openUrlHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WIZARD_OPEN_EXTERNAL_URL);
  assert.ok(openUrlHandler);

  // Reject unauthorized sender
  await assert.rejects(
    () => openUrlHandler({ allowed: false }, 'https://docs.example.org/tokens'),
    /Unauthorized/i,
  );

  // External URL validation: allow http/https, block javascript: and file:
  const okHttps = await openUrlHandler({ allowed: true }, 'https://docs.example.org/tokens');
  assert.equal(okHttps.ok, true);
  const okHttp = await openUrlHandler({ allowed: true }, 'http://localhost:8080/setup');
  assert.equal(okHttp.ok, true);
  assert.deepEqual(openedUrls, ['https://docs.example.org/tokens', 'http://localhost:8080/setup']);

  for (const blocked of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi']) {
    const res = await openUrlHandler({ allowed: true }, blocked);
    assert.equal(res.ok, false);
  }
  assert.equal(openedUrls.length, 2);
});
