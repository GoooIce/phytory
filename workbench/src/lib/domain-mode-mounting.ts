// Pure, zero-DOM Domain Mode & Dynamic Skill Mounting state machine and helpers
// aligned to ADR-0018, ADR-0019, and the settled Variant A prototype (#165).

import type {
  DomainModeBasePreset,
  DomainModeSkillMounting,
  DomainModeStaticCapabilities,
  DomainQuickTaskDef,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  DYNAMIC_SKILL_BUILTIN_PRESETS,
  DYNAMIC_SKILL_MAX_MOUNTED,
  extractExplicitSlashSkillNames,
  isBuiltinGeneralPreset,
  isGreetingOrUltraShortAck,
  isValidDynamicSkillMountPhase,
  isValidDynamicSkillRouteKind,
  type DynamicSkillMountPhase,
  type DynamicSkillMountResult,
  type DynamicSkillRouteKind,
  type MountedSkillSummary,
} from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import { localizePresetOption } from './execution-channel.ts';
import type { DshPresetOption, DshSkillOption } from './host-bridge.ts';
import type { WorkbenchLocale } from './settings.ts';

export type MountPhase = DynamicSkillMountPhase;
export type RouteKind = DynamicSkillRouteKind;
export type McpLifecycle = 'stopped' | 'scope_ready' | 'active';

export const BUILTIN_GENERAL_PRESET_IDS: readonly string[] = DYNAMIC_SKILL_BUILTIN_PRESETS;

export interface DomainModeSummary {
  packId: string;
  presetId: string;
  name: string;
  description: string;
  order?: number;
  basePreset: DomainModeBasePreset;
  skillMounting: DomainModeSkillMounting;
  capabilities: DomainModeStaticCapabilities;
  quickTasks: readonly DomainQuickTaskDef[];
}

export interface DomainModeTurnMountState {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  expandedSkillId: string | null;
  decisionDurationMs: number | null;
  reasonCode: string | null;
  deliverables?: readonly string[];
  stopConditions?: readonly string[];
  quickTaskId?: string | null;
}

/** Persisted / node-local record stored on a Canvas Thought Node (never includes user prompt). */
export interface DynamicSkillMountRecord {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  decisionDurationMs: number | null;
  reasonCode: string | null;
  deliverables?: readonly string[];
  stopConditions?: readonly string[];
  quickTaskId?: string;
}

export interface DomainModeMountingState {
  defaultPreset: string;
  draftPresetOverride: string | null;
  sessionLockedPreset: string | null;
  pendingQuickTaskId: string | null;
  mcpLifecycle: McpLifecycle;
  turn: DomainModeTurnMountState;
}

export interface GroupedPresetCatalog {
  builtinOptions: readonly DshPresetOption[];
  domainOptions: readonly DomainModeSummary[];
}

export interface QuickTaskGroup {
  group: string;
  groupLabel: string;
  items: readonly DomainQuickTaskDef[];
}

export interface CapabilityBadgeSummary {
  pills: readonly string[];
  inlineSummary: string;
  subdomainLabel: string;
  dynamicSkillLabel: string;
  quickTaskLabel: string;
  readOnlyToolLabel: string;
}

export interface LocalPreMountDecision {
  immediate: boolean;
  clearPendingQuickTask: boolean;
  turn: DomainModeTurnMountState;
}

export type DomainModeMountingAction =
  | { type: 'SET_DEFAULT_PRESET'; presetId: string }
  | { type: 'SET_DRAFT_PRESET_OVERRIDE'; presetId: string | null }
  | { type: 'LOCK_SESSION_PRESET'; presetId: string }
  | { type: 'START_NEW_SESSION'; presetId?: string }
  | { type: 'PICK_QUICK_TASK'; taskId: string }
  | {
      type: 'SET_COMPOSER_TEXT';
      text: string;
      activePreset: string;
      quickTasks: readonly DomainQuickTaskDef[];
    }
  | { type: 'BEGIN_TURN_MOUNT'; turn: DomainModeTurnMountState }
  | { type: 'RESOLVE_TURN_MOUNT'; result: DynamicSkillMountResult }
  | { type: 'TOGGLE_EXPANDED_SKILL'; skillId: string | null }
  | { type: 'SET_MCP_ACTIVE' };

