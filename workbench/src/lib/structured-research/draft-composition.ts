import { getDomainResearchExample, resolveDomainLegacyEntityAlias } from '../domain-extensions.ts';
import { defaultMaterialsHost, searchEntities } from '../host-bridge.ts';
import { formatDshFileMention } from '../materials/mention.ts';
import { reconcileWorkspaceReferences } from '../materials/reference-lifecycle.ts';
import {
  formatExcerptProvenance,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from '../materials/reference-submission-gate.ts';
import {
  hydrateNodeSkeletonForSubmission,
  needsWorkspaceSkeletonHydration,
} from '../materials/skeleton-hydration.ts';
import type { WorkbenchNode } from '../model.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { readWorkspaceConvention } from '../workspace-conventions.ts';
import {
  CONDITION_NOTE,
  type GoalBuffer,
  type GoalBufferOwner,
  type PrepareResearchSubmissionOptions,
  type ResearchCondition,
  type ResearchDirection,
  type ResearchEntity,
  type ResearchEntryMode,
  type ResearchGoal,
  type ResearchMode,
  type ResearchSubmissionAttachment,
  type ResearchSubmissionSnapshot,
} from './types.ts';

export { formatExcerptProvenance, ReferenceSourceGateError };

// ---------------------------------------------------------------------------
// Question Composition & Entity Formatting
// ---------------------------------------------------------------------------

export function entityText(item: ResearchEntity): string {
  return item.label ? `${item.label}（${item.type}:${item.id}）` : `${item.type}:${item.id}`;
}

/** Pure question composition for the research start. The UI never fetches
 * evidence itself; this text is the whole contract with the agent. */
export function composeQuestion({
  mode,
  src,
  dst,
  condition,
  direction,
}: {
  mode: ResearchMode;
  src: ResearchEntity;
  dst?: ResearchEntity;
  condition: ResearchCondition;
  direction: ResearchDirection;
}): string {
  if (mode === 'pair') {
    return dst
      ? `请给出 ${entityText(src)} 与 ${entityText(dst)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的 evidence_bundle 三层证据；用 evidence_bundle 提交。`
      : '';
  }
  if (direction === 'out') {
    return `查询 ${entityText(src)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的出边关系（仅 source → 其他实体，使用 query_edges，最多 5 条）；请用 entity_relations 提交，并在 caveats 中说明这是仅出边查询，入边未查。`;
  }
  const directionInstruction = direction === 'in'
    ? '只报告指向该实体的入边，不要报告出边'
    : '报告入边和出边';
  return `使用 query_neighborhood 查询 ${entityText(src)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的 1 跳双向关系（${directionInstruction}），最多 10 条；请用 tool_result 提交原始工具结果，并在 narration 中说明查询方向、已查模态、total 与 limit。`;
}

// ---------------------------------------------------------------------------
// Legacy Domain Entity Identity Guards
// ---------------------------------------------------------------------------

/** Legacy domain alias guard delegated to registered domain extensions. */
export function researchIdentityIssues(composition: {
  mode: ResearchMode;
  src?: ResearchEntity;
  dst?: ResearchEntity;
}): string[] {
  const entities = composition.mode === 'pair' ? [composition.src, composition.dst] : [composition.src];
  return entities.flatMap((entity) => {
    const issue = resolveDomainLegacyEntityAlias(entity);
    return issue ? [issue] : [];
  });
}

function entityFromToken(token: string): ResearchEntity | undefined {
  const match = /^(.*?)（([^:（）]+):([^（）]+)）$/.exec(token);
  if (match) return { label: match[1], type: match[2], id: match[3] };
  const bare = /^([^:（）]+):([^（）]+)$/.exec(token);
  return bare ? { type: bare[1], id: bare[2] } : undefined;
}

/** Recognize only a complete app-generated question. History and free text
 * mentioning a retired example are readable and do not become dispatch rules. */
export function researchQuestionIdentityIssues(question: string): string[] {
  const text = question.trim();
  const pair = /^请给出 (.+) 与 (.+) 在 ([A-Za-z0-9_]+)（/.exec(text);
  const single = /^(?:查询 |使用 query_neighborhood 查询 )(.+) 在 ([A-Za-z0-9_]+)（/.exec(text);
  const src = entityFromToken(pair?.[1] ?? single?.[1] ?? '');
  if (!src) return [];
  const dst = pair ? entityFromToken(pair[2]) : undefined;
  const mode = pair ? 'pair' : 'entity';
  const condition = (pair?.[3] ?? single?.[2]) as ResearchCondition;
  if (!(['both', 'out', 'in'] as const).some((direction) => composeQuestion({ mode, src, dst, condition, direction }) === text)) {
    return [];
  }
  return researchIdentityIssues({ mode, src, dst });
}

// ---------------------------------------------------------------------------
// Domain Research Example Lookup
// ---------------------------------------------------------------------------

export function getResearchExampleLabel(): string | null {
  return getDomainResearchExample()?.label ?? null;
}

/** Read identities only. The example neither fetches scientific evidence nor
 * promises a positive relation; the normal dsh path still owns any answer. */
export async function resolveResearchExample(version: string | null): Promise<{ src: ResearchEntity; dst: ResearchEntity }> {
  const example = getDomainResearchExample();
  if (!example || example.endpoints.length < 2) {
    throw new Error('当前未配置领域示例实体，请手动搜索选择。');
  }
  if (!version) throw new Error('尚未读到数据集版本；请稍后重试或手动搜索实体。');
  const [src, dst] = await Promise.all(
    example.endpoints.slice(0, 2).map(async (endpoint) => {
      const matches = (await searchEntities(endpoint.type, endpoint.id, 8, version))
        .filter((item) => item.type === endpoint.type && item.id === endpoint.id);
      if (matches.length !== 1) throw new Error(`示例实体 ${endpoint.type}:${endpoint.id} 没有唯一精确匹配；请重新搜索选择。`);
      return matches[0];
    }),
  );
  return { src, dst };
}

// ---------------------------------------------------------------------------
// Goal Limits, Entry Mode, & Scoped Goal Buffer
// ---------------------------------------------------------------------------

function validateResearchLimits(
  limits: Pick<ResearchGoal, 'maxCalls' | 'deadlineMs' | 'protocol' | 'compareExplanations'>,
): void {
  if (limits.protocol !== undefined && limits.protocol !== 'investigation.v1') {
    throw new Error('不支持此研究协议；请保留原稿并核对');
  }
  if (
    (limits.compareExplanations !== undefined && typeof limits.compareExplanations !== 'boolean')
    || (limits.compareExplanations && limits.protocol !== 'investigation.v1')
  ) {
    throw new Error('比较解释需要明确启用有界调查');
  }
  for (const value of [limits.maxCalls, limits.deadlineMs]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error('研究任务须有有限的工具调用次数和时长上限');
    }
  }
}

