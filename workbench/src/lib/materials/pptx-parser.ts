import {
  OoxmlZipError,
  findChildren,
  findDescendants,
  findFirstChild,
  getZipEntry,
  inferImageMimeType,
  parseRelationships,
  parseXmlDocument,
  readZipEntries,
  type OoxmlRelationship,
  type XmlNode,
} from './ooxml-zip.ts';
import type { MaterialOutlineItem, MaterialPageRange } from './types.ts';

const MAX_SLIDES = 500;
const MAX_SINGLE_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 48 * 1024 * 1024;

export interface PptxTextItem {
  blockIndex: number;
  text: string;
  level: number;
  isBullet: boolean;
}

export interface PptxTable {
  blockIndex: number;
  rows: string[][];
}

export interface PptxEmbeddedImage {
  id: string;
  path: string;
  mimeType: string;
  bytes: Uint8Array;
  alt: string;
}

export interface PptxUnsupportedMedia {
  id: string;
  path: string;
  alt: string;
  reason: string;
}

export interface ParsedPptxSlide {
  slideNumber: number;
  path: string;
  title: string;
  subtitle?: string;
  body: PptxTextItem[];
  tables: PptxTable[];
  images: PptxEmbeddedImage[];
  unsupportedMedia?: PptxUnsupportedMedia[];
  notes: string;
}

export interface ParsedPptxDocument {
  slides: ParsedPptxSlide[];
  slideCount: number;
  outline: MaterialOutlineItem[];
  notesCount: number;
  tableCount: number;
  imageCount: number;
  warnings: string[];
}

export function normalizePageRanges(
  ranges: readonly MaterialPageRange[] | undefined,
  maxPage?: number,
): MaterialPageRange[] {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const cap = typeof maxPage === 'number' && Number.isFinite(maxPage) && maxPage >= 1
    ? Math.floor(maxPage)
    : undefined;
  const cleaned: MaterialPageRange[] = [];
  for (const item of ranges) {
    if (!item || !Number.isFinite(item.start) || !Number.isFinite(item.end)) continue;
    let start = Math.max(1, Math.floor(Math.min(item.start, item.end)));
    let end = Math.max(1, Math.floor(Math.max(item.start, item.end)));
    if (cap !== undefined) {
      if (start > cap) continue;
      end = Math.min(end, cap);
    }
    cleaned.push({ start, end });
  }
  if (cleaned.length === 0) return [];
  cleaned.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
  const merged: MaterialPageRange[] = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = cleaned[i];
    if (curr.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function parsePageRangesInput(
  raw: string,
  maxPage: number,
): { ranges: MaterialPageRange[]; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ranges: [] };
  const cap = Math.max(1, Math.floor(maxPage));
  const tokens = trimmed.split(/[,，、;\s]+/).filter(Boolean);
  const ranges: MaterialPageRange[] = [];
  for (const token of tokens) {
    const match = /^(\d+)(?:\s*[-–—~]\s*(\d+))?$/.exec(token);
    if (!match) {
      return { ranges: [], error: `页码格式无效：「${token}」，示例：1-3, 5` };
    }
    const a = Number.parseInt(match[1], 10);
    const b = match[2] ? Number.parseInt(match[2], 10) : a;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1 || a > cap || b > cap) {
      return { ranges: [], error: `页码超出范围（共 ${cap} 页）：${token}` };
    }
    ranges.push({ start: Math.min(a, b), end: Math.max(a, b) });
  }
  return { ranges: normalizePageRanges(ranges, cap) };
}

export function isPageInRanges(
  ranges: readonly MaterialPageRange[] | undefined,
  page: number,
): boolean {
  if (!Array.isArray(ranges) || ranges.length === 0) return false;
  return ranges.some((r) => page >= r.start && page <= r.end);
}

