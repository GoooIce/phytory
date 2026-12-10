/**
 * Thin React binding over `composer-interaction-engine.ts` and `useLocalRedactionGate.ts`
 * shared by Session Mode (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { useLocalRedactionGate } from '../components/useLocalRedactionGate.ts';
import type {
  CanvasMentionCandidate,
  MentionAutocompleteOption,
  WorkspaceMentionCandidate,
} from './canvas-mention-autocomplete.ts';
import {
  computeComposerAriaProps,
  createComposerInteractionEngine,
  deriveComposerView,
  type ComposerComboboxAriaAttributes,
  type ComposerContextInput,
  type ComposerDerivedView,
  type ComposerInteractionEngine,
  type ComposerLookupAdapter,
} from './composer-interaction-engine.ts';
import type { WorkbenchLocale } from './settings.ts';
import type { DomainModeSummary } from './domain-extensions.ts';
import type { DshSkillOption, WorkspaceTreeEntry } from './host-bridge.ts';
import type {
  ComposerRedactionRecoveryState,
  ComposerRedactionRequirement,
  ConfirmedLocalRedactionSubmission,
  OpenPendingLocalRedactionInput,
  PendingLocalRedactionPreview,
} from './local-redaction-policy.ts';

export interface UseDualModeComposerOptions {
  draftText: string;
  onDraftTextChange: (nextText: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  enabled?: boolean;
  locked: boolean;
  workspaceId?: string | null;
  sessionId?: string | null;
  activePreset: string;
  domainModes: readonly DomainModeSummary[];
  domainExtensionsVersion?: unknown;
  getExtraMentionItems?: (query: string) => readonly CanvasMentionCandidate[];
  buildWorkspaceMentions?: (entries: readonly WorkspaceTreeEntry[]) => WorkspaceMentionCandidate[];
  controlledPendingQuickTaskId?: string | null;
  onPendingQuickTaskIdChange?: (nextId: string | null) => void;
  onSelectMentionOption?: (option: MentionAutocompleteOption) => void;
  focusPreventScroll?: boolean;
  includeCatalogDefaults?: boolean;
  locale?: WorkbenchLocale;
  lookup?: ComposerLookupAdapter;
  debounceMs?: number;
  workspaceSearchLimit?: number;
}

export interface DualModeComposerRedactionHandle<TRedactionMeta> {
  readonly manualRedactionGate: boolean;
  readonly enabled: boolean;
  readonly autoArmed: boolean;
  readonly pending: PendingLocalRedactionPreview<TRedactionMeta> | null;
  setManualRedactionGate(enabled: boolean): void;
  toggle(): void;
  open(input: OpenPendingLocalRedactionInput<TRedactionMeta>): void;
  addExtraTerm(term: string): void;
  removeExtraTerm(term: string): void;
  confirm(options?: { displaySourceText?: string }): ConfirmedLocalRedactionSubmission<TRedactionMeta> | null;
  cancel(): void;
  clear(): void;
  evaluateRequirement(draftTextOverride?: string): ComposerRedactionRequirement;
  recoverAfterError(input: {
    currentDraft: string;
    restoreDraftOnError: string;
    submittedQuickTaskId: string | null;
    redactionGateRequired: boolean;
    currentPendingQuickTaskId?: string | null;
  }): ComposerRedactionRecoveryState;
}

export interface DualModeComposerHandle<TRedactionMeta = unknown> {
  readonly engine: ComposerInteractionEngine;
  readonly view: ComposerDerivedView;
  readonly slashMenuId: string;
  readonly mentionMenuId: string;
  readonly comboboxAria: ComposerComboboxAriaAttributes;
  readonly textareaHandlers: {
    readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
    readonly onFocus: () => void;
    readonly onClick: () => void;
    readonly onSelect: () => void;
    readonly onKeyUp: () => void;
    readonly onCompositionStart: () => void;
    readonly onCompositionEnd: (event: CompositionEvent<HTMLTextAreaElement>) => void;
  };
  handleTextareaKeyDown(
    event: KeyboardEvent<HTMLTextAreaElement>,
    onSubmit: () => void | Promise<void>,
  ): void;
  syncCursor(cursorPos: number): void;
  syncCursorFromTextarea(): void;
  restoreFocusAndCaret(cursorPos: number): void;
  selectSlashSkill(skillOrName: string | DshSkillOption): void;
  selectMentionOption(option: MentionAutocompleteOption): void;
  hoverSlashSkill(index: number): void;
  hoverMentionOption(index: number): void;
  toggleGlobalSkills(): void;
  retryLoadSkills(): void;
  insertTriggerChar(char: '/' | '@'): void;
  pickQuickTask(task: DomainQuickTaskDef): void;
  setPendingQuickTaskId(nextId: string | null): void;
  resolveWorkspaceCwd(workspaceIdOverride?: string | null): string | null;
  validateSlashInvocation(draftTextOverride?: string): string | null;
  resetTransientAfterSubmit(): void;
  readonly redaction: DualModeComposerRedactionHandle<TRedactionMeta>;
}

export function useDualModeComposer<TRedactionMeta = unknown>(
  options: UseDualModeComposerOptions,
): DualModeComposerHandle<TRedactionMeta> {
  const {
    draftText,
    onDraftTextChange,
    textareaRef,
    enabled = true,
    locked,
    workspaceId,
    sessionId,
    activePreset,
    domainModes,
    domainExtensionsVersion,
    getExtraMentionItems,
    buildWorkspaceMentions,
    controlledPendingQuickTaskId,
    onPendingQuickTaskIdChange,
    onSelectMentionOption,
    focusPreventScroll = true,
    includeCatalogDefaults = true,
    locale,
    lookup,
    debounceMs,
    workspaceSearchLimit,
  } = options;

  const slashMenuId = useId();
  const mentionMenuId = useId();

  const currentContext = useMemo<ComposerContextInput>(
    () => ({
      draftText,
      enabled,
      locked,
      workspaceId,
      sessionId,
      activePreset,
      domainModes,
      domainExtensionsVersion,
      getExtraMentionItems,
      buildWorkspaceMentions,
      controlledPendingQuickTaskId,
      onPendingQuickTaskIdChange,
      includeCatalogDefaults,
      locale,
    }),
    [
      draftText,
      enabled,
      locked,
      workspaceId,
      sessionId,
      activePreset,
      domainModes,
      domainExtensionsVersion,
      getExtraMentionItems,
      buildWorkspaceMentions,
      controlledPendingQuickTaskId,
      onPendingQuickTaskIdChange,
      includeCatalogDefaults,
      locale,
    ],
  );

  const [engine] = useState<ComposerInteractionEngine>(() => createComposerInteractionEngine({
    initialContext: currentContext,
    lookup,
    debounceMs,
    workspaceSearchLimit,
  }));

  const stateSnapshot = useSyncExternalStore(
    engine.subscribe,
    engine.getStateSnapshot,
    engine.getStateSnapshot,
  );

  // Sync context & trigger reactive skills/mention/quick-task effects on client commit
  useEffect(() => {
    engine.syncContext(currentContext);
  }, [engine, currentContext, stateSnapshot]);

  // Cancel timers and invalidate in-flight async requests without bricking React 19 StrictMode remounts
  useEffect(() => () => {
    engine.pauseEffects();
  }, [engine]);

  const view = useMemo(
    () => deriveComposerView(currentContext, stateSnapshot),
    [currentContext, stateSnapshot],
  );

  const comboboxAria = useMemo(
    () => computeComposerAriaProps({ slashMenuId, mentionMenuId, view }),
    [slashMenuId, mentionMenuId, view],
  );

  const focusTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el || el.disabled) return;
    if (focusPreventScroll) {
      el.focus({ preventScroll: true });
    } else {
      el.focus();
    }
  }, [textareaRef, focusPreventScroll]);

  const restoreFocusAndCaret = useCallback((cursorPos: number) => {
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || el.disabled) return;
      if (focusPreventScroll) {
        el.focus({ preventScroll: true });
      } else {
        el.focus();
      }
      if (typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(cursorPos, cursorPos);
      }
    });
  }, [textareaRef, focusPreventScroll]);

  const redactionGateUi = useLocalRedactionGate<TRedactionMeta>({
    onAfterCancel: focusTextarea,
  });

  const syncEngineInputs = useCallback(() => {
    engine.setContextInputs(currentContext);
  }, [engine, currentContext]);

  const syncCursor = useCallback((cursorPos: number) => {
    syncEngineInputs();
    engine.syncCursor(cursorPos);
  }, [engine, syncEngineInputs]);

  const syncCursorFromTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    syncEngineInputs();
    engine.syncCursor(el.selectionStart ?? el.value.length);
  }, [engine, syncEngineInputs, textareaRef]);

  const selectSlashSkill = useCallback((skillOrName: string | DshSkillOption) => {
    syncEngineInputs();
    const applied = engine.selectSlashSkill(skillOrName);
    if (!applied) return;
    onDraftTextChange(applied.nextText);
    restoreFocusAndCaret(applied.nextCursor);
  }, [engine, syncEngineInputs, onDraftTextChange, restoreFocusAndCaret]);

  const selectMentionOption = useCallback((option: MentionAutocompleteOption) => {
    syncEngineInputs();
    const applied = engine.selectMentionOption(option);
    if (!applied) return;
    onDraftTextChange(applied.nextText);
    onSelectMentionOption?.(option);
    restoreFocusAndCaret(applied.nextCursor);
  }, [engine, syncEngineInputs, onDraftTextChange, onSelectMentionOption, restoreFocusAndCaret]);

  const hoverSlashSkill = useCallback((index: number) => {
    syncEngineInputs();
    engine.setActiveSkillIndex(index);
  }, [engine, syncEngineInputs]);

  const hoverMentionOption = useCallback((index: number) => {
    syncEngineInputs();
    engine.setActiveMentionIndex(index);
  }, [engine, syncEngineInputs]);

  const toggleGlobalSkills = useCallback(() => {
    engine.toggleGlobalSkills();
  }, [engine]);

  const retryLoadSkills = useCallback(() => {
    syncEngineInputs();
    void engine.retryLoadSkills();
  }, [engine, syncEngineInputs]);

  const insertTriggerChar = useCallback((char: '/' | '@') => {
    if (currentContext.locked) return;
    syncEngineInputs();
    const el = textareaRef.current;
    const selectionStart = el ? (el.selectionStart ?? el.value.length) : undefined;
    const applied = engine.insertTriggerChar(char, selectionStart);
    onDraftTextChange(applied.nextText);
    restoreFocusAndCaret(applied.nextCursor);
  }, [engine, currentContext.locked, syncEngineInputs, textareaRef, onDraftTextChange, restoreFocusAndCaret]);

  const pickQuickTask = useCallback((task: DomainQuickTaskDef) => {
    if (currentContext.locked) return;
    syncEngineInputs();
    const applied = engine.selectQuickTask(task);
    onDraftTextChange(applied.nextText);
    restoreFocusAndCaret(applied.nextCursor);
  }, [engine, currentContext.locked, syncEngineInputs, onDraftTextChange, restoreFocusAndCaret]);

  const setPendingQuickTaskId = useCallback((nextId: string | null) => {
    syncEngineInputs();
    engine.setPendingQuickTaskId(nextId);
  }, [engine, syncEngineInputs]);

  const resolveWorkspaceCwd = useCallback((workspaceIdOverride?: string | null) => {
    syncEngineInputs();
    return engine.resolveWorkspaceCwd(workspaceIdOverride);
  }, [engine, syncEngineInputs]);

  const validateSlashInvocation = useCallback((draftTextOverride?: string) => {
    syncEngineInputs();
    return engine.validateSlashInvocation(draftTextOverride);
  }, [engine, syncEngineInputs]);

  const resetTransientAfterSubmit = useCallback(() => {
    engine.resetTransientAfterSubmit();
  }, [engine]);

  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    syncEngineInputs();
    const nextVal = event.currentTarget.value;
    const nextPos = event.currentTarget.selectionStart ?? nextVal.length;
    engine.handleInputChange(nextVal, nextPos);
    onDraftTextChange(nextVal);
  }, [engine, syncEngineInputs, onDraftTextChange]);

  const handleCompositionStart = useCallback(() => {
    engine.handleCompositionStart();
  }, [engine]);

  const handleCompositionEnd = useCallback((event: CompositionEvent<HTMLTextAreaElement>) => {
    syncEngineInputs();
    engine.handleCompositionEnd(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
  }, [engine, syncEngineInputs]);

  const handleTextareaKeyDown = useCallback((
    event: KeyboardEvent<HTMLTextAreaElement>,
    onSubmit: () => void | Promise<void>,
  ) => {
    syncEngineInputs();
    const outcome = engine.handleKeyDown(event);
    if (outcome.action === 'select-slash') {
      onDraftTextChange(outcome.nextText);
      restoreFocusAndCaret(outcome.nextCursor);
      return;
    }
    if (outcome.action === 'select-mention') {
      onDraftTextChange(outcome.nextText);
      onSelectMentionOption?.(outcome.option);
      restoreFocusAndCaret(outcome.nextCursor);
      return;
    }
    if (outcome.action === 'submit') {
      void onSubmit();
    }
  }, [engine, syncEngineInputs, onDraftTextChange, onSelectMentionOption, restoreFocusAndCaret]);

  const evaluateRequirement = useCallback((draftTextOverride?: string) => {
    syncEngineInputs();
    return engine.evaluateRedactionForSubmit(draftTextOverride);
  }, [engine, syncEngineInputs]);

  const recoverAfterError = useCallback((input: {
    currentDraft: string;
    restoreDraftOnError: string;
    submittedQuickTaskId: string | null;
    redactionGateRequired: boolean;
    currentPendingQuickTaskId?: string | null;
  }) => {
    // Do NOT call syncEngineInputs() here: post-await error recovery runs from a send-time closure,
    // while `engine` already holds the latest committed context synced by useEffect.
    return engine.recoverRedactionAfterError(input);
  }, [engine]);

  const setManualRedactionGate = useCallback((nextEnabled: boolean) => {
    engine.setManualRedactionGate(nextEnabled);
  }, [engine]);

  const toggleManualRedactionGate = useCallback(() => {
    engine.toggleManualRedactionGate();
  }, [engine]);

  const textareaHandlers = useMemo(() => ({
    onChange: handleChange,
    onFocus: syncCursorFromTextarea,
    onClick: syncCursorFromTextarea,
    onSelect: syncCursorFromTextarea,
    onKeyUp: syncCursorFromTextarea,
    onCompositionStart: handleCompositionStart,
    onCompositionEnd: handleCompositionEnd,
  }), [
    handleChange,
    syncCursorFromTextarea,
    handleCompositionStart,
    handleCompositionEnd,
  ]);

  const redaction = useMemo<DualModeComposerRedactionHandle<TRedactionMeta>>(() => ({
    manualRedactionGate: view.manualRedactionGate,
    enabled: view.effectiveRedactionGate,
    autoArmed: view.quickTaskRequiresRedaction,
    pending: redactionGateUi.pending,
    setManualRedactionGate,
    toggle: toggleManualRedactionGate,
    open: redactionGateUi.open,
    addExtraTerm: redactionGateUi.addExtraTerm,
    removeExtraTerm: redactionGateUi.removeExtraTerm,
    confirm: redactionGateUi.confirm,
    cancel: redactionGateUi.cancel,
    clear: redactionGateUi.clear,
    evaluateRequirement,
    recoverAfterError,
  }), [
    view.manualRedactionGate,
    view.effectiveRedactionGate,
    view.quickTaskRequiresRedaction,
    redactionGateUi,
    setManualRedactionGate,
    toggleManualRedactionGate,
    evaluateRequirement,
    recoverAfterError,
  ]);

  return {
    engine,
    view,
    slashMenuId,
    mentionMenuId,
    comboboxAria,
    textareaHandlers,
    handleTextareaKeyDown,
    syncCursor,
    syncCursorFromTextarea,
    restoreFocusAndCaret,
    selectSlashSkill,
    selectMentionOption,
    hoverSlashSkill,
    hoverMentionOption,
    toggleGlobalSkills,
    retryLoadSkills,
    insertTriggerChar,
    pickQuickTask,
    setPendingQuickTaskId,
    resolveWorkspaceCwd,
    validateSlashInvocation,
    resetTransientAfterSubmit,
    redaction,
  };
}
