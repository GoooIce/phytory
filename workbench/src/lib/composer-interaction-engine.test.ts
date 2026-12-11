import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  COMPOSER_MENTION_DEBOUNCE_MS,
  computeComposerAriaProps,
  createComposerInteractionEngine,
  createDefaultComposerLookupAdapter,
  resolveComposerWorkspaceCwd,
  type ComposerContextInput,
  type ComposerKeyDownEventLike,
  type ComposerLookupAdapter,
  type ComposerTimerScheduler,
} from './composer-interaction-engine.ts';
import type { DomainModeSummary } from './domain-extensions.ts';
import type { DshSkillOption, WorkspaceSearchResult, WorkspaceTreeEntry } from './host-bridge.ts';
import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPort,
} from './host-environment-port.ts';
import {
  createTestHostTurnPort,
  loadHostSkillsCatalog,
  peekCachedHostSkillsCatalog,
  withHostTurnPortAsync,
} from './host-turn-runtime.ts';
import { createInMemoryMaterialsHost } from './materials/host.ts';
import {
  clearSessionComposerDraft,
  getSessionComposerDraft,
  resetSessionComposerDrafts,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeScheduler(): {
  scheduler: ComposerTimerScheduler;
  pending: Array<{ id: number; ms: number; fn: () => void; cleared: boolean }>;
  flushNext: () => number | null;
  flushAll: () => number[];
} {
  let nextId = 1;
  const pending: Array<{ id: number; ms: number; fn: () => void; cleared: boolean }> = [];
  const scheduler: ComposerTimerScheduler = {
    setTimeout(fn, ms) {
      const entry = { id: nextId++, ms, fn, cleared: false };
      pending.push(entry);
      return entry.id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(id) {
      const numId = id as unknown as number;
      const entry = pending.find((item) => item.id === numId);
      if (entry) entry.cleared = true;
    },
  };
  const flushNext = (): number | null => {
    const idx = pending.findIndex((item) => !item.cleared);
    if (idx < 0) return null;
    const [entry] = pending.splice(idx, 1);
    entry.fn();
    return entry.ms;
  };
  const flushAll = (): number[] => {
    const flushed: number[] = [];
    let ms = flushNext();
    while (ms !== null) {
      flushed.push(ms);
      ms = flushNext();
    }
    return flushed;
  };
  return { scheduler, pending, flushNext, flushAll };
}

function makeKeyEvent(
  overrides: Partial<ComposerKeyDownEventLike> & { key: string },
): ComposerKeyDownEventLike & { prevented: boolean; stopped: boolean } {
  const evt = {
    key: overrides.key,
    shiftKey: overrides.shiftKey ?? false,
    isComposing: overrides.isComposing,
    keyCode: overrides.keyCode,
    nativeEvent: overrides.nativeEvent,
    prevented: false,
    stopped: false,
    preventDefault() {
      evt.prevented = true;
    },
    stopPropagation() {
      evt.stopped = true;
    },
  };
  return evt;
}

const SAMPLE_QUICK_TASKS: DomainQuickTaskDef[] = [
  {
    id: 'qt-qc-baseline',
    group: 'qc',
    groupLabel: '质量核查',
    title: '实验批次基线质控',
    displayPrompt: '请核查批次基线异常样本',
    inputMode: 'data',
  },
  {
    id: 'qt-redacted-brief',
    group: 'privacy',
    groupLabel: '脱敏核查',
    title: '脱敏记录摘要',
    displayPrompt: '请整理脱敏记录',
    inputMode: 'data',
    redactionGate: true,
  },
];

const SAMPLE_DOMAIN_MODES: DomainModeSummary[] = [
  {
    packId: 'neutral-lab-pack',
    presetId: 'neutral-lab-mode',
    name: '中性实验模式',
    description: '领域模式测试',
    basePreset: 'standard',
    skillMounting: 'dynamic',
    quickTasks: SAMPLE_QUICK_TASKS,
    capabilities: {
      subdomainCount: 2,
      dynamicSkillCount: 4,
      totalSkillCount: 4,
      quickTaskCount: 2,
      readOnlyToolCount: 1,
      subdomains: [],
    },
  },
  {
    packId: 'other-pack',
    presetId: 'other-domain-mode',
    name: '其他领域模式',
    description: '第二领域模式',
    basePreset: 'standard',
    skillMounting: 'dynamic',
    quickTasks: [
      {
        id: 'qt-other-only',
        group: 'other',
        groupLabel: '其他',
        title: '其他任务',
        displayPrompt: '请执行其他领域任务',
        inputMode: 'data',
      },
    ],
    capabilities: {
      subdomainCount: 1,
      dynamicSkillCount: 1,
      totalSkillCount: 1,
      quickTaskCount: 1,
      readOnlyToolCount: 0,
      subdomains: [],
    },
  },
];

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('slash skills: 3-group layout, collapsible global, no 12-item truncation, unavailable retry without loop, domainExtensions refresh, bare /skill single-Enter submit, and span-scoped Escape dismiss', async () => {
  const manySkills: DshSkillOption[] = [];
  for (let i = 1; i <= 18; i += 1) {
    manySkills.push({
      name: `custom-research-${String(i).padStart(2, '0')}`,
      description: `Research skill #${i}`,
      role: 'research-action',
      invocationPolicy: i % 2 === 0 ? 'composable' : 'user-only',
      source: 'project-dsh',
    });
  }
  manySkills.push(
    {
      name: 'dataset-bound-audit',
      description: 'Needs dataset binding',
      role: 'research-action',
      invocationPolicy: 'user-only',
      source: 'domain-pack:neutral-lab-pack',
      datasetReady: false,
      disabled: true,
      missingDatasetSlots: ['ref-index'],
    },
    {
      name: 'global-formatter',
      description: 'Global helper',
      source: 'user-global',
      path: '/Users/tester/.dsh/skills/global-formatter/SKILL.md',
    },
  );

  let mode: 'unavailable' | 'ok' = 'unavailable';
  const loadCalls: Array<{ forceRefresh?: boolean; agentPreset?: string | null }> = [];
  const lookup: ComposerLookupAdapter = {
    resolveWorkspaceCwd: () => '/tmp/ws-1',
    async loadSkills(input) {
      loadCalls.push({ forceRefresh: input.forceRefresh, agentPreset: input.agentPreset });
      if (mode === 'unavailable') {
        return { skills: [], workspaceSignals: [], status: 'unavailable' };
      }
      return { skills: manySkills, workspaceSignals: ['git'], status: 'ok' };
    },
    async searchWorkspaceFiles() {
      return { ok: true, workspaceId: 'ws-1', query: '', items: [], truncated: false };
    },
  };

  let ctx: ComposerContextInput = {
    draftText: '',
    locked: false,
    workspaceId: 'ws-1',
    activePreset: 'neutral-lab-mode',
    domainModes: SAMPLE_DOMAIN_MODES,
    domainExtensionsVersion: 1,
    includeCatalogDefaults: false,
  };

  const engine = createComposerInteractionEngine({ initialContext: ctx, lookup });

  // Initial sync while host is unavailable -> settles to 'unavailable'
  engine.syncContext(ctx);
  await flushMicrotasks();
  assert.equal(engine.getSnapshot().skillsStatus, 'unavailable');
  assert.equal(loadCalls.length, 1);

  // Opening `/` while unavailable triggers ONE forceRefresh retry (and must NOT loop if still unavailable)
  ctx = { ...ctx, draftText: '/' };
  engine.syncCursor(1);
  engine.syncContext(ctx);
  await flushMicrotasks();
  assert.equal(loadCalls.length, 2);
  assert.equal(loadCalls[1]?.forceRefresh, true);
  assert.equal(engine.getSnapshot().skillsStatus, 'unavailable');
  // Re-syncing while menu remains open must NOT loop
  engine.syncContext(ctx);
  await flushMicrotasks();
  assert.equal(loadCalls.length, 2);

  // Explicit retry after host recovers -> populates all 19 research + 1 global without 12-item truncation
  mode = 'ok';
  await engine.retryLoadSkills();
  assert.equal(loadCalls.length, 3);
  const loadedSnap = engine.getSnapshot();
  assert.equal(loadedSnap.skillsStatus, 'ok');
  assert.equal(loadedSnap.groupedSkills.researchActionGroup.items.length, 19);
  assert.equal(loadedSnap.groupedSkills.globalGroup.items.length, 1);
  assert.equal(loadedSnap.globalExpanded, false, 'global group collapses by default on empty query');
  assert.equal(loadedSnap.visibleSkillOptions.length, 19, 'must NOT silently slice to 12 items');

  // Toggle global group open -> global skill joins visibleSkillOptions
  engine.toggleGlobalSkills();
  assert.equal(engine.getSnapshot().globalExpanded, true);
  assert.equal(engine.getSnapshot().visibleSkillOptions.length, 20);

  // Reactive refresh when domainExtensionsVersion changes
  ctx = { ...ctx, domainExtensionsVersion: 2 };
  engine.syncContext(ctx);
  await flushMicrotasks();
  assert.equal(loadCalls.length, 4);
  assert.equal(loadCalls[3]?.forceRefresh, true);

  // Unready dataset skill cannot be selected by Enter or selectSlashSkill
  ctx = { ...ctx, draftText: '/dataset-bound-audit' };
  engine.syncCursor(ctx.draftText.length);
  engine.syncContext(ctx);
  const unreadyEnter = makeKeyEvent({ key: 'Enter' });
  const unreadyOutcome = engine.handleKeyDown(unreadyEnter);
  assert.equal(unreadyOutcome.action, 'blocked-unready-skill');
  assert.equal(unreadyEnter.prevented, true);
  assert.equal(engine.selectSlashSkill('dataset-bound-audit'), null);

  // Bare exact `/custom-research-01` submits in a SINGLE Enter (shouldSubmitExactSlashOnEnter)
  ctx = { ...ctx, draftText: '/custom-research-01' };
  engine.syncCursor(ctx.draftText.length);
  engine.syncContext(ctx);
  const exactEnter = makeKeyEvent({ key: 'Enter' });
  const exactOutcome = engine.handleKeyDown(exactEnter);
  assert.deepEqual(exactOutcome, { action: 'submit' });
  assert.equal(exactEnter.prevented, true);
  assert.equal(engine.getSnapshot().slashMenuOpen, false);
  engine.resetTransientAfterSubmit();

  // Span-scoped Escape dismissal: dismissing `/custom` at start=0 keeps start=0 dismissed,
  // while typing a NEW slash trigger at a later index opens the popup again!
  ctx = { ...ctx, draftText: '/custom' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.syncContext(ctx);
  assert.equal(engine.getSnapshot().slashMenuOpen, true);

  const escEvt = makeKeyEvent({ key: 'Escape' });
  const escOutcome = engine.handleKeyDown(escEvt);
  assert.deepEqual(escOutcome, { action: 'dismiss-slash' });
  assert.equal(escEvt.prevented, true);
  assert.equal(escEvt.stopped, true, 'Escape must call stopPropagation when dismissing open popup');
  assert.equal(engine.getSnapshot().slashMenuOpen, false);

  // Typing another character in the SAME dismissed span (`/customx` at start=0) keeps popup dismissed
  ctx = { ...ctx, draftText: '/customx' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.syncContext(ctx);
  assert.equal(engine.getSnapshot().slashMenuOpen, false, 'same span must stay dismissed across handleInputChange');
  assert.equal(engine.getStateSnapshot().dismissedSlashStart, 0);

  // Move to a new slash span at index 8 (e.g. "/custom /glob") via handleInputChange -> re-opens because start (8) !== dismissedSlashStart (0)
  ctx = { ...ctx, draftText: '/custom /glob' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.syncContext(ctx);
  assert.equal(engine.getSnapshot().slashMenuOpen, true);
  assert.equal(engine.getSnapshot().slashMatch?.start, 8);
  assert.equal(engine.getStateSnapshot().dismissedSlashStart, null);

  engine.dispose();
});

test('scoped withHostTurnPortAsync + peekCachedHostSkillsCatalog isolate skills cache across test scopes', async () => {
  const customSkills: DshSkillOption[] = [
    { name: 'scoped-port-skill', description: 'From injected port', role: 'research-action' },
  ];
  const portA = createTestHostTurnPort({
    listSkills: async () => ({
      skills: customSkills,
      workspaceSignals: ['python'],
      status: 'ok',
    }),
  });

  await withHostTurnPortAsync(portA, async () => {
    assert.equal(peekCachedHostSkillsCatalog({ workspaceId: 'ws-a', agentPreset: 'standard' }), null);
    const loaded = await loadHostSkillsCatalog({ workspaceId: 'ws-a', agentPreset: 'standard' });
    assert.equal(loaded.status, 'ok');
    assert.equal(loaded.skills[0]?.name, 'scoped-port-skill');

    const peeked = peekCachedHostSkillsCatalog({ workspaceId: 'ws-a', agentPreset: 'standard' });
    assert.ok(peeked);
    assert.deepEqual(peeked.workspaceSignals, ['python']);
    assert.equal(peeked.skills[0]?.name, 'scoped-port-skill');
  });

  // Outside the scoped port, the scoped cache must NOT leak
  assert.equal(peekCachedHostSkillsCatalog({ workspaceId: 'ws-a', agentPreset: 'standard' }), null);
});

test('@ workspace files: 90ms debounce (0ms empty), monotonic request sequence drops stale out-of-order responses, real size/mtimeMs via HostEnvironmentPort, and extra Canvas mentions', async () => {
  const fakeClock = createFakeScheduler();
  const requests: Array<{ query: string; deferred: Deferred<WorkspaceSearchResult> }> = [];
  const lookup: ComposerLookupAdapter = {
    resolveWorkspaceCwd: () => '/tmp/ws-files',
    loadSkills: async () => ({ skills: [], workspaceSignals: [], status: 'ok' }),
    searchWorkspaceFiles(_wsId, query) {
      const deferred = createDeferred<WorkspaceSearchResult>();
      requests.push({ query, deferred });
      return deferred.promise;
    },
  };

  let ctx: ComposerContextInput = {
    draftText: '@',
    locked: false,
    workspaceId: 'ws-files',
    activePreset: 'standard',
    domainModes: [],
    getExtraMentionItems: (q) => (
      !q || 'protocol.pdf'.includes(q)
        ? [{
            source: 'canvas',
            nodeId: 'node-pdf-1',
            category: 'reference-source',
            categoryLabel: '引用资料',
            title: 'protocol.pdf',
            insertText: '@「protocol.pdf」',
          }]
        : []
    ),
  };

  const engine = createComposerInteractionEngine({
    initialContext: ctx,
    lookup,
    scheduler: fakeClock.scheduler,
  });

  // Empty `@` query schedules with 0ms delay
  engine.syncContext(ctx);
  assert.equal(fakeClock.pending.filter((t) => !t.cleared).length, 1);
  assert.equal(fakeClock.pending[0]?.ms, 0);
  fakeClock.flushAll();
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.query, '');
  assert.equal(engine.getSnapshot().workspaceMentionLoading, true);

  // Type non-empty query `@a` -> schedules with 90ms debounce
  ctx = { ...ctx, draftText: '@a' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.syncContext(ctx);
  const timerA = fakeClock.pending.filter((t) => !t.cleared).at(-1);
  assert.equal(timerA?.ms, COMPOSER_MENTION_DEBOUNCE_MS);
  fakeClock.flushAll();
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.query, 'a');

  // Rapidly refine query to `@ab` -> fires 90ms later while `@a` is still in-flight
  ctx = { ...ctx, draftText: '@ab' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.syncContext(ctx);
  fakeClock.flushAll();
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.query, 'ab');

  // Faster newer response (`@ab`) resolves FIRST
  const freshEntries: WorkspaceTreeEntry[] = [
    { name: 'ablation.csv', path: 'data/ablation.csv', kind: 'file', size: 4096, mtimeMs: 1_700_000_555 },
  ];
  requests[2]!.deferred.resolve({
    ok: true,
    workspaceId: 'ws-files',
    query: 'ab',
    items: freshEntries,
    truncated: false,
  });
  await flushMicrotasks();
  assert.equal(engine.getSnapshot().workspaceMentionLoading, false);
  assert.deepEqual(
    engine.getSnapshot().workspaceMentionEntries.map((e) => ({ path: e.path, size: e.size, mtimeMs: e.mtimeMs })),
    [{ path: 'data/ablation.csv', size: 4096, mtimeMs: 1_700_000_555 }],
  );
  assert.equal(engine.getSnapshot().knownWorkspacePaths.has('data/ablation.csv'), true);

  // Stale older response (`@a` and empty `@`) resolve AFTER -> MUST BE DROPPED
  requests[1]!.deferred.resolve({
    ok: true,
    workspaceId: 'ws-files',
    query: 'a',
    items: [{ name: 'ancient.txt', path: 'stale/ancient.txt', kind: 'file', size: 12, mtimeMs: 1 }],
    truncated: false,
  });
  requests[0]!.deferred.resolve({
    ok: true,
    workspaceId: 'ws-files',
    query: '',
    items: [{ name: 'root.txt', path: 'stale/root.txt', kind: 'file', size: 10, mtimeMs: 1 }],
    truncated: false,
  });
  await flushMicrotasks();
  assert.deepEqual(
    engine.getSnapshot().workspaceMentionEntries.map((e) => e.path),
    ['data/ablation.csv'],
    'out-of-order stale responses must be rejected by monotonic sequence guard',
  );

  // Extra Canvas mention prepends cleanly ahead of workspace files on matching query
  ctx = { ...ctx, draftText: '@' };
  engine.handleInputChange(ctx.draftText, ctx.draftText.length);
  engine.setContextInputs(ctx);
  const combined = engine.getSnapshot();
  assert.equal(combined.extraMentionOptions[0]?.source, 'canvas');
  assert.equal(combined.visibleMentionOptions[0]?.source, 'canvas');
  assert.equal(combined.visibleMentionOptions[1]?.source, 'workspace');

  engine.dispose();

  // Verify default lookup adapter routes CWD + searchWorkspaceFiles through HostEnvironmentPort
  // preserving real size & mtimeMs (never zeroing via listFileReferences)
  const memMaterials = createInMemoryMaterialsHost({
    workspaces: [
      {
        workspaceId: 'ws-port-1',
        path: '/lab/real-cwd',
        files: { 'tables/cohort.csv': 'id,value\n1,42\n' },
      },
    ],
  });
  memMaterials.seedFile('ws-port-1', 'tables/sized.tsv', 'a\tb\n1\t2\n', 1_710_123_456);
  const testEnv = createInMemoryHostEnvironmentPort({ materialsHost: memMaterials });
  await withHostEnvironmentPort(testEnv, async () => {
    assert.equal(resolveComposerWorkspaceCwd('ws-port-1'), '/lab/real-cwd');
    const adapter = createDefaultComposerLookupAdapter();
    assert.equal(adapter.resolveWorkspaceCwd('ws-port-1'), '/lab/real-cwd');
    const res = await adapter.searchWorkspaceFiles('ws-port-1', 'sized', { limit: 10 });
    assert.equal(res.ok, true);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0]?.path, 'tables/sized.tsv');
    assert.equal(res.items[0]?.size, 8);
    assert.equal(res.items[0]?.mtimeMs, 1_710_123_456);
    assert.equal(memMaterials.calls.searchWorkspaceFiles, 1);
    assert.equal(memMaterials.calls.listFileReferences, 0, 'must not call listFileReferences fallback');
  });
});

test('IME composition guard, Escape stopPropagation, Tab guard, synchronous clamping, trigger insertion, and ARIA combobox attributes', () => {
  const lookup: ComposerLookupAdapter = {
    resolveWorkspaceCwd: () => null,
    peekSkills: () => ({
      skills: [
        { name: 'alpha', description: 'Alpha', role: 'research-action', source: 'project-dsh' },
        { name: 'beta', description: 'Beta', role: 'research-action', source: 'project-dsh' },
      ],
      workspaceSignals: [],
      status: 'ok',
    }),
    loadSkills: async () => ({ skills: [], workspaceSignals: [], status: 'ok' }),
    searchWorkspaceFiles: async () => ({ ok: true, workspaceId: 'ws', query: '', items: [], truncated: false }),
  };

  let ctx: ComposerContextInput = {
    draftText: '/',
    locked: false,
    workspaceId: null,
    activePreset: 'standard',
    domainModes: [],
    includeCatalogDefaults: false,
  };
  const engine = createComposerInteractionEngine({ initialContext: ctx, lookup });

  // ARIA attributes while slash popup is open
  const openAria = computeComposerAriaProps({
    slashMenuId: 'slash-1',
    mentionMenuId: 'mention-1',
    view: engine.getSnapshot(),
  });
  assert.equal(openAria.role, 'combobox');
  assert.equal(openAria['aria-expanded'], true);
  assert.equal(openAria['aria-controls'], 'slash-1');
  assert.equal(openAria['aria-activedescendant'], 'slash-1-opt-0');

  // ArrowDown moves to index 1
  const downEvt = makeKeyEvent({ key: 'ArrowDown' });
  assert.deepEqual(engine.handleKeyDown(downEvt), { action: 'navigate-slash', index: 1 });
  assert.equal(downEvt.prevented, true);

  // Synchronous clamping when list shrinks from 2 items to 1 item
  ctx = { ...ctx, draftText: '/al' };
  engine.setContextInputs(ctx);
  engine.syncCursor(ctx.draftText.length);
  assert.equal(engine.getSnapshot().visibleSkillOptions.length, 1);
  assert.equal(engine.getSnapshot().safeActiveSkillIndex, 0);

  // IME compositionStart blocks keyboard actions; compositionEnd syncs cursor
  engine.handleCompositionStart();
  const imeDown = makeKeyEvent({ key: 'ArrowDown' });
  assert.deepEqual(engine.handleKeyDown(imeDown), { action: 'none' });
  assert.equal(imeDown.prevented, false);

  engine.handleCompositionEnd(3);
  assert.equal(engine.getSnapshot().cursorPos, 3);

  // WebKit keyCode 229 blocks Enter even after compositionEnd
  const webkit229 = makeKeyEvent({ key: 'Enter', keyCode: 229 });
  assert.deepEqual(engine.handleKeyDown(webkit229), { action: 'none' });
  assert.equal(webkit229.prevented, false);

  // Tab blocked when popup is open with 0 matching items
  ctx = { ...ctx, draftText: '/no-such-skill-xyz' };
  engine.setContextInputs(ctx);
  engine.syncCursor(ctx.draftText.length);
  assert.equal(engine.getSnapshot().slashMenuOpen, true);
  assert.equal(engine.getSnapshot().visibleSkillOptions.length, 0);
  const tabEvt = makeKeyEvent({ key: 'Tab' });
  assert.deepEqual(engine.handleKeyDown(tabEvt), { action: 'block-tab' });
  assert.equal(tabEvt.prevented, true);

  // Mention Escape calls stopPropagation and closes ARIA expanded state
  ctx = { ...ctx, draftText: '@missing' };
  engine.setContextInputs(ctx);
  engine.syncCursor(ctx.draftText.length);
  assert.equal(engine.getSnapshot().mentionMenuOpen, true);
  const mentionEsc = makeKeyEvent({ key: 'Escape' });
  assert.deepEqual(engine.handleKeyDown(mentionEsc), { action: 'dismiss-mention' });
  assert.equal(mentionEsc.prevented, true);
  assert.equal(mentionEsc.stopped, true);

  const closedAria = computeComposerAriaProps({
    slashMenuId: 'slash-1',
    mentionMenuId: 'mention-1',
    view: engine.getSnapshot(),
  });
  assert.equal(closedAria['aria-expanded'], false);
  assert.equal(closedAria['aria-controls'], undefined);
  assert.equal(closedAria['aria-activedescendant'], undefined);

  // insertTriggerChar adds separating space when preceded by non-whitespace
  ctx = { ...ctx, draftText: '检查结果' };
  engine.setContextInputs(ctx);
  const inserted = engine.insertTriggerChar('/', 4);
  assert.deepEqual(inserted, { nextText: '检查结果 /', nextCursor: 6 });

  engine.dispose();
});

test('Domain Quick Task lifecycle (internal + controlled) and Local Redaction Gate toggle/requirement/error-recovery', () => {
  const lookup: ComposerLookupAdapter = {
    resolveWorkspaceCwd: () => '/tmp/ws-redact',
    peekSkills: () => ({
      skills: [{ name: 'lit-review', description: 'Lit review', role: 'methodology', source: 'project-dsh' }],
      workspaceSignals: [],
      status: 'ok',
    }),
    loadSkills: async () => ({ skills: [], workspaceSignals: [], status: 'ok' }),
    searchWorkspaceFiles: async () => ({ ok: true, workspaceId: 'ws', query: '', items: [], truncated: false }),
  };

  // 1. Uncontrolled mode (Session): quick task selection, redaction auto-arm, slash pick clear, error recovery, preset switch clear
  let sessionCtx: ComposerContextInput = {
    draftText: '',
    locked: false,
    workspaceId: 'ws-redact',
    activePreset: 'neutral-lab-mode',
    domainModes: SAMPLE_DOMAIN_MODES,
  };
  const sessionEngine = createComposerInteractionEngine({ initialContext: sessionCtx, lookup });
  assert.equal(sessionEngine.getSnapshot().activeDomainMode?.presetId, 'neutral-lab-mode');
  assert.equal(sessionEngine.getSnapshot().activeQuickTasks.length, 2);

  // Pick redactionGate:true quick task -> inserts displayPrompt and auto-arms redaction
  const picked = sessionEngine.selectQuickTask(SAMPLE_QUICK_TASKS[1]!);
  assert.equal(picked.nextText, '请整理脱敏记录');
  assert.equal(picked.nextCursor, '请整理脱敏记录'.length);
  sessionCtx = { ...sessionCtx, draftText: picked.nextText };
  sessionEngine.setContextInputs(sessionCtx);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, 'qt-redacted-brief');
  assert.equal(sessionEngine.getSnapshot().quickTaskRequiresRedaction, true);
  assert.equal(sessionEngine.getSnapshot().effectiveRedactionGate, true);

  const req = sessionEngine.evaluateRedactionForSubmit();
  assert.equal(req.redactionRequired, true);
  assert.equal(req.triggeredByQuickTask, true);
  assert.equal(req.activeQuickTaskId, 'qt-redacted-brief');

  // Typing `/` and selecting a slash skill clears pendingQuickTaskId
  sessionCtx = { ...sessionCtx, draftText: '/lit' };
  sessionEngine.handleInputChange('/lit', 4);
  sessionEngine.setContextInputs(sessionCtx);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, null);

  // Manual toggle + error recovery re-arms gate and restores quick task ID
  sessionEngine.setManualRedactionGate(false);
  assert.equal(sessionEngine.getSnapshot().effectiveRedactionGate, false);
  const recovered = sessionEngine.recoverRedactionAfterError({
    currentDraft: '',
    restoreDraftOnError: '请整理脱敏记录：姓名：张明',
    currentPendingQuickTaskId: null,
    submittedQuickTaskId: 'qt-redacted-brief',
    redactionGateRequired: true,
  });
  assert.equal(recovered.manualRedactionGate, true);
  assert.equal(recovered.pendingQuickTaskId, 'qt-redacted-brief');
  assert.equal(sessionEngine.getSnapshot().manualRedactionGate, true);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, 'qt-redacted-brief');

  // Switching to another domain pack or builtin auto-clears pendingQuickTaskId
  sessionCtx = { ...sessionCtx, activePreset: 'other-domain-mode' };
  sessionEngine.syncContext(sessionCtx);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, null);

  sessionEngine.selectQuickTask(SAMPLE_DOMAIN_MODES[1]!.quickTasks[0]!);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, 'qt-other-only');
  sessionCtx = { ...sessionCtx, activePreset: 'standard' };
  sessionEngine.syncContext(sessionCtx);
  assert.equal(sessionEngine.getSnapshot().pendingQuickTaskId, null);
  sessionEngine.dispose();

  // 2. Controlled mode (Canvas external store adapter)
  let externalQuickTaskId: string | null = null;
  const externalChanges: Array<string | null> = [];
  let canvasCtx: ComposerContextInput = {
    draftText: '',
    locked: false,
    workspaceId: 'ws-redact',
    activePreset: 'neutral-lab-mode',
    domainModes: SAMPLE_DOMAIN_MODES,
    controlledPendingQuickTaskId: externalQuickTaskId,
    onPendingQuickTaskIdChange: (nextId) => {
      externalQuickTaskId = nextId;
      externalChanges.push(nextId);
    },
  };
  const canvasEngine = createComposerInteractionEngine({ initialContext: canvasCtx, lookup });
  canvasEngine.selectQuickTask(SAMPLE_QUICK_TASKS[0]!);
  assert.equal(externalQuickTaskId, 'qt-qc-baseline');
  canvasCtx = {
    ...canvasCtx,
    draftText: SAMPLE_QUICK_TASKS[0]!.displayPrompt,
    controlledPendingQuickTaskId: externalQuickTaskId,
  };
  canvasEngine.syncContext(canvasCtx);
  assert.equal(canvasEngine.getSnapshot().pendingQuickTaskId, 'qt-qc-baseline');

  // Clearing text reconciles controlled pendingQuickTaskId -> null
  canvasEngine.handleInputChange('', 0);
  assert.equal(externalQuickTaskId, null);
  assert.deepEqual(externalChanges, ['qt-qc-baseline', null]);
  canvasEngine.dispose();
});

