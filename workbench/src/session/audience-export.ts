import type {
  FocusedEntityRef,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface BuildAudienceExportBriefInput {
  card: ReportStageCard;
  locale: WorkbenchLocale;
  workspaceId?: string | null;
  focusedEntity?: FocusedEntityRef | null;
  activeFilters?: Record<string, ReportFilterValue>;
}

export interface AudienceExportBriefResult {
  filename: string;
  markdown: string;
}

function safeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'audience-brief';
}

/**
 * Build an audience-facing Markdown brief from a Workspace Report Stage card.
 */
export function buildAudienceExportBrief(input: BuildAudienceExportBriefInput): AudienceExportBriefResult {
  const isEn = input.locale === 'en';
  const lines: string[] = [];
  lines.push(`# ${input.card.title}`);
  if (input.card.subtitle || input.card.description) {
    lines.push('');
    lines.push(input.card.subtitle || input.card.description || '');
  }

  const metaParts: string[] = [];
  if (input.focusedEntity) {
    const label = input.focusedEntity.label || `${input.focusedEntity.key}=${input.focusedEntity.value}`;
    metaParts.push(`${isEn ? 'Focused' : '聚焦对象'}: ${label}`);
  }
  if (input.activeFilters && Object.keys(input.activeFilters).length > 0) {
    const summary = Object.entries(input.activeFilters)
      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : typeof v === 'object' && v ? JSON.stringify(v) : String(v)}`)
      .join('; ');
    metaParts.push(`${isEn ? 'Filters' : '口径筛选'}: ${summary}`);
  }
  if (metaParts.length > 0) {
    lines.push('');
    lines.push(`> ${metaParts.join(' | ')}`);
  }

  for (const block of input.card.blocks ?? []) {
    const blockTitle = block.title ?? '';
    const payloadSummary = block.payload && typeof block.payload === 'object' && !Array.isArray(block.payload)
      && typeof (block.payload as Record<string, unknown>).summary === 'string'
      ? ((block.payload as Record<string, unknown>).summary as string).trim()
      : '';
    const blockBody = typeof block.markdown === 'string' && block.markdown.trim()
      ? block.markdown.trim()
      : payloadSummary;
    if (!blockTitle && !blockBody) continue;
    lines.push('');
    if (blockTitle) lines.push(`## ${blockTitle}`);
    if (blockBody) {
      if (blockTitle) lines.push('');
      lines.push(blockBody);
    }
  }

  if (input.card.table && input.card.table.columns.length > 0 && input.card.table.rows.length > 0) {
    const cols = input.card.table.columns.slice(0, 8);
    lines.push('');
    lines.push(`## ${isEn ? 'Summary Table' : '摘要数据表'}`);
    lines.push('');
    lines.push(`| ${cols.map((c) => String(c)).join(' | ')} |`);
    lines.push(`| ${cols.map(() => '---').join(' | ')} |`);
    for (const row of input.card.table.rows.slice(0, 20)) {
      const cells = cols.map((col, idx) => {
        const rawCell = Array.isArray(row)
          ? row[idx]
          : (row && typeof row === 'object' ? (row as Record<string, unknown>)[col] : '');
        return (rawCell === null || rawCell === undefined ? '' : String(rawCell)).replace(/\|/g, '\\|');
      });
      lines.push(`| ${cells.join(' | ')} |`);
    }
  }

  return {
    filename: `${safeSlug(input.card.id)}-audience-brief.md`,
    markdown: `${lines.join('\n')}\n`,
  };
}