export function togglePageInRanges(
  ranges: readonly MaterialPageRange[] | undefined,
  page: number,
  maxPage?: number,
): MaterialPageRange[] {
  const target = Math.floor(page);
  if (!Number.isSafeInteger(target) || target < 1) return normalizePageRanges(ranges, maxPage);
  const current = normalizePageRanges(ranges, maxPage);
  if (!isPageInRanges(current, target)) {
    return normalizePageRanges([...current, { start: target, end: target }], maxPage);
  }
  const next: MaterialPageRange[] = [];
  for (const r of current) {
    if (target < r.start || target > r.end) {
      next.push(r);
    } else {
      if (r.start < target) next.push({ start: r.start, end: target - 1 });
      if (r.end > target) next.push({ start: target + 1, end: r.end });
    }
  }
  return normalizePageRanges(next, maxPage);
}

export function formatPageRangesCompact(ranges: readonly MaterialPageRange[] | undefined): string {
  const normalized = normalizePageRanges(ranges);
  if (normalized.length === 0) return '';
  return normalized.map((r) => (r.end > r.start ? `${r.start}–${r.end}` : `${r.start}`)).join('、');
}

function relsPathForPart(partPath: string): { relsPath: string; baseDir: string } {
  const slash = partPath.lastIndexOf('/');
  const baseDir = slash >= 0 ? partPath.slice(0, slash + 1) : '';
  const filename = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return {
    relsPath: `${baseDir}_rels/${filename}.rels`,
    baseDir,
  };
}

function extractParagraphText(pNode: XmlNode): string {
  const parts: string[] = [];
  for (const child of pNode.children) {
    if (child.tag === 'r' || child.tag === 'fld') {
      for (const t of findChildren(child, 't')) {
        if (t.text) parts.push(t.text);
      }
    } else if (child.tag === 'br') {
      parts.push('\n');
    } else if (child.tag === 't') {
      if (child.text) parts.push(child.text);
    }
  }
  return parts.join('').replace(/\s+\n/g, '\n').trim();
}

function readPlaceholderType(spNode: XmlNode): string {
  const nvSpPr = findFirstChild(spNode, 'nvSpPr');
  const nvPr = nvSpPr ? findFirstChild(nvSpPr, 'nvPr') : undefined;
  const ph = nvPr ? findFirstChild(nvPr, 'ph') : undefined;
  return (ph?.attrs.type ?? '').toLowerCase();
}

function resolveOrderedSlidePaths(entries: Map<string, Uint8Array>): string[] {
  const presBytes = getZipEntry(entries, 'ppt/presentation.xml');
  if (presBytes) {
    const presRoot = parseXmlDocument(presBytes);
    const rels = parseRelationships(entries, 'ppt/_rels/presentation.xml.rels', 'ppt/');
    const sldIdLst = findFirstChild(presRoot, 'sldIdLst');
    if (sldIdLst) {
      const ordered: string[] = [];
      for (const sldId of findChildren(sldIdLst, 'sldId')) {
        const relId = sldId.attrs['r:id'] ?? sldId.attrs.id ?? '';
        const rel = relId ? rels.get(relId) : undefined;
        if (rel && !rel.isExternal && rel.resolvedPath && getZipEntry(entries, rel.resolvedPath)) {
          ordered.push(rel.resolvedPath);
        }
      }
      if (ordered.length > 0) return ordered;
    }
  }

  // Fallback: discover ppt/slides/slideN.xml sorted numerically
  const discovered: Array<{ idx: number; path: string }> = [];
  for (const key of entries.keys()) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key);
    if (m) discovered.push({ idx: Number.parseInt(m[1], 10), path: key });
  }
  discovered.sort((a, b) => a.idx - b.idx);
  return discovered.map((item) => item.path);
}

interface SlideMediaState {
  entries: Map<string, Uint8Array>;
  totalBytes: number;
  warnings: string[];
  counter: number;
}