test('session-draft-store scopes drafts per (workspaceId, sessionId) and resets cleanly', () => {
  resetSessionComposerDrafts();
  assert.equal(getSessionComposerDraft('ws-1', null), '');
  setSessionComposerDraft('ws-1', null, '新会话草稿');
  setSessionComposerDraft('ws-1', 'sess-a', '会话 A 草稿');
  setSessionComposerDraft('ws-2', 'sess-a', '工作区 2 草稿');

  assert.equal(getSessionComposerDraft('ws-1', null), '新会话草稿');
  assert.equal(getSessionComposerDraft('ws-1', 'sess-a'), '会话 A 草稿');
  assert.equal(getSessionComposerDraft('ws-2', 'sess-a'), '工作区 2 草稿');

  clearSessionComposerDraft('ws-1', 'sess-a');
  assert.equal(getSessionComposerDraft('ws-1', 'sess-a'), '');
  assert.equal(getSessionComposerDraft('ws-1', null), '新会话草稿');

  resetSessionComposerDrafts();
  assert.equal(getSessionComposerDraft('ws-1', null), '');
  assert.equal(getSessionComposerDraft('ws-2', 'sess-a'), '');
});

let disposeSsrHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeSsrHarness?.();
});

test('SSR parity: SessionChatPane & ResearchCanvasDraftInput share grouped `/` popup (no 12-item truncation, collapsible global, policy tags, retry UI) and combobox ARIA', async () => {
  const harness = await loadTsxHarness<{
    renderParity: () => Promise<{
      sessionSlashHtml: string;
      canvasSlashHtml: string;
      sessionUnavailablePopupHtml: string;
      sessionMentionUnboundHtml: string;
    }>;
  }>({
    resolveDir,
    sourcefile: 'composer-parity-ssr-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { ComposerSlashSkillPopup, ComposerMentionPopup } from './ComposerAutocompletePopups.tsx';
      import { groupAndFilterSlashSkills } from './canvas-slash-skills.ts';
      import { createTestHostTurnPort, loadHostSkillsCatalog, withHostTurnPortAsync } from './host-turn-runtime.ts';
      import { resetSessionComposerDrafts, setSessionComposerDraft } from './session-draft-store.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      export async function renderParity() {
        const skills = [];
        for (let i = 1; i <= 15; i += 1) {
          skills.push({
            name: 'lab-skill-' + String(i).padStart(2, '0'),
            description: 'Lab skill ' + i,
            role: 'research-action',
            invocationPolicy: i % 2 === 0 ? 'composable' : 'user-only',
            source: 'project-dsh',
          });
        }
        skills.push({
          name: 'global-extra',
          description: 'Global helper skill',
          source: 'user-global',
          path: '/Users/tester/.dsh/skills/global-extra/SKILL.md',
        });

        const port = createTestHostTurnPort({
          listSkills: async () => ({ skills, workspaceSignals: [], status: 'ok' }),
        });

        return withHostTurnPortAsync(port, async () => {
          await loadHostSkillsCatalog({ workspaceId: 'ws-parity', agentPreset: 'standard' });
          await loadHostSkillsCatalog({ agentPreset: 'standard' });

          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            recordPresentation: false,
            switchingProject: false,
            locale: 'zh',
            projectId: 'proj-parity',
            projectName: 'Parity',
            agentPreset: 'standard',
            nodes: [{
              id: 'draft-parity',
              position: { x: 0, y: 0 },
              data: {
                kind: 'thought',
                question: '/',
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
                isRoot: true,
                isBranch: false,
                isEvaluator: false,
                isCollapsed: false,
                archived: false,
                frameColor: 'neutral',
                frameCarry: false,
                evidence: null,
                evidenceSummary: '',
                createdAt: '2026-01-01T00:00:00Z',
                modifiedAt: '2026-01-01T00:00:00Z',
                questionDraft: {
                  version: 1,
                  requestId: 'draft-parity',
                  projectId: 'proj-parity',
                  intent: 'root',
                  sourceNodeIds: [],
                  sourceSnapshots: [],
                  question: '/',
                  branchDraftText: '/',
                  composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                  createdAt: '2026-01-01T00:00:00Z',
                  updatedAt: '2026-01-01T00:00:00Z',
                },
              },
            }],
            edges: [],
            history: emptyHistory(),
          });

          const init = useWorkbench.getInitialState();
          const current = useWorkbench.getState();
          const prev = { ...init };
          Object.assign(init, current);
          try {
            setSessionComposerDraft('ws-parity', null, '/');
            const sessionSlashHtml = renderToStaticMarkup(
              React.createElement(SessionChatPane, {
                workspaceId: 'ws-parity',
                sessionId: null,
                locale: 'zh',
                onSelectSession: () => {},
                onSendTurnToCanvas: () => {},
              }),
            );

            const canvasSlashHtml = renderToStaticMarkup(
              React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-parity' }),
            );

            const emptyGrouped = groupAndFilterSlashSkills([], 'nonexistent-xyz', { includeCatalogDefaults: false });
            const sessionUnavailablePopupHtml = renderToStaticMarkup(
              React.createElement(ComposerSlashSkillPopup, {
                scope: 'session',
                ownerId: 'session',
                menuId: 'slash-unavail',
                locale: 'zh',
                groupedSkills: emptyGrouped,
                skillsCount: 0,
                skillsStatus: 'unavailable',
                slashQuery: '',
                globalExpanded: false,
                safeActiveSkillIndex: -1,
                onHoverIndex: () => {},
                onSelectSkill: () => {},
                onToggleGlobal: () => {},
                onRetryLoad: () => {},
                onOpenDatasetSettings: () => {},
              }),
            );

            const sessionMentionUnboundHtml = renderToStaticMarkup(
              React.createElement(ComposerMentionPopup, {
                scope: 'session',
                ownerId: 'session',
                menuId: 'mention-unbound',
                locale: 'zh',
                workspaceId: null,
                mentionQuery: '',
                extraMentionOptions: [],
                workspaceMentionOptions: [],
                workspaceLoading: false,
                safeActiveMentionIndex: -1,
                onHoverIndex: () => {},
                onSelectOption: () => {},
              }),
            );

            return {
              sessionSlashHtml,
              canvasSlashHtml,
              sessionUnavailablePopupHtml,
              sessionMentionUnboundHtml,
            };
          } finally {
            resetSessionComposerDrafts();
            Object.assign(init, prev);
            resetWorkbenchStore();
          }
        });
      }
    `,
  });
  disposeSsrHarness = harness.dispose;

  const {
    sessionSlashHtml,
    canvasSlashHtml,
    sessionUnavailablePopupHtml,
    sessionMentionUnboundHtml,
  } = await harness.exports.renderParity();

  for (const [label, html] of [
    ['session', sessionSlashHtml],
    ['canvas', canvasSlashHtml],
  ] as const) {
    assert.match(html, /role="combobox"/, `${label} textarea must expose role="combobox"`);
    assert.match(html, /aria-expanded="true"/, `${label} textarea must expose aria-expanded="true" when slash menu open`);
    assert.match(html, /aria-controls="[^"]+"/, `${label} textarea must wire aria-controls`);
    assert.match(html, /aria-activedescendant="[^"]+-opt-0"/, `${label} textarea must wire aria-activedescendant`);
    assert.match(html, /data-slash-group="methodology"/, `${label} must render methodology group`);
    assert.match(html, /data-slash-group="research-action"/, `${label} must render research-action group`);
    assert.match(html, /data-slash-group="global"/, `${label} must render collapsible global group`);
    assert.match(html, /data-slash-toggle-global=""/, `${label} must render global collapse toggle`);
    assert.match(html, /data-slash-option="lab-skill-15"/, `${label} must render >12 items without silent truncation`);
    assert.match(html, /可组合/, `${label} must display composable invocationPolicy badge`);
    assert.match(html, /仅人工/, `${label} must display user-only invocationPolicy badge`);
  }

  assert.match(sessionUnavailablePopupHtml, /data-slash-empty-status="unavailable"/);
  assert.match(sessionUnavailablePopupHtml, /data-slash-retry-btn=""/);
  assert.match(sessionUnavailablePopupHtml, /重试加载/);
  assert.match(sessionMentionUnboundHtml, /data-mention-workspace-unbound=""/);
});

test('global skill group collapses cleanly on non-empty query and resets override when returning to bare slash', async () => {
  const skills: DshSkillOption[] = [
    {
      name: 'glob-alpha',
      description: 'Global skill',
      source: 'user-global',
      path: '/Users/tester/.dsh/skills/glob-alpha/SKILL.md',
    },
    { name: 'lab-check', description: 'Action skill', role: 'research-action', source: 'project-dsh' },
  ];
  let ctx: ComposerContextInput = {
    draftText: '/glob',
    locked: false,
    workspaceId: 'ws-1',
    activePreset: 'standard',
    domainModes: SAMPLE_DOMAIN_MODES,
    includeCatalogDefaults: false,
  };
  const engine = createComposerInteractionEngine({
    initialContext: ctx,
    lookup: {
      resolveWorkspaceCwd: () => '/tmp/ws-1',
      loadSkills: async () => ({ skills, workspaceSignals: [], status: 'ok' }),
      searchWorkspaceFiles: async () => ({ ok: true, items: [], truncated: false }),
    },
  });
  engine.syncContext(ctx);
  await flushMicrotasks();

  // Non-empty query expands global group by default (`defaultExpanded: true`)
  assert.equal(engine.getSnapshot().globalExpanded, true);
  assert.ok(engine.getSnapshot().visibleSkillOptions.some((s) => s.name === 'glob-alpha'));

  // Clicking collapse MUST actually collapse the global group even on non-empty query
  engine.toggleGlobalSkills();
  assert.equal(engine.getSnapshot().globalExpanded, false);
  assert.equal(engine.getSnapshot().visibleSkillOptions.some((s) => s.name === 'glob-alpha'), false);

  // Clearing back to bare `/` resets the override so global defaults back to collapsed (not stuck open)
  ctx = { ...ctx, draftText: '/' };
  engine.handleInputChange('/', 1);
  engine.syncContext(ctx);
  assert.equal(engine.getStateSnapshot().globalExpandedOverride, null);
  assert.equal(engine.getSnapshot().globalExpanded, false);

  // Expanding on bare `/` still works
  engine.toggleGlobalSkills();
  assert.equal(engine.getSnapshot().globalExpanded, true);

  engine.dispose();
});

test('workspace switch A->B clears stale mention entries and knownWorkspacePaths and restarts search cleanly', async () => {
  const timers = createFakeScheduler();
  const wsBDeferred = createDeferred<WorkspaceSearchResult>();
  let ctx: ComposerContextInput = {
    draftText: '@alpha',
    locked: false,
    workspaceId: 'ws-a',
    activePreset: 'standard',
    domainModes: SAMPLE_DOMAIN_MODES,
  };
  const engine = createComposerInteractionEngine({
    initialContext: ctx,
    scheduler: timers.scheduler,
    lookup: {
      resolveWorkspaceCwd: (wsId) => (wsId ? `/tmp/${wsId}` : null),
      loadSkills: async () => ({ skills: [], workspaceSignals: [], status: 'ok' }),
      searchWorkspaceFiles: async (wsId: string) => {
        if (wsId === 'ws-a') {
          return {
            ok: true,
            items: [{ name: 'only.csv', path: 'ws-a/only.csv', kind: 'file', size: 120, mtimeMs: 1 }],
            truncated: false,
          };
        }
        return wsBDeferred.promise;
      },
    },
  });

  engine.syncContext(ctx);
  assert.deepEqual(timers.flushAll(), [COMPOSER_MENTION_DEBOUNCE_MS]);
  await flushMicrotasks();
  assert.deepEqual(engine.getSnapshot().workspaceMentionEntries.map((e) => e.path), ['ws-a/only.csv']);
  assert.equal(engine.getSnapshot().knownWorkspacePaths.has('ws-a/only.csv'), true);

  // Switch workspace A -> B while `@alpha` stays open
  ctx = { ...ctx, workspaceId: 'ws-b' };
  engine.syncContext(ctx);
  assert.deepEqual(engine.getSnapshot().workspaceMentionEntries, []);
  assert.equal(engine.getSnapshot().knownWorkspacePaths.size, 0);

  // Debounce fires -> loading is visible (not suppressed by ws-a entries)
  assert.deepEqual(timers.flushAll(), [COMPOSER_MENTION_DEBOUNCE_MS]);
  assert.equal(engine.getSnapshot().workspaceMentionLoading, true);
  assert.deepEqual(engine.getSnapshot().workspaceMentionEntries, []);

  wsBDeferred.resolve({
    ok: true,
    items: [{ name: 'fresh.csv', path: 'ws-b/fresh.csv', kind: 'file', size: 256, mtimeMs: 2 }],
    truncated: false,
  });
  await flushMicrotasks();
  assert.equal(engine.getSnapshot().workspaceMentionLoading, false);
  assert.deepEqual(engine.getSnapshot().workspaceMentionEntries.map((e) => e.path), ['ws-b/fresh.csv']);

  engine.dispose();
});

test('pauseEffects preserves subscribers and allows React 19 StrictMode remount recovery', async () => {
  let skillCalls = 0;
  let notifications = 0;
  const ctx: ComposerContextInput = {
    draftText: '/',
    locked: false,
    workspaceId: 'ws-1',
    activePreset: 'standard',
    domainModes: SAMPLE_DOMAIN_MODES,
  };
  const engine = createComposerInteractionEngine({
    initialContext: ctx,
    lookup: {
      resolveWorkspaceCwd: () => '/tmp/ws-1',
      loadSkills: async () => {
        skillCalls += 1;
        return {
          skills: [{ name: `skill-${skillCalls}`, description: 'Loaded', role: 'research-action' }],
          workspaceSignals: [],
          status: 'ok',
        };
      },
      searchWorkspaceFiles: async () => ({ ok: true, items: [], truncated: false }),
    },
  });

  const unsubscribe = engine.subscribe(() => {
    notifications += 1;
  });

  // StrictMode cycle: mount 1 -> cleanup (pauseEffects) -> mount 2
  engine.syncContext(ctx);
  engine.pauseEffects();
  engine.syncContext(ctx);
  await flushMicrotasks();

  assert.equal(skillCalls, 2);
  assert.ok(notifications > 0, 'subscriber must remain active across StrictMode pauseEffects + remount');
  assert.equal(engine.getSnapshot().skills[0]?.name, 'skill-2');
  assert.equal(engine.getSnapshot().skillsStatus, 'ok');

  unsubscribe();
  engine.dispose();
});
