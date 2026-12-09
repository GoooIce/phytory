/**
 * Unified In-Process Local Redaction Gate Policy & Dispatch-Envelope Module
 * (ADR-0022, ADR-0024 C02, Ticket #197, CODING_STANDARDS.md).
 *
 * Single pure policy seam built directly on top of
 * `packages/workbench-protocols/src/local-redaction-gate.mjs` and shared by:
 *   - Dual-mode composers (`SessionChatPane.tsx`, `ResearchCanvasDraftInput.tsx`)
 *     and their thin React hook (`useLocalRedactionGate.ts`)
 *   - All five dispatch tracks (`canvas-turn/gates.ts`, `canvas-turn/dsh-track.ts`,
 *     `canvas-turn/structured-track.ts`, `canvas-turn/queue.ts`, and
 *     `host-turn-runtime.ts` observer + `/stream` fallback)
 *   - Queued draft immutability guards (`canvas-drafts.ts`)
 *
 * Pure in-process computation (zero React, zero Zustand, zero network/disk I/O).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  LocalRedactionGateError,
  assertRedactionGateConfirmed,
  evaluateLocalRedactionGate,
  type BlockedLocalAttachment,
  type LocalRedactionCategory,
  type LocalRedactionGateResult,
  type LocalRedactionMatch,
  type LocalRedactionWiredSource,
} from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import { getDomainModes, type DomainModeSummary } from './domain-extensions.ts';
import { reconcilePendingQuickTask } from './domain-mode-mounting.ts';
import { readReferenceSourceMetadata } from './materials/reference-lifecycle.ts';
import { collectWiredReferenceNodeIds } from './materials/reference-submission-gate.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export { LocalRedactionGateError };
export type {
  BlockedLocalAttachment,
  LocalRedactionCategory,
  LocalRedactionGateResult,
  LocalRedactionMatch,
  LocalRedactionWiredSource,
};

// ---------------------------------------------------------------------------
// Core Policy Types
// ---------------------------------------------------------------------------

/** Canonical per-turn Local Redaction Gate token threaded across dispatch tracks. */
export interface LocalRedactionGateToken {
  required: boolean;
  confirmed?: boolean;
  confirmedTextHash?: string;
  blockedSourceNodeIds?: readonly string[];
  extraTerms?: readonly string[];
  workspacePath?: string | null;
}

/** Lightweight persisted confirmation marker serialized onto `BranchSendIntent`. */
export interface PersistedQueuedRedactionGate {
  required: boolean;
  confirmed: boolean;
  /** Deterministic SHA-256 hex digest of the confirmed normalized draft text. */
  confirmedTextHash: string;
  blockedSourceNodeIds?: string[];
}

export interface ComposerRedactionToggleState {
  readonly activeQuickTask: DomainQuickTaskDef | null;
  readonly autoArmed: boolean;
  readonly enabled: boolean;
}

export interface ComposerRedactionRequirement {
  readonly activeQuickTaskId: string | null;
  readonly matchedQuickTask: DomainQuickTaskDef | null;
  readonly triggeredByQuickTask: boolean;
  readonly redactionRequired: boolean;
}

export interface OpenPendingLocalRedactionInput<TMeta = unknown> {
  sourceText: string;
  workspacePath?: string | null;
  wiredSources?: readonly LocalRedactionWiredSource[];
  triggeredByQuickTask: boolean;
  quickTaskTitle: string | null;
  extraTerms?: readonly string[];
  meta: TMeta;
}

export interface PendingLocalRedactionPreview<TMeta = unknown> {
  readonly sourceText: string;
  readonly workspacePath: string | null;
  readonly wiredSources?: readonly LocalRedactionWiredSource[];
  readonly triggeredByQuickTask: boolean;
  readonly quickTaskTitle: string | null;
  readonly extraTerms: readonly string[];
  readonly evaluation: LocalRedactionGateResult;
  readonly confirmedTextHash: string;
  readonly meta: TMeta;
}

