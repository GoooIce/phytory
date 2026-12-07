import {
  DEFAULT_AUDIENCE_EXPORT_OPTIONS,
  evaluateLocalRedactionGate,
  filterAudienceExportMedia,
  isBlockedRawMediaPath,
  resolveAudienceExportMediaPolicy,
  type AudienceExportMediaItem,
  type AudienceExportMediaPolicy,
} from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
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
  includeRedactedMedia?: boolean;
  extraMediaItems?: readonly AudienceExportMediaItem[];
}

export interface AudienceExportBriefResult {
  filename: string;
  markdown: string;
  policy: AudienceExportMediaPolicy;
  included: AudienceExportMediaItem[];
  excluded: AudienceExportMediaItem[];
  includedRedactedMedia: AudienceExportMediaItem[];
  excludedRawMedia: AudienceExportMediaItem[];
  excludedRedactedMedia: AudienceExportMediaItem[];
}

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function normalizeMediaItem(raw: unknown, fallbackId: string): AudienceExportMediaItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const path = typeof obj.path === 'string' && obj.path.trim()
    ? obj.path.trim()
    : (typeof obj.src === 'string' && obj.src.trim() ? obj.src.trim() : undefined);
  const name = typeof obj.name === 'string' && obj.name.trim()
    ? obj.name.trim()
    : (typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : undefined);
  if (!path && !name) return null;
  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : fallbackId,
    ...(path ? { path } : {}),
    ...(name ? { name } : {}),
    ...(typeof obj.mimeType === 'string' && obj.mimeType.trim() ? { mimeType: obj.mimeType.trim() } : {}),
    ...(typeof obj.kind === 'string' && obj.kind.trim() ? { kind: obj.kind.trim() } : {}),
    // Strict opt-in: ONLY explicitly marked `redacted: true` media can ever qualify as redacted.
    redacted: obj.redacted === true,
  };
}

/**
 * Extract candidate export items (text brief + any 2D media descriptors) from a
 * Workspace Report Stage card without inventing `redacted: true` flags.
 */