function extractNotesText(
  entries: Map<string, Uint8Array>,
  slideRels: Map<string, OoxmlRelationship>,
  slideNumber: number,
): string {
  let notesPath = '';
  for (const rel of slideRels.values()) {
    if (!rel.isExternal && rel.type.toLowerCase().endsWith('/notesslide') && rel.resolvedPath) {
      notesPath = rel.resolvedPath;
      break;
    }
  }
  if (!notesPath) {
    notesPath = `ppt/notesSlides/notesSlide${slideNumber}.xml`;
  }
  const notesBytes = getZipEntry(entries, notesPath);
  if (!notesBytes) return '';
  const notesRoot = parseXmlDocument(notesBytes);
  const cSld = findFirstChild(notesRoot, 'cSld');
  const spTree = cSld ? findFirstChild(cSld, 'spTree') : undefined;
  if (!spTree) return '';

  const bodyLines: string[] = [];
  const fallbackLines: string[] = [];

  for (const sp of findDescendants(spTree, 'sp')) {
    const phType = readPlaceholderType(sp);
    if (phType === 'sldimg' || phType === 'sldnum' || phType === 'dt' || phType === 'ftr' || phType === 'hdr') {
      continue;
    }
    const txBody = findFirstChild(sp, 'txBody');
    if (!txBody) continue;
    const paras = findChildren(txBody, 'p')
      .map(extractParagraphText)
      .filter((line) => line.length > 0);
    if (paras.length === 0) continue;
    if (phType === 'body') bodyLines.push(...paras);
    else fallbackLines.push(...paras);
  }

  return (bodyLines.length > 0 ? bodyLines : fallbackLines).join('\n').trim();
}

