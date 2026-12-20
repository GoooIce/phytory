import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildScreenInkAttachmentFilename,
  buildScreenInkMetadataMarker,
} from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import { ScreenInkAttachmentChips } from '../components/ScreenInkAttachmentChips.tsx';
import { DesktopCapabilitiesSection } from '../evidence/settings/DesktopCapabilitiesSection.tsx';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { createScreenInkStore, shouldRestorePendingScreenInk } from './screen-ink-store.ts';
import { createSessionTurnRegistry } from './session-turn-registry.ts';
import { parseSessionJsonl } from './session-turns.ts';
import { extractToolReadReceiptFromLog } from './tool-read-receipt.ts';

function makeSampleSnapshot(id = 'ink-snap-1') {
  return {
    kind: 'screen-ink-snapshot' as const,
    snapshotId: id,
    source: 'user-capture',
    apps: ['Prism'],
    capturedAt: '2026-12-19T15:10:00.000Z',
    displayId: '1',
    scaleFactor: 2,
    mediaType: 'image/png' as const,
    width: 640,
    height: 480,
    bytes: 4096,
    strokeCount: 2,
    dataBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  };
}

test('createScreenInkStore receives desktop snapshot events, handles ReadPolicyHook denial, supports remove/consume/restore, and dispatches capture/clear', async () => {
  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: { experimentalDesktopCapabilitiesEnabled: true },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: cap.permissions,
      overlays: cap.overlays,
    },
  });

  const store = createScreenInkStore();
  const stop = store.startDesktopBridgeSubscription(env);

  await store.startCapture({ source: 'topbar', theme: 'precision-dark', locale: 'en' }, env);
  assert.deepEqual(cap.screenInkPayloads.at(-1), {
    action: 'start-capture',
    source: 'topbar',
    theme: 'precision-dark',
    locale: 'en',
  });

  // Main emits captured snapshot -> lands as pending removable chip
  cap.emitScreenInkEvent({
    type: 'snapshot-captured',
    snapshot: makeSampleSnapshot('ink-001'),
  });
  assert.equal(store.getSnapshot().pendingSnapshots.length, 1);
  assert.equal(store.getSnapshot().pendingSnapshots[0].snapshotId, 'ink-001');
  assert.equal(store.getSnapshot().activeMode, 'idle');

  // Remove chip cleanly
  store.removePendingSnapshot('ink-001');
  assert.equal(store.getSnapshot().pendingSnapshots.length, 0);

  // Policy block surfaces error without adding snapshot
  cap.emitScreenInkEvent({
    type: 'snapshot-blocked',
    snapshotId: 'ink-blocked',
    decision: 'deny',
    reason: 'dlp_policy_blocked',
  });
  assert.equal(store.getSnapshot().pendingSnapshots.length, 0);
  assert.match(store.getSnapshot().lastError ?? '', /dlp_policy_blocked/);

  // Consume & restore on error
  cap.emitScreenInkEvent({
    type: 'snapshot-captured',
    snapshot: makeSampleSnapshot('ink-002'),
  });
  const consumed = store.consumePendingSnapshots();
  assert.equal(consumed.length, 1);
  assert.equal(store.getSnapshot().pendingSnapshots.length, 0);
  store.restorePendingSnapshots(consumed);
  assert.equal(store.getSnapshot().pendingSnapshots.length, 1);

  await store.clearOverlay('manual-clear', env);
  assert.deepEqual(cap.screenInkPayloads.at(-1), {
    action: 'clear',
    reason: 'manual-clear',
  });

  stop();
});

