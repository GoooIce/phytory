import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault } from '../src/credential-vault.mjs';
import { registerWizardSecretIpcHandlers } from '../src/wizard-secret-ipc.mjs';

function makeAesCryptoAdapter() {
  const key = scryptSync('desktop-wizard-test', 'phytory-salt', 32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

test('desktop wizard IPC writes secrets directly to CredentialVault, returns redacted receipts, probes keys live, and gates external URLs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-desktop-wiz-'));
  try {
    const vault = new CredentialVault({
      filePath: join(root, 'secrets.enc'),
      cryptoAdapter: makeAesCryptoAdapter(),
    });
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
      getCredentialVault: () => vault,
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      },
    });

    const writeHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET);
    const probeHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WIZARD_PROBE_KEYS);
    const openUrlHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WIZARD_OPEN_EXTERNAL_URL);
    assert.ok(writeHandler && probeHandler && openUrlHandler);

    // Reject unauthorized sender
    await assert.rejects(
      () => writeHandler({ allowed: false }, { stepId: 's1', key: 'LAB_KEY', value: 'sk-123' }),
      /Unauthorized/i,
    );

    // Direct write to CredentialVault -> redacted receipt only
    const SECRET = 'sk-desktop-ipc-secret-999';
    const receipt = await writeHandler(
      { allowed: true },
      { stepId: 'step-vault', key: 'LAB_VAULT_KEY', value: SECRET },
    );
    assert.equal(receipt.ok, true);
    assert.equal(receipt.configured, true);
    assert.equal(receipt.key, 'LAB_VAULT_KEY');
    assert.equal(receipt.redactedPreview, '••••••••');
    assert.ok(!JSON.stringify(receipt).includes(SECRET));
    assert.equal((await vault.resolve('LAB_VAULT_KEY'))?.value, SECRET);

    // Live probe returns configured booleans with zero plaintext
    const probed = await probeHandler({ allowed: true }, ['LAB_VAULT_KEY', 'UNSET_KEY']);
    assert.equal(probed.keys.LAB_VAULT_KEY.configured, true);
    assert.equal(probed.keys.LAB_VAULT_KEY.source, 'vault');
    assert.equal(probed.keys.UNSET_KEY.configured, false);
    assert.ok(!JSON.stringify(probed).includes(SECRET));

    // External URL validation: allow https, block javascript: and file:
    const okOpen = await openUrlHandler({ allowed: true }, 'https://docs.example.org/tokens');
    assert.equal(okOpen.ok, true);
    assert.deepEqual(openedUrls, ['https://docs.example.org/tokens']);

    const badOpen = await openUrlHandler({ allowed: true }, 'javascript:alert(1)');
    assert.equal(badOpen.ok, false);
    assert.equal(openedUrls.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
