/**
 * Stage-store-backed helpers, turn-end touch projection, and protocol re-exports
 * for Route B File-Backed Offline Generative Micro-App Artifacts (ADR-0034, Ticket #250 / #257).
 *
 * Guarantees:
 * - Zero standalone module-global mutable Maps: revision tracking, inspection cache, rollback,
 *   and `.phytory/views/<viewId>.json` persistence live inside `useSessionStageStore` + `WorkspaceReportsTransport`.
 * - Canonical `ReportStageCard` construction delegates exclusively to `@phytory/workbench-protocols`
 *   (`buildReportStageCardFromArtifact`).
 */
import {
  buildReportStageCardFromArtifact,
  extractArtifactTouchesFromPaths,
  extractGenerativeArtifactRefFromCard,
  extractGenerativeArtifactRefFromPayload,
  resolveArtifactScopeId,
  type BuildReportStageCardFromArtifactInput,
  type GenerativeArtifactCardRef,
  type GenerativeArtifactMetadata,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
  type UpsertGenerativeArtifactStageCardInput,
} from './session-stage-store.ts';
import {
  GENERATIVE_ARTIFACTS_HTTP_API_BASE,
  createHttpWorkspaceReportsTransport,
  type GenerativeArtifactFileEntry,
  type GenerativeArtifactInspection,
  type GenerativeArtifactRevisionEntry,
  type WorkspaceGenerativeArtifactInspectResult,
  type WorkspaceGenerativeArtifactRollbackResult,
  type WorkspaceGenerativeArtifactsListResult,
} from './workspace-reports-client.ts';

export {
  buildReportStageCardFromArtifact,
  extractGenerativeArtifactRefFromCard,
  extractGenerativeArtifactRefFromPayload,
  type BuildReportStageCardFromArtifactInput,
  type GenerativeArtifactCardRef,
  type GenerativeArtifactFileEntry,
  type GenerativeArtifactInspection,
  type GenerativeArtifactRevisionEntry,
};

export const GENERATIVE_ARTIFACTS_LIST_PATH = `${GENERATIVE_ARTIFACTS_HTTP_API_BASE}/list`;
export const GENERATIVE_ARTIFACTS_INSPECT_PATH = `${GENERATIVE_ARTIFACTS_HTTP_API_BASE}/inspect`;
export const GENERATIVE_ARTIFACTS_ROLLBACK_PATH = `${GENERATIVE_ARTIFACTS_HTTP_API_BASE}/rollback`;

export type RevisionListener = (revisionOrNonce: number) => void;

export function subscribeGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
  listener: RevisionListener,
  stageStore: Pick<SessionStageStoreApi, 'getState' | 'subscribe'> = useSessionStageStore,
): () => void {
  const key = `${scopeId}::${artifactId}`;
  let prevRev: number | undefined = stageStore.getState().artifactRevisionsByKey[key];
  return stageStore.subscribe((state) => {
    const nextRev = state.artifactRevisionsByKey[key];
    if (nextRev !== undefined && nextRev !== prevRev) {
      prevRev = nextRev;
      listener(nextRev);
    } else if (nextRev === undefined) {
      prevRev = undefined;
    }
  });
}

export function notifyGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
  revision?: number,
  stageStore: Pick<SessionStageStoreApi, 'getState'> = useSessionStageStore,
): number {
  return stageStore.getState().bumpArtifactRevision(scopeId, artifactId, revision);
}

export function getKnownGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
  stageStore: Pick<SessionStageStoreApi, 'getState'> = useSessionStageStore,
): number | undefined {
  return stageStore.getState().getArtifactRevision(scopeId, artifactId);
}

export async function fetchGenerativeArtifactInspection(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
    artifactId: string;
    includeSource?: boolean;
  },
  options?: {
    stageStore?: Pick<SessionStageStoreApi, 'getState'>;
    fetchImpl?: typeof fetch;
  },
): Promise<WorkspaceGenerativeArtifactInspectResult> {
  if (options?.fetchImpl) {
    const adHocTransport = createHttpWorkspaceReportsTransport({ fetchImpl: options.fetchImpl });
    return adHocTransport.inspectArtifact!(params);
  }
  const store = options?.stageStore ?? useSessionStageStore;
  return store.getState().inspectGenerativeArtifact(params);
}

