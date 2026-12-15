import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeCardViewResponseFingerprint } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  applyQaRoundDomainDocProposals,
  authorizeDomainDocProposalConflict,
  buildAnswerCitationContext,
  commitInlineNodeTitleDraft,
  computeExecutionChannelOverridePatch,
  computeExecutionEffortOnlyOverridePatch,
  convertTriageWorkItemToDiagnostic,
  createClipboardCopyFeedbackController,
  createInlineNodeRenameSession,
  dismissNodeDomainDocConflict,
  editAndRetryThoughtTurn,
  recoverFailedThoughtTurn,
  resetNodeExecutionChannelOverride,
  resolveExecutionChannelPickerView,
  resolveTurnErrorRecoveryView,
  resolveValidatedCardInteractiveView,
  retryStructuredThoughtNodeRequest,
  setNodeCardInteractiveViewMode,
  stopRunningThoughtTurn,
  syncThoughtTurnFromSessionWithToast,
  toggleNodeCardInteractiveViewMode,
  undoNodeDomainDocReceipt,
  updateNodeCardInteractiveViewLocalState,
} from './canvas-node-actions.ts';
import type { HostModelCatalog } from './host-bridge.ts';
import { decodeGraph, type WorkbenchNodeData } from './model.ts';
import { DomainDocConflictError } from './phytory-planning-client.ts';

function makeNode(id: string, data: Record<string, unknown>, overlay?: Record<string, unknown>) {
  const graph = decodeGraph({
    nodes: [{ id, position: { x: 0, y: 0 }, data }],
    edges: [],
  })!;
  const node = graph.nodes[0];
  if (overlay) Object.assign(node.data, overlay);
  return node;
}

const SAMPLE_LONG_MARKDOWN = [
  '以下对比三种纵向缺失处理策略：',
  '',
  '| 策略 | 适用假设 | 备注 |',
  '| --- | --- | --- |',
  '| LMM | MAR | 推荐主模型 |',
  '| GEE | MCAR | 稳健方差 |',
  '| 多重插补 | MAR | 需合并 Rubin 规则 |',
  '',
  '### 核查步骤',
  '1. 绘制随访缺失热图并检验脱落机制。',
  '2. 运行主模型并与插补敏感性结果比对。',
].join('\n');

test('Family 1: turn error/cancel/running recovery routes resume vs retry, edit-retry, stop, sync, and structured retry through injected ports', async () => {
  const toasts: Array<{ tone: string; message: string }> = [];
  const notify = (tone: 'success' | 'info' | 'error', message: string) => {
    toasts.push({ tone, message });
  };

  const withSession = makeNode('t-sess', {
    kind: 'thought',
    question: 'Q1',
    dshTurnState: 'error',
    dshTurnError: 'network timeout',
    dshSessionId: 'sess-42',
  });
  const withoutSession = makeNode('t-nosess', {
    kind: 'thought',
    question: 'Q2',
    dshTurnState: 'error',
    dshPreset: 'deep-research',
    dshModel: 'harness/agent',
    dshReasoningEffort: 'high',
  });

  assert.equal(resolveTurnErrorRecoveryView(withSession.data, { locale: 'en' }).primaryAction, 'resume');
  assert.equal(resolveTurnErrorRecoveryView(withoutSession.data, { locale: 'zh', fallbackErrorText: '执行出错' }).primaryAction, 'retry');

  const resumedIds: string[] = [];
  const sentCalls: Array<{ id: string; question: string; opts: unknown }> = [];
  const reopened: Array<{ id: string; opts: unknown }> = [];

  assert.equal(
    await recoverFailedThoughtTurn('t-sess', withSession.data, {
      resumeFailedTurn: async (id) => { resumedIds.push(id); },
      sendTurn: async () => { throw new Error('must not call sendTurn when sessionId exists'); },
      notify,
    }),
    'resumed',
  );
  assert.deepEqual(resumedIds, ['t-sess']);

  assert.equal(
    await recoverFailedThoughtTurn('t-nosess', withoutSession.data, {
      resumeFailedTurn: async () => { throw new Error('must not resume without sessionId'); },
      sendTurn: async (id, q, opts) => { sentCalls.push({ id, question: q, opts }); },
      notify,
    }),
    'retried',
  );
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].id, 't-nosess');

  editAndRetryThoughtTurn('t-sess', {
    reopenFailedDraft: ((id: string, opts?: unknown) => {
      reopened.push({ id, opts });
      return true;
    }) as never,
  });
  assert.deepEqual(reopened, [{ id: 't-sess', opts: { openChannelOverride: true } }]);

  await stopRunningThoughtTurn('t-sess', { locale: 'en' }, {
    cancelTurn: async () => ({ ok: true }),
    notify,
  });
  assert.equal(toasts.at(-1)?.message, 'Stop request sent');

  await syncThoughtTurnFromSessionWithToast('t-sess', { locale: 'zh', toastOnStatus: true }, {
    syncTurnFromSession: async () => 'completed' as never,
    notify,
  });
  assert.equal(toasts.at(-1)?.tone, 'success');

  let retriedStructured = 0;
  assert.equal(
    await retryStructuredThoughtNodeRequest('t-struct', '比较两组生存曲线差异', {
      retryStructuredRequest: async () => {
        retriedStructured += 1;
        return { mode: 'inline-dsh', delivery: 'sent', message: '已重发' } as never;
      },
      notify,
    }),
    true,
  );
  assert.equal(retriedStructured, 1);
});

