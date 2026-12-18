/**
 * Unified Browser Pre-Turn Routing Client (ADR-0018 / ADR-0019 / ADR-0034 Clause 4, #259).
 *
 * Consolidates:
 *   1. Single `MountedSkillSummary` & `DynamicSkillMountRecord` normalizer/sanitizer.
 *   2. Shared active Workspace Report Stage & prior-turn/node generative view collector
 *      (`collectActiveStageViewsForTurn`) consumed by both Canvas Mode and Session Mode.
 *   3. 0ms optimistic local pre-classification (`classifyLocalPreMount`) for explicit
 *      `/<skill>`, methodology `/workflow` passthrough, and short greetings/acknowledgments.
 *   4. Single fail-open HTTP boundary (`POST /thoughtdag/api/domain-skills/mount`,
 *      `GET /thoughtdag/api/domain-skills/models`) and turn routing coordinator
 *      (`runDynamicSkillMountForTurn`).
 */

import {
  DYNAMIC_SKILL_BUILTIN_PRESETS,
  DYNAMIC_SKILL_MAX_MOUNTED,
  DYNAMIC_SKILL_MODELS_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  extractExplicitSlashSkillNames,
  isBuiltinGeneralPreset,
  isGreetingOrUltraShortAck,
  isValidDynamicSkillDriver,
  isValidDynamicSkillMountPhase,
  isValidDynamicSkillRouteKind,
  type DynamicSkillDriver,
  type DynamicSkillMountPhase,
  type DynamicSkillMountResult,
  type DynamicSkillRouteKind,
  type FastDecisionStrategy,
  type MountedSkillSummary,
} from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import {
  PHYTORY_ARTIFACT_FENCE_LANG,
  parsePhytoryArtifactDescriptor,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import { getPhytorySkillMetadata } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { parsePhytoryUiFenceInfo } from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  TURN_UI_MAX_ACTIVE_STAGE_VIEWS,
  normalizeActiveStageViews,
  normalizeTurnUiRoutingDecision,
  type ActiveStageViewInput,
  type ActiveStageViewSummary,
  type TurnUiRoutingDecision,
} from '../../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs';
import { extractGenerativeArtifactRefFromCard } from './generative-artifacts-client.ts';
import type { DshSkillOption } from './host-bridge.ts';
import { resolveVisibleStageCards } from './session-stage/stage-filtering.ts';
import type { WorkspaceStageSlice } from './session-stage/types.ts';
import {
  normalizeCardViewCustomEndpoint,
  normalizeCardViewDecisionModel,
  normalizeCardViewDecisionStrategy,
  resolveCardViewFallbackModelOverride,
  type AutoTitleModelOverrideSpec,
  type CardViewDecisionStrategy,
} from './settings.ts';

const DEFAULT_API_BASE = '/thoughtdag/api';
const FENCED_CODE_BLOCK_RE = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;

export type MountPhase = DynamicSkillMountPhase;
export type RouteKind = DynamicSkillRouteKind;

export type {
  ActiveStageViewInput,
  ActiveStageViewSummary,
  DynamicSkillDriver,
  DynamicSkillMountPhase,
  DynamicSkillMountResult,
  DynamicSkillRouteKind,
  FastDecisionStrategy,
  MountedSkillSummary,
  TurnUiRoutingDecision,
};

export const BUILTIN_GENERAL_PRESET_IDS: readonly string[] = DYNAMIC_SKILL_BUILTIN_PRESETS;

export interface DomainModeTurnMountState {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  expandedSkillId: string | null;
  decisionDurationMs: number | null;
  reasonCode: string | null;
  turnUiHint?: TurnUiRoutingDecision | null;
}

/** Persisted / node-local record stored on a Canvas Thought Node (never includes user prompt). */
export interface DynamicSkillMountRecord {
  phase: MountPhase;
  routeKind: RouteKind;
  mountedSkills: readonly MountedSkillSummary[];
  decisionDurationMs: number | null;
  reasonCode: string | null;
}

export interface LocalPreMountDecision {
  immediate: boolean;
  turn: DomainModeTurnMountState;
}

export interface FastDecisionEngineConfigSource {
  cardViewDecisionStrategy?: CardViewDecisionStrategy;
  cardViewDecisionModel?: string;
  cardViewCustomEndpoint?: string;
  cardViewFallbackModel?: string;
  autoTitleModel?: string;
}

export interface FastDecisionEngineConfig {
  strategy: CardViewDecisionStrategy;
  decisionModel?: string;
  customEndpoint?: string;
  fallbackModelOverride?: AutoTitleModelOverrideSpec;
}

