import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { validatePhytoryRoutePayload } from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { NODE_WIDTH } from './graph.ts';
import { workItemNodeId } from './phytory-projection.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

type AskCanvasUiHarness = Record<string, unknown> & {
  renderBlankThoughtDraftInput: () => { nodeId: string; html: string };
  renderPrefilledThoughtDraftInput: (initialText: string) => { nodeId: string; html: string };
  runFocusDraftTextareaAtEnd: (initialValue: string) => {
    returnedPos: number;
    focused: boolean;
    selectionStart: number;
    selectionEnd: number;
    slashQueryAtReturnedPos: unknown;
  };
  renderEmptyCanvasTipsCarousel: (activeIndex?: number) => string;
  renderCanvasEmptyOverlay: (options: { readOnly: boolean; activeTipIndex?: number }) => string;
  renderWorkspaceInitDialog: (prompt: {
    mode?: 'onboarding' | 'bind';
    command: string;
    reason: string;
    pendingText?: string;
    sourceNodeId?: string;
  }) => string;
  runDraftSubmitGate: (input: {
    text: string;
    workspaceId: string | null;
    initialized: boolean;
    followUp?: boolean;
  }) => Promise<{
    status: string;
    gated: boolean;
    workspaceInitPrompt: {
      mode?: 'onboarding' | 'bind';
      command: string;
      reason: string;
      pendingText?: string;
      sourceNodeId?: string;
    } | null;
    phytoryInitConfirm?: {
      workspaceId: string;
      workspacePath: string;
      action: string;
      actionLabel: string;
      reason: string;
    } | null;
    draftTextPreserved: string | undefined;
  }>;
  runComposerSaveGate: (input: {
    text: string;
    mode: 'save-only' | 'save-and-execute';
    workspaceId: string | null;
    initialized: boolean;
    confirmChoice?: 'cancel' | 'confirm';
    isDefaultWorkspace?: boolean;
  }) => Promise<{
    gated: boolean;
    committedModes: Array<'save-only' | 'save-and-execute'>;
    closedCount: number;
    initCalls: string[];
    workspaceInitPrompt: {
      mode?: 'onboarding' | 'bind';
      command: string;
      reason: string;
      pendingText?: string;
      sourceNodeId?: string;
    } | null;
    phytoryInitConfirm: {
      workspaceId: string;
      workspacePath: string;
      action: string;
      actionLabel: string;
      reason: string;
    } | null;
  }>;
  renderRouterCard: (nodeId: string, card: unknown, variant?: 'compact' | 'drawer') => string;
  runRouterEntryClick: (input: {
    nodeId: string;
    entry: unknown;
    workspaceId: string | null;
    initialized: boolean;
    workItems?: unknown[];
  }) => Promise<{
    workspaceInitPrompt: {
      command: string;
      reason: string;
      pendingText?: string;
      sourceNodeId?: string;
    } | null;
    phytoryInitConfirm?: {
      workspaceId: string;
      workspacePath: string;
      action: string;
      actionLabel: string;
      reason: string;
    } | null;
    nodeCount: number;
    edgeCount: number;
    spawnedNode: {
      id: string;
      x: number;
      y: number;
      kind: string;
      question: string;
      topic: string;
      draftSkill?: string;
      branchDraftText?: string;
      workspaceId?: string;
    } | null;
    addedEdge: {
      source: string;
      target: string;
      edgeRole?: string;
    } | null;
    selectedId: string | null;
    focusRequest: { id: string; draftInput?: boolean } | null;
  }>;
  cleanupStore: () => void;
};

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  try {
    const harness = await harnessPromise;
    harness.cleanupStore();
  } catch {
    /* ignore cleanup failure if harness failed to load */
  }
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<AskCanvasUiHarness>({
  resolveDir,
  prefix: 'phytory-ask-canvas-ui-',
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { CanvasEmptyOverlay, EmptyCanvasTipsCarousel } from '../canvas/EmptyCanvasTipsCarousel.tsx';
    import { commitComposerWithWorkspaceGate } from '../canvas/CanvasQuestionComposer.tsx';
    import { PhytoryRouterCard, activatePhytoryRouteEntry } from '../canvas/PhytoryRouterCard.tsx';
    import { ensureWorkspacePhytoryInitialized, usePhytoryInitConfirmStore } from './phytory-init-gate.ts';
    import { createInMemoryMaterialsHost } from './materials/host.ts';
    import { ResearchCanvasDraftInput, focusDraftTextareaAtEnd } from '../canvas/ResearchCanvasDraftInput.tsx';
    import { executeDraftSubmitWithGates, stopCanvasTurnForDeletion } from './canvas-turn/index.ts';
    import { createTestCanvasTurnEnv } from './test-adapters.ts';
    import { WorkspaceInitDialog } from '../canvas/WorkspaceInitDialog.tsx';
    import { useWorkbench } from '../store.ts';
    import { openBranchDraft, openThoughtDraft, saveBranchQuestionText } from './canvas-draft-store.ts';
    import { detectSlashQuery } from './canvas-slash-skills.ts';
    import { emptyHistory } from './history.ts';

    function makeSourceNode(id = 'thought-root') {
      return {
        id,
        position: { x: 120, y: 160 },
        data: {
          kind: 'thought',
          question: '/ask-phytory 我目前还不确定应该开启探索地图还是先查文献',
          response: '已生成路由推荐卡',
          summary: '',
          topic: '/ask-phytory',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 40,
          highlightCount: 0,
          isRoot: true,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'gray',
          frameCarry: true,
          evidence: null,
          evidenceSummary: '',
          createdAt: '2026-12-01T00:00:00Z',
          modifiedAt: '2026-12-01T00:00:00Z',
        },
      };
    }

    export function cleanupStore() {
      for (const toast of useWorkbench.getState().toasts) {
        useWorkbench.getState().dismissToast(toast.id);
      }
      useWorkbench.setState({
        workspaceInitPrompt: null,
        nodes: [],
        edges: [],
        selectedId: null,
        selectedIds: [],
        focusRequest: null,
      });
    }

    export function renderBlankThoughtDraftInput() {
      return renderPrefilledThoughtDraftInput('');
    }

    export function renderPrefilledThoughtDraftInput(initialText) {
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-draft-placeholder',
        projectName: '草稿测试画布',
        readOnly: false,
        recordPresentation: false,
        switchingProject: false,
        phytoryWorkspaceId: null,
        phytorySnapshot: null,
        nodes: [],
        edges: [],
        selectedId: null,
        selectedIds: [],
        focusRequest: null,
        history: emptyHistory(),
      });
      const nodeId = openThoughtDraft(initialText ? { initialText } : {});
      const created = useWorkbench.getState();
      const init = useWorkbench.getInitialState();
      const prevInit = {
        ready: init.ready,
        source: init.source,
        projectId: init.projectId,
        nodes: init.nodes,
        edges: init.edges,
        selectedId: init.selectedId,
        focusRequest: init.focusRequest,
      };
      try {
        Object.assign(init, {
          ready: created.ready,
          source: created.source,
          projectId: created.projectId,
          nodes: created.nodes,
          edges: created.edges,
          selectedId: created.selectedId,
          focusRequest: created.focusRequest,
        });
        const html = renderToStaticMarkup(
          React.createElement(ResearchCanvasDraftInput, { nodeId }),
        );
        return { nodeId, html };
      } finally {
        Object.assign(init, prevInit);
      }
    }

    export function runFocusDraftTextareaAtEnd(initialValue) {
      let focused = false;
      const fakeTextarea = {
        value: initialValue,
        disabled: false,
        selectionStart: 0,
        selectionEnd: 0,
        focus() {
          focused = true;
        },
        setSelectionRange(start, end) {
          this.selectionStart = start;
          this.selectionEnd = end;
        },
      };
      const returnedPos = focusDraftTextareaAtEnd(fakeTextarea);
      return {
        returnedPos,
        focused,
        selectionStart: fakeTextarea.selectionStart,
        selectionEnd: fakeTextarea.selectionEnd,
        slashQueryAtReturnedPos: detectSlashQuery(fakeTextarea.value, returnedPos),
      };
    }

    export function renderEmptyCanvasTipsCarousel(activeIndex) {
      return renderToStaticMarkup(
        React.createElement(EmptyCanvasTipsCarousel, {
          ...(activeIndex !== undefined ? { activeIndex } : {}),
          onDraftTip: () => {},
        }),
      );
    }

    export function renderCanvasEmptyOverlay({ readOnly, activeTipIndex }) {
      return renderToStaticMarkup(
        React.createElement(CanvasEmptyOverlay, {
          readOnly,
          activeTipIndex,
          onNewThought: () => {},
          onNewNote: () => {},
          onImport: () => {},
          onDraftTip: () => {},
        }),
      );
    }

    export function renderWorkspaceInitDialog(prompt) {
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-init-dialog',
        projectName: '引导弹窗画布',
        readOnly: false,
        recordPresentation: false,
        switchingProject: false,
        phytoryWorkspaceId: null,
        phytorySnapshot: null,
        workspaceInitPrompt: prompt,
        nodes: [],
        edges: [],
        history: emptyHistory(),
      });
      const init = useWorkbench.getInitialState();
      const prevPrompt = init.workspaceInitPrompt;
      try {
        init.workspaceInitPrompt = prompt;
        return renderToStaticMarkup(React.createElement(WorkspaceInitDialog));
      } finally {
        init.workspaceInitPrompt = prevPrompt;
      }
    }

    export async function runDraftSubmitGate({ text, workspaceId, initialized, followUp = false }) {
      const snapshot = workspaceId
        ? {
            schemaVersion: 1,
            workspaceId,
            workspacePath: '/tmp/' + workspaceId,
            initialized,
            isGitRepo: true,
            gitHead: 'abc1234',
            hasGlossary: initialized,
            hasAdrDir: initialized,
            revision: 1,
            workItems: [],
            frontierIds: [],
            attentionIds: [],
            recoverableIds: [],
            blockedMap: {},
            activeLeases: {},
            artifacts: [],
            parseErrors: [],
          }
        : null;
      const env = createTestCanvasTurnEnv({
        graph: {
          projectId: 'proj-draft-gate',
          projectName: '门禁测试画布',
          phytoryWorkspaceId: workspaceId,
          nodes: followUp ? [makeSourceNode('parent-thought')] : [],
          edges: [],
        },
        host: {
          autoSettleOnSubmit: true,
        },
      });
      env.store.store.setState({
        phytorySnapshot: snapshot,
        workspaceInitPrompt: null,
      });
      const nodeId = followUp
        ? openBranchDraft('parent-thought', { store: env.store })
        : openThoughtDraft({ store: env.store });
      saveBranchQuestionText(nodeId, text, { store: env.store });
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.includes('/wait-what')) {
          return new Response(JSON.stringify({ ok: true, result: { summary: '白话解释', bullets: [], zeroDiskWrite: true } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      let result;
      let phytoryInitConfirm = null;
      try {
        const submitPromise = executeDraftSubmitWithGates({
          nodeId,
          text,
          effectiveWorkspaceId: workspaceId ?? undefined,
          store: env.store,
          host: env.host,
          materials: env.materials,
          executionJournal: env.executionJournal,
        });
        if (workspaceId && !initialized && /^\\/(handoff|to-spec|triage|wayfinder|init-workspace)\\b/i.test(text.trim())) {
          for (let i = 0; i < 20 && !usePhytoryInitConfirmStore.getState().pending; i += 1) {
            await new Promise((r) => setTimeout(r, 5));
          }
          const pending = usePhytoryInitConfirmStore.getState().pending;
          if (pending) {
            phytoryInitConfirm = {
              workspaceId: pending.workspaceId,
              workspacePath: pending.workspacePath,
              action: pending.action,
              actionLabel: pending.actionLabel,
              reason: pending.reason,
            };
            usePhytoryInitConfirmStore.getState().cancelPending();
          }
        }
        result = await submitPromise;
        const after = env.store.store.getState();
        const draftNode = after.nodes.find((n) => n.id === nodeId);
        return {
          status: result.status,
          gated: result.status === 'blocked-workspace',
          workspaceInitPrompt: after.workspaceInitPrompt,
          phytoryInitConfirm,
          draftTextPreserved: draftNode?.data.questionDraft?.branchDraftText ?? draftNode?.data.questionDraft?.question,
        };
      } finally {
        usePhytoryInitConfirmStore.getState().reset();
        await stopCanvasTurnForDeletion({ track: 'dsh', nodeId, projectId: 'proj-draft-gate', store: env.store, host: env.host }).catch(() => {});
        globalThis.fetch = origFetch;
        env.dispose();
      }
    }

    export async function runComposerSaveGate({
      text,
      mode,
      workspaceId,
      initialized,
      confirmChoice = 'cancel',
      isDefaultWorkspace = false,
    }) {
      const snapshot = workspaceId
        ? {
            schemaVersion: 1,
            workspaceId,
            workspacePath: isDefaultWorkspace ? '/tmp/default-workspace' : '/tmp/' + workspaceId,
            initialized,
            isGitRepo: true,
            gitHead: 'abc1234',
            hasGlossary: initialized,
            hasAdrDir: initialized,
            revision: 1,
            workItems: [],
            frontierIds: [],
            attentionIds: [],
            recoverableIds: [],
            blockedMap: {},
            activeLeases: {},
            artifacts: [],
            parseErrors: [],
          }
        : null;
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-composer-gate',
        projectName: '结构化草稿门禁画布',
        readOnly: false,
        ungroupedReadOnly: false,
        recordPresentation: false,
        switchingProject: false,
        phytoryWorkspaceId: workspaceId,
        phytorySnapshot: snapshot,
        workspaceInitPrompt: null,
        nodes: [],
        edges: [],
        history: emptyHistory(),
      });
      const committedModes = [];
      const initCalls = [];
      let closedCount = 0;
      let phytoryInitConfirm = null;
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('/phytory/init') || (init && init.method === 'POST' && url.includes('init'))) {
          initCalls.push(workspaceId ?? '');
          return new Response(JSON.stringify({
            ok: true,
            snapshot: { ...(snapshot ?? {}), workspaceId, initialized: true },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true, snapshot }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      const host = createInMemoryMaterialsHost({
        workspaces: workspaceId
          ? [{
              workspaceId,
              title: isDefaultWorkspace ? 'default-workspace' : workspaceId,
              path: isDefaultWorkspace ? '/tmp/default-workspace' : '/tmp/' + workspaceId,
            }]
          : [],
        defaultWorkspaceId: isDefaultWorkspace && workspaceId ? workspaceId : null,
      });
      const candidate = {
        version: 1,
        requestId: 'req-composer-1',
        projectId: 'proj-composer-gate',
        composition: { condition: 'gene', src: null, dst: null, datasetVersion: null },
        question: text,
        intent: 'root',
        sourceNodeIds: [],
        sourceSnapshots: [],
        contextText: text,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
        ...(workspaceId ? { workspaceId } : {}),
      };
      try {
        const promise = commitComposerWithWorkspaceGate({
          candidate,
          mode,
          expectedText: text,
          hypothesisScope: false,
          onClose: () => { closedCount += 1; },
          commit: async (opts) => {
            committedModes.push(opts.mode);
            return { draft: opts.candidate, dispatched: opts.mode === 'save-and-execute' };
          },
          ensurePhytoryInitialized: (opts) => ensureWorkspacePhytoryInitialized({
            ...opts,
            host,
          }),
        });
        if (
          mode === 'save-and-execute'
          && workspaceId
          && !initialized
          && !isDefaultWorkspace
          && /^\\/(handoff|to-spec|triage|wayfinder|init-workspace)\\b/i.test(text.trim())
        ) {
          for (let i = 0; i < 25 && !usePhytoryInitConfirmStore.getState().pending; i += 1) {
            await new Promise((r) => setTimeout(r, 5));
          }
          const pending = usePhytoryInitConfirmStore.getState().pending;
          if (pending) {
            phytoryInitConfirm = {
              workspaceId: pending.workspaceId,
              workspacePath: pending.workspacePath,
              action: pending.action,
              actionLabel: pending.actionLabel,
              reason: pending.reason,
            };
            if (confirmChoice === 'confirm') {
              await usePhytoryInitConfirmStore.getState().confirmPending();
            } else {
              usePhytoryInitConfirmStore.getState().cancelPending();
            }
          }
        }
        const result = await promise;
        return {
          gated: result.gated,
          committedModes,
          closedCount,
          initCalls,
          workspaceInitPrompt: useWorkbench.getState().workspaceInitPrompt,
          phytoryInitConfirm,
        };
      } finally {
        usePhytoryInitConfirmStore.getState().reset();
        globalThis.fetch = origFetch;
      }
    }

    export function renderRouterCard(nodeId, card, variant = 'compact') {
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-ask-ui',
        projectName: '路由测试画布',
        readOnly: false,
        recordPresentation: false,
        switchingProject: false,
        nodes: [makeSourceNode(nodeId)],
        edges: [],
        history: emptyHistory(),
      });
      return renderToStaticMarkup(
        React.createElement(PhytoryRouterCard, {
          nodeId,
          card,
          variant,
        }),
      );
    }

    export async function runRouterEntryClick({ nodeId, entry, workspaceId, initialized, workItems = [] }) {
      const source = makeSourceNode(nodeId);
      const projectedNodes = workItems.map((item, idx) => ({
        id: 'work-item:' + item.id,
        position: { x: 700, y: 120 + idx * 380 },
        data: {
          kind: 'work-item',
          question: item.title,
          response: '',
          summary: '',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 0,
          highlightCount: 0,
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'gray',
          frameCarry: true,
          evidence: null,
          evidenceSummary: '',
          workItemId: item.id,
          workItemProjection: {
            item,
            blockers: [],
            isFrontier: true,
            isAttention: false,
            activeLease: null,
            isRecoverable: false,
            linkedArtifacts: [],
          },
        },
      }));
      const snapshot = workspaceId
        ? {
            schemaVersion: 1,
            workspaceId,
            workspacePath: '/tmp/' + workspaceId,
            initialized,
            isGitRepo: true,
            gitHead: 'abc1234',
            hasGlossary: initialized,
            hasAdrDir: initialized,
            revision: 1,
            workItems,
            frontierIds: [],
            attentionIds: [],
            recoverableIds: [],
            blockedMap: {},
            activeLeases: {},
            artifacts: [],
            parseErrors: [],
          }
        : null;

      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-ask-ui',
        projectName: '路由测试画布',
        readOnly: false,
        recordPresentation: false,
        switchingProject: false,
        phytoryWorkspaceId: workspaceId,
        phytorySnapshot: snapshot,
        workspaceInitPrompt: null,
        nodes: [source, ...projectedNodes],
        edges: [],
        selectedId: nodeId,
        selectedIds: [nodeId],
        focusRequest: null,
        history: emptyHistory(),
      });

      const beforeNodeIds = new Set(useWorkbench.getState().nodes.map((n) => n.id));
      const beforeEdgeIds = new Set(useWorkbench.getState().edges.map((e) => e.id));

      let phytoryInitConfirm = null;
      try {
        const clickPromise = activatePhytoryRouteEntry(nodeId, entry);
        if (workspaceId && !initialized && entry.actionKind === 'work-item') {
          for (let i = 0; i < 20 && !usePhytoryInitConfirmStore.getState().pending; i += 1) {
            await new Promise((r) => setTimeout(r, 5));
          }
          const pending = usePhytoryInitConfirmStore.getState().pending;
          if (pending) {
            phytoryInitConfirm = {
              workspaceId: pending.workspaceId,
              workspacePath: pending.workspacePath,
              action: pending.action,
              actionLabel: pending.actionLabel,
              reason: pending.reason,
            };
            usePhytoryInitConfirmStore.getState().cancelPending();
          }
        }
        await clickPromise;
      } finally {
        usePhytoryInitConfirmStore.getState().reset();
      }

      const after = useWorkbench.getState();
      const spawned = after.nodes.find((n) => !beforeNodeIds.has(n.id)) ?? null;
      const addedEdge = after.edges.find((e) => !beforeEdgeIds.has(e.id)) ?? null;

      for (const toast of after.toasts) {
        after.dismissToast(toast.id);
      }

      return {
        workspaceInitPrompt: after.workspaceInitPrompt,
        phytoryInitConfirm,
        nodeCount: after.nodes.length,
        edgeCount: after.edges.length,
        spawnedNode: spawned
          ? {
              id: spawned.id,
              x: spawned.position.x,
              y: spawned.position.y,
              kind: spawned.data.kind,
              question: spawned.data.question,
              topic: spawned.data.topic,
              draftSkill: spawned.data.draftSkill,
              branchDraftText: spawned.data.questionDraft?.branchDraftText,
              workspaceId: spawned.data.questionDraft?.workspaceId,
            }
          : null,
        addedEdge: addedEdge
          ? {
              source: addedEdge.source,
              target: addedEdge.target,
              edgeRole: addedEdge.data.edgeRole,
            }
          : null,
        selectedId: after.selectedId,
        focusRequest: after.focusRequest
          ? { id: after.focusRequest.id, draftInput: after.focusRequest.draftInput }
          : null,
      };
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