export async function listGenerativeArtifacts(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
  },
  options?: {
    stageStore?: Pick<SessionStageStoreApi, 'getState'>;
    fetchImpl?: typeof fetch;
  },
): Promise<WorkspaceGenerativeArtifactsListResult> {
  if (options?.fetchImpl) {
    const adHocTransport = createHttpWorkspaceReportsTransport({ fetchImpl: options.fetchImpl });
    return adHocTransport.listArtifacts!(params);
  }
  const store = options?.stageStore ?? useSessionStageStore;
  return store.getState().listGenerativeArtifacts(params);
}

export async function rollbackGenerativeArtifact(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
    artifactId: string;
    targetRevision?: number;
  },
  options?: {
    stageStore?: Pick<SessionStageStoreApi, 'getState'>;
    fetchImpl?: typeof fetch;
  },
): Promise<WorkspaceGenerativeArtifactRollbackResult> {
  const store = options?.stageStore ?? useSessionStageStore;
  if (options?.fetchImpl) {
    const adHocTransport = createHttpWorkspaceReportsTransport({ fetchImpl: options.fetchImpl });
    const res = await adHocTransport.rollbackArtifact!(params);
    if (res.ok) {
      store.getState().bumpArtifactRevision(res.artifact.scopeId, res.artifact.artifactId, res.artifact.revision);
    }
    return res;
  }
  return store.getState().rollbackGenerativeArtifact(params);
}

export function isGenerativeArtifactStageCard(card: ReportStageCard | null | undefined): boolean {
  return extractGenerativeArtifactRefFromCard(card) !== null;
}

export interface MinimalStageStoreForArtifacts {
  getState: () => {
    getWorkspaceSlice: (workspaceId: string | null) => { cards: readonly ReportStageCard[] };
    upsertGenerativeArtifactCard?: (
      workspaceId: string | null,
      input: UpsertGenerativeArtifactStageCardInput,
    ) => {
      applied: boolean;
      reportId?: string;
      viewId?: string;
      card: ReportStageCard | null;
      fallbackNotice?: string;
    };
    bumpArtifactRevision?: (scopeId: string, artifactId: string, revision?: number) => number;
    getArtifactRevision?: (scopeId: string, artifactId: string) => number | undefined;
    applyStageAction: (
      workspaceId: string | null,
      rawAction: unknown,
      options?: {
        sessionId?: string | null;
        pinEmitted?: boolean;
        focusEmitted?: boolean;
      },
    ) => { applied: boolean; reportId?: string; fallbackNotice?: string };
  };
}

export function emitGenerativeArtifactToStage(params: {
  workspaceId: string | null;
  sessionId?: string | null;
  descriptor: Pick<GenerativeArtifactMetadata, 'artifactId'> & Partial<GenerativeArtifactMetadata>;
  revision?: number;
  stageStore: MinimalStageStoreForArtifacts;
  pin?: boolean;
  focus?: boolean;
}): { applied: boolean; reportId?: string; fallbackNotice?: string; card: ReportStageCard | null } {
  const scopeId = resolveArtifactScopeId({
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
  });
  const storeState = params.stageStore.getState();
  const knownRev = storeState.getArtifactRevision
    ? storeState.getArtifactRevision(scopeId, params.descriptor.artifactId)
    : getKnownGenerativeArtifactRevision(scopeId, params.descriptor.artifactId);
  const resolvedRev = params.revision ?? knownRev ?? 1;

  if (typeof storeState.upsertGenerativeArtifactCard === 'function') {
    return storeState.upsertGenerativeArtifactCard(params.workspaceId, {
      scopeId,
      sessionId: params.sessionId ?? null,
      artifactId: params.descriptor.artifactId,
      viewId: params.descriptor.viewId,
      title: params.descriptor.title,
      subtitle: params.descriptor.subtitle,
      description: params.descriptor.description,
      badge: params.descriptor.badge,
      entry: params.descriptor.entry,
      revision: resolvedRev,
      pin: params.pin === true,
      focus: params.focus === true,
    });
  }

  const card = buildReportStageCardFromArtifact({
    scopeId,
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
    artifactId: params.descriptor.artifactId,
    viewId: params.descriptor.viewId,
    title: params.descriptor.title,
    subtitle: params.descriptor.subtitle,
    description: params.descriptor.description,
    badge: params.descriptor.badge,
    entry: params.descriptor.entry,
    revision: resolvedRev,
    pinned: params.pin === true,
  });
  if (!card) {
    return { applied: false, fallbackNotice: 'Invalid generative artifact descriptor', card: null };
  }
  const res = storeState.applyStageAction(
    params.workspaceId,
    {
      action: 'emit_composed_report',
      id: card.id,
      ...(card.viewId ? { viewId: card.viewId } : {}),
      ...(card.span ? { span: card.span } : {}),
      title: card.title,
      badge: card.badge,
      ...(card.subtitle ? { subtitle: card.subtitle } : {}),
      blocks: card.blocks ?? [],
      ...(card.provenance ? { provenance: card.provenance } : {}),
    },
    {
      sessionId: params.sessionId ?? null,
      pinEmitted: params.pin === true,
      focusEmitted: params.focus === true,
    },
  );
  return { ...res, card };
}

