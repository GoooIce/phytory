/**
 * Neutral Smoke Fixture Isolated Panel adapter built on the Domain Pack SDK
 * offline classic Isolated-Panel Client Bridge (`./phytory-panel-bridge.js`).
 */
(function () {
  'use strict';

  var sdkBridge =
    (typeof window !== 'undefined' && window.PhytoryPanelBridge) ||
    (typeof globalThis !== 'undefined' && globalThis.PhytoryPanelBridge);
  if (!sdkBridge || typeof sdkBridge.createPanelClientBridge !== 'function') {
    return;
  }

  var lastStageAction = null;
  var $ = function (id) {
    return typeof document !== 'undefined' && document.getElementById
      ? document.getElementById(id)
      : null;
  };

  function setText(id, value) {
    var el = $(id);
    if (el) el.textContent = value;
  }

  function renderState(st) {
    if (
      typeof document !== 'undefined' &&
      document.documentElement &&
      typeof document.documentElement.setAttribute === 'function'
    ) {
      document.documentElement.setAttribute('data-theme', st.theme);
    }
    setText('status', '已连接宿主：' + st.panelId);
    setText('presentation-badge', st.presentationMode ? '演示态 · Esc 退出' : '标准模式');
    setText('btn-toggle-presentation', st.presentationMode ? '退出演示态' : '进入演示态');
    setText('meta-panel-id', st.panelId);
    setText('meta-workspace-id', st.workspaceId || '—');
    setText('meta-theme', st.theme);
    setText('meta-presentation-mode', String(Boolean(st.presentationMode)));
    setText('meta-base-panel', (st.assetBases && st.assetBases.panel) || '—');
    setText('meta-base-datasets', (st.assetBases && st.assetBases.datasets) || '—');
    setText('meta-base-workspace', (st.assetBases && st.assetBases.workspace) || '—');
    setText('meta-stage-action', lastStageAction || '—');
  }

  var bridge = sdkBridge.createPanelClientBridge({
    panelId: 'smoke-panel',
    optimisticPresentation: false,
    onInit: function (_initEv, st) {
      renderState(st);
    },
    onThemeChange: function (_theme, _meta, st) {
      renderState(st);
    },
    onStageAction: function (actionEv, st) {
      lastStageAction = actionEv.action;
      renderState(st);
    },
  });

  async function fetchConfined(targetUrl, label) {
    var resultEl = $('asset-result');
    if (!targetUrl) {
      if (resultEl) resultEl.textContent = label + '：未配置有效的受控资产基址或路径';
      return { ok: false, error: 'missing_base_or_path' };
    }
    try {
      var res = await bridge.fetchConfinedAsset(targetUrl, { method: 'GET' });
      var contentType =
        res.headers && typeof res.headers.get === 'function'
          ? res.headers.get('content-type') || 'unknown'
          : 'unknown';
      var buf = await res.arrayBuffer();
      var summary = [
        label + ': HTTP ' + res.status,
        'url=' + targetUrl,
        'content-type=' + contentType,
        'bytes=' + buf.byteLength,
      ].join(' | ');
      if (resultEl) resultEl.textContent = summary;
      return { ok: res.ok, status: res.status, contentType: contentType, byteLength: buf.byteLength, url: targetUrl };
    } catch (err) {
      var message = err && err.message ? err.message : String(err);
      if (resultEl) resultEl.textContent = label + ' 读取失败：' + message;
      return { ok: false, error: message };
    }
  }

  var toggleBtn = $('btn-toggle-presentation');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () {
      var nextActive = !bridge.getState().presentationMode;
      bridge.requestPresentation(
        nextActive,
        nextActive ? { notice: '演示态 · 烟测微面板仅供展示参考' } : undefined,
      );
    });
  }

  var selectBtn = $('btn-stage-select');
  if (selectBtn) {
    selectBtn.addEventListener('click', function () {
      bridge.sendStageSelect({
        focusEntity: { key: 'item_id', value: 'SMOKE-01', label: '中性样本 SMOKE-01' },
      });
    });
  }

  var citeBtn = $('btn-stage-cite');
  if (citeBtn) {
    citeBtn.addEventListener('click', function () {
      bridge.sendStageCite({
        citation: {
          title: '中性烟测隔离面板观察',
          summary: '来自沙箱微面板的只读引用摘录（草稿态，需人工确认发送）。',
          entityId: 'SMOKE-01',
          entityLabel: '中性样本 SMOKE-01',
        },
        draftPrompt: '请结合中性烟测面板中 SMOKE-01 的观察继续核对。',
      });
    });
  }

  var sendCanvasBtn = $('btn-stage-send-canvas');
  if (sendCanvasBtn) {
    sendCanvasBtn.addEventListener('click', function () {
      var st = bridge.getState();
      bridge.sendStageSendCanvas({
        id: 'smoke-stage-panel',
        title: '中性烟测面板冻结快照',
        badge: '烟测快照',
        blocks: [
          {
            id: 'smoke-summary-1',
            kind: 'summary',
            title: '冻结视图摘要',
            markdown: '只读中性面板冻结快照，用于验证画布视角回放与演示态往返。',
          },
        ],
        provenance: {
          panelId: st.panelId,
          workspaceId: st.workspaceId || 'unbound',
        },
      });
    });
  }

  var fetchDatasetBtn = $('btn-fetch-dataset');
  if (fetchDatasetBtn) {
    fetchDatasetBtn.addEventListener('click', function () {
      var input = $('dataset-rel-path');
      var rel = input && typeof input.value === 'string' ? input.value : '';
      void fetchConfined(bridge.resolveDatasetUrl(rel), '受控数据包资产');
    });
  }

  var fetchWorkspaceBtn = $('btn-fetch-workspace');
  if (fetchWorkspaceBtn) {
    fetchWorkspaceBtn.addEventListener('click', function () {
      var input = $('workspace-rel-path');
      var rel = input && typeof input.value === 'string' ? input.value : '';
      void fetchConfined(bridge.resolveWorkspaceUrl(rel), '受控工作区资产');
    });
  }

  bridge.start();
})();
