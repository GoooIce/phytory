/**
 * Screen Ink Overlay Renderer Entrypoint served from `phytory-app://shell/screen-ink.html`.
 * Communicates exclusively with `window.phytoryScreenInkOverlay` (dedicated minimal preload).
 */
import { createScreenInkDrawController, renderScreenInkScene } from './screen-ink-canvas.mjs';

const COPY = Object.freeze({
  zh: Object.freeze({
    toolbarLabel: '屏幕标注工具条',
    groupTools: '绘制工具',
    groupEdit: '编辑画布',
    groupSubmit: '提交或取消',
    toolPen: '画笔',
    toolRect: '矩形',
    toolArrow: '箭头',
    actionUndo: '撤销',
    actionClear: '清空',
    actionSubmit: '提交附着',
    actionCancel: '取消',
    hint: '在任意窗口上圈画，按 Esc 取消并恢复点击穿透',
    statusUndone: '已撤销上一笔',
    statusCleared: '已清空墨迹',
    statusSubmitting: '正在合成屏幕与墨迹快照…',
  }),
  en: Object.freeze({
    toolbarLabel: 'Screen Ink toolbar',
    groupTools: 'Drawing tools',
    groupEdit: 'Edit ink',
    groupSubmit: 'Submit or cancel',
    toolPen: 'Pen',
    toolRect: 'Rect',
    toolArrow: 'Arrow',
    actionUndo: 'Undo',
    actionClear: 'Clear',
    actionSubmit: 'Attach snapshot',
    actionCancel: 'Cancel',
    hint: 'Draw over any window; press Esc to cancel and restore click-through',
    statusUndone: 'Undid last stroke',
    statusCleared: 'Cleared ink strokes',
    statusSubmitting: 'Compositing screen and ink snapshot…',
  }),
});

const bridge = window.phytoryScreenInkOverlay;
const canvas = document.getElementById('ink-canvas');
const chrome = document.getElementById('capture-chrome');
const toolbar = document.getElementById('ink-toolbar');
const liveStatus = document.getElementById('ink-live-status');
const ctx = canvas?.getContext('2d') ?? null;
const reducedMotionQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

let currentOverlayState = {
  mode: 'idle',
  display: { bounds: { width: window.innerWidth || 1440, height: window.innerHeight || 900 }, scaleFactor: window.devicePixelRatio || 1 },
  primitives: [],
  locale: 'zh',
  theme: 'archival-light',
  palette: null,
};
let submitting = false;
let lastCommitRequestId = 0;

function announce(text) {
  if (liveStatus) liveStatus.textContent = text;
}

function getCopy() {
  return COPY[currentOverlayState.locale === 'en' ? 'en' : 'zh'];
}

function applyLocalization() {
  const copy = getCopy();
  document.documentElement.lang = currentOverlayState.locale === 'en' ? 'en' : 'zh-CN';
  if (toolbar) toolbar.setAttribute('aria-label', copy.toolbarLabel);
  const groups = toolbar?.querySelectorAll('[role="group"]') ?? [];
  if (groups[0]) groups[0].setAttribute('aria-label', copy.groupTools);
  if (groups[1]) groups[1].setAttribute('aria-label', copy.groupEdit);
  if (groups[2]) groups[2].setAttribute('aria-label', copy.groupSubmit);
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key && copy[key]) el.textContent = copy[key];
  }
  for (const btn of toolbar?.querySelectorAll('button') ?? []) {
    const span = btn.querySelector('[data-i18n]');
    if (span?.textContent) {
      btn.setAttribute('aria-label', span.textContent);
      btn.setAttribute('title', span.textContent);
    }
  }
}

function resizeCanvasForState() {
  if (!canvas) return;
  const width = Math.max(1, currentOverlayState.display?.bounds?.width || window.innerWidth || 1440);
  const height = Math.max(1, currentOverlayState.display?.bounds?.height || window.innerHeight || 900);
  const scaleFactor = Math.max(0.5, currentOverlayState.display?.scaleFactor || window.devicePixelRatio || 1);
  canvas.width = Math.round(width * scaleFactor);
  canvas.height = Math.round(height * scaleFactor);
  drawController.setBounds({ width, height });
}

function repaint() {
  if (!ctx) return;
  const width = Math.max(1, currentOverlayState.display?.bounds?.width || window.innerWidth || 1440);
  const height = Math.max(1, currentOverlayState.display?.bounds?.height || window.innerHeight || 900);
  const scaleFactor = Math.max(0.5, currentOverlayState.display?.scaleFactor || window.devicePixelRatio || 1);
  const snap = drawController.getSnapshot();
  renderScreenInkScene(ctx, {
    width,
    height,
    scaleFactor,
    theme: currentOverlayState.theme,
    palette: currentOverlayState.palette,
    reducedMotion: Boolean(reducedMotionQuery?.matches),
    primitives: currentOverlayState.mode === 'annotate' ? currentOverlayState.primitives : [],
    strokes: currentOverlayState.mode === 'capture' ? snap.strokes : [],
    activeStroke: currentOverlayState.mode === 'capture' ? snap.activeStroke : null,
  });
}