/**
 * Extract candidate `.phytory/artifacts/<id>/<file>` paths from raw `dsh` session events
 * (covering native `write` / `edit` / `write_file` / `edit_file` tool arguments as well as read receipts).
 */
export function extractArtifactTouchPathsFromSessionEvents(
  rawEvents: readonly unknown[],
): string[] {
  const paths: string[] = [];
  const collectStrings = (val: unknown, depth = 0) => {
    if (depth > 5 || val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (val.includes('.phytory/artifacts/')) {
        paths.push(val);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) collectStrings(item, depth + 1);
      return;
    }
    if (typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      for (const key of ['path', 'file_path', 'filePath', 'Path', 'target_file', 'arguments', 'input', 'data', 'toolCall', 'call']) {
        if (Object.prototype.hasOwnProperty.call(rec, key)) {
          const child = rec[key];
          if (typeof child === 'string' && child.trim().startsWith('{') && child.includes('.phytory/artifacts/')) {
            try {
              collectStrings(JSON.parse(child), depth + 1);
              continue;
            } catch {
              /* fall through */
            }
          }
          collectStrings(child, depth + 1);
        }
      }
    }
  };

  for (const evt of rawEvents) {
    collectStrings(evt, 0);
  }
  return paths;
}

/**
 * Process tool read/write/edit file touches at the end of an Agent turn:
 *   1. Extracts `.phytory/artifacts/<artifactId>/<file>` touches (ignoring `.revisions/` and reserved dirs).
 *   2. Broadcasts a revision bump on `stageStore` so active iframes re-inspect & reload `?rev=N`.
 *   3. Upserts or updates the corresponding Workspace Report Stage artifact card in-place.
 */
export function syncTurnArtifactTouchesToStage(params: {
  workspaceId: string | null;
  sessionId?: string | null;
  paths: readonly (string | null | undefined)[];
  stageStore: MinimalStageStoreForArtifacts;
}): string[] {
  const cleanPaths = params.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  const touches = extractArtifactTouchesFromPaths(cleanPaths);
  if (touches.length === 0) return [];

  const scopeId = resolveArtifactScopeId({
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
  });
  const syncedIds: string[] = [];
  for (const touch of touches) {
    const effectiveScopeId = touch.scopeId ?? scopeId;
    const effectiveSessionId = touch.sessionId ?? params.sessionId ?? null;
    const effectiveWorkspaceId = touch.scopeId ? null : params.workspaceId;
    const storeState = params.stageStore.getState();
    const existingCards = storeState.getWorkspaceSlice(effectiveWorkspaceId).cards;
    const bumpedRev = typeof storeState.bumpArtifactRevision === 'function'
      ? storeState.bumpArtifactRevision(effectiveScopeId, touch.artifactId)
      : notifyGenerativeArtifactRevision(effectiveScopeId, touch.artifactId);
    const existingRef = existingCards
      .map((c) => ({ card: c, ref: extractGenerativeArtifactRefFromCard(c) }))
      .find((entry) => entry.ref?.artifactId === touch.artifactId);

    emitGenerativeArtifactToStage({
      workspaceId: effectiveWorkspaceId,
      sessionId: effectiveSessionId,
      descriptor: {
        artifactId: touch.artifactId,
        viewId: existingRef?.ref?.viewId ?? `artifact-${touch.artifactId}`,
        title: existingRef?.ref?.title ?? touch.artifactId,
        subtitle: existingRef?.ref?.subtitle,
        description: existingRef?.ref?.description,
        entry: existingRef?.ref?.entry ?? 'index.html',
      },
      revision: bumpedRev,
      stageStore: params.stageStore,
      pin: existingRef?.card.pinned === true,
      focus: false,
    });
    syncedIds.push(touch.artifactId);
  }
  return syncedIds;
}
