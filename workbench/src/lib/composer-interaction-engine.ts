/**
 * Deep headless Dual-Mode Composer Interaction Engine shared by Session Mode
 * (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 *
 * Unifies:
 * - Injected lookup adapter (`HostEnvironmentPort.runtime.materialsHost` + `HostTurnRuntimePort`)
 * - Slash `/` skill grouping (`methodology`, `research-action`, collapsible `global`),
 *   `skillsStatus` (`idle | loading | ok | unavailable`) + retry, reactive `domainExtensions`
 *   refresh, span-scoped Escape dismiss, and single-Enter bare `/skill` submission
 * - `@` workspace file search with `90ms` debounce (`0ms` empty), monotonic request sequence
 *   rejection of out-of-order responses, real `size`/`mtimeMs` preservation, and optional
 *   extra mention candidates (used by Canvas for existing canvas nodes)
 * - Unified IME composition guard (`isImeComposing`), Escape `stopPropagation()`, `Tab` guard,
 *   synchronous active-index clamping, and combobox ARIA attribute derivation
 * - Domain Mode (`activeDomainMode` / `activeQuickTasks`), `pendingQuickTaskId` lifecycle,
 *   and Local Redaction Gate toggle/requirement/error-recovery wiring atop `local-redaction-policy.ts`
 */
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { isImeComposing, type ImeKeyEventLike } from './a11y.ts';
import {
  applyMentionSelection,
  buildWorkspaceMentionItems,
  detectMentionQuery,
  type CanvasMentionCandidate,
  type MentionAutocompleteOption,
  type MentionQueryMatch,
  type WorkspaceMentionCandidate,
} from './canvas-mention-autocomplete.ts';
import {
  applySlashSkillSelection,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  shouldSubmitExactSlashOnEnter,
  slashSkillInvocationError,
  type GroupedSlashSkills,
  type SlashQueryMatch,
} from './canvas-slash-skills.ts';
import type { WorkbenchLocale } from './settings.ts';
import type { DomainModeSummary } from './domain-extensions.ts';
import { isBuiltinPresetId, reconcilePendingQuickTask } from './domain-mode-mounting.ts';
import type {
  DshSkillOption,
  WorkspaceSearchResult,
  WorkspaceTreeEntry,
} from './host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import {
  loadHostSkillsCatalog,
  peekCachedHostSkillsCatalog,
  type HostSkillsFetchResult,
  type HostSkillsFetchStatus,
  type HostTurnRuntimePort,
  type SkillCatalogCache,
} from './host-turn-runtime.ts';
import {
  recoverComposerRedactionAfterError,
  resolveComposerRedactionRequirement,
  resolveComposerRedactionToggleState,
  type ComposerRedactionRecoveryState,
  type ComposerRedactionRequirement,
  type ComposerRedactionToggleState,
} from './local-redaction-policy.ts';

export const COMPOSER_MENTION_DEBOUNCE_MS = 90;
export const COMPOSER_WORKSPACE_SEARCH_LIMIT = 25;

export interface ComposerLookupAdapter {
  resolveWorkspaceCwd(workspaceId: string | null | undefined): string | null;
  peekSkills?(input: {
    sessionId?: string | null;
    workspaceId?: string | null;
    agentPreset?: string | null;
  }): HostSkillsFetchResult | null;
  loadSkills(input: {
    sessionId?: string | null;
    workspaceId?: string | null;
    agentPreset?: string | null;
    forceRefresh?: boolean;
  }): Promise<HostSkillsFetchResult>;
  searchWorkspaceFiles(
    workspaceId: string,
    query: string,
    options?: { limit?: number },
  ): Promise<WorkspaceSearchResult>;
}

export interface ComposerTimerScheduler {
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

const DEFAULT_SCHEDULER: ComposerTimerScheduler = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/**
 * Resolve the host workspace CWD for a workspaceId through `HostEnvironmentPort`.
 * Replaces duplicated `resolveWorkspaceCwd` / `resolveCanvasWorkspaceCwd` helpers.
 */
export function resolveComposerWorkspaceCwd(
  workspaceId: string | null | undefined,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): string | null {
  const cleanId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!cleanId) return null;
  try {
    const matched = env.runtime.materialsHost
      .listWorkspaces()
      .find((item) => item.workspaceId === cleanId);
    return typeof matched?.path === 'string' && matched.path.trim()
      ? matched.path.trim()
      : null;
  } catch {
    return null;
  }
}

/**
 * Default production lookup adapter wired to `HostEnvironmentPort` (workspace CWD +
 * `materialsHost.searchWorkspaceFiles`) and `HostTurnRuntimePort` (`loadHostSkillsCatalog`).
 */
export function createDefaultComposerLookupAdapter(deps?: {
  env?: HostEnvironmentPort;
  turnHost?: Pick<HostTurnRuntimePort, 'listSkills'>;
  skillCache?: SkillCatalogCache;
}): ComposerLookupAdapter {
  const resolveEnv = () => deps?.env ?? getDefaultHostEnvironmentPort();
  return {
    resolveWorkspaceCwd(workspaceId) {
      return resolveComposerWorkspaceCwd(workspaceId, resolveEnv());
    },
    peekSkills(input) {
      return peekCachedHostSkillsCatalog(
        input,
        deps?.skillCache ? { cache: deps.skillCache } : undefined,
      );
    },
    loadSkills(input) {
      return loadHostSkillsCatalog(
        input,
        deps?.turnHost || deps?.skillCache
          ? {
              ...(deps.turnHost ? { host: deps.turnHost } : {}),
              ...(deps.skillCache ? { cache: deps.skillCache } : {}),
            }
          : undefined,
      );
    },
    searchWorkspaceFiles(workspaceId, query, options) {
      return resolveEnv().runtime.materialsHost.searchWorkspaceFiles(
        workspaceId,
        query,
        options,
      );
    },
  };
}

