/**
 * macOS Permission Drag Guide Renderer served from `phytory-app://shell/permission-guide.html`.
 * Communicates exclusively with `window.phytoryPermissionGuide` (dedicated minimal preload).
 */

const bridge = window.phytoryPermissionGuide;

const el = {
  statusLabel: document.getElementById('pg-status-label'),
  closeBtn: document.getElementById('pg-close-btn'),
  title: document.getElementById('pg-title'),
  dragTile: document.getElementById('pg-drag-tile'),
  appName: document.getElementById('pg-app-name'),
  directionArrow: document.getElementById('pg-direction-arrow'),
  dragHint: document.getElementById('pg-drag-hint'),
  instruction: document.getElementById('pg-instruction'),
  feedback: document.getElementById('pg-feedback'),
  finderBtn: document.getElementById('pg-finder-btn'),
  backBtn: document.getElementById('pg-back-btn'),
  live: document.getElementById('pg-live'),
};

let currentState = {
  target: 'accessibility',
  locale: 'zh',
  theme: 'archival-light',
  placement: 'right',
  appName: 'Phytory.app',
  draggable: true,
  granted: false,
  showRevealInFinder: true,
};

function getDirectionSpec(placement, isEn) {
  switch (placement) {
    case 'right':
      return {
        arrow: '←',
        sideZh: '左侧',
        sideEn: 'left',
      };
    case 'left':
      return {
        arrow: '→',
        sideZh: '右侧',
        sideEn: 'right',
      };
    case 'bottom':
      return {
        arrow: '↑',
        sideZh: '上方',
        sideEn: 'upper',
      };
    case 'top':
      return {
        arrow: '↓',
        sideZh: '下方',
        sideEn: 'lower',
      };
    default:
      return {
        arrow: '←',
        sideZh: '系统设置',
        sideEn: 'System Settings',
      };
  }
}

function renderState(next) {
  if (!next || typeof next !== 'object') return;
  currentState = { ...currentState, ...next };

  const isEn = currentState.locale === 'en';
  const isScreen = currentState.target === 'screen';
  const permLabel = isEn
    ? (isScreen ? 'Screen Recording' : 'Accessibility')
    : (isScreen ? '屏幕录制' : '辅助功能');
  const dir = getDirectionSpec(currentState.placement, isEn);

  document.documentElement.lang = isEn ? 'en' : 'zh-CN';
  document.documentElement.setAttribute('data-theme', currentState.theme || 'archival-light');
  document.documentElement.setAttribute('data-placement', currentState.placement || 'fallback');
  document.documentElement.setAttribute('data-granted', currentState.granted ? 'true' : 'false');
  document.title = isEn
    ? `Phytory — Allow ${permLabel}`
    : `Phytory — 拖拽授权${permLabel}`;

  if (el.closeBtn) {
    el.closeBtn.setAttribute('aria-label', isEn ? 'Close permission guide' : '关闭引导卡片');
    el.closeBtn.title = isEn ? 'Close (Esc)' : '关闭（Esc）';
  }
  if (el.appName) {
    el.appName.textContent = currentState.appName;
  }
  if (el.finderBtn) {
    el.finderBtn.textContent = isEn ? 'Show in Finder' : '在访达中显示';
    el.finderBtn.hidden = !currentState.showRevealInFinder;
  }
  if (el.backBtn) {
    el.backBtn.textContent = isEn ? 'Back to Phytory' : '返回 Phytory';
  }

  if (currentState.granted) {
    if (el.statusLabel) el.statusLabel.textContent = isEn ? 'Granted' : '已授权';
    if (el.title) {
      el.title.textContent = isEn
        ? `${permLabel} granted`
        : `${permLabel}已授权`;
    }
    if (el.directionArrow) el.directionArrow.textContent = '✓';
    if (el.dragHint) el.dragHint.textContent = isEn ? 'Ready to return' : '已完成授权，即将关闭';
    if (el.instruction) {
      el.instruction.textContent = isEn
        ? `${currentState.appName} now has ${permLabel} access. This guide will close automatically.`
        : `${currentState.appName} 已获得「${permLabel}」权限，此引导卡片将自动关闭。`;
    }
    if (el.dragTile) {
      el.dragTile.draggable = false;
      el.dragTile.classList.add('is-disabled');
    }
    if (el.live) {
      el.live.textContent = isEn ? `${permLabel} permission granted.` : `${permLabel}权限已授权。`;
    }
    return;
  }

  if (el.statusLabel) el.statusLabel.textContent = isEn ? 'Waiting for grant' : '等待授权';
  if (el.title) {
    el.title.textContent = isEn
      ? `Drag icon to allow ${permLabel}`
      : `拖拽图标以授权${permLabel}`;
  }
  if (el.directionArrow) {
    el.directionArrow.textContent = dir.arrow;
  }

  const canDrag = Boolean(currentState.draggable);
  if (el.dragTile) {
    el.dragTile.draggable = canDrag;
    el.dragTile.classList.toggle('is-disabled', !canDrag);
  }
  if (el.dragHint) {
    el.dragHint.textContent = canDrag
      ? (isEn
        ? (currentState.placement === 'fallback' ? 'Hold & drag into Settings list' : `Hold & drag to ${dir.sideEn} list`)
        : (currentState.placement === 'fallback' ? '按住并拖入设置列表' : `按住并拖入${dir.sideZh}列表`))
      : (isEn ? 'Use "+" in System Settings to add app' : '请在系统设置点击「+」添加应用');
  }
  if (el.instruction) {
    el.instruction.textContent = canDrag
      ? (isEn
        ? `Drag ${currentState.appName} into the ${permLabel} list and turn the switch on. This card closes automatically once granted.`
        : `将上方 ${currentState.appName} 图标拖入${dir.sideZh}「${permLabel}」列表并开启开关，授权后此卡片将自动关闭。`)
      : (isEn
        ? `Click "+" in the ${permLabel} list and select ${currentState.appName}.`
        : `在「${permLabel}」列表下方点击「+」并选择 ${currentState.appName}。`);
  }
}

function showFeedback(text) {
  if (!el.feedback) return;
  el.feedback.textContent = text;
  el.feedback.hidden = !text;
}

if (el.dragTile) {
  el.dragTile.addEventListener('dragstart', (event) => {
    event.preventDefault();
    if (!currentState.draggable || currentState.granted) return;
    showFeedback('');
    bridge?.startDrag?.();
  });

  el.dragTile.addEventListener('click', (event) => {
    if (currentState.granted) return;
    // Keyboard activation (Enter/Space produces detail === 0) opens Finder as an accessible fallback.
    if (event.detail === 0 && currentState.showRevealInFinder) {
      void bridge?.revealInFinder?.();
      return;
    }
    if (currentState.draggable) {
      const isEn = currentState.locale === 'en';
      showFeedback(
        isEn
          ? 'Press and hold, then drag this card into the System Settings list.'
          : '请按住此卡片不放，直接拖入系统设置列表。',
      );
    }
  });

  el.dragTile.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (currentState.showRevealInFinder) {
      void bridge?.revealInFinder?.();
    }
  });
}

el.finderBtn?.addEventListener('click', () => {
  void bridge?.revealInFinder?.();
});

el.backBtn?.addEventListener('click', () => {
  void bridge?.focusMainWindow?.();
});

el.closeBtn?.addEventListener('click', () => {
  void bridge?.close?.();
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    void bridge?.close?.();
  }
});

if (bridge) {
  bridge.onState((state) => {
    renderState(state);
  });
  void bridge.ready().then((initialState) => {
    renderState(initialState);
  }).catch(() => {});
}