export function collectReportCardAudienceExportMedia(
  card: ReportStageCard,
  extraMediaItems: readonly AudienceExportMediaItem[] = [],
): AudienceExportMediaItem[] {
  const items: AudienceExportMediaItem[] = [
    {
      id: `${card.id}:brief`,
      path: `${card.id}.md`,
      name: card.title,
      kind: 'markdown',
      redacted: true,
    },
  ];
  const seen = new Set<string>();
  const pushUnique = (item: AudienceExportMediaItem | null) => {
    if (!item) return;
    const key = `${item.id ?? ''}|${(item.path ?? item.name ?? '').toLowerCase()}|${item.redacted === true ? '1' : '0'}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  const provMedia = card.provenance && typeof card.provenance === 'object'
    ? (card.provenance as Record<string, unknown>).mediaItems
    : undefined;
  if (Array.isArray(provMedia)) {
    provMedia.forEach((raw, idx) => pushUnique(normalizeMediaItem(raw, `${card.id}:prov-media-${idx}`)));
  }

  for (const block of card.blocks ?? []) {
    const payload = block.payload && typeof block.payload === 'object' && !Array.isArray(block.payload)
      ? (block.payload as Record<string, unknown>)
      : null;
    if (payload) {
      for (const key of ['mediaItems', 'media', 'images']) {
        const list = payload[key];
        if (Array.isArray(list)) {
          list.forEach((raw, idx) => pushUnique(normalizeMediaItem(raw, `${block.id}:${key}-${idx}`)));
        }
      }
      if (typeof payload.imagePath === 'string' || typeof payload.mediaPath === 'string') {
        pushUnique(
          normalizeMediaItem(
            {
              id: `${block.id}:media`,
              path: (payload.imagePath ?? payload.mediaPath) as string,
              name: block.title,
              redacted: payload.redacted === true,
            },
            `${block.id}:media`,
          ),
        );
      }
    }
    const mdText = typeof block.markdown === 'string' ? block.markdown : '';
    if (mdText.includes('![')) {
      let matchIdx = 0;
      for (const match of mdText.matchAll(MARKDOWN_IMAGE_RE)) {
        const alt = match[1]?.trim();
        const target = match[2]?.trim();
        if (target) {
          pushUnique({
            id: `${block.id}:md-img-${matchIdx}`,
            path: target,
            ...(alt ? { name: alt } : {}),
            redacted: false,
          });
          matchIdx += 1;
        }
      }
    }
  }

  for (let i = 0; i < extraMediaItems.length; i += 1) {
    pushUnique(normalizeMediaItem(extraMediaItems[i], `extra-media-${i}`));
  }

  return items;
}

function sanitizeBriefText(text: string): string {
  const withoutMdImages = text.replace(MARKDOWN_IMAGE_RE, (_full, _alt, target: string) => {
    const check = isBlockedRawMediaPath(target);
    return check.blocked ? `[LOCAL_MEDIA_OMITTED:${check.extension ?? 'image'}]` : _full;
  });
  return evaluateLocalRedactionGate({ text: withoutMdImages }).redactedText;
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
 * Build a sanitized audience-facing Markdown brief enforcing ADR-0022 §4:
 * - Defaults `includeRedactedMedia` to `false`.
 * - Raw unredacted 2D media is unconditionally excluded (`includeRawUnredactedMedia: false`).
 * - Redacted 2D media is included ONLY when explicitly opted in (`includeRedactedMedia: true`).
 */
export function buildAudienceExportBrief(input: BuildAudienceExportBriefInput): AudienceExportBriefResult {
  const isEn = input.locale === 'en';
  const requestedOptIn = input.includeRedactedMedia ?? DEFAULT_AUDIENCE_EXPORT_OPTIONS.includeRedactedMedia;
  const policy = resolveAudienceExportMediaPolicy({ includeRedactedMedia: requestedOptIn });
  const candidates = collectReportCardAudienceExportMedia(input.card, input.extraMediaItems);
  const { included, excluded } = filterAudienceExportMedia(candidates, policy);

  const includedRedactedMedia = included.filter((item) =>
    item.redacted === true
    && isBlockedRawMediaPath(item.path || item.name || '', item.mimeType || '', item.kind || '').blocked,
  );
  const excludedRawMedia = excluded.filter((item) => item.redacted !== true);
  const excludedRedactedMedia = excluded.filter((item) => item.redacted === true);

  const lines: string[] = [];
  lines.push(`# ${sanitizeBriefText(input.card.title)}`);
  if (input.card.subtitle || input.card.description) {
    lines.push('');
    lines.push(sanitizeBriefText(input.card.subtitle || input.card.description || ''));
  }

  const metaParts: string[] = [];
  if (input.focusedEntity) {
    const label = input.focusedEntity.label || `${input.focusedEntity.key}=${input.focusedEntity.value}`;
    metaParts.push(`${isEn ? 'Focused' : '聚焦对象'}: ${sanitizeBriefText(label)}`);
  }
  if (input.activeFilters && Object.keys(input.activeFilters).length > 0) {
    const summary = Object.entries(input.activeFilters)
      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : typeof v === 'object' && v ? JSON.stringify(v) : String(v)}`)
      .join('; ');
    metaParts.push(`${isEn ? 'Filters' : '口径筛选'}: ${sanitizeBriefText(summary)}`);
  }
  if (metaParts.length > 0) {
    lines.push('');
    lines.push(`> ${metaParts.join(' | ')}`);
  }

  for (const block of input.card.blocks ?? []) {
    const blockTitle = block.title ? sanitizeBriefText(block.title) : '';
    const payloadSummary = block.payload && typeof block.payload === 'object' && !Array.isArray(block.payload)
      && typeof (block.payload as Record<string, unknown>).summary === 'string'
      ? ((block.payload as Record<string, unknown>).summary as string).trim()
      : '';
    const blockBody = typeof block.markdown === 'string' && block.markdown.trim()
      ? sanitizeBriefText(block.markdown.trim())
      : (payloadSummary ? sanitizeBriefText(payloadSummary) : '');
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
    lines.push(`| ${cols.map((c) => sanitizeBriefText(String(c))).join(' | ')} |`);
    lines.push(`| ${cols.map(() => '---').join(' | ')} |`);
    for (const row of input.card.table.rows.slice(0, 20)) {
      const cells = cols.map((col, idx) => {
        const rawCell = Array.isArray(row)
          ? row[idx]
          : (row && typeof row === 'object' ? (row as Record<string, unknown>)[col] : '');
        return sanitizeBriefText(rawCell === null || rawCell === undefined ? '' : String(rawCell)).replace(/\|/g, '\\|');
      });
      lines.push(`| ${cells.join(' | ')} |`);
    }
  }

  if (policy.includeRedactedMedia && includedRedactedMedia.length > 0) {
    lines.push('');
    lines.push(`## ${isEn ? 'Included Redacted 2D Media (Explicit Opt-In)' : '已显式包含的脱敏二维附图'}`);
    lines.push('');
    for (const media of includedRedactedMedia) {
      const label = media.name || media.path || media.id || 'redacted-media';
      lines.push(`- ${label}${media.path && media.path !== label ? ` (\`${media.path}\`)` : ''}`);
    }
  }

  lines.push('');
  lines.push('---');
  if (isEn) {
    lines.push(
      `Audience Export Policy: includeRedactedMedia=${String(policy.includeRedactedMedia)}, includeRawUnredactedMedia=false`
      + (excludedRawMedia.length > 0 ? ` (${excludedRawMedia.length} raw unredacted 2D media item(s) kept local-only)` : '')
      + (excludedRedactedMedia.length > 0 ? ` (${excludedRedactedMedia.length} redacted 2D media item(s) omitted by default)` : ''),
    );
  } else {
    lines.push(
      `受众导出策略：已脱敏二维原图=${policy.includeRedactedMedia ? '显式包含' : '默认排除'}，原始未脱敏二维媒体=始终仅本机保留`
      + (excludedRawMedia.length > 0 ? `（已强制排除 ${excludedRawMedia.length} 项原始未脱敏媒体）` : '')
      + (excludedRedactedMedia.length > 0 ? `（默认未包含 ${excludedRedactedMedia.length} 项已脱敏二维附图）` : ''),
    );
  }

  return {
    filename: `${safeSlug(input.card.id)}-audience-brief.md`,
    markdown: `${lines.join('\n')}\n`,
    policy,
    included,
    excluded,
    includedRedactedMedia,
    excludedRawMedia,
    excludedRedactedMedia,
  };
}