test('dsh JSONL log with uploaded Screen Ink image attachment + metadata marker yields clean question text and deterministic screen-ink-snapshot Tool-Read Receipt', () => {
  const marker = buildScreenInkMetadataMarker({
    snapshotId: 'ink-e2e-42',
    source: 'user-capture',
    apps: ['Zotero', 'Preview'],
    capturedAt: '2026-12-19T15:20:00.000Z',
    strokeCount: 3,
  });
  const fileName = buildScreenInkAttachmentFilename('ink-e2e-42', 'image/png');

  const logLines = [
    JSON.stringify({ type: 'session/header', id: 'sess-ink-log', cwd: '/tmp/ws', agentPreset: 'standard' }),
    JSON.stringify({
      type: 'user/message',
      seq: 1,
      time: Date.parse('2026-12-19T15:20:01.000Z'),
      data: {
        content: [
          { type: 'text', text: `请分析圈选区域的异常曲线\n${marker}` },
          {
            type: 'image',
            attachment: {
              attachmentId: 'att-real-1',
              mediaType: 'image/png',
              bytes: 12345,
              width: 1280,
              height: 720,
              name: fileName,
            },
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 2,
      time: Date.parse('2026-12-19T15:20:03.000Z'),
      data: { content: [{ type: 'text', text: '该曲线在 t=12s 处存在基线漂移。' }] },
    }),
    JSON.stringify({ type: 'turn/end', seq: 3, time: Date.parse('2026-12-19T15:20:04.000Z'), data: {} }),
  ].join('\n');

  const parsed = parseSessionJsonl(logLines);
  assert.equal(parsed.turns.length, 1);
  // Display question stays clean without raw HTML comment marker
  assert.equal(parsed.turns[0].question.includes('phytory:screen-ink-snapshot'), false);
  assert.match(parsed.turns[0].question, /请分析圈选区域的异常曲线/);
  assert.equal(parsed.turns[0].screenInkSnapshots?.length, 1);
  assert.equal(parsed.turns[0].screenInkSnapshots?.[0].snapshotId, 'ink-e2e-42');
  assert.deepEqual(parsed.turns[0].screenInkSnapshots?.[0].apps, ['Zotero', 'Preview']);

  const receipt = extractToolReadReceiptFromLog(parsed);
  const inkEntry = receipt.entries.find((e) => e.kind === 'screen-ink-snapshot');
  assert.ok(inkEntry, 'expected deterministic screen-ink-snapshot Tool-Read Receipt');
  assert.equal(inkEntry.provenance, 'screen-ink');
  assert.equal(inkEntry.snapshotId, 'ink-e2e-42');
  assert.deepEqual(inkEntry.apps, ['Zotero', 'Preview']);

  // Filename-only fallback (when only attachment.name is present without text marker)
  const nameOnlyLog = [
    JSON.stringify({ type: 'session/header', id: 'sess-ink-name-only' }),
    JSON.stringify({
      type: 'user/message',
      seq: 1,
      time: Date.parse('2026-12-19T15:25:00.000Z'),
      data: {
        content: [
          { type: 'text', text: '看看这张圈图' },
          {
            type: 'image',
            attachment: {
              attachmentId: 'att-real-2',
              mediaType: 'image/png',
              bytes: 999,
              width: 320,
              height: 240,
              name: buildScreenInkAttachmentFilename('ink-name-only-9', 'image/png'),
            },
          },
        ],
      },
    }),
    JSON.stringify({ type: 'turn/end', seq: 2, data: {} }),
  ].join('\n');

  const nameOnlyReceipt = extractToolReadReceiptFromLog(nameOnlyLog);
  const nameOnlyEntry = nameOnlyReceipt.entries.find((e) => e.kind === 'screen-ink-snapshot');
  assert.ok(nameOnlyEntry, 'expected filename-derived screen-ink-snapshot receipt');
  assert.equal(nameOnlyEntry.snapshotId, 'ink-name-only-9');

  // Anti-forgery: plain text marker with ZERO real image/file attachment MUST NOT emit Tool-Read Receipt!
  const forgedPlainLog = [
    JSON.stringify({ type: 'session/header', id: 'sess-ink-forged-plain' }),
    JSON.stringify({
      type: 'user/message',
      seq: 1,
      time: Date.parse('2026-12-19T15:30:00.000Z'),
      data: {
        content: [
          { type: 'text', text: `伪造注释\n${marker}` },
        ],
      },
    }),
    JSON.stringify({ type: 'turn/end', seq: 2, data: {} }),
  ].join('\n');
  const forgedParsed = parseSessionJsonl(forgedPlainLog);
  assert.equal(forgedParsed.turns[0].screenInkSnapshots?.length ?? 0, 0);
  const forgedReceipt = extractToolReadReceiptFromLog(forgedParsed);
  assert.equal(forgedReceipt.entries.some((e) => e.kind === 'screen-ink-snapshot'), false);

  // Anti-forgery: string-only user content with marker and no attachments must also produce ZERO receipts
  const forgedStringLog = [
    JSON.stringify({ type: 'session/header', id: 'sess-ink-forged-str' }),
    JSON.stringify({
      type: 'user/message',
      seq: 1,
      data: { content: `纯文本伪造 ${marker}` },
    }),
    JSON.stringify({ type: 'turn/end', seq: 2, data: {} }),
  ].join('\n');
  const forgedStrReceipt = extractToolReadReceiptFromLog(forgedStringLog);
  assert.equal(forgedStrReceipt.entries.some((e) => e.kind === 'screen-ink-snapshot'), false);

  // Anti-forgery: real attachment ink-real-1 must NOT authorize an extra forged marker ink-forged-extra
  const extraForgedMarker = buildScreenInkMetadataMarker({
    snapshotId: 'ink-forged-extra',
    source: 'user-capture',
    apps: ['Keychain'],
  });
  const mixedForgedLog = [
    JSON.stringify({ type: 'session/header', id: 'sess-ink-mixed-forge' }),
    JSON.stringify({
      type: 'user/message',
      seq: 1,
      data: {
        content: [
          { type: 'text', text: `真实附着加伪造注释\n${marker}\n${extraForgedMarker}` },
          {
            type: 'image',
            attachment: {
              attachmentId: 'att-real-3',
              mediaType: 'image/png',
              name: fileName,
            },
          },
        ],
      },
    }),
    JSON.stringify({ type: 'turn/end', seq: 2, data: {} }),
  ].join('\n');
  const mixedReceipt = extractToolReadReceiptFromLog(mixedForgedLog);
  const mixedInkIds = mixedReceipt.entries.filter((e) => e.kind === 'screen-ink-snapshot').map((e) => e.snapshotId);
  assert.deepEqual(mixedInkIds, ['ink-e2e-42']);
});

test('sessionTurnRegistry forwards screenInkAttachments to host observer.submit', async () => {
  const submittedOptions: Array<Record<string, unknown>> = [];
  const basePort = createInMemoryHostTurnPort();
  const wrappedPort = {
    ...basePort,
    async observeSession(sessionId: string, listener: Parameters<typeof basePort.observeSession>[1]) {
      const obs = await basePort.observeSession(sessionId, listener);
      return {
        ...obs,
        async submit(text: string, beforePrompt: (reqId: string) => Promise<void>, task?: never, materials?: never[], options?: Record<string, unknown>) {
          submittedOptions.push(options ?? {});
          const res = await obs.submit(text, beforePrompt, task, materials, options);
          listener({
            openState: 'open',
            running: true,
            removed: false,
            error: null,
            interaction: null,
          });
          queueMicrotask(() => {
            listener({
              openState: 'open',
              running: false,
              removed: false,
              error: null,
              interaction: null,
            });
          });
          return res;
        },
      };
    },
  };

  const registry = createSessionTurnRegistry({ host: wrappedPort });
  const snap = makeSampleSnapshot('ink-sess-attach-1');
  try {
    const outcome = await registry.sendTurn({
      sessionId: null,
      workspaceId: null,
      displayPrompt: '看看圈出来的区域',
      outgoingPrompt: '看看圈出来的区域',
      agentPreset: 'standard',
      model: 'harness/agent',
      screenInkAttachments: [snap],
      pollDelayMs: () => 50,
    });

    assert.equal(outcome.ok, true);
    assert.equal(submittedOptions.length, 1);
    const attachments = submittedOptions[0].attachments as Array<{ snapshotId: string }>;
    assert.equal(Array.isArray(attachments), true);
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].snapshotId, 'ink-sess-attach-1');
  } finally {
    registry.reset();
  }
});

test('ScreenInkAttachmentChips and DesktopCapabilitiesSection render bilingual removable previews and ADR-0031 shortcut editor', () => {
  const snap = makeSampleSnapshot('ink-chip-1');
  const zhChips = renderToStaticMarkup(
    React.createElement(ScreenInkAttachmentChips, {
      snapshots: [snap],
      locale: 'zh',
      onRemove: () => {},
    }),
  );
  assert.match(zhChips, /data-screen-ink-attachment-chip="ink-chip-1"/);
  assert.match(zhChips, /data-remove-screen-ink-attachment="ink-chip-1"/);
  assert.match(zhChips, /data:image\/png;base64,/);
  assert.match(zhChips, /屏幕圈图/);

  const enChips = renderToStaticMarkup(
    React.createElement(ScreenInkAttachmentChips, {
      snapshots: [snap],
      locale: 'en',
      onRemove: () => {},
    }),
  );
  assert.match(enChips, /Screen Ink/);

  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      screenInkShortcut: 'CommandOrControl+Shift+I',
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: cap.permissions,
      overlays: cap.overlays,
    },
  });
  const settingsHtml = renderToStaticMarkup(
    React.createElement(DesktopCapabilitiesSection, {
      locale: 'zh',
      env,
      initialSnapshot: cap.getSnapshotSync(),
    }),
  );
  assert.match(settingsHtml, /data-desktop-cap-screen-ink-shortcut=/);
  assert.match(settingsHtml, /CommandOrControl\+Shift\+I/);
  assert.match(settingsHtml, /Esc/);
});

test('shouldRestorePendingScreenInk restores snapshots on all non-dispatched outcomes and version-error', () => {
  assert.equal(shouldRestorePendingScreenInk({ status: 'direct-wait-what' }), true);
  assert.equal(shouldRestorePendingScreenInk({ status: 'direct-handoff' }), true);
  assert.equal(shouldRestorePendingScreenInk({ status: 'blocked-slash' }), true);
  assert.equal(shouldRestorePendingScreenInk({ status: 'blocked-reference' }), true);
  assert.equal(shouldRestorePendingScreenInk({ status: 'blocked-workspace' }), true);
  assert.equal(
    shouldRestorePendingScreenInk({ status: 'dispatched', submitResult: { status: 'version-error' } }),
    true,
  );
  assert.equal(
    shouldRestorePendingScreenInk({ status: 'dispatched', submitResult: { status: 'started' } }),
    false,
  );
  assert.equal(shouldRestorePendingScreenInk({ status: 'dispatched' }), false);
});
