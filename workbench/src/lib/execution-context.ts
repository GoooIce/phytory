import { isContentKind, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { researchQuestionIdentityIssues } from './research-identity.ts';
import { researchOpportunityContext } from './research-opportunity-record.ts';
import { consultationContext } from './research-consultation-record.ts';
import { defaultMaterialRegistry } from './materials/registry.ts';
import { formatDshFileMention } from './materials/mention.ts';

export type ExecutionIntent = 'root' | 'continue' | 'branch' | 'fan-in';
export interface ExecutionContextInput {
  projectId: string;
  requestId: string;
  question: string;
  datasetVersion?: string | null;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  branchParentNodeId?: string;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  contextOnly?: boolean;
  includeQuestion?: boolean;
  omitMaterials?: boolean;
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
  researchOpportunityId?: string;
  researchConsultationId?: string;
}
/** Recorded identity only; never derive a revision from the current reader. */
export function canvasDraftSource(node: WorkbenchNode): CanvasDraftSource {
  if (node.data.researchConsultation) return { nodeId: node.id, researchConsultationId: node.data.researchConsultation.identity.sourceId };
  if (node.data.researchOpportunity) return { nodeId: node.id, researchOpportunityId: node.data.researchOpportunity.identity.sourceId };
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

/** Only intentional context wiring participates in an execution prompt. */
export function isExecutionContextEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isWatch !== true && edge.data.isEvidenceLineage !== true && edge.data.isRelationOverlay !== true;
}

/** Pure execution boundary; never reads host history or fetches evidence. */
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
    if (byId.get(id)?.data.canvasResearchView !== undefined) issues.push(`请从研究视图选择原材料：${id}`);
    if (byId.get(id)?.data.kind === 'frame') issues.push(`框架不是上下文来源：${id}`);
  }
  const edges = input.edges.filter(isExecutionContextEdge);
  const ordered: WorkbenchNode[] = [];
  const seen = new Set([input.requestId]);
  const walk = (id: string, result: WorkbenchNode[], visited: Set<string>) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = byId.get(id);
    if (!node) { issues.push(`来源节点已缺失：${id}`); return; }
    if (node.data.canvasResearchView !== undefined) return;
    const parents = edges.filter(edge => edge.target === id && !edge.data.isCrossLink)
      .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));
    for (const edge of parents) walk(edge.source, result, visited);
    result.push(node);
  };
  if (input.intent !== 'root') for (const id of input.branchParentNodeId ? selected.slice(0, 1) : selected) walk(id, ordered, seen);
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
      sources.push({
        nodeId: node.id,
        layer,
        text: `${formatted.mention}\n${formatted.summary}`,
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
      const summary = `[图表摘录 · ${charts.length} 张]\n${lines.join('\n') || node.data.question}`;
      sources.push({ nodeId: node.id, layer, text: summary, identity: canvasDraftSource(node) });
      return;
    }
    if (excerpt && typeof excerpt === 'object' && typeof excerpt.persistedPath === 'string' && excerpt.persistedPath.trim()) {
      const mention = formatDshFileMention(excerpt.persistedPath.trim(), false);
      const kindLabel = typeof excerpt.kind === 'string' ? excerpt.kind : 'excerpt';
      const summary = node.data.question && excerpt.kind !== 'pdf-image' && excerpt.kind !== 'answer-image'
        ? `${mention}\n[摘录 ${kindLabel}] ${node.data.question.slice(0, 160)}`
        : `${mention}\n[摘录 ${kindLabel}]`;
      sources.push({ nodeId: node.id, layer, text: summary, identity: canvasDraftSource(node) });
      return;
    }
    const consultation = node.data.researchConsultation;
    const control = node.data.researchOpportunity || consultation;
    const response = consultation ? consultationContext(consultation.receipt) : node.data.researchOpportunity ? researchOpportunityContext(node.data.researchOpportunity.receipt) : node.data.highlightMode === 'filter' && node.data.highlights.length > 0
      ? [...new Set(node.data.highlights.map(highlight => highlight.text))].join('\n\n') : node.data.response;
    let text = layer === 'trail' ? node.data.question : control ? response : [
      node.data.question ? `Q: ${node.data.question}` : '',
      response ? `A: ${response}` : '',
    ].filter(Boolean).join('\n');
    // An intentional passage already present in Q/A must not be injected twice.
    if (!control && layer !== 'trail' && node.data.branchContext && !text.includes(node.data.branchContext)
      && !sources.some(source => source.text.includes(node.data.branchContext))) {
      text += `\n[选段] ${node.data.branchContext}`;
    }
    const example = node.data.researchCanvasExample as { version?: number; fixture?: boolean; completed?: boolean; native?: boolean } | undefined;
    if (example?.version === 1 && example.fixture && example.completed && !example.native) {
      text = `[示例 · 预设问答，非科学证据；涉及的数值与结论须重新查询并验证]\n${text}`;
    }
    sources.push({ nodeId: node.id, layer, text, identity: canvasDraftSource(node) });
  };
  for (const node of ordered.filter(node => isContentKind(node.data.kind))) add(node, 'material');
  const references = edges.filter(edge => edge.data.isCrossLink && seen.has(edge.target) && edge.target !== input.requestId && !seen.has(edge.source));
  const referenced = new Set(seen);
  // Full references take precedence over a repeated quote of the same source.
  references.sort((a, b) => Number(b.data.contextDepth === 'full') - Number(a.data.contextDepth === 'full'));
  for (const edge of references) {
    if (referenced.has(edge.source)) continue;
    const source = byId.get(edge.source);
    if (!source) { issues.push(`引用来源已缺失：${edge.source}`); continue; }
    if (source.data.archived || source.data.canvasResearchView !== undefined) continue;
    if (isContentKind(source.data.kind)) {
      add(source, 'material'); referenced.add(source.id); continue;
    }
    const chain: WorkbenchNode[] = [];
    walk(source.id, chain, new Set(seen));
    for (const node of chain) {
      if (referenced.has(node.id) || isContentKind(node.data.kind)) continue;
      const full = node.id === source.id || edge.data.contextDepth === 'full';
      add(node, full ? 'reference' : 'trail');
      referenced.add(node.id);
    }
  }
  // Extra branch citations are exact selected turns, not their entire later
  // history. In particular, replacing an earlier answer must not silently
  // reintroduce that earlier turn through the newer answer's ancestry.
  if (input.branchParentNodeId) for (const id of selected.slice(1)) {
    if (referenced.has(id)) continue;
    const node = byId.get(id);
    if (!node) { issues.push(`引用来源已缺失：${id}`); continue; }
    add(node, isContentKind(node.data.kind) ? 'material' : 'reference');
    referenced.add(id);
  }
  for (const node of ordered.filter(node => !isContentKind(node.data.kind))) add(node, 'chain');
  const handledByMaterialSnapshot = (nodeId: string) => {
    const candidate = byId.get(nodeId);
    return Boolean(candidate && (candidate.data.kind === 'file' || candidate.data.researchExcerpt));
  };
  const renderedSources = input.omitMaterials
    ? sources.filter(source => source.layer !== 'material' || !handledByMaterialSnapshot(source.nodeId))
    : sources;
  const label = { material: '材料', chain: '来源', reference: '引用', trail: '引用上游问题' };
  const text = renderedSources.length === 0 ? (input.includeQuestion === false ? '' : input.question) : [
    input.contextOnly ? '[所选历史上下文：仅供解释与研究规划；本次咨询不进行数据查询或科学验证]'
      : '[所选历史上下文：仅供理解问题；不是本次工具证据，须由 dsh 重新查询与验证]',
    ...renderedSources.map(source => `[${label[source.layer]} ${source.nodeId}]\n${source.text}`),
    ...(input.includeQuestion === false ? [] : ['[当前问题]', input.question]),
  ].join('\n\n');
  const dataset = input.datasetVersion === undefined ? '' : input.contextOnly
    ? `[草稿记录 dataset ${input.datasetVersion ?? 'not_recorded'}；本次咨询未读取或核对数据版本]\n\n`
    : `[dataset ${input.datasetVersion ?? 'not_recorded'}；若当前数据集不匹配，须明确报告，不能静默替换]\n\n`;
  return { text: dataset + text, sources, issues };
}
