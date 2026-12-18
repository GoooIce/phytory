import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  LOCALE_KEY,
  loadSettings,
  readStoredLocale,
  saveLocale,
  type WorkbenchLocale,
} from './settings.ts';
import {
  getHostLocale,
  setHostLocale,
  subscribeHostLocale,
  type ThoughtDagHost,
} from './host-bridge.ts';
import {
  createWorkbenchStore,
  resetWorkbenchStore,
  startWorkbenchPersistence,
  useWorkbench,
} from '../store.ts';
import { createSessionStageStore } from './session-stage-store.ts';
import {
  DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN,
  DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
  isDefaultGenerativeExplorationBadge,
  normalizeGenerativeExplorationBadge,
} from './session-stage/stage-badges.ts';
import { ReportStageCard, badgeTextForCard } from '../session/ReportStageCard.tsx';
import { ReportFocusedView } from '../session/ReportFocusedView.tsx';

function installTestWindow(options?: {
  initialStorage?: Record<string, string>;
  host?: ThoughtDagHost;
}) {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>(Object.entries(options?.initialStorage ?? {}));
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const fakeWindow = {
    localStorage: {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    __dshThoughtDagHost: options?.host,
  };
  (globalThis as { window?: unknown }).window = fakeWindow;
  return {
    storage: store,
    window: fakeWindow,
    restore() {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    },
  };
}

function createFakeHostLocaleBridge(initial: WorkbenchLocale = 'zh') {
  let active: WorkbenchLocale = initial;
  const listeners = new Set<(locale: WorkbenchLocale) => void>();
  const setCalls: WorkbenchLocale[] = [];
  const host: ThoughtDagHost = {
    getLocale: () => active,
    setLocale: (next: WorkbenchLocale) => {
      setCalls.push(next);
      if (active !== next) {
        active = next;
        for (const fn of [...listeners]) fn(active);
      }
      return true;
    },
    subscribeLocale: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    host,
    setCalls,
    get active() { return active; },
    get listenerCount() { return listeners.size; },
    emitHostChange(next: WorkbenchLocale) {
      active = next;
      for (const fn of [...listeners]) fn(next);
    },
  };
}

test('workbench setLocale synchronizes with host LocaleRuntime and degrades gracefully without one (#285)', () => {
  // 1. Standalone without host LocaleRuntime: graceful no-op
  const standaloneEnv = installTestWindow();
  try {
    resetWorkbenchStore();
    assert.equal(getHostLocale(), null);
    assert.equal(setHostLocale('en'), false);
    const offStandalone = subscribeHostLocale(() => {
      throw new Error('should not fire without host bridge');
    });
    offStandalone();

    useWorkbench.getState().setLocale('en');
    assert.equal(useWorkbench.getState().locale, 'en');
    assert.equal(standaloneEnv.storage.get(LOCALE_KEY), 'en');
    useWorkbench.getState().setLocale('zh');
    assert.equal(useWorkbench.getState().locale, 'zh');
  } finally {
    resetWorkbenchStore();
    standaloneEnv.restore();
  }

  // 2. With host LocaleRuntime: bidirectional sync without loops
  const fakeHost = createFakeHostLocaleBridge('zh');
  const env = installTestWindow({ host: fakeHost.host });
  try {
    resetWorkbenchStore();
    startWorkbenchPersistence();
    assert.equal(fakeHost.listenerCount, 1);

    // Workbench -> Host (zh -> en -> zh)
    useWorkbench.getState().setLocale('en');
    assert.equal(useWorkbench.getState().locale, 'en');
    assert.equal(fakeHost.active, 'en');
    assert.deepEqual(fakeHost.setCalls, ['en']);
    assert.equal(env.storage.get(LOCALE_KEY), 'en');

    useWorkbench.getState().setLocale('zh');
    assert.equal(useWorkbench.getState().locale, 'zh');
    assert.equal(fakeHost.active, 'zh');
    assert.deepEqual(fakeHost.setCalls, ['en', 'zh']);

    // Host locale/change -> Workbench (updates store + storage without echoing back to host.setLocale)
    fakeHost.emitHostChange('en');
    assert.equal(useWorkbench.getState().locale, 'en');
    assert.equal(env.storage.get(LOCALE_KEY), 'en');
    assert.deepEqual(fakeHost.setCalls, ['en', 'zh'], 'host-initiated locale/change must not echo back into host.setLocale');
  } finally {
    resetWorkbenchStore();
    assert.equal(fakeHost.listenerCount, 0, 'resetWorkbenchStore must clean up host locale subscription');
    env.restore();
  }
});

test('page reload preserves synchronized locale across workbench store and host LocaleRuntime (#285)', () => {
  // Case A: User previously persisted 'en' in workbench storage; on reload host starts provisionally in 'zh'
  const fakeHostReload = createFakeHostLocaleBridge('zh');
  const reloadEnv = installTestWindow({
    initialStorage: { [LOCALE_KEY]: 'en' },
    host: fakeHostReload.host,
  });
  try {
    assert.equal(readStoredLocale(), 'en');
    assert.equal(loadSettings().locale, 'en');
    const wb = createWorkbenchStore();
    wb.startPersistence();
    assert.equal(wb.store.getState().locale, 'en');
    assert.equal(fakeHostReload.active, 'en');
    assert.deepEqual(fakeHostReload.setCalls, ['en']);
    wb.reset();
  } finally {
    reloadEnv.restore();
  }

  // Case B: Fresh browser with no stored workbench locale adopts host LocaleRuntime active locale ('en')
  const fakeHostFresh = createFakeHostLocaleBridge('en');
  const freshEnv = installTestWindow({ host: fakeHostFresh.host });
  try {
    assert.equal(readStoredLocale(), null);
    const wb = createWorkbenchStore();
    wb.startPersistence();
    assert.equal(wb.store.getState().locale, 'en');
    assert.deepEqual(fakeHostFresh.setCalls, [], 'adopting host locale on fresh boot must not write back to host');

    // Switching back to zh persists and syncs
    saveLocale('zh');
    wb.store.getState().setLocale('zh');
    assert.equal(fakeHostFresh.active, 'zh');
    wb.reset();
  } finally {
    freshEnv.restore();
  }

  // Case C: Stored 'en' matching provisional host locale 'en' still calls setLocale('en') so async host settings adoption cannot revert it
  const fakeHostProvisional = createFakeHostLocaleBridge('en');
  const provisionalEnv = installTestWindow({
    initialStorage: { [LOCALE_KEY]: 'en' },
    host: fakeHostProvisional.host,
  });
  try {
    const wb = createWorkbenchStore();
    wb.startPersistence();
    assert.equal(wb.store.getState().locale, 'en');
    assert.deepEqual(
      fakeHostProvisional.setCalls,
      ['en'],
      'must still commit stored locale to host LocaleRuntime when provisional active locale already matches',
    );
    wb.reset();
  } finally {
    provisionalEnv.restore();
  }
});

test('default Exploration Block badges localize dynamically by active locale while custom badges stay untouched (#285)', () => {
  // 1. Helper classification & normalization
  assert.equal(isDefaultGenerativeExplorationBadge('生成式探索块'), true);
  assert.equal(isDefaultGenerativeExplorationBadge('Generative Exploration'), true);
  assert.equal(isDefaultGenerativeExplorationBadge('generative exploration'), true);
  assert.equal(isDefaultGenerativeExplorationBadge('Cohort Diff'), false);
  assert.equal(isDefaultGenerativeExplorationBadge('药物队列对比'), false);
  assert.equal(normalizeGenerativeExplorationBadge(undefined), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);
  assert.equal(normalizeGenerativeExplorationBadge('Generative Exploration'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);
  assert.equal(normalizeGenerativeExplorationBadge('Cohort Diff'), 'Cohort Diff');

  // 2. Persisted card with legacy hardcoded Chinese default badge renders dynamically in en and zh
  const persistedZhCard = normalizeReportStageCard({
    id: 'view-persisted-zh',
    viewId: 'view-persisted-zh',
    kind: 'artifact',
    title: 'Dose-Response Summary',
    badge: DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
    source: 'session_artifact',
    status: 'ready',
    span: 'wide',
    blocks: [
      { id: 'gen-1', kind: 'generative_layout', title: 'Dose-Response Summary', payload: { code: 'm = Metric("N", 42)\nroot = Stack([m])' } },
    ],
  });
  assert.ok(persistedZhCard);
  assert.equal(badgeTextForCard(persistedZhCard, 'en'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN);
  assert.equal(badgeTextForCard(persistedZhCard, 'zh'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);

  // 3. Persisted card stored with English default badge renders dynamically in zh and en
  const persistedEnCard = normalizeReportStageCard({
    ...persistedZhCard,
    id: 'view-persisted-en',
    viewId: 'view-persisted-en',
    badge: DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN,
  });
  assert.ok(persistedEnCard);
  assert.equal(badgeTextForCard(persistedEnCard, 'zh'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);
  assert.equal(badgeTextForCard(persistedEnCard, 'en'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN);

  // 4. Badge-less generative_layout card still resolves localized default exploration badge
  assert.equal(badgeTextForCard({ ...persistedZhCard, badge: '' }, 'en'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN);
  assert.equal(badgeTextForCard({ ...persistedZhCard, badge: '' }, 'zh'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);

  // 5. Custom non-default badges remain completely untouched in both locales
  const customCard = normalizeReportStageCard({
    ...persistedZhCard,
    id: 'view-custom-badge',
    viewId: 'view-custom-badge',
    badge: 'Cohort Diff · Phase II',
  });
  assert.ok(customCard);
  assert.equal(badgeTextForCard(customCard, 'en'), 'Cohort Diff · Phase II');
  assert.equal(badgeTextForCard(customCard, 'zh'), 'Cohort Diff · Phase II');

  // 6. Stage store streaming + settled projections normalize default badges and preserve custom badges across updates
  const stageStore = createSessionStageStore();
  const wsId = 'ws-badge-285';
  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'gen-default',
    title: 'Default Block',
    code: 'm = Metric("N", 12)\nroot = Stack([m])',
    isStreaming: true,
    streamTurnId: 't-1',
  });
  const streamingDefault = stageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.viewId === 'gen-default');
  assert.ok(streamingDefault);
  assert.equal(badgeTextForCard(streamingDefault, 'en'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN);
  assert.equal(badgeTextForCard(streamingDefault, 'zh'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);

  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'gen-default',
    title: 'Default Block',
    code: 'm = Metric("N", 12)\nroot = Stack([m])',
  });
  const settledDefault = stageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.viewId === 'gen-default');
  assert.ok(settledDefault);
  assert.equal(badgeTextForCard(settledDefault, 'en'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN);
  assert.equal(badgeTextForCard(settledDefault, 'zh'), DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH);

  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'gen-custom',
    title: 'Custom Badge Block',
    code: 'm = Metric("N", 8)\nroot = Stack([m])',
    badge: 'Clinical Biomarkers',
  });
  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'gen-custom',
    title: 'Custom Badge Block v2',
    code: 'm = Metric("N", 9)\nroot = Stack([m])',
    badge: DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
  });
  const updatedCustom = stageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.viewId === 'gen-custom');
  assert.ok(updatedCustom);
  assert.equal(badgeTextForCard(updatedCustom, 'en'), 'Clinical Biomarkers');
  assert.equal(badgeTextForCard(updatedCustom, 'zh'), 'Clinical Biomarkers');

  // 7. Rendered ReportStageCard & ReportFocusedView reflect localized badges in DOM output
  const noop = () => {};
  const cardHtmlEn = renderToStaticMarkup(
    React.createElement(ReportStageCard, {
      card: persistedZhCard,
      pinned: false,
      cited: false,
      locale: 'en',
      onFocus: noop,
      onCite: noop,
      onTogglePin: noop,
      onRefresh: noop,
      onSendToCanvas: noop,
    }),
  );
  assert.match(cardHtmlEn, /<span class="wb-report-stage-chip">Generative Exploration<\/span>/);
  assert.doesNotMatch(cardHtmlEn, /<span class="wb-report-stage-chip">生成式探索块<\/span>/);

  const focusedHtmlEn = renderToStaticMarkup(
    React.createElement(ReportFocusedView, {
      card: persistedZhCard,
      pinned: false,
      cited: false,
      activeFilters: {},
      selectedRows: [],
      locale: 'en',
      onBack: noop,
      onCite: noop,
      onTogglePin: noop,
      onRefresh: noop,
      onSendToCanvas: noop,
      onToggleRow: noop,
      onClearRows: noop,
    }),
  );
  assert.match(focusedHtmlEn, /<span class="wb-report-stage-chip">Generative Exploration<\/span>/);

  const customCardHtmlEn = renderToStaticMarkup(
    React.createElement(ReportStageCard, {
      card: customCard,
      pinned: false,
      cited: false,
      locale: 'en',
      onFocus: noop,
      onCite: noop,
      onTogglePin: noop,
      onRefresh: noop,
      onSendToCanvas: noop,
    }),
  );
  assert.match(customCardHtmlEn, /<span class="wb-report-stage-chip">Cohort Diff · Phase II<\/span>/);
});