export interface ComposerContextInput {
  draftText: string;
  enabled?: boolean;
  locked: boolean;
  workspaceId?: string | null;
  sessionId?: string | null;
  activePreset: string;
  domainModes: readonly DomainModeSummary[];
  /** Changing value/reference (e.g. `useDomainExtensions()`) triggers reactive skills refresh. */
  domainExtensionsVersion?: unknown;
  /** Optional extra mention candidates (e.g. Canvas existing nodes) prepended before workspace files. */
  getExtraMentionItems?: (query: string) => readonly CanvasMentionCandidate[];
  /** Optional mapper for workspace entries (e.g. Canvas flags already-mounted file cards). */
  buildWorkspaceMentions?: (entries: readonly WorkspaceTreeEntry[]) => WorkspaceMentionCandidate[];
  /** Optional controlled pending quick-task ID (used by Canvas external store). */
  controlledPendingQuickTaskId?: string | null;
  /** Optional callback when pending quick-task ID changes (required when controlled). */
  onPendingQuickTaskIdChange?: (nextId: string | null) => void;
  /** Include base metadata catalog defaults in slash skill grouping (defaults to `true`). */
  includeCatalogDefaults?: boolean;
  /** UI locale for slash skill group labels (`zh` default, `en` English). */
  locale?: WorkbenchLocale;
}

export interface ComposerEngineState {
  readonly cursorPos: number;
  readonly skills: readonly DshSkillOption[];
  readonly workspaceSignals: readonly string[];
  readonly skillsStatus: HostSkillsFetchStatus;
  readonly activeSkillIndex: number;
  readonly globalExpandedOverride: boolean | null;
  readonly dismissedSlashStart: number | null;
  readonly activeMentionIndex: number;
  readonly dismissedMentionStart: number | null;
  readonly workspaceMentionEntries: readonly WorkspaceTreeEntry[];
  readonly workspaceMentionLoading: boolean;
  readonly knownWorkspacePaths: ReadonlySet<string>;
  readonly internalPendingQuickTaskId: string | null;
  readonly manualRedactionGate: boolean;
}

export interface ComposerDerivedView {
  readonly cursorPos: number;
  readonly activeDomainMode: DomainModeSummary | null;
  readonly activeQuickTasks: readonly DomainQuickTaskDef[];
  readonly pendingQuickTaskId: string | null;
  readonly manualRedactionGate: boolean;
  readonly redactionToggle: ComposerRedactionToggleState;
  readonly quickTaskRequiresRedaction: boolean;
  readonly effectiveRedactionGate: boolean;
  readonly skills: readonly DshSkillOption[];
  readonly workspaceSignals: readonly string[];
  readonly skillsStatus: HostSkillsFetchStatus;
  readonly slashMatch: SlashQueryMatch | null;
  readonly slashMenuOpen: boolean;
  readonly groupedSkills: GroupedSlashSkills;
  readonly globalExpanded: boolean;
  readonly visibleSkillOptions: readonly DshSkillOption[];
  readonly safeActiveSkillIndex: number;
  readonly mentionMatch: MentionQueryMatch | null;
  readonly mentionMenuOpen: boolean;
  readonly extraMentionOptions: readonly CanvasMentionCandidate[];
  readonly workspaceMentionOptions: readonly WorkspaceMentionCandidate[];
  readonly visibleMentionOptions: readonly MentionAutocompleteOption[];
  readonly safeActiveMentionIndex: number;
  readonly workspaceMentionEntries: readonly WorkspaceTreeEntry[];
  readonly workspaceMentionLoading: boolean;
  readonly knownWorkspacePaths: ReadonlySet<string>;
}

export interface ComposerComboboxAriaAttributes {
  readonly role: 'combobox';
  readonly 'aria-autocomplete': 'list';
  readonly 'aria-haspopup': 'listbox';
  readonly 'aria-expanded': boolean;
  readonly 'aria-controls': string | undefined;
  readonly 'aria-activedescendant': string | undefined;
}