test('Family 2: Card Interactive View 5-step validation, mode toggle, and localState persistence stay unified', () => {
  const fp = computeCardViewResponseFingerprint(SAMPLE_LONG_MARKDOWN);
  const validNode = makeNode('t-cv', {
    kind: 'thought',
    question: '策略对比',
    response: SAMPLE_LONG_MARKDOWN,
    dshTurnState: 'completed',
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
      driver: 'decisions',
      decidedAt: '2026-12-15T00:00:00Z',
    },
  });

  const resolved = resolveValidatedCardInteractiveView(validNode.data, { canMutateNode: true });
  assert.equal(resolved.canManage, true);
  assert.equal(resolved.activeView?.mode, 'interactive');

  // Streaming or stale fingerprint invalidates activeView cleanly
  const streaming = resolveValidatedCardInteractiveView(
    { ...validNode.data, dshTurnState: 'running' },
    { canMutateNode: true },
  );
  assert.equal(streaming.canManage, false);
  assert.equal(streaming.activeView, null);

  const staleFp = resolveValidatedCardInteractiveView(
    {
      ...validNode.data,
      cardInteractiveView: { ...validNode.data.cardInteractiveView!, responseFingerprint: 'stale-fp' },
    },
    { canMutateNode: true },
  );
  assert.equal(staleFp.canManage, true);
  assert.equal(staleFp.activeView, null);

  const patches: Array<{ id: string; patch: Partial<WorkbenchNodeData>; record?: boolean }> = [];
  const port = {
    updateNodeData(id: string, patch: Partial<WorkbenchNodeData>, record?: boolean) {
      patches.push({ id, patch, record });
    },
  };

  assert.equal(setNodeCardInteractiveViewMode('t-cv', resolved.activeView, 'interactive', port), false);
  const toggled = toggleNodeCardInteractiveViewMode('t-cv', resolved.activeView, port);
  assert.equal(toggled, 'compact_text');
  assert.equal(patches.at(-1)?.patch.cardInteractiveView?.mode, 'compact_text');
  assert.equal(patches.at(-1)?.record, false);

  updateNodeCardInteractiveViewLocalState('t-cv', resolved.activeView, { checkedStepIndices: [1] }, port);
  assert.deepEqual(patches.at(-1)?.patch.cardInteractiveView?.localState, { checkedStepIndices: [1] });

  updateNodeCardInteractiveViewLocalState('t-cv', patches.at(-1)!.patch.cardInteractiveView as never, undefined, port);
  assert.equal('localState' in (patches.at(-1)?.patch.cardInteractiveView ?? {}), false);
});

