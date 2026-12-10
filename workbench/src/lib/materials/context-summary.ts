import { isContentKind, isContextEdge, type ContextPassMode, type WorkbenchEdge, type WorkbenchEdgeData, type WorkbenchNode } from '../model.ts';
import type { ResearchMaterialSnapshot } from '../research-material-snapshot.ts';
import { readResearchFileReference } from './reference-decoders.ts';

export type MaterialContextCategory = 'textClip' | 'imageClip' | 'table' | 'note' | 'file' | 'turn';

export interface MaterialContextCounts {
  textClip: number;
  imageClip: number;
  table: number;
  note: number;
  file: number;
  turn: number;
}

export interface MaterialContextSummaryInput {
  scope: 'used' | 'next';
  sourceIds: string[];
  nodes: WorkbenchNode[];
  snapshot?: ResearchMaterialSnapshot[];
  hasHistory?: boolean;
  contextPassMode?: ContextPassMode;
  locale?: 'zh' | 'en';
}

export interface MaterialContextSummaryResult {
  counts: MaterialContextCounts;
  total: number;
  description: string;
  caption: string;
}

export function classifyNodeForContextSummary(node: WorkbenchNode): MaterialContextCategory | null {
  if (node.data.archived || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined) {
    return null;
  }
  const excerpt = node.data.researchExcerpt as { kind?: unknown } | undefined;
  if (excerpt && typeof excerpt === 'object') {
    const kind = String(excerpt.kind ?? '');
    if (kind === 'pdf-image' || kind === 'answer-image' || kind === 'answer-chart') return 'imageClip';
    if (kind === 'pdf-text' || kind === 'answer-text' || kind === 'source-text'
      || kind === 'md-text' || kind === 'txt-text' || kind === 'html-text'
      || kind === 'docx-text' || kind === 'pptx-text') return 'textClip';
  }
  if (node.data.kind === 'note') return 'note';
  if (node.data.kind === 'link') return 'file';
  if (node.data.kind === 'file') {
    const preview = node.data.materialPreview as { kind?: unknown } | undefined;
    const isFolder = preview?.kind === 'folder'
      || (node.data.researchFile as { kind?: unknown } | undefined)?.kind === 'local-folder'
      || Array.isArray(node.data.entries);
    if (isFolder) return 'file';
    if (preview?.kind === 'table' || preview?.kind === 'excel') return 'table';
    const rf = readResearchFileReference(node.data.researchFile);
    const filename = (rf?.name ?? node.data.attachmentNames[0] ?? node.data.question ?? '').toLowerCase();
    if (/\.(csv|tsv|xlsx|xls)$/i.test(filename)) return 'table';
    return 'file';
  }
  if (node.data.kind === 'thought') return 'turn';
  return null;
}

function classifySnapshotItem(item: ResearchMaterialSnapshot): MaterialContextCategory {
  if (item.kind === 'excerpt') {
    const provenanceKind = String((item.provenance as { kind?: unknown } | undefined)?.kind ?? '');
    if (provenanceKind === 'pdf-image' || provenanceKind === 'answer-image' || provenanceKind === 'answer-chart') return 'imageClip';
    return 'textClip';
  }
  if (item.kind === 'file-ref') {
    if (item.materialKind === 'folder') return 'file';
    if (item.frozenTable || item.materialKind === 'table' || item.materialKind === 'excel') return 'table';
    if (/\.(csv|tsv|xlsx|xls)$/i.test(item.name)) return 'table';
    return 'file';
  }
  if (/\.(csv|tsv|xlsx|xls)$/i.test(item.name)) return 'table';
  return 'file';
}

