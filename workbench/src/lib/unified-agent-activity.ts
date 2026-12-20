/**
 * Unified Agent Activity Projection (ADR-0026; Q8=A).
 *
 * Merges Canvas Mode executions (`useCanvasExecutions`) and headless Session Mode
 * turns (`sessionTurnRegistry`) into a single ordered activity model for the
 * top-level workbench header pill and direct target jump.
 *
 * Ordering rule:
 * - Pending Runtime Host Approvals / answerable interactions ALWAYS come before
 *   running turns, ordered earliest first (`createdAt` ascending, deterministic `id` tie-break).
 * - Jumping to a Session Mode target switches `route` to `'session'`, selects the
 *   session, and synchronizes Workspace Scope to `originWorkspaceId` via
 *   `enterSessionMode` without altering any canvas's Canvas Workspace Binding (ADR-0025).
 */
import { useMemo } from 'react';
import { useCanvasExecutions, type CanvasExecutionView } from './canvas-turn/index.ts';
import {
  cuaActivityStore,
  useCuaActivitySnapshot,
  type CuaActivitySnapshot,
  type CuaActivityStore,
} from './cua-activity-slice.ts';
import { emitOpenDrawer } from './host-environment-port.ts';
import { sessionLabel } from './session-label.ts';
import {
  sessionTurnRegistry,
  useSessionTurnActivities,
  type SessionTurnActivityEntry,
  type SessionTurnRegistry,
} from './session-turn-registry.ts';
import type { WorkbenchLocale } from './settings.ts';
import { useWorkbench } from '../store.ts';

export type UnifiedActivityKind = 'canvas' | 'session' | 'cua';
export type UnifiedActivityStatus = 'attention' | 'running';

const CUA_TOOL_NAME_RE = /^(?:cua|cua_run_code|computer_use|cua-app-access|cua-system-input)$/i;

export interface UnifiedCanvasActivityItem {
  readonly kind: 'canvas';
  readonly id: string;
  readonly status: UnifiedActivityStatus;
  readonly createdAt: number;
  readonly projectId: string;
  readonly nodeId: string;
  readonly sessionId: string | null;
  readonly toolName: string | null;
  readonly label: string;
}

export interface UnifiedSessionActivityItem {
  readonly kind: 'session';
  readonly id: string;
  readonly status: UnifiedActivityStatus;
  readonly createdAt: number;
  readonly sessionKey: string;
  readonly sessionId: string | null;
  readonly originWorkspaceId: string | null;
  readonly approvalCount: number;
  readonly toolName: string | null;
  readonly label: string;
}

export interface UnifiedCuaActivityItem {
  readonly kind: 'cua';
  readonly id: string;
  readonly status: UnifiedActivityStatus;
  readonly createdAt: number;
  readonly sessionId: string;
  readonly originWorkspaceId: string | null;
  readonly appId: string | null;
  readonly appName: string;
  readonly approvalType: 'cua-app-access' | 'cua-system-input' | 'cua-approval' | null;
  readonly toolName: string | null;
  readonly label: string;
}

export type UnifiedActivityItem =
  | UnifiedCanvasActivityItem
  | UnifiedSessionActivityItem
  | UnifiedCuaActivityItem;

export type UnifiedCuaActivityInput = Pick<
  CuaActivitySnapshot,
  'activeApps' | 'pendingApprovals'
>;

export interface UnifiedAgentActivitySnapshot {
  readonly attentionCount: number;
  readonly runningCount: number;
  readonly totalCount: number;
  readonly cuaActiveAppCount: number;
  readonly cuaPendingApprovalCount: number;
  readonly items: readonly UnifiedActivityItem[];
  readonly attentionItems: readonly UnifiedActivityItem[];
  readonly runningItems: readonly UnifiedActivityItem[];
  readonly canvasItems: readonly UnifiedCanvasActivityItem[];
  readonly sessionItems: readonly UnifiedSessionActivityItem[];
  readonly cuaItems: readonly UnifiedCuaActivityItem[];
  readonly firstTarget: UnifiedActivityItem | null;
}