export interface DynamicSkillMountRequest {
  agentPreset: string;
  prompt: string;
  sessionId?: string;
  turnKey?: string;
  workspaceId?: string;
  workspaceSignals?: readonly string[];
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  strategy?: CardViewDecisionStrategy;
  decisionModel?: string;
  customEndpoint?: string;
  fallbackModelOverride?: AutoTitleModelOverrideSpec | null;
  signal?: AbortSignal;
}

export interface DynamicSkillMountClientDeps {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface PreTurnRoutingHostPort {
  mountDynamicDomainSkills?(request: DynamicSkillMountRequest): Promise<DynamicSkillMountResult>;
}

export interface RunDynamicSkillMountOptions {
  agentPreset: string;
  /** User-facing question text used for local pre-classification (`classifyLocalPreMount`). */
  displayPrompt: string;
  /** Full prompt text sent to host pre-turn routing (defaults to `displayPrompt`). */
  mountPrompt?: string;
  sessionId?: string | null;
  workspaceId?: string | null;
  workspaceSignals?: readonly string[];
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  strategy?: CardViewDecisionStrategy;
  decisionModel?: string;
  customEndpoint?: string;
  fallbackModelOverride?: AutoTitleModelOverrideSpec | null;
  knownSkills?: readonly DshSkillOption[];
  /** Prior mount state/record preserved if host mounting fails open (e.g. Canvas `resumeSessionId`). */
  preserveOnFailOpen?: DomainModeTurnMountState | DynamicSkillMountRecord | null;
  signal?: AbortSignal;
  host?: PreTurnRoutingHostPort;
  onStateChange?: (
    state: DomainModeTurnMountState,
    meta: { stage: 'immediate' | 'deciding' | 'resolved'; preMount: LocalPreMountDecision },
  ) => Promise<void> | void;
  /** Runs after async host mount completes and before emitting `resolved` (e.g. Canvas TOCTOU guard). */
  checkAbort?: () => Promise<void> | void;
}

export interface RunDynamicSkillMountOutcome {
  preMount: LocalPreMountDecision;
  resolved: DomainModeTurnMountState;
  record: DynamicSkillMountRecord;
  didCallHost: boolean;
}

export interface ActiveStageViewsRoutingSummary {
  activeStageViews: ActiveStageViewSummary[];
  focusedStageViewId: string | null;
  citedStageViewId: string | null;
}

export interface CollectActiveStageViewsInput {
  /** Active Exploration Stage slice for the target workspace (when bound). */
  stageSlice?: WorkspaceStageSlice | null;
  /** Explicit stage view inputs supplied by the caller. */
  extraViews?: readonly ActiveStageViewInput[];
  /**
   * Ordered response markdown strings from recent turns or upstream Canvas Thought Nodes
   * (newest / highest-priority first). Generative `phytory-ui` (with `viewId`) and
   * `phytory-artifact` fences are scraped up to `TURN_UI_MAX_ACTIVE_STAGE_VIEWS`.
   */
  responseMarkdowns?: readonly (string | null | undefined)[];
  /**
   * When true (Canvas upstream node scraping), marks the first scraped markdown view
   * as focused fallback when no stage card or explicit `focusedStageViewId` claims focus.
   */
  focusFirstMarkdownView?: boolean;
  /** Optional explicit focused stage view ID override. */
  focusedStageViewId?: string | null;
  /** Optional explicit cited target stage view ID (highest priority in target_action). */
  citedStageViewId?: string | null;
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function asFiniteNonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function makeTimeoutSignal(ms: number, externalSignal?: AbortSignal): AbortSignal | undefined {
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
  if (externalSignal && timeoutSignal) {
    if (typeof AbortSignal.any === 'function') {
      return AbortSignal.any([externalSignal, timeoutSignal]);
    }
    return externalSignal;
  }
  return externalSignal ?? timeoutSignal;
}

export function isBuiltinPresetId(presetId: string | undefined | null): boolean {
  return isBuiltinGeneralPreset(presetId ?? '');
}

/**
 * Resolve normalized Fast Decision Engine settings from workbench store/settings fields
 * for pass-through to `POST /thoughtdag/api/domain-skills/mount` (ADR-0037).
 */
export function resolveFastDecisionEngineConfig(
  source: FastDecisionEngineConfigSource | null | undefined,
): FastDecisionEngineConfig {
  const strategy = normalizeCardViewDecisionStrategy(source?.cardViewDecisionStrategy);
  const decisionModel = normalizeCardViewDecisionModel(source?.cardViewDecisionModel) || undefined;
  const customEndpoint = strategy === 'custom_systemone'
    ? (normalizeCardViewCustomEndpoint(source?.cardViewCustomEndpoint) || undefined)
    : undefined;
  const fallbackModelOverride = resolveCardViewFallbackModelOverride(
    source?.cardViewFallbackModel,
    source?.autoTitleModel,
  ) ?? undefined;
  return {
    strategy,
    ...(decisionModel ? { decisionModel } : {}),
    ...(customEndpoint ? { customEndpoint } : {}),
    ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
  };
}

// ---------------------------------------------------------------------------
// Single `MountedSkillSummary` & `DynamicSkillMountRecord` Sanitizer
// ---------------------------------------------------------------------------

export function sanitizeMountedSkillSummary(raw: unknown): MountedSkillSummary | null {
  const sk = asPlainRecord(raw);
  const id = asTrimmedText(sk?.id)?.slice(0, 128);
  if (!id) return null;
  const subdomain = typeof sk?.subdomain === 'string' ? sk.subdomain.trim().slice(0, 80) : '';
  const source = asTrimmedText(sk?.source)?.slice(0, 64);
  const summary = typeof sk?.summary === 'string' ? sk.summary.trim().slice(0, 400) : '';
  const group = asTrimmedText(sk?.group)?.slice(0, 64);
  const titleZh = asTrimmedText(sk?.titleZh)?.slice(0, 120);
  return {
    id,
    subdomain,
    ...(source ? { source } : {}),
    summary,
    ...(group ? { group } : {}),
    ...(titleZh ? { titleZh } : {}),
  };
}

export function sanitizeMountedSkillList(
  rawList: unknown,
  maxCount = DYNAMIC_SKILL_MAX_MOUNTED,
): MountedSkillSummary[] {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : DYNAMIC_SKILL_MAX_MOUNTED;
  const out: MountedSkillSummary[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const normalized = sanitizeMountedSkillSummary(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
    if (out.length >= cap) break;
  }
  return out;
}

export function turnMountStateFromResult(result: DynamicSkillMountResult): DomainModeTurnMountState {
  return {
    phase: result.phase,
    routeKind: result.routeKind,
    mountedSkills: sanitizeMountedSkillList(result.mountedSkills),
    expandedSkillId: null,
    decisionDurationMs: result.decisionDurationMs,
    reasonCode: result.reasonCode,
    ...(result.turnUiHint ? { turnUiHint: result.turnUiHint } : {}),
  };
}

export function toDynamicSkillMountRecord(
  turn: DomainModeTurnMountState,
): DynamicSkillMountRecord {
  return {
    phase: turn.phase,
    routeKind: turn.routeKind,
    mountedSkills: sanitizeMountedSkillList(turn.mountedSkills),
    decisionDurationMs: turn.decisionDurationMs,
    reasonCode: turn.reasonCode,
  };
}

export function sanitizeDynamicSkillMountRecord(raw: unknown): DynamicSkillMountRecord | undefined {
  const rec = asPlainRecord(raw);
  if (!rec || !isValidDynamicSkillMountPhase(rec.phase)) return undefined;
  const routeKind: RouteKind = isValidDynamicSkillRouteKind(rec.routeKind) ? rec.routeKind : 'none';
  const mountedSkills = sanitizeMountedSkillList(rec.mountedSkills);
  const decisionDurationMs = asFiniteNonNegativeInt(rec.decisionDurationMs);
  const reasonCode = asTrimmedText(rec.reasonCode)?.slice(0, 64) ?? null;

  return {
    phase: rec.phase,
    routeKind,
    mountedSkills,
    decisionDurationMs,
    reasonCode,
  };
}

// ---------------------------------------------------------------------------
// Shared Active Stage-View Collector (Canvas Mode + Session Mode)
// ---------------------------------------------------------------------------

/**
 * Extract lightweight generative view summaries (`phytory_ui` with explicit `viewId`
 * and `phytory-artifact` descriptors) from markdown response text (newest-first).
 */
export function extractGenerativeViewsFromMarkdown(
  markdown: string | null | undefined,
): ActiveStageViewInput[] {
  if (typeof markdown !== 'string' || !markdown.includes('```')) return [];
  const found: ActiveStageViewInput[] = [];
  FENCED_CODE_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCED_CODE_BLOCK_RE.exec(markdown)) !== null) {
    const infoLine = (match[1] ?? '').trim();
    const body = match[2] ?? '';
    if (!infoLine) continue;
    const lowerInfo = infoLine.toLowerCase();
    if (lowerInfo === PHYTORY_ARTIFACT_FENCE_LANG || lowerInfo.startsWith(`${PHYTORY_ARTIFACT_FENCE_LANG} `)) {
      const parsed = parsePhytoryArtifactDescriptor(body);
      if (parsed.ok) {
        found.push({
          viewId: parsed.descriptor.viewId,
          artifactId: parsed.descriptor.artifactId,
          title: parsed.descriptor.title,
          surface: 'artifact',
        });
      }
      continue;
    }
    const fenceInfo = parsePhytoryUiFenceInfo(infoLine);
    if (fenceInfo.isPhytoryUi && fenceInfo.viewId) {
      found.push({
        viewId: fenceInfo.viewId,
        title: fenceInfo.title ?? fenceInfo.viewId,
        surface: 'phytory_ui',
      });
    }
  }
  return found.reverse();
}

/**
 * Collect and normalize active Workspace Report Stage generative views (`phytory_ui` &
 * `artifact`), explicit extra views, and recent markdown response views into a bounded,
 * deduplicated pre-turn routing summary shared by Canvas Mode and Session Mode.
 */
export function collectActiveStageViewsForTurn(
  input: CollectActiveStageViewsInput = {},
): ActiveStageViewsRoutingSummary {
  const candidates: ActiveStageViewInput[] = [];
  let resolvedFocusedViewId: string | null = asTrimmedText(input.focusedStageViewId);
  let resolvedCitedViewId: string | null = asTrimmedText(input.citedStageViewId);
  const slice = input.stageSlice ?? null;

  if (slice && slice.cards.length > 0) {
    const visible = resolveVisibleStageCards(slice);
    const visibleIds = new Set(visible.map((c) => c.id));
    const orderedCards = [
      ...visible,
      ...slice.cards.filter((c) => !visibleIds.has(c.id)),
    ];
    const focusedReportId = asTrimmedText(slice.focusedReportId);
    const citedRefs = Array.isArray(slice.citedReports) ? slice.citedReports : [];
    if (!resolvedCitedViewId && citedRefs.length > 0) {
      let fallbackExplicitViewId: string | null = null;
      for (let idx = citedRefs.length - 1; idx >= 0; idx -= 1) {
        const ref = citedRefs[idx];
        if (!ref) continue;
        const explicitViewId = asTrimmedText((ref as { viewId?: unknown }).viewId);
        const refReportId = asTrimmedText(ref.reportId);
        if (explicitViewId && !fallbackExplicitViewId) {
          fallbackExplicitViewId = explicitViewId;
        }
        const matchedCard = orderedCards.find((card) => {
          const artifactRef = extractGenerativeArtifactRefFromCard(card);
          const hasGenerativeLayout = Array.isArray(card.blocks)
            && card.blocks.some((b) => b.kind === 'generative_layout');
          if (!artifactRef && !hasGenerativeLayout) return false;
          const cardViewId = artifactRef
            ? (card.viewId || artifactRef.viewId || card.id)
            : (card.viewId || card.id);
          return Boolean(
            (explicitViewId && explicitViewId === cardViewId)
            || (refReportId && (refReportId === card.id || refReportId === card.viewId || refReportId === cardViewId)),
          );
        });
        if (matchedCard) {
          const artifactRef = extractGenerativeArtifactRefFromCard(matchedCard);
          resolvedCitedViewId = artifactRef
            ? (matchedCard.viewId || artifactRef.viewId || matchedCard.id)
            : (matchedCard.viewId || matchedCard.id);
          break;
        }
      }
      if (!resolvedCitedViewId && fallbackExplicitViewId) {
        resolvedCitedViewId = fallbackExplicitViewId;
      }
    }

    for (const card of orderedCards) {
      const artifactRef = extractGenerativeArtifactRefFromCard(card);
      if (artifactRef) {
        const viewId = card.viewId || artifactRef.viewId || card.id;
        const isFocused = Boolean(
          focusedReportId
          && (focusedReportId === card.id || focusedReportId === card.viewId || focusedReportId === viewId),
        );
        const isCited = Boolean(resolvedCitedViewId && resolvedCitedViewId === viewId);
        if (isFocused && !resolvedFocusedViewId) {
          resolvedFocusedViewId = viewId;
        }
        candidates.push({
          viewId,
          artifactId: artifactRef.artifactId,
          title: card.title || artifactRef.title,
          surface: 'artifact',
          focused: isFocused,
          ...(isCited ? { cited: true } : {}),
        });
        continue;
      }

      const hasGenerativeLayout = Array.isArray(card.blocks)
        && card.blocks.some((b) => b.kind === 'generative_layout');
      if (hasGenerativeLayout) {
        const viewId = card.viewId || card.id;
        const isFocused = Boolean(
          focusedReportId
          && (focusedReportId === card.id || focusedReportId === card.viewId || focusedReportId === viewId),
        );
        const isCited = Boolean(resolvedCitedViewId && resolvedCitedViewId === viewId);
        if (isFocused && !resolvedFocusedViewId) {
          resolvedFocusedViewId = viewId;
        }
        candidates.push({
          viewId,
          title: card.title || viewId,
          surface: 'phytory_ui',
          focused: isFocused,
          ...(isCited ? { cited: true } : {}),
        });
      }
    }
  }

  for (const extra of input.extraViews ?? []) {
    if (!extra) continue;
    const extraViewId = asTrimmedText(extra.viewId);
    if (extra.focused && !resolvedFocusedViewId && extraViewId) {
      resolvedFocusedViewId = extraViewId;
    }
    if (extra.cited && !resolvedCitedViewId && extraViewId) {
      resolvedCitedViewId = extraViewId;
    }
    candidates.push(extra);
  }

  if (Array.isArray(input.responseMarkdowns) && input.responseMarkdowns.length > 0) {
    let scrapedCount = 0;
    for (const markdown of input.responseMarkdowns) {
      if (scrapedCount >= TURN_UI_MAX_ACTIVE_STAGE_VIEWS) break;
      if (typeof markdown !== 'string' || !markdown.includes('```')) continue;
      const fromMd = extractGenerativeViewsFromMarkdown(markdown);
      for (const entry of fromMd) {
        const shouldMarkFocused = Boolean(input.focusFirstMarkdownView && scrapedCount === 0);
        if (shouldMarkFocused && !resolvedFocusedViewId) {
          resolvedFocusedViewId = entry.viewId;
        }
        candidates.push(shouldMarkFocused ? { ...entry, focused: true } : entry);
        scrapedCount += 1;
        if (scrapedCount >= TURN_UI_MAX_ACTIVE_STAGE_VIEWS) break;
      }
    }
  }

  const activeStageViews = normalizeActiveStageViews(candidates, {
    focusedStageViewId: resolvedFocusedViewId,
    citedStageViewId: resolvedCitedViewId,
  });
  const focusedStageViewId = activeStageViews.find((v) => v.focused)?.viewId
    ?? asTrimmedText(input.focusedStageViewId)
    ?? null;
  const citedStageViewId = activeStageViews.find((v) => v.cited)?.viewId
    ?? asTrimmedText(input.citedStageViewId)
    ?? null;
  return {
    activeStageViews,
    focusedStageViewId,
    citedStageViewId,
  };
}

export function summarizeActiveStageViewsForRouting(
  slice: WorkspaceStageSlice | null | undefined,
  extraViews: readonly ActiveStageViewInput[] = [],
): ActiveStageViewsRoutingSummary {
  return collectActiveStageViewsForTurn({
    stageSlice: slice,
    extraViews,
  });
}

// ---------------------------------------------------------------------------
// 0ms Optimistic Local Pre-Classification
// ---------------------------------------------------------------------------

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

