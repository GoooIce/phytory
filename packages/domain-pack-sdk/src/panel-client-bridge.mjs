/**
 * Node ESM wrapper and offline asset reader for the classic browser
 * Isolated-Panel Client Bridge (`panel-client-bridge.js`, ADR-0024).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import './panel-client-bridge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const PANEL_CLIENT_BRIDGE_ASSET_FILENAME = 'phytory-panel-bridge.js';
export const PANEL_CLIENT_BRIDGE_SOURCE_PATH = join(__dirname, 'panel-client-bridge.js');

export function readPanelClientBridgeBuffer() {
  return readFileSync(PANEL_CLIENT_BRIDGE_SOURCE_PATH);
}

const bridgeApi = globalThis.PhytoryPanelBridge;

export const {
  WORKBENCH_THEMES,
  DEFAULT_WORKBENCH_THEME,
  ISOLATED_PANEL_RETURN_EVENTS,
  normalizeWorkbenchTheme,
  normalizeAssetBases,
  isSafeRelativeAssetPath,
  resolveConfinedAssetUrl,
  isEditableOrDialogTarget,
  createPanelClientBridge,
} = bridgeApi;

export default bridgeApi;