export interface ComposerKeyDownEventLike extends ImeKeyEventLike {
  readonly key: string;
  readonly shiftKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

export type ComposerKeyDownOutcome =
  | { readonly action: 'none' }
  | { readonly action: 'navigate-slash'; readonly index: number }
  | { readonly action: 'dismiss-slash' }
  | {
      readonly action: 'select-slash';
      readonly skill: DshSkillOption;
      readonly nextText: string;
      readonly nextCursor: number;
    }
  | { readonly action: 'blocked-unready-skill'; readonly skill: DshSkillOption }
  | { readonly action: 'navigate-mention'; readonly index: number }
  | { readonly action: 'dismiss-mention' }
  | {
      readonly action: 'select-mention';
      readonly option: MentionAutocompleteOption;
      readonly nextText: string;
      readonly nextCursor: number;
    }
  | { readonly action: 'block-tab' }
  | { readonly action: 'submit' };

export interface ComposerTextEditResult {
  readonly nextText: string;
  readonly nextCursor: number;
}

export interface ComposerInputChangeResult extends ComposerTextEditResult {
  readonly nextPendingQuickTaskId: string | null;
}

export interface ComposerQuickTaskSelectResult extends ComposerTextEditResult {
  readonly quickTaskId: string;
}

export interface ComposerEngineOptions {
  initialContext: ComposerContextInput;
  lookup?: ComposerLookupAdapter;
  debounceMs?: number;
  workspaceSearchLimit?: number;
  scheduler?: ComposerTimerScheduler;
}

export interface ComposerInteractionEngine {
  readonly lookup: ComposerLookupAdapter;
  subscribe(listener: () => void): () => void;
  /** Referentially stable internal state snapshot (safe for React 19 `useSyncExternalStore`). */
  getStateSnapshot(): ComposerEngineState;
  /** Pure derived view computed against current context + internal state. */
  getSnapshot(): ComposerDerivedView;
  /** Update context inputs without firing async side effects (safe before synchronous event handling). */
  setContextInputs(nextContext: ComposerContextInput): void;
  /** Update context inputs AND run reactive side effects (skills load, debounced `@` search, quick-task clear). */
  syncContext(nextContext: ComposerContextInput): void;
  resolveWorkspaceCwd(workspaceIdOverride?: string | null): string | null;
  retryLoadSkills(): Promise<HostSkillsFetchResult>;
  syncCursor(cursorPos: number): void;
  setComposing(composing: boolean): void;
  handleCompositionStart(): void;
  handleCompositionEnd(cursorPos: number): void;
  handleInputChange(nextText: string, nextCursor: number): ComposerInputChangeResult;
  setActiveSkillIndex(index: number): void;
  setActiveMentionIndex(index: number): void;
  toggleGlobalSkills(): void;
  selectSlashSkill(skillOrName: string | DshSkillOption): ComposerTextEditResult | null;
  selectMentionOption(option: MentionAutocompleteOption): ComposerTextEditResult | null;
  insertTriggerChar(char: '/' | '@', selectionStart?: number): ComposerTextEditResult;
  handleKeyDown(event: ComposerKeyDownEventLike): ComposerKeyDownOutcome;
  setPendingQuickTaskId(nextId: string | null): void;
  selectQuickTask(task: DomainQuickTaskDef): ComposerQuickTaskSelectResult;
  setManualRedactionGate(enabled: boolean): void;
  toggleManualRedactionGate(): void;
  validateSlashInvocation(draftTextOverride?: string): string | null;
  evaluateRedactionForSubmit(draftTextOverride?: string): ComposerRedactionRequirement;
  recoverRedactionAfterError(input: {
    currentDraft: string;
    restoreDraftOnError: string;
    submittedQuickTaskId: string | null;
    redactionGateRequired: boolean;
    currentPendingQuickTaskId?: string | null;
  }): ComposerRedactionRecoveryState;
  resetTransientAfterSubmit(): void;
  /**
   * Cancel pending timers and invalidate in-flight async requests without
   * clearing subscribers or permanently marking the engine disposed.
   * Safe for React 19 StrictMode double-effect mount/cleanup/remount cycles.
   */
  pauseEffects(): void;
  dispose(): void;
}

export function isSlashSkillUnready(skill: DshSkillOption | null | undefined): boolean {
  return Boolean(skill && (skill.datasetReady === false || skill.disabled === true));
}

function clampCursor(cursorPos: number, textLength: number): number {
  if (!Number.isFinite(cursorPos)) return textLength;
  return Math.max(0, Math.min(Math.floor(cursorPos), textLength));
}

function normalizeCursorPosition(cursorPos: number): number {
  if (!Number.isFinite(cursorPos)) return 0;
  return Math.max(0, Math.floor(cursorPos));
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function defaultBuildWorkspaceMentions(entries: readonly WorkspaceTreeEntry[]): WorkspaceMentionCandidate[] {
  return buildWorkspaceMentionItems(entries, [], COMPOSER_WORKSPACE_SEARCH_LIMIT);
}

/**
 * Pure derivation of the full dual-mode composer view from `context` + `state`.
 * Performs zero mutations or side effects, so it is safe to call during React SSR/render.
 */
export function deriveComposerView(
  context: ComposerContextInput,
  state: ComposerEngineState,
): ComposerDerivedView {
  const enabled = context.enabled !== false;
  const workspaceId = normalizeOptionalId(context.workspaceId);
  const cursorPos = clampCursor(state.cursorPos, context.draftText.length);

  const activeDomainMode = context.domainModes.find((mode) => mode.presetId === context.activePreset) ?? null;
  const activeQuickTasks = activeDomainMode?.quickTasks ?? [];
  const rawPendingQuickTaskId = context.controlledPendingQuickTaskId !== undefined
    ? context.controlledPendingQuickTaskId
    : state.internalPendingQuickTaskId;
  const pendingQuickTaskId = rawPendingQuickTaskId
    && !isBuiltinPresetId(context.activePreset)
    && activeQuickTasks.some((task) => task.id === rawPendingQuickTaskId)
    ? rawPendingQuickTaskId
    : null;

  const redactionToggle = resolveComposerRedactionToggleState({
    manualRedactionGate: state.manualRedactionGate,
    pendingQuickTaskId,
    activeQuickTasks,
  });

  const slashMatch = !context.locked && enabled
    ? detectSlashQuery(context.draftText, cursorPos)
    : null;
  const slashMenuOpen = slashMatch !== null && state.dismissedSlashStart !== slashMatch.start;

  const groupedSkills = groupAndFilterSlashSkills(state.skills, slashMatch?.query ?? '', {
    workspaceSignals: state.workspaceSignals,
    includeCatalogDefaults: context.includeCatalogDefaults ?? true,
    agentPreset: context.activePreset,
    locale: context.locale,
  });
  const globalExpanded = state.globalExpandedOverride !== null
    ? state.globalExpandedOverride
    : groupedSkills.globalGroup.defaultExpanded;
  const visibleSkillOptions: DshSkillOption[] = [
    ...groupedSkills.methodologyGroup.items,
    ...groupedSkills.researchActionGroup.items,
    ...(globalExpanded ? groupedSkills.globalGroup.items : []),
  ];
  const safeActiveSkillIndex = visibleSkillOptions.length > 0
    ? Math.max(0, Math.min(state.activeSkillIndex, visibleSkillOptions.length - 1))
    : -1;

  const mentionMatch = !context.locked && enabled
    ? detectMentionQuery(context.draftText, cursorPos)
    : null;
  const mentionMenuOpen = !slashMenuOpen
    && mentionMatch !== null
    && state.dismissedMentionStart !== mentionMatch.start;

  const extraMentionOptions = mentionMenuOpen && context.getExtraMentionItems
    ? [...context.getExtraMentionItems(mentionMatch.query)]
    : [];
  const buildWorkspace = context.buildWorkspaceMentions ?? defaultBuildWorkspaceMentions;
  const workspaceMentionOptions = mentionMenuOpen && workspaceId
    ? buildWorkspace(state.workspaceMentionEntries)
    : [];
  const visibleMentionOptions: MentionAutocompleteOption[] = [
    ...extraMentionOptions,
    ...workspaceMentionOptions,
  ];
  const safeActiveMentionIndex = visibleMentionOptions.length > 0
    ? Math.max(0, Math.min(state.activeMentionIndex, visibleMentionOptions.length - 1))
    : -1;

  return {
    cursorPos,
    activeDomainMode,
    activeQuickTasks,
    pendingQuickTaskId,
    manualRedactionGate: state.manualRedactionGate,
    redactionToggle,
    quickTaskRequiresRedaction: redactionToggle.autoArmed,
    effectiveRedactionGate: redactionToggle.enabled,
    skills: state.skills,
    workspaceSignals: state.workspaceSignals,
    skillsStatus: state.skillsStatus,
    slashMatch,
    slashMenuOpen,
    groupedSkills,
    globalExpanded,
    visibleSkillOptions,
    safeActiveSkillIndex,
    mentionMatch,
    mentionMenuOpen,
    extraMentionOptions,
    workspaceMentionOptions,
    visibleMentionOptions,
    safeActiveMentionIndex,
    workspaceMentionEntries: state.workspaceMentionEntries,
    workspaceMentionLoading: state.workspaceMentionLoading,
    knownWorkspacePaths: state.knownWorkspacePaths,
  };
}

/**
 * Derive standard ARIA combobox attributes for the composer `<textarea>` linked to
 * the active `/` or `@` listbox popup.
 */
export function computeComposerAriaProps(input: {
  slashMenuId: string;
  mentionMenuId: string;
  view: Pick<
    ComposerDerivedView,
    'slashMenuOpen' | 'safeActiveSkillIndex' | 'mentionMenuOpen' | 'safeActiveMentionIndex'
  >;
}): ComposerComboboxAriaAttributes {
  const { slashMenuId, mentionMenuId, view } = input;
  const expanded = view.slashMenuOpen || view.mentionMenuOpen;
  const activeListboxId = view.slashMenuOpen
    ? slashMenuId
    : view.mentionMenuOpen
      ? mentionMenuId
      : undefined;
  const activeOptionId = view.slashMenuOpen && view.safeActiveSkillIndex >= 0
    ? `${slashMenuId}-opt-${view.safeActiveSkillIndex}`
    : view.mentionMenuOpen && view.safeActiveMentionIndex >= 0
      ? `${mentionMenuId}-opt-${view.safeActiveMentionIndex}`
      : undefined;

  return {
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-haspopup': 'listbox',
    'aria-expanded': expanded,
    'aria-controls': activeListboxId,
    'aria-activedescendant': activeOptionId,
  };
}

export function createComposerInteractionEngine(
  options: ComposerEngineOptions,
): ComposerInteractionEngine {
  const lookup = options.lookup ?? createDefaultComposerLookupAdapter();
  const debounceMs = options.debounceMs ?? COMPOSER_MENTION_DEBOUNCE_MS;
  const workspaceSearchLimit = options.workspaceSearchLimit ?? COMPOSER_WORKSPACE_SEARCH_LIMIT;
  const scheduler = options.scheduler ?? DEFAULT_SCHEDULER;

  let context: ComposerContextInput = options.initialContext;
  const initialPeek = lookup.peekSkills?.({
    sessionId: normalizeOptionalId(context.sessionId),
    workspaceId: normalizeOptionalId(context.workspaceId),
    agentPreset: context.activePreset,
  }) ?? null;

  let state: ComposerEngineState = {
    cursorPos: context.draftText.length,
    skills: initialPeek ? [...initialPeek.skills] : [],
    workspaceSignals: initialPeek ? [...initialPeek.workspaceSignals] : [],
    skillsStatus: initialPeek ? initialPeek.status : 'idle',
    activeSkillIndex: 0,
    globalExpandedOverride: null,
    dismissedSlashStart: null,
    activeMentionIndex: 0,
    dismissedMentionStart: null,
    workspaceMentionEntries: [],
    workspaceMentionLoading: false,
    knownWorkspacePaths: new Set<string>(),
    internalPendingQuickTaskId: null,
    manualRedactionGate: false,
  };

  const listeners = new Set<() => void>();
  let cachedDerived: { context: ComposerContextInput; state: ComposerEngineState; view: ComposerDerivedView } | null = null;
  let composing = false;
  let disposed = false;

  // Monotonic request sequence counters guaranteeing out-of-order async responses are dropped
  let skillsRequestSeq = 0;
  let mentionRequestSeq = 0;
  let mentionDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Reactive effect tracking
  let hasSyncedOnce = false;
  let lastWorkspaceId: string | null = normalizeOptionalId(context.workspaceId);
  let lastSkillsEnabled = false;
  let lastSkillsScopeKey: string | null = null;
  let lastDomainExtensionsVersion: unknown = context.domainExtensionsVersion;
  let lastSlashMenuOpen = false;
  let lastMentionSearchKey: string | null = null;

  function emit(): void {
    cachedDerived = null;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  }

  function patchState(patch: Partial<ComposerEngineState>): void {
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof ComposerEngineState>) {
      if (!Object.is(state[key], patch[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...patch };
    emit();
  }

  function currentView(): ComposerDerivedView {
    if (cachedDerived && cachedDerived.context === context && cachedDerived.state === state) {
      return cachedDerived.view;
    }
    const view = deriveComposerView(context, state);
    cachedDerived = { context, state, view };
    return view;
  }

  function updatePendingQuickTaskId(nextId: string | null): void {
    const cleanNext = typeof nextId === 'string' && nextId.trim() ? nextId.trim() : null;
    if (context.controlledPendingQuickTaskId !== undefined) {
      if (context.controlledPendingQuickTaskId !== cleanNext) {
        context.onPendingQuickTaskIdChange?.(cleanNext);
      }
      return;
    }
    if (state.internalPendingQuickTaskId !== cleanNext) {
      patchState({ internalPendingQuickTaskId: cleanNext });
      context.onPendingQuickTaskIdChange?.(cleanNext);
    }
  }

  function mergeKnownWorkspacePaths(paths: readonly string[]): void {
    if (paths.length === 0) return;
    let changed = false;
    for (const path of paths) {
      if (path && !state.knownWorkspacePaths.has(path)) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    const next = new Set(state.knownWorkspacePaths);
    for (const path of paths) {
      if (path) next.add(path);
    }
    patchState({ knownWorkspacePaths: next });
  }

  function cancelPendingMentionSearch(): void {
    if (mentionDebounceTimer !== null) {
      scheduler.clearTimeout(mentionDebounceTimer);
      mentionDebounceTimer = null;
    }
    mentionRequestSeq += 1;
  }

  async function executeLoadSkills(forceRefresh: boolean): Promise<HostSkillsFetchResult> {
    if (disposed) {
      return { skills: [], workspaceSignals: [], status: 'unavailable' };
    }
    const reqSeq = ++skillsRequestSeq;
    const sessionId = normalizeOptionalId(context.sessionId);
    const workspaceId = normalizeOptionalId(context.workspaceId);
    const agentPreset = context.activePreset;

    if (state.skillsStatus !== 'ok' || forceRefresh) {
      patchState({ skillsStatus: 'loading' });
    }

    try {
      const result = await lookup.loadSkills({
        sessionId,
        workspaceId,
        agentPreset,
        forceRefresh,
      });
      if (disposed || reqSeq !== skillsRequestSeq) {
        return result;
      }
      patchState({
        skills: [...result.skills],
        workspaceSignals: [...result.workspaceSignals],
        skillsStatus: result.status,
      });
      return result;
    } catch {
      const fallback: HostSkillsFetchResult = {
        skills: [...state.skills],
        workspaceSignals: [...state.workspaceSignals],
        status: state.skills.length > 0 ? 'ok' : 'unavailable',
      };
      if (!disposed && reqSeq === skillsRequestSeq) {
        patchState({ skillsStatus: fallback.status });
      }
      return fallback;
    }
  }

  function reconcilePendingQuickTaskOnContext(): void {
    const rawPending = context.controlledPendingQuickTaskId !== undefined
      ? context.controlledPendingQuickTaskId
      : state.internalPendingQuickTaskId;
    if (!rawPending) return;
    const activeDomainMode = context.domainModes.find((mode) => mode.presetId === context.activePreset) ?? null;
    const activeQuickTasks = activeDomainMode?.quickTasks ?? [];
    if (isBuiltinPresetId(context.activePreset) || !activeQuickTasks.some((item) => item.id === rawPending)) {
      updatePendingQuickTaskId(null);
    }
  }

  function reconcileSkillsEffect(view: ComposerDerivedView): void {
    const enabled = context.enabled !== false;
    const sessionId = normalizeOptionalId(context.sessionId);
    const workspaceId = normalizeOptionalId(context.workspaceId);
    const scopeKey = `${sessionId ?? ''}|${workspaceId ?? ''}|${context.activePreset}`;
    const domainExtChanged = hasSyncedOnce && !Object.is(context.domainExtensionsVersion, lastDomainExtensionsVersion);

    if (!enabled) {
      if (lastSkillsEnabled) {
        skillsRequestSeq += 1;
      }
      lastSkillsEnabled = false;
      lastSkillsScopeKey = null;
      lastDomainExtensionsVersion = context.domainExtensionsVersion;
      lastSlashMenuOpen = false;
      return;
    }

    const scopeChanged = !lastSkillsEnabled || scopeKey !== lastSkillsScopeKey;
    const slashJustOpened = view.slashMenuOpen && !lastSlashMenuOpen;

    lastSkillsEnabled = true;
    lastSkillsScopeKey = scopeKey;
    lastDomainExtensionsVersion = context.domainExtensionsVersion;
    lastSlashMenuOpen = view.slashMenuOpen;

    if (domainExtChanged) {
      void executeLoadSkills(true);
      return;
    }

    if (scopeChanged) {
      void executeLoadSkills(false);
      return;
    }

    if (slashJustOpened) {
      if (state.skillsStatus === 'unavailable') {
        void executeLoadSkills(true);
      } else if (state.skillsStatus === 'idle') {
        void executeLoadSkills(false);
      }
    }
  }

  function reconcileMentionSearchEffect(view: ComposerDerivedView): void {
    const workspaceId = normalizeOptionalId(context.workspaceId);
    if (!view.mentionMenuOpen || !workspaceId) {
      const hadActiveSearch = lastMentionSearchKey !== null;
      lastMentionSearchKey = null;
      if (hadActiveSearch || mentionDebounceTimer !== null) {
        cancelPendingMentionSearch();
      }
      if (state.workspaceMentionLoading || (!workspaceId && state.workspaceMentionEntries.length > 0)) {
        patchState({
          workspaceMentionLoading: false,
          ...(!workspaceId ? { workspaceMentionEntries: [] } : {}),
        });
      }
      return;
    }

    const query = view.mentionMatch?.query ?? '';
    const nextSearchKey = `${workspaceId}\0${query}`;
    if (nextSearchKey === lastMentionSearchKey) {
      return;
    }
    lastMentionSearchKey = nextSearchKey;

    cancelPendingMentionSearch();
    const reqSeq = mentionRequestSeq;
    const delay = query.length > 0 ? debounceMs : 0;

    mentionDebounceTimer = scheduler.setTimeout(() => {
      mentionDebounceTimer = null;
      if (disposed || reqSeq !== mentionRequestSeq) return;
      patchState({ workspaceMentionLoading: true });
      void lookup
        .searchWorkspaceFiles(workspaceId, query, { limit: workspaceSearchLimit })
        .then((res) => {
          if (disposed || reqSeq !== mentionRequestSeq) return;
          if (res.ok) {
            patchState({
              workspaceMentionLoading: false,
              workspaceMentionEntries: [...res.items],
            });
            mergeKnownWorkspacePaths(res.items.map((item) => item.path));
          } else {
            patchState({
              workspaceMentionLoading: false,
              workspaceMentionEntries: [],
            });
          }
        })
        .catch(() => {
          if (disposed || reqSeq !== mentionRequestSeq) return;
          patchState({
            workspaceMentionLoading: false,
            workspaceMentionEntries: [],
          });
        });
    }, delay);
  }

  function selectSlashSkillInternal(skillOrName: string | DshSkillOption): ComposerTextEditResult | null {
    const view = currentView();
    if (!view.slashMatch) return null;

    const targetSkill = typeof skillOrName === 'string'
      ? view.visibleSkillOptions.find((item) => item.name === skillOrName)
        ?? state.skills.find((item) => item.name === skillOrName)
      : skillOrName;
    if (isSlashSkillUnready(targetSkill)) {
      return null;
    }

    const skillName = typeof skillOrName === 'string' ? skillOrName : skillOrName.name;
    const { nextText, nextCursor } = applySlashSkillSelection(context.draftText, view.slashMatch, skillName);
    updatePendingQuickTaskId(null);
    patchState({
      cursorPos: nextCursor,
      activeSkillIndex: 0,
      globalExpandedOverride: null,
      dismissedSlashStart: null,
    });
    return { nextText, nextCursor };
  }

  function selectMentionOptionInternal(option: MentionAutocompleteOption): ComposerTextEditResult | null {
    const view = currentView();
    if (!view.mentionMatch) return null;
    const { nextText, nextCursor } = applyMentionSelection(context.draftText, view.mentionMatch, option.insertText);
    if (option.source === 'workspace') {
      mergeKnownWorkspacePaths([option.path]);
    }
    patchState({
      cursorPos: nextCursor,
      activeMentionIndex: 0,
      dismissedMentionStart: null,
    });
    return { nextText, nextCursor };
  }

  return {
    lookup,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getStateSnapshot() {
      return state;
    },

    getSnapshot() {
      return currentView();
    },

    setContextInputs(nextContext) {
      context = nextContext;
      cachedDerived = null;
    },

    syncContext(nextContext) {
      if (disposed) return;
      context = nextContext;
      cachedDerived = null;
      const nextWorkspaceId = normalizeOptionalId(context.workspaceId);
      if (nextWorkspaceId !== lastWorkspaceId) {
        lastWorkspaceId = nextWorkspaceId;
        lastMentionSearchKey = null;
        cancelPendingMentionSearch();
        patchState({
          workspaceMentionEntries: [],
          workspaceMentionLoading: false,
          knownWorkspacePaths: new Set<string>(),
        });
      }
      reconcilePendingQuickTaskOnContext();
      const view = currentView();
      reconcileSkillsEffect(view);
      reconcileMentionSearchEffect(view);
      hasSyncedOnce = true;
    },

    resolveWorkspaceCwd(workspaceIdOverride) {
      const target = workspaceIdOverride !== undefined ? workspaceIdOverride : context.workspaceId;
      return lookup.resolveWorkspaceCwd(target);
    },

    retryLoadSkills() {
      return executeLoadSkills(true);
    },

    syncCursor(cursorPos) {
      patchState({ cursorPos: normalizeCursorPosition(cursorPos) });
    },

    setComposing(active) {
      composing = active;
    },

    handleCompositionStart() {
      composing = true;
    },

    handleCompositionEnd(cursorPos) {
      composing = false;
      patchState({ cursorPos: normalizeCursorPosition(cursorPos) });
    },

    handleInputChange(nextText, nextCursor) {
      const clamped = clampCursor(nextCursor, nextText.length);
      const view = currentView();
      const currentPending = context.controlledPendingQuickTaskId !== undefined
        ? context.controlledPendingQuickTaskId
        : state.internalPendingQuickTaskId;
      const nextPending = reconcilePendingQuickTask(
        currentPending,
        nextText,
        context.activePreset,
        view.activeQuickTasks,
      );
      if (nextPending !== currentPending) {
        updatePendingQuickTaskId(nextPending);
      }
      const enabled = context.enabled !== false;
      const nextSlashMatch = !context.locked && enabled
        ? detectSlashQuery(nextText, clamped)
        : null;
      const nextMentionMatch = !context.locked && enabled
        ? detectMentionQuery(nextText, clamped)
        : null;
      const nextDismissedSlashStart =
        state.dismissedSlashStart !== null
        && nextSlashMatch !== null
        && nextSlashMatch.start === state.dismissedSlashStart
          ? state.dismissedSlashStart
          : null;
      const nextDismissedMentionStart =
        state.dismissedMentionStart !== null
        && nextMentionMatch !== null
        && nextMentionMatch.start === state.dismissedMentionStart
          ? state.dismissedMentionStart
          : null;
      const slashQueryEmptinessChanged =
        !nextSlashMatch
        || !view.slashMatch
        || nextSlashMatch.start !== view.slashMatch.start
        || (nextSlashMatch.query.length > 0) !== (view.slashMatch.query.length > 0);
      patchState({
        cursorPos: clamped,
        dismissedSlashStart: nextDismissedSlashStart,
        dismissedMentionStart: nextDismissedMentionStart,
        activeSkillIndex: 0,
        activeMentionIndex: 0,
        ...(slashQueryEmptinessChanged && state.globalExpandedOverride !== null
          ? { globalExpandedOverride: null }
          : {}),
      });
      return {
        nextText,
        nextCursor: clamped,
        nextPendingQuickTaskId: nextPending,
      };
    },

    setActiveSkillIndex(index) {
      const view = currentView();
      if (view.visibleSkillOptions.length === 0) return;
      const clamped = Math.max(0, Math.min(Math.floor(index), view.visibleSkillOptions.length - 1));
      patchState({ activeSkillIndex: clamped });
    },

    setActiveMentionIndex(index) {
      const view = currentView();
      if (view.visibleMentionOptions.length === 0) return;
      const clamped = Math.max(0, Math.min(Math.floor(index), view.visibleMentionOptions.length - 1));
      patchState({ activeMentionIndex: clamped });
    },

    toggleGlobalSkills() {
      const view = currentView();
      patchState({ globalExpandedOverride: !view.globalExpanded });
    },

    selectSlashSkill(skillOrName) {
      return selectSlashSkillInternal(skillOrName);
    },

    selectMentionOption(option) {
      return selectMentionOptionInternal(option);
    },

    insertTriggerChar(char, selectionStart) {
      const start = clampCursor(
        selectionStart !== undefined ? selectionStart : state.cursorPos,
        context.draftText.length,
      );
      const before = context.draftText.slice(0, start);
      const needsSpace = before.length > 0 && !/\s$/.test(before);
      const inserted = `${needsSpace ? ' ' : ''}${char}`;
      const nextText = `${before}${inserted}${context.draftText.slice(start)}`;
      const nextCursor = start + inserted.length;
      patchState({
        cursorPos: nextCursor,
        dismissedSlashStart: null,
        dismissedMentionStart: null,
        activeSkillIndex: 0,
        activeMentionIndex: 0,
      });
      return { nextText, nextCursor };
    },

    handleKeyDown(event) {
      if (isImeComposing(event, composing)) {
        return { action: 'none' };
      }

      const view = currentView();

      if (view.slashMenuOpen) {
        if (event.key === 'ArrowDown') {
          if (view.visibleSkillOptions.length > 0) {
            event.preventDefault();
            const nextIndex = (view.safeActiveSkillIndex + 1) % view.visibleSkillOptions.length;
            patchState({ activeSkillIndex: nextIndex });
            return { action: 'navigate-slash', index: nextIndex };
          }
          return { action: 'none' };
        }
        if (event.key === 'ArrowUp') {
          if (view.visibleSkillOptions.length > 0) {
            event.preventDefault();
            const nextIndex = (view.safeActiveSkillIndex - 1 + view.visibleSkillOptions.length)
              % view.visibleSkillOptions.length;
            patchState({ activeSkillIndex: nextIndex });
            return { action: 'navigate-slash', index: nextIndex };
          }
          return { action: 'none' };
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (view.slashMatch) {
            patchState({ dismissedSlashStart: view.slashMatch.start });
          }
          return { action: 'dismiss-slash' };
        }
        if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
          const activeSkill = view.safeActiveSkillIndex >= 0
            ? view.visibleSkillOptions[view.safeActiveSkillIndex]
            : undefined;
          if (
            event.key === 'Enter'
            && !event.shiftKey
            && activeSkill
            && !isSlashSkillUnready(activeSkill)
            && shouldSubmitExactSlashOnEnter({
              draftText: context.draftText,
              slashMatch: view.slashMatch,
              activeSkillName: activeSkill.name,
            })
          ) {
            if (view.slashMatch) {
              patchState({ dismissedSlashStart: view.slashMatch.start });
            }
            event.preventDefault();
            return { action: 'submit' };
          }
          if (activeSkill) {
            event.preventDefault();
            if (isSlashSkillUnready(activeSkill)) {
              return { action: 'blocked-unready-skill', skill: activeSkill };
            }
            const applied = selectSlashSkillInternal(activeSkill);
            if (applied) {
              return {
                action: 'select-slash',
                skill: activeSkill,
                nextText: applied.nextText,
                nextCursor: applied.nextCursor,
              };
            }
            return { action: 'none' };
          }
          if (event.key === 'Tab') {
            event.preventDefault();
            return { action: 'block-tab' };
          }
        }
      }

      if (view.mentionMenuOpen) {
        if (event.key === 'ArrowDown') {
          if (view.visibleMentionOptions.length > 0) {
            event.preventDefault();
            const nextIndex = (view.safeActiveMentionIndex + 1) % view.visibleMentionOptions.length;
            patchState({ activeMentionIndex: nextIndex });
            return { action: 'navigate-mention', index: nextIndex };
          }
          return { action: 'none' };
        }
        if (event.key === 'ArrowUp') {
          if (view.visibleMentionOptions.length > 0) {
            event.preventDefault();
            const nextIndex = (view.safeActiveMentionIndex - 1 + view.visibleMentionOptions.length)
              % view.visibleMentionOptions.length;
            patchState({ activeMentionIndex: nextIndex });
            return { action: 'navigate-mention', index: nextIndex };
          }
          return { action: 'none' };
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (view.mentionMatch) {
            patchState({ dismissedMentionStart: view.mentionMatch.start });
          }
          return { action: 'dismiss-mention' };
        }
        if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
          const activeOption = view.safeActiveMentionIndex >= 0
            ? view.visibleMentionOptions[view.safeActiveMentionIndex]
            : undefined;
          if (activeOption) {
            event.preventDefault();
            const applied = selectMentionOptionInternal(activeOption);
            if (applied) {
              return {
                action: 'select-mention',
                option: activeOption,
                nextText: applied.nextText,
                nextCursor: applied.nextCursor,
              };
            }
            return { action: 'none' };
          }
          if (event.key === 'Tab') {
            event.preventDefault();
            return { action: 'block-tab' };
          }
        }
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        return { action: 'submit' };
      }

      return { action: 'none' };
    },

    setPendingQuickTaskId(nextId) {
      updatePendingQuickTaskId(nextId);
    },

    selectQuickTask(task) {
      updatePendingQuickTaskId(task.id);
      const nextCursor = task.displayPrompt.length;
      patchState({
        cursorPos: nextCursor,
        dismissedSlashStart: null,
        dismissedMentionStart: null,
        activeSkillIndex: 0,
        activeMentionIndex: 0,
      });
      return {
        nextText: task.displayPrompt,
        nextCursor,
        quickTaskId: task.id,
      };
    },

    setManualRedactionGate(enabled) {
      patchState({ manualRedactionGate: Boolean(enabled) });
    },

    toggleManualRedactionGate() {
      patchState({ manualRedactionGate: !state.manualRedactionGate });
    },

    validateSlashInvocation(draftTextOverride) {
      return slashSkillInvocationError(draftTextOverride ?? context.draftText);
    },

    evaluateRedactionForSubmit(draftTextOverride) {
      const view = currentView();
      return resolveComposerRedactionRequirement({
        manualRedactionGate: state.manualRedactionGate,
        pendingQuickTaskId: view.pendingQuickTaskId,
        draftText: draftTextOverride ?? context.draftText,
        activePreset: context.activePreset,
        activeQuickTasks: view.activeQuickTasks,
      });
    },

    recoverRedactionAfterError(input) {
      const view = currentView();
      const recovered = recoverComposerRedactionAfterError({
        currentDraft: input.currentDraft,
        restoreDraftOnError: input.restoreDraftOnError,
        currentPendingQuickTaskId: input.currentPendingQuickTaskId !== undefined
          ? input.currentPendingQuickTaskId
          : view.pendingQuickTaskId,
        submittedQuickTaskId: input.submittedQuickTaskId,
        currentManualRedactionGate: state.manualRedactionGate,
        redactionGateRequired: input.redactionGateRequired,
      });
      if (recovered.manualRedactionGate && !state.manualRedactionGate) {
        patchState({ manualRedactionGate: true });
      }
      if (recovered.pendingQuickTaskId && recovered.pendingQuickTaskId !== view.pendingQuickTaskId) {
        updatePendingQuickTaskId(recovered.pendingQuickTaskId);
      }
      return recovered;
    },

    resetTransientAfterSubmit() {
      patchState({
        cursorPos: 0,
        dismissedSlashStart: null,
        dismissedMentionStart: null,
        activeSkillIndex: 0,
        activeMentionIndex: 0,
        globalExpandedOverride: null,
      });
    },

    pauseEffects() {
      skillsRequestSeq += 1;
      cancelPendingMentionSearch();
      lastSkillsEnabled = false;
      lastMentionSearchKey = null;
    },

    dispose() {
      disposed = true;
      skillsRequestSeq += 1;
      cancelPendingMentionSearch();
      listeners.clear();
    },
  };
}
