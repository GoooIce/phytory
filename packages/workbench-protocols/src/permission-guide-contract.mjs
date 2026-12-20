/**
 * macOS System Settings Floating Drag-to-Authorize Guide Contract.
 *
 * Pure isomorphic ESM module defining:
 * - Isolated overlay IPC channels strictly disjoint from main-window preload channels
 * - Request normalization for `PERMISSIONS_OPEN_SYSTEM_SETTINGS` (backwards-compatible with string target)
 * - Outer `.app` bundle resolution from macOS `process.execPath`
 * - Multi-display placement adjacent to macOS System Settings (`right -> left -> bottom -> top -> fallback`)
 */

export const PERMISSION_GUIDE_URL = 'phytory-app://shell/permission-guide.html';
export const PERMISSION_GUIDE_PATHNAME = '/permission-guide.html';

/**
 * Isolated Permission Guide overlay BrowserWindow IPC channels.
 * Never merged into main-window `DESKTOP_PRELOAD_CHANNELS` and never paired with `preload.cjs`.
 */
export const PERMISSION_GUIDE_OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:permission-guide-overlay:state',
  READY: 'phytory:permission-guide-overlay:ready',
  START_DRAG: 'phytory:permission-guide-overlay:start-drag',
  REVEAL_IN_FINDER: 'phytory:permission-guide-overlay:reveal-in-finder',
  FOCUS_MAIN: 'phytory:permission-guide-overlay:focus-main',
  CLOSE: 'phytory:permission-guide-overlay:close',
});

export const PERMISSION_GUIDE_TARGETS = Object.freeze(['accessibility', 'screen']);
export const PERMISSION_GUIDE_PLACEMENTS = Object.freeze(['right', 'left', 'bottom', 'top', 'fallback']);
export const PERMISSION_GUIDE_THEMES = Object.freeze([
  'archival-light',
  'precision-dark',
  'command-dark',
]);

export const PERMISSION_GUIDE_DEFAULT_WIDTH = 286;
export const PERMISSION_GUIDE_DEFAULT_HEIGHT = 308;
export const PERMISSION_GUIDE_EDGE_GAP = 10;
export const PERMISSION_GUIDE_WORKAREA_INSET = 12;

const GUIDE_TARGET_SET = new Set(PERMISSION_GUIDE_TARGETS);
const GUIDE_PLACEMENT_SET = new Set(PERMISSION_GUIDE_PLACEMENTS);
const GUIDE_THEME_SET = new Set(PERMISSION_GUIDE_THEMES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function normalizeRect(raw) {
  if (!isPlainObject(raw)) return null;
  const x = isFiniteNumber(raw.x) ? raw.x : isFiniteNumber(raw.X) ? raw.X : null;
  const y = isFiniteNumber(raw.y) ? raw.y : isFiniteNumber(raw.Y) ? raw.Y : null;
  const width = isFiniteNumber(raw.width) ? raw.width : isFiniteNumber(raw.Width) ? raw.Width : null;
  const height = isFiniteNumber(raw.height) ? raw.height : isFiniteNumber(raw.Height) ? raw.Height : null;
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
    return null;
  }
  return { x, y, width, height };
}

function intersectionArea(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

function rectContains(outer, inner) {
  return (
    inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
  );
}

export function isPermissionGuideTarget(value) {
  return typeof value === 'string' && GUIDE_TARGET_SET.has(value);
}

export function normalizePermissionGuideTheme(raw) {
  if (typeof raw === 'string' && GUIDE_THEME_SET.has(raw.trim())) {
    return raw.trim();
  }
  return 'archival-light';
}

export function normalizePermissionGuideLocale(raw) {
  return raw === 'en' ? 'en' : 'zh';
}

export function normalizePermissionGuidePlacement(raw) {
  if (typeof raw === 'string' && GUIDE_PLACEMENT_SET.has(raw.trim())) {
    return raw.trim();
  }
  return 'fallback';
}

/**
 * Normalize arguments passed to `PERMISSIONS_OPEN_SYSTEM_SETTINGS`.
 * Accepts either `(target, options?)` or `({ target, locale?, theme?, showDragGuide? })`.
 */
export function normalizePermissionSettingsOpenRequest(rawTarget, rawOptions) {
  let target = null;
  let options = null;

  if (typeof rawTarget === 'string') {
    target = rawTarget;
    options = isPlainObject(rawOptions) ? rawOptions : null;
  } else if (isPlainObject(rawTarget)) {
    target = typeof rawTarget.target === 'string' ? rawTarget.target : null;
    options = rawTarget;
  }

  if (typeof target !== 'string' || !target) return null;

  const locale = options?.locale === 'en' || options?.locale === 'zh' ? options.locale : null;
  const theme = typeof options?.theme === 'string' && GUIDE_THEME_SET.has(options.theme.trim())
    ? options.theme.trim()
    : null;
  const showDragGuide = options?.showDragGuide !== false;

  return Object.freeze({
    target,
    locale,
    theme,
    showDragGuide,
  });
}

/**
 * Extract the outermost macOS `.app` bundle path from an executable path
 * (e.g. `/Applications/Phytory.app/Contents/MacOS/Phytory` -> `/Applications/Phytory.app`).
 * Returns `null` when the path does not reside inside a macOS `.app` bundle.
 */
export function resolveMacAppBundlePath(execPath) {
  if (typeof execPath !== 'string') return null;
  const trimmed = execPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\n') || trimmed.includes('\r')) {
    return null;
  }
  const normalized = trimmed.replace(/\/+$/, '');
  const match = /^(\/.+?\.app)(?:\/Contents(?:\/.*)?$|$)/i.exec(normalized);
  if (!match) return null;
  return match[1];
}