const SAMPLE_CARD = validatePhytoryRoutePayload({
  schema_version: 'phytory-route/1',
  summary: '开放课题适合新建探索地图；若只想先做只读背景调研或压力测试，可直接派生右侧思维节点。',
  entries: [
    {
      skill: 'wayfinder',
      label: '开启大课题探索地图',
      role: 'methodology',
      actionKind: 'work-item',
      workItemKind: 'effort',
      suggestedTitle: '多模态归一化探索地图',
      prefillPrompt: '拆解待决策问题与未知雾区。',
      contextPointers: [{ label: '当前节点', ref: 'thought-root', kind: 'node' }],
      rationale: '跨会话多子问题需沉淀为探索地图与决策票。',
    },
    {
      skill: 'lit-review',
      label: '派生文献综述卡',
      role: 'research-action',
      actionKind: 'research-thought',
      prefillPrompt: '先检索近三年相关方法文献并形成对比表。',
      contextPointers: [{ label: '来源思考', ref: 'thought-root', kind: 'node' }],
      rationale: '文献调研属于非真源科研专项，直接在思维节点推进即可。',
    },
    {
      skill: 'grill-me',
      label: '轻量方案压力测试',
      role: 'methodology',
      actionKind: 'methodology-thought',
      prefillPrompt: '对当前初步假设做三轮边界追问。',
      contextPointers: [],
      rationale: '无需写盘即可先做思路压力测试。',
    },
  ],
  disambiguation: {
    comparedSkills: ['wayfinder', 'grill-with-docs'],
    note: '跨多会话、需拆子问题的课题用 /wayfinder；单会话能定稿时用 /grill-with-docs。',
  },
});