export interface ConfirmedLocalRedactionSubmission<TMeta = unknown> {
  readonly redactedText: string;
  readonly redactedDisplayText: string;
  readonly gate: LocalRedactionGateToken;
  readonly evaluation: LocalRedactionGateResult;
  readonly meta: TMeta;
}

export interface ComposerRedactionRecoveryInput {
  currentDraft: string;
  restoreDraftOnError: string;
  currentPendingQuickTaskId: string | null;
  submittedQuickTaskId: string | null;
  currentManualRedactionGate: boolean;
  redactionGateRequired: boolean;
}

export interface ComposerRedactionRecoveryState {
  readonly draft: string;
  readonly pendingQuickTaskId: string | null;
  readonly manualRedactionGate: boolean;
}

export interface CanvasWiredRedactionContext {
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  sourceNodeIds: readonly string[];
  nodeId?: string;
}

export interface RedactionDispatchPreflightInput {
  agentPreset?: string | null;
  quickTaskId?: string | null;
  redactionGate?: LocalRedactionGateToken;
  rawText: string;
  /** Explicit caller attachments at dispatch entry (fail-closed if non-empty when gated). */
  attachments?: readonly unknown[];
  /** Optional Canvas topology for deterministic wired raw-media exclusion. */
  canvasContext?: CanvasWiredRedactionContext;
  domainModes?: readonly DomainModeSummary[];
}

export interface RedactionDispatchPreflightResult {
  readonly required: boolean;
  readonly blockedSourceNodeIds: readonly string[];
  readonly gate: LocalRedactionGateToken | undefined;
}

export interface SealRedactionDispatchEnvelopeInput<TAttachment = unknown> {
  agentPreset?: string | null;
  quickTaskId?: string | null;
  redactionGate?: LocalRedactionGateToken;
  promptText: string;
  displayQuestion?: string;
  /** Text checked against `redactionGate.confirmedTextHash` (defaults to `promptText`). */
  confirmedTextToVerify?: string;
  attachments?: readonly TAttachment[];
  /**
   * - `'reject'` (default): fail closed with `LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN`
   *   when explicit caller attachments are non-empty under an armed gate.
   * - `'strip'`: strip compiled canvas attachments to `[]` under an armed gate, then
   *   verify with `assertRedactionGateConfirmed`.
   */
  attachmentPolicy?: 'reject' | 'strip';
  domainModes?: readonly DomainModeSummary[];
}

export interface SealedRedactionDispatchEnvelope<TAttachment = unknown> {
  readonly redactionRequired: boolean;
  readonly promptText: string;
  readonly displayQuestion: string;
  readonly attachments: TAttachment[];
  /** Always `[]` when gated; `undefined` when ungated and caller omitted attachments. */
  readonly submitAttachments: TAttachment[] | undefined;
}

export interface PreparedQueuedRedactionGateResult {
  readonly required: boolean;
  readonly blockedSourceNodeIds: readonly string[];
  readonly confirmedTextHash?: string;
  readonly persistedGate?: PersistedQueuedRedactionGate;
  readonly inMemoryGate?: LocalRedactionGateToken;
}

export type QueuedRedactionDispatchVerification =
  | { readonly required: false; readonly valid: true }
  | { readonly required: true; readonly valid: false; readonly reason: 'unconfirmed' | 'hash-mismatch' }
  | {
      readonly required: true;
      readonly valid: true;
      readonly gate: LocalRedactionGateToken;
      readonly expectedHash: string;
    };

export const CONFIRMED_QUEUED_REDACTION_EDIT_LOCK_ERROR =
  '已确认脱敏的排队草稿在取消排队或发送前不可修改，请先取消排队再编辑';

const HASH_MISMATCH_ERROR_MESSAGE =
  '本地前置脱敏门禁已确认文本哈希不匹配，已 fail-closed 阻断发送，请重新预览并确认脱敏。';

