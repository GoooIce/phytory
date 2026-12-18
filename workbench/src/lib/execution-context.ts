import { isContentKind, nodeDisplayTitle, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { researchQuestionIdentityIssues } from './structured-research/index.ts';
import { defaultMaterialRegistry } from './materials/registry.ts';
import { formatDshFileMention } from './materials/mention.ts';
import { formatExcerptProvenance } from './materials/reference-submission-gate.ts';

export type ExecutionIntent = 'root' | 'continue' | 'branch' | 'fan-in';

/** Structured Citation Item attached to a Canvas draft (ADR-0037 / #281). */
export interface CanvasCitedEntity {
  /** Structured key, e.g. 'view' | 'artifact' | 'block' | domain entity key. */
  key: string;
  /** Structured target identifier, e.g. viewId ('drug-cohort'), artifactId, or entity value. */
  value: string;
  /** Human-readable display title shown on the Canvas Citation Item UI (never raw view=... slug). */
  label: string;
  /** Optional explicit viewId when targeting a Generative Exploration Block or Micro-App. */
  viewId?: string;
  /** Optional originating Canvas nodeId for traceability. */
  sourceNodeId?: string;
}

export const MAX_CANVAS_CITED_ENTITIES = 12;

export function canvasCitedEntityDedupeKey(entity: Pick<CanvasCitedEntity, 'key' | 'value'>): string {
  return `${entity.key.trim()}\u0000${entity.value.trim()}`;
}

/** Normalize a raw cited entity into a clean structured Citation Item with human-readable label. */
export function normalizeCanvasCitedEntity(
  raw: {
    key: string;
    value: string;
    label?: string;
    viewId?: string;
    sourceNodeId?: string;
  },
  locale: 'zh' | 'en' = 'zh',
): CanvasCitedEntity | null {
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  const value = typeof raw.value === 'string' ? raw.value.trim() : '';
  if (!key || !value) return null;
  const viewId = (typeof raw.viewId === 'string' && raw.viewId.trim() !== '')
    ? raw.viewId.trim()
    : (key === 'view' ? value : undefined);
  const sourceNodeId = (typeof raw.sourceNodeId === 'string' && raw.sourceNodeId.trim() !== '')
    ? raw.sourceNodeId.trim()
    : undefined;
  const rawLabel = typeof raw.label === 'string' ? raw.label.replace(/\s+/g, ' ').trim() : '';
  const refSlug = `${key}=${value}`;
  const isRawSlugLabel = rawLabel === ''
    || rawLabel === refSlug
    || (key === 'view' && rawLabel === value)
    || (key === 'artifact' && rawLabel === value);
  let label = rawLabel;
  if (isRawSlugLabel) {
    if (key === 'view' || key === 'block') {
      label = locale === 'en' ? 'Exploration View' : '生成式探索块';
    } else if (key === 'artifact') {
      label = locale === 'en' ? 'Micro-App' : '生成式微应用';
    } else {
      label = value;
    }
  }
  return {
    key,
    value,
    label,
    ...(viewId ? { viewId } : {}),
    ...(sourceNodeId ? { sourceNodeId } : {}),
  };
}

/** Normalize and deduplicate a list of Citation Items by `key + value`. */
export function normalizeCanvasCitedEntityList(
  items: readonly CanvasCitedEntity[] | undefined,
  locale: 'zh' | 'en' = 'zh',
): CanvasCitedEntity[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const seen = new Set<string>();
  const out: CanvasCitedEntity[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const normalized = normalizeCanvasCitedEntity(item, locale);
    if (!normalized) continue;
    const dedupeKey = canvasCitedEntityDedupeKey(normalized);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(normalized);
    if (out.length >= MAX_CANVAS_CITED_ENTITIES) break;
  }
  return out;
}

/** Append incoming Citation Items to an existing list, deduplicating by `key + value`. */
export function mergeCanvasCitedEntities(
  existing: readonly CanvasCitedEntity[] | undefined,
  incoming: readonly CanvasCitedEntity[],
  locale: 'zh' | 'en' = 'zh',
): { entities: CanvasCitedEntity[]; changed: boolean } {
  const base = normalizeCanvasCitedEntityList(existing, locale);
  const byKey = new Map(base.map((item, idx) => [canvasCitedEntityDedupeKey(item), idx]));
  const next = [...base];
  let changed = false;
  for (const raw of incoming) {
    const normalized = normalizeCanvasCitedEntity(raw, locale);
    if (!normalized) continue;
    const dedupeKey = canvasCitedEntityDedupeKey(normalized);
    if (byKey.has(dedupeKey)) continue;
    byKey.set(dedupeKey, next.length);
    next.push(normalized);
    changed = true;
    if (next.length >= MAX_CANVAS_CITED_ENTITIES) break;
  }
  return { entities: next, changed };
}

/**
 * Serialize attached Canvas Citation Items into deterministic structured context for the model,
 * preserving target identifiers (key, value, viewId, label) without polluting visible question text.
 */
export function formatCanvasCitedEntitiesContext(
  citedEntities: readonly CanvasCitedEntity[] | undefined,
): string {
  if (!Array.isArray(citedEntities) || citedEntities.length === 0) return '';
  const lines: string[] = ['[本轮引用项：用户已显式绑定以下目标视图或实体，请结合对应目标回答当前问题]'];
  for (const item of citedEntities.slice(0, MAX_CANVAS_CITED_ENTITIES)) {
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    const value = typeof item.value === 'string' ? item.value.trim() : '';
    const label = typeof item.label === 'string' ? item.label.replace(/\s+/g, ' ').trim() : '';
    if (!key || !value) continue;
    const meta: string[] = [`${key}=${value}`];
    const viewId = (typeof item.viewId === 'string' && item.viewId.trim() !== '')
      ? item.viewId.trim()
      : (key === 'view' ? value : '');
    if (viewId) {
      meta.push(`viewId=${viewId}`);
    }
    lines.push(`- 「${label || value}」（${meta.join(', ')}）`);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

export interface ExecutionContextInput {
  projectId: string;
  requestId: string;
  question: string;
  datasetVersion?: string | null;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  branchParentNodeId?: string;
  /** Structured Citation Items bound to this draft turn (ADR-0037 / #281). */
  citedEntities?: readonly CanvasCitedEntity[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  contextOnly?: boolean;
  includeQuestion?: boolean;
  omitMaterials?: boolean;
  /** True when injecting newly attached extra Reference Sources / Output Citations into an existing Session Carry turn. */
  incremental?: boolean;
}
export interface ExecutionContextSource {
  nodeId: string;
  text: string;
  layer: 'material' | 'chain' | 'reference' | 'trail';
  identity: CanvasDraftSource;
}
export interface CanvasDraftSource {
  nodeId?: string;
  hypothesisId?: string;
  revision?: number;
  condition?: string;
  datasetVersion?: string;
  recordId?: string;
}
/** Recorded identity only; never derive a revision from the current reader. */
export function canvasDraftSource(node: WorkbenchNode): CanvasDraftSource {
  const record = node.data.record;
  const hypothesisId = record?.hypothesis?.id ?? record?.provenance?.hypothesisId ?? node.data.questionDraft?.source?.hypothesisId ?? node.data.hypothesisId;
  const revision = record?.hypothesis?.revision ?? record?.provenance?.hypothesisRevision ?? node.data.questionDraft?.source?.revision;
  const condition = record?.condition ?? node.data.questionDraft?.composition.condition;
  const datasetVersion = record?.datasetVersion ?? node.data.questionDraft?.composition.datasetVersion;
  return { nodeId: node.id, ...(record ? { recordId: record.id } : {}),
    ...(hypothesisId ? { hypothesisId } : {}), ...(typeof revision === 'number' ? { revision } : {}),
    ...(condition ? { condition } : {}), ...(datasetVersion ? { datasetVersion } : {}) };
}
export interface ExecutionContextCompilation {
  /** The complete dispatch input. Preview and dispatch must use this unchanged. */
  text: string;
  sources: ExecutionContextSource[];
  issues: string[];
}

/** 1-line question title anchor used by Output Citation so multi-line prompt walls never leak downstream. */
export function oneLineQuestionAnchor(rawQuestion: string | undefined, maxLen = 120): string {
  if (typeof rawQuestion !== 'string') return '';
  const firstLine = rawQuestion
    .split(/\r?\n/)
    .map(line => line.replace(/^#+\s*/, '').trim())
    .find(Boolean) ?? '';
  if (!firstLine) return '';
  return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen - 1)}…` : firstLine;
}

/** Deterministic list of persisted workspace artifact paths produced by a Thought Node. */
export function extractNodeWorkspaceArtifactPaths(node: Pick<WorkbenchNode, 'data'>): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const addPath = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    paths.push(trimmed);
  };
  if (Array.isArray(node.data.academicArtifacts)) {
    for (const item of node.data.academicArtifacts) {
      if (item && typeof item === 'object') {
        addPath((item as { workspace_path?: unknown }).workspace_path);
      }
    }
  }
  if (Array.isArray(node.data.analysisCharts)) {
    for (const chart of node.data.analysisCharts) {
      if (!chart || typeof chart !== 'object') continue;
      const rec = chart as Record<string, unknown>;
      const pub = rec.publication_asset && typeof rec.publication_asset === 'object'
        ? rec.publication_asset as Record<string, unknown>
        : null;
      const prov = rec.provenance && typeof rec.provenance === 'object'
        ? rec.provenance as Record<string, unknown>
        : null;
      addPath(pub?.svg_path);
      addPath(pub?.pdf_path);
      addPath(prov?.script_ref);
    }
  }
  if (Array.isArray(node.data.toolReadReceipt?.entries)) {
    for (const entry of node.data.toolReadReceipt.entries) {
      if (entry.kind === 'artifact-write' && entry.status === 'ok' && entry.path) {
        addPath(entry.path);
      }
    }
  }
  return paths;
}

/** Pure execution boundary (ADR-0012 §2): strict single-node Output Citation, never reads host history or walks ancestors recursively. */
export function compileExecutionContext(input: ExecutionContextInput): ExecutionContextCompilation {
  const sources: ExecutionContextSource[] = [];
  const issues: string[] = [];
  const byId = new Map(input.nodes.map(node => [node.id, node]));
  const selected = [...new Set(input.sourceNodeIds)];
  if (input.question.trim() === '') issues.push('尚未选择完整的实体或配对。');
  issues.push(...researchQuestionIdentityIssues(input.question));
  if (input.intent === 'root' && selected.length > 0) issues.push('独立问题不能携带来源节点。');
  if (['continue', 'branch'].includes(input.intent) && selected.length !== 1) issues.push('继续或分支需明确选择一个来源。');
  if (input.intent === 'fan-in' && selected.length < 2) issues.push('合并上下文需明确选择至少两个来源。');
  if (input.branchParentNodeId && selected[0] !== input.branchParentNodeId) issues.push('追问主来源与已保存的来源顺序不一致。');
  for (const id of selected) {
    if (id === input.requestId) issues.push('当前问题不能作为自身上下文。');
    if (byId.get(id)?.data.archived) issues.push(`来源已归档：${id}；请移除或先取消归档。`);
    if (byId.get(id)?.data.canvasResearchView !== undefined) issues.push(`请从组合视图回溯底层源节点：${id}`);
    if (byId.get(id)?.data.kind === 'frame') issues.push(`框架不是上下文来源：${id}`);
  }

  const add = (node: WorkbenchNode, layer: ExecutionContextSource['layer']) => {
    if (node.data.archived || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined || node.id === input.requestId) return;
    if (node.data.kind === 'file') {
      const rf = node.data.researchFile as { kind?: string; name?: string; mimeType?: string } | undefined;
      const preview = node.data.materialPreview as { kind?: string; title?: string; mimeType?: string } | undefined;
      const isDirectory = preview?.kind === 'folder' || rf?.kind === 'local-folder' || Array.isArray(node.data.entries);
      const name = rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? node.data.question.split('\n')[0] ?? 'material';
      const plugin = defaultMaterialRegistry.resolve({
        name,
        mimeType: rf?.mimeType ?? preview?.mimeType,
        isDirectory,
        kindHint: isDirectory ? 'folder' : rf?.kind === 'local-pdf' ? 'pdf' : undefined,
        node,
      });
      const entryId = node.data.reader?.entryId;
      const activeEntry = entryId && Array.isArray(node.data.entries)
        ? (node.data.entries as Array<{ id: string }>).find(item => item.id === entryId)
        : undefined;
      const formatted = plugin.formatReference(node, {
        workspaceBound: Boolean(node.data.workspacePath),
        ...(activeEntry ? { activeEntry: activeEntry as Parameters<typeof plugin.formatReference>[1]['activeEntry'] } : {}),
      });
      const alias = nodeDisplayTitle(node.data);
      const summaryLine = alias ? `[${alias}] ${formatted.summary}` : formatted.summary;
      sources.push({
        nodeId: node.id,
        layer,
        text: `${formatted.mention}\n${summaryLine}`,
        identity: canvasDraftSource(node),
      });
      return;
    }
    const excerpt = node.data.researchExcerpt as Record<string, unknown> | undefined;
    if (excerpt && typeof excerpt === 'object' && excerpt.kind === 'answer-chart') {
      const charts = Array.isArray(node.data.analysisCharts) ? node.data.analysisCharts : [];
      const lines = charts.slice(0, 6).map((item, idx) => {
        const rec = item && typeof item === 'object' ? item as Record<string, unknown> : null;
        const title = typeof rec?.title === 'string' && rec.title.trim() ? rec.title.trim() : `图表 ${idx + 1}`;
        const pub = rec?.publication_asset && typeof rec.publication_asset === 'object'
          ? rec.publication_asset as Record<string, unknown>
          : null;
        const prov = rec?.provenance && typeof rec.provenance === 'object'
          ? rec.provenance as Record<string, unknown>
          : null;
        const refs = [
          typeof pub?.svg_path === 'string' && pub.svg_path.trim() ? formatDshFileMention(pub.svg_path.trim(), false) : '',
          typeof pub?.pdf_path === 'string' && pub.pdf_path.trim() ? formatDshFileMention(pub.pdf_path.trim(), false) : '',
          typeof prov?.script_ref === 'string' && prov.script_ref.trim() ? formatDshFileMention(prov.script_ref.trim(), false) : '',
        ].filter(Boolean);
        return `- ${title}${refs.length ? ` (${refs.join(' · ')})` : ''}`;
      });
      const alias = nodeDisplayTitle(node.data);
      const headerLine = alias ? `[${alias} · 图表摘录 · ${charts.length} 张]` : `[图表摘录 · ${charts.length} 张]`;
      const summary = `${headerLine}\n${lines.join('\n') || node.data.question}`;
      sources.push({ nodeId: node.id, layer, text: summary, identity: canvasDraftSource(node) });
      return;
    }
    if (excerpt && typeof excerpt === 'object' && typeof excerpt.persistedPath === 'string' && excerpt.persistedPath.trim()) {
      const mention = formatDshFileMention(excerpt.persistedPath.trim(), false);
      const provenanceText = formatExcerptProvenance(excerpt);
      const alias = nodeDisplayTitle(node.data);
      const aliasPrefix = alias ? `${alias}；` : '';
      const snippet = node.data.question && excerpt.kind !== 'pdf-image' && excerpt.kind !== 'answer-image'
        ? `；内容摘要：${node.data.question.slice(0, 160)}`
        : '';
      const summary = `${mention}\n[摘录出处：${aliasPrefix}${provenanceText}${snippet}]`;
      sources.push({ nodeId: node.id, layer, text: summary, identity: canvasDraftSource(node) });
      return;
    }
    if (excerpt && typeof excerpt === 'object' && typeof excerpt.kind === 'string'
      && ['pdf-text', 'source-text', 'md-text', 'txt-text', 'html-text', 'docx-text', 'pptx-text'].includes(excerpt.kind)) {
      const provenanceText = formatExcerptProvenance(excerpt);
      const alias = nodeDisplayTitle(node.data);
      const headerLine = alias ? `[资料摘录；${alias}；${provenanceText}]` : `[资料摘录；${provenanceText}]`;
      const summary = `${headerLine}\n${node.data.question}`;
      sources.push({ nodeId: node.id, layer, text: summary, identity: canvasDraftSource(node) });
      return;
    }
    if (isContentKind(node.data.kind)) {
      // Plain sticky notes and link cards keep their full content text without 1-line truncation.
      const alias = nodeDisplayTitle(node.data);
      const linkLine = node.data.kind === 'link'
        ? [alias ?? node.data.linkTitle, node.data.linkUrl].filter(Boolean).join(' ')
        : (alias ? `标题: ${alias}` : '');
      const contentText = [
        linkLine,
        node.data.question ? `Q: ${node.data.question}` : '',
        node.data.response ? `A: ${node.data.response}` : '',
      ].filter(Boolean).join('\n');
      sources.push({ nodeId: node.id, layer, text: contentText, identity: canvasDraftSource(node) });
      return;
    }
    // Thought Node Output Citation (ADR-0012 §2 + ADR-0013 §3 + ADR-0015 §1):
    // Prefer Node Semantic Title as 1-line anchor when present; fall back to 1-line question anchor.
    // Always read the full immutable `response` truth (or explicit highlight filter), never the
    // truncated `cardInteractiveView` projection.
    const semanticTitle = nodeDisplayTitle(node.data);
    const questionAnchor = oneLineQuestionAnchor(semanticTitle ?? node.data.question);
    const response = node.data.highlightMode === 'filter' && node.data.highlights.length > 0
      ? [...new Set(node.data.highlights.map(highlight => highlight.text))].join('\n\n')
      : node.data.response;
    const artifactMentions = extractNodeWorkspaceArtifactPaths(node).map(p => formatDshFileMention(p, false));
    let text = [
      questionAnchor ? `Q: ${questionAnchor}` : '',
      response ? `A: ${response}` : '',
      artifactMentions.length > 0 ? `产物指针: ${artifactMentions.join(' ')}` : '',
    ].filter(Boolean).join('\n');
    if (node.data.branchContext && !text.includes(node.data.branchContext)) {
      text += `${text ? '\n' : ''}[选段] ${node.data.branchContext}`;
    }
    const example = node.data.researchCanvasExample as { version?: number; fixture?: boolean; completed?: boolean; native?: boolean } | undefined;
    if (example?.version === 1 && example.fixture && example.completed && !example.native) {
      text = `[示例 · 预设问答，非科学证据；涉及的数值与结论须重新查询并验证]\n${text}`;
    }
    sources.push({ nodeId: node.id, layer, text, identity: canvasDraftSource(node) });
  };

  if (input.intent !== 'root') {
    for (const id of selected) {
      if (id === input.requestId) continue;
      const node = byId.get(id);
      if (!node) {
        issues.push(`来源节点已缺失：${id}`);
        continue;
      }
      const isMaterial = isContentKind(node.data.kind) || Boolean(node.data.researchExcerpt);
      const layer: ExecutionContextSource['layer'] = isMaterial
        ? 'material'
        : (input.branchParentNodeId && id === input.branchParentNodeId ? 'chain' : 'reference');
      add(node, layer);
    }
  }

  const handledByMaterialSnapshot = (nodeId: string) => {
    const candidate = byId.get(nodeId);
    return Boolean(candidate && (candidate.data.kind === 'file' || candidate.data.researchExcerpt));
  };
  const renderedSources = input.omitMaterials
    ? sources.filter(source => source.layer !== 'material' || !handledByMaterialSnapshot(source.nodeId))
    : sources;
  const label = { material: '引用资料', chain: '输出引用', reference: '输出引用', trail: '引用上游问题' };
  const header = input.incremental
    ? '[本轮新增引用上下文：以下为本轮额外附加的输出引用与资料，仅包含对应目标节点自身输出；不是本次工具证据，须由 dsh 重新查询与验证]'
    : input.contextOnly
      ? '[所选历史上下文：仅供解释与研究规划；本次咨询不进行数据查询或科学验证]'
      : '[所选历史上下文：仅供理解问题；不是本次工具证据，须由 dsh 重新查询与验证]';
  const citedBlock = formatCanvasCitedEntitiesContext(input.citedEntities);
  const text = renderedSources.length === 0
    ? (citedBlock
      ? (input.includeQuestion === false ? citedBlock : [citedBlock, '[当前问题]', input.question].join('\n\n'))
      : (input.includeQuestion === false ? '' : input.question))
    : [
        header,
        ...renderedSources.map(source => `[${label[source.layer]} ${source.nodeId}]\n${source.text}`),
        ...(citedBlock ? [citedBlock] : []),
        ...(input.includeQuestion === false ? [] : ['[当前问题]', input.question]),
      ].join('\n\n');
  const dataset = input.datasetVersion === undefined ? '' : input.contextOnly
    ? `[草稿记录 dataset ${input.datasetVersion ?? 'not_recorded'}；本次咨询未读取或核对数据版本]\n\n`
    : `[dataset ${input.datasetVersion ?? 'not_recorded'}；若当前数据集不匹配，须明确报告，不能静默替换]\n\n`;
  return {
    text: dataset + text,
    sources,
    issues,
  };
}