const EMPTY_CAPABILITIES: DomainModeStaticCapabilities = Object.freeze({
  subdomainCount: 0,
  dynamicSkillCount: 0,
  totalSkillCount: 0,
  quickTaskCount: 0,
  readOnlyToolCount: 0,
  subdomains: Object.freeze([]),
});

export function isBuiltinPresetId(presetId: string | undefined | null): boolean {
  return isBuiltinGeneralPreset(presetId ?? '');
}

export function resolveEffectiveCanvasPreset(
  defaultPreset: string,
  draftPresetOverride: string | null | undefined,
): string {
  const override = typeof draftPresetOverride === 'string' && draftPresetOverride.trim()
    ? draftPresetOverride.trim()
    : null;
  if (override) return override;
  return typeof defaultPreset === 'string' && defaultPreset.trim() ? defaultPreset.trim() : 'standard';
}

export function resolveEffectiveSessionPreset(
  defaultPreset: string,
  sessionLockedPreset: string | null | undefined,
  hasTurns: boolean,
): string {
  if (hasTurns && typeof sessionLockedPreset === 'string' && sessionLockedPreset.trim()) {
    return sessionLockedPreset.trim();
  }
  return typeof defaultPreset === 'string' && defaultPreset.trim() ? defaultPreset.trim() : 'standard';
}

export function createIdleTurnMountState(): DomainModeTurnMountState {
  return {
    phase: 'idle',
    routeKind: 'none',
    mountedSkills: [],
    expandedSkillId: null,
    decisionDurationMs: null,
    reasonCode: null,
  };
}

export function createInitialDomainModeMountingState(
  defaultPreset = 'standard',
): DomainModeMountingState {
  const cleanDefault = typeof defaultPreset === 'string' && defaultPreset.trim()
    ? defaultPreset.trim()
    : 'standard';
  return {
    defaultPreset: cleanDefault,
    draftPresetOverride: null,
    sessionLockedPreset: null,
    pendingQuickTaskId: null,
    mcpLifecycle: isBuiltinPresetId(cleanDefault) ? 'stopped' : 'scope_ready',
    turn: createIdleTurnMountState(),
  };
}

export function partitionExecutionModePresets(
  presets: readonly DshPresetOption[],
  domainModes: readonly DomainModeSummary[],
  locale: WorkbenchLocale = 'zh',
): GroupedPresetCatalog {
  const hostById = new Map<string, DshPresetOption>();
  for (const preset of presets) {
    if (!preset || typeof preset.id !== 'string' || !preset.id.trim()) continue;
    hostById.set(preset.id.trim(), preset);
  }

  const builtinOptions: DshPresetOption[] = BUILTIN_GENERAL_PRESET_IDS.map((id) => {
    const fromHost = hostById.get(id);
    return localizePresetOption(
      fromHost
        ? { ...fromHost, id }
        : { id, name: id, isDefault: id === 'standard' },
      locale,
    );
  });

  const seenDomainIds = new Set<string>();
  const domainOptions: DomainModeSummary[] = [];

  for (const mode of domainModes) {
    if (!mode || typeof mode.presetId !== 'string' || !mode.presetId.trim()) continue;
    const presetId = mode.presetId.trim();
    if (isBuiltinPresetId(presetId) || seenDomainIds.has(presetId)) continue;
    seenDomainIds.add(presetId);
    domainOptions.push({
      ...mode,
      presetId,
      capabilities: normalizeStaticCapabilities(mode.capabilities, mode.quickTasks),
      quickTasks: Array.isArray(mode.quickTasks) ? mode.quickTasks : [],
    });
  }

  // Include any legacy non-builtin custom presets from host/extensions without fabricating counts.
  for (const [id, preset] of hostById.entries()) {
    if (isBuiltinPresetId(id) || seenDomainIds.has(id)) continue;
    seenDomainIds.add(id);
    const localized = localizePresetOption(preset, locale);
    domainOptions.push({
      packId: preset.packId ?? id,
      presetId: id,
      name: localized.name,
      description: localized.description ?? '',
      basePreset: preset.basePreset === 'ptc' ? 'ptc' : 'standard',
      skillMounting: preset.skillMounting === 'static' ? 'static' : 'dynamic',
      capabilities: EMPTY_CAPABILITIES,
      quickTasks: [],
    });
  }

  domainOptions.sort((a, b) => {
    const orderA = typeof a.order === 'number' ? a.order : 100;
    const orderB = typeof b.order === 'number' ? b.order : 100;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });

  return { builtinOptions, domainOptions };
}

function toSafeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

export function normalizeStaticCapabilities(
  raw: Partial<DomainModeStaticCapabilities> | null | undefined,
  quickTasks?: readonly DomainQuickTaskDef[] | null,
): DomainModeStaticCapabilities {
  const fallbackQtCount = Array.isArray(quickTasks) ? quickTasks.length : 0;
  if (!raw || typeof raw !== 'object') {
    return {
      ...EMPTY_CAPABILITIES,
      quickTaskCount: fallbackQtCount,
    };
  }
  const subdomains = Array.isArray(raw.subdomains)
    ? raw.subdomains
      .filter((s) => s && typeof s.group === 'string' && s.group.trim())
      .map((s) => ({
        group: s.group.trim(),
        groupLabel: typeof s.groupLabel === 'string' && s.groupLabel.trim() ? s.groupLabel.trim() : s.group.trim(),
        skillCount: toSafeCount(s.skillCount),
      }))
    : [];
  const totalSkillCount = toSafeCount(raw.totalSkillCount);
  const dynamicSkillCount = raw.dynamicSkillCount !== undefined
    ? toSafeCount(raw.dynamicSkillCount)
    : totalSkillCount;
  return {
    subdomainCount: raw.subdomainCount !== undefined ? toSafeCount(raw.subdomainCount) : subdomains.length,
    dynamicSkillCount,
    totalSkillCount: totalSkillCount || dynamicSkillCount,
    quickTaskCount: raw.quickTaskCount !== undefined ? toSafeCount(raw.quickTaskCount) : fallbackQtCount,
    readOnlyToolCount: toSafeCount(raw.readOnlyToolCount),
    subdomains,
  };
}

export function formatDomainModeCapabilityBadges(
  capabilities: DomainModeStaticCapabilities | null | undefined,
  locale: WorkbenchLocale = 'zh',
): CapabilityBadgeSummary {
  const caps = normalizeStaticCapabilities(capabilities);
  const isEn = locale === 'en';
  const subdomainLabel = isEn ? `${caps.subdomainCount} subdomains` : `${caps.subdomainCount} 子域`;
  const dynamicSkillLabel = isEn ? `${caps.dynamicSkillCount} dynamic skills` : `${caps.dynamicSkillCount} 动态技能`;
  const quickTaskLabel = isEn ? `${caps.quickTaskCount} quick tasks` : `${caps.quickTaskCount} 快捷任务`;
  const readOnlyToolLabel = isEn ? `${caps.readOnlyToolCount} read-only tools` : `${caps.readOnlyToolCount} 只读工具`;
  const pills = [subdomainLabel, dynamicSkillLabel, quickTaskLabel, readOnlyToolLabel];
  return {
    pills,
    inlineSummary: pills.join(' · '),
    subdomainLabel,
    dynamicSkillLabel,
    quickTaskLabel,
    readOnlyToolLabel,
  };
}

