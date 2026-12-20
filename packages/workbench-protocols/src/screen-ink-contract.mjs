/**
 * Cross-platform Bidirectional Screen Ink Overlay Contract (ADR-0040 §4 / ADR-0031 / ADR-0041).
 *
 * Pure isomorphic ESM module defining:
 * - Isolated overlay IPC channels (strictly disjoint from main window credential/wizard channels)
 * - Multi-monitor & HiDPI coordinate mapping and boundary clamping (darwin-arm64 & win32-x64 parity)
 * - Five declarative Model -> User annotation primitives (`highlight_box`, `circle`, `arrow`,
 *   `spotlight_dim`, `short_label`) and User -> Model draw tools (`pen`, `rect`, `arrow`)
 * - ADR-0031 zero-conflict Screen Ink shortcut validation (forbidding bare Esc, single keys,
 *   macOS Option/Alt+D, OS/IME switches, and reserved workbench accelerators)
 * - Three workbench theme semantic palettes (zero purple/neon hex) and deterministic snapshot
 *   attachment filename / provenance marker codecs for Tool-Read Receipts
 */

export const SCREEN_INK_API_BASE_PATH = '/thoughtdag/api/screen-ink';
export const SCREEN_INK_ANNOTATE_TOOL_NAME = 'screen_ink_annotate';
export const SCREEN_INK_CLEAR_TOOL_NAME = 'screen_ink_clear';
export const SCREEN_INK_ATTACHMENT_KIND = 'screen-ink-snapshot';
export const SCREEN_INK_OVERLAY_URL = 'phytory-app://shell/screen-ink.html';

export const SCREEN_INK_PRIMITIVE_KINDS = Object.freeze([
  'highlight_box',
  'circle',
  'arrow',
  'spotlight_dim',
  'short_label',
]);

export const SCREEN_INK_DRAW_TOOLS = Object.freeze(['pen', 'rect', 'arrow']);
export const SCREEN_INK_SEMANTIC_COLORS = Object.freeze(['accent', 'warn', 'danger', 'info', 'ok']);
export const SCREEN_INK_THEMES = Object.freeze(['archival-light', 'precision-dark', 'command-dark']);

export const SCREEN_INK_DEFAULT_TTL_MS = 15_000;
export const SCREEN_INK_MIN_TTL_MS = 1_000;
export const SCREEN_INK_MAX_TTL_MS = 120_000;
export const SCREEN_INK_MAX_PRIMITIVES = 32;
export const SCREEN_INK_MAX_STROKES = 64;
export const SCREEN_INK_MAX_POINTS_PER_STROKE = 2048;
export const SCREEN_INK_MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

/**
 * Isolated Screen Ink overlay BrowserWindow IPC channels.
 * Never merged into main-window `DESKTOP_PRELOAD_CHANNELS` and never paired with `preload.cjs`.
 */
export const SCREEN_INK_OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:screen-ink-overlay:state',
  READY: 'phytory:screen-ink-overlay:ready',
  CANCEL: 'phytory:screen-ink-overlay:cancel',
  SUBMIT: 'phytory:screen-ink-overlay:submit',
});

/**
 * Semantic palettes aligned to the three Phytory Workbench Themes (.stitch/DESIGN.md).
 * Strictly excludes banned purple/indigo/violet/neon hues.
 */
export const SCREEN_INK_THEME_PALETTES = Object.freeze({
  'archival-light': Object.freeze({
    accent: '#1f6f54',
    warn: '#b4691e',
    danger: '#c23a3a',
    info: '#0369a1',
    ok: '#1f7a56',
    toolbarBg: 'rgba(252, 251, 248, 0.96)',
    toolbarInk: '#18181b',
    toolbarMuted: '#52525b',
    toolbarBorder: '#d6d3cb',
    toolbarActiveBg: '#e4f2ec',
    toolbarActiveInk: '#15543e',
    badgeBg: 'rgba(24, 24, 27, 0.90)',
    badgeInk: '#fafaf9',
    scrim: 'rgba(24, 24, 27, 0.42)',
  }),
  'precision-dark': Object.freeze({
    accent: '#22c58b',
    warn: '#e5a93c',
    danger: '#ef6b6b',
    info: '#38bdf8',
    ok: '#22c58b',
    toolbarBg: 'rgba(16, 23, 32, 0.95)',
    toolbarInk: '#eef4f8',
    toolbarMuted: '#9fb0c3',
    toolbarBorder: '#2d3f54',
    toolbarActiveBg: '#122a24',
    toolbarActiveInk: '#38d69d',
    badgeBg: 'rgba(10, 15, 20, 0.92)',
    badgeInk: '#eef4f8',
    scrim: 'rgba(5, 12, 23, 0.54)',
  }),
  'command-dark': Object.freeze({
    accent: '#2dd4bf',
    warn: '#f0b44c',
    danger: '#f27474',
    info: '#60a5fa',
    ok: '#34d399',
    toolbarBg: 'rgba(17, 24, 22, 0.95)',
    toolbarInk: '#edf5f1',
    toolbarMuted: '#9cb2a9',
    toolbarBorder: '#2a3d36',
    toolbarActiveBg: '#12312a',
    toolbarActiveInk: '#5eead4',
    badgeBg: 'rgba(11, 17, 15, 0.92)',
    badgeInk: '#edf5f1',
    scrim: 'rgba(8, 14, 12, 0.56)',
  }),
});