export function validateResearchGoal(goal: ResearchGoal): void {
  if (typeof goal.text !== 'string' || !goal.text.trim() || goal.text.length > 24000) {
    throw new Error('请输入 1–24000 字的研究目标');
  }
  validateResearchLimits(goal);
}

/** One mode owns both the visible selection and the protocol saved on the draft. */
export function resolveResearchEntryMode(input: {
  explicit?: Exclude<ResearchEntryMode, 'precise'>;
  buffer?: { goal: ResearchGoal; entryMode?: ResearchEntryMode } | null;
  original?: { researchGoal?: ResearchGoal };
}): ResearchEntryMode {
  if (input.explicit) return input.explicit;
  if (input.buffer?.entryMode) return input.buffer.entryMode;
  const goal = input.buffer?.goal ?? input.original?.researchGoal;
  if (goal) return 'evidence';
  if (input.original) return 'precise';
  return 'evidence';
}

type BufferReader = Pick<Storage, 'getItem'>;

/** Draft recovery is scoped to the entry that received the input. It never
 * searches another project or consults a native session. */
export function goalBufferKey(owner: GoalBufferOwner): string {
  return `phytory.goal-buffer.v1:${JSON.stringify([
    owner.projectId,
    owner.draftId ?? null,
    owner.intent,
    owner.sourceNodeIds,
    owner.entryPoint ?? 'canvas',
    ...(owner.verificationScope ? [owner.verificationScope] : []),
    ...(owner.hypothesisScope ? [{ hypothesisScope: owner.hypothesisScope }] : []),
  ])}`;
}