test('PhytoryRouterCard renders valid phytory-route/1 payload with Push Right vs work-item contract', async () => {
  const harness = await harnessPromise;
  const html = harness.renderRouterCard('thought-root', SAMPLE_CARD);

  assert.match(html, /data-phytory-route-card="thought-root"/);
  assert.match(html, /\/ask-phytory 直达入口/);
  assert.match(html, /3 个推荐方向/);

  assert.match(html, /data-route-entry="wayfinder"[^>]*data-route-action-kind="work-item"/);
  assert.match(html, /class="wb-toolbar-btn wb-toolbar-btn--primary"[^>]*data-route-trigger="wayfinder"[^>]*>开启大课题探索地图</);

  assert.match(html, /data-route-entry="lit-review"[^>]*data-route-action-kind="research-thought"/);
  assert.match(html, /class="wb-toolbar-btn "[^>]*data-route-trigger="lit-review"[^>]*>派生文献综述卡</);

  assert.match(html, /data-route-entry="grill-me"[^>]*data-route-action-kind="methodology-thought"/);
  assert.match(html, /class="wb-toolbar-btn "[^>]*data-route-trigger="grill-me"[^>]*>轻量方案压力测试</);

  assert.match(html, /data-route-context-pointer="thought-root"/);
  assert.match(html, /data-route-disambiguation=""/);
  assert.match(html, /辨析 \/wayfinder 与 \/grill-with-docs/);
});

