// Pure, zero-DOM Host Dual-Driver Dynamic Skill Mounting & Built-in Execution Preset
// state machine and helpers aligned to ADR-0018, ADR-0019, and ADR-0034 Clause 5.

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
import { getPhytorySkillMetadata } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { localizePresetOption } from './execution-channel.ts';
import type { DshPresetOption, DshSkillOption } from './host-bridge.ts';
import type { WorkbenchLocale } from './settings.ts';

export type MountPhase = DynamicSkillMountPhase;
export type RouteKind = DynamicSkillRouteKind;

export const BUILTIN_GENERAL_PRESET_IDS: readonly string[] = DYNAMIC_SKILL_BUILTIN_PRESETS;

export interface DomainModeTurnMountState {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  expandedSkillId: string | null;
  decisionDurationMs: number | null;
  reasonCode: string | null;
}

/** Persisted / node-local record stored on a Canvas Thought Node (never includes user prompt). */
export interface DynamicSkillMountRecord {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  decisionDurationMs: number | null;
  reasonCode: string | null;
}

export interface GroupedPresetCatalog {
  builtinOptions: readonly DshPresetOption[];
}

export interface LocalPreMountDecision {
  immediate: boolean;
  turn: DomainModeTurnMountState;
}

export function isBuiltinPresetId(presetId: string | undefined | null): boolean {
  return isBuiltinGeneralPreset(presetId ?? '');
}

export function partitionExecutionModePresets(
  presets: readonly DshPresetOption[],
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

  return { builtinOptions };
}

export function restoreSessionDraftOnError(input: {
  currentDraft: string;
  submittedText: string;
}): { draft: string } {
  const draft = input.currentDraft || input.submittedText;
  return { draft };
}

export function classifyLocalPreMount(input: {
  agentPreset?: string;
  prompt: string;
  knownSkills?: readonly DshSkillOption[];
}): LocalPreMountDecision {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const explicitNames = extractExplicitSlashSkillNames(prompt);

  // 1. Explicit `/<kebab-name>`:
  //    - Methodology workflow commands (`/triage`, `/wayfinder`, `/grill-me`, `/to-spec`, etc.)
  //      pass through directly to `dsh-tool-skill` in 0ms without dynamic-skill capsule flash.
  //    - Explicit research-action / workspace / plugin `/skill` commands mount immediately in 0ms.
  if (explicitNames.length > 0) {
    const skillByName = new Map<string, DshSkillOption>();
    for (const sk of input.knownSkills ?? []) {
      if (sk?.name) skillByName.set(sk.name, sk);
    }

    const eligibleExplicitNames = explicitNames.filter((name) => {
      const known = skillByName.get(name);
      const baseMeta = getPhytorySkillMetadata(name);
      const role = known?.role ?? baseMeta?.role;
      if (role === 'methodology' && known?.skillMounting !== 'dynamic') {
        return false;
      }
      return true;
    });

    if (eligibleExplicitNames.length === 0) {
      return {
        immediate: true,
        turn: {
          phase: 'skipped',
          routeKind: 'explicit_slash',
          mountedSkills: [],
          expandedSkillId: null,
          decisionDurationMs: 0,
          reasonCode: 'explicit_slash_passthrough',
        },
      };
    }

    const mountedSkills: MountedSkillSummary[] = eligibleExplicitNames
      .slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
      .map((name) => {
        const known = skillByName.get(name);
        const baseMeta = getPhytorySkillMetadata(name);
        return {
          id: name,
          subdomain: known?.groupLabel || known?.group || known?.category || baseMeta?.category || '显式指令',
          ...(known?.source ? { source: known.source } : {}),
          summary: known?.routeSummary
            || known?.description
            || baseMeta?.description
            || '按显式 / 指令直接挂载，跳过自动技能匹配。',
          ...(known?.group ? { group: known.group } : {}),
          ...((known?.titleZh ?? baseMeta?.titleZh) ? { titleZh: known?.titleZh ?? baseMeta?.titleZh } : {}),
        };
      });

    return {
      immediate: true,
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

  // 2. Local greeting or ultra-short acknowledgment -> 0ms skipped (no bar flash)
  if (isGreetingOrUltraShortAck(prompt)) {
    return {
      immediate: true,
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

  // 3. Free-form substantive prompt under any built-in execution preset -> async host two-stage deciding
  return {
    immediate: false,
    turn: {
      phase: 'deciding',
      routeKind: 'two_stage',
      mountedSkills: [],
      expandedSkillId: null,
      decisionDurationMs: null,
      reasonCode: null,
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
  };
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
    if (!id) continue;
    mountedSkills.push({
      id: id.slice(0, 128),
      subdomain: typeof sk?.subdomain === 'string' ? sk.subdomain.trim().slice(0, 80) : '',
      ...(typeof sk?.source === 'string' && sk.source.trim() ? { source: sk.source.trim().slice(0, 64) } : {}),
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

  return {
    phase: rec.phase,
    routeKind,
    mountedSkills,
    decisionDurationMs,
    reasonCode,
  };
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
