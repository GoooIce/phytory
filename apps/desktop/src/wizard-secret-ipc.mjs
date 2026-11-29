/**
 * Desktop Main IPC handlers for `/wizard` Host-Only Secret Handling (ADR-0005, Ticket #47).
 *
 * Guarantees:
 * - Writes wizard secrets directly into OS-backed `CredentialVault` without echoing plaintext
 * - Probes key existence live via `toSafeCredentialInfo` (zero plaintext)
 * - Gates external wizard documentation links to `http://` / `https://` only
 */
import {
  DESKTOP_PRELOAD_CHANNELS,
  toSafeCredentialInfo,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  WIZARD_ENV_KEY_RE,
  buildRedactedWizardReceipt,
  isValidWizardExternalUrl,
} from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import { CredentialVaultUnavailableError } from './credential-vault.mjs';

export function registerWizardSecretIpcHandlers({
  ipcMain,
  isAllowedSender,
  getCredentialVault,
  openExternalUrl,
}) {
  ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET, async (event, payload) => {
    if (!isAllowedSender(event)) throw new Error('Unauthorized IPC sender');
    const vault = getCredentialVault();
    if (!vault) throw new CredentialVaultUnavailableError();

    const stepId = typeof payload?.stepId === 'string' ? payload.stepId.trim() : '';
    const key = typeof payload?.key === 'string' ? payload.key.trim() : '';
    const value = typeof payload?.value === 'string' ? payload.value : '';
    if (!WIZARD_ENV_KEY_RE.test(key)) {
      throw new TypeError(`Invalid wizard credential key "${key}"`);
    }
    if (!value) {
      throw new TypeError('Wizard secret value must be a non-empty string');
    }

    await vault.set(key, value);
    const safeInfo = toSafeCredentialInfo(await vault.describe(key));
    return buildRedactedWizardReceipt({
      ok: true,
      stepId,
      key,
      target: 'credential-vault',
      configured: safeInfo.configured,
    });
  });

  ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.WIZARD_PROBE_KEYS, async (event, rawKeys) => {
    if (!isAllowedSender(event)) throw new Error('Unauthorized IPC sender');
    const vault = getCredentialVault();
    if (!vault) throw new CredentialVaultUnavailableError();

    const list = Array.isArray(rawKeys) ? rawKeys : [];
    const keys = {};
    for (const rawKey of list) {
      if (typeof rawKey !== 'string' || !WIZARD_ENV_KEY_RE.test(rawKey.trim())) continue;
      const key = rawKey.trim();
      keys[key] = toSafeCredentialInfo(await vault.describe(key));
    }
    return { keys };
  });

  ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.WIZARD_OPEN_EXTERNAL_URL, async (event, rawUrl) => {
    if (!isAllowedSender(event)) throw new Error('Unauthorized IPC sender');
    if (!isValidWizardExternalUrl(rawUrl)) {
      return { ok: false, error: '仅允许打开 http:// 或 https:// 外部链接' };
    }
    const cleanUrl = rawUrl.trim();
    await openExternalUrl(cleanUrl);
    return { ok: true, url: cleanUrl };
  });
}