    const mountedSkills = sanitizeMountedSkillList(
      eligibleExplicitNames.map((name) => {
        const known = skillByName.get(name);
        const baseMeta = getPhytorySkillMetadata(name);
        return {
          id: name,
          subdomain: known?.groupLabel || known?.group || known?.category || baseMeta?.category || '显式指令',
          source: known?.source,
          summary: known?.routeSummary
            || known?.description
            || baseMeta?.description
            || '按显式 / 指令直接挂载，跳过自动技能匹配。',
          group: known?.group,
          titleZh: known?.titleZh ?? baseMeta?.titleZh,
        };
      }),
    );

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

  // 3. Free-form substantive prompt under any built-in execution preset -> async host pre-turn routing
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

// ---------------------------------------------------------------------------
// Single Fail-Open HTTP Boundary & Pre-Turn Routing Coordinator
// ---------------------------------------------------------------------------

function createFailOpenMountResult(input: {
  agentPreset: string;
  routeKind: DynamicSkillRouteKind;
  durationMs: number;
  reasonCode: string;
}): DynamicSkillMountResult {
  return {
    ok: true,
    phase: 'fail_open',
    routeKind: input.routeKind,
    agentPreset: input.agentPreset,
    mountedSkills: [],
    decisionDurationMs: Math.max(0, Math.floor(input.durationMs)),
    reasonCode: input.reasonCode,
    driver: 'fallback',
  };
}

async function executePreTurnMountFailOpen(
  executor: (() => Promise<DynamicSkillMountResult>) | null | undefined,
  context: {
    agentPreset: string;
    fallbackRouteKind: DynamicSkillRouteKind;
    errorReasonCode?: string;
  },
): Promise<DynamicSkillMountResult> {
  const startedAt = Date.now();
  if (typeof executor !== 'function') {
    return createFailOpenMountResult({
      agentPreset: context.agentPreset,
      routeKind: context.fallbackRouteKind,
      durationMs: 0,
      reasonCode: 'host_unavailable',
    });
  }
  try {
    return await executor();
  } catch (error) {
    const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return createFailOpenMountResult({
      agentPreset: context.agentPreset,
      routeKind: context.fallbackRouteKind,
      durationMs: Date.now() - startedAt,
      reasonCode: isAbort ? 'timeout' : (context.errorReasonCode ?? 'host_unreachable'),
    });
  }
}

async function postPreTurnRoutingHttp(
  request: DynamicSkillMountRequest,
  deps: DynamicSkillMountClientDeps = {},
  fallbackRouteKind: DynamicSkillRouteKind = 'two_stage',
): Promise<DynamicSkillMountResult> {
  const startedAt = Date.now();
  const agentPreset = asTrimmedText(request.agentPreset) ?? 'standard';
  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') {
    return createFailOpenMountResult({
      agentPreset,
      routeKind: fallbackRouteKind,
      durationMs: 0,
      reasonCode: 'host_unavailable',
    });
  }

