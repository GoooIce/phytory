import { useSyncExternalStore, type ComponentType } from 'react';
import type {
  DomainModeConfig,
  DomainModeStaticCapabilities,
  DomainQuickTaskDef,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import type {
  DomainReportPresetDef,
  DomainStageActionDef,
  StageViewDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateStageViewDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchGraph, WorkbenchNode } from './model.ts';
import type { WorkbenchRoute } from './ui-slice.ts';
import type { ResearchEntity } from './research.ts';
import {
  normalizeStaticCapabilities,
  type DomainModeSummary,
} from './domain-mode-mounting.ts';

export type { DomainModeSummary };

export type DomainReportPresetDescriptor = DomainReportPresetDef & { packId: string };
export type DomainStageActionDescriptor = DomainStageActionDef;
export type DomainStageViewDescriptor = StageViewDef & { packId: string; packName?: string };

export interface DomainLedgerRouteDescriptor {
  id: WorkbenchRoute | string;
  labelZh: string;
  labelEn: string;
  readOnlyAllowed?: boolean;
  component?: ComponentType<Record<string, unknown>>;
  isolatedPanelUrl?: string;
  navigationScopeZh?: string;
  navigationScopeEn?: string;
  datasetRequirements?: readonly string[];
  missingDatasetSlots?: readonly string[];
}

export interface DomainCanvasExampleQuestion {
  key: string;
  label: string;
  question: string;
  step: string;
  referenceNodeIds?: string[];
  rowId?: string;
  pointIndex?: number;
}

export interface DomainCanvasExampleSourceReturn {
  nodeId: string;
  step: string;
  label: string;
  available: boolean;
  fixture: boolean;
}

export interface DomainCanvasExampleSignalPanelRow {
  id: string;
  name: string;
  cells: readonly string[];
}

export interface DomainCanvasExampleSignalPanel {
  signalSummary: string;
  signalCaption: string;
  signalAriaLabel: string;
  points: ReadonlyArray<readonly [number, number]>;
  tableSummary: string;
  tableHeaders: readonly string[];
  rows: readonly DomainCanvasExampleSignalPanelRow[];
}

export interface DomainCanvasExampleDescriptor {
  id: string;
  optionLabel: string;
  canvasTitle: string;
  selectedExcerptOptionLabel?: string;
  supportsExcerptStart?: boolean;
  initialNode: (options: { sourceNodeIds: string[] }) => {
    question: string;
    response: string;
    step: string;
  };
  questions: (node: WorkbenchNode, nodes: WorkbenchNode[]) => DomainCanvasExampleQuestion[];
  resolveQuestion: (node: WorkbenchNode, nodes: WorkbenchNode[], key: string) => DomainCanvasExampleQuestion | undefined;
  playReply: (context: {
    step: string;
    item: DomainCanvasExampleQuestion;
    expectedSources: string[];
  }) => string;
  sourceReturns?: (node: WorkbenchNode, nodes: WorkbenchNode[]) => DomainCanvasExampleSourceReturn[];
  signalPanel?: (step?: string) => DomainCanvasExampleSignalPanel | null;
}

export interface DomainCorpusDescriptor {
  id: string;
  label: string;
  build: () => WorkbenchGraph;
}

export interface DomainPresetDescriptor {
  id: string;
  name: string;
  description?: string;
  scientific?: boolean;
  isDefault?: boolean;
}

export interface DomainSlashSkillDescriptor {
  name: string;
  insertAfter?: string;
  role?: 'methodology' | 'research-action';
  invocationPolicy?: 'user-only' | 'composable';
  description?: string;
  titleZh?: string;
  requiresWorkspaceSignals?: readonly string[];
  requiredDatasetSlots?: readonly string[];
  domainPackId?: string;
  presetId?: string;
  skillMounting?: 'dynamic' | 'static';
  group?: string;
  groupLabel?: string;
  routeSummary?: string;
}

export interface DomainPredictionPolicyDescriptor {
  conditions: readonly string[];
  readTools: readonly string[];
  pairedTools: readonly string[];
  conditionLabels?: Record<string, string>;
}

export interface DomainResearchExampleDescriptor {
  label: string;
  endpoints: ReadonlyArray<{ type: string; id: string }>;
}

export interface DomainLegacyEntityAlias {
  type: string;
  id: string;
  forbiddenLabel: string;
}

export type DomainCisProvenanceValidator = (value: Record<string, unknown>) => boolean;

export interface DomainComposedViewBlockDescriptor {
  extensionType: string;
  label: string;
  component: ComponentType<{
    id: string;
    kind: string;
    title?: string;
    markdown?: string;
    source?: unknown;
    payload?: unknown;
    readOnly?: boolean;
  }>;
}

export interface DomainDraftFormDescriptor {
  id: string;
  label: string;
  component: ComponentType<{
    nodeId: string;
    readOnly: boolean;
  }>;
}

export interface DomainExtensionDescriptor {
  id: string;
  name?: string;
  apiBase?: string | null;
  ledgerRoutes?: readonly DomainLedgerRouteDescriptor[];
  canvasExamples?: readonly DomainCanvasExampleDescriptor[];
  corpora?: readonly DomainCorpusDescriptor[];
  presets?: readonly DomainPresetDescriptor[];
  slashSkills?: readonly (string | DomainSlashSkillDescriptor)[];
  predictionPolicy?: DomainPredictionPolicyDescriptor;
  researchExample?: DomainResearchExampleDescriptor;
  legacyEntityAliases?: readonly DomainLegacyEntityAlias[];
  cisProvenanceValidator?: DomainCisProvenanceValidator;
  composedViewBlocks?: readonly DomainComposedViewBlockDescriptor[];
  draftForms?: readonly DomainDraftFormDescriptor[];
  domainMode?: DomainModeConfig;
  capabilities?: DomainModeStaticCapabilities;
  quickTasks?: readonly DomainQuickTaskDef[];
  reportPresets?: readonly DomainReportPresetDef[];
  stageActions?: readonly DomainStageActionDef[];
  stageViews?: readonly StageViewDef[];
  requiredDatasetSlots?: readonly string[];
  boundDatasetSlots?: readonly string[];
  missingDatasetSlots?: readonly string[];
}

export interface DomainExtensionRegistryApi {
  registerDomainExtension: (descriptor: DomainExtensionDescriptor) => void;
  clearDomainExtensions: () => void;
  getDomainExtensions: () => readonly DomainExtensionDescriptor[];
  useDomainExtensions: () => readonly DomainExtensionDescriptor[];
  getDomainLedgerRoutes: (extensions?: readonly DomainExtensionDescriptor[]) => readonly DomainLedgerRouteDescriptor[];
  getDomainCanvasExamples: () => readonly DomainCanvasExampleDescriptor[];
  getDomainCorpora: () => readonly DomainCorpusDescriptor[];
  getDomainPresets: () => readonly DomainPresetDescriptor[];
  getDomainSlashSkills: () => readonly DomainSlashSkillDescriptor[];
  getDomainApiBase: () => string | null;
  isScientificPreset: (preset: string | undefined) => boolean;
  resolveDomainLegacyEntityAlias: (entity: ResearchEntity | undefined) => string | null;
  getDomainPredictionPolicy: () => DomainPredictionPolicyDescriptor | null;
  getDomainResearchExample: () => DomainResearchExampleDescriptor | null;
  getDomainCisProvenanceValidator: () => DomainCisProvenanceValidator | null;
  getDomainComposedViewBlocks: () => readonly DomainComposedViewBlockDescriptor[];
  getDomainDraftForms: () => readonly DomainDraftFormDescriptor[];
  getDomainReportPresets: () => readonly DomainReportPresetDescriptor[];
  useDomainReportPresets: () => readonly DomainReportPresetDescriptor[];
  getDomainStageActions: () => readonly DomainStageActionDescriptor[];
  useDomainStageActions: () => readonly DomainStageActionDescriptor[];
  getDomainStageViews: () => readonly DomainStageViewDescriptor[];
  useDomainStageViews: () => readonly DomainStageViewDescriptor[];
  hydrateDomainExtensionsFromHost: () => Promise<readonly DomainExtensionDescriptor[]>;
}

const EXTENSIONS_ENDPOINT = '/thoughtdag/api/workbench/extensions';

let registeredExtensions: readonly DomainExtensionDescriptor[] = [];
let cachedComposedViewBlocks: readonly DomainComposedViewBlockDescriptor[] = Object.freeze([]);
let cachedDraftForms: readonly DomainDraftFormDescriptor[] = Object.freeze([]);
let cachedReportPresets: readonly DomainReportPresetDescriptor[] = Object.freeze([]);
let cachedStageActions: readonly DomainStageActionDescriptor[] = Object.freeze([]);
let cachedStageViews: readonly DomainStageViewDescriptor[] = Object.freeze([]);
let cachedDomainModes: readonly DomainModeSummary[] = Object.freeze([]);
const listeners = new Set<() => void>();
const loadedModuleUrls = new Set<string>();
let activeHydration: Promise<readonly DomainExtensionDescriptor[]> | null = null;

function rebuildDerivedSnapshots(): void {
  const blocks: DomainComposedViewBlockDescriptor[] = [];
  const forms: DomainDraftFormDescriptor[] = [];
  const reportPresets: DomainReportPresetDescriptor[] = [];
  const seenPresetIds = new Set<string>();
  const stageActions: DomainStageActionDescriptor[] = [];
  const seenActionNames = new Set<string>();
  const stageViews: DomainStageViewDescriptor[] = [];
  const seenStageViewIds = new Set<string>();
  const domainModes: DomainModeSummary[] = [];
  const seenDomainModePresets = new Set<string>();
  for (const ext of registeredExtensions) {
    if (Array.isArray(ext.composedViewBlocks)) blocks.push(...ext.composedViewBlocks);
    if (Array.isArray(ext.draftForms)) forms.push(...ext.draftForms);
    if (ext.domainMode && typeof ext.domainMode.presetId === 'string' && ext.domainMode.presetId.trim()) {
      const presetId = ext.domainMode.presetId.trim();
      if (!BUILTIN_PRESET_IDS.has(presetId) && !seenDomainModePresets.has(presetId)) {
        seenDomainModePresets.add(presetId);
        const quickTasks = Array.isArray(ext.quickTasks) ? ext.quickTasks : [];
        domainModes.push({
          packId: ext.id,
          presetId,
          name: ext.domainMode.name,
          description: ext.domainMode.description,
          ...(typeof ext.domainMode.order === 'number' ? { order: ext.domainMode.order } : {}),
          basePreset: ext.domainMode.basePreset === 'ptc' ? 'ptc' : 'standard',
          skillMounting: ext.domainMode.skillMounting === 'static' ? 'static' : 'dynamic',
          capabilities: normalizeStaticCapabilities(ext.capabilities, quickTasks),
          quickTasks,
        });
      }
    }
    if (Array.isArray(ext.reportPresets)) {
      for (const rawPreset of ext.reportPresets) {
        const checked = validateDomainReportPreset(rawPreset, {
          packId: ext.id,
          hasSidecar: true,
          requireDeclaredSidecar: false,
        });
        if (!checked.ok || seenPresetIds.has(checked.preset.id)) continue;
        seenPresetIds.add(checked.preset.id);
        reportPresets.push({ ...checked.preset, packId: checked.preset.packId ?? ext.id });
      }
    }
    if (Array.isArray(ext.stageActions)) {
      for (const rawAction of ext.stageActions) {
        const checked = validateDomainStageActionDef(rawAction, { packId: ext.id });
        if (!checked.ok || seenActionNames.has(checked.actionDef.name)) continue;
        seenActionNames.add(checked.actionDef.name);
        stageActions.push(checked.actionDef);
      }
    }
    if (Array.isArray(ext.stageViews)) {
      for (const rawView of ext.stageViews) {
        const checked = validateStageViewDef(rawView);
        if (!checked.ok || seenStageViewIds.has(checked.stageView.id)) continue;
        seenStageViewIds.add(checked.stageView.id);
        stageViews.push({
          ...checked.stageView,
          packId: ext.id,
          ...(ext.name?.trim() ? { packName: ext.name.trim() } : {}),
        });
      }
    }
  }
  domainModes.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.presetId.localeCompare(b.presetId));
  cachedComposedViewBlocks = Object.freeze(blocks);
  cachedDraftForms = Object.freeze(forms);
  cachedReportPresets = Object.freeze(reportPresets);
  cachedStageActions = Object.freeze(stageActions);
  cachedStageViews = Object.freeze(stageViews);
  cachedDomainModes = Object.freeze(domainModes);
}

function emitChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* subscribers own their errors */
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): readonly DomainExtensionDescriptor[] {
  return registeredExtensions;
}

export function registerDomainExtension(descriptor: DomainExtensionDescriptor): void {
  if (!descriptor || typeof descriptor.id !== 'string' || descriptor.id.trim() === '') return;
  const id = descriptor.id.trim();
  const normalized: DomainExtensionDescriptor = { ...descriptor, id };
  const idx = registeredExtensions.findIndex((entry) => entry.id === id);
  if (idx >= 0) {
    const next = [...registeredExtensions];
    next[idx] = normalized;
    registeredExtensions = Object.freeze(next);
  } else {
    registeredExtensions = Object.freeze([...registeredExtensions, normalized]);
  }
  rebuildDerivedSnapshots();
  emitChange();
}

export function clearDomainExtensions(): void {
  registeredExtensions = [];
  rebuildDerivedSnapshots();
  loadedModuleUrls.clear();
  activeHydration = null;
  emitChange();
}

export function getDomainExtensions(): readonly DomainExtensionDescriptor[] {
  return registeredExtensions;
}

export function subscribeDomainExtensions(listener: () => void): () => void {
  return subscribe(listener);
}

export function useDomainExtensions(): readonly DomainExtensionDescriptor[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function getDomainLedgerRoutes(
  extensions: readonly DomainExtensionDescriptor[] = registeredExtensions,
): readonly DomainLedgerRouteDescriptor[] {
  const seen = new Set<string>();
  const routes: DomainLedgerRouteDescriptor[] = [];
  for (const ext of extensions) {
    for (const route of ext.ledgerRoutes ?? []) {
      const id = String(route.id);
      if (!route.component && !route.isolatedPanelUrl) continue;
      if (!seen.has(id)) {
        seen.add(id);
        routes.push(route);
      }
    }
  }
  return routes;
}

export function resolveLedgerTabRoute(
  route: string,
  visibleLedgerRoutes: readonly Pick<DomainLedgerRouteDescriptor, 'id'>[],
  rememberedRoute: string,
): string {
  if (visibleLedgerRoutes.some((item) => item.id === route)) return route;
  if (visibleLedgerRoutes.some((item) => item.id === rememberedRoute)) return rememberedRoute;
  return visibleLedgerRoutes.length > 0 ? String(visibleLedgerRoutes[0].id) : '';
}

function normalizeDatasetSlotList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Determine any missing required dataset slot IDs blocking an Extension Panel (`ledgerRoutes`)
 * using the same host dataset binding contract as `ReportStageCard`.
 * Never blocks packs/panels with zero required dataset slots (or optional-only slots).
 */
export function resolveLedgerRouteMissingDatasetSlots(
  descriptor: DomainLedgerRouteDescriptor | null | undefined,
  extensions: readonly DomainExtensionDescriptor[] = registeredExtensions,
  stageCards: ReadonlyArray<{
    id: string;
    packId?: string;
    isolatedPanelUrl?: string;
    status?: string;
    provenance?: Record<string, unknown>;
  }> = [],
): string[] {
  if (!descriptor) return [];
  const routeId = String(descriptor.id);
  const routeUrl = descriptor.isolatedPanelUrl?.trim() || '';

  const ownerExt = extensions.find((ext) =>
    (ext.ledgerRoutes ?? []).some((r) => String(r.id) === routeId),
  ) ?? null;

  const matchingPresets = (ownerExt?.reportPresets ?? []).filter((preset) =>
    preset.panelId === routeId
    || preset.id === routeId
    || (routeUrl !== '' && preset.isolatedPanelUrl === routeUrl),
  );

  const panelRequiredSlots = new Set<string>();
  for (const slot of normalizeDatasetSlotList(descriptor.datasetRequirements)) {
    panelRequiredSlots.add(slot);
  }
  for (const preset of matchingPresets) {
    for (const slot of normalizeDatasetSlotList(preset.datasetRequirements)) {
      panelRequiredSlots.add(slot);
    }
  }

  // 1. Live stage cards from /api/workspace-reports/list (identical source to ReportStageCard)
  const stageCardMissing = new Set<string>();
  let matchedStageCardReady = false;
  for (const card of stageCards) {
    const matchesCard = matchingPresets.some((preset) => preset.id === card.id)
      || card.id === routeId
      || (routeUrl !== '' && card.isolatedPanelUrl === routeUrl);
    if (!matchesCard) continue;
    const cardMissing = normalizeDatasetSlotList(card.provenance?.missingDatasetRequirements);
    if (cardMissing.length > 0) {
      for (const slot of cardMissing) stageCardMissing.add(slot);
    } else if (card.status === 'ready') {
      matchedStageCardReady = true;
    }
  }
  if (stageCardMissing.size > 0) {
    return [...stageCardMissing];
  }

  // 2. Explicit missing dataset slots directly on the ledger route descriptor
  const explicitRouteMissing = normalizeDatasetSlotList(descriptor.missingDatasetSlots);
  if (explicitRouteMissing.length > 0) {
    return explicitRouteMissing;
  }

  // 3. Host-hydrated dataset binding state on the owning extension
  if (ownerExt) {
    const boundSet = new Set(normalizeDatasetSlotList(ownerExt.boundDatasetSlots));
    const extMissing = normalizeDatasetSlotList(ownerExt.missingDatasetSlots);
    const extRequired = normalizeDatasetSlotList(ownerExt.requiredDatasetSlots);

    if (extMissing.length > 0) {
      if (panelRequiredSlots.size > 0) {
        const scoped = [...panelRequiredSlots].filter((slot) => extMissing.includes(slot) && !boundSet.has(slot));
        if (scoped.length > 0) return scoped;
      }
      const unfulfilled = extMissing.filter((slot) => !boundSet.has(slot));
      if (unfulfilled.length > 0) return unfulfilled;
    }

    if (Array.isArray(ownerExt.boundDatasetSlots) && !matchedStageCardReady) {
      const requiredToCheck = panelRequiredSlots.size > 0 ? [...panelRequiredSlots] : extRequired;
      const missing = requiredToCheck.filter((slot) => !boundSet.has(slot));
      if (missing.length > 0) return missing;
    }
  }

  return [];
}

export function getDomainCanvasExamples(): readonly DomainCanvasExampleDescriptor[] {
  const seen = new Set<string>();
  const examples: DomainCanvasExampleDescriptor[] = [];
  for (const ext of registeredExtensions) {
    for (const example of ext.canvasExamples ?? []) {
      if (!seen.has(example.id)) {
        seen.add(example.id);
        examples.push(example);
      }
    }
  }
  return examples;
}

export function getDomainCorpora(): readonly DomainCorpusDescriptor[] {
  const seen = new Set<string>();
  const corpora: DomainCorpusDescriptor[] = [];
  for (const ext of registeredExtensions) {
    for (const corpus of ext.corpora ?? []) {
      if (!seen.has(corpus.id)) {
        seen.add(corpus.id);
        corpora.push(corpus);
      }
    }
  }
  return corpora;
}

export function getDomainPresets(): readonly DomainPresetDescriptor[] {
  const seen = new Set<string>();
  const presets: DomainPresetDescriptor[] = [];
  for (const ext of registeredExtensions) {
    for (const preset of ext.presets ?? []) {
      if (!seen.has(preset.id)) {
        seen.add(preset.id);
        presets.push(preset);
      }
    }
    if (ext.domainMode?.presetId && !BUILTIN_PRESET_IDS.has(ext.domainMode.presetId) && !seen.has(ext.domainMode.presetId)) {
      seen.add(ext.domainMode.presetId);
      presets.push({
        id: ext.domainMode.presetId,
        name: ext.domainMode.name,
        description: ext.domainMode.description,
        scientific: true,
      });
    }
  }
  return presets;
}

export function getDomainSlashSkills(): readonly DomainSlashSkillDescriptor[] {
  const seen = new Set<string>();
  const skills: DomainSlashSkillDescriptor[] = [];
  for (const ext of registeredExtensions) {
    const extPresetId = ext.domainMode?.presetId;
    const extSkillMounting = ext.domainMode?.skillMounting;
    for (const item of ext.slashSkills ?? []) {
      const normalized = typeof item === 'string' ? { name: item } : item;
      const name = normalized.name.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      skills.push({
        name,
        ...(normalized.insertAfter ? { insertAfter: normalized.insertAfter } : {}),
        ...(normalized.role ? { role: normalized.role } : {}),
        ...(normalized.invocationPolicy ? { invocationPolicy: normalized.invocationPolicy } : {}),
        ...(normalized.description ? { description: normalized.description } : {}),
        ...(normalized.titleZh ? { titleZh: normalized.titleZh } : {}),
        ...(normalized.requiresWorkspaceSignals ? { requiresWorkspaceSignals: normalized.requiresWorkspaceSignals } : {}),
        ...(normalized.requiredDatasetSlots ? { requiredDatasetSlots: normalized.requiredDatasetSlots } : {}),
        ...(normalized.domainPackId ? { domainPackId: normalized.domainPackId } : {}),
        ...(normalized.presetId || extPresetId ? { presetId: normalized.presetId ?? extPresetId } : {}),
        ...(normalized.skillMounting || extSkillMounting ? { skillMounting: normalized.skillMounting ?? extSkillMounting } : {}),
        ...(normalized.group ? { group: normalized.group } : {}),
        ...(normalized.groupLabel ? { groupLabel: normalized.groupLabel } : {}),
        ...(normalized.routeSummary ? { routeSummary: normalized.routeSummary } : {}),
      });
    }
  }
  return skills;
}

const BUILTIN_PRESET_IDS = new Set(['standard', 'ptc', 'minimal', 'cordis']);

export function getDomainModeForPreset(presetId: string | undefined | null): (DomainModeConfig & {
  packId: string;
  capabilities?: DomainModeStaticCapabilities;
  quickTasks: readonly DomainQuickTaskDef[];
}) | null {
  if (typeof presetId !== 'string') return null;
  const clean = presetId.trim();
  if (!clean || BUILTIN_PRESET_IDS.has(clean)) return null;
  for (const ext of registeredExtensions) {
    if (ext.domainMode?.presetId === clean) {
      return {
        ...ext.domainMode,
        packId: ext.id,
        ...(ext.capabilities ? { capabilities: ext.capabilities } : {}),
        quickTasks: Array.isArray(ext.quickTasks) ? ext.quickTasks : [],
      };
    }
  }
  return null;
}

export function getDomainQuickTasksForPreset(presetId: string | undefined | null): readonly DomainQuickTaskDef[] {
  const mode = getDomainModeForPreset(presetId);
  return mode ? mode.quickTasks : [];
}

export function getDomainModes(): readonly DomainModeSummary[] {
  return cachedDomainModes;
}

export function useDomainModes(): readonly DomainModeSummary[] {
  return useSyncExternalStore(subscribe, getDomainModes, getDomainModes);
}

export function getDomainApiBase(): string | null {
  for (const ext of registeredExtensions) {
    if (typeof ext.apiBase === 'string' && ext.apiBase.trim() !== '') {
      return ext.apiBase.trim().replace(/\/+$/, '');
    }
  }
  return null;
}

export function isScientificPreset(preset: string | undefined): boolean {
  if (!preset) return false;
  return getDomainPresets().some((entry) => entry.id === preset && entry.scientific === true);
}

export function resolveDomainLegacyEntityAlias(entity: ResearchEntity | undefined): string | null {
  if (!entity) return null;
  const label = entity.label?.trim().toLowerCase();
  if (!label) return null;
  for (const ext of registeredExtensions) {
    for (const alias of ext.legacyEntityAliases ?? []) {
      if (
        entity.type === alias.type
        && entity.id === alias.id
        && label === alias.forbiddenLabel.trim().toLowerCase()
      ) {
        return `实体身份不匹配：${entity.label}（${entity.type}:${entity.id}）；请重新选择实体并核对完整预览，旧文本不会自动改写。`;
      }
    }
  }
  return null;
}

export function getDomainPredictionPolicy(): DomainPredictionPolicyDescriptor | null {
  for (const ext of registeredExtensions) {
    if (ext.predictionPolicy) return ext.predictionPolicy;
  }
  return null;
}

export function getDomainResearchExample(): DomainResearchExampleDescriptor | null {
  for (const ext of registeredExtensions) {
    if (ext.researchExample) return ext.researchExample;
  }
  return null;
}

export function getDomainCisProvenanceValidator(): DomainCisProvenanceValidator | null {
  for (const ext of registeredExtensions) {
    if (typeof ext.cisProvenanceValidator === 'function') {
      return ext.cisProvenanceValidator;
    }
  }
  return null;
}

export function getDomainComposedViewBlocks(): readonly DomainComposedViewBlockDescriptor[] {
  return cachedComposedViewBlocks;
}

export function useDomainComposedViewBlocks(): readonly DomainComposedViewBlockDescriptor[] {
  return useSyncExternalStore(subscribe, getDomainComposedViewBlocks, getDomainComposedViewBlocks);
}

export function getDomainDraftForms(): readonly DomainDraftFormDescriptor[] {
  return cachedDraftForms;
}

export function useDomainDraftForms(): readonly DomainDraftFormDescriptor[] {
  return useSyncExternalStore(subscribe, getDomainDraftForms, getDomainDraftForms);
}

export function getDomainReportPresets(): readonly DomainReportPresetDescriptor[] {
  return cachedReportPresets;
}

export function useDomainReportPresets(): readonly DomainReportPresetDescriptor[] {
  return useSyncExternalStore(subscribe, getDomainReportPresets, getDomainReportPresets);
}

export function getDomainStageActions(): readonly DomainStageActionDescriptor[] {
  return cachedStageActions;
}

export function useDomainStageActions(): readonly DomainStageActionDescriptor[] {
  return useSyncExternalStore(subscribe, getDomainStageActions, getDomainStageActions);
}

export function getDomainStageViews(): readonly DomainStageViewDescriptor[] {
  return cachedStageViews;
}

export function useDomainStageViews(): readonly DomainStageViewDescriptor[] {
  return useSyncExternalStore(subscribe, getDomainStageViews, getDomainStageViews);
}

export const domainExtensionRegistryApi: DomainExtensionRegistryApi = Object.freeze({
  registerDomainExtension,
  clearDomainExtensions,
  getDomainExtensions,
  useDomainExtensions,
  getDomainLedgerRoutes,
  getDomainCanvasExamples,
  getDomainCorpora,
  getDomainPresets,
  getDomainSlashSkills,
  getDomainApiBase,
  isScientificPreset,
  resolveDomainLegacyEntityAlias,
  getDomainPredictionPolicy,
  getDomainResearchExample,
  getDomainCisProvenanceValidator,
  getDomainComposedViewBlocks,
  getDomainDraftForms,
  getDomainReportPresets,
  useDomainReportPresets,
  getDomainStageActions,
  useDomainStageActions,
  getDomainStageViews,
  useDomainStageViews,
  hydrateDomainExtensionsFromHost,
});

interface HostExtensionEntry {
  id?: unknown;
  name?: unknown;
  extensionModuleUrl?: unknown;
  descriptor?: unknown;
  ledgerRoutes?: unknown;
  slashSkills?: unknown;
  domainMode?: unknown;
  capabilities?: unknown;
  quickTasks?: unknown;
  reportPresets?: unknown;
  stageActions?: unknown;
  stageViews?: unknown;
  requiredDatasetSlots?: unknown;
  boundDatasetSlots?: unknown;
  missingDatasetSlots?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeSameOriginModuleUrl(rawUrl: string): boolean {
  if (/^\/(?!\/)/.test(rawUrl)) return true;
  if (typeof window === 'undefined') {
    try {
      return new URL(rawUrl).protocol === 'file:';
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'phytory-app:') && parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

function mergeHostExtensionDescriptor(incoming: DomainExtensionDescriptor): void {
  const id = typeof incoming.id === 'string' ? incoming.id.trim() : '';
  if (!id) return;
  const existing = registeredExtensions.find((ext) => ext.id === id);
  registerDomainExtension({
    ...(existing ?? {}),
    ...incoming,
    id,
  });
}

async function runHostExtensionHydration(): Promise<readonly DomainExtensionDescriptor[]> {
  if (typeof fetch !== 'function') return registeredExtensions;
  let response: Response;
  try {
    response = await fetch(EXTENSIONS_ENDPOINT, { credentials: 'same-origin' });
  } catch {
    return registeredExtensions;
  }
  if (!response.ok) {
    return registeredExtensions;
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return registeredExtensions;
  }
  const entries: unknown[] = Array.isArray(payload)
    ? payload
    : isObject(payload) && Array.isArray(payload.extensions)
      ? payload.extensions
      : [];

  const hydratedDomainModePackIds = new Set<string>();

  for (const rawEntry of entries) {
    if (!isObject(rawEntry)) continue;
    const entry = rawEntry as HostExtensionEntry;
    let hostMetadataPatch: Partial<DomainExtensionDescriptor> | null = null;
    if (isObject(entry.descriptor) && typeof entry.descriptor.id === 'string') {
      const mergedDescriptor: Record<string, unknown> = { ...entry.descriptor };
      if (!isObject(mergedDescriptor.domainMode) && isObject(entry.domainMode)) {
        mergedDescriptor.domainMode = entry.domainMode;
      }
      if (!isObject(mergedDescriptor.capabilities) && isObject(entry.capabilities)) {
        mergedDescriptor.capabilities = entry.capabilities;
      }
      if (!Array.isArray(mergedDescriptor.quickTasks) && Array.isArray(entry.quickTasks)) {
        mergedDescriptor.quickTasks = entry.quickTasks;
      }
      if (!Array.isArray(mergedDescriptor.reportPresets) && Array.isArray(entry.reportPresets)) {
        mergedDescriptor.reportPresets = entry.reportPresets;
      }
      if (!Array.isArray(mergedDescriptor.stageActions) && Array.isArray(entry.stageActions)) {
        mergedDescriptor.stageActions = entry.stageActions;
      }
      if (!Array.isArray(mergedDescriptor.stageViews) && Array.isArray(entry.stageViews)) {
        mergedDescriptor.stageViews = entry.stageViews;
      }
      const reqSlots = normalizeDatasetSlotList(entry.requiredDatasetSlots ?? mergedDescriptor.requiredDatasetSlots);
      const boundSlots = normalizeDatasetSlotList(entry.boundDatasetSlots ?? mergedDescriptor.boundDatasetSlots);
      const missingSlots = normalizeDatasetSlotList(entry.missingDatasetSlots ?? mergedDescriptor.missingDatasetSlots);
      mergedDescriptor.requiredDatasetSlots = reqSlots.length > 0 ? reqSlots : undefined;
      mergedDescriptor.boundDatasetSlots = boundSlots.length > 0 ? boundSlots : undefined;
      mergedDescriptor.missingDatasetSlots = missingSlots.length > 0 ? missingSlots : undefined;
      const typed = mergedDescriptor as unknown as DomainExtensionDescriptor;
      hostMetadataPatch = typed;
      mergeHostExtensionDescriptor(typed);
      if (typed.domainMode?.presetId) hydratedDomainModePackIds.add(typed.id.trim());
    } else if (typeof entry.id === 'string' && entry.id.trim() !== '') {
      const flatLedgerRoutes = Array.isArray(entry.ledgerRoutes)
        ? entry.ledgerRoutes.filter((r): r is DomainLedgerRouteDescriptor => isObject(r) && typeof r.id === 'string')
        : [];
      const flatSlashSkills = Array.isArray(entry.slashSkills)
        ? entry.slashSkills.filter(
            (s): s is string | DomainSlashSkillDescriptor =>
              (typeof s === 'string' && s.trim() !== '') || (isObject(s) && typeof s.name === 'string' && s.name.trim() !== ''),
          )
        : [];
      const reqSlots = normalizeDatasetSlotList(entry.requiredDatasetSlots);
      const boundSlots = normalizeDatasetSlotList(entry.boundDatasetSlots);
      const missingSlots = normalizeDatasetSlotList(entry.missingDatasetSlots);
      const hasFlatMetadata =
        flatLedgerRoutes.length > 0
        || flatSlashSkills.length > 0
        || Array.isArray(entry.reportPresets)
        || Array.isArray(entry.stageActions)
        || Array.isArray(entry.stageViews)
        || isObject(entry.domainMode)
        || Array.isArray(entry.quickTasks)
        || reqSlots.length > 0
        || boundSlots.length > 0
        || missingSlots.length > 0;
      if (hasFlatMetadata) {
        const typed: DomainExtensionDescriptor = {
          id: entry.id.trim(),
          ...(typeof entry.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}),
          ...(flatLedgerRoutes.length > 0 ? { ledgerRoutes: flatLedgerRoutes } : {}),
          ...(flatSlashSkills.length > 0 ? { slashSkills: flatSlashSkills } : {}),
          ...(isObject(entry.domainMode) ? { domainMode: entry.domainMode as unknown as DomainModeConfig } : {}),
          ...(isObject(entry.capabilities) ? { capabilities: entry.capabilities as unknown as DomainModeStaticCapabilities } : {}),
          ...(Array.isArray(entry.quickTasks) ? { quickTasks: entry.quickTasks as DomainQuickTaskDef[] } : {}),
          ...(Array.isArray(entry.reportPresets) ? { reportPresets: entry.reportPresets as DomainReportPresetDef[] } : {}),
          ...(Array.isArray(entry.stageActions) ? { stageActions: entry.stageActions as DomainStageActionDef[] } : {}),
          ...(Array.isArray(entry.stageViews) ? { stageViews: entry.stageViews as StageViewDef[] } : {}),
          requiredDatasetSlots: reqSlots.length > 0 ? reqSlots : undefined,
          boundDatasetSlots: boundSlots.length > 0 ? boundSlots : undefined,
          missingDatasetSlots: missingSlots.length > 0 ? missingSlots : undefined,
        };
        hostMetadataPatch = typed;
        mergeHostExtensionDescriptor(typed);
        if (typed.domainMode?.presetId) hydratedDomainModePackIds.add(typed.id);
      }
    }
    if (typeof entry.extensionModuleUrl === 'string' && entry.extensionModuleUrl.trim() !== '') {
      const url = entry.extensionModuleUrl.trim();
      if (!isSafeSameOriginModuleUrl(url)) continue;
      if (loadedModuleUrls.has(url)) continue;
      loadedModuleUrls.add(url);
      try {
        const mod = await import(/* @vite-ignore */ url) as {
          register?: (api: DomainExtensionRegistryApi) => void | Promise<void>;
          default?: { register?: (api: DomainExtensionRegistryApi) => void | Promise<void> };
        };
        const registerFn = typeof mod?.register === 'function'
          ? mod.register
          : typeof mod?.default?.register === 'function'
            ? mod.default.register
            : null;
        if (registerFn) {
          await registerFn(domainExtensionRegistryApi);
          if (hostMetadataPatch && typeof hostMetadataPatch.id === 'string') {
            const after = registeredExtensions.find((ext) => ext.id === hostMetadataPatch?.id);
            if (after) {
              registerDomainExtension({
                ...hostMetadataPatch,
                ...after,
                id: after.id,
              });
            }
          }
        }
      } catch {
        loadedModuleUrls.delete(url);
      }
    }
  }

  // Fold any top-level `domainModes` entries not already hydrated from `extensions[]`
  // (all normalized through the single canonical `normalizeStaticCapabilities` in `rebuildDerivedSnapshots`).
  const rawModes = isObject(payload) && Array.isArray(payload.domainModes) ? payload.domainModes : [];
  for (const rawMode of rawModes) {
    if (!isObject(rawMode)) continue;
    const packId = typeof rawMode.packId === 'string' ? rawMode.packId.trim() : '';
    const presetId = typeof rawMode.presetId === 'string' ? rawMode.presetId.trim() : '';
    const name = typeof rawMode.name === 'string' ? rawMode.name.trim() : '';
    if (!packId || !presetId || !name || hydratedDomainModePackIds.has(packId)) continue;
    const description = typeof rawMode.description === 'string' ? rawMode.description.trim() : '';
    const order = typeof rawMode.order === 'number' && Number.isFinite(rawMode.order) ? rawMode.order : undefined;
    const basePreset = rawMode.basePreset === 'ptc' ? 'ptc' : 'standard';
    const skillMounting = rawMode.skillMounting === 'static' ? 'static' : 'dynamic';
    const quickTasks = Array.isArray(rawMode.quickTasks) ? rawMode.quickTasks as DomainQuickTaskDef[] : [];
    const existing = registeredExtensions.find((ext) => ext.id === packId);
    mergeHostExtensionDescriptor({
      id: packId,
      name: existing?.name ?? (typeof rawMode.packName === 'string' && rawMode.packName.trim() ? rawMode.packName.trim() : name),
      domainMode: {
        presetId,
        name,
        description,
        ...(order !== undefined ? { order } : {}),
        basePreset,
        skillMounting,
      },
      ...(isObject(rawMode.capabilities)
        ? { capabilities: rawMode.capabilities as unknown as DomainModeStaticCapabilities }
        : {}),
      quickTasks,
    });
    hydratedDomainModePackIds.add(packId);
  }

  return registeredExtensions;
}

export function hydrateDomainExtensionsFromHost(): Promise<readonly DomainExtensionDescriptor[]> {
  if (activeHydration !== null) return activeHydration;
  activeHydration = runHostExtensionHydration().finally(() => {
    activeHydration = null;
  });
  return activeHydration;
}
