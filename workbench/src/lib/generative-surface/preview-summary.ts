import {
  PHYTORY_ARTIFACT_FENCE_LANG,
  parsePhytoryArtifactDescriptor,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  parsePhytoryUiFenceInfo,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import { parseSafeMarkdown } from '../materials/safe-markdown.ts';
import type { WorkbenchLocale } from '../settings.ts';
import { DEFAULT_EXPLORATION_CATALOG } from './GenerativeSurface.tsx';
import { evaluateSurface } from './evaluator.ts';
import type { EvaluatedSurfaceNode } from './types.ts';

export type GenerativePreviewTone = 'neutral' | 'ok' | 'warn' | 'danger';

export interface GenerativePreviewKpi {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly delta?: string;
  readonly tone?: GenerativePreviewTone;
}

export interface GenerativePreviewStateItem {
  readonly label: string;
  readonly value: string;
}

export interface GenerativeBlockPreviewSummary {
  readonly kind: 'phytory-ui' | 'phytory-artifact';
  readonly blockIndex: number;
  readonly title: string;
  readonly viewId?: string;
  readonly artifactId?: string;
  readonly kpis: readonly GenerativePreviewKpi[];
  readonly stateItems: readonly GenerativePreviewStateItem[];
  readonly subtitle?: string;
}

const MAX_PREVIEW_KPIS = 3;
const MAX_PREVIEW_STATES = 3;
const MAX_SUBTITLE_CHARS = 88;

function formatPreviewScalar(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    return Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString();
  }
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'string') return val.trim() || '—';
  return JSON.stringify(val);
}

