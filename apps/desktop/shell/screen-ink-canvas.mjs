/**
 * Self-contained Canvas2D Renderer & Interactive Draw Controller for Screen Ink Overlay
 * (ADR-0040 §4 / #313).
 *
 * Served inside `phytory-app://shell/` (confined directory): MUST have ZERO imports outside
 * `apps/desktop/shell/`. Also directly unit-testable in Node with mock Canvas2D contexts.
 */

const FALLBACK_PALETTES = Object.freeze({
  'archival-light': Object.freeze({
    accent: '#1f6f54',
    warn: '#b4691e',
    danger: '#c23a3a',
    info: '#0369a1',
    ok: '#1f7a56',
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
    badgeBg: 'rgba(11, 17, 15, 0.92)',
    badgeInk: '#edf5f1',
    scrim: 'rgba(8, 14, 12, 0.56)',
  }),
});

function resolvePalette(theme, overridePalette) {
  if (overridePalette && typeof overridePalette === 'object') return overridePalette;
  return FALLBACK_PALETTES[theme] ?? FALLBACK_PALETTES['archival-light'];
}

function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
    return `rgba(31, 111, 84, ${alpha})`;
  }
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function traceRoundedRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.rect(x, y, w, h);
}

function drawLabelBadge(ctx, text, anchorX, anchorY, maxW, maxH, strokeColor, palette) {
  if (!text) return;
  ctx.save();
  ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  const measured = typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * 8;
  const padX = 10;
  const boxH = 26;
  const boxW = Math.min(Math.max(40, measured + padX * 2), Math.max(40, maxW - 16));
  const x = clamp(anchorX, 8, Math.max(8, maxW - boxW - 8));
  const y = clamp(anchorY, 8, Math.max(8, maxH - boxH - 8));

  ctx.beginPath();
  traceRoundedRect(ctx, x, y, boxW, boxH, 6);
  ctx.fillStyle = palette.badgeBg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = strokeColor;
  ctx.stroke();

  ctx.fillStyle = palette.badgeInk;
  ctx.fillText(text, x + padX, y + boxH / 2);
  ctx.restore();
}

