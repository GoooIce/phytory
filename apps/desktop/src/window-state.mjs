/**
 * Single main window geometry persistence (ADR 0040):
 * defaults to 1440x900 clamped to screen workArea, min 1024x680.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DESKTOP_DATA_SCHEMA_VERSION } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { atomicWriteJsonFile } from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

export const DEFAULT_WINDOW_BOUNDS = Object.freeze({ width: 1440, height: 900 });
export const MIN_WINDOW_BOUNDS = Object.freeze({ width: 1024, height: 680 });

export function clampWindowBounds(bounds, workArea) {
  const area = workArea && typeof workArea === 'object'
    ? {
        x: Number.isFinite(workArea.x) ? workArea.x : 0,
        y: Number.isFinite(workArea.y) ? workArea.y : 0,
        width: Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : 1920,
        height: Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : 1080,
      }
    : { x: 0, y: 0, width: 1920, height: 1080 };

  const rawWidth = Number.isFinite(bounds?.width) ? bounds.width : DEFAULT_WINDOW_BOUNDS.width;
  const rawHeight = Number.isFinite(bounds?.height) ? bounds.height : DEFAULT_WINDOW_BOUNDS.height;

  const width = Math.min(area.width, Math.max(Math.min(MIN_WINDOW_BOUNDS.width, area.width), Math.round(rawWidth)));
  const height = Math.min(area.height, Math.max(Math.min(MIN_WINDOW_BOUNDS.height, area.height), Math.round(rawHeight)));

  let x = Number.isFinite(bounds?.x) ? Math.round(bounds.x) : Math.round(area.x + (area.width - width) / 2);
  let y = Number.isFinite(bounds?.y) ? Math.round(bounds.y) : Math.round(area.y + (area.height - height) / 2);

  x = Math.max(area.x, Math.min(x, area.x + area.width - width));
  y = Math.max(area.y, Math.min(y, area.y + area.height - height));

  return {
    x,
    y,
    width,
    height,
    isMaximized: Boolean(bounds?.isMaximized),
  };
}

export async function loadWindowState(filePath, workArea) {
  if (!filePath || !existsSync(filePath)) {
    return clampWindowBounds(DEFAULT_WINDOW_BOUNDS, workArea);
  }
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    return clampWindowBounds(parsed, workArea);
  } catch {
    return clampWindowBounds(DEFAULT_WINDOW_BOUNDS, workArea);
  }
}

export async function saveWindowState(filePath, state) {
  if (!filePath) return;
  const payload = {
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    isMaximized: Boolean(state.isMaximized),
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJsonFile({ filePath, value: payload, mode: 0o600, dirMode: 0o700 });
}