  const apiBase = deps.apiBase ?? DEFAULT_API_BASE;
  const endpoint = `${apiBase}${DYNAMIC_SKILL_MOUNT_PATH.replace(/^\/api/, '')}`;
  const clientTimeoutMs = typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
    ? Math.floor(deps.timeoutMs)
    : DYNAMIC_SKILL_TOTAL_TIMEOUT_MS + 1000;
  const signal = makeTimeoutSignal(clientTimeoutMs, request.signal);

  const normalizedStageViews = normalizeActiveStageViews(request.activeStageViews, {
    focusedStageViewId: request.focusedStageViewId,
    citedStageViewId: request.citedStageViewId,
  });
  const focusedStageViewId = normalizedStageViews.find((v) => v.focused)?.viewId
    ?? asTrimmedText(request.focusedStageViewId);
  const citedStageViewId = normalizedStageViews.find((v) => v.cited)?.viewId
    ?? asTrimmedText(request.citedStageViewId);
  const strategy = asTrimmedText(request.strategy);
  const decisionModel = asTrimmedText(request.decisionModel);
  const customEndpoint = asTrimmedText(request.customEndpoint);
  const fallbackModelOverride = request.fallbackModelOverride
    && typeof request.fallbackModelOverride.provider === 'string'
    && request.fallbackModelOverride.provider.trim()
    && typeof request.fallbackModelOverride.model === 'string'
    && request.fallbackModelOverride.model.trim()
    ? {
        provider: request.fallbackModelOverride.provider.trim(),
        model: request.fallbackModelOverride.model.trim(),
      }
    : undefined;