function drawArrowGeometry(ctx, fromX, fromY, toX, toY, color, strokeWidth) {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const headLen = Math.max(12, strokeWidth * 4.2);
  const spread = Math.PI / 6;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(fromX, fromY);
  ctx.lineTo(toX, toY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - headLen * Math.cos(angle - spread), toY - headLen * Math.sin(angle - spread));
  ctx.lineTo(toX - headLen * Math.cos(angle + spread), toY - headLen * Math.sin(angle + spread));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Render all active Model -> User annotation primitives (`highlight_box`, `circle`, `arrow`,
 * `spotlight_dim`, `short_label`) and User -> Model ink strokes (`pen`, `rect`, `arrow`)
 * onto a Canvas2D context with exact HiDPI transform.
 */
export function renderScreenInkScene(ctx, state = {}) {
  if (!ctx) return;
  const width = Math.max(1, Number(state.width) || 1440);
  const height = Math.max(1, Number(state.height) || 900);
  const scaleFactor = Math.max(0.5, Number(state.scaleFactor) || 1);
  const palette = resolvePalette(state.theme, state.palette);
  const primitives = Array.isArray(state.primitives) ? state.primitives : [];
  const strokes = Array.isArray(state.strokes) ? state.strokes : [];
  const activeStroke = state.activeStroke ?? null;

  ctx.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0);
  ctx.clearRect(0, 0, width, height);

  // 1. Render spotlight_dim backdrops first so highlight borders and labels sit clearly on top
  for (const prim of primitives) {
    if (!prim || prim.kind !== 'spotlight_dim') continue;
    const strokeColor = palette[prim.color] ?? palette.accent;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    traceRoundedRect(ctx, prim.x, prim.y, prim.width, prim.height, 8);
    ctx.fillStyle = `rgba(12, 16, 20, ${clamp(prim.opacity ?? 0.52, 0.1, 0.85)})`;
    ctx.fill('evenodd');

    ctx.beginPath();
    traceRoundedRect(ctx, prim.x, prim.y, prim.width, prim.height, 8);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = prim.strokeWidth ?? 3;
    ctx.stroke();
    ctx.restore();

    if (prim.label) {
      drawLabelBadge(ctx, prim.label, prim.x, Math.max(8, prim.y - 32), width, height, strokeColor, palette);
    }
  }

  // 2. Render remaining 4 Model -> User primitives
  for (const prim of primitives) {
    if (!prim || prim.kind === 'spotlight_dim') continue;
    const strokeColor = palette[prim.color] ?? palette.accent;
    const strokeWidth = prim.strokeWidth ?? 3;

    if (prim.kind === 'highlight_box') {
      ctx.save();
      ctx.beginPath();
      traceRoundedRect(ctx, prim.x, prim.y, prim.width, prim.height, 8);
      ctx.fillStyle = hexToRgba(strokeColor, 0.12);
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
      ctx.restore();
      if (prim.label) {
        drawLabelBadge(ctx, prim.label, prim.x, Math.max(8, prim.y - 32), width, height, strokeColor, palette);
      }
    } else if (prim.kind === 'circle') {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(prim.cx, prim.cy, prim.rx, prim.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(strokeColor, 0.12);
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
      ctx.restore();
      if (prim.label) {
        drawLabelBadge(
          ctx,
          prim.label,
          prim.cx - prim.rx,
          Math.max(8, prim.cy - prim.ry - 32),
          width,
          height,
          strokeColor,
          palette,
        );
      }
    } else if (prim.kind === 'arrow') {
      drawArrowGeometry(ctx, prim.fromX, prim.fromY, prim.toX, prim.toY, strokeColor, strokeWidth);
      if (prim.label) {
        drawLabelBadge(ctx, prim.label, prim.fromX, Math.max(8, prim.fromY - 30), width, height, strokeColor, palette);
      }
    } else if (prim.kind === 'short_label') {
      drawLabelBadge(ctx, prim.text, prim.x, prim.y, width, height, strokeColor, palette);
    }
  }

  // 3. Render committed + in-progress User -> Model ink strokes
  const allStrokes = activeStroke ? [...strokes, activeStroke] : strokes;
  for (const stroke of allStrokes) {
    if (!stroke) continue;
    const strokeColor = palette[stroke.color] ?? palette.danger;
    const strokeWidth = stroke.strokeWidth ?? 3;
    if (stroke.tool === 'pen' && Array.isArray(stroke.points) && stroke.points.length >= 2) {
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i += 1) {
        ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    } else if (stroke.tool === 'rect') {
      ctx.save();
      ctx.beginPath();
      traceRoundedRect(ctx, stroke.x, stroke.y, stroke.width, stroke.height, 4);
      ctx.fillStyle = hexToRgba(strokeColor, 0.08);
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
      ctx.restore();
    } else if (stroke.tool === 'arrow') {
      drawArrowGeometry(ctx, stroke.fromX, stroke.fromY, stroke.toX, stroke.toY, strokeColor, strokeWidth);
    }
  }
}

/**
 * Pure interactive state machine for User -> Model drawing (`pen`, `rect`, `arrow`,
 * `undo`, `clear`, `cancel` / `Escape`, `submit`).
 */
export function createScreenInkDrawController({
  bounds = { width: 1440, height: 900 },
  initialTool = 'pen',
  initialColor = 'danger',
  strokeWidth = 3,
  onChange = null,
  onCancel = null,
  onSubmit = null,
} = {}) {
  let currentBounds = {
    width: Math.max(1, Number(bounds?.width) || 1440),
    height: Math.max(1, Number(bounds?.height) || 900),
  };
  let tool = ['pen', 'rect', 'arrow'].includes(initialTool) ? initialTool : 'pen';
  let color = initialColor || 'danger';
  let strokes = [];
  let activeStroke = null;
  let anchor = null;

  const clampPt = (x, y) => ({
    x: clamp(Number(x), 0, currentBounds.width),
    y: clamp(Number(y), 0, currentBounds.height),
  });

  const emitChange = () => {
    onChange?.(getSnapshot());
  };

  function getSnapshot() {
    return Object.freeze({
      tool,
      color,
      strokeWidth,
      strokes: Object.freeze([...strokes]),
      activeStroke,
      canUndo: strokes.length > 0,
      canSubmit: strokes.length > 0,
    });
  }

  function setBounds(nextBounds) {
    currentBounds = {
      width: Math.max(1, Number(nextBounds?.width) || currentBounds.width),
      height: Math.max(1, Number(nextBounds?.height) || currentBounds.height),
    };
  }

  function setTool(nextTool) {
    if (!['pen', 'rect', 'arrow'].includes(nextTool)) return;
    tool = nextTool;
    emitChange();
  }

  function setColor(nextColor) {
    if (typeof nextColor !== 'string' || !nextColor.trim()) return;
    color = nextColor.trim();
    emitChange();
  }

  function pointerDown(x, y) {
    const pt = clampPt(x, y);
    anchor = pt;
    if (tool === 'pen') {
      activeStroke = { tool: 'pen', color, strokeWidth, points: [pt] };
    } else if (tool === 'rect') {
      activeStroke = { tool: 'rect', color, strokeWidth, x: pt.x, y: pt.y, width: 0, height: 0 };
    } else if (tool === 'arrow') {
      activeStroke = { tool: 'arrow', color, strokeWidth, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y };
    }
    emitChange();
  }

  function pointerMove(x, y) {
    if (!activeStroke || !anchor) return;
    const pt = clampPt(x, y);
    if (activeStroke.tool === 'pen') {
      const last = activeStroke.points[activeStroke.points.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.5) {
        activeStroke = {
          ...activeStroke,
          points: [...activeStroke.points, pt],
        };
      }
    } else if (activeStroke.tool === 'rect') {
      activeStroke = {
        ...activeStroke,
        x: Math.min(anchor.x, pt.x),
        y: Math.min(anchor.y, pt.y),
        width: Math.abs(pt.x - anchor.x),
        height: Math.abs(pt.y - anchor.y),
      };
    } else if (activeStroke.tool === 'arrow') {
      activeStroke = {
        ...activeStroke,
        toX: pt.x,
        toY: pt.y,
      };
    }
    emitChange();
  }

  function pointerUp(x, y) {
    if (!activeStroke || !anchor) return;
    if (x !== undefined && y !== undefined) {
      pointerMove(x, y);
    }
    const candidate = activeStroke;
    activeStroke = null;
    anchor = null;

    if (candidate.tool === 'pen' && candidate.points.length >= 2) {
      strokes = [...strokes, Object.freeze({ ...candidate, points: Object.freeze([...candidate.points]) })];
    } else if (candidate.tool === 'rect' && candidate.width >= 2 && candidate.height >= 2) {
      strokes = [...strokes, Object.freeze({ ...candidate })];
    } else if (candidate.tool === 'arrow' && Math.hypot(candidate.toX - candidate.fromX, candidate.toY - candidate.fromY) >= 2) {
      strokes = [...strokes, Object.freeze({ ...candidate })];
    }
    emitChange();
  }

  function undo() {
    if (strokes.length === 0) return false;
    strokes = strokes.slice(0, -1);
    emitChange();
    return true;
  }

  function clear() {
    const hadAny = strokes.length > 0 || activeStroke !== null;
    strokes = [];
    activeStroke = null;
    anchor = null;
    emitChange();
    return hadAny;
  }

  function cancel(reason = 'cancel') {
    clear();
    onCancel?.(reason);
  }

  function submit() {
    if (strokes.length === 0) return false;
    const payload = {
      strokes: [...strokes],
      bounds: { ...currentBounds },
    };
    onSubmit?.(payload);
    return true;
  }

  function handleKeyDown(event) {
    if (!event) return false;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      cancel('escape');
      return true;
    }
    if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 'z') {
      event.preventDefault?.();
      event.stopPropagation?.();
      return undo();
    }
    return false;
  }

  return {
    getSnapshot,
    setBounds,
    setTool,
    setColor,
    pointerDown,
    pointerMove,
    pointerUp,
    undo,
    clear,
    cancel,
    submit,
    handleKeyDown,
  };
}