function parseSingleSlide(
  slidePath: string,
  slideNumber: number,
  mediaState: SlideMediaState,
): ParsedPptxSlide {
  const slideBytes = getZipEntry(mediaState.entries, slidePath);
  if (!slideBytes) {
    return {
      slideNumber,
      path: slidePath,
      title: `第 ${slideNumber} 页`,
      body: [],
      tables: [],
      images: [],
      notes: '',
    };
  }

  const root = parseXmlDocument(slideBytes);
  const { relsPath, baseDir } = relsPathForPart(slidePath);
  const rels = parseRelationships(mediaState.entries, relsPath, baseDir);

  let title = '';
  let subtitle = '';
  const body: PptxTextItem[] = [];
  const tables: PptxTable[] = [];
  const images: PptxEmbeddedImage[] = [];
  const unsupportedMedia: PptxUnsupportedMedia[] = [];
  let blockIndex = 0;

  const walkShapeTree = (container: XmlNode) => {
    for (const child of container.children) {
      if (child.tag === 'grpSp') {
        walkShapeTree(child);
        continue;
      }

      if (child.tag === 'sp') {
        const phType = readPlaceholderType(child);
        if (phType === 'sldnum' || phType === 'dt' || phType === 'ftr' || phType === 'hdr') {
          continue;
        }
        const txBody = findFirstChild(child, 'txBody');
        if (!txBody) continue;
        const pNodes = findChildren(txBody, 'p');

        if ((phType === 'title' || phType === 'ctrtitle') && !title) {
          const joined = pNodes.map(extractParagraphText).filter(Boolean).join(' ').trim();
          if (joined) {
            title = joined;
            continue;
          }
        }
        if (phType === 'subtitle' && !subtitle) {
          const joined = pNodes.map(extractParagraphText).filter(Boolean).join(' ').trim();
          if (joined) {
            subtitle = joined;
            continue;
          }
        }

        for (const pNode of pNodes) {
          const text = extractParagraphText(pNode);
          if (!text) continue;
          const pPr = findFirstChild(pNode, 'pPr');
          const level = Math.max(0, Math.min(8, Number.parseInt(pPr?.attrs.lvl ?? '0', 10) || 0));
          const hasNoBullet = Boolean(pPr && findFirstChild(pPr, 'buNone'));
          const hasExplicitBullet = Boolean(
            pPr && (findFirstChild(pPr, 'buChar') || findFirstChild(pPr, 'buAutoNum') || findFirstChild(pPr, 'buBlip')),
          );
          const isBullet = !hasNoBullet && (hasExplicitBullet || phType === 'body' || level > 0);
          body.push({
            blockIndex: blockIndex++,
            text,
            level,
            isBullet,
          });
        }
        continue;
      }

      if (child.tag === 'graphicFrame') {
        for (const tbl of findDescendants(child, 'tbl')) {
          const rows: string[][] = [];
          for (const tr of findChildren(tbl, 'tr')) {
            const cells: string[] = [];
            for (const tc of findChildren(tr, 'tc')) {
              const txBody = findFirstChild(tc, 'txBody');
              const cellLines = txBody
                ? findChildren(txBody, 'p').map(extractParagraphText).filter(Boolean)
                : [];
              cells.push(cellLines.join('\n'));
            }
            if (cells.length > 0) rows.push(cells);
          }
          if (rows.length > 0) {
            tables.push({ blockIndex: blockIndex++, rows });
          }
        }
        continue;
      }

      if (child.tag === 'pic') {
        const nvPicPr = findFirstChild(child, 'nvPicPr');
        const cNvPr = nvPicPr ? findFirstChild(nvPicPr, 'cNvPr') : undefined;
        const alt = (cNvPr?.attrs.descr || cNvPr?.attrs.title || cNvPr?.attrs.name || '').trim();
        const blips = findDescendants(child, 'blip');
        for (const blip of blips) {
          const embedId = blip.attrs['r:embed'] ?? blip.attrs.embed ?? '';
          const linkId = blip.attrs['r:link'] ?? blip.attrs.link ?? '';
          if (!embedId && linkId) {
            unsupportedMedia.push({
              id: `pptx-ext-${++mediaState.counter}`,
              path: linkId,
              alt: alt || '外链图片',
              reason: '已跳过外部链接图片（离线安全边界）',
            });
            continue;
          }
          const rel = embedId ? rels.get(embedId) : undefined;
          if (!rel) continue;
          if (rel.isExternal || !rel.resolvedPath) {
            unsupportedMedia.push({
              id: `pptx-ext-${++mediaState.counter}`,
              path: rel.target,
              alt: alt || '外链图片',
              reason: '已跳过外部链接图片（离线安全边界）',
            });
            continue;
          }
          const bytes = getZipEntry(mediaState.entries, rel.resolvedPath);
          if (!bytes) continue;
          const filename = rel.resolvedPath.split('/').pop() || 'image';
          const mimeType = inferImageMimeType(rel.resolvedPath, bytes);
          if (!mimeType) {
            unsupportedMedia.push({
              id: `pptx-unsup-${++mediaState.counter}`,
              path: rel.resolvedPath,
              alt: alt || filename,
              reason: `不支持在线渲染的内嵌图像格式（${filename}）`,
            });
            continue;
          }
          if (bytes.byteLength > MAX_SINGLE_IMAGE_BYTES || mediaState.totalBytes + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) {
            mediaState.warnings.push(`已跳过第 ${slideNumber} 页超大内嵌图片 ${filename}`);
            unsupportedMedia.push({
              id: `pptx-big-${++mediaState.counter}`,
              path: rel.resolvedPath,
              alt: alt || filename,
              reason: '内嵌图片体积超出在线预览限制',
            });
            continue;
          }
          mediaState.totalBytes += bytes.byteLength;
          images.push({
            id: `pptx-img-${++mediaState.counter}`,
            path: rel.resolvedPath,
            mimeType,
            bytes,
            alt: alt || filename,
          });
        }
      }
    }
  };

  const cSld = findFirstChild(root, 'cSld');
  const spTree = cSld ? findFirstChild(cSld, 'spTree') : undefined;
  if (spTree) walkShapeTree(spTree);

  const notes = extractNotesText(mediaState.entries, rels, slideNumber);
  const resolvedTitle = title || (body[0]?.text ? body[0].text.slice(0, 80) : `第 ${slideNumber} 页`);

  return {
    slideNumber,
    path: slidePath,
    title: resolvedTitle,
    ...(subtitle ? { subtitle } : {}),
    body,
    tables,
    images,
    ...(unsupportedMedia.length > 0 ? { unsupportedMedia } : {}),
    notes,
  };
}