const PRIMITIVE_KIND_SET = new Set(SCREEN_INK_PRIMITIVE_KINDS);
const DRAW_TOOL_SET = new Set(SCREEN_INK_DRAW_TOOLS);
const SEMANTIC_COLOR_SET = new Set(SCREEN_INK_SEMANTIC_COLORS);
const THEME_SET = new Set(SCREEN_INK_THEMES);

const MAX_LABEL_CHARS = 120;
const MAX_SHORTCUT_CHARS = 64;
const MAX_STROKE_WIDTH = 16;
const MIN_STROKE_WIDTH = 1;
const MAX_SPOTLIGHT_OPACITY = 0.85;
const MIN_SPOTLIGHT_OPACITY = 0.1;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function sanitizeShortText(value, maxChars = MAX_LABEL_CHARS) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\0\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

export function normalizeScreenInkTheme(raw) {
  if (typeof raw === 'string' && THEME_SET.has(raw.trim())) {
    return raw.trim();
  }
  return 'archival-light';
}

export function normalizeScreenInkColor(raw, fallback = 'accent') {
  if (typeof raw === 'string' && SEMANTIC_COLOR_SET.has(raw.trim())) {
    return raw.trim();
  }
  return fallback;
}

export function resolveScreenInkPalette(theme) {
  return SCREEN_INK_THEME_PALETTES[normalizeScreenInkTheme(theme)];
}