// ---------------------------------------------------------------------------
// 1. Requirement Resolution (Domain Mode, Domain Quick Task, Manual Arming)
// ---------------------------------------------------------------------------

/**
 * Return true when the active Domain Mode preset's Domain Quick Task declares
 * `redactionGate: true` (ADR-0022).
 */
export function quickTaskRequiresRedactionGate(
  agentPreset: string | null | undefined,
  quickTaskId: string | null | undefined,
  domainModes: readonly DomainModeSummary[] = getDomainModes(),
): boolean {
  if (!agentPreset || !quickTaskId) return false;
  const cleanPreset = agentPreset.trim();
  const cleanTaskId = quickTaskId.trim();
  if (!cleanPreset || !cleanTaskId) return false;
  const mode = domainModes.find((item) => item.presetId === cleanPreset);
  if (!mode) return false;
  return mode.quickTasks.some((task) => task.id === cleanTaskId && task.redactionGate === true);
}

/**
 * Canonical requirement check shared across both composers and all five dispatch tracks.
 */
export function isRedactionGateRequired(input: {
  agentPreset?: string | null;
  quickTaskId?: string | null;
  redactionGate?: LocalRedactionGateToken | null;
  manualRedactionGate?: boolean;
  domainModes?: readonly DomainModeSummary[];
}): boolean {
  return Boolean(
    input.manualRedactionGate
    || input.redactionGate?.required
    || quickTaskRequiresRedactionGate(input.agentPreset, input.quickTaskId, input.domainModes),
  );
}

/**
 * Derive live composer toggle state (`enabled` / `autoArmed`) shared by both
 * Session Mode (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 */
export function resolveComposerRedactionToggleState(input: {
  manualRedactionGate: boolean;
  pendingQuickTaskId: string | null;
  activeQuickTasks: readonly DomainQuickTaskDef[];
}): ComposerRedactionToggleState {
  const activeQuickTask = input.pendingQuickTaskId
    ? input.activeQuickTasks.find((task) => task.id === input.pendingQuickTaskId) ?? null
    : null;
  const autoArmed = activeQuickTask?.redactionGate === true;
  return {
    activeQuickTask,
    autoArmed,
    enabled: input.manualRedactionGate || autoArmed,
  };
}

/**
 * Reconcile pending Domain Quick Task against current draft text & active preset,
 * returning the effective quick-task ID and whether the Local Redaction Gate must open.
 */
export function resolveComposerRedactionRequirement(input: {
  manualRedactionGate: boolean;
  pendingQuickTaskId: string | null;
  draftText: string;
  activePreset: string;
  activeQuickTasks: readonly DomainQuickTaskDef[];
}): ComposerRedactionRequirement {
  const activeQuickTaskId = reconcilePendingQuickTask(
    input.pendingQuickTaskId,
    input.draftText.trim(),
    input.activePreset,
    input.activeQuickTasks,
  );
  const matchedQuickTask = activeQuickTaskId
    ? input.activeQuickTasks.find((task) => task.id === activeQuickTaskId) ?? null
    : null;
  const triggeredByQuickTask = matchedQuickTask?.redactionGate === true;
  return {
    activeQuickTaskId,
    matchedQuickTask,
    triggeredByQuickTask,
    redactionRequired: input.manualRedactionGate || triggeredByQuickTask,
  };
}

// ---------------------------------------------------------------------------
// 2. TOCTOU Confirmed-Text Hashing & Queued Draft Immutability
// ---------------------------------------------------------------------------