/**
 * Pure-JS hardened `.pptx` parser backed by `ooxml-zip.ts`.
 * Extracts ordered slides, titles, body paragraphs, tables, safe embedded images, and speaker notes.
 */
export async function parsePptx(bytes: ArrayBuffer | Uint8Array): Promise<ParsedPptxDocument> {
  const entries = await readZipEntries(bytes);
  const slidePaths = resolveOrderedSlidePaths(entries);
  if (slidePaths.length === 0) {
    throw new OoxmlZipError('corrupted', '未读取到演示文稿幻灯片（ppt/presentation.xml 缺失或无幻灯片）。');
  }

  const mediaState: SlideMediaState = {
    entries,
    totalBytes: 0,
    warnings: [],
    counter: 0,
  };

  const cappedPaths = slidePaths.slice(0, MAX_SLIDES);
  if (slidePaths.length > MAX_SLIDES) {
    mediaState.warnings.push(`演示文稿共 ${slidePaths.length} 页，仅在线预览前 ${MAX_SLIDES} 页。`);
  }

  const slides: ParsedPptxSlide[] = cappedPaths.map((path, idx) => parseSingleSlide(path, idx + 1, mediaState));
  const outline: MaterialOutlineItem[] = slides.map((slide) => ({
    id: `slide-${slide.slideNumber}`,
    title: slide.title.slice(0, 120),
    level: 1,
    slide: slide.slideNumber,
  }));

  const notesCount = slides.filter((s) => s.notes.length > 0).length;
  const tableCount = slides.reduce((acc, s) => acc + s.tables.length, 0);
  const imageCount = slides.reduce((acc, s) => acc + s.images.length, 0);

  return {
    slides,
    slideCount: slides.length,
    outline,
    notesCount,
    tableCount,
    imageCount,
    warnings: mediaState.warnings,
  };
}

function escapeMarkdownCell(raw: string): string {
  return raw.replaceAll('|', '\\|').replace(/\r?\n+/g, ' ').trim();
}

/**
 * Render parsed `.pptx` slides (including Speaker Notes) into clean, read-only companion Markdown for Agents.
 */
export function renderPptxToMarkdown(deck: ParsedPptxDocument, filename?: string): string {
  const lines: string[] = [];
  if (filename) {
    lines.push(
      `<!-- source: ${filename}; slides: ${deck.slideCount}; notes: ${deck.notesCount}; tables: ${deck.tableCount}; images: ${deck.imageCount} -->`,
      '',
    );
  }

  for (const slide of deck.slides) {
    lines.push(`## Slide ${slide.slideNumber}: ${slide.title}`, '');
    if (slide.subtitle) {
      lines.push(`_${slide.subtitle}_`, '');
    }
    if (slide.body.length > 0) {
      for (const item of slide.body) {
        const indent = '  '.repeat(item.level);
        lines.push(item.isBullet ? `${indent}- ${item.text}` : `${indent}${item.text}`);
      }
      lines.push('');
    }
    for (const table of slide.tables) {
      if (table.rows.length === 0) continue;
      const colCount = Math.max(...table.rows.map((r) => r.length), 1);
      const header = Array.from({ length: colCount }, (_v, idx) => escapeMarkdownCell(table.rows[0][idx] ?? ''));
      lines.push(`| ${header.join(' | ')} |`);
      lines.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
      for (const row of table.rows.slice(1)) {
        const cells = Array.from({ length: colCount }, (_v, idx) => escapeMarkdownCell(row[idx] ?? ''));
        lines.push(`| ${cells.join(' | ')} |`);
      }
      lines.push('');
    }
    for (const img of slide.images) {
      lines.push(`[内嵌图片：${img.alt}]`, '');
    }
    if (slide.notes) {
      lines.push('> **演讲者备注**');
      for (const noteLine of slide.notes.split('\n')) {
        lines.push(`> ${noteLine}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}
