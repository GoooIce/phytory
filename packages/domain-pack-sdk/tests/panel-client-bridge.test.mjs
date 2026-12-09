import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { validateIsolatedPanelReturnMessage } from '../../workbench-protocols/src/report-stage/actions-and-bridge.mjs';
import {
  DEFAULT_WORKBENCH_THEME,
  PANEL_CLIENT_BRIDGE_ASSET_FILENAME,
  PANEL_CLIENT_BRIDGE_SOURCE_PATH,
  WORKBENCH_THEMES,
  createPanelClientBridge,
  isEditableOrDialogTarget,
  normalizeAssetBases,
  normalizeWorkbenchTheme,
  readPanelClientBridgeBuffer,
  resolveConfinedAssetUrl,
} from '../src/panel-client-bridge.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VALID_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * Minimal in-memory transport adapter for Isolated-Panel Client Bridge tests.
 * Exercises the bridge strictly at its public seam without browser DOM scraping.
 */
function createInMemoryBridgeTransport({
  locationHref = 'http://127.0.0.1:4173/domain-packs/neutral-pack/index.html',
  locationOrigin = 'null',
  fetchImpl = null,
  activeElement = null,
  openDialogOrPopover = false,
} = {}) {
  const listeners = new Map();
  const posted = [];
  const fetched = [];

  const parentWindow = {
    postMessage(payload, targetOrigin) {
      posted.push({
        payload: structuredClone(payload),
        targetOrigin,
      });
    },
  };

  const targetWindow = {
    parent: parentWindow,
    location: {
      origin: locationOrigin,
      href: locationHref,
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn(event);
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };

  const doc = {
    activeElement,
    querySelector(selector) {
      if (openDialogOrPopover && (selector.includes('dialog[open]') || selector.includes(':popover-open'))) {
        return { tagName: 'DIALOG' };
      }
      return null;
    },
  };

  const fetchFn = async (url, init) => {
    fetched.push({ url: String(url), init: init ?? null });
    if (typeof fetchImpl === 'function') return fetchImpl(url, init);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
      json: async () => ({ ok: true }),
      arrayBuffer: async () => Buffer.from('{"ok":true}', 'utf8').buffer,
    };
  };

  return {
    targetWindow,
    parentWindow,
    doc,
    fetchFn,
    posted,
    fetched,
    setActiveElement(el) {
      doc.activeElement = el;
    },
    setOpenDialogOrPopover(val) {
      openDialogOrPopover = Boolean(val);
    },
  };
}