/**
 * Pick the display best containing `settingsBounds` (largest overlap, falling back to primary)
 * and place the drag-guide card directly beside the System Settings window.
 *
 * Placement preference order: `right -> left -> bottom -> top -> fallback` (all clamped to workArea).
 */
export function computePermissionGuideBounds({
  settingsBounds = null,
  displays = [],
  panelSize = {},
  gap = PERMISSION_GUIDE_EDGE_GAP,
  inset = PERMISSION_GUIDE_WORKAREA_INSET,
} = {}) {
  const normalizedSettings = normalizeRect(settingsBounds);
  const validDisplays = Array.isArray(displays)
    ? displays
      .map((d) => {
        const bounds = normalizeRect(d?.bounds) ?? normalizeRect(d?.workArea);
        const workArea = normalizeRect(d?.workArea) ?? bounds;
        if (!bounds || !workArea) return null;
        return {
          bounds,
          workArea,
          primary: Boolean(d?.primary),
        };
      })
      .filter(Boolean)
    : [];

  const fallbackDisplay = {
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 875 },
    primary: true,
  };

  let targetDisplay = validDisplays.find((d) => d.primary) ?? validDisplays[0] ?? fallbackDisplay;
  if (normalizedSettings && validDisplays.length > 0) {
    let bestOverlap = -1;
    for (const candidate of validDisplays) {
      const area = intersectionArea(candidate.bounds, normalizedSettings);
      if (area > bestOverlap) {
        bestOverlap = area;
        targetDisplay = candidate;
      }
    }
  }

  const wa = targetDisplay.workArea;
  const safeInset = isFiniteNumber(inset) && inset >= 0 ? inset : PERMISSION_GUIDE_WORKAREA_INSET;
  const safeGap = isFiniteNumber(gap) && gap >= 0 ? gap : PERMISSION_GUIDE_EDGE_GAP;

  const available = {
    x: wa.x + safeInset,
    y: wa.y + safeInset,
    width: Math.max(1, wa.width - safeInset * 2),
    height: Math.max(1, wa.height - safeInset * 2),
  };

  const requestedWidth = isFiniteNumber(panelSize?.width) && panelSize.width > 0
    ? panelSize.width
    : PERMISSION_GUIDE_DEFAULT_WIDTH;
  const requestedHeight = isFiniteNumber(panelSize?.height) && panelSize.height > 0
    ? panelSize.height
    : PERMISSION_GUIDE_DEFAULT_HEIGHT;

  const width = Math.round(Math.min(requestedWidth, available.width));
  const height = Math.round(Math.min(requestedHeight, available.height));
  const maxX = available.x + available.width - width;
  const maxY = available.y + available.height - height;

  if (!normalizedSettings) {
    const x = Math.round(clamp(maxX - 24, available.x, maxX));
    const y = Math.round(clamp(available.y + Math.round((available.height - height) * 0.28), available.y, maxY));
    return Object.freeze({ x, y, width, height, placement: 'fallback' });
  }

  const yAligned = Math.round(
    clamp(
      normalizedSettings.y + Math.round(Math.max(0, (normalizedSettings.height - height) * 0.28)),
      available.y,
      maxY,
    ),
  );
  const xCentered = Math.round(
    clamp(
      normalizedSettings.x + Math.round((normalizedSettings.width - width) / 2),
      available.x,
      maxX,
    ),
  );

  const candidates = [
    {
      placement: 'right',
      rect: { x: Math.round(normalizedSettings.x + normalizedSettings.width + safeGap), y: yAligned, width, height },
    },
    {
      placement: 'left',
      rect: { x: Math.round(normalizedSettings.x - safeGap - width), y: yAligned, width, height },
    },
    {
      placement: 'bottom',
      rect: { x: xCentered, y: Math.round(normalizedSettings.y + normalizedSettings.height + safeGap), width, height },
    },
    {
      placement: 'top',
      rect: { x: xCentered, y: Math.round(normalizedSettings.y - safeGap - height), width, height },
    },
  ];

  for (const candidate of candidates) {
    if (rectContains(available, candidate.rect)) {
      return Object.freeze({
        x: candidate.rect.x,
        y: candidate.rect.y,
        width,
        height,
        placement: candidate.placement,
      });
    }
  }

  return Object.freeze({
    x: Math.round(clamp(maxX, available.x, maxX)),
    y: yAligned,
    width,
    height,
    placement: 'fallback',
  });
}

export function createPermissionGuideState(raw = {}) {
  const input = isPlainObject(raw) ? raw : {};
  const target = isPermissionGuideTarget(input.target) ? input.target : 'accessibility';
  const locale = normalizePermissionGuideLocale(input.locale);
  const theme = normalizePermissionGuideTheme(input.theme);
  const placement = normalizePermissionGuidePlacement(input.placement);
  const rawName = typeof input.appName === 'string' ? input.appName.replace(/[\0\r\n\t]+/g, ' ').trim().slice(0, 120) : '';
  const appName = rawName || 'Phytory.app';
  const draggable = Boolean(input.draggable);
  const granted = Boolean(input.granted);
  const showRevealInFinder = input.showRevealInFinder !== false && draggable;

  return Object.freeze({
    target,
    locale,
    theme,
    placement,
    appName,
    draggable,
    granted,
    showRevealInFinder,
  });
}