  const response = await fetchFn(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agentPreset,
      prompt: typeof request.prompt === 'string' ? request.prompt : '',
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(request.turnKey ? { turnKey: request.turnKey } : {}),
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      ...(Array.isArray(request.workspaceSignals) ? { workspaceSignals: [...request.workspaceSignals] } : {}),
      ...(normalizedStageViews.length > 0 ? { activeStageViews: normalizedStageViews } : {}),
      ...(focusedStageViewId ? { focusedStageViewId } : {}),
      ...(citedStageViewId ? { citedStageViewId } : {}),
      ...(strategy ? { strategy } : {}),
      ...(decisionModel ? { decisionModel } : {}),
      ...(customEndpoint ? { customEndpoint } : {}),
      ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
    }),
    ...(signal ? { signal } : {}),
  });

  const raw = await response.json().catch(() => null);
  const rec = asPlainRecord(raw);
  if (!response.ok || !rec || rec.ok !== true) {
    return createFailOpenMountResult({
      agentPreset,
      routeKind: fallbackRouteKind,
      durationMs: Date.now() - startedAt,
      reasonCode: response.ok ? 'invalid_payload' : `host_http_${response.status}`,
    });
  }

  const phase: DynamicSkillMountPhase = isValidDynamicSkillMountPhase(rec.phase) ? rec.phase : 'fail_open';
  const routeKind: DynamicSkillRouteKind = isValidDynamicSkillRouteKind(rec.routeKind)
    ? rec.routeKind
    : fallbackRouteKind;
  const driver: DynamicSkillDriver = isValidDynamicSkillDriver(rec.driver) ? rec.driver : 'fallback';
  const mountedSkills = sanitizeMountedSkillList(rec.mountedSkills);
  const decisionDurationMs = asFiniteNonNegativeInt(rec.decisionDurationMs) ?? Math.max(0, Date.now() - startedAt);
  const reasonCode = asTrimmedText(rec.reasonCode) ?? 'unknown';
  const injectionToken = asTrimmedText(rec.injectionToken) ?? undefined;
  const turnUiHint = rec.turnUiHint !== undefined
    ? (normalizeTurnUiRoutingDecision(rec.turnUiHint, normalizedStageViews) ?? undefined)
    : undefined;

  return {
    ok: true,
    phase,
    routeKind,
    agentPreset: asTrimmedText(rec.agentPreset) ?? agentPreset,
    mountedSkills,
    decisionDurationMs,
    reasonCode,
    driver,
    ...(injectionToken ? { injectionToken } : {}),
    ...(turnUiHint ? { turnUiHint } : {}),
  };
}