export interface UnifiedActivityNavigationDeps {
  getWorkbenchState?: () => Pick<
    ReturnType<typeof useWorkbench.getState>,
    'projectId' | 'switchProject' | 'setRoute' | 'focusNode' | 'enterSessionMode'
  >;
  openExecutionDrawer?: (nodeId: string) => void;
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function shortNodeTag(nodeId: string): string {
  return nodeId.length > 12 ? `${nodeId.slice(0, 12)}…` : nodeId;
}

export function projectUnifiedAgentActivity(
  executionViews: Readonly<Record<string, CanvasExecutionView>>,
  sessionActivities: readonly SessionTurnActivityEntry[],
  locale: WorkbenchLocale = 'zh',
  cuaInput?: UnifiedCuaActivityInput | null,
): UnifiedAgentActivitySnapshot {
  const items: UnifiedActivityItem[] = [];
  const cuaPendingBySession = new Map<string, UnifiedCuaActivityInput['pendingApprovals'][number]>();
  for (const pending of cuaInput?.pendingApprovals ?? []) {
    if (pending && typeof pending.sessionId === 'string' && pending.sessionId.trim()) {
      cuaPendingBySession.set(pending.sessionId.trim(), pending);
    }
  }

  const sessionMetaById = new Map<string, SessionTurnActivityEntry>();
  for (const entry of sessionActivities) {
    if (entry.sessionId) {
      sessionMetaById.set(entry.sessionId, entry);
    }
  }

  for (const view of Object.values(executionViews)) {
    if (!view || view.orphaned) continue;
    const hasAttention = Boolean(view.host?.interaction?.answerable);
    const isRunning = view.execution.observation === 'running'
      || view.execution.delivery === 'preparing'
      || view.execution.delivery === 'submitting'
      || Boolean(view.host?.running);
    if (!hasAttention && !isRunning) continue;

    const status: UnifiedActivityStatus = hasAttention ? 'attention' : 'running';
    const toolName = typeof view.host?.interaction?.toolName === 'string' && view.host.interaction.toolName.trim()
      ? view.host.interaction.toolName.trim()
      : null;
    const nodeTag = shortNodeTag(view.execution.nodeId);
    const label = locale === 'zh' ? `画布节点 ${nodeTag}` : `Canvas node ${nodeTag}`;

    items.push({
      kind: 'canvas',
      id: `canvas:${view.execution.projectId}:${view.execution.nodeId}`,
      status,
      createdAt: parseTimestampMs(view.execution.startedAt),
      projectId: view.execution.projectId,
      nodeId: view.execution.nodeId,
      sessionId: view.execution.sessionId ?? null,
      toolName,
      label,
    });
  }

  const promotedCuaSessionIds = new Set<string>();
  for (const entry of sessionActivities) {
    const sid = entry.sessionId?.trim() ?? '';
    const isCuaTool = typeof entry.toolName === 'string' && CUA_TOOL_NAME_RE.test(entry.toolName.trim());
    if (entry.status === 'attention' && sid && cuaPendingBySession.has(sid) && isCuaTool) {
      // Deduplicate: represented by the dedicated CUA approval item below with full app metadata.
      promotedCuaSessionIds.add(sid);
      continue;
    }

    const fallbackLabel = entry.sessionId
      ? sessionLabel({ id: entry.sessionId })
      : (locale === 'zh' ? '新对话' : 'New session');
    const label = entry.title?.trim() || fallbackLabel;

    items.push({
      kind: 'session',
      id: `session:${entry.sessionKey}`,
      status: entry.status,
      createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
      sessionKey: entry.sessionKey,
      sessionId: entry.sessionId,
      originWorkspaceId: entry.originWorkspaceId,
      approvalCount: entry.approvalCount,
      toolName: entry.toolName,
      label,
    });
  }

  for (const pending of cuaInput?.pendingApprovals ?? []) {
    if (!pending || typeof pending.sessionId !== 'string' || !pending.sessionId.trim()) continue;
    const sid = pending.sessionId.trim();
    const sessionMeta = sessionMetaById.get(sid);
    const appName = pending.appName?.trim()
      || (locale === 'zh' ? '外部桌面应用' : 'Desktop app');
    const label = locale === 'zh'
      ? `受控操控授权 · ${appName}`
      : `CUA approval · ${appName}`;
    items.push({
      kind: 'cua',
      id: `cua:approval:${pending.key}`,
      status: 'attention',
      createdAt: Number.isFinite(pending.createdAt) && pending.createdAt > 0
        ? pending.createdAt
        : (sessionMeta?.createdAt ?? 0),
      sessionId: sid,
      originWorkspaceId: pending.originWorkspaceId !== undefined
        ? pending.originWorkspaceId
        : (sessionMeta?.originWorkspaceId ?? null),
      appId: null,
      appName,
      approvalType: pending.approvalType,
      toolName: pending.toolName,
      label,
    });
  }

  for (const app of cuaInput?.activeApps ?? []) {
    if (!app || app.status !== 'running') continue;
    const sid = typeof app.sessionId === 'string' ? app.sessionId.trim() : '';
    const appId = typeof app.appId === 'string' ? app.appId.trim() : '';
    const appName = typeof app.appName === 'string' ? app.appName.trim() : '';
    if (!sid || !appId || !appName) continue;
    const sessionMeta = sessionMetaById.get(sid);
    items.push({
      kind: 'cua',
      id: `cua:app:${sid}:${appId}`,
      status: 'running',
      createdAt: Number.isFinite(app.lastUsedAt) ? app.lastUsedAt : 0,
      sessionId: sid,
      originWorkspaceId: app.originWorkspaceId !== undefined
        ? app.originWorkspaceId
        : (sessionMeta?.originWorkspaceId ?? null),
      appId,
      appName,
      approvalType: null,
      toolName: app.method ?? 'cua',
      label: locale === 'zh' ? `受控操控 · ${appName}` : `Controlling · ${appName}`,
    });
  }

  items.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'attention' ? -1 : 1;
    }
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }
    return a.id.localeCompare(b.id);
  });

  const attentionItems = items.filter((item) => item.status === 'attention');
  const runningItems = items.filter((item) => item.status === 'running');
  const canvasItems = items.filter((item): item is UnifiedCanvasActivityItem => item.kind === 'canvas');
  const sessionItems = items.filter((item): item is UnifiedSessionActivityItem => item.kind === 'session');
  const cuaItems = items.filter((item): item is UnifiedCuaActivityItem => item.kind === 'cua');
  const cuaActiveAppCount = cuaItems.filter((item) => item.status === 'running').length;
  const cuaPendingApprovalCount = cuaItems.filter((item) => item.status === 'attention').length;
  void promotedCuaSessionIds;

  return {
    attentionCount: attentionItems.length,
    runningCount: runningItems.length,
    totalCount: items.length,
    cuaActiveAppCount,
    cuaPendingApprovalCount,
    items,
    attentionItems,
    runningItems,
    canvasItems,
    sessionItems,
    cuaItems,
    firstTarget: items[0] ?? null,
  };
}