export function filterAndGroupQuickTasks(
  quickTasks: readonly DomainQuickTaskDef[],
  query: string,
): QuickTaskGroup[] {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const groups = new Map<string, { group: string; groupLabel: string; items: DomainQuickTaskDef[] }>();

  for (const task of quickTasks) {
    if (!task) continue;
    if (needle) {
      const haystack = [
        task.title,
        task.groupLabel,
        task.group,
        task.description ?? '',
        task.displayPrompt,
      ].join(' ').toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    const existing = groups.get(task.group);
    if (existing) {
      existing.items.push(task);
    } else {
      groups.set(task.group, {
        group: task.group,
        groupLabel: task.groupLabel || task.group,
        items: [task],
      });
    }
  }

  return [...groups.values()];
}

export function reconcilePendingQuickTask(
  pendingQuickTaskId: string | null | undefined,
  nextText: string,
  activePreset: string | null | undefined,
  quickTasks: readonly DomainQuickTaskDef[],
): string | null {
  if (!pendingQuickTaskId) return null;
  if (isBuiltinPresetId(activePreset)) return null;
  const trimmed = typeof nextText === 'string' ? nextText.trim() : '';
  if (!trimmed) return null;
  if (extractExplicitSlashSkillNames(trimmed).length > 0 || /^\/[a-z0-9-]+(?:\s|$)/i.test(trimmed)) {
    return null;
  }
  if (!quickTasks.some((task) => task.id === pendingQuickTaskId)) {
    return null;
  }
  return pendingQuickTaskId;
}

export function classifyLocalPreMount(input: {
  agentPreset: string;
  prompt: string;
  quickTaskId?: string | null;
  knownSkills?: readonly DshSkillOption[];
  activePackId?: string | null;
}): LocalPreMountDecision {
  const preset = typeof input.agentPreset === 'string' && input.agentPreset.trim()
    ? input.agentPreset.trim()
    : 'standard';
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const isBuiltin = isBuiltinPresetId(preset);

  // 1. Builtin general preset -> ALWAYS 0ms idle (zero domain mounting capsules, zero network)
  if (isBuiltin) {
    return {
      immediate: true,
      clearPendingQuickTask: true,
      turn: {
        phase: 'idle',
        routeKind: 'none',
        mountedSkills: [],
        expandedSkillId: null,
        decisionDurationMs: 0,
        reasonCode: 'builtin_preset',
      },
    };
  }

  const explicitNames = extractExplicitSlashSkillNames(prompt);

  // 2. Explicit /<kebab-name> in Domain Mode -> 0ms optimistic mounted (no shimmer, clears pendingQuickTaskId)
  if (explicitNames.length > 0) {
    const skillByName = new Map<string, DshSkillOption>();
    for (const sk of input.knownSkills ?? []) {
      if (sk?.name) skillByName.set(sk.name, sk);
    }
    const mountedSkills: MountedSkillSummary[] = explicitNames
      .slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
      .map((name) => {
        const known = skillByName.get(name);
        return {
          id: name,
          subdomain: known?.groupLabel || known?.group || '显式指令',
          packId: known?.domainPackId || input.activePackId || preset,
          summary: known?.routeSummary || known?.description || '按显式 / 指令直接挂载，跳过自动技能匹配。',
          ...(known?.group ? { group: known.group } : {}),
          ...(known?.titleZh ? { titleZh: known.titleZh } : {}),
        };
      });
    return {
      immediate: true,
      clearPendingQuickTask: true,
      turn: {
        phase: 'mounted',
        routeKind: 'explicit_slash',
        mountedSkills,
        expandedSkillId: null,
        decisionDurationMs: 0,
        reasonCode: 'explicit_slash_direct',
      },
    };
  }

  // 3. Local greeting or ultra-short acknowledgment -> 0ms skipped (no bar flash)
  if (isGreetingOrUltraShortAck(prompt)) {
    return {
      immediate: true,
      clearPendingQuickTask: false,
      turn: {
        phase: 'skipped',
        routeKind: 'local_skip',
        mountedSkills: [],
        expandedSkillId: null,
        decisionDurationMs: 0,
        reasonCode: 'local_greeting_skip',
      },
    };
  }

  // 4. Quick task narrow pool vs 5. Free-form two-stage -> async deciding
  const quickTaskId = typeof input.quickTaskId === 'string' && input.quickTaskId.trim()
    ? input.quickTaskId.trim()
    : null;
  const routeKind: RouteKind = quickTaskId ? 'quick_task_narrow' : 'two_stage';
  return {
    immediate: false,
    clearPendingQuickTask: false,
    turn: {
      phase: 'deciding',
      routeKind,
      mountedSkills: [],
      expandedSkillId: null,
      decisionDurationMs: null,
      reasonCode: null,
      ...(quickTaskId ? { quickTaskId } : {}),
    },
  };
}

export function turnMountStateFromResult(result: DynamicSkillMountResult): DomainModeTurnMountState {
  return {
    phase: result.phase,
    routeKind: result.routeKind,
    mountedSkills: result.mountedSkills.slice(0, DYNAMIC_SKILL_MAX_MOUNTED),
    expandedSkillId: null,
    decisionDurationMs: result.decisionDurationMs,
    reasonCode: result.reasonCode,
    ...(result.deliverables?.length ? { deliverables: result.deliverables } : {}),
    ...(result.stopConditions?.length ? { stopConditions: result.stopConditions } : {}),
    ...(result.quickTaskId ? { quickTaskId: result.quickTaskId } : {}),
  };
}

export function toDynamicSkillMountRecord(
  turn: DomainModeTurnMountState,
): DynamicSkillMountRecord {
  return {
    phase: turn.phase,
    routeKind: turn.routeKind,
    mountedSkills: turn.mountedSkills.slice(0, DYNAMIC_SKILL_MAX_MOUNTED),
    decisionDurationMs: turn.decisionDurationMs,
    reasonCode: turn.reasonCode,
    ...(turn.deliverables?.length ? { deliverables: [...turn.deliverables] } : {}),
    ...(turn.stopConditions?.length ? { stopConditions: [...turn.stopConditions] } : {}),
    ...(turn.quickTaskId ? { quickTaskId: turn.quickTaskId } : {}),
  };
}

export function reduceDomainModeMounting(
  state: DomainModeMountingState,
  action: DomainModeMountingAction,
): DomainModeMountingState {
  switch (action.type) {
    case 'SET_DEFAULT_PRESET': {
      const nextPreset = action.presetId.trim() || 'standard';
      const isBuiltin = isBuiltinPresetId(nextPreset);
      return {
        ...state,
        defaultPreset: nextPreset,
        draftPresetOverride: null,
        pendingQuickTaskId: isBuiltin ? null : state.pendingQuickTaskId,
        mcpLifecycle: isBuiltin ? 'stopped' : (state.mcpLifecycle === 'active' ? 'active' : 'scope_ready'),
      };
    }

    case 'SET_DRAFT_PRESET_OVERRIDE': {
      const clean = typeof action.presetId === 'string' && action.presetId.trim()
        ? action.presetId.trim()
        : null;
      const override = clean && clean !== state.defaultPreset ? clean : null;
      const effective = resolveEffectiveCanvasPreset(state.defaultPreset, override);
      const isBuiltin = isBuiltinPresetId(effective);
      return {
        ...state,
        draftPresetOverride: override,
        pendingQuickTaskId: isBuiltin ? null : state.pendingQuickTaskId,
        mcpLifecycle: isBuiltin ? 'stopped' : (state.mcpLifecycle === 'active' ? 'active' : 'scope_ready'),
      };
    }

    case 'LOCK_SESSION_PRESET': {
      const locked = action.presetId.trim() || state.defaultPreset;
      const isBuiltin = isBuiltinPresetId(locked);
      return {
        ...state,
        sessionLockedPreset: locked,
        mcpLifecycle: isBuiltin ? 'stopped' : (state.mcpLifecycle === 'active' ? 'active' : 'scope_ready'),
      };
    }

    case 'START_NEW_SESSION': {
      const nextDefault = typeof action.presetId === 'string' && action.presetId.trim()
        ? action.presetId.trim()
        : state.defaultPreset;
      const isBuiltin = isBuiltinPresetId(nextDefault);
      return {
        ...state,
        defaultPreset: nextDefault,
        sessionLockedPreset: null,
        pendingQuickTaskId: null,
        mcpLifecycle: isBuiltin ? 'stopped' : 'scope_ready',
        turn: createIdleTurnMountState(),
      };
    }

    case 'PICK_QUICK_TASK': {
      const taskId = action.taskId.trim();
      if (!taskId) return state;
      return {
        ...state,
        pendingQuickTaskId: taskId,
      };
    }

    case 'SET_COMPOSER_TEXT': {
      const nextPending = reconcilePendingQuickTask(
        state.pendingQuickTaskId,
        action.text,
        action.activePreset,
        action.quickTasks,
      );
      if (nextPending === state.pendingQuickTaskId) return state;
      return {
        ...state,
        pendingQuickTaskId: nextPending,
      };
    }

    case 'BEGIN_TURN_MOUNT': {
      return {
        ...state,
        pendingQuickTaskId: null,
        turn: action.turn,
      };
    }

    case 'RESOLVE_TURN_MOUNT': {
      return {
        ...state,
        turn: turnMountStateFromResult(action.result),
      };
    }

    case 'TOGGLE_EXPANDED_SKILL': {
      const nextExpanded = state.turn.expandedSkillId === action.skillId ? null : action.skillId;
      return {
        ...state,
        turn: {
          ...state.turn,
          expandedSkillId: nextExpanded,
        },
      };
    }

    case 'SET_MCP_ACTIVE': {
      if (state.mcpLifecycle === 'stopped') return state;
      return {
        ...state,
        mcpLifecycle: 'active',
      };
    }

    default:
      return state;
  }
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function sanitizeDynamicSkillMountRecord(raw: unknown): DynamicSkillMountRecord | undefined {
  const rec = asPlainRecord(raw);
  if (!rec || !isValidDynamicSkillMountPhase(rec.phase)) return undefined;
  const routeKind: RouteKind = isValidDynamicSkillRouteKind(rec.routeKind) ? rec.routeKind : 'none';
  const rawSkills = Array.isArray(rec.mountedSkills) ? rec.mountedSkills : [];
  const mountedSkills: MountedSkillSummary[] = [];
  for (const item of rawSkills) {
    const sk = asPlainRecord(item);
    const id = typeof sk?.id === 'string' ? sk.id.trim() : '';
    const packId = typeof sk?.packId === 'string' ? sk.packId.trim() : '';
    if (!id || !packId) continue;
    mountedSkills.push({
      id: id.slice(0, 128),
      subdomain: typeof sk?.subdomain === 'string' ? sk.subdomain.trim().slice(0, 80) : '',
      packId: packId.slice(0, 80),
      summary: typeof sk?.summary === 'string' ? sk.summary.trim().slice(0, 400) : '',
      ...(typeof sk?.group === 'string' && sk.group.trim() ? { group: sk.group.trim().slice(0, 64) } : {}),
      ...(typeof sk?.titleZh === 'string' && sk.titleZh.trim() ? { titleZh: sk.titleZh.trim().slice(0, 120) } : {}),
    });
    if (mountedSkills.length >= DYNAMIC_SKILL_MAX_MOUNTED) break;
  }
  const decisionDurationMs = typeof rec.decisionDurationMs === 'number' && Number.isFinite(rec.decisionDurationMs) && rec.decisionDurationMs >= 0
    ? Math.floor(rec.decisionDurationMs)
    : null;
  const reasonCode = typeof rec.reasonCode === 'string' && rec.reasonCode.trim()
    ? rec.reasonCode.trim().slice(0, 64)
    : null;
  const deliverables = Array.isArray(rec.deliverables)
    ? rec.deliverables
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim().slice(0, 240))
      .slice(0, 8)
    : undefined;
  const stopConditions = Array.isArray(rec.stopConditions)
    ? rec.stopConditions
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim().slice(0, 240))
      .slice(0, 8)
    : undefined;
  const quickTaskId = typeof rec.quickTaskId === 'string' && rec.quickTaskId.trim()
    ? rec.quickTaskId.trim().slice(0, 64)
    : undefined;

  return {
    phase: rec.phase,
    routeKind,
    mountedSkills,
    decisionDurationMs,
    reasonCode,
    ...(deliverables && deliverables.length > 0 ? { deliverables } : {}),
    ...(stopConditions && stopConditions.length > 0 ? { stopConditions } : {}),
    ...(quickTaskId ? { quickTaskId } : {}),
  };
}