export function formatMaterialContextCounts(
  counts: MaterialContextCounts,
  locale: 'zh' | 'en' = 'zh',
): string {
  if (locale === 'en') {
    const parts: string[] = [];
    if (counts.textClip > 0) parts.push(`${counts.textClip} text excerpt${counts.textClip === 1 ? '' : 's'}`);
    if (counts.imageClip > 0) parts.push(`${counts.imageClip} image${counts.imageClip === 1 ? '' : 's'}`);
    if (counts.table > 0) parts.push(`${counts.table} table${counts.table === 1 ? '' : 's'}`);
    if (counts.note > 0) parts.push(`${counts.note} note${counts.note === 1 ? '' : 's'}`);
    if (counts.file > 0) parts.push(`${counts.file} file${counts.file === 1 ? '' : 's'}`);
    if (counts.turn > 0) parts.push(`${counts.turn} turn${counts.turn === 1 ? '' : 's'}`);
    if (parts.length === 0) return '';
    if (parts.length === 1) return parts[0];
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  }
  const parts: string[] = [];
  if (counts.textClip > 0) parts.push(`${counts.textClip} 段文字`);
  if (counts.imageClip > 0) parts.push(`${counts.imageClip} 张截图`);
  if (counts.table > 0) parts.push(`${counts.table} 份数据表`);
  if (counts.note > 0) parts.push(`${counts.note} 张便签`);
  if (counts.file > 0) parts.push(`${counts.file} 份文件`);
  if (counts.turn > 0) parts.push(`${counts.turn} 轮问答`);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join('、')}和 ${parts[parts.length - 1]}`;
}

export function summarizeMaterialContext(input: MaterialContextSummaryInput): MaterialContextSummaryResult {
  const counts: MaterialContextCounts = {
    textClip: 0,
    imageClip: 0,
    table: 0,
    note: 0,
    file: 0,
    turn: 0,
  };
  const byId = new Map(input.nodes.map(node => [node.id, node]));
  const countedIds = new Set<string>();

  for (const rawId of input.sourceIds) {
    if (!rawId || countedIds.has(rawId)) continue;
    const node = byId.get(rawId);
    if (!node) continue;
    const cat = classifyNodeForContextSummary(node);
    if (!cat) continue;
    counts[cat] += 1;
    countedIds.add(rawId);
  }

  if (input.snapshot) {
    for (const item of input.snapshot) {
      if (countedIds.has(item.nodeId)) continue;
      const cat = classifySnapshotItem(item);
      counts[cat] += 1;
      countedIds.add(item.nodeId);
    }
  }

  const locale = input.locale ?? 'zh';
  const total = counts.textClip + counts.imageClip + counts.table + counts.note + counts.file + counts.turn;
  const description = formatMaterialContextCounts(counts, locale);

  let caption = '';
  if (locale === 'en') {
    if (input.scope === 'used') {
      caption = description ? `Cited ${description}` : '';
    } else if (input.contextPassMode === 'session-carry') {
      caption = description ? `Session carry, +${description}` : 'Session carry';
    } else if (input.contextPassMode === 'output-citation') {
      caption = description ? `Output citation: ${description}` : 'Output citation';
    } else if (description) {
      caption = input.hasHistory ? `Carrying context, +${description}` : `Added ${description}`;
    } else {
      caption = input.hasHistory ? 'Carrying context' : 'Drop reference sources here';
    }
  } else if (input.scope === 'used') {
    caption = description ? `本轮引用了 ${description}` : '';
  } else if (input.contextPassMode === 'session-carry') {
    caption = description ? `延续会话，新增 ${description}` : '延续会话';
  } else if (input.contextPassMode === 'output-citation') {
    caption = description ? `仅引输出：${description}` : '仅引输出';
  } else if (description) {
    caption = input.hasHistory ? `沿用上文，新增 ${description}` : `新增 ${description}`;
  } else {
    caption = input.hasHistory ? '沿用上文' : '可拖入引用资料';
  }

  return { counts, total, description, caption };
}

export function usedRefKindForNode(node: WorkbenchNode | undefined): NonNullable<WorkbenchEdgeData['usedRefKind']> {
  if (!node) return 'usedFile';
  const cat = classifyNodeForContextSummary(node);
  if (cat === 'textClip' || cat === 'imageClip') return 'usedClip';
  if (cat === 'table') return 'usedTable';
  if (cat === 'note') return 'usedNote';
  if (cat === 'turn') return 'usedTurn';
  return 'usedFile';
}

export function markUsedReferenceEdges(
  edges: WorkbenchEdge[],
  nodes: WorkbenchNode[],
  targetId: string,
  consumedSourceIds: string[],
  mainParentTurnId?: string,
): WorkbenchEdge[] {
  const consumedSet = new Set(consumedSourceIds);
  const byId = new Map(nodes.map(node => [node.id, node]));
  let changed = false;
  const next = edges.map(edge => {
    if (edge.target !== targetId || !isContextEdge(edge)) {
      return edge;
    }
    const sourceNode = byId.get(edge.source);
    const isMainlineTurnEdge = Boolean(
      mainParentTurnId
      && edge.source === mainParentTurnId
      && !edge.data.isCrossLink
      && edge.data.contextPassMode !== 'output-citation'
      && !isContentKind(sourceNode?.data.kind ?? 'thought')
      && !sourceNode?.data.researchExcerpt,
    );
    if (isMainlineTurnEdge) {
      if (edge.data.contextPassMode === 'session-carry') return edge;
      changed = true;
      return {
        ...edge,
        data: {
          ...edge.data,
          contextPassMode: 'session-carry' as const,
        },
      };
    }
    if (!consumedSet.has(edge.source) && edge.data.isCrossLink !== true) return edge;
    const usedRefKind = usedRefKindForNode(sourceNode);
    if (
      edge.data.isUsedReference === true
      && edge.data.usedRefKind === usedRefKind
      && edge.data.contextPassMode === 'output-citation'
    ) {
      return edge;
    }
    changed = true;
    return {
      ...edge,
      data: {
        ...edge.data,
        isCrossLink: true,
        isUsedReference: true,
        usedRefKind,
        contextPassMode: 'output-citation' as const,
      },
    };
  });
  return changed ? next : edges;
}