test('PhytoryRouterCard Push Right gates work-item on unbound/uninitialized canvas and spawns right Thought Node for non-work-item entries', async () => {
  const harness = await harnessPromise;
  const wayfinderEntry = SAMPLE_CARD.entries[0];
  const litReviewEntry = SAMPLE_CARD.entries[1];
  const grillMeEntry = SAMPLE_CARD.entries[2];
  const triageEntry = validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: '先录入接诊单查重。',
    entries: [{
      skill: 'triage',
      label: '新建接诊单',
      role: 'methodology',
      actionKind: 'work-item',
      workItemKind: 'triage',
      prefillPrompt: '先对外部反馈做三分类查重。',
      contextPointers: [],
      rationale: '需写入接诊单真源。',
    }],
  }).entries[0];

  // 1. Unbound workspace + work-item entry -> opens workspaceInitPrompt without spawning node
  const unboundWork = await harness.runRouterEntryClick({
    nodeId: 'thought-root',
    entry: wayfinderEntry,
    workspaceId: null,
    initialized: false,
  });
  assert.equal(unboundWork.workspaceInitPrompt?.command, '/wayfinder');
  assert.equal(unboundWork.workspaceInitPrompt?.sourceNodeId, 'thought-root');
  assert.equal(unboundWork.workspaceInitPrompt?.pendingText, `/wayfinder ${wayfinderEntry.prefillPrompt}`);
  assert.match(unboundWork.workspaceInitPrompt?.reason ?? '', /绑定本地工作区/);
  assert.equal(unboundWork.nodeCount, 1);
  assert.equal(unboundWork.edgeCount, 0);

  // 2. Unbound workspace + research-thought entry -> spawns prefilled right Thought Node, never opens init prompt
  const unboundThought = await harness.runRouterEntryClick({
    nodeId: 'thought-root',
    entry: litReviewEntry,
    workspaceId: null,
    initialized: false,
  });
  assert.equal(unboundThought.workspaceInitPrompt, null);
  assert.equal(unboundThought.nodeCount, 2);
  assert.equal(unboundThought.edgeCount, 1);
  assert.ok(unboundThought.spawnedNode);
  assert.equal(unboundThought.spawnedNode.x, 120 + NODE_WIDTH + 96);
  assert.equal(unboundThought.spawnedNode.kind, 'thought');
  assert.equal(unboundThought.spawnedNode.topic, '/lit-review');
  assert.equal(unboundThought.spawnedNode.draftSkill, 'lit-review');
  assert.match(unboundThought.spawnedNode.question, /^\/lit-review 先检索近三年相关方法文献/);
  assert.match(unboundThought.spawnedNode.question, /上下文指针：来源思考 \(thought-root\)/);
  assert.equal(unboundThought.spawnedNode.branchDraftText, unboundThought.spawnedNode.question);
  assert.deepEqual(unboundThought.addedEdge, {
    source: 'thought-root',
    target: unboundThought.spawnedNode.id,
    edgeRole: 'thought',
  });
  assert.equal(unboundThought.selectedId, unboundThought.spawnedNode.id);
  assert.deepEqual(unboundThought.focusRequest, {
    id: unboundThought.spawnedNode.id,
    draftInput: true,
  });

  // 3. Bound-uninitialized workspace + work-item entry -> opens lightweight `.phytory/` confirmation (ADR-0038 Clause 4)
  const uninitWork = await harness.runRouterEntryClick({
    nodeId: 'thought-root',
    entry: triageEntry,
    workspaceId: 'ws-1',
    initialized: false,
  });
  assert.equal(uninitWork.workspaceInitPrompt, null);
  assert.equal(uninitWork.phytoryInitConfirm?.workspaceId, 'ws-1');
  assert.equal(uninitWork.phytoryInitConfirm?.actionLabel, '/triage');
  assert.match(uninitWork.phytoryInitConfirm?.reason ?? '', /\.phytory\//);
  assert.equal(uninitWork.nodeCount, 1);

  // 4. Bound-uninitialized workspace + methodology-thought entry -> spawns right Thought Node without gating
  const uninitThought = await harness.runRouterEntryClick({
    nodeId: 'thought-root',
    entry: grillMeEntry,
    workspaceId: 'ws-1',
    initialized: false,
  });
  assert.equal(uninitThought.workspaceInitPrompt, null);
  assert.equal(uninitThought.nodeCount, 2);
  assert.equal(uninitThought.spawnedNode?.draftSkill, 'grill-me');
  assert.equal(uninitThought.spawnedNode?.workspaceId, 'ws-1');
  assert.equal(uninitThought.addedEdge?.edgeRole, 'thought');

  // 5. Bound-initialized workspace + existing workItemId -> links provenance edge & focuses existing node
  const existingEffort = {
    id: 'eff-42',
    schemaVersion: 1,
    kind: 'effort',
    domain: 'planning',
    title: '多模态归一化探索地图',
    state: 'open',
    relativePath: '.phytory/work/efforts/norm/map.md',
    slug: 'norm',
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    extensions: {},
    body: '',
    etag: 'e1',
    mtimeMs: 1,
  };
  const existingEntry = validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: '定位已有探索地图',
    entries: [{
      ...wayfinderEntry,
      workItemId: 'eff-42',
    }],
  }).entries[0];
  const initExisting = await harness.runRouterEntryClick({
    nodeId: 'thought-root',
    entry: existingEntry,
    workspaceId: 'ws-1',
    initialized: true,
    workItems: [existingEffort],
  });
  assert.equal(initExisting.workspaceInitPrompt, null);
  assert.deepEqual(initExisting.addedEdge, {
    source: 'thought-root',
    target: workItemNodeId('eff-42'),
    edgeRole: 'provenance',
  });
  assert.equal(initExisting.selectedId, workItemNodeId('eff-42'));
});

