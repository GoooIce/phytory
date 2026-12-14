import { useSyncExternalStore, type ComponentType } from 'react';
import type { WorkbenchGraph, WorkbenchNode } from './model.ts';
import type { ResearchEntity } from './structured-research/index.ts';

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

export interface DomainSlashSkillDescriptor {
  name: string;
  insertAfter?: string;
  role?: 'methodology' | 'research-action';
  invocationPolicy?: 'user-only' | 'composable';
  description?: string;
  titleZh?: string;
  requiresWorkspaceSignals?: readonly string[];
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
  canvasExamples?: readonly DomainCanvasExampleDescriptor[];
  corpora?: readonly DomainCorpusDescriptor[];
  slashSkills?: readonly (string | DomainSlashSkillDescriptor)[];
  predictionPolicy?: DomainPredictionPolicyDescriptor;
  researchExample?: DomainResearchExampleDescriptor;
  legacyEntityAliases?: readonly DomainLegacyEntityAlias[];
  cisProvenanceValidator?: DomainCisProvenanceValidator;
  composedViewBlocks?: readonly DomainComposedViewBlockDescriptor[];
  draftForms?: readonly DomainDraftFormDescriptor[];
}

export interface DomainExtensionRegistryApi {
  registerDomainExtension: (descriptor: DomainExtensionDescriptor) => void;
  clearDomainExtensions: () => void;
  getDomainExtensions: () => readonly DomainExtensionDescriptor[];
  useDomainExtensions: () => readonly DomainExtensionDescriptor[];
  getDomainCanvasExamples: () => readonly DomainCanvasExampleDescriptor[];
  getDomainCorpora: () => readonly DomainCorpusDescriptor[];
  getDomainSlashSkills: () => readonly DomainSlashSkillDescriptor[];
  getDomainApiBase: () => string | null;
  resolveDomainLegacyEntityAlias: (entity: ResearchEntity | undefined) => string | null;
  getDomainPredictionPolicy: () => DomainPredictionPolicyDescriptor | null;
  getDomainResearchExample: () => DomainResearchExampleDescriptor | null;
  getDomainCisProvenanceValidator: () => DomainCisProvenanceValidator | null;
  getDomainComposedViewBlocks: () => readonly DomainComposedViewBlockDescriptor[];
  getDomainDraftForms: () => readonly DomainDraftFormDescriptor[];
}

let registeredExtensions: readonly DomainExtensionDescriptor[] = [];
let cachedComposedViewBlocks: readonly DomainComposedViewBlockDescriptor[] = Object.freeze([]);
let cachedDraftForms: readonly DomainDraftFormDescriptor[] = Object.freeze([]);
const listeners = new Set<() => void>();

function rebuildDerivedSnapshots(): void {
  const blocks: DomainComposedViewBlockDescriptor[] = [];
  const forms: DomainDraftFormDescriptor[] = [];
  for (const ext of registeredExtensions) {
    if (Array.isArray(ext.composedViewBlocks)) blocks.push(...ext.composedViewBlocks);
    if (Array.isArray(ext.draftForms)) forms.push(...ext.draftForms);
  }
  cachedComposedViewBlocks = Object.freeze(blocks);
  cachedDraftForms = Object.freeze(forms);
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

export function getDomainSlashSkills(): readonly DomainSlashSkillDescriptor[] {
  const seen = new Set<string>();
  const skills: DomainSlashSkillDescriptor[] = [];
  for (const ext of registeredExtensions) {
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
        ...(normalized.presetId ? { presetId: normalized.presetId } : {}),
        ...(normalized.skillMounting ? { skillMounting: normalized.skillMounting } : {}),
        ...(normalized.group ? { group: normalized.group } : {}),
        ...(normalized.groupLabel ? { groupLabel: normalized.groupLabel } : {}),
        ...(normalized.routeSummary ? { routeSummary: normalized.routeSummary } : {}),
      });
    }
  }
  return skills;
}

export function getDomainApiBase(): string | null {
  for (const ext of registeredExtensions) {
    if (typeof ext.apiBase === 'string' && ext.apiBase.trim() !== '') {
      return ext.apiBase.trim().replace(/\/+$/, '');
    }
  }
  return null;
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

export const domainExtensionRegistryApi: DomainExtensionRegistryApi = Object.freeze({
  registerDomainExtension,
  clearDomainExtensions,
  getDomainExtensions,
  useDomainExtensions,
  getDomainCanvasExamples,
  getDomainCorpora,
  getDomainSlashSkills,
  getDomainApiBase,
  resolveDomainLegacyEntityAlias,
  getDomainPredictionPolicy,
  getDomainResearchExample,
  getDomainCisProvenanceValidator,
  getDomainComposedViewBlocks,
  getDomainDraftForms,
});