export function formatUnifiedActivityPillLabel(
  snapshot: Pick<UnifiedAgentActivitySnapshot, 'attentionCount' | 'runningCount'>,
  locale: WorkbenchLocale = 'zh',
): string {
  if (snapshot.attentionCount > 0) {
    if (locale === 'zh') {
      return `${snapshot.attentionCount} 项待你确认${snapshot.runningCount > 0 ? ` · ${snapshot.runningCount} 运行中` : ''}`;
    }
    return `${snapshot.attentionCount} awaiting approval${snapshot.runningCount > 0 ? ` · ${snapshot.runningCount} running` : ''}`;
  }
  if (snapshot.runningCount > 0) {
    if (locale === 'zh') {
      return `${snapshot.runningCount} 个 Agent 运行中`;
    }
    return `${snapshot.runningCount} agent${snapshot.runningCount === 1 ? '' : 's'} running`;
  }
  return '';
}

export async function navigateToUnifiedActivity(
  target: UnifiedActivityItem | null,
  deps?: UnifiedActivityNavigationDeps,
): Promise<boolean> {
  if (!target) return false;
  const getWb = deps?.getWorkbenchState ?? (() => useWorkbench.getState());
  const openDrawer = deps?.openExecutionDrawer
    ?? ((nodeId: string) => emitOpenDrawer({ nodeId, tab: 'execution' }));

  const wb = getWb();
  if (target.kind === 'canvas') {
    if (target.projectId !== wb.projectId) {
      await wb.switchProject(target.projectId);
    }
    wb.setRoute('canvas');
    wb.focusNode(target.nodeId);
    openDrawer(target.nodeId);
    return true;
  }

  // Session or CUA target: switch route to 'session', select the target session, and sync
  // Workspace Scope to originWorkspaceId WITHOUT altering any canvas's binding (ADR-0025).
  wb.enterSessionMode({
    sessionId: target.sessionId,
    ...(target.originWorkspaceId !== null
      ? { workspaceId: target.originWorkspaceId }
      : { explicitUnbound: true }),
  });
  return true;
}

export function useUnifiedAgentActivity(
  locale: WorkbenchLocale,
  registry: SessionTurnRegistry = sessionTurnRegistry,
  cuaStore: CuaActivityStore = cuaActivityStore,
): UnifiedAgentActivitySnapshot {
  const executionViews = useCanvasExecutions((state) => state.views);
  const sessionActivities = useSessionTurnActivities(registry);
  const cuaSnapshot = useCuaActivitySnapshot(cuaStore);
  return useMemo(
    () => projectUnifiedAgentActivity(executionViews, sessionActivities, locale, cuaSnapshot),
    [executionViews, sessionActivities, locale, cuaSnapshot],
  );
}