describe('Domain Pack SDK: offline classic Isolated-Panel Client Bridge', () => {
  it('dual-loads cleanly as a classic browser IIFE script and as a Node ESM module with zero external dependencies', () => {
    assert.equal(PANEL_CLIENT_BRIDGE_ASSET_FILENAME, 'phytory-panel-bridge.js');
    const buf = readPanelClientBridgeBuffer();
    const raw = readFileSync(PANEL_CLIENT_BRIDGE_SOURCE_PATH, 'utf8');
    assert.equal(buf.toString('utf8'), raw);
    assert.deepEqual([...WORKBENCH_THEMES], ['archival-light', 'precision-dark', 'command-dark']);
    assert.equal(DEFAULT_WORKBENCH_THEME, 'archival-light');

    // Classic browser VM execution where window !== globalThis (e.g. sandboxed test contexts)
    const fakeWin = {};
    const vmCtx = vm.createContext({ window: fakeWin, URL });
    vm.runInContext(raw, vmCtx);
    assert.ok(vmCtx.PhytoryPanelBridge, 'globalThis.PhytoryPanelBridge must attach');
    assert.strictEqual(fakeWin.PhytoryPanelBridge, vmCtx.PhytoryPanelBridge, 'window.PhytoryPanelBridge must mirror globalThis');
    assert.equal(typeof fakeWin.PhytoryPanelBridge.createPanelClientBridge, 'function');
    assert.equal(typeof fakeWin.PhytoryPanelBridge.resolveConfinedAssetUrl, 'function');
  });

  it('completes opaque-origin handshake, adopts canonical panelId, and enforces strict parent-source and host-origin pinning', () => {
    const transport = createInMemoryBridgeTransport();
    const initEvents = [];
    const actions = [];

    const bridge = createPanelClientBridge({
      panelId: 'neutral-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      document: transport.doc,
      fetchFn: transport.fetchFn,
      onInit: (ev) => initEvents.push(ev),
      onStageAction: (ev) => actions.push(ev),
    });

    bridge.start();
    assert.equal(transport.targetWindow.listenerCount('message'), 1);
    assert.equal(transport.targetWindow.listenerCount('keydown'), 1);
    assert.equal(transport.posted.length, 1);
    assert.equal(transport.posted[0].targetOrigin, '*');
    assert.deepEqual(transport.posted[0].payload, {
      type: 'phytory:panel-ready',
      panelId: 'neutral-panel',
      readOnly: true,
    });

    // Reject spoofed non-parent WindowProxy
    transport.targetWindow.dispatch('message', {
      source: { spoofed: true },
      origin: 'http://127.0.0.1:4173',
      data: { type: 'phytory:panel-init', panelId: 'hijacked', payload: { presentationMode: true } },
    });
    assert.equal(initEvents.length, 0);
    assert.equal(bridge.getState().panelId, 'neutral-panel');
    assert.equal(bridge.getState().hostConnected, false);

    // Reject unsafe protocol origin even if source matches
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'javascript:alert(1)',
      data: { type: 'phytory:panel-init', panelId: 'bad-origin', payload: {} },
    });
    assert.equal(initEvents.length, 0);

    // Reject prototype-polluting message payload
    const toxicPayload = JSON.parse('{"type":"phytory:stage-action","action":"neutral:ping","__proto__":{"polluted":true}}');
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: toxicPayload,
    });
    assert.equal(actions.length, 0);

    // Valid host init pins concrete host origin and adopts canonical panelId
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:panel-init',
        panelId: 'neutral-stage',
        locale: 'zh',
        projectId: 'proj-1',
        theme: 'precision-dark',
        payload: {
          workspaceId: 'ws-42',
          compact: true,
          presentationMode: false,
          assetBases: {
            panel: '/domain-packs/neutral-pack/',
            datasets: '/domain-packs/neutral-pack/datasets/',
            workspace: '/domain-packs/neutral-pack/workspace/ws-42/',
          },
        },
      },
    });
    assert.equal(initEvents.length, 1);
    const st = bridge.getState();
    assert.equal(st.hostConnected, true);
    assert.equal(st.panelId, 'neutral-stage');
    assert.equal(st.pinnedHostOrigin, 'http://127.0.0.1:4173');
    assert.equal(st.locale, 'zh');
    assert.equal(st.projectId, 'proj-1');
    assert.equal(st.workspaceId, 'ws-42');
    assert.equal(st.compact, true);
    assert.equal(st.presentationMode, false);
    assert.equal(st.theme, 'precision-dark');
    assert.equal(st.hostTheme, 'precision-dark');
    assert.equal(st.themeSource, 'host');
    assert.deepEqual(st.assetBases, {
      panel: '/domain-packs/neutral-pack/',
      datasets: '/domain-packs/neutral-pack/datasets/',
      workspace: '/domain-packs/neutral-pack/workspace/ws-42/',
    });

    // Subsequent message from mismatched origin is rejected by host-origin pinning
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'https://evil.example',
      data: { type: 'phytory:stage-action', action: 'neutral-pack:focus', params: { id: 'x' } },
    });
    assert.equal(actions.length, 0);

    // Blank panelId does not clobber adopted panelId; matching pinned origin succeeds
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: { type: 'phytory:panel-init', panelId: '   ', payload: {} },
    });
    assert.equal(bridge.getState().panelId, 'neutral-stage');

    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: { type: 'phytory:stage-action', action: 'neutral-pack:focus', params: { item: 'A-1' }, readOnly: true },
    });
    assert.equal(actions.length, 1);
    assert.equal(actions[0].action, 'neutral-pack:focus');
    assert.deepEqual(actions[0].params, { item: 'A-1' });

    bridge.destroy();
    assert.equal(transport.targetWindow.listenerCount('message'), 0);
    assert.equal(transport.targetWindow.listenerCount('keydown'), 0);
  });

  it('normalizes both canonical payload.assetBases and legacy top-level msg.assetBases.*Base, compact, presentationMode, and workspaceId', () => {
    assert.deepEqual(
      normalizeAssetBases({
        panelBase: '/domain-packs/p1/',
        datasetsBase: '/domain-packs/p1/datasets/',
        workspaceBase: '/domain-packs/p1/workspace/ws-1',
      }),
      {
        panel: '/domain-packs/p1/',
        datasets: '/domain-packs/p1/datasets/',
        workspace: '/domain-packs/p1/workspace/ws-1',
      },
    );
    assert.equal(normalizeAssetBases({ workspace: 'javascript:alert(1)' }), null);
    assert.equal(normalizeAssetBases({ workspace: '//evil.example/a' }), null);
    assert.equal(normalizeAssetBases({ workspace: '/domain-packs/p1/../secret' }), null);

    const transport = createInMemoryBridgeTransport({ locationHref: '' });
    const bridge = createPanelClientBridge({
      panelId: 'legacy-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      document: transport.doc,
      fetchFn: transport.fetchFn,
    });
    bridge.start();

    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'null',
      data: {
        type: 'phytory:panel-init',
        workspaceId: 'ws-legacy',
        compact: true,
        presentationMode: true,
        assetBases: {
          panelBase: '/domain-packs/p1',
          datasetsBase: '/domain-packs/p1/datasets',
          workspaceBase: '/domain-packs/p1/workspace/ws-legacy',
        },
        payload: {},
      },
    });
    const st = bridge.getState();
    assert.equal(st.workspaceId, 'ws-legacy');
    assert.equal(st.compact, true);
    assert.equal(st.presentationMode, true);
    assert.deepEqual(st.assetBases, {
      panel: '/domain-packs/p1',
      datasets: '/domain-packs/p1/datasets',
      workspace: '/domain-packs/p1/workspace/ws-legacy',
    });
    assert.equal(
      bridge.resolveWorkspaceSceneUrl('demo-case'),
      '/domain-packs/p1/workspace/ws-legacy/.phytory/scenes/demo-case.json',
    );
    bridge.destroy();
  });

  it('enforces ADR-0023 3-theme precedence (host default, local/scene override surviving panel-init, automatic return on theme-changed)', () => {
    assert.equal(normalizeWorkbenchTheme('command-dark'), 'command-dark');
    assert.equal(normalizeWorkbenchTheme('invalid', 'archival-light'), 'archival-light');
    assert.equal(normalizeWorkbenchTheme('invalid'), null);

    const transport = createInMemoryBridgeTransport();
    const themeLog = [];
    const bridge = createPanelClientBridge({
      panelId: 'theme-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      onThemeChange: (theme, meta) => themeLog.push({ theme, source: meta.source, hostTheme: meta.hostTheme }),
    });
    bridge.start();

    // Default archival-light following host
    assert.equal(bridge.getState().theme, 'archival-light');
    assert.equal(bridge.getState().themeSource, 'host');

    // Initial panel-init adopts host theme
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'phytory-app://app',
      data: { type: 'phytory:panel-init', panelId: 'theme-panel', theme: 'precision-dark', payload: {} },
    });
    assert.equal(bridge.getState().theme, 'precision-dark');
    assert.equal(bridge.getState().hostTheme, 'precision-dark');
    assert.equal(bridge.getState().themeSource, 'host');

    // Temporary local/scene override survives subsequent host panel-init re-broadcasts
    assert.equal(bridge.setTheme('command-dark', 'local'), true);
    assert.equal(bridge.setTheme('not-a-theme', 'local'), false);
    assert.equal(bridge.getState().theme, 'command-dark');
    assert.equal(bridge.getState().themeSource, 'local');

    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'phytory-app://app',
      data: { type: 'phytory:panel-init', panelId: 'theme-panel', theme: 'archival-light', payload: { presentationMode: true } },
    });
    assert.equal(bridge.getState().hostTheme, 'archival-light');
    assert.equal(bridge.getState().theme, 'command-dark', 'panel-init re-broadcast must preserve local override');
    assert.equal(bridge.getState().themeSource, 'local');

    // Explicit payload.theme sets scene override
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'phytory-app://app',
      data: { type: 'phytory:panel-init', panelId: 'theme-panel', theme: 'archival-light', payload: { theme: 'precision-dark' } },
    });
    assert.equal(bridge.getState().theme, 'precision-dark');
    assert.equal(bridge.getState().themeSource, 'scene');

    // Explicit host phytory:theme-changed ALWAYS returns panel to host sync
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'phytory-app://app',
      data: { type: 'phytory:theme-changed', panelId: 'theme-panel', theme: 'archival-light', readOnly: true },
    });
    assert.equal(bridge.getState().theme, 'archival-light');
    assert.equal(bridge.getState().hostTheme, 'archival-light');
    assert.equal(bridge.getState().themeSource, 'host');
    assert.equal(themeLog.at(-1).theme, 'archival-light');
    assert.equal(themeLog.at(-1).source, 'host');

    // Now subsequent panel-init follows host theme again
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'phytory-app://app',
      data: { type: 'phytory:panel-init', panelId: 'theme-panel', theme: 'command-dark', payload: {} },
    });
    assert.equal(bridge.getState().theme, 'command-dark');
    assert.equal(bridge.getState().themeSource, 'host');

    bridge.destroy();
  });

  it('exits Presentation Mode on Escape while respecting editable elements, open dialogs/popovers, modifiers, and custom guards', () => {
    const transport = createInMemoryBridgeTransport();
    let customPopoverOpen = false;
    const bridge = createPanelClientBridge({
      panelId: 'pres-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      document: transport.doc,
      shouldIgnoreEscape: () => customPopoverOpen,
    });
    bridge.start();

    // Enter presentation mode from host
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: { type: 'phytory:panel-init', panelId: 'pres-panel', payload: { presentationMode: true } },
    });
    assert.equal(bridge.getState().presentationMode, true);

    const makeKeyEv = (overrides = {}) => {
      let prevented = false;
      return {
        key: 'Escape',
        defaultPrevented: false,
        isComposing: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        target: null,
        preventDefault() {
          prevented = true;
        },
        get wasPrevented() {
          return prevented;
        },
        ...overrides,
      };
    };

    // 1. Editable elements (<input type="text">, <textarea>, <select>, contentEditable) must NOT exit presentation mode
    for (const target of [
      { tagName: 'INPUT', type: 'text' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      assert.equal(isEditableOrDialogTarget({ target }, transport.doc), true);
      const ev = makeKeyEv({ target });
      transport.targetWindow.dispatch('keydown', ev);
      assert.equal(ev.wasPrevented, false);
      assert.equal(bridge.getState().presentationMode, true);
    }

    // 2. Open dialog / popover or custom guard must NOT exit presentation mode
    transport.setOpenDialogOrPopover(true);
    const dlgEv = makeKeyEv();
    transport.targetWindow.dispatch('keydown', dlgEv);
    assert.equal(dlgEv.wasPrevented, false);
    assert.equal(bridge.getState().presentationMode, true);
    transport.setOpenDialogOrPopover(false);

    customPopoverOpen = true;
    const customEv = makeKeyEv();
    transport.targetWindow.dispatch('keydown', customEv);
    assert.equal(customEv.wasPrevented, false);
    assert.equal(bridge.getState().presentationMode, true);
    customPopoverOpen = false;

    // 3. Modified or composing Escape must NOT exit
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
      const ev = makeKeyEv(mod);
      transport.targetWindow.dispatch('keydown', ev);
      assert.equal(bridge.getState().presentationMode, true);
    }

    // 4. Plain Escape exits Presentation Mode cleanly and emits valid read-only message
    const exitEv = makeKeyEv();
    transport.targetWindow.dispatch('keydown', exitEv);
    assert.equal(exitEv.wasPrevented, true);
    assert.equal(bridge.getState().presentationMode, false);
    const presMsg = transport.posted.find((m) => m.payload.type === 'phytory:stage-presentation');
    assert.deepEqual(presMsg.payload, {
      type: 'phytory:stage-presentation',
      panelId: 'pres-panel',
      active: false,
      readOnly: true,
    });
    const check = validateIsolatedPanelReturnMessage(presMsg.payload, { expectedPanelId: 'pres-panel' });
    assert.equal(check.ok, true, check.error);

    // 5. Subsequent Escape when not presenting is a no-op
    const countBefore = transport.posted.length;
    transport.targetWindow.dispatch('keydown', makeKeyEv());
    assert.equal(transport.posted.length, countBefore);

    bridge.destroy();
  });

  it('joins Confined Asset Route URLs safely and rejects path traversal, percent-encoded escapes, backslashes, and foreign protocols', () => {
    const loc = 'http://127.0.0.1:4173/domain-packs/neutral-pack/index.html';
    assert.equal(
      resolveConfinedAssetUrl('/domain-packs/neutral-pack/', 'assets/mesh.glb', { locationHref: loc }),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/assets/mesh.glb',
    );
    assert.equal(
      resolveConfinedAssetUrl('/domain-packs/neutral-pack/workspace/ws-1/', '.phytory/scenes/s1.json', { locationHref: loc }),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/workspace/ws-1/.phytory/scenes/s1.json',
    );
    assert.equal(
      resolveConfinedAssetUrl('/domain-packs/neutral-pack/workspace/ws-1', 'charts/u.png', { locationHref: '' }),
      '/domain-packs/neutral-pack/workspace/ws-1/charts/u.png',
    );

    const hostileRelPaths = [
      '../manifest.json',
      'a/../../etc/passwd',
      '%2e%2e/secret.json',
      '%252e%252e/secret.json',
      'a\\b\\c.png',
      'a/%5c/b.png',
      'https://evil.example/x.glb',
      'javascript:alert(1)',
      '//evil.example/x.png',
      '/etc/passwd',
      'a//b.png',
      'file.png?leak=1',
      'file.png#hash',
      'bad\x00.png',
      '',
    ];
    for (const bad of hostileRelPaths) {
      assert.equal(
        resolveConfinedAssetUrl('/domain-packs/neutral-pack/workspace/ws-1/', bad, { locationHref: loc }),
        null,
        `Hostile relative path must be rejected: ${JSON.stringify(bad)}`,
      );
    }

    const transport = createInMemoryBridgeTransport({ locationHref: loc });
    const bridge = createPanelClientBridge({
      panelId: 'asset-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      fetchFn: transport.fetchFn,
    });
    bridge.start();
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:panel-init',
        panelId: 'asset-panel',
        payload: {
          workspaceId: 'ws-1',
          assetBases: {
            panel: '/domain-packs/neutral-pack/',
            datasets: '/domain-packs/neutral-pack/datasets/',
            workspace: '/domain-packs/neutral-pack/workspace/ws-1/',
          },
        },
      },
    });

    assert.equal(
      bridge.resolvePanelUrl('icon.svg'),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/icon.svg',
    );
    assert.equal(
      bridge.resolveDatasetUrl('ref-slot', 'models/item.glb'),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/datasets/ref-slot/models/item.glb',
    );
    assert.equal(
      bridge.resolveDatasetUrl('ref-slot/models/item.glb'),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/datasets/ref-slot/models/item.glb',
    );
    assert.equal(bridge.resolveDatasetUrl('../bad-slot', 'models/item.glb'), null);
    assert.equal(bridge.resolveDatasetUrl('ref-slot', '.hidden/secret.json'), null);
    assert.equal(
      bridge.resolveWorkspaceUrl('.phytory/scenes/case-1.json'),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/workspace/ws-1/.phytory/scenes/case-1.json',
    );
    assert.equal(
      bridge.resolveWorkspaceSceneUrl('case-1'),
      'http://127.0.0.1:4173/domain-packs/neutral-pack/workspace/ws-1/.phytory/scenes/case-1.json',
    );
    assert.equal(bridge.resolveWorkspaceSceneUrl('../escape'), null);
    assert.equal(bridge.resolveWorkspaceUrl('.phytory/human-records/ledger.json'), null);
    assert.equal(bridge.resolveWorkspaceUrl('.phytory/human-decisions/ledger.json'), null);

    bridge.destroy();
  });

  it('emits MIT-Base-valid read-only return events and handles phytory:export-image-result acknowledgements', () => {
    const transport = createInMemoryBridgeTransport();
    const acks = [];
    const bridge = createPanelClientBridge({
      panelId: 'return-panel',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      onExportImageResult: (ack) => acks.push(ack),
    });
    bridge.start();

    // Adopt Session Mode panelId
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: { type: 'phytory:panel-init', panelId: 'neutral-stage-preset', payload: {} },
    });

    const r1 = bridge.sendStageSelect({
      focusEntity: { key: 'item_id', value: 'ITEM-01', label: 'Neutral Item 01' },
    });
    const r2 = bridge.sendStageCite({
      citation: {
        title: 'Neutral Observation',
        summary: 'Read-only observation from isolated panel.',
        entityId: 'ITEM-01',
        entityLabel: 'Neutral Item 01',
      },
      draftPrompt: 'Review ITEM-01.',
    });
    const r3 = bridge.sendStageSendCanvas({
      id: 'neutral-stage-preset',
      title: 'Frozen Neutral Snapshot',
      badge: 'Snapshot',
      blocks: [
        { id: 'blk-1', kind: 'summary', title: 'Summary', markdown: 'Read-only frozen snapshot.' },
      ],
      provenance: { panelId: 'neutral-stage-preset' },
    });
    const r4 = bridge.requestPresentation(true, { notice: 'Presentation active' });
    const r5 = bridge.sendExportImage({
      filename: 'neutral-card.png',
      dataUrl: VALID_PNG_DATA_URL,
    });

    for (const res of [r1, r2, r3, r4, r5]) {
      assert.equal(res.ok, true);
      assert.equal(res.posted, true);
      const v = validateIsolatedPanelReturnMessage(res.message, {
        expectedPanelId: 'neutral-stage-preset',
        sharedFilterDefs: [],
      });
      assert.equal(v.ok, true, `MIT Base rejected ${res.message.type}: ${v.error}`);
    }

    // Reject invalid export-image inputs fail-closed
    assert.equal(bridge.sendExportImage({ filename: '../escape.png', dataUrl: VALID_PNG_DATA_URL }).ok, false);
    assert.equal(bridge.sendExportImage({ filename: 'card.jpg', dataUrl: VALID_PNG_DATA_URL }).ok, false);
    assert.equal(bridge.sendExportImage({ filename: 'card.png', dataUrl: 'data:text/html;base64,AAAA' }).ok, false);

    // Export ack listener ignores mismatched panelId and delivers matching ok/error acks
    const extraAcks = [];
    const unsubscribe = bridge.onExportImageResult((ack) => extraAcks.push(ack));

    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:export-image-result',
        panelId: 'other-panel',
        ok: true,
        filename: 'other.png',
        readOnly: true,
      },
    });
    assert.equal(acks.length, 0);

    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:export-image-result',
        panelId: 'neutral-stage-preset',
        ok: true,
        filename: 'neutral-card.png',
        readOnly: true,
      },
    });
    assert.equal(acks.length, 1);
    assert.equal(acks[0].ok, true);
    assert.equal(acks[0].filename, 'neutral-card.png');
    assert.equal(extraAcks.length, 1);

    unsubscribe();
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:export-image-result',
        panelId: 'neutral-stage-preset',
        ok: false,
        filename: 'neutral-card.png',
        error: 'Download cancelled',
        readOnly: true,
      },
    });
    assert.equal(acks.length, 2);
    assert.equal(acks[1].ok, false);
    assert.equal(acks[1].error, 'Download cancelled');
    assert.equal(extraAcks.length, 1, 'Unsubscribed listener must not receive further acks');

    bridge.destroy();
  });

  it('handles cross-realm VM payloads, explicit expectedHostOrigin pre-pinning, fetchConfinedAsset, and stage-select validation', async () => {
    // 1. Cross-realm VM object passed into classic browser bridge
    const raw = readFileSync(PANEL_CLIENT_BRIDGE_SOURCE_PATH, 'utf8');
    const transport = createInMemoryBridgeTransport();
    const vmCtx = vm.createContext({ window: transport.targetWindow, URL, Headers });
    vm.runInContext(raw, vmCtx);

    const vmInits = [];
    const vmBridge = vmCtx.PhytoryPanelBridge.createPanelClientBridge({
      panelId: 'vm-panel',
      expectedHostOrigin: 'http://127.0.0.1:4173',
      targetWindow: transport.targetWindow,
      parentWindow: transport.parentWindow,
      document: transport.doc,
      fetchFn: transport.fetchFn,
      onInit: (ev) => vmInits.push(ev),
    });
    vmBridge.start();

    // Pre-pinned expectedHostOrigin rejects mismatched origin even on first init
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'https://untrusted.example',
      data: { type: 'phytory:panel-init', panelId: 'evil', payload: {} },
    });
    assert.equal(vmInits.length, 0);

    // Matching origin with outer-realm object literal succeeds across VM realms
    transport.targetWindow.dispatch('message', {
      source: transport.parentWindow,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:panel-init',
        panelId: 'vm-adopted',
        payload: {
          workspaceId: 'ws-vm',
          assetBases: { workspace: '/domain-packs/neutral-pack/workspace/ws-vm/' },
        },
      },
    });
    assert.equal(vmInits.length, 1);
    assert.equal(vmBridge.getState().panelId, 'vm-adopted');

    // fetchConfinedAsset invokes injected fetchFn
    const sceneUrl = vmBridge.resolveWorkspaceSceneUrl('demo-1');
    const res = await vmBridge.fetchConfinedAsset(sceneUrl);
    assert.equal(res.ok, true);
    assert.equal(transport.fetched[0].url, 'http://127.0.0.1:4173/domain-packs/neutral-pack/workspace/ws-vm/.phytory/scenes/demo-1.json');

    // sendStageSelect rejects empty payload and preserves explicit sharedFilters without adding undefined keys
    assert.equal(vmBridge.sendStageSelect({}).ok, false);
    const withFilters = vmBridge.sendStageSelect({ sharedFilters: { region: 'north' } });
    assert.equal(withFilters.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(withFilters.message, 'focusEntity'), false);
    assert.deepEqual(withFilters.message.sharedFilters, { region: 'north' });

    vmBridge.destroy();
  });
});