function normalizeRect(raw) {
  if (!isPlainObject(raw)) return null;
  const x = finiteNumber(raw.x);
  const y = finiteNumber(raw.y);
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  if (x === null || y === null || width === null || height === null) return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function normalizeDisplayRecord(raw, index = 0) {
  if (!isPlainObject(raw)) return null;
  const bounds = normalizeRect(raw.bounds) ?? normalizeRect(raw.workArea);
  if (!bounds) return null;
  const workArea = normalizeRect(raw.workArea) ?? { ...bounds };
  const rawScale = finiteNumber(raw.scaleFactor, 1);
  const scaleFactor = clamp(rawScale > 0 ? rawScale : 1, 0.5, 4);
  const id = raw.id !== undefined && raw.id !== null && String(raw.id).trim() !== ''
    ? String(raw.id).trim()
    : `display-${index + 1}`;
  return Object.freeze({
    id,
    bounds: Object.freeze({ ...bounds }),
    workArea: Object.freeze({ ...workArea }),
    scaleFactor,
    backingSize: Object.freeze({
      width: Math.max(1, Math.round(bounds.width * scaleFactor)),
      height: Math.max(1, Math.round(bounds.height * scaleFactor)),
    }),
    primary: Boolean(raw.primary),
  });
}

function pointInBounds(point, bounds) {
  return (
    point.x >= bounds.x
    && point.x < bounds.x + bounds.width
    && point.y >= bounds.y
    && point.y < bounds.y + bounds.height
  );
}

/**
 * Select the target display for Screen Ink across multi-monitor macOS / Windows setups,
 * supporting negative coordinates and mixed DPI scale factors.
 */
export function selectTargetDisplay(rawDisplays, options = {}) {
  const displays = (Array.isArray(rawDisplays) ? rawDisplays : [])
    .map((item, idx) => normalizeDisplayRecord(item, idx))
    .filter(Boolean);

  if (displays.length === 0) {
    return Object.freeze({
      id: 'primary',
      bounds: Object.freeze({ x: 0, y: 0, width: 1440, height: 900 }),
      workArea: Object.freeze({ x: 0, y: 0, width: 1440, height: 900 }),
      scaleFactor: 1,
      backingSize: Object.freeze({ width: 1440, height: 900 }),
      primary: true,
    });
  }

  const wantedId = options?.displayId !== undefined && options?.displayId !== null
    ? String(options.displayId).trim()
    : '';
  if (wantedId) {
    const byId = displays.find((d) => d.id === wantedId);
    if (byId) return byId;
  }

  const winBounds = normalizeRect(options?.windowBounds);
  if (winBounds) {
    const center = {
      x: winBounds.x + winBounds.width / 2,
      y: winBounds.y + winBounds.height / 2,
    };
    const byWin = displays.find((d) => pointInBounds(center, d.bounds));
    if (byWin) return byWin;
  }

  if (isPlainObject(options?.cursorPoint)) {
    const cx = finiteNumber(options.cursorPoint.x);
    const cy = finiteNumber(options.cursorPoint.y);
    if (cx !== null && cy !== null) {
      const byCursor = displays.find((d) => pointInBounds({ x: cx, y: cy }, d.bounds));
      if (byCursor) return byCursor;
    }
  }

  return displays.find((d) => d.primary) ?? displays[0];
}

function resolveMappingOrigin(displayBounds, coordinateSpace, windowBounds) {
  const win = normalizeRect(windowBounds);
  if (coordinateSpace === 'normalized') {
    if (win) {
      return {
        offsetX: win.x - displayBounds.x,
        offsetY: win.y - displayBounds.y,
        spanW: win.width,
        spanH: win.height,
        isNormalized: true,
      };
    }
    return {
      offsetX: 0,
      offsetY: 0,
      spanW: displayBounds.width,
      spanH: displayBounds.height,
      isNormalized: true,
    };
  }
  if (coordinateSpace === 'window' && win) {
    return {
      offsetX: win.x - displayBounds.x,
      offsetY: win.y - displayBounds.y,
      spanW: win.width,
      spanH: win.height,
      isNormalized: false,
    };
  }
  if (coordinateSpace === 'screen') {
    return {
      offsetX: -displayBounds.x,
      offsetY: -displayBounds.y,
      spanW: displayBounds.width,
      spanH: displayBounds.height,
      isNormalized: false,
    };
  }
  // Default: 'display' logical coordinates relative to displayBounds top-left
  return {
    offsetX: 0,
    offsetY: 0,
    spanW: displayBounds.width,
    spanH: displayBounds.height,
    isNormalized: false,
  };
}

function mapPointX(rawX, origin, maxWidth) {
  const mapped = origin.isNormalized ? origin.offsetX + rawX * origin.spanW : origin.offsetX + rawX;
  return clamp(mapped, 0, maxWidth);
}

function mapPointY(rawY, origin, maxHeight) {
  const mapped = origin.isNormalized ? origin.offsetY + rawY * origin.spanH : origin.offsetY + rawY;
  return clamp(mapped, 0, maxHeight);
}

function clampRectToDisplay(x, y, width, height, maxW, maxH) {
  const left = clamp(x, 0, maxW);
  const top = clamp(y, 0, maxH);
  const right = clamp(x + width, 0, maxW);
  const bottom = clamp(y + height, 0, maxH);
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Project a single Screen Ink annotation primitive into clamped logical overlay pixels
 * for the target display.
 */
export function projectPrimitiveToDisplay(rawPrimitive, context = {}) {
  if (!isPlainObject(rawPrimitive)) return null;
  const kind = typeof rawPrimitive.kind === 'string' ? rawPrimitive.kind.trim() : '';
  if (!PRIMITIVE_KIND_SET.has(kind)) return null;

  const displayBounds = normalizeRect(context.displayBounds) ?? { x: 0, y: 0, width: 1440, height: 900 };
  const coordinateSpace = typeof rawPrimitive.coordinateSpace === 'string'
    ? rawPrimitive.coordinateSpace.trim()
    : (typeof context.coordinateSpace === 'string' ? context.coordinateSpace.trim() : 'display');
  const origin = resolveMappingOrigin(
    displayBounds,
    coordinateSpace,
    rawPrimitive.windowBounds ?? context.windowBounds,
  );
  const color = normalizeScreenInkColor(rawPrimitive.color, 'accent');
  const strokeWidth = clamp(finiteNumber(rawPrimitive.strokeWidth, 3), MIN_STROKE_WIDTH, MAX_STROKE_WIDTH);
  const label = sanitizeShortText(rawPrimitive.label);
  const maxW = displayBounds.width;
  const maxH = displayBounds.height;

  if (kind === 'highlight_box' || kind === 'spotlight_dim') {
    const rawX = finiteNumber(rawPrimitive.x);
    const rawY = finiteNumber(rawPrimitive.y);
    const rawW = finiteNumber(rawPrimitive.width);
    const rawH = finiteNumber(rawPrimitive.height);
    if (rawX === null || rawY === null || rawW === null || rawH === null || rawW <= 0 || rawH <= 0) {
      return null;
    }
    const mappedX = origin.isNormalized ? origin.offsetX + rawX * origin.spanW : origin.offsetX + rawX;
    const mappedY = origin.isNormalized ? origin.offsetY + rawY * origin.spanH : origin.offsetY + rawY;
    const mappedW = origin.isNormalized ? rawW * origin.spanW : rawW;
    const mappedH = origin.isNormalized ? rawH * origin.spanH : rawH;
    const clamped = clampRectToDisplay(mappedX, mappedY, mappedW, mappedH, maxW, maxH);
    if (clamped.width <= 0 || clamped.height <= 0) return null;

    if (kind === 'spotlight_dim') {
      const opacity = clamp(finiteNumber(rawPrimitive.opacity, 0.52), MIN_SPOTLIGHT_OPACITY, MAX_SPOTLIGHT_OPACITY);
      return Object.freeze({
        kind,
        ...clamped,
        color,
        strokeWidth,
        opacity,
        ...(label ? { label } : {}),
      });
    }

    return Object.freeze({
      kind,
      ...clamped,
      color,
      strokeWidth,
      ...(label ? { label } : {}),
    });
  }

  if (kind === 'circle') {
    const rawCx = finiteNumber(rawPrimitive.cx ?? rawPrimitive.x);
    const rawCy = finiteNumber(rawPrimitive.cy ?? rawPrimitive.y);
    const rawR = finiteNumber(rawPrimitive.r);
    const rawRx = finiteNumber(rawPrimitive.rx, rawR);
    const rawRy = finiteNumber(rawPrimitive.ry, rawR);
    if (rawCx === null || rawCy === null || rawRx === null || rawRy === null || rawRx <= 0 || rawRy <= 0) {
      return null;
    }
    const cx = mapPointX(rawCx, origin, maxW);
    const cy = mapPointY(rawCy, origin, maxH);
    const rx = clamp(origin.isNormalized ? rawRx * origin.spanW : rawRx, 4, maxW / 2);
    const ry = clamp(origin.isNormalized ? rawRy * origin.spanH : rawRy, 4, maxH / 2);
    return Object.freeze({
      kind,
      cx,
      cy,
      rx,
      ry,
      color,
      strokeWidth,
      ...(label ? { label } : {}),
    });
  }

  if (kind === 'arrow') {
    const rawFromX = finiteNumber(rawPrimitive.fromX ?? rawPrimitive.x1);
    const rawFromY = finiteNumber(rawPrimitive.fromY ?? rawPrimitive.y1);
    const rawToX = finiteNumber(rawPrimitive.toX ?? rawPrimitive.x2);
    const rawToY = finiteNumber(rawPrimitive.toY ?? rawPrimitive.y2);
    if (rawFromX === null || rawFromY === null || rawToX === null || rawToY === null) {
      return null;
    }
    const fromX = mapPointX(rawFromX, origin, maxW);
    const fromY = mapPointY(rawFromY, origin, maxH);
    const toX = mapPointX(rawToX, origin, maxW);
    const toY = mapPointY(rawToY, origin, maxH);
    return Object.freeze({
      kind,
      fromX,
      fromY,
      toX,
      toY,
      color,
      strokeWidth,
      ...(label ? { label } : {}),
    });
  }

  if (kind === 'short_label') {
    const rawX = finiteNumber(rawPrimitive.x);
    const rawY = finiteNumber(rawPrimitive.y);
    const text = sanitizeShortText(rawPrimitive.text ?? rawPrimitive.label);
    if (rawX === null || rawY === null || !text) return null;
    return Object.freeze({
      kind,
      x: mapPointX(rawX, origin, maxW),
      y: mapPointY(rawY, origin, maxH),
      text,
      color,
    });
  }

  return null;
}

/**
 * Sanitize and normalize a Model -> User annotation batch payload before dispatch.
 */
export function normalizeScreenInkAnnotationBatch(raw, { now = Date.now() } = {}) {
  const input = isPlainObject(raw) ? raw : {};
  const rawPrimitives = Array.isArray(input.primitives) ? input.primitives : [];
  const coordinateSpace = ['normalized', 'window', 'display', 'screen'].includes(input.coordinateSpace)
    ? input.coordinateSpace
    : 'normalized';
  const windowBounds = normalizeRect(input.windowBounds);
  const displayId = input.displayId !== undefined && input.displayId !== null && String(input.displayId).trim()
    ? String(input.displayId).trim()
    : null;
  const rawTtl = finiteNumber(input.ttlMs, SCREEN_INK_DEFAULT_TTL_MS);
  const ttlMs = Math.round(clamp(rawTtl, SCREEN_INK_MIN_TTL_MS, SCREEN_INK_MAX_TTL_MS));
  const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim()
    ? input.sessionId.trim()
    : null;
  const turnId = typeof input.turnId === 'string' && input.turnId.trim()
    ? input.turnId.trim()
    : null;

  const primitives = [];
  for (const item of rawPrimitives) {
    if (primitives.length >= SCREEN_INK_MAX_PRIMITIVES) break;
    if (!isPlainObject(item)) continue;
    const kind = typeof item.kind === 'string' ? item.kind.trim() : '';
    if (!PRIMITIVE_KIND_SET.has(kind)) continue;
    // Validate structural soundness by projecting against a reference display
    const probe = projectPrimitiveToDisplay(item, {
      displayBounds: { x: 0, y: 0, width: 1000, height: 1000 },
      coordinateSpace,
      windowBounds,
    });
    if (!probe) continue;
    const color = normalizeScreenInkColor(item.color, 'accent');
    const strokeWidth = clamp(finiteNumber(item.strokeWidth, 3), MIN_STROKE_WIDTH, MAX_STROKE_WIDTH);
    const label = sanitizeShortText(item.label);
    if (kind === 'highlight_box' || kind === 'spotlight_dim') {
      primitives.push(Object.freeze({
        kind,
        x: finiteNumber(item.x, 0),
        y: finiteNumber(item.y, 0),
        width: finiteNumber(item.width, 0),
        height: finiteNumber(item.height, 0),
        color,
        strokeWidth,
        ...(kind === 'spotlight_dim'
          ? { opacity: clamp(finiteNumber(item.opacity, 0.52), MIN_SPOTLIGHT_OPACITY, MAX_SPOTLIGHT_OPACITY) }
          : {}),
        ...(label ? { label } : {}),
      }));
    } else if (kind === 'circle') {
      const r = finiteNumber(item.r);
      primitives.push(Object.freeze({
        kind,
        cx: finiteNumber(item.cx ?? item.x, 0),
        cy: finiteNumber(item.cy ?? item.y, 0),
        rx: finiteNumber(item.rx, r ?? 0),
        ry: finiteNumber(item.ry, r ?? 0),
        color,
        strokeWidth,
        ...(label ? { label } : {}),
      }));
    } else if (kind === 'arrow') {
      primitives.push(Object.freeze({
        kind,
        fromX: finiteNumber(item.fromX ?? item.x1, 0),
        fromY: finiteNumber(item.fromY ?? item.y1, 0),
        toX: finiteNumber(item.toX ?? item.x2, 0),
        toY: finiteNumber(item.toY ?? item.y2, 0),
        color,
        strokeWidth,
        ...(label ? { label } : {}),
      }));
    } else if (kind === 'short_label') {
      primitives.push(Object.freeze({
        kind,
        x: finiteNumber(item.x, 0),
        y: finiteNumber(item.y, 0),
        text: sanitizeShortText(item.text ?? item.label),
        color,
      }));
    }
  }

  return Object.freeze({
    sessionId,
    turnId,
    displayId,
    coordinateSpace,
    ...(windowBounds ? { windowBounds: Object.freeze({ ...windowBounds }) } : {}),
    ttlMs,
    createdAt: now,
    expiresAt: now + ttlMs,
    primitives: Object.freeze(primitives),
  });
}

/**
 * Normalize and clamp User -> Model drawn ink strokes (`pen`, `rect`, `arrow`)
 * to logical display bounds.
 */
export function normalizeUserInkStrokes(rawStrokes, rawDisplaySize = {}) {
  if (!Array.isArray(rawStrokes)) return Object.freeze([]);
  const maxW = Math.max(1, finiteNumber(rawDisplaySize?.width, 1440));
  const maxH = Math.max(1, finiteNumber(rawDisplaySize?.height, 900));
  const out = [];

  for (const item of rawStrokes) {
    if (out.length >= SCREEN_INK_MAX_STROKES) break;
    if (!isPlainObject(item)) continue;
    const tool = typeof item.tool === 'string' ? item.tool.trim() : '';
    if (!DRAW_TOOL_SET.has(tool)) continue;
    const color = normalizeScreenInkColor(item.color, 'danger');
    const strokeWidth = clamp(finiteNumber(item.strokeWidth, 3), MIN_STROKE_WIDTH, MAX_STROKE_WIDTH);

    if (tool === 'pen') {
      if (!Array.isArray(item.points)) continue;
      const points = [];
      for (const pt of item.points) {
        if (points.length >= SCREEN_INK_MAX_POINTS_PER_STROKE) break;
        if (!isPlainObject(pt)) continue;
        const px = finiteNumber(pt.x);
        const py = finiteNumber(pt.y);
        if (px === null || py === null) continue;
        points.push(Object.freeze({
          x: clamp(px, 0, maxW),
          y: clamp(py, 0, maxH),
        }));
      }
      if (points.length < 2) continue;
      out.push(Object.freeze({
        tool,
        color,
        strokeWidth,
        points: Object.freeze(points),
      }));
    } else if (tool === 'rect') {
      const rawX = finiteNumber(item.x);
      const rawY = finiteNumber(item.y);
      const rawW = finiteNumber(item.width);
      const rawH = finiteNumber(item.height);
      if (rawX === null || rawY === null || rawW === null || rawH === null) continue;
      const normX = rawW >= 0 ? rawX : rawX + rawW;
      const normY = rawH >= 0 ? rawY : rawY + rawH;
      const clamped = clampRectToDisplay(normX, normY, Math.abs(rawW), Math.abs(rawH), maxW, maxH);
      if (clamped.width < 2 || clamped.height < 2) continue;
      out.push(Object.freeze({
        tool,
        color,
        strokeWidth,
        ...clamped,
      }));
    } else if (tool === 'arrow') {
      const fx = finiteNumber(item.fromX);
      const fy = finiteNumber(item.fromY);
      const tx = finiteNumber(item.toX);
      const ty = finiteNumber(item.toY);
      if (fx === null || fy === null || tx === null || ty === null) continue;
      const fromX = clamp(fx, 0, maxW);
      const fromY = clamp(fy, 0, maxH);
      const toX = clamp(tx, 0, maxW);
      const toY = clamp(ty, 0, maxH);
      if (Math.hypot(toX - fromX, toY - fromY) < 2) continue;
      out.push(Object.freeze({
        tool,
        color,
        strokeWidth,
        fromX,
        fromY,
        toX,
        toY,
      }));
    }
  }

  return Object.freeze(out);
}

// ── ADR-0031 Zero-Conflict Screen Ink Shortcut Validation ────────────────────

const MODIFIER_ALIASES = Object.freeze({
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  command: 'Command',
  cmd: 'Command',
  meta: 'Command',
  super: 'Super',
  control: 'Control',
  ctrl: 'Control',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  shift: 'Shift',
});

const MODIFIER_ORDER = Object.freeze(['CommandOrControl', 'Command', 'Control', 'Super', 'Alt', 'Shift']);

const VALID_PRIMARY_KEY_RE = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Enter|Return|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Esc|Escape|Plus|Minus|Equal|Comma|Period|Slash|Backslash|BracketLeft|BracketRight|Semicolon|Quote|Backquote|[-=,./\\;\[\]'`])$/;

/**
 * Reserved ADR-0031 workbench & standard OS/editing accelerators normalized onto `Mod+...`.
 * (`Mod` matches CommandOrControl, Command, or Control.)
 */
const RESERVED_MOD_KEYS = new Set([
  'MOD+N',
  'MOD+SHIFT+N',
  'MOD+I',
  'MOD+K',
  'MOD+B',
  'MOD+1',
  'MOD+2',
  'MOD+,',
  'MOD+COMMA',
  'MOD+W',
  'MOD+Q',
  'MOD+M',
  'MOD+H',
  'MOD+Z',
  'MOD+SHIFT+Z',
  'MOD+Y',
  'MOD+C',
  'MOD+V',
  'MOD+X',
  'MOD+A',
  'MOD+R',
  'MOD+=',
  'MOD+EQUAL',
  'MOD++',
  'MOD+PLUS',
  'MOD+-',
  'MOD+MINUS',
  'MOD+0',
  'MOD+\\',
  'MOD+BACKSLASH',
  'MOD+SPACE',
  'MOD+TAB',
]);

const RESERVED_ALT_OR_IME_COMBOS = new Set([
  'ALT+D',       // macOS Option+D / shell delete-word conflict (ADR-0040 §4)
  'ALT+SPACE',   // OS window/launcher conflict
  'ALT+TAB',     // OS app switcher
  'ALT+F4',      // Windows close window
  'CONTROL+SPACE', // macOS / Windows IME switch
  'COMMAND+SPACE', // macOS Spotlight / IME switch
  'SUPER+SPACE', // OS launcher / IME switch
]);

function normalizePrimaryKey(token) {
  const lower = token.toLowerCase();
  if (lower === 'esc' || lower === 'escape') return 'Escape';
  if (lower === 'space' || lower === 'spacebar') return 'Space';
  if (lower === 'return') return 'Return';
  if (lower === 'enter') return 'Enter';
  if (lower === 'tab') return 'Tab';
  if (lower === 'backspace') return 'Backspace';
  if (lower === 'delete') return 'Delete';
  if (lower === 'comma') return ',';
  if (lower === 'backslash') return '\\';
  if (lower === 'equal') return '=';
  if (lower === 'minus') return '-';
  if (lower === 'plus') return '+';
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) return token.toUpperCase();
  if (token.length === 1) return token.toUpperCase();
  return token;
}

/**
 * Validate a custom Electron accelerator string for Screen Ink activation under ADR-0031:
 * - `null` or empty string is valid (unbound by default).
 * - Rejects bare `Esc`/`Escape` and any unmodified single key.
 * - Rejects macOS `Alt+D`/`Option+D`, OS/IME switching combos, and all ADR-0031 workbench shortcuts.
 */
export function validateScreenInkShortcut(value) {
  if (value === null || value === '') {
    return Object.freeze({ valid: true, normalized: null });
  }
  if (typeof value !== 'string') {
    return Object.freeze({ valid: false, normalized: null, reason: 'invalid_type' });
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return Object.freeze({ valid: true, normalized: null });
  }
  if (trimmed.length > MAX_SHORTCUT_CHARS || /[\0\r\n\t]/.test(trimmed)) {
    return Object.freeze({ valid: false, normalized: null, reason: 'invalid_characters' });
  }

  const rawParts = trimmed.split('+').map((part) => part.trim()).filter(Boolean);
  if (rawParts.length === 0) {
    return Object.freeze({ valid: false, normalized: null, reason: 'empty_shortcut' });
  }

  const modifiers = new Set();
  const nonModifiers = [];
  for (const part of rawParts) {
    const canonicalMod = MODIFIER_ALIASES[part.toLowerCase()];
    if (canonicalMod) {
      modifiers.add(canonicalMod);
    } else {
      nonModifiers.push(normalizePrimaryKey(part));
    }
  }

  if (nonModifiers.length !== 1) {
    return Object.freeze({ valid: false, normalized: null, reason: 'invalid_key_count' });
  }
  const primaryKey = nonModifiers[0];
  if (!VALID_PRIMARY_KEY_RE.test(primaryKey)) {
    return Object.freeze({ valid: false, normalized: null, reason: 'unsupported_key' });
  }

  if (primaryKey === 'Escape') {
    return Object.freeze({ valid: false, normalized: null, reason: 'forbidden_escape' });
  }
  if (modifiers.size === 0) {
    return Object.freeze({ valid: false, normalized: null, reason: 'modifier_required' });
  }

  const orderedMods = MODIFIER_ORDER.filter((m) => modifiers.has(m));
  const normalized = [...orderedMods, primaryKey].join('+');
  const upperExact = [...orderedMods.map((m) => m.toUpperCase()), primaryKey.toUpperCase()].join('+');

  if (RESERVED_ALT_OR_IME_COMBOS.has(upperExact)) {
    return Object.freeze({
      valid: false,
      normalized: null,
      reason: upperExact === 'ALT+D' ? 'forbidden_macos_option_d' : 'reserved_os_or_ime_shortcut',
    });
  }

  // Collapse CommandOrControl / Command / Control into MOD for ADR-0031 workbench collision checks
  const hasPrimaryMod =
    modifiers.has('CommandOrControl') || modifiers.has('Command') || modifiers.has('Control');
  if (hasPrimaryMod && !modifiers.has('Alt') && !modifiers.has('Super')) {
    const modCombo = [
      'MOD',
      ...(modifiers.has('Shift') ? ['SHIFT'] : []),
      primaryKey.toUpperCase(),
    ].join('+');
    if (RESERVED_MOD_KEYS.has(modCombo)) {
      return Object.freeze({
        valid: false,
        normalized: null,
        reason: 'conflicts_with_workbench_shortcut',
      });
    }
  }

  return Object.freeze({ valid: true, normalized });
}

// ── Attachment Filename & Metadata Marker Helpers (Tool-Read Receipt SSOT) ───

const SAFE_SNAPSHOT_ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
const ATTACHMENT_FILENAME_RE = /^screen-ink-snapshot__([A-Za-z0-9._-]{1,96})\.(png|jpe?g|webp|gif)$/i;
const METADATA_MARKER_PREFIX = '<!-- phytory:screen-ink-snapshot ';
const METADATA_MARKER_RE = /<!--\s*phytory:screen-ink-snapshot\s+(\{[^\r\n]*?\})\s*-->/g;

function extensionForMediaType(mediaType) {
  switch (String(mediaType || '').toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'png';
  }
}

export function buildScreenInkAttachmentFilename(snapshotId, mediaType = 'image/png') {
  const safeId = typeof snapshotId === 'string' && SAFE_SNAPSHOT_ID_RE.test(snapshotId.trim())
    ? snapshotId.trim()
    : 'snapshot';
  return `screen-ink-snapshot__${safeId}.${extensionForMediaType(mediaType)}`;
}

export function parseScreenInkAttachmentFilename(filename) {
  if (typeof filename !== 'string') return null;
  const match = ATTACHMENT_FILENAME_RE.exec(filename.trim());
  if (!match) return null;
  return Object.freeze({
    snapshotId: match[1],
    ext: match[2].toLowerCase(),
  });
}

export function buildScreenInkMetadataMarker(meta) {
  if (!isPlainObject(meta)) return '';
  const snapshotId = typeof meta.snapshotId === 'string' && SAFE_SNAPSHOT_ID_RE.test(meta.snapshotId.trim())
    ? meta.snapshotId.trim()
    : '';
  if (!snapshotId) return '';
  const apps = Array.isArray(meta.apps)
    ? [...new Set(meta.apps.filter((a) => typeof a === 'string' && a.trim()).map((a) => sanitizeShortText(a, 64)))]
    : undefined;
  const payload = {
    snapshotId,
    ...(typeof meta.source === 'string' && meta.source.trim()
      ? { source: sanitizeShortText(meta.source, 64) }
      : {}),
    ...(apps && apps.length > 0 ? { apps } : {}),
    ...(typeof meta.capturedAt === 'string' && meta.capturedAt.trim()
      ? { capturedAt: sanitizeShortText(meta.capturedAt, 48) }
      : {}),
    ...(typeof meta.strokeCount === 'number' && Number.isFinite(meta.strokeCount) && meta.strokeCount >= 0
      ? { strokeCount: Math.trunc(meta.strokeCount) }
      : {}),
    ...(typeof meta.keyframeId === 'string' && SAFE_SNAPSHOT_ID_RE.test(meta.keyframeId.trim())
      ? { keyframeId: meta.keyframeId.trim() }
      : {}),
  };
  const encodedPayload = JSON.stringify(payload).replaceAll('-->', '--\\u003e');
  return `${METADATA_MARKER_PREFIX}${encodedPayload} -->`;
}

export function extractScreenInkMetadataMarkers(text) {
  if (typeof text !== 'string' || !text.includes('phytory:screen-ink-snapshot')) return [];
  const out = [];
  const seen = new Set();
  for (const match of text.matchAll(METADATA_MARKER_RE)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (!isPlainObject(parsed)) continue;
      const snapshotId = typeof parsed.snapshotId === 'string' ? parsed.snapshotId.trim() : '';
      if (!snapshotId || !SAFE_SNAPSHOT_ID_RE.test(snapshotId) || seen.has(snapshotId)) continue;
      seen.add(snapshotId);
      const apps = Array.isArray(parsed.apps)
        ? parsed.apps.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim())
        : undefined;
      out.push({
        snapshotId,
        ...(typeof parsed.source === 'string' && parsed.source.trim() ? { source: parsed.source.trim() } : {}),
        ...(apps && apps.length > 0 ? { apps } : {}),
        ...(typeof parsed.capturedAt === 'string' && parsed.capturedAt.trim() ? { capturedAt: parsed.capturedAt.trim() } : {}),
        ...(typeof parsed.strokeCount === 'number' && Number.isFinite(parsed.strokeCount)
          ? { strokeCount: Math.trunc(parsed.strokeCount) }
          : {}),
        ...(typeof parsed.keyframeId === 'string' && parsed.keyframeId.trim() ? { keyframeId: parsed.keyframeId.trim() } : {}),
      });
    } catch {
      /* ignore malformed marker */
    }
  }
  return out;
}

export function stripScreenInkMetadataMarkers(text) {
  if (typeof text !== 'string') return '';
  return text.replace(METADATA_MARKER_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}