/** Deterministic SHA-256 hex digest of normalized (trimmed) confirmed text. */
export function computeConfirmedRedactionTextHash(text: string): string {
  const bytes = sha256(new TextEncoder().encode(text.trim()));
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

export function verifyConfirmedRedactionTextHash(
  text: string,
  expectedHash: string | null | undefined,
): boolean {
  if (typeof expectedHash !== 'string' || !expectedHash.trim()) return false;
  return computeConfirmedRedactionTextHash(text) === expectedHash.trim();
}

export function assertQueuedRedactionTextUnchanged(
  text: string,
  expectedHash: string | null | undefined,
  errorMessage = HASH_MISMATCH_ERROR_MESSAGE,
): void {
  if (!expectedHash) return;
  if (!verifyConfirmedRedactionTextHash(text, expectedHash)) {
    throw new LocalRedactionGateError('LOCAL_REDACTION_GATE_UNCONFIRMED', errorMessage);
  }
}

type QueuedIntentShape = {
  state?: string;
  redactionGate?: Pick<PersistedQueuedRedactionGate, 'required' | 'confirmed'>;
};

type QueuedDraftOrIntentShape =
  | QueuedIntentShape
  | { branchSendIntent?: QueuedIntentShape }
  | null
  | undefined;

/**
 * True when a queued follow-up draft carries a confirmed Local Redaction Gate
 * and MUST remain non-editable until explicitly cancelled or dispatched
 * (`CODING_STANDARDS.md` Turn lifecycle parity).
 */
export function isConfirmedQueuedRedactionDraftLocked(
  draftOrIntent: QueuedDraftOrIntentShape,
): boolean {
  if (!draftOrIntent || typeof draftOrIntent !== 'object') return false;
  const intent: QueuedIntentShape | undefined = 'branchSendIntent' in draftOrIntent
    ? draftOrIntent.branchSendIntent
    : (draftOrIntent as QueuedIntentShape);
  return Boolean(
    intent?.state === 'waiting'
    && intent.redactionGate?.required === true
    && intent.redactionGate.confirmed === true,
  );
}

// ---------------------------------------------------------------------------
// 3. Pending Confirmation Preview State Machine & Error-Recovery Re-arming
// ---------------------------------------------------------------------------

function normalizeTermList(terms: readonly string[] | undefined): string[] {
  if (!Array.isArray(terms) || terms.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function openPendingLocalRedactionPreview<TMeta>(
  input: OpenPendingLocalRedactionInput<TMeta>,
): PendingLocalRedactionPreview<TMeta> {
  const extraTerms = normalizeTermList(input.extraTerms);
  const workspacePath = input.workspacePath ?? null;
  const evaluation = evaluateLocalRedactionGate({
    text: input.sourceText,
    workspacePath,
    ...(input.wiredSources ? { wiredSources: input.wiredSources } : {}),
    extraTerms,
  });
  return {
    sourceText: input.sourceText,
    workspacePath,
    ...(input.wiredSources ? { wiredSources: input.wiredSources } : {}),
    triggeredByQuickTask: input.triggeredByQuickTask,
    quickTaskTitle: input.quickTaskTitle,
    extraTerms,
    evaluation,
    confirmedTextHash: computeConfirmedRedactionTextHash(evaluation.redactedText),
    meta: input.meta,
  };
}

export function updatePendingLocalRedactionExtraTerms<TMeta>(
  prev: PendingLocalRedactionPreview<TMeta> | null,
  action: { type: 'add' | 'remove'; term: string },
): PendingLocalRedactionPreview<TMeta> | null {
  if (!prev) return prev;
  let nextTerms: string[];
  if (action.type === 'add') {
    const cleaned = action.term.trim();
    if (!cleaned) return prev;
    if (prev.extraTerms.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      return prev;
    }
    nextTerms = [...prev.extraTerms, cleaned];
  } else {
    nextTerms = prev.extraTerms.filter((item) => item !== action.term);
    if (nextTerms.length === prev.extraTerms.length) {
      return prev;
    }
  }
  const evaluation = evaluateLocalRedactionGate({
    text: prev.sourceText,
    workspacePath: prev.workspacePath,
    ...(prev.wiredSources ? { wiredSources: prev.wiredSources } : {}),
    extraTerms: nextTerms,
  });
  return {
    ...prev,
    extraTerms: nextTerms,
    evaluation,
    confirmedTextHash: computeConfirmedRedactionTextHash(evaluation.redactedText),
  };
}

/**
 * Seal a human-confirmed preview into redacted outgoing/display payloads and a
 * verified `LocalRedactionGateToken` with TOCTOU `confirmedTextHash`.
 */
export function confirmPendingLocalRedactionPreview<TMeta>(
  pending: PendingLocalRedactionPreview<TMeta>,
  options?: { displaySourceText?: string },
): ConfirmedLocalRedactionSubmission<TMeta> {
  const redactedText = pending.evaluation.redactedText;
  if (!redactedText.trim()) {
    throw new LocalRedactionGateError(
      'LOCAL_REDACTION_GATE_UNCONFIRMED',
      '脱敏后待发送文本为空，已阻断确认发送。',
    );
  }
  const redactedDisplayText = options?.displaySourceText !== undefined
    ? evaluateLocalRedactionGate({
      text: options.displaySourceText,
      workspacePath: pending.workspacePath,
      extraTerms: pending.extraTerms,
    }).redactedText
    : redactedText;
  const gate: LocalRedactionGateToken = {
    required: true,
    confirmed: true,
    confirmedTextHash: pending.confirmedTextHash,
    ...(pending.evaluation.blockedSourceNodeIds.length > 0
      ? { blockedSourceNodeIds: [...pending.evaluation.blockedSourceNodeIds] }
      : {}),
    ...(pending.extraTerms.length > 0 ? { extraTerms: [...pending.extraTerms] } : {}),
    ...(pending.workspacePath ? { workspacePath: pending.workspacePath } : {}),
  };
  return {
    redactedText,
    redactedDisplayText,
    gate,
    evaluation: pending.evaluation,
    meta: pending.meta,
  };
}

/**
 * Restore composer state after a failed or blocked turn dispatch (ADR-0022 &
 * CODING_STANDARDS.md). When a redaction-gated turn fails and restores raw draft
 * text, `manualRedactionGate` stays armed (`true`) and any active quick task ID
 * is restored without clobbering brand-new user typing.
 */
export function recoverComposerRedactionAfterError(
  input: ComposerRedactionRecoveryInput,
): ComposerRedactionRecoveryState {
  const preservedNewTyping = input.currentDraft.length > 0 && input.currentDraft !== input.restoreDraftOnError;
  return {
    draft: input.currentDraft || input.restoreDraftOnError,
    pendingQuickTaskId: preservedNewTyping
      ? input.currentPendingQuickTaskId
      : (input.currentPendingQuickTaskId ?? input.submittedQuickTaskId ?? null),
    manualRedactionGate: input.redactionGateRequired ? true : input.currentManualRedactionGate,
  };
}

// ---------------------------------------------------------------------------
// 4. Canvas Wired Reference Source Collection & Exclusion
// ---------------------------------------------------------------------------

/**
 * Collect wired Reference Source and Source Excerpt metadata participating in
 * a Canvas draft turn so the Local Redaction Gate can detect and block raw
 * media / binary nodes before prompt materialization (ADR-0022).
 */
export function collectCanvasWiredRedactionSources(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
  sourceNodeIds: readonly string[],
  requestId?: string,
): LocalRedactionWiredSource[] {
  const wiredIds = collectWiredReferenceNodeIds(nodes, sourceNodeIds, edges, requestId);
  const allIds = [...new Set([...sourceNodeIds, ...wiredIds])];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const sources: LocalRedactionWiredSource[] = [];

  for (const id of allIds) {
    const node = byId.get(id);
    if (!node || node.data.archived) continue;
    const excerptRaw = node.data.researchExcerpt;
    if (excerptRaw && typeof excerptRaw === 'object') {
      const excerpt = excerptRaw as Record<string, unknown>;
      const excerptKind = typeof excerpt.kind === 'string' ? excerpt.kind : undefined;
      const persistedPath = typeof excerpt.persistedPath === 'string' && excerpt.persistedPath.trim()
        ? excerpt.persistedPath.trim()
        : undefined;
      const filename = typeof excerpt.filename === 'string' && excerpt.filename.trim()
        ? excerpt.filename.trim()
        : undefined;
      sources.push({
        nodeId: node.id,
        title: node.data.question || filename || node.id,
        ...(filename ? { name: filename } : {}),
        ...(persistedPath ? { persistedPath } : {}),
        ...(excerptKind ? { excerptKind } : {}),
        kind: 'excerpt',
      });
      continue;
    }
    if (node.data.kind === 'file') {
      const meta = readReferenceSourceMetadata(node);
      sources.push({
        nodeId: node.id,
        title: meta.title,
        name: meta.title,
        ...(meta.workspacePath ? { workspacePath: meta.workspacePath } : {}),
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
        materialKind: meta.kind,
        kind: 'file',
      });
    }
  }
  return sources;
}

export function excludeBlockedCanvasSources<TEdge extends Pick<WorkbenchEdge, 'source' | 'target'>>(input: {
  sourceNodeIds: readonly string[];
  edges: readonly TEdge[];
  nodeId: string;
  blockedSourceNodeIds?: readonly string[];
}): {
  readonly sourceNodeIds: string[];
  readonly edges: TEdge[];
  readonly blockedSourceSet: ReadonlySet<string>;
} {
  const blockedSourceSet = new Set(input.blockedSourceNodeIds ?? []);
  if (blockedSourceSet.size === 0) {
    return {
      sourceNodeIds: [...input.sourceNodeIds],
      edges: [...input.edges],
      blockedSourceSet,
    };
  }
  return {
    sourceNodeIds: input.sourceNodeIds.filter((id) => !blockedSourceSet.has(id)),
    edges: input.edges.filter((edge) => !(edge.target === input.nodeId && blockedSourceSet.has(edge.source))),
    blockedSourceSet,
  };
}

function collectBlockedCanvasSourceIds(input: {
  rawText: string;
  redactionGate?: LocalRedactionGateToken;
  canvasContext?: CanvasWiredRedactionContext;
}): string[] {
  const existing = input.redactionGate?.blockedSourceNodeIds ?? [];
  if (!input.canvasContext) {
    return [...new Set(existing)];
  }
  const wiredSources = collectCanvasWiredRedactionSources(
    input.canvasContext.nodes,
    input.canvasContext.edges,
    input.canvasContext.sourceNodeIds,
    input.canvasContext.nodeId,
  );
  const detected = evaluateLocalRedactionGate({
    text: input.rawText,
    workspacePath: input.redactionGate?.workspacePath,
    wiredSources,
    extraTerms: input.redactionGate?.extraTerms,
  });
  return [...new Set([...existing, ...detected.blockedSourceNodeIds])];
}

// ---------------------------------------------------------------------------
// 5. Persisted Queued-Branch Redaction Gate Lifecycle
// ---------------------------------------------------------------------------

export function prepareQueuedRedactionGate(input: {
  agentPreset?: string | null;
  quickTaskId?: string | null;
  redactionGate?: LocalRedactionGateToken;
  draftText: string;
  canvasContext?: CanvasWiredRedactionContext;
  domainModes?: readonly DomainModeSummary[];
}): PreparedQueuedRedactionGateResult {
  const preflight = evaluateRedactionDispatchPreflight({
    agentPreset: input.agentPreset,
    quickTaskId: input.quickTaskId,
    redactionGate: input.redactionGate,
    rawText: input.draftText,
    attachments: [],
    canvasContext: input.canvasContext,
    domainModes: input.domainModes,
  });
  if (!preflight.required) {
    return { required: false, blockedSourceNodeIds: [] };
  }
  const confirmedTextHash = computeConfirmedRedactionTextHash(input.draftText);
  const blockedSourceNodeIds = [...preflight.blockedSourceNodeIds];
  const persistedGate: PersistedQueuedRedactionGate = {
    required: true,
    confirmed: true,
    confirmedTextHash,
    ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
  };
  const inMemoryGate: LocalRedactionGateToken = {
    required: true,
    confirmed: true,
    confirmedTextHash,
    ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
    ...(input.redactionGate?.extraTerms?.length ? { extraTerms: [...input.redactionGate.extraTerms] } : {}),
    ...(input.redactionGate?.workspacePath ? { workspacePath: input.redactionGate.workspacePath } : {}),
  };
  return {
    required: true,
    blockedSourceNodeIds,
    confirmedTextHash,
    persistedGate,
    inMemoryGate,
  };
}

export function restoreQueuedRedactionGate(
  persisted: PersistedQueuedRedactionGate | undefined,
  existingInMemory?: LocalRedactionGateToken,
): LocalRedactionGateToken | undefined {
  if (!persisted) return existingInMemory;
  const blockedSourceNodeIds = Array.from(
    new Set([
      ...(persisted.blockedSourceNodeIds ?? []),
      ...(existingInMemory?.blockedSourceNodeIds ?? []),
    ]),
  );
  return {
    required: persisted.required,
    confirmed: persisted.confirmed && existingInMemory?.confirmed !== false,
    confirmedTextHash: persisted.confirmedTextHash,
    ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
    ...(existingInMemory?.extraTerms?.length ? { extraTerms: [...existingInMemory.extraTerms] } : {}),
    ...(existingInMemory?.workspacePath ? { workspacePath: existingInMemory.workspacePath } : {}),
  };
}

export function verifyQueuedRedactionGateForDispatch(input: {
  persistedGate?: PersistedQueuedRedactionGate;
  inMemoryGate?: LocalRedactionGateToken;
  draftText: string;
  agentPreset?: string | null;
  quickTaskId?: string | null;
  domainModes?: readonly DomainModeSummary[];
}): QueuedRedactionDispatchVerification {
  const merged = restoreQueuedRedactionGate(input.persistedGate, input.inMemoryGate);
  const required = isRedactionGateRequired({
    agentPreset: input.agentPreset,
    quickTaskId: input.quickTaskId,
    redactionGate: merged,
    domainModes: input.domainModes,
  });
  if (!required) {
    return { required: false, valid: true };
  }
  if (!merged || merged.confirmed !== true || (input.persistedGate && input.persistedGate.confirmed !== true)) {
    return { required: true, valid: false, reason: 'unconfirmed' };
  }
  const expectedHash = input.persistedGate?.confirmedTextHash ?? merged.confirmedTextHash;
  if (!verifyConfirmedRedactionTextHash(input.draftText, expectedHash)) {
    return { required: true, valid: false, reason: 'hash-mismatch' };
  }
  return {
    required: true,
    valid: true,
    gate: {
      required: true,
      confirmed: true,
      confirmedTextHash: expectedHash!,
      ...(merged.blockedSourceNodeIds?.length ? { blockedSourceNodeIds: [...merged.blockedSourceNodeIds] } : {}),
      ...(merged.extraTerms?.length ? { extraTerms: [...merged.extraTerms] } : {}),
      ...(merged.workspacePath ? { workspacePath: merged.workspacePath } : {}),
    },
    expectedHash: expectedHash!,
  };
}

// ---------------------------------------------------------------------------
// 6. Fail-Closed Dispatch Preflight & Sealed Dispatch Envelope
// ---------------------------------------------------------------------------

/**
 * Fail-closed pre-preparation guard executed BEFORE Reference Source reconciliation,
 * session creation, Dynamic Skill Mounting, or host submission.
 */
export function evaluateRedactionDispatchPreflight(
  input: RedactionDispatchPreflightInput,
): RedactionDispatchPreflightResult {
  const required = isRedactionGateRequired({
    agentPreset: input.agentPreset,
    quickTaskId: input.quickTaskId,
    redactionGate: input.redactionGate,
    domainModes: input.domainModes,
  });
  if (!required) {
    return { required: false, blockedSourceNodeIds: [], gate: undefined };
  }
  assertRedactionGateConfirmed({
    required: true,
    confirmed: input.redactionGate?.confirmed === true,
    attachments: input.attachments ?? [],
  });
  if (input.redactionGate?.confirmedTextHash !== undefined) {
    assertQueuedRedactionTextUnchanged(input.rawText, input.redactionGate.confirmedTextHash);
  }
  const blockedSourceNodeIds = collectBlockedCanvasSourceIds({
    rawText: input.rawText,
    redactionGate: input.redactionGate,
    canvasContext: input.canvasContext,
  });
  const gate: LocalRedactionGateToken = {
    required: true,
    confirmed: true,
    ...(input.redactionGate?.confirmedTextHash ? { confirmedTextHash: input.redactionGate.confirmedTextHash } : {}),
    ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
    ...(input.redactionGate?.extraTerms?.length ? { extraTerms: [...input.redactionGate.extraTerms] } : {}),
    ...(input.redactionGate?.workspacePath ? { workspacePath: input.redactionGate.workspacePath } : {}),
  };
  return {
    required: true,
    blockedSourceNodeIds,
    gate,
  };
}

/**
 * Seal a single fail-closed dispatch envelope across all five execution tracks:
 * - Verifies confirmation (`assertRedactionGateConfirmed`),
 * - Enforces TOCTOU `confirmedTextHash` when present,
 * - Rejects explicit raw attachments (`attachmentPolicy: 'reject'`) or strips
 *   compiled canvas attachments to `[]` (`attachmentPolicy: 'strip'`),
 * - Performs final idempotent local scrubbing on both `promptText` and `displayQuestion`.
 */
export function sealLocalRedactionDispatchEnvelope<TAttachment = unknown>(
  input: SealRedactionDispatchEnvelopeInput<TAttachment>,
): SealedRedactionDispatchEnvelope<TAttachment> {
  const required = isRedactionGateRequired({
    agentPreset: input.agentPreset,
    quickTaskId: input.quickTaskId,
    redactionGate: input.redactionGate,
    domainModes: input.domainModes,
  });
  const rawDisplay = input.displayQuestion ?? input.promptText;
  if (!required) {
    const passAttachments = input.attachments ? [...input.attachments] : [];
    return {
      redactionRequired: false,
      promptText: input.promptText,
      displayQuestion: rawDisplay,
      attachments: passAttachments,
      submitAttachments: input.attachments ? [...input.attachments] : undefined,
    };
  }

  const finalAttachments: TAttachment[] = input.attachmentPolicy === 'strip'
    ? []
    : (input.attachments ? [...input.attachments] : []);

  assertRedactionGateConfirmed({
    required: true,
    confirmed: input.redactionGate?.confirmed === true,
    attachments: finalAttachments,
  });

  if (input.redactionGate?.confirmedTextHash !== undefined) {
    assertQueuedRedactionTextUnchanged(
      input.confirmedTextToVerify ?? input.promptText,
      input.redactionGate.confirmedTextHash,
    );
  }

  const scrubPrompt = evaluateLocalRedactionGate({
    text: input.promptText,
    workspacePath: input.redactionGate?.workspacePath,
    extraTerms: input.redactionGate?.extraTerms,
  }).redactedText;

  const scrubDisplay = rawDisplay === input.promptText
    ? scrubPrompt
    : evaluateLocalRedactionGate({
      text: rawDisplay,
      workspacePath: input.redactionGate?.workspacePath,
      extraTerms: input.redactionGate?.extraTerms,
    }).redactedText;

  return {
    redactionRequired: true,
    promptText: scrubPrompt,
    displayQuestion: scrubDisplay,
    attachments: [],
    submitAttachments: [],
  };
}