test('ResearchCanvasDraftInput blank Thought Node draft placeholder keeps slash discovery, Enter/Shift+Enter cues, and lightly mentions /ask-phytory', async () => {
  const harness = await harnessPromise;
  const { nodeId, html } = harness.renderBlankThoughtDraftInput();

  assert.match(html, new RegExp(`data-research-canvas-draft-input="${nodeId}"`));
  const textareaMatch = /<textarea\b[^>]*\bplaceholder="([^"]+)"/.exec(html);
  assert.ok(textareaMatch, 'expected blank Thought Node draft textarea with placeholder');
  const placeholder = textareaMatch[1];

  assert.match(placeholder, /输入 \/ 调用禾络与本地技能/);
  assert.match(placeholder, /\/ask-phytory/);
  assert.match(placeholder, /Enter 发送/);
  assert.match(placeholder, /Shift\+Enter 换行/);
  assert.ok(placeholder.length <= 80, `placeholder should stay compact, got ${placeholder.length} chars`);
  assert.doesNotMatch(placeholder, /\bHL\b|\/ask-hl/i);
});

test('ResearchCanvasDraftInput prefilled slash command focuses caret at end and keeps slash skill menu closed', async () => {
  const harness = await harnessPromise;
  const { nodeId, html } = harness.renderPrefilledThoughtDraftInput('/ask-phytory ');
  assert.match(html, new RegExp(`data-research-canvas-draft-input="${nodeId}"`));
  assert.match(html, />\/ask-phytory <\/textarea>/);
  assert.doesNotMatch(html, /data-slash-skill-menu=/);

  const focusResult = harness.runFocusDraftTextareaAtEnd('/ask-phytory ');
  assert.equal(focusResult.focused, true);
  assert.equal(focusResult.returnedPos, '/ask-phytory '.length);
  assert.equal(focusResult.selectionStart, '/ask-phytory '.length);
  assert.equal(focusResult.selectionEnd, '/ask-phytory '.length);
  assert.equal(focusResult.slashQueryAtReturnedPos, null);
});