test('Family 4: Execution Channel override picker resolution and diffing clear fields matching global canvas defaults', () => {
  const catalog: HostModelCatalog = {
    models: [
      {
        id: 'harness/agent',
        name: 'Host Default',
      },
      {
        id: 'deepseek-account/deepseek-reasoner',
        name: 'DeepSeek Reasoner',
        reasoning: {
          defaultEffort: 'medium',
          efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
        },
      },
      {
        id: 'openai/gpt-fast',
        name: 'GPT Fast',
      },
    ],
    default: { provider: 'deepseek-account', model: 'deepseek-reasoner' },
    defaultSelection: { provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'medium' },
  } as unknown as HostModelCatalog;

  const picker = resolveExecutionChannelPickerView({
    agentPreset: 'research',
    agentModel: 'harness/agent',
    agentReasoningEffort: 'medium',
    catalog,
    locale: 'en',
  });
  assert.equal(picker.currentModel, 'harness/agent');
  assert.equal(picker.reconciledEffort, 'medium');
  assert.ok(picker.hostDefaultLabel.length > 0);

  // Matching global defaults produces undefined override fields
  assert.deepEqual(
    computeExecutionChannelOverridePatch({
      presetDraft: 'research',
      modelDraft: 'harness/agent',
      effortDraft: 'medium',
      agentPreset: 'research',
      agentModel: 'harness/agent',
      agentReasoningEffort: 'medium',
      catalog,
      presets: [{ id: 'research', name: 'Research' }, { id: 'code', name: 'Code' }],
    }),
    {
      dshPreset: undefined,
      dshModel: undefined,
      dshReasoningEffort: undefined,
    },
  );

  // Non-reasoning model clears reasoning effort against non-empty global effort
  assert.deepEqual(
    computeExecutionChannelOverridePatch({
      modelDraft: 'openai/gpt-fast',
      effortDraft: 'high',
      agentModel: 'harness/agent',
      agentReasoningEffort: 'medium',
      catalog,
      includePreset: false,
    }),
    {
      dshModel: 'openai/gpt-fast',
      dshReasoningEffort: '',
    },
  );

  assert.deepEqual(
    computeExecutionEffortOnlyOverridePatch({ effortDraft: 'medium', agentReasoningEffort: 'medium' }),
    { dshReasoningEffort: undefined },
  );

  const resets: Array<{ id: string; patch: Partial<WorkbenchNodeData>; record?: boolean }> = [];
  resetNodeExecutionChannelOverride('draft-1', {
    clearOverridePrompt: true,
    record: false,
    updateNodeData: (id, patch, record) => {
      resets.push({ id, patch, record });
    },
  });
  assert.equal(resets.length, 1);
  assert.equal(resets[0].record, false);
  assert.equal('dshOverridePrompt' in resets[0].patch, true);
});

