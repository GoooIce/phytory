// Pure recall/highlight/context projections. The recall route renders these;
// the canvas and the prompt builder are not recomputed or mutated here.

import { partitionContext } from './graph.ts';
import {
  nodeLabel,
  noteText,
  type WorkbenchEdge,
  type WorkbenchHighlight,
  type WorkbenchNode,
} from './model.ts';

export interface HighlightEntry {
  id: string;
  nodeId: string;
  nodeLabel: string;
  text: string;
  at?: string;
}

export interface RecallHit {
  id: string;
  nodeId: string;
  label: string;
  snippet: string;
}

export interface MemoryHit {
  id: string;
  text: string;
}

export interface ContextLayerNode {
  id: string;
  label: string;
  kind: string;
  text: string;
  tokenCount: number;
}

export interface ContextComposition {
  nodeId: string;
  label: string;
  question: string;
  response: string;
  materials: ContextLayerNode[];
  chain: ContextLayerNode[];
  references: ContextLayerNode[];
  tokenEstimate: number;
  text: string;
}

export function collectHighlights(nodes: WorkbenchNode[]): HighlightEntry[] {
  return nodes.flatMap((node) => (node.data.highlights as WorkbenchHighlight[] | undefined ?? []).map((highlight) => ({
    id: highlight.id,
    nodeId: node.id,
    nodeLabel: nodeLabel(node.data),
    text: highlight.text,
    ...(highlight.at === undefined ? {} : { at: highlight.at }),
  })));
}

/** Time is newest first; node order follows the graph so groups stay stable. */
export function sortHighlights(entries: HighlightEntry[], mode: 'time' | 'node'): HighlightEntry[] {
  if (mode === 'node') return [...entries];
  return [...entries].sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''));
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function snippet(text: string, query: string): string {
  const flat = normalize(text);
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return flat.slice(0, 160);
  const start = Math.max(0, at - 36);
  return `${start > 0 ? '…' : ''}${flat.slice(start, at + query.length + 96)}${at + query.length + 96 < flat.length ? '…' : ''}`;
}

export function searchCanvas(nodes: WorkbenchNode[], query: string, limit = 12): RecallHit[] {
  const needle = query.trim();
  if (needle === '') return [];
  const hits: RecallHit[] = [];
  for (const node of nodes) {
    if (node.data.kind === 'frame') continue;
    const highlights = collectHighlights([node]).map((entry) => entry.text);
    const haystack = [
      node.data.question,
      node.data.response,
      node.data.summary,
      node.data.topic,
      node.data.evidenceSummary,
      ...highlights,
    ].join('\n');
    if (!haystack.toLowerCase().includes(needle.toLowerCase())) continue;
    hits.push({
      id: `canvas:${node.id}`,
      nodeId: node.id,
      label: nodeLabel(node.data),
      snippet: snippet(haystack, needle),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

function memoryText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  for (const key of ['text', 'summary', 'content', 'title']) {
    if (typeof record[key] === 'string' && record[key] !== '') return record[key];
  }
  return '';
}

function memoryEntries(value: unknown): unknown[] {
  const record = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
  return Array.isArray(value)
    ? value
    : Array.isArray(record?.memories) ? record.memories : [];
}

export function searchMemories(value: unknown, query: string, limit = 12): MemoryHit[] {
  const needle = query.trim();
  if (needle === '') return [];
  const hits: MemoryHit[] = [];
  memoryEntries(value).forEach((entry, index) => {
    const textValue = memoryText(entry);
    if (textValue === '' || !textValue.toLowerCase().includes(needle.toLowerCase())) return;
    const source = entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? entry as Record<string, unknown>
      : null;
    const id = typeof source?.id === 'string' ? source.id : `memory-${index}`;
    hits.push({ id, text: textValue });
  });
  return hits.slice(0, limit);
}

/** Read-only topic tags carried by memory entries; no inference from text. */
export function memoryTopics(value: unknown): string[] {
  const topics = new Set<string>();
  for (const entry of memoryEntries(value)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    for (const key of ['topic', 'category']) {
      if (typeof record[key] === 'string' && record[key].trim() !== '') topics.add(record[key].trim());
    }
    if (Array.isArray(record.tags)) {
      for (const tag of record.tags) {
        if (typeof tag === 'string' && tag.trim() !== '') topics.add(tag.trim());
      }
    }
  }
  return [...topics];
}

function layerNode(node: WorkbenchNode, text: string): ContextLayerNode {
  return {
    id: node.id,
    label: nodeLabel(node.data),
    kind: node.data.kind,
    text,
    tokenCount: node.data.tokenCount,
  };
}

/** The same layered walk the canvas uses: materials, mainline, references. */
export function contextComposition(
  nodeId: string,
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): ContextComposition | null {
  const node = nodes.find((entry) => entry.id === nodeId);
  if (node === undefined || node.data.kind === 'frame') return null;
  const partition = partitionContext(nodeId, nodes, edges);
  const materials = partition.materials.map((entry) => layerNode(
    entry,
    noteText([entry.data.question, entry.data.response].filter(Boolean).join('\n')),
  ));
  const chain = partition.mainline.map((entry) => layerNode(
    entry,
    [entry.data.question === '' ? '' : `Q: ${entry.data.question}`, entry.data.response === '' ? '' : `A: ${entry.data.response}`]
      .filter(Boolean)
      .join('\n'),
  ));
  const references = partition.references.map((entry) => layerNode(entry.source, entry.source.data.response || entry.source.data.question));
  const unique = new Map([...materials, ...chain, ...references].map((entry) => [entry.id, entry]));
  const tokenEstimate = [...unique.values()].reduce((sum, entry) => sum + entry.tokenCount, 0);
  const lines = [
    `# 上下文组成：${nodeLabel(node.data)}`,
    '',
    '[材料]',
    ...materials.map((entry) => `- ${entry.label}: ${entry.text}`),
    '',
    '[主链]',
    ...chain.map((entry, index) => `${index + 1}. ${entry.label}\n${entry.text}`),
    '',
    '[引用]',
    ...references.map((entry) => `- ${entry.label}: ${entry.text}`),
    '',
    '[当前节点]',
    node.data.question === '' ? '' : `Q: ${node.data.question}`,
    node.data.response === '' ? '' : `A: ${node.data.response}`,
  ];
  return {
    nodeId: node.id,
    label: nodeLabel(node.data),
    question: node.data.question,
    response: node.data.response,
    materials,
    chain,
    references,
    tokenEstimate,
    text: lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n').trim(),
  };
}
