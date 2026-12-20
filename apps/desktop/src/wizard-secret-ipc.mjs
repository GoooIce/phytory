/**
 * Desktop Main IPC handler for `/wizard` external documentation links (ADR-0005 / ADR-0042).
 *
 * Secret writes and key probes now run natively in the `dsh` host through `ctx.credentials`
 * (`@deepseek-ai/dsh-credentials-local`, `<dsh-home>/.credentials.yaml` `0o600`).
 * This handler gates external wizard documentation links strictly to `http://` / `https://`.
 */
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { isValidWizardExternalUrl } from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';

export function registerWizardSecretIpcHandlers({
  ipcMain,
  isAllowedSender,
  openExternalUrl,
}) {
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