test('Family 5a & 5b: clipboard 1800ms timer, answer citation context, and IME-safe inline rename state machine', async () => {
  const scheduled: Array<{ cb: () => void; ms: number; cleared: boolean }> = [];
  const toasts: Array<{ tone: string; message: string }> = [];
  let writtenText = '';

  const clipboard = createClipboardCopyFeedbackController({
    writeClipboard: async (text) => { writtenText = text; },
    notify: (tone, message) => { toasts.push({ tone, message }); },
    setTimer: (cb, ms) => {
      const handle = { cb, ms, cleared: false };
      scheduled.push(handle);
      return handle;
    },
    clearTimer: (handle) => {
      handle.cleared = true;
    },
  });

  assert.equal(clipboard.getCopied(), false);
  assert.equal(await clipboard.copy('Answer body', { success: 'Copied!', error: 'Failed' }), true);
  assert.equal(writtenText, 'Answer body');
  assert.equal(clipboard.getCopied(), true);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1800);
  assert.deepEqual(toasts, [{ tone: 'success', message: 'Copied!' }]);

  // Firing the 1800ms timer resets copied back to false
  scheduled[0].cb();
  assert.equal(clipboard.getCopied(), false);
  clipboard.dispose();

  // Answer citation context resolves requestAnchor fallback provenance & streaming flag
  const anchor = makeNode('req-1', {
    kind: 'thought',
    question: 'Q',
    turnProvenance: { version: 1, materials: [] } as never,
  });
  const answer = makeNode('ans-1', {
    kind: 'thought',
    question: 'Q',
    dshTurnState: 'running',
    canvasAnswer: { requestNodeId: 'req-1' } as never,
  });
  const built = buildAnswerCitationContext({
    data: answer.data,
    requestAnchorNode: anchor,
    carriedAncestors: { receipts: [], provenances: [] },
    nodes: [anchor, answer],
    enabled: true,
  });
  assert.equal(built.citationContext?.isStreaming, true);
  assert.equal(built.effectiveProvenance, anchor.data.turnProvenance);
  assert.equal(
    buildAnswerCitationContext({
      data: answer.data,
      carriedAncestors: { receipts: [], provenances: [] },
      nodes: [answer],
      enabled: false,
    }).citationContext,
    undefined,
  );

  // IME-safe inline rename session guards against double commit (Enter + blur) and IME composition
  const titleWrites: Array<{ id: string; title: string | null; opts: unknown }> = [];
  const dataWrites: Array<{ id: string; patch: Partial<WorkbenchNodeData> }> = [];
  const renamePort = {
    setNodeDisplayTitle(id: string, title: string | null, opts?: unknown) {
      titleWrites.push({ id, title, opts });
    },
    updateNodeData(id: string, patch: Partial<WorkbenchNodeData>) {
      dataWrites.push({ id, patch });
    },
  };

  const session = createInlineNodeRenameSession(
    { nodeId: 't-1', mode: 'thought', canEdit: true, externalValue: '旧标题' },
    renamePort,
  );
  assert.equal(session.start(), true);
  session.setDraft('  新语义标题  ');
  session.handleCompositionStart();
  assert.equal(session.handleKeyDown({ key: 'Enter' }), 'ignored', 'must ignore Enter while IME composing');
  session.handleCompositionEnd();
  assert.equal(session.handleKeyDown({ key: 'Enter' }), 'committed');
  assert.equal(session.commit(), 'blocked', 'subsequent blur after Enter must be guarded against double write');
  assert.equal(titleWrites.length, 1);
  assert.equal(titleWrites[0].title, '新语义标题');

  // Frame mode & read-only auto-cancel
  session.syncContext({ nodeId: 'fr-1', mode: 'frame', canEdit: true, externalValue: '实验分区' });
  session.start();
  session.setDraft('新分区名');
  session.syncContext({ nodeId: 'fr-1', mode: 'frame', canEdit: false, externalValue: '实验分区' });
  assert.equal(session.getSnapshot().editing, false);

  assert.equal(
    commitInlineNodeTitleDraft({
      nodeId: 'n-alias',
      mode: 'alias',
      draft: '默认自然标题',
      currentAlias: '旧别名',
      naturalTitle: '默认自然标题',
      port: renamePort,
    }),
    'cleared',
  );
  assert.equal(titleWrites.at(-1)?.title, null);
  assert.equal(dataWrites.length, 0);
});