// Lightweight per-draft pending quick-task store (in-memory only; never serialized into graph).
const pendingQuickTaskByDraft = new Map<string, string>();
const pendingQuickTaskListeners = new Set<() => void>();

function emitPendingQuickTaskChange(): void {
  for (const listener of pendingQuickTaskListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function setPendingQuickTaskForDraft(draftNodeId: string, quickTaskId: string | null): void {
  const cleanId = draftNodeId.trim();
  if (!cleanId) return;
  const nextVal = typeof quickTaskId === 'string' && quickTaskId.trim() ? quickTaskId.trim() : null;
  const prevVal = pendingQuickTaskByDraft.get(cleanId) ?? null;
  if (prevVal === nextVal) return;
  if (nextVal) pendingQuickTaskByDraft.set(cleanId, nextVal);
  else pendingQuickTaskByDraft.delete(cleanId);
  emitPendingQuickTaskChange();
}

export function clearPendingQuickTaskForDraft(draftNodeId: string): void {
  setPendingQuickTaskForDraft(draftNodeId, null);
}

export function getPendingQuickTaskForDraft(draftNodeId: string): string | null {
  return pendingQuickTaskByDraft.get(draftNodeId) ?? null;
}

export function subscribePendingQuickTaskForDraft(listener: () => void): () => void {
  pendingQuickTaskListeners.add(listener);
  return () => { pendingQuickTaskListeners.delete(listener); };
}

/**
 * Ensure a Session-mode host session matches `targetAgentPreset` before turn 1.
 * - No session yet: creates one directly with `targetAgentPreset`.
 * - Blank session (`turnsCount === 0`) whose recorded preset differs (or is unrecorded):
 *   switches preset in-place via `hostExec.selectPreset`, falling back to a clean new
 *   blank session if `selectPreset` is unavailable or fails.
 * - Locked session (`turnsCount > 0`): never modifies or recreates the session.
 */
export async function ensureBlankSessionTargetPreset(args: {
  sessionId: string | null;
  turnsCount: number;
  recordedAgentPreset?: string | null;
  targetAgentPreset: string;
  workspaceId?: string | null;
  cwd?: string | null;
  hostExec: {
    create(options?: { agentPreset?: string; workspaceId?: string; cwd?: string }): Promise<string>;
    selectPreset?(sessionId: string, agentPreset: string): Promise<{ ok: boolean; preset?: string; error?: string }>;
  };
  onSelectSession: (sessionId: string) => void;
}): Promise<string> {
  const {
    sessionId,
    turnsCount,
    recordedAgentPreset,
    targetAgentPreset,
    workspaceId,
    cwd,
    hostExec,
    onSelectSession,
  } = args;

  const createFresh = async (): Promise<string> => {
    const nextId = await hostExec.create({
      agentPreset: targetAgentPreset,
      ...(workspaceId ? { workspaceId } : {}),
      ...(cwd ? { cwd } : {}),
    });
    onSelectSession(nextId);
    return nextId;
  };

  if (!sessionId) {
    return createFresh();
  }
  if (turnsCount > 0) {
    return sessionId;
  }

  const normalizedRecorded = typeof recordedAgentPreset === 'string' && recordedAgentPreset.trim()
    ? recordedAgentPreset.trim()
    : null;
  if (normalizedRecorded === targetAgentPreset) {
    return sessionId;
  }

  if (typeof hostExec.selectPreset === 'function') {
    try {
      const switched = await hostExec.selectPreset(sessionId, targetAgentPreset);
      if (switched?.ok) {
        return sessionId;
      }
    } catch {
      // Fall through to recreating a clean blank session below.
    }
    return createFresh();
  }

  if (normalizedRecorded !== null || targetAgentPreset !== 'standard') {
    return createFresh();
  }
  return sessionId;
}