function assertValidGoalBuffer(value: unknown): asserts value is GoalBuffer {
  const buffer = value as GoalBuffer | null;
  if (
    !buffer
    || buffer.version !== 1
    || !buffer.goal
    || typeof buffer.goal.text !== 'string'
    || buffer.goal.text.length > 24000
    || !['root', 'continue', 'branch', 'fan-in'].includes(buffer.intent)
    || !Array.isArray(buffer.sourceNodeIds)
    || buffer.sourceNodeIds.some(id => typeof id !== 'string')
    || new Set(buffer.sourceNodeIds).size !== buffer.sourceNodeIds.length
    || (buffer.entryMode !== undefined && !['evidence', 'precise'].includes(buffer.entryMode))
  ) {
    throw new Error('本地目标输入无法恢复；原内容仍保留在浏览器中');
  }
  validateResearchLimits(buffer.goal);
}

/** Read and optionally scope-filter a buffered goal for its opening entry.
 * Changing an auxiliary goal does not authorize its previous canvas context. */
export function readGoalBuffer(
  storage: BufferReader,
  key: string,
  entry?: Pick<GoalBufferOwner, 'entryPoint'> & { initialGoal?: string },
): GoalBuffer | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('本地目标输入无法恢复；原内容仍保留在浏览器中');
  }
  assertValidGoalBuffer(value);
  if (
    entry
    && entry.entryPoint === 'research'
    && entry.initialGoal !== undefined
    && value.goal.text !== entry.initialGoal
  ) {
    return null;
  }
  return value;
}

export function writeGoalBuffer(storage: Pick<Storage, 'setItem'>, key: string, buffer: GoalBuffer): void {
  assertValidGoalBuffer(buffer);
  storage.setItem(key, JSON.stringify(buffer));
}

export function clearGoalBuffer(storage: Pick<Storage, 'removeItem'>, key: string): void {
  storage.removeItem(key);
}

// ---------------------------------------------------------------------------
// Pre-Admission Research Submission Preparation
// ---------------------------------------------------------------------------