function clampPreviewText(raw: string | undefined, maxChars: number): string | undefined {
  if (!raw) return undefined;
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`;
}

function resolveOptionDisplayLabel(
  options: readonly unknown[] | undefined,
  currentValue: unknown,
): string | undefined {
  const normalizedOptions: Array<{ value: string; label: string }> = [];
  if (Array.isArray(options)) {
    for (const opt of options) {
      if (typeof opt === 'string' || typeof opt === 'number') {
        const s = String(opt);
        normalizedOptions.push({ value: s, label: s });
      } else if (opt && typeof opt === 'object') {
        const rec = opt as Record<string, unknown>;
        if ((typeof rec.value === 'string' || typeof rec.value === 'number') && typeof rec.label === 'string') {
          normalizedOptions.push({ value: String(rec.value), label: rec.label });
        }
      }
    }
  }
  if (currentValue !== undefined && currentValue !== null && String(currentValue) !== '') {
    const strVal = String(currentValue);
    const match = normalizedOptions.find((opt) => opt.value === strVal || opt.label === strVal);
    return match ? match.label : formatPreviewScalar(currentValue);
  }
  return normalizedOptions[0]?.label;
}

function collectEvaluatedNodesInOrder(
  rootIds: readonly string[],
  nodeMap: ReadonlyMap<string, EvaluatedSurfaceNode>,
): EvaluatedSurfaceNode[] {
  const ordered: EvaluatedSurfaceNode[] = [];
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodeMap.get(id);
    if (!node) return;
    ordered.push(node);
    for (const childId of node.children) {
      visit(childId);
    }
  };
  for (const rootId of rootIds) {
    visit(rootId);
  }
  for (const [id] of nodeMap.entries()) {
    visit(id);
  }
  return ordered;
}

function asTone(value: unknown): GenerativePreviewTone | undefined {
  if (value === 'neutral' || value === 'ok' || value === 'warn' || value === 'danger') {
    return value;
  }
  return undefined;
}

/**
 * Extract a deterministic, height-safe compact summary (title, core KPIs, active filter/state)
 * from a `phytory-ui` fence without mounting the interactive widget tree on 408px Canvas cards.
 */
export function extractPhytoryUiPreviewSummary(
  code: string,
  fenceInfo: { viewId?: string | null; title?: string | null },
  blockIndex: number,
  locale: WorkbenchLocale = 'zh',
): GenerativeBlockPreviewSummary {
  const en = locale === 'en';
  const defaultTitle = en ? 'Generative Exploration' : '生成式探索块';
  const evaluation = evaluateSurface(
    { kind: 'phytory-ui', code, isStreaming: false },
    DEFAULT_EXPLORATION_CATALOG,
  );

  let derivedTitle = clampPreviewText(fenceInfo.title ?? undefined, 64);
  const kpis: GenerativePreviewKpi[] = [];
  const kvFallbackKpis: GenerativePreviewKpi[] = [];
  const stateItems: GenerativePreviewStateItem[] = [];
  const secondaryStates: GenerativePreviewStateItem[] = [];
  let subtitle: string | undefined;

  if (evaluation.status === 'ready') {
    const orderedNodes = collectEvaluatedNodesInOrder(evaluation.rootIds, evaluation.nodes);
    for (const node of orderedNodes) {
      const props = (node.props && typeof node.props === 'object'
        ? (node.props as Record<string, unknown>)
        : {}) as Record<string, unknown>;

      switch (node.blockName) {
        case 'KpiStrip': {
          if (!derivedTitle && typeof props.subtitle === 'string') {
            derivedTitle = clampPreviewText(props.subtitle, 64);
          }
          if (Array.isArray(props.items)) {
            for (const rawItem of props.items) {
              if (kpis.length >= MAX_PREVIEW_KPIS) break;
              if (!rawItem || typeof rawItem !== 'object') continue;
              const item = rawItem as Record<string, unknown>;
              if (typeof item.label !== 'string' || item.value === undefined) continue;
              kpis.push({
                label: item.label,
                value: formatPreviewScalar(item.value),
                ...(typeof item.unit === 'string' && item.unit ? { unit: item.unit } : {}),
                ...(item.delta !== undefined ? { delta: formatPreviewScalar(item.delta) } : {}),
                ...(asTone(item.tone) ? { tone: asTone(item.tone) } : {}),
              });
            }
          }
          break;
        }
        case 'Metric': {
          if (kpis.length < MAX_PREVIEW_KPIS && typeof props.label === 'string' && props.value !== undefined) {
            kpis.push({
              label: props.label,
              value: formatPreviewScalar(props.value),
              ...(typeof props.unit === 'string' && props.unit ? { unit: props.unit } : {}),
              ...(props.delta !== undefined ? { delta: formatPreviewScalar(props.delta) } : {}),
              ...(asTone(props.tone) ? { tone: asTone(props.tone) } : {}),
            });
          }
          break;
        }
        case 'KeyValueList': {
          if (!derivedTitle && typeof props.title === 'string') {
            derivedTitle = clampPreviewText(props.title, 64);
          }
          if (Array.isArray(props.items)) {
            for (const rawItem of props.items) {
              if (kvFallbackKpis.length >= MAX_PREVIEW_KPIS) break;
              if (!rawItem || typeof rawItem !== 'object') continue;
              const item = rawItem as Record<string, unknown>;
              if (typeof item.label !== 'string') continue;
              kvFallbackKpis.push({
                label: item.label,
                value: formatPreviewScalar(item.value),
              });
            }
          }
          break;
        }
        case 'FilterSelect':
        case 'ToggleGroup': {
          if (stateItems.length < MAX_PREVIEW_STATES && typeof props.label === 'string') {
            const stateVar = props.stateVar && typeof props.stateVar === 'object'
              ? (props.stateVar as { value?: unknown })
              : null;
            const displayVal = resolveOptionDisplayLabel(
              Array.isArray(props.options) ? props.options : undefined,
              stateVar?.value,
            );
            if (displayVal) {
              stateItems.push({ label: props.label, value: displayVal });
            }
          }
          break;
        }
        case 'Slider': {
          if (stateItems.length < MAX_PREVIEW_STATES && typeof props.label === 'string') {
            const stateVar = props.stateVar && typeof props.stateVar === 'object'
              ? (props.stateVar as { value?: unknown })
              : null;
            const rawNum = typeof stateVar?.value === 'number' && Number.isFinite(stateVar.value)
              ? stateVar.value
              : (typeof props.min === 'number' && Number.isFinite(props.min) ? props.min : null);
            if (rawNum !== null) {
              const unit = typeof props.unit === 'string' && props.unit.trim() ? props.unit.trim() : '';
              const formatted = formatPreviewScalar(rawNum);
              stateItems.push({
                label: props.label,
                value: unit ? `${formatted} ${unit}` : formatted,
              });
            }
          }
          break;
        }
        case 'SearchInput': {
          if (typeof props.label === 'string') {
            const stateVar = props.stateVar && typeof props.stateVar === 'object'
              ? (props.stateVar as { value?: unknown })
              : null;
            const query = typeof stateVar?.value === 'string'
              ? clampPreviewText(stateVar.value, 24)
              : undefined;
            if (query) {
              if (stateItems.length < MAX_PREVIEW_STATES) {
                stateItems.push({ label: props.label, value: query });
              }
            } else if (secondaryStates.length < MAX_PREVIEW_STATES) {
              secondaryStates.push({
                label: props.label,
                value: en ? 'All' : '全部',
              });
            }
          }
          break;
        }
        case 'Switch': {
          if (stateItems.length < MAX_PREVIEW_STATES && typeof props.label === 'string') {
            const stateVar = props.stateVar && typeof props.stateVar === 'object'
              ? (props.stateVar as { value?: unknown })
              : null;
            const checked = Boolean(stateVar?.value);
            stateItems.push({
              label: props.label,
              value: checked ? (en ? 'On' : '开') : (en ? 'Off' : '关'),
            });
          }
          break;
        }
        case 'Tabs': {
          if (stateItems.length < MAX_PREVIEW_STATES && Array.isArray(props.tabs) && props.tabs.length > 0) {
            const tabNodes = props.tabs
              .map((cid) => (typeof cid === 'string' ? evaluation.nodes.get(cid) : undefined))
              .filter((t): t is EvaluatedSurfaceNode => Boolean(t && t.blockName === 'TabItem'));
            if (tabNodes.length > 0) {
              const stateVar = props.stateVar && typeof props.stateVar === 'object'
                ? (props.stateVar as { value?: unknown })
                : null;
              const boundId = stateVar?.value !== undefined && stateVar?.value !== null
                ? String(stateVar.value)
                : undefined;
              const activeTab = tabNodes.find((t) => (t.props as { id?: string }).id === boundId) ?? tabNodes[0];
              const activeLabel = (activeTab.props as { label?: string }).label;
              if (activeLabel) {
                const tabLabel = typeof props.ariaLabel === 'string' && props.ariaLabel.trim()
                  ? props.ariaLabel.trim()
                  : (en ? 'View' : '视图');
                stateItems.push({
                  label: tabLabel,
                  value: tabNodes.length > 1 ? `${activeLabel} (${tabNodes.length})` : activeLabel,
                });
              }
            }
          }
          break;
        }
        case 'Callout': {
          if (!derivedTitle && typeof props.title === 'string') {
            derivedTitle = clampPreviewText(props.title, 64);
          }
          if (!subtitle) {
            subtitle = clampPreviewText(
              typeof props.body === 'string' && props.body.trim()
                ? props.body
                : (typeof props.title === 'string' ? props.title : undefined),
              MAX_SUBTITLE_CHARS,
            );
          }
          break;
        }
        case 'SimpleChart': {
          if (!derivedTitle && typeof props.title === 'string') {
            derivedTitle = clampPreviewText(props.title, 64);
          }
          if (secondaryStates.length < MAX_PREVIEW_STATES) {
            const chartType = typeof props.chartType === 'string' ? props.chartType : 'chart';
            const count = Array.isArray(props.data) ? props.data.length : null;
            secondaryStates.push({
              label: en ? 'Chart' : '图表',
              value: count !== null ? `${chartType} · ${count}` : chartType,
            });
          }
          break;
        }
        case 'SpecChart': {
          const specTitle = props.spec && typeof props.spec === 'object'
            ? (props.spec as { title?: unknown }).title
            : undefined;
          const titleCandidate = typeof props.title === 'string'
            ? props.title
            : (typeof specTitle === 'string' ? specTitle : undefined);
          if (!derivedTitle && titleCandidate) {
            derivedTitle = clampPreviewText(titleCandidate, 64);
          }
          if (secondaryStates.length < MAX_PREVIEW_STATES) {
            secondaryStates.push({
              label: en ? 'Chart' : '图表',
              value: clampPreviewText(titleCandidate, 32) ?? (en ? 'SpecChart' : '规格图表'),
            });
          }
          break;
        }
        case 'DataTable': {
          if (!derivedTitle && typeof props.caption === 'string') {
            derivedTitle = clampPreviewText(props.caption, 64);
          }
          if (secondaryStates.length < MAX_PREVIEW_STATES) {
            const rowCount = Array.isArray(props.rows) ? props.rows.length : null;
            secondaryStates.push({
              label: en ? 'Table' : '数据表',
              value: rowCount !== null
                ? (en ? `${rowCount} rows` : `${rowCount} 行`)
                : (en ? 'Workspace slice' : '工作区数据切片'),
            });
          }
          break;
        }
        case 'RankedList': {
          if (secondaryStates.length < MAX_PREVIEW_STATES && Array.isArray(props.items)) {
            secondaryStates.push({
              label: en ? 'Ranked' : '排序条目',
              value: en ? `${props.items.length} items` : `${props.items.length} 项`,
            });
          }
          break;
        }
        case 'Viewport3D': {
          if (!derivedTitle && typeof props.title === 'string') {
            derivedTitle = clampPreviewText(props.title, 64);
          }
          if (secondaryStates.length < MAX_PREVIEW_STATES) {
            secondaryStates.push({
              label: '3D',
              value: clampPreviewText(typeof props.title === 'string' ? props.title : undefined, 28) ?? 'Viewport',
            });
          }
          break;
        }
        case 'MediaCompare': {
          if (!derivedTitle && typeof props.caption === 'string') {
            derivedTitle = clampPreviewText(props.caption, 64);
          }
          if (secondaryStates.length < MAX_PREVIEW_STATES) {
            secondaryStates.push({
              label: en ? 'Compare' : '对比',
              value: en ? 'Before / After' : '双图对比',
            });
          }
          break;
        }
        default:
          break;
      }
    }
  }

  const finalKpis = kpis.length > 0 ? kpis : kvFallbackKpis;
  const finalStates = stateItems.length > 0 ? stateItems : secondaryStates.slice(0, 2);

  return {
    kind: 'phytory-ui',
    blockIndex,
    title: derivedTitle ?? defaultTitle,
    ...(fenceInfo.viewId ? { viewId: fenceInfo.viewId } : {}),
    kpis: finalKpis,
    stateItems: finalStates,
    ...(finalKpis.length === 0 && finalStates.length === 0 && subtitle ? { subtitle } : {}),
  };
}

/**
 * Extract a deterministic compact preview summary from a `phytory-artifact` fence.
 */
export function extractPhytoryArtifactPreviewSummary(
  code: string,
  blockIndex: number,
  locale: WorkbenchLocale = 'zh',
): GenerativeBlockPreviewSummary {
  const en = locale === 'en';
  const defaultTitle = en ? 'Generative Micro-App' : '生成式微应用';
  const parsed = parsePhytoryArtifactDescriptor(code);
  if (!parsed.ok) {
    return {
      kind: 'phytory-artifact',
      blockIndex,
      title: defaultTitle,
      kpis: [],
      stateItems: [],
    };
  }
  const desc = parsed.descriptor;
  const subtitle = clampPreviewText(desc.subtitle || desc.description, MAX_SUBTITLE_CHARS);
  return {
    kind: 'phytory-artifact',
    blockIndex,
    title: clampPreviewText(desc.title, 64) ?? defaultTitle,
    artifactId: desc.artifactId,
    ...(desc.viewId ? { viewId: desc.viewId } : {}),
    kpis: [],
    stateItems: [],
    ...(subtitle ? { subtitle } : {}),
  };
}

/**
 * Scan markdown and extract compact preview summaries for every `phytory-ui` and
 * `phytory-artifact` fence in document order.
 */
export function extractMarkdownGenerativePreviews(
  markdown: string,
  locale: WorkbenchLocale = 'zh',
): GenerativeBlockPreviewSummary[] {
  if (!markdown) return [];
  const lower = markdown.toLowerCase();
  if (!lower.includes('phytory-ui') && !lower.includes(PHYTORY_ARTIFACT_FENCE_LANG)) {
    return [];
  }
  const blocks = parseSafeMarkdown(markdown);
  const out: GenerativeBlockPreviewSummary[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.type !== 'code') continue;
    const cleanLang = block.lang.trim().toLowerCase();
    if (cleanLang === PHYTORY_ARTIFACT_FENCE_LANG) {
      out.push(extractPhytoryArtifactPreviewSummary(block.code, i, locale));
      continue;
    }
    const fenceInfo = parsePhytoryUiFenceInfo(block.lang);
    if (fenceInfo.isPhytoryUi) {
      out.push(extractPhytoryUiPreviewSummary(block.code, fenceInfo, i, locale));
    }
  }
  return out;
}

/**
 * Strip `phytory-ui` and `phytory-artifact` fenced code bodies so prose line-count clamping
 * on 408px Thought Nodes measures natural prose rather than raw DSL lines.
 */
export function stripGenerativeFencesForLineCount(markdown: string): string {
  if (!markdown) return '';
  const lower = markdown.toLowerCase();
  if (!lower.includes('phytory-ui') && !lower.includes(PHYTORY_ARTIFACT_FENCE_LANG)) {
    return markdown;
  }
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let skipMarker: string | null = null;
  for (const line of lines) {
    if (skipMarker !== null) {
      const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1][0] === skipMarker[0] && closeMatch[1].length >= skipMarker.length) {
        skipMarker = null;
      }
      continue;
    }
    const openMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*(?:phytory-ui|phytory-artifact)(?:\s.*)?$/i.exec(line);
    if (openMatch) {
      skipMarker = openMatch[1];
      continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}
