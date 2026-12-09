/**
 * Direct in-process interface tests for the unified Local Redaction Gate Policy
 * & Dispatch-Envelope module (ADR-0022, ADR-0024 C02, Ticket #197, CODING_STANDARDS.md).
 *
 * Tests cross the public policy seam directly (zero React/DOM, zero test-only props)
 * and verify:
 *   1. Requirement resolution across Domain Modes, Domain Quick Tasks, explicit slash
 *      overrides, builtin preset fallback, and manual arming.
 *   2. Pending preview state machine (open, add/dedupe/remove custom terms, TOCTOU hash
 *      updates, confirm with separate display/outgoing text, empty-payload fail-closed).
 *   3. Error-recovery re-arming preserving armed redaction gate, draft text, and
 *      quickTaskId without clobbering brand-new user typing.
 *   4. Canvas wired Reference Source / Source Excerpt collection & exclusion (blocking
 *      images/PDFs/3D/binary excerpts while preserving tabular/text Reference Sources).
 *   5. Confirmed queued draft immutability predicate, persisted queued-branch gate
 *      preparation, store-tick/reload restoration, and TOCTOU hash verification.
 *   6. Fail-closed preflight & sealed dispatch envelope across all 5 dispatch track
 *      contracts (unconfirmed rejection, TOCTOU hash mismatch, explicit attachment
 *      rejection vs compiled attachment stripping, and idempotent prompt/display scrubbing).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { LocalRedactionGateError } from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { decodeGraph } from './model.ts';
import {
  assertQueuedRedactionTextUnchanged,
  collectCanvasWiredRedactionSources,
  computeConfirmedRedactionTextHash,
  confirmPendingLocalRedactionPreview,
  evaluateRedactionDispatchPreflight,
  excludeBlockedCanvasSources,
  isConfirmedQueuedRedactionDraftLocked,
  isRedactionGateRequired,
  openPendingLocalRedactionPreview,
  prepareQueuedRedactionGate,
  quickTaskRequiresRedactionGate,
  recoverComposerRedactionAfterError,
  resolveComposerRedactionRequirement,
  resolveComposerRedactionToggleState,
  restoreQueuedRedactionGate,
  sealLocalRedactionDispatchEnvelope,
  updatePendingLocalRedactionExtraTerms,
  verifyConfirmedRedactionTextHash,
  verifyQueuedRedactionGateForDispatch,
} from './local-redaction-policy.ts';

const SAMPLE_QUICK_TASKS: readonly DomainQuickTaskDef[] = [
  {
    id: 'qt-redacted-brief',
    group: 'diagnostics',
    groupLabel: '核查分析',
    title: '脱敏摘要核查',
    displayPrompt: '请整理脱敏记录',
    inputMode: 'data',
    redactionGate: true,
  },
  {
    id: 'qt-standard-brief',
    group: 'diagnostics',
    groupLabel: '核查分析',
    title: '常规汇总',
    displayPrompt: '请汇总当前指标',
    inputMode: 'data',
    redactionGate: false,
  },
];

function registerNeutralRedactionDomainMode(): void {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-policy-pack',
    name: '中性脱敏策略测试包',
    domainMode: {
      presetId: 'neutral-policy-mode',
      name: '中性脱敏策略模式',
      description: '用于验证统一本地前置脱敏策略',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: SAMPLE_QUICK_TASKS,
  });
}

afterEach(() => {
  clearDomainExtensions();
});

describe('Local Redaction Gate Policy: requirement resolution & composer toggle derivation', () => {
  test('quickTaskRequiresRedactionGate and isRedactionGateRequired resolve Domain Mode quick tasks and manual arming', () => {
    registerNeutralRedactionDomainMode();

    assert.equal(quickTaskRequiresRedactionGate('neutral-policy-mode', 'qt-redacted-brief'), true);
    assert.equal(quickTaskRequiresRedactionGate('neutral-policy-mode', 'qt-standard-brief'), false);
    assert.equal(quickTaskRequiresRedactionGate('standard', 'qt-redacted-brief'), false);
    assert.equal(quickTaskRequiresRedactionGate('neutral-policy-mode', null), false);

    assert.equal(
      isRedactionGateRequired({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-redacted-brief',
      }),
      true,
    );
    assert.equal(
      isRedactionGateRequired({
        agentPreset: 'standard',
        manualRedactionGate: true,
      }),
      true,
    );
    assert.equal(
      isRedactionGateRequired({
        agentPreset: 'standard',
        redactionGate: { required: true, confirmed: false },
      }),
      true,
    );
    assert.equal(
      isRedactionGateRequired({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-standard-brief',
      }),
      false,
    );
  });

  test('resolveComposerRedactionToggleState and resolveComposerRedactionRequirement keep quick-task reconciliation and manual arming symmetric', () => {
    const toggleAuto = resolveComposerRedactionToggleState({
      manualRedactionGate: false,
      pendingQuickTaskId: 'qt-redacted-brief',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(toggleAuto.autoArmed, true);
    assert.equal(toggleAuto.enabled, true);
    assert.equal(toggleAuto.activeQuickTask?.id, 'qt-redacted-brief');

    const toggleManual = resolveComposerRedactionToggleState({
      manualRedactionGate: true,
      pendingQuickTaskId: 'qt-standard-brief',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(toggleManual.autoArmed, false);
    assert.equal(toggleManual.enabled, true);

    // Quick task matches in Domain Mode -> auto-armed requirement
    const matched = resolveComposerRedactionRequirement({
      manualRedactionGate: false,
      pendingQuickTaskId: 'qt-redacted-brief',
      draftText: '请整理脱敏记录：姓名：张明',
      activePreset: 'neutral-policy-mode',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(matched.activeQuickTaskId, 'qt-redacted-brief');
    assert.equal(matched.triggeredByQuickTask, true);
    assert.equal(matched.redactionRequired, true);

    // Explicit slash command cancels pending quick task, so un-armed manual gate drops requirement
    const slashOverride = resolveComposerRedactionRequirement({
      manualRedactionGate: false,
      pendingQuickTaskId: 'qt-redacted-brief',
      draftText: '/lit-review 常规检索',
      activePreset: 'neutral-policy-mode',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(slashOverride.activeQuickTaskId, null);
    assert.equal(slashOverride.triggeredByQuickTask, false);
    assert.equal(slashOverride.redactionRequired, false);

    // Builtin preset clears quick task, but manual arming STILL enforces requirement
    const builtinManual = resolveComposerRedactionRequirement({
      manualRedactionGate: true,
      pendingQuickTaskId: 'qt-redacted-brief',
      draftText: '自由追问：姓名：张明',
      activePreset: 'standard',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(builtinManual.activeQuickTaskId, null);
    assert.equal(builtinManual.triggeredByQuickTask, false);
    assert.equal(builtinManual.redactionRequired, true);
  });
});

describe('Local Redaction Gate Policy: pending preview state machine & error-recovery re-arming', () => {
  test('open, add/dedupe/remove extra terms, update TOCTOU hash, and confirm separate outgoing + display payloads', () => {
    const rawDraft = '姓名：张明，内部代号Beta 与内部代号beta，参考 @scans/raw-01.png';
    const outgoingPrompt = `[舞台上下文]\n${rawDraft}`;
    const initial = openPendingLocalRedactionPreview({
      sourceText: outgoingPrompt,
      workspacePath: '/tmp/ws-case-01',
      triggeredByQuickTask: true,
      quickTaskTitle: '脱敏摘要核查',
      meta: { rawDraft, activeQuickTaskId: 'qt-redacted-brief' },
    });

    assert.equal(initial.extraTerms.length, 0);
    assert.match(initial.evaluation.redactedText, /内部代号Beta/);
    assert.doesNotMatch(initial.evaluation.redactedText, /张明|@scans\/raw-01\.png/);
    assert.equal(initial.confirmedTextHash, computeConfirmedRedactionTextHash(initial.evaluation.redactedText));

    const added = updatePendingLocalRedactionExtraTerms(initial, { type: 'add', term: '  内部代号Beta  ' });
    assert.ok(added);
    assert.deepEqual(added.extraTerms, ['内部代号Beta']);
    assert.doesNotMatch(added.evaluation.redactedText, /内部代号Beta|内部代号beta/);
    assert.match(added.evaluation.redactedText, /\[REDACTED_TERM\]/);
    assert.notEqual(added.confirmedTextHash, initial.confirmedTextHash);
    assert.equal(added.confirmedTextHash, computeConfirmedRedactionTextHash(added.evaluation.redactedText));

    // Case-insensitive duplicate is ignored without mutating extraTerms
    const deduped = updatePendingLocalRedactionExtraTerms(added, { type: 'add', term: '内部代号beta' });
    assert.ok(deduped);
    assert.deepEqual(deduped.extraTerms, ['内部代号Beta']);

    // Confirming scrubs both outgoing prompt and display text with the active extraTerms
    const confirmed = confirmPendingLocalRedactionPreview(deduped, {
      displaySourceText: deduped.meta.rawDraft,
    });
    assert.equal(confirmed.gate.required, true);
    assert.equal(confirmed.gate.confirmed, true);
    assert.equal(confirmed.gate.confirmedTextHash, deduped.confirmedTextHash);
    assert.deepEqual(confirmed.gate.extraTerms, ['内部代号Beta']);
    assert.doesNotMatch(confirmed.redactedText, /张明|内部代号Beta|内部代号beta|@scans\/raw-01\.png/);
    assert.doesNotMatch(confirmed.redactedDisplayText, /张明|内部代号Beta|内部代号beta|@scans\/raw-01\.png/);
    assert.match(confirmed.redactedDisplayText, /\[REDACTED_TERM\]/);

    // Removing restores the custom term and updates confirmedTextHash
    const removed = updatePendingLocalRedactionExtraTerms(deduped, { type: 'remove', term: '内部代号Beta' });
    assert.ok(removed);
    assert.deepEqual(removed.extraTerms, []);
    assert.match(removed.evaluation.redactedText, /内部代号Beta/);
    assert.equal(removed.confirmedTextHash, initial.confirmedTextHash);

    // Null preview transitions are safe no-ops
    assert.equal(updatePendingLocalRedactionExtraTerms(null, { type: 'add', term: 'x' }), null);
    assert.equal(updatePendingLocalRedactionExtraTerms(null, { type: 'remove', term: 'x' }), null);
  });

  test('confirmPendingLocalRedactionPreview fails closed when redacted payload is empty', () => {
    const blank = openPendingLocalRedactionPreview({
      sourceText: '   ',
      triggeredByQuickTask: false,
      quickTaskTitle: null,
      meta: null,
    });
    assert.throws(
      () => confirmPendingLocalRedactionPreview(blank),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
  });

  test('recoverComposerRedactionAfterError re-arms gate and restores draft + quickTaskId while preserving brand-new typing', () => {
    const rawDraft = '请整理脱敏记录：姓名：张明 手机号：13812345678';
    const recoveredGated = recoverComposerRedactionAfterError({
      currentDraft: '',
      restoreDraftOnError: rawDraft,
      currentPendingQuickTaskId: null,
      submittedQuickTaskId: 'qt-redacted-brief',
      currentManualRedactionGate: false,
      redactionGateRequired: true,
    });
    assert.equal(recoveredGated.draft, rawDraft);
    assert.equal(recoveredGated.pendingQuickTaskId, 'qt-redacted-brief');
    assert.equal(recoveredGated.manualRedactionGate, true);

    // Even if the restored draft is later edited to an unrelated prompt or explicit slash,
    // the re-armed manual gate STILL requires redaction confirmation.
    const retryAfterEdit = resolveComposerRedactionRequirement({
      manualRedactionGate: recoveredGated.manualRedactionGate,
      pendingQuickTaskId: recoveredGated.pendingQuickTaskId,
      draftText: '/lit-review 改为自由追问：姓名：张明',
      activePreset: 'neutral-policy-mode',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    });
    assert.equal(retryAfterEdit.redactionRequired, true);

    // Brand-new typing entered while previous request was failing is never clobbered,
    // and old quickTaskId is not attached to unrelated new draft text, while armed gate stays safe.
    const preservedNewTyping = recoverComposerRedactionAfterError({
      currentDraft: '用户已经新写的问题',
      restoreDraftOnError: rawDraft,
      currentPendingQuickTaskId: null,
      submittedQuickTaskId: 'qt-redacted-brief',
      currentManualRedactionGate: false,
      redactionGateRequired: true,
    });
    assert.equal(preservedNewTyping.draft, '用户已经新写的问题');
    assert.equal(preservedNewTyping.pendingQuickTaskId, null);
    assert.equal(preservedNewTyping.manualRedactionGate, true);

    // Non-gated failure does not spuriously arm manualRedactionGate
    const recoveredUngated = recoverComposerRedactionAfterError({
      currentDraft: '',
      restoreDraftOnError: '普通追问内容',
      currentPendingQuickTaskId: null,
      submittedQuickTaskId: 'qt-standard-brief',
      currentManualRedactionGate: false,
      redactionGateRequired: false,
    });
    assert.equal(recoveredUngated.draft, '普通追问内容');
    assert.equal(recoveredUngated.pendingQuickTaskId, 'qt-standard-brief');
    assert.equal(recoveredUngated.manualRedactionGate, false);
  });
});

describe('Local Redaction Gate Policy: wired-source collection/exclusion & queued TOCTOU immutability', () => {
  test('collectCanvasWiredRedactionSources and excludeBlockedCanvasSources block raw media & image excerpts while retaining safe tabular files', () => {
    const graph = decodeGraph({
      nodes: [
        {
          id: 'src-img',
          data: {
            kind: 'file',
            question: 'raw-01.png',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'scans/raw-01.png',
            workspacePathStatus: 'matched',
            materialPreview: { kind: 'image', title: 'raw-01.png', size: 1024 },
          },
        },
        {
          id: 'src-ex-img',
          data: {
            kind: 'thought',
            question: 'PDF 截图摘录',
            researchExcerpt: {
              kind: 'pdf-image',
              filename: 'report.pdf',
              persistedPath: '.phytory/materials/ex-1.png',
              persistenceStatus: 'persisted',
              workspaceId: 'ws-policy',
            },
          },
        },
        {
          id: 'src-csv',
          data: {
            kind: 'file',
            question: 'metrics.csv',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'tables/metrics.csv',
            workspacePathStatus: 'matched',
            materialPreview: { kind: 'table', title: 'metrics.csv', size: 128 },
          },
        },
        {
          id: 'draft-1',
          data: { kind: 'thought', question: '请汇总' },
        },
        {
          id: 'other-node',
          data: { kind: 'thought', question: '其他节点' },
        },
      ],
      edges: [
        { id: 'e1', source: 'src-img', target: 'draft-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
        { id: 'e2', source: 'src-ex-img', target: 'draft-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
        { id: 'e3', source: 'src-csv', target: 'draft-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
        { id: 'e-other', source: 'src-img', target: 'other-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      ],
    })!;

    const wired = collectCanvasWiredRedactionSources(
      graph.nodes,
      graph.edges,
      ['src-img', 'src-ex-img', 'src-csv'],
      'draft-1',
    );
    assert.equal(wired.length, 3);

    const preview = openPendingLocalRedactionPreview({
      sourceText: '请结合 @tables/metrics.csv 总结',
      wiredSources: wired,
      triggeredByQuickTask: false,
      quickTaskTitle: null,
      meta: null,
    });
    assert.deepEqual([...preview.evaluation.blockedSourceNodeIds].sort(), ['src-ex-img', 'src-img']);

    const filtered = excludeBlockedCanvasSources({
      sourceNodeIds: ['src-img', 'src-ex-img', 'src-csv'],
      edges: graph.edges,
      nodeId: 'draft-1',
      blockedSourceNodeIds: preview.evaluation.blockedSourceNodeIds,
    });
    assert.deepEqual(filtered.sourceNodeIds, ['src-csv']);
    assert.deepEqual(filtered.edges.map((e) => e.id).sort(), ['e-other', 'e3']);
  });

  test('queued-branch redaction gate locks confirmed waiting drafts, survives restoration, and rejects TOCTOU hash tampering', () => {
    registerNeutralRedactionDomainMode();

    const graph = decodeGraph({
      nodes: [
        {
          id: 'blocked-img',
          data: {
            kind: 'file',
            question: 'raw.png',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'scans/raw.png',
            workspacePathStatus: 'missing',
            materialPreview: { kind: 'image', title: 'raw.png', size: 512 },
          },
        },
        {
          id: 'safe-csv',
          data: {
            kind: 'file',
            question: 'metrics.csv',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'tables/metrics.csv',
            workspacePathStatus: 'matched',
            materialPreview: { kind: 'table', title: 'metrics.csv', size: 64 },
          },
        },
      ],
      edges: [],
    })!;

    const confirmedText = '请整理脱敏记录：[REDACTED_NAME]，参考 @tables/metrics.csv';

    // Unconfirmed enqueue fails closed
    assert.throws(
      () => prepareQueuedRedactionGate({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-redacted-brief',
        redactionGate: { required: true, confirmed: false },
        draftText: confirmedText,
        canvasContext: { nodes: graph.nodes, edges: [], sourceNodeIds: ['blocked-img', 'safe-csv'] },
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );

    // Mismatched confirmedTextHash at enqueue fails closed
    assert.throws(
      () => prepareQueuedRedactionGate({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-redacted-brief',
        redactionGate: {
          required: true,
          confirmed: true,
          confirmedTextHash: computeConfirmedRedactionTextHash('旧已确认文本'),
        },
        draftText: confirmedText,
        canvasContext: { nodes: graph.nodes, edges: [], sourceNodeIds: ['blocked-img', 'safe-csv'] },
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );

    const prepared = prepareQueuedRedactionGate({
      agentPreset: 'neutral-policy-mode',
      quickTaskId: 'qt-redacted-brief',
      redactionGate: {
        required: true,
        confirmed: true,
        confirmedTextHash: computeConfirmedRedactionTextHash(confirmedText),
        extraTerms: ['内部代号Z'],
        workspacePath: '/tmp/ws-q',
      },
      draftText: confirmedText,
      canvasContext: { nodes: graph.nodes, edges: [], sourceNodeIds: ['blocked-img', 'safe-csv'] },
    });

    assert.equal(prepared.required, true);
    assert.deepEqual(prepared.blockedSourceNodeIds, ['blocked-img']);
    assert.equal(prepared.persistedGate?.required, true);
    assert.equal(prepared.persistedGate?.confirmed, true);
    assert.equal(prepared.persistedGate?.confirmedTextHash, computeConfirmedRedactionTextHash(confirmedText));
    assert.deepEqual(prepared.persistedGate?.blockedSourceNodeIds, ['blocked-img']);

    // Confirmed queued redaction draft is locked until cancelled or dispatched
    assert.equal(
      isConfirmedQueuedRedactionDraftLocked({
        branchSendIntent: { state: 'waiting', redactionGate: prepared.persistedGate },
      }),
      true,
    );
    // Un-gated queued draft remains editable
    assert.equal(
      isConfirmedQueuedRedactionDraftLocked({
        branchSendIntent: { state: 'waiting' },
      }),
      false,
    );
    // Cancelled draft (no intent) is editable again
    assert.equal(isConfirmedQueuedRedactionDraftLocked({ branchSendIntent: undefined }), false);

    // Restoration preserves persisted confirmation + in-memory extraTerms across reload/store ticks
    const restored = restoreQueuedRedactionGate(prepared.persistedGate, prepared.inMemoryGate);
    assert.equal(restored?.confirmed, true);
    assert.deepEqual(restored?.extraTerms, ['内部代号Z']);
    assert.deepEqual(restored?.blockedSourceNodeIds, ['blocked-img']);

    // Valid dispatch verification passes when text matches hash
    const verifiedOk = verifyQueuedRedactionGateForDispatch({
      persistedGate: prepared.persistedGate,
      inMemoryGate: restored,
      draftText: `  ${confirmedText}  `,
      agentPreset: 'neutral-policy-mode',
      quickTaskId: 'qt-redacted-brief',
    });
    assert.equal(verifiedOk.required, true);
    assert.equal(verifiedOk.valid, true);
    assert.equal(verifyConfirmedRedactionTextHash(confirmedText, prepared.confirmedTextHash), true);

    // Tampered text while waiting fails TOCTOU verification
    const verifiedTampered = verifyQueuedRedactionGateForDispatch({
      persistedGate: prepared.persistedGate,
      inMemoryGate: restored,
      draftText: '补加新隐私：姓名：李四 手机号：13688887777',
      agentPreset: 'neutral-policy-mode',
      quickTaskId: 'qt-redacted-brief',
    });
    assert.equal(verifiedTampered.required, true);
    assert.equal(verifiedTampered.valid, false);
    if (verifiedTampered.required && !verifiedTampered.valid) {
      assert.equal(verifiedTampered.reason, 'hash-mismatch');
    }

    assert.throws(
      () => assertQueuedRedactionTextUnchanged('篡改文本', prepared.confirmedTextHash),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
  });
});

describe('Local Redaction Gate Policy: fail-closed preflight & sealed dispatch envelope', () => {
  test('evaluateRedactionDispatchPreflight and sealLocalRedactionDispatchEnvelope block unconfirmed, TOCTOU-mismatched, and raw-attachment payloads', () => {
    registerNeutralRedactionDomainMode();

    // 1. Unconfirmed quick-task requirement fails closed
    assert.throws(
      () => evaluateRedactionDispatchPreflight({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-redacted-brief',
        rawText: '姓名：张明',
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );

    // 2. Explicit raw attachment when gated fails closed under default 'reject' policy
    assert.throws(
      () => sealLocalRedactionDispatchEnvelope({
        agentPreset: 'neutral-policy-mode',
        quickTaskId: 'qt-redacted-brief',
        redactionGate: { required: true, confirmed: true },
        promptText: '脱敏后摘要',
        attachments: [{ path: 'scans/raw.png', kind: 'image' }],
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN',
    );

    // 3. TOCTOU confirmedTextHash mismatch fails closed
    assert.throws(
      () => sealLocalRedactionDispatchEnvelope({
        agentPreset: 'standard',
        redactionGate: {
          required: true,
          confirmed: true,
          confirmedTextHash: computeConfirmedRedactionTextHash('旧载荷'),
        },
        promptText: '被修改后的新载荷',
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );

    // 4. Compiled canvas attachments are stripped to [] under 'strip' policy, and both
    //    promptText & displayQuestion are idempotently scrubbed (including extraTerms)
    const rawUserQuestion = '请分析内部代号Omega：姓名：张明，手机号：13812345678';
    const compiledPrompt = `背景资料：\n机构：北辰实验中心\n${rawUserQuestion}\n参考 @scans/raw-02.png 与 @tables/metrics.csv`;
    const sealed = sealLocalRedactionDispatchEnvelope({
      agentPreset: 'neutral-policy-mode',
      quickTaskId: 'qt-redacted-brief',
      redactionGate: {
        required: true,
        confirmed: true,
        confirmedTextHash: computeConfirmedRedactionTextHash(rawUserQuestion),
        extraTerms: ['内部代号Omega'],
      },
      promptText: compiledPrompt,
      displayQuestion: rawUserQuestion,
      confirmedTextToVerify: rawUserQuestion,
      attachments: [{ path: 'tables/metrics.csv' }],
      attachmentPolicy: 'strip',
    });

    assert.equal(sealed.redactionRequired, true);
    assert.deepEqual(sealed.attachments, []);
    assert.deepEqual(sealed.submitAttachments, []);
    assert.doesNotMatch(sealed.promptText, /张明|13812345678|北辰实验中心|内部代号Omega|@scans\/raw-02\.png/);
    assert.match(sealed.promptText, /\[LOCAL_MEDIA_OMITTED:png\]/);
    assert.match(sealed.promptText, /@tables\/metrics\.csv/);
    assert.doesNotMatch(sealed.displayQuestion, /张明|13812345678|内部代号Omega/);

    // 5. Idempotency: sealing an already-sealed payload produces identical output
    const resealed = sealLocalRedactionDispatchEnvelope({
      agentPreset: 'neutral-policy-mode',
      quickTaskId: 'qt-redacted-brief',
      redactionGate: {
        required: true,
        confirmed: true,
        confirmedTextHash: computeConfirmedRedactionTextHash(sealed.promptText),
        extraTerms: ['内部代号Omega'],
      },
      promptText: sealed.promptText,
      displayQuestion: sealed.displayQuestion,
      attachments: [],
    });
    assert.equal(resealed.promptText, sealed.promptText);
    assert.equal(resealed.displayQuestion, sealed.displayQuestion);

    // 6. Ungated turns pass text and attachments through untouched
    const ungated = sealLocalRedactionDispatchEnvelope({
      agentPreset: 'standard',
      promptText: '普通问题：姓名：张明',
      displayQuestion: '普通问题：姓名：张明',
      attachments: [{ path: 'tables/metrics.csv' }],
    });
    assert.equal(ungated.redactionRequired, false);
    assert.equal(ungated.promptText, '普通问题：姓名：张明');
    assert.deepEqual(ungated.attachments, [{ path: 'tables/metrics.csv' }]);
    assert.deepEqual(ungated.submitAttachments, [{ path: 'tables/metrics.csv' }]);
  });
});