/**
 * Request per-turn host Pre-Turn Routing (`POST /thoughtdag/api/domain-skills/mount`).
 * Strictly fail-open on any network, timeout, HTTP, or payload error so message submission is never blocked.
 */
export async function mountDynamicDomainSkills(
  request: DynamicSkillMountRequest,
  deps: DynamicSkillMountClientDeps = {},
): Promise<DynamicSkillMountResult> {
  const agentPreset = asTrimmedText(request.agentPreset) ?? 'standard';
  return executePreTurnMountFailOpen(
    () => postPreTurnRoutingHttp(request, deps, 'two_stage'),
    {
      agentPreset,
      fallbackRouteKind: 'two_stage',
      errorReasonCode: 'host_unreachable',
    },
  );
}

export interface FastDecisionModelDescriptor {
  id: string;
  name: string;
  provider: string;
  isGroup: boolean;
  endpoints: string[];
}

export interface FastDecisionModelsSnapshot {
  ok: true;
  magpieConnected: boolean;
  magpieOrigin: string | null;
  decisionModels: FastDecisionModelDescriptor[];
  llmFallbackAvailable: boolean;
  discoveryError?: string;
}

export type FastDecisionFetchResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; offline?: boolean; status?: number };

export interface FetchFastDecisionModelsOptions {
  refresh?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function parseFastDecisionModelDescriptor(raw: unknown): FastDecisionModelDescriptor | null {
  const rec = asPlainRecord(raw);
  if (!rec) return null;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  if (!id) return null;
  const name = typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name.trim() : id;
  const provider = typeof rec.provider === 'string' && rec.provider.trim() !== '' ? rec.provider.trim() : 'magpie';
  const endpoints = Array.isArray(rec.endpoints)
    ? rec.endpoints.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
    : [];
  return {
    id,
    name,
    provider,
    isGroup: rec.isGroup === true,
    endpoints: endpoints.length > 0 ? endpoints : ['/v1/decisions'],
  };
}

function parseFastDecisionModelsSnapshot(raw: unknown): FastDecisionModelsSnapshot | null {
  const rec = asPlainRecord(raw);
  if (!rec || rec.ok !== true) return null;
  const decisionModels = Array.isArray(rec.decisionModels)
    ? rec.decisionModels
        .map(parseFastDecisionModelDescriptor)
        .filter((entry): entry is FastDecisionModelDescriptor => entry !== null)
    : [];
  const magpieOrigin = typeof rec.magpieOrigin === 'string' && rec.magpieOrigin.trim() !== ''
    ? rec.magpieOrigin.trim()
    : null;
  const discoveryError = typeof rec.discoveryError === 'string' && rec.discoveryError.trim() !== ''
    ? rec.discoveryError.trim()
    : undefined;
  return {
    ok: true,
    magpieConnected: rec.magpieConnected === true,
    magpieOrigin,
    decisionModels,
    llmFallbackAvailable: rec.llmFallbackAvailable === true,
    ...(discoveryError ? { discoveryError } : {}),
  };
}

/**
 * Probe host Fast Decision Engine Magpie decision models (`GET /thoughtdag/api/domain-skills/models`).
 * Degrades cleanly on offline, timeout, non-2xx, or malformed responses.
 */
export async function fetchFastDecisionModels(
  options: FetchFastDecisionModelsOptions = {},
  deps: DynamicSkillMountClientDeps = {},
): Promise<FastDecisionFetchResult<FastDecisionModelsSnapshot>> {
  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') {
    return { ok: false, offline: true, error: '当前运行环境不支持网络请求' };
  }
  const apiBase = deps.apiBase ?? DEFAULT_API_BASE;
  const path = `${apiBase}${DYNAMIC_SKILL_MODELS_PATH.replace(/^\/api/, '')}${options.refresh ? '?refresh=1' : ''}`;
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : 12_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const parentSignal = options.signal;
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      return { ok: false, offline: false, error: '请求已取消' };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    const response = await fetchFn(path, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        offline: response.status === 404 || response.status === 502 || response.status === 503,
        status: response.status,
        error: `宿主快决策探测服务返回 HTTP ${response.status}`,
      };
    }
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      return { ok: false, offline: true, error: '宿主返回非 JSON 响应' };
    }
    const parsed = parseFastDecisionModelsSnapshot(raw);
    if (!parsed) {
      return { ok: false, offline: false, error: '决策模型列表格式无效' };
    }
    return { ok: true, data: parsed };
  } catch (caught) {
    const msg = caught instanceof Error ? caught.message : String(caught);
    return { ok: false, offline: true, error: msg || '网络请求失败' };
  } finally {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

function toTurnMountStateFromRecord(
  value: DomainModeTurnMountState | DynamicSkillMountRecord,
): DomainModeTurnMountState {
  return {
    phase: value.phase,
    routeKind: value.routeKind,
    mountedSkills: sanitizeMountedSkillList(value.mountedSkills),
    expandedSkillId: 'expandedSkillId' in value ? value.expandedSkillId : null,
    decisionDurationMs: value.decisionDurationMs,
    reasonCode: value.reasonCode,
    ...('turnUiHint' in value && value.turnUiHint ? { turnUiHint: value.turnUiHint } : {}),
  };
}

export async function runDynamicSkillMountForTurn(
  options: RunDynamicSkillMountOptions,
): Promise<RunDynamicSkillMountOutcome> {
  const preset = options.agentPreset.trim() || 'standard';
  const mountPrompt = options.mountPrompt ?? options.displayPrompt;
  const sessionId = asTrimmedText(options.sessionId) ?? undefined;
  const workspaceId = asTrimmedText(options.workspaceId) ?? undefined;
  const hostMountFn = options.host
    ? (typeof options.host.mountDynamicDomainSkills === 'function'
        ? (req: DynamicSkillMountRequest) => options.host!.mountDynamicDomainSkills!(req)
        : null)
    : (req: DynamicSkillMountRequest) => postPreTurnRoutingHttp(req);

  const preMount = classifyLocalPreMount({
    agentPreset: preset,
    prompt: options.displayPrompt,
    knownSkills: options.knownSkills,
  });

  const sharedRoutingFields: Omit<DynamicSkillMountRequest, 'agentPreset' | 'prompt'> = {
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
    ...(options.activeStageViews?.length ? { activeStageViews: options.activeStageViews } : {}),
    ...(options.focusedStageViewId ? { focusedStageViewId: options.focusedStageViewId } : {}),
    ...(options.citedStageViewId ? { citedStageViewId: options.citedStageViewId } : {}),
    ...(options.strategy ? { strategy: options.strategy } : {}),
    ...(options.decisionModel ? { decisionModel: options.decisionModel } : {}),
    ...(options.customEndpoint ? { customEndpoint: options.customEndpoint } : {}),
    ...(options.fallbackModelOverride ? { fallbackModelOverride: options.fallbackModelOverride } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };

  if (preMount.immediate) {
    if (preMount.turn.phase !== 'idle') {
      await options.onStateChange?.(preMount.turn, { stage: 'immediate', preMount });
    }
    if (preMount.turn.routeKind === 'explicit_slash' && preMount.turn.phase === 'mounted') {
      const explicitReq: DynamicSkillMountRequest = {
        agentPreset: preset,
        prompt: mountPrompt,
        ...sharedRoutingFields,
      };
      const explicitRes = await executePreTurnMountFailOpen(
        hostMountFn ? () => hostMountFn(explicitReq) : null,
        {
          agentPreset: preset,
          fallbackRouteKind: 'explicit_slash',
          errorReasonCode: 'host_error',
        },
      );
      await options.checkAbort?.();
      const resolved = turnMountStateFromResult(explicitRes);
      await options.onStateChange?.(resolved, { stage: 'resolved', preMount });
      return {
        preMount,
        resolved,
        record: toDynamicSkillMountRecord(resolved),
        didCallHost: true,
      };
    }
    return {
      preMount,
      resolved: preMount.turn,
      record: toDynamicSkillMountRecord(preMount.turn),
      didCallHost: false,
    };
  }

  await options.onStateChange?.(preMount.turn, { stage: 'deciding', preMount });
  const twoStageReq: DynamicSkillMountRequest = {
    agentPreset: preset,
    prompt: mountPrompt,
    ...sharedRoutingFields,
  };
  const mountRes = await executePreTurnMountFailOpen(
    hostMountFn ? () => hostMountFn(twoStageReq) : null,
    {
      agentPreset: preset,
      fallbackRouteKind: preMount.turn.routeKind,
      errorReasonCode: 'host_error',
    },
  );
  await options.checkAbort?.();

  const preserved = mountRes.phase === 'fail_open' && options.preserveOnFailOpen
    ? options.preserveOnFailOpen
    : null;
  const resolved = preserved
    ? toTurnMountStateFromRecord(preserved)
    : turnMountStateFromResult(mountRes);
  const record = preserved && !('expandedSkillId' in preserved)
    ? preserved
    : toDynamicSkillMountRecord(resolved);

  await options.onStateChange?.(resolved, { stage: 'resolved', preMount });
  return {
    preMount,
    resolved,
    record,
    didCallHost: true,
  };
}