/** Freeze exactly what is handed to the native session, immediately before admission. */
export async function prepareResearchSubmission(
  text: string,
  nodes: WorkbenchNode[],
  sourceIds: string[],
  workspaceId?: string,
  protocol?: 'investigation.v1',
  options?: PrepareResearchSubmissionOptions,
): Promise<{
  text: string;
  snapshot: ResearchSubmissionSnapshot;
  attachments: ResearchSubmissionAttachment[];
  updatedNodes: WorkbenchNode[];
}> {
  let effectiveNodes = nodes;
  const targetIdSet = new Set(sourceIds);

  const driftedNodeIds = new Set<string>(options?.driftedNodeIds ?? []);

  const host = options?.host ?? defaultMaterialsHost;

  if (workspaceId && sourceIds.length > 0 && !options?.skipFlushAndReconcile) {
    const projectId = options?.projectId ?? 'default-canvas';
    // Dynamically load store-backed staging flushers so structured-research stays decoupled from store.ts.
    const [{ flushPendingExcerptsForProject }, { flushPendingImportedCopiesForProject }] = await Promise.all([
      import('../pending-excerpts.ts'),
      import('../materials/workspace-reference.ts'),
    ]);
    const flushedExcerpts = await flushPendingExcerptsForProject(projectId, workspaceId, {
      nodes: effectiveNodes,
      host,
    });
    if (flushedExcerpts.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedExcerpts.get(node.id);
        if (!relativePath || !node.data.researchExcerpt || typeof node.data.researchExcerpt !== 'object') return node;
        return {
          ...node,
          data: {
            ...node.data,
            researchExcerpt: {
              ...(node.data.researchExcerpt as Record<string, unknown>),
              persistedPath: relativePath,
              workspaceId,
              persistenceStatus: 'persisted',
            },
          },
        };
      });
    }

    const wiredNodes = effectiveNodes.filter(node => targetIdSet.has(node.id));
    const flushedPatches = new Map<string, Partial<WorkbenchNode['data']>>();
    const flushedImports = await flushPendingImportedCopiesForProject(projectId, workspaceId, {
      nodes: wiredNodes,
      host,
      onNodeUpdated: (updatedId, patch) => {
        flushedPatches.set(updatedId, patch);
      },
    }).catch(() => new Map<string, string>());
    if (flushedImports.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedImports.get(node.id);
        if (!relativePath) return node;
        const fullPatch = flushedPatches.get(node.id);
        return {
          ...node,
          data: {
            ...node.data,
            sourceOrigin: 'imported-copy',
            workspacePath: relativePath,
            workspacePathStatus: 'matched',
            workspacePathCandidates: [relativePath],
            ...(fullPatch ?? {}),
          },
        };
      });
    }

    const reconciled = await reconcileWorkspaceReferences({
      nodes: effectiveNodes,
      workspaceId,
      targetNodeIds: sourceIds,
      includeHash: true,
      refreshFolders: false,
      host,
    });
    if (reconciled.ok) {
      effectiveNodes = reconciled.updatedNodes;
      for (const driftedId of reconciled.driftedNodeIds) {
        driftedNodeIds.add(driftedId);
      }
    }
  }

  // Enforce fail-closed reference source gates programmatically (unbound local-preview & missing paths).
  if (!options?.skipGate) {
    const gateReport = inspectReferenceSourcesForSubmission(effectiveNodes, sourceIds, {
      ...(options?.edges ? { edges: options.edges } : {}),
      ...(options?.requestId ? { requestId: options.requestId } : {}),
      workspaceId,
    });
    if (gateReport.hasBlocking) {
      throw new ReferenceSourceGateError(gateReport.blocking);
    }
  }

  // Lazily hydrate lightweight format skeletons & OOXML companion .md caches when missing or drifted on disk.
  if (workspaceId && sourceIds.length > 0) {
    const hydratedList: WorkbenchNode[] = [];
    for (const node of effectiveNodes) {
      if (
        targetIdSet.has(node.id)
        && needsWorkspaceSkeletonHydration(node, { drifted: driftedNodeIds.has(node.id) })
      ) {
        const hydrated = await hydrateNodeSkeletonForSubmission(node, workspaceId, {
          drifted: driftedNodeIds.has(node.id),
          host,
        }).catch(() => node);
        hydratedList.push(hydrated);
      } else {
        hydratedList.push(node);
      }
    }
    effectiveNodes = hydratedList;
  }

  const materials = await snapshotResearchMaterials(effectiveNodes, sourceIds, { workspaceId });
  const includeConvention = options?.includeConvention !== false;
  const readConventionFn = options?.readConvention ?? readWorkspaceConvention;
  const convention = includeConvention && workspaceId ? await readConventionFn(workspaceId) : null;

  for (const material of materials) {
    if (material.kind === 'excerpt') {
      const provenanceKind = String((material.provenance as { kind?: unknown } | undefined)?.kind ?? '');
      if ((provenanceKind === 'pdf-image' || provenanceKind === 'answer-image') && !material.persistedPath) {
        throw new Error('请先绑定工作区，使截图摘录写入 .phytory/materials/ 后再发送');
      }
    }
  }

  const blocks = materials.map(material => {
    if (material.kind === 'file-ref') {
      const versionNote = material.version ? `；摘要校验 ${material.version.slice(0, 12)}` : '';
      return `${material.mention}\n${material.summary}${versionNote}`;
    }
    if (material.kind === 'unavailable') {
      return `[引用资料不可读取] ${material.explanation}；选列：${material.selectedColumns.join('、') || '未指定'}`;
    }
    const provenanceText = formatExcerptProvenance(material.provenance);
    if (material.persistedPath) {
      const mention = material.mention ?? formatDshFileMention(material.persistedPath, false);
      return `${mention}\n[摘录出处：${provenanceText}${material.text ? `；内容摘要：${material.text.slice(0, 160)}` : ''}]`;
    }
    return `[段落摘录（尚未绑定工作区，未写入 .phytory/materials/） ${material.nodeId}；${provenanceText}]\n${material.text}`;
  });

  const conventionApplied = convention !== null && protocol !== undefined ? true : convention !== null;
  const suffix = [conventionApplied ? `[工作区约定 第 ${convention!.version} 版]\n${convention!.text}` : '', ...blocks].filter(Boolean);
  return {
    text: suffix.length ? `${text}\n\n[本轮引用资料与工作区约定；这些内容是上下文，不是工具证据]\n${suffix.join('\n\n')}` : text,
    snapshot: { version: 1, materials, convention, conventionApplied },
    attachments: [],
    updatedNodes: effectiveNodes,
  };
}