function syncToolbarState() {
  if (!toolbar) return;
  const snap = drawController.getSnapshot();
  for (const btn of toolbar.querySelectorAll('button[data-tool]')) {
    const tool = btn.getAttribute('data-tool');
    btn.setAttribute('aria-pressed', tool === snap.tool ? 'true' : 'false');
  }
  const undoBtn = toolbar.querySelector('button[data-action="undo"]');
  const clearBtn = toolbar.querySelector('button[data-action="clear"]');
  const submitBtn = toolbar.querySelector('button[data-action="submit"]');
  undoBtn?.setAttribute('aria-disabled', snap.canUndo && !submitting ? 'false' : 'true');
  clearBtn?.setAttribute('aria-disabled', snap.canUndo && !submitting ? 'false' : 'true');
  submitBtn?.setAttribute('aria-disabled', snap.canSubmit && !submitting ? 'false' : 'true');
}

const drawController = createScreenInkDrawController({
  bounds: { width: window.innerWidth || 1440, height: window.innerHeight || 900 },
  onChange() {
    syncToolbarState();
    repaint();
  },
  onCancel(reason) {
    submitting = false;
    void Promise.resolve(bridge?.cancel?.(reason)).catch(() => {});
  },
  onSubmit(payload) {
    if (submitting) return;
    submitting = true;
    syncToolbarState();
    announce(getCopy().statusSubmitting);
    void Promise.resolve(bridge?.submit?.(payload)).catch(() => {}).finally(() => {
      submitting = false;
      drawController.clear();
      syncToolbarState();
    });
  },
});

function applyOverlayState(nextState) {
  if (!nextState || typeof nextState !== 'object') return;
  const prevMode = currentOverlayState.mode;
  currentOverlayState = {
    ...currentOverlayState,
    ...nextState,
  };
  document.documentElement.setAttribute('data-theme', currentOverlayState.theme || 'archival-light');
  document.documentElement.setAttribute('data-mode', currentOverlayState.mode || 'idle');
  applyLocalization();
  resizeCanvasForState();

  if (currentOverlayState.mode !== 'capture' || prevMode !== 'capture') {
    submitting = false;
    drawController.clear();
  }
  if (typeof nextState.commitRequestId === 'number' && nextState.commitRequestId > lastCommitRequestId) {
    lastCommitRequestId = nextState.commitRequestId;
    if (currentOverlayState.mode === 'capture' && !submitting) {
      if (drawController.getSnapshot().canSubmit) {
        drawController.submit();
      } else {
        drawController.cancel('voice-commit-empty');
      }
    }
  }
  if (chrome) {
    chrome.hidden = currentOverlayState.mode !== 'capture';
  }
  syncToolbarState();
  repaint();
}

// Pointer drawing handlers active only during User -> Model capture mode
let activePointerId = null;
canvas?.addEventListener('pointerdown', (event) => {
  if (currentOverlayState.mode !== 'capture' || submitting || event.button !== 0) return;
  activePointerId = event.pointerId;
  canvas.setPointerCapture?.(event.pointerId);
  drawController.pointerDown(event.clientX, event.clientY);
});

canvas?.addEventListener('pointermove', (event) => {
  if (currentOverlayState.mode !== 'capture' || activePointerId !== event.pointerId) return;
  drawController.pointerMove(event.clientX, event.clientY);
});

const finishPointer = (event) => {
  if (activePointerId !== event.pointerId) return;
  activePointerId = null;
  canvas?.releasePointerCapture?.(event.pointerId);
  drawController.pointerUp(event.clientX, event.clientY);
};
canvas?.addEventListener('pointerup', finishPointer);
canvas?.addEventListener('pointercancel', finishPointer);

// Toolbar button delegation respecting `aria-disabled="true"`
toolbar?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('button');
  if (!btn || btn.getAttribute('aria-disabled') === 'true') return;
  const tool = btn.getAttribute('data-tool');
  if (tool) {
    drawController.setTool(tool);
    return;
  }
  const action = btn.getAttribute('data-action');
  if (action === 'undo') {
    if (drawController.undo()) announce(getCopy().statusUndone);
  } else if (action === 'clear') {
    if (drawController.clear()) announce(getCopy().statusCleared);
  } else if (action === 'submit') {
    drawController.submit();
  } else if (action === 'cancel') {
    drawController.cancel('toolbar-cancel');
  }
});

// Local keyboard navigation: Escape cancels capture ONLY inside overlay; roving tabindex fallback if focusgroup unsupported
window.addEventListener('keydown', (event) => {
  if (currentOverlayState.mode !== 'capture') return;
  drawController.handleKeyDown(event);
});

if (toolbar && !('focusGroup' in HTMLElement.prototype)) {
  const items = [...toolbar.querySelectorAll('button')];
  items.forEach((btn, idx) => { btn.tabIndex = idx === 0 ? 0 : -1; });
  toolbar.addEventListener('focusin', (event) => {
    const target = event.target;
    if (items.includes(target)) {
      items.forEach((btn) => { btn.tabIndex = btn === target ? 0 : -1; });
    }
  });
  toolbar.addEventListener('keydown', (event) => {
    const idx = items.indexOf(document.activeElement);
    if (idx < 0) return;
    const rtl = getComputedStyle(toolbar).direction === 'rtl';
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      items[nextIdx].focus();
    }
  });
}

window.addEventListener('resize', () => {
  resizeCanvasForState();
  repaint();
});

bridge?.onState?.((nextState) => {
  applyOverlayState(nextState);
});

void Promise.resolve(bridge?.ready?.()).then((initialState) => {
  if (initialState) applyOverlayState(initialState);
}).catch(() => {});