test('Family 5c: host-backed triage->diagnostic conversion and domain-doc proposal conflict apply/authorize/undo workflows enforce epoch guards', async () => {
  const selected: string[] = [];
  const focused: string[] = [];
  const edges: Array<{ from: string; to: string }> = [];
  const adopted: string[] = [];
  const toasts: Array<{ tone: string; message: string }> = [];

  let liveEpoch = 7;
  const fakeStore = {
    getState: () => ({
      ready: true,
      source: 'project' as const,
      projectId: 'proj-diag',
      bindingEpoch: liveEpoch,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh' as const,
      nodes: [makeNode('work-item:TRI-1', { kind: 'thought', question: 'Triage' })],
      select: (id: string | null) => { if (id) selected.push(id); },
      focusNode: (id: string) => { focused.push(id); },
      notify: (tone: 'success' | 'info' | 'error', msg: string) => { toasts.push({ tone, message: msg }); },
    }),
  };

  const okRes = await convertTriageWorkItemToDiagnostic(
    {
      nodeId: 'work-item:TRI-1',
      item: { id: 'TRI-1', title: 'OOM 崩溃', body: '批量导入时内存飙升' },
      workspaceId: 'ws-1',
      canConvert: true,
      locale: 'zh',
    },
    {
      store: fakeStore as never,
      createDiagnosticLoop: async () => ({
        item: { id: 'DIAG-9' },
        snapshot: { workItems: [] },
      }) as never,
      adoptWorkItemSnapshot: ((wsId: string) => {
        adopted.push(wsId);
        return { ok: true, changed: true } as never;
      }) as never,
      ensureProvenanceEdge: (from, to) => {
        edges.push({ from, to });
        return true as never;
      },
    },
  );
  assert.deepEqual(okRes, { ok: true, diagnosticId: 'DIAG-9', targetNodeId: 'work-item:DIAG-9' });
  assert.deepEqual(adopted, ['ws-1']);
  assert.deepEqual(edges, [{ from: 'work-item:TRI-1', to: 'work-item:DIAG-9' }]);
  assert.deepEqual(selected, ['work-item:DIAG-9']);
  assert.deepEqual(focused, ['work-item:DIAG-9']);

  // Epoch drift while createDiagnosticLoop is in-flight drops stale adoption & edge write
  const staleRes = await convertTriageWorkItemToDiagnostic(
    {
      nodeId: 'work-item:TRI-1',
      item: { id: 'TRI-1', title: 'OOM 崩溃', body: '批量导入时内存飙升' },
      workspaceId: 'ws-1',
      canConvert: true,
    },
    {
      store: fakeStore as never,
      createDiagnosticLoop: async () => {
        liveEpoch = 8;
        return { item: { id: 'DIAG-10' }, snapshot: { workItems: [] } } as never;
      },
      adoptWorkItemSnapshot: ((wsId: string) => {
        adopted.push(wsId);
        return { ok: true, changed: true } as never;
      }) as never,
      ensureProvenanceEdge: () => true as never,
    },
  );
  assert.deepEqual(staleRes, { ok: false, reason: 'stale-epoch-or-locked' });
  assert.equal(adopted.length, 1);

  // Domain-doc proposal apply -> conflict capture -> authorize -> undo -> dismiss
  const nodePatches: Array<Partial<WorkbenchNodeData>> = [];
  const proposal = {
    target: 'glossary' as const,
    action: 'revise' as const,
    term: '批次效应',
    definition: '跨测序批次的系统性非生物偏差',
  };
  let shouldConflict = true;
  const domainDeps = {
    applyProposal: async (_ws: string, _prop: unknown, opts?: { authorizeRevision?: boolean }) => {
      if (shouldConflict && !opts?.authorizeRevision) {
        throw new DomainDocConflictError(
          '检测到术语修订冲突',
          'glossary',
          [{ target: 'glossary', term: '批次效应', existingSnippet: '旧定义', reason: 'existing-term' } as never],
          'authorizeRevision',
        );
      }
      return {
        ok: true,
        receipt: {
          receiptId: 'rcpt-1',
          target: 'glossary',
          action: 'revise',
          summary: '更新术语：批次效应',
          appliedAt: '2026-12-15T00:00:00Z',
        },
      } as never;
    },
    undoReceipt: async () => ({ ok: true }) as never,
    updateNodeData: (_id: string, patch: Partial<WorkbenchNodeData>) => {
      nodePatches.push(patch);
    },
    notify: (tone: 'success' | 'info' | 'error', message: string) => {
      toasts.push({ tone, message });
    },
  };

  const conflictOutcome = await applyQaRoundDomainDocProposals(
    {
      nodeId: 't-dom',
      workspaceId: 'ws-1',
      roundKey: 'rk-1',
      callId: 'call-1',
      questions: [{ id: 'q-1', domainProposals: [proposal] }],
      answers: [{ id: 'q-1', selected: ['同意'], custom: '' }] as never,
      existingReceipts: [],
    },
    domainDeps,
  );
  assert.equal(conflictOutcome.status, 'conflict');
  assert.equal(nodePatches.at(-1)?.domainDocConflict?.requiresAuthorization, 'authorizeRevision');

  if (conflictOutcome.status === 'conflict') {
    const authRes = await authorizeDomainDocProposalConflict(
      {
        nodeId: 't-dom',
        workspaceId: 'ws-1',
        conflict: conflictOutcome.conflict,
        existingReceipts: [],
        mode: 'authorizeRevision',
        locale: 'zh',
      },
      domainDeps,
    );
    assert.equal(authRes?.receipt.receiptId, 'rcpt-1');
    assert.equal(nodePatches.at(-1)?.domainDocConflict, null);

    const undone = await undoNodeDomainDocReceipt(
      {
        nodeId: 't-dom',
        workspaceId: 'ws-1',
        receiptId: 'rcpt-1',
        existingReceipts: authRes!.receipts,
        locale: 'zh',
      },
      domainDeps,
    );
    assert.equal(undone?.[0]?.undone, true);
  }

  shouldConflict = false;
  dismissNodeDomainDocConflict('t-dom', domainDeps);
  assert.equal(nodePatches.at(-1)?.domainDocConflict, null);
});