test('executeDraftSubmitWithGates never blocks ordinary draft sends with workspaceInitPrompt while preserving explicit /handoff gate (#295)', async () => {
  const harness = await harnessPromise;

  // Ordinary sends on unbound or uninitialized workspace never open workspaceInitPrompt
  for (const text of [
    '请帮我对比这两组实验结果',
    '/ask-phytory 不确定用哪个技能',
    '/lit-review 总结近期相关文献',
  ]) {
    const unboundRes = await harness.runDraftSubmitGate({
      text,
      workspaceId: null,
      initialized: false,
    });
    assert.equal(unboundRes.gated, false, `ordinary send "${text}" on unbound canvas must not open workspaceInitPrompt`);
    assert.equal(unboundRes.workspaceInitPrompt, null);
    assert.equal(unboundRes.status, 'dispatched');

    const uninitRes = await harness.runDraftSubmitGate({
      text,
      workspaceId: 'ws-1',
      initialized: false,
    });
    assert.equal(uninitRes.gated, false, `ordinary send "${text}" on uninitialized workspace must not open workspaceInitPrompt`);
    assert.equal(uninitRes.workspaceInitPrompt, null);
    assert.equal(uninitRes.status, 'dispatched');
  }

  // Follow-up branch draft on unbound canvas also never triggers workspaceInitPrompt
  const followUpRes = await harness.runDraftSubmitGate({
    text: '基于上一轮继续深入分析',
    workspaceId: null,
    initialized: false,
    followUp: true,
  });
  assert.equal(followUpRes.gated, false);
  assert.equal(followUpRes.workspaceInitPrompt, null);

  // Zero-disk `/wait-what` passes on both unbound and bound-uninitialized canvases without workspaceInitPrompt
  const unboundWaitWhat = await harness.runDraftSubmitGate({
    text: '/wait-what 什么是验证接缝',
    workspaceId: null,
    initialized: false,
  });
  assert.equal(unboundWaitWhat.gated, false);
  assert.equal(unboundWaitWhat.status, 'direct-wait-what');
  assert.equal(unboundWaitWhat.workspaceInitPrompt, null);

  const boundWaitWhat = await harness.runDraftSubmitGate({
    text: '/wait-what 什么是验证接缝',
    workspaceId: 'ws-1',
    initialized: false,
  });
  assert.equal(boundWaitWhat.gated, false);
  assert.equal(boundWaitWhat.status, 'direct-wait-what');
  assert.equal(boundWaitWhat.workspaceInitPrompt, null);

  // Explicit `/handoff` still gates on unbound or uninitialized workspace and preserves draft text
  const unboundHandoff = await harness.runDraftSubmitGate({
    text: '/handoff 准备进入规格冻结',
    workspaceId: null,
    initialized: false,
  });
  assert.equal(unboundHandoff.gated, true);
  assert.equal(unboundHandoff.status, 'blocked-workspace');
  assert.equal(unboundHandoff.workspaceInitPrompt?.command, 'handoff');
  assert.equal(unboundHandoff.workspaceInitPrompt?.pendingText, '/handoff 准备进入规格冻结');
  assert.match(unboundHandoff.workspaceInitPrompt?.reason ?? '', /所属工作区|归属工作区/);
  assert.equal(unboundHandoff.draftTextPreserved, '/handoff 准备进入规格冻结');

  const boundHandoff = await harness.runDraftSubmitGate({
    text: '/handoff 准备进入规格冻结',
    workspaceId: 'ws-1',
    initialized: false,
  });
  assert.equal(boundHandoff.gated, true);
  assert.equal(boundHandoff.status, 'blocked-workspace');
  assert.equal(boundHandoff.workspaceInitPrompt, null);
  assert.equal(boundHandoff.phytoryInitConfirm?.workspaceId, 'ws-1');
  assert.equal(boundHandoff.phytoryInitConfirm?.action, 'handoff');
  assert.match(boundHandoff.phytoryInitConfirm?.reason ?? '', /\.phytory\//);
  assert.equal(boundHandoff.draftTextPreserved, '/handoff 准备进入规格冻结');
});

test('CanvasQuestionComposer honors ADR-0038 on-demand .phytory/ gate: ordinary prompts execute without modal; explicit .phytory/ commands route through ensureWorkspacePhytoryInitialized', async () => {
  const harness = await harnessPromise;

  // 1. Ordinary prompt executes directly without opening workspaceInitPrompt or phytoryInitConfirm (even when unbound or uninitialized)
  const ordinaryUnbound = await harness.runComposerSaveGate({
    text: '结构化研究问题：比较两组特征稳定性',
    mode: 'save-and-execute',
    workspaceId: null,
    initialized: false,
  });
  assert.equal(ordinaryUnbound.gated, false);
  assert.deepEqual(ordinaryUnbound.committedModes, ['save-and-execute']);
  assert.equal(ordinaryUnbound.closedCount, 1);
  assert.equal(ordinaryUnbound.workspaceInitPrompt, null);
  assert.equal(ordinaryUnbound.phytoryInitConfirm, null);
  assert.deepEqual(ordinaryUnbound.initCalls, []);

  const ordinaryUninitialized = await harness.runComposerSaveGate({
    text: '帮我梳理当前实验变量的统计显著性',
    mode: 'save-and-execute',
    workspaceId: 'ws-ext-composer',
    initialized: false,
  });
  assert.equal(ordinaryUninitialized.gated, false);
  assert.deepEqual(ordinaryUninitialized.committedModes, ['save-and-execute']);
  assert.equal(ordinaryUninitialized.closedCount, 1);
  assert.equal(ordinaryUninitialized.workspaceInitPrompt, null);
  assert.equal(ordinaryUninitialized.phytoryInitConfirm, null);
  assert.deepEqual(ordinaryUninitialized.initCalls, []);

  // 2. Save-only never gates even on explicit .phytory/ command
  const saveOnlyTruth = await harness.runComposerSaveGate({
    text: '/to-spec 冻结结构化方案',
    mode: 'save-only',
    workspaceId: 'ws-ext-composer',
    initialized: false,
  });
  assert.equal(saveOnlyTruth.gated, false);
  assert.deepEqual(saveOnlyTruth.committedModes, ['save-only']);
  assert.equal(saveOnlyTruth.closedCount, 1);
  assert.equal(saveOnlyTruth.workspaceInitPrompt, null);
  assert.equal(saveOnlyTruth.phytoryInitConfirm, null);

  // 3. Explicit .phytory/ command on uninitialized external directory routes through lightweight confirmation; cancel aborts cleanly with zero writes
  const cancelledToSpec = await harness.runComposerSaveGate({
    text: '/to-spec 冻结结构化方案',
    mode: 'save-and-execute',
    workspaceId: 'ws-ext-composer',
    initialized: false,
    confirmChoice: 'cancel',
  });
  assert.equal(cancelledToSpec.gated, true);
  assert.deepEqual(cancelledToSpec.committedModes, []);
  assert.equal(cancelledToSpec.closedCount, 0);
  assert.equal(cancelledToSpec.workspaceInitPrompt, null);
  assert.equal(cancelledToSpec.phytoryInitConfirm?.workspaceId, 'ws-ext-composer');
  assert.equal(cancelledToSpec.phytoryInitConfirm?.action, 'to-spec');
  assert.deepEqual(cancelledToSpec.initCalls, []);

  // 4. Confirming lightweight confirmation initializes .phytory/ and executes
  const confirmedTriage = await harness.runComposerSaveGate({
    text: '/triage 新建实验接诊单',
    mode: 'save-and-execute',
    workspaceId: 'ws-ext-composer',
    initialized: false,
    confirmChoice: 'confirm',
  });
  assert.equal(confirmedTriage.gated, false);
  assert.deepEqual(confirmedTriage.committedModes, ['save-and-execute']);
  assert.equal(confirmedTriage.closedCount, 1);
  assert.equal(confirmedTriage.workspaceInitPrompt, null);
  assert.equal(confirmedTriage.phytoryInitConfirm?.action, 'triage');
  assert.deepEqual(confirmedTriage.initCalls, ['ws-ext-composer']);

  // 5. Explicit .phytory/ command on dsh default-workspace initializes silently without confirmation modal
  const silentDefaultHandoff = await harness.runComposerSaveGate({
    text: '/handoff 整理交接包',
    mode: 'save-and-execute',
    workspaceId: 'ws-default-composer',
    initialized: false,
    isDefaultWorkspace: true,
  });
  assert.equal(silentDefaultHandoff.gated, false);
  assert.deepEqual(silentDefaultHandoff.committedModes, ['save-and-execute']);
  assert.equal(silentDefaultHandoff.closedCount, 1);
  assert.equal(silentDefaultHandoff.workspaceInitPrompt, null);
  assert.equal(silentDefaultHandoff.phytoryInitConfirm, null);
  assert.deepEqual(silentDefaultHandoff.initCalls, ['ws-default-composer']);

  // 6. Bound and initialized executes directly
  const boundExec = await harness.runComposerSaveGate({
    text: '/wayfinder 拆解探索路径',
    mode: 'save-and-execute',
    workspaceId: 'ws-1',
    initialized: true,
  });
  assert.equal(boundExec.gated, false);
  assert.deepEqual(boundExec.committedModes, ['save-and-execute']);
  assert.equal(boundExec.closedCount, 1);
  assert.equal(boundExec.workspaceInitPrompt, null);
  assert.equal(boundExec.phytoryInitConfirm, null);
  assert.deepEqual(boundExec.initCalls, []);
});

test('WorkspaceInitDialog checks .phytory/ initialization by default when opened for unbound canvas', async () => {
  const harness = await harnessPromise;
  const html = harness.renderWorkspaceInitDialog({
    mode: 'bind',
    command: 'init-workspace',
    reason: '当前尚未设置默认工作区。请为新建画布绑定本地工作区目录（默认同时初始化 .phytory/）。',
  });
  assert.match(html, /data-workspace-init-dialog=""/);
  assert.match(html, /<input[^>]*type="checkbox"[^>]*data-workspace-init-phytory-toggle=""[^>]*checked=""/);
});

test('EmptyCanvasTipsCarousel renders default /ask-phytory (1 / 4), all 4 pages, semantic aria-labels, secondary draft button, and zero dismiss toggles', async () => {
  const harness = await harnessPromise;

  const defaultHtml = harness.renderEmptyCanvasTipsCarousel();
  assert.match(defaultHtml, /data-empty-canvas-tips=""/);
  assert.match(defaultHtml, /从哪里开始/);
  assert.match(defaultHtml, /data-empty-tip-counter=""[^>]*>1 \/ 4</);
  assert.match(defaultHtml, /data-empty-tip-headline=""[^>]*>不确定从哪一步切入？描述现状，匹配直达入口</);
  assert.match(defaultHtml, /data-empty-tip-command=""[^>]*>\/ask-phytory</);
  assert.match(defaultHtml, /只读评估当前任务并推荐 1–3 个合适入口，不修改任何本地文件。/);
  assert.match(defaultHtml, /data-empty-tip-prev=""[^>]*aria-label="上一条提示"/);
  assert.match(defaultHtml, /data-empty-tip-next=""[^>]*aria-label="下一条提示"/);
  assert.match(defaultHtml, /data-empty-tip-dot="0"[^>]*aria-pressed="true"/);
  assert.match(defaultHtml, /data-empty-tip-dot="1"[^>]*aria-pressed="false"/);
  assert.match(defaultHtml, /data-empty-tip-dot="2"[^>]*aria-pressed="false"/);
  assert.match(defaultHtml, /data-empty-tip-dot="3"[^>]*aria-pressed="false"/);
  assert.match(defaultHtml, /class="wb-toolbar-btn"[^>]*data-empty-tip-draft="ask-phytory"/);
  assert.match(defaultHtml, /以此起草/);
  assert.doesNotMatch(defaultHtml, /wb-toolbar-btn--primary/);
  assert.doesNotMatch(defaultHtml, /关闭|收起|不再显示/);

  const expectedPages = [
    ['1 / 4', '/ask-phytory', 'ask-phytory', '以此起草'],
    ['2 / 4', '/wayfinder', 'wayfinder', '以此起草'],
    ['3 / 4', '/grill-with-docs', 'grill-with-docs', '以此起草'],
    ['4 / 4', '/triage', 'triage', '以此起草'],
  ] as const;
  for (let idx = 0; idx < expectedPages.length; idx += 1) {
    const [counter, command, skill, actionLabel] = expectedPages[idx];
    const pageHtml = harness.renderEmptyCanvasTipsCarousel(idx);
    assert.match(pageHtml, new RegExp(`data-empty-tip-counter=""[^>]*>${counter}<`));
    assert.match(pageHtml, new RegExp(`data-empty-tip-command=""[^>]*>${command}<`));
    assert.match(pageHtml, new RegExp(`data-empty-tip-draft="${skill}"`));
    assert.match(pageHtml, new RegExp(actionLabel));
    assert.match(pageHtml, new RegExp(`data-empty-tip-dot="${idx}"[^>]*aria-pressed="true"`));
  }
});

test('CanvasEmptyOverlay preserves sole primary CTA on editable empty canvas and omits carousel/actions when readOnly', async () => {
  const harness = await harnessPromise;

  const editableHtml = harness.renderCanvasEmptyOverlay({ readOnly: false });
  const primaryMatches = editableHtml.match(/wb-toolbar-btn--primary/g) ?? [];
  assert.equal(primaryMatches.length, 1, 'Expected 新建对话节点 to be the sole primary button');
  assert.match(editableHtml, /data-workbench-empty-research=""/);
  assert.match(editableHtml, /新建对话节点/);
  assert.match(editableHtml, /新建便签/);
  assert.match(editableHtml, /添加引用资料/);
  assert.doesNotMatch(editableHtml, /data-workbench-empty-tutorial/);
  assert.match(editableHtml, /data-empty-canvas-tips=""/);
  assert.match(editableHtml, /右键空白处可随时新建节点，也可直接将本地文件拖放到画布中/);

  const readOnlyHtml = harness.renderCanvasEmptyOverlay({ readOnly: true });
  assert.match(readOnlyHtml, /这个画布没有节点。/);
  assert.doesNotMatch(readOnlyHtml, /data-empty-canvas-tips=/);
  assert.doesNotMatch(readOnlyHtml, /wb-empty-hub-actions/);
});

