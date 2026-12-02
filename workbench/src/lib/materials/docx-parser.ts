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
import { slugifyHeadingText } from './plugins/markdown.ts';
import type { MaterialOutlineItem } from './types.ts';

const MAX_OUTLINE_ITEMS = 120;
const MAX_SINGLE_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 48 * 1024 * 1024;
const MAX_DOCX_BLOCKS = 8000;

export interface DocxInlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  lineBreak?: boolean;
}

export interface DocxEmbeddedImage {
  id: string;
  path: string;
  mimeType: string;
  bytes: Uint8Array;
  alt: string;
}

export interface DocxUnsupportedMedia {
  id: string;
  path: string;
  alt: string;
  reason: string;
}

export interface DocxHeadingBlock {
  type: 'heading';
  blockIndex: number;
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  runs: DocxInlineRun[];
}

export interface DocxParagraphBlock {
  type: 'paragraph';
  blockIndex: number;
  text: string;
  runs: DocxInlineRun[];
  headingId?: string;
  headingText?: string;
  images?: DocxEmbeddedImage[];
  unsupportedMedia?: DocxUnsupportedMedia[];
}

export interface DocxListItem {
  blockIndex: number;
  level: number;
  ordered: boolean;
  text: string;
  runs: DocxInlineRun[];
  headingId?: string;
  headingText?: string;
  images?: DocxEmbeddedImage[];
  unsupportedMedia?: DocxUnsupportedMedia[];
}

export interface DocxListBlock {
  type: 'list';
  blockIndex: number;
  ordered: boolean;
  items: DocxListItem[];
  headingId?: string;
  headingText?: string;
}

export interface DocxTableCell {
  text: string;
  colSpan?: number;
}

export interface DocxTableBlock {
  type: 'table';
  blockIndex: number;
  rows: DocxTableCell[][];
  hasHeaderRow: boolean;
  headingId?: string;
  headingText?: string;
}

export type DocxBlock = DocxHeadingBlock | DocxParagraphBlock | DocxListBlock | DocxTableBlock;

export interface ParsedDocxDocument {
  blocks: DocxBlock[];
  outline: MaterialOutlineItem[];
  images: DocxEmbeddedImage[];
  wordCount: number;
  paragraphCount: number;
  tableCount: number;
  imageCount: number;
  warnings: string[];
}

interface StyleMeta {
  styleId: string;
  name: string;
  basedOn?: string;
  outlineLvl?: number;
}

function isEnabledToggle(node: XmlNode | undefined): boolean {
  if (!node) return false;
  const val = (node.attrs['w:val'] ?? node.attrs.val ?? 'true').toLowerCase();
  return val !== '0' && val !== 'false' && val !== 'off' && val !== 'none';
}

function isMonospaceFont(fontName: string): boolean {
  return /(courier|consolas|menlo|monaco|monospace|fira\s*code|jetbrains|source\s*code)/i.test(fontName);
}

function headingLevelFromName(raw: string): 1 | 2 | 3 | 4 | 5 | 6 | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'title' || normalized === '标题') return 1;
  if (normalized === 'subtitle' || normalized === '副标题') return 2;
  const en = /^(?:heading|toc\s*heading)\s*([1-6])$/.exec(normalized);
  if (en) return Number.parseInt(en[1], 10) as 1 | 2 | 3 | 4 | 5 | 6;
  const zh = /^标题\s*([1-6])$/.exec(normalized);
  if (zh) return Number.parseInt(zh[1], 10) as 1 | 2 | 3 | 4 | 5 | 6;
  return null;
}

function parseStylesMap(entries: Map<string, Uint8Array>): Map<string, StyleMeta> {
  const styles = new Map<string, StyleMeta>();
  const bytes = getZipEntry(entries, 'word/styles.xml');
  if (!bytes) return styles;
  const root = parseXmlDocument(bytes);
  for (const styleNode of findChildren(root, 'style')) {
    const styleId = styleNode.attrs['w:styleId'] ?? styleNode.attrs.styleId ?? '';
    if (!styleId) continue;
    const nameNode = findFirstChild(styleNode, 'name');
    const basedOnNode = findFirstChild(styleNode, 'basedOn');
    const pPr = findFirstChild(styleNode, 'pPr');
    const outlineNode = pPr ? findFirstChild(pPr, 'outlineLvl') : undefined;
    const rawLvl = outlineNode?.attrs['w:val'] ?? outlineNode?.attrs.val;
    const parsedLvl = rawLvl !== undefined ? Number.parseInt(rawLvl, 10) : Number.NaN;
    styles.set(styleId, {
      styleId,
      name: nameNode?.attrs['w:val'] ?? nameNode?.attrs.val ?? styleId,
      basedOn: basedOnNode?.attrs['w:val'] ?? basedOnNode?.attrs.val,
      ...(Number.isInteger(parsedLvl) && parsedLvl >= 0 && parsedLvl <= 5 ? { outlineLvl: parsedLvl } : {}),
    });
  }
  return styles;
}

function resolveStyleHeadingLevel(
  styleId: string | undefined,
  styles: Map<string, StyleMeta>,
): 1 | 2 | 3 | 4 | 5 | 6 | null {
  if (!styleId) return null;
  const directIdLevel = headingLevelFromName(styleId);
  if (directIdLevel) return directIdLevel;

  const visited = new Set<string>();
  let cursor: string | undefined = styleId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const meta = styles.get(cursor);
    if (!meta) break;
    if (meta.outlineLvl !== undefined && meta.outlineLvl >= 0 && meta.outlineLvl <= 5) {
      return (meta.outlineLvl + 1) as 1 | 2 | 3 | 4 | 5 | 6;
    }
    const byName = headingLevelFromName(meta.name);
    if (byName) return byName;
    cursor = meta.basedOn;
  }
  return null;
}

function parseNumberingMap(entries: Map<string, Uint8Array>): Map<string, Map<number, boolean>> {
  // Maps numId -> (ilvl -> isOrdered)
  const result = new Map<string, Map<number, boolean>>();
  const bytes = getZipEntry(entries, 'word/numbering.xml');
  if (!bytes) return result;
  const root = parseXmlDocument(bytes);

  const abstractFormats = new Map<string, Map<number, boolean>>();
  for (const absNode of findChildren(root, 'abstractNum')) {
    const absId = absNode.attrs['w:abstractNumId'] ?? absNode.attrs.abstractNumId ?? '';
    if (!absId) continue;
    const lvlMap = new Map<number, boolean>();
    for (const lvlNode of findChildren(absNode, 'lvl')) {
      const ilvl = Number.parseInt(lvlNode.attrs['w:ilvl'] ?? lvlNode.attrs.ilvl ?? '0', 10);
      const numFmtNode = findFirstChild(lvlNode, 'numFmt');
      const fmt = (numFmtNode?.attrs['w:val'] ?? numFmtNode?.attrs.val ?? 'bullet').toLowerCase();
      const ordered = fmt !== 'bullet' && fmt !== 'none';
      if (Number.isInteger(ilvl) && ilvl >= 0) {
        lvlMap.set(ilvl, ordered);
      }
    }
    abstractFormats.set(absId, lvlMap);
  }

  for (const numNode of findChildren(root, 'num')) {
    const numId = numNode.attrs['w:numId'] ?? numNode.attrs.numId ?? '';
    const absRef = findFirstChild(numNode, 'abstractNumId');
    const absId = absRef?.attrs['w:val'] ?? absRef?.attrs.val ?? '';
    const inherited = abstractFormats.get(absId);
    if (!numId || !inherited) continue;
    result.set(numId, new Map(inherited));
  }
  return result;
}

function resolveDocumentPartPath(entries: Map<string, Uint8Array>): string {
  const rootRels = parseRelationships(entries, '_rels/.rels', '');
  for (const rel of rootRels.values()) {
    if (!rel.isExternal && rel.type.toLowerCase().endsWith('/officedocument') && rel.resolvedPath) {
      return rel.resolvedPath;
    }
  }
  return 'word/document.xml';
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

interface ImageExtractionState {
  entries: Map<string, Uint8Array>;
  rels: Map<string, OoxmlRelationship>;
  allImages: DocxEmbeddedImage[];
  totalBytes: number;
  warnings: string[];
  counter: number;
}

function extractDrawingImages(
  container: XmlNode,
  state: ImageExtractionState,
  imagesOut: DocxEmbeddedImage[],
  unsupportedOut: DocxUnsupportedMedia[],
): void {
  // DrawingML (<w:drawing>)
  for (const drawing of findDescendants(container, 'drawing')) {
    const docPr = findDescendants(drawing, 'docPr')[0];
    const alt = (docPr?.attrs.descr || docPr?.attrs.title || docPr?.attrs.name || '').trim();
    const blips = findDescendants(drawing, 'blip');
    for (const blip of blips) {
      const embedId = blip.attrs['r:embed'] ?? blip.attrs.embed ?? '';
      const linkId = blip.attrs['r:link'] ?? blip.attrs.link ?? '';
      if (!embedId && linkId) {
        unsupportedOut.push({
          id: `media-ext-${++state.counter}`,
          path: linkId,
          alt: alt || '外链图片',
          reason: '已跳过外部链接图片（离线安全边界，不发起网络请求）',
        });
        continue;
      }
      if (!embedId) continue;
      resolveEmbeddedImageRel(embedId, alt, state, imagesOut, unsupportedOut);
    }
  }

  // Legacy VML (<w:pict> -> <v:imagedata r:id="..."/>)
  for (const pict of findDescendants(container, 'pict')) {
    for (const imgData of findDescendants(pict, 'imagedata')) {
      const relId = imgData.attrs['r:id'] ?? imgData.attrs['o:relid'] ?? imgData.attrs.id ?? '';
      const alt = (imgData.attrs['o:title'] ?? imgData.attrs.title ?? '').trim();
      if (relId) {
        resolveEmbeddedImageRel(relId, alt, state, imagesOut, unsupportedOut);
      }
    }
  }
}

function resolveEmbeddedImageRel(
  relId: string,
  alt: string,
  state: ImageExtractionState,
  imagesOut: DocxEmbeddedImage[],
  unsupportedOut: DocxUnsupportedMedia[],
): void {
  const rel = state.rels.get(relId);
  if (!rel) return;
  if (rel.isExternal || !rel.resolvedPath) {
    unsupportedOut.push({
      id: `media-ext-${++state.counter}`,
      path: rel.target,
      alt: alt || '外链图片',
      reason: '已跳过外部链接图片（离线安全边界）',
    });
    return;
  }
  const bytes = getZipEntry(state.entries, rel.resolvedPath);
  if (!bytes) return;
  const filename = rel.resolvedPath.split('/').pop() || 'image';
  const mimeType = inferImageMimeType(rel.resolvedPath, bytes);
  if (!mimeType) {
    unsupportedOut.push({
      id: `media-unsup-${++state.counter}`,
      path: rel.resolvedPath,
      alt: alt || filename,
      reason: `不支持在线渲染的内嵌图像格式（${filename}）`,
    });
    return;
  }
  if (bytes.byteLength > MAX_SINGLE_IMAGE_BYTES || state.totalBytes + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) {
    state.warnings.push(`已跳过超大内嵌图片 ${filename}`);
    unsupportedOut.push({
      id: `media-big-${++state.counter}`,
      path: rel.resolvedPath,
      alt: alt || filename,
      reason: '内嵌图片体积超出在线预览限制',
    });
    return;
  }
  state.totalBytes += bytes.byteLength;
  const image: DocxEmbeddedImage = {
    id: `docx-img-${++state.counter}`,
    path: rel.resolvedPath,
    mimeType,
    bytes,
    alt: alt || filename,
  };
  state.allImages.push(image);
  imagesOut.push(image);
}

function extractParagraphContent(
  pNode: XmlNode,
  imageState: ImageExtractionState,
): {
  runs: DocxInlineRun[];
  text: string;
  images: DocxEmbeddedImage[];
  unsupportedMedia: DocxUnsupportedMedia[];
} {
  const runs: DocxInlineRun[] = [];
  const images: DocxEmbeddedImage[] = [];
  const unsupportedMedia: DocxUnsupportedMedia[] = [];

  const pushRun = (run: DocxInlineRun) => {
    if (!run.text && !run.lineBreak) return;
    const prev = runs[runs.length - 1];
    if (
      prev
      && !prev.lineBreak
      && !run.lineBreak
      && Boolean(prev.bold) === Boolean(run.bold)
      && Boolean(prev.italic) === Boolean(run.italic)
      && Boolean(prev.underline) === Boolean(run.underline)
      && Boolean(prev.strike) === Boolean(run.strike)
      && Boolean(prev.code) === Boolean(run.code)
    ) {
      prev.text += run.text;
    } else {
      runs.push(run);
    }
  };

  const walkRun = (rNode: XmlNode) => {
    const rPr = findFirstChild(rNode, 'rPr');
    const bold = isEnabledToggle(rPr ? findFirstChild(rPr, 'b') : undefined);
    const italic = isEnabledToggle(rPr ? findFirstChild(rPr, 'i') : undefined);
    const underline = isEnabledToggle(rPr ? findFirstChild(rPr, 'u') : undefined);
    const strike = isEnabledToggle(rPr ? findFirstChild(rPr, 'strike') : undefined)
      || isEnabledToggle(rPr ? findFirstChild(rPr, 'dstrike') : undefined);
    const rFonts = rPr ? findFirstChild(rPr, 'rFonts') : undefined;
    const fontName = rFonts?.attrs['w:ascii'] ?? rFonts?.attrs.ascii ?? rFonts?.attrs['w:hAnsi'] ?? '';
    const code = Boolean(fontName && isMonospaceFont(fontName));
    const styleProps = {
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
      ...(underline ? { underline: true } : {}),
      ...(strike ? { strike: true } : {}),
      ...(code ? { code: true } : {}),
    };

    let hasDrawingOrPict = false;
    for (const child of rNode.children) {
      if (child.tag === 't') {
        if (child.text) pushRun({ text: child.text, ...styleProps });
      } else if (child.tag === 'tab') {
        pushRun({ text: '\t', ...styleProps });
      } else if (child.tag === 'br' || child.tag === 'cr') {
        pushRun({ text: '\n', lineBreak: true });
      } else if (child.tag === 'noBreakHyphen') {
        pushRun({ text: '-', ...styleProps });
      } else if (child.tag === 'drawing' || child.tag === 'pict') {
        hasDrawingOrPict = true;
      }
      // Explicitly ignore instrText, delText, fldChar, footnoteReference formatting noise
    }
    if (hasDrawingOrPict) {
      extractDrawingImages(rNode, imageState, images, unsupportedMedia);
    }
  };

  const walkContainer = (container: XmlNode) => {
    for (const child of container.children) {
      if (child.tag === 'pPr' || child.tag === 'del' || child.tag === 'moveFrom' || child.tag === 'proofErr') {
        continue;
      }
      if (child.tag === 'r') {
        walkRun(child);
      } else if (child.tag === 'hyperlink' || child.tag === 'ins' || child.tag === 'smartTag' || child.tag === 'fldSimple') {
        walkContainer(child);
      } else if (child.tag === 'sdt') {
        const sdtContent = findFirstChild(child, 'sdtContent');
        if (sdtContent) walkContainer(sdtContent);
      }
    }
  };

  walkContainer(pNode);
  const text = runs.map((run) => run.text).join('').replace(/\s+\n/g, '\n').trim();
  return { runs, text, images, unsupportedMedia };
}

function extractTableBlock(
  tblNode: XmlNode,
  blockIndex: number,
  activeHeading: { id?: string; text?: string },
): DocxTableBlock | null {
  const trNodes = findChildren(tblNode, 'tr');
  if (trNodes.length === 0) return null;
  let hasHeaderRow = false;
  const rows: DocxTableCell[][] = [];

  trNodes.forEach((trNode, rowIdx) => {
    const trPr = findFirstChild(trNode, 'trPr');
    if (rowIdx === 0 && trPr && findFirstChild(trPr, 'tblHeader')) {
      hasHeaderRow = true;
    }
    const cells: DocxTableCell[] = [];
    for (const tcNode of findChildren(trNode, 'tc')) {
      const tcPr = findFirstChild(tcNode, 'tcPr');
      const gridSpanNode = tcPr ? findFirstChild(tcPr, 'gridSpan') : undefined;
      const rawSpan = gridSpanNode?.attrs['w:val'] ?? gridSpanNode?.attrs.val;
      const colSpan = rawSpan ? Number.parseInt(rawSpan, 10) : 1;

      const paraTexts: string[] = [];
      for (const child of tcNode.children) {
        if (child.tag === 'p') {
          const textParts: string[] = [];
          for (const t of findDescendants(child, 't')) {
            if (t.text) textParts.push(t.text);
          }
          const line = textParts.join('').trim();
          if (line) paraTexts.push(line);
        }
      }
      cells.push({
        text: paraTexts.join('\n'),
        ...(Number.isInteger(colSpan) && colSpan > 1 ? { colSpan } : {}),
      });
    }
    if (cells.length > 0) rows.push(cells);
  });

  if (rows.length === 0) return null;
  // Heuristic: treat first row as header if explicit tblHeader or multi-row table
  if (!hasHeaderRow && rows.length >= 2) {
    hasHeaderRow = true;
  }
  return {
    type: 'table',
    blockIndex,
    rows,
    hasHeaderRow,
    ...(activeHeading.id ? { headingId: activeHeading.id } : {}),
    ...(activeHeading.text ? { headingText: activeHeading.text } : {}),
  };
}

export function countDocumentWords(text: string): number {
  const cjk = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
  const nonCjk = text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ');
  const latin = nonCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length ?? 0;
  return cjk + latin;
}

/**
 * Pure-JS hardened `.docx` parser backed by `ooxml-zip.ts`.
 * Extracts headings outline, paragraphs, ordered/unordered lists, tables, and safe embedded raster images.
 */
export async function parseDocx(bytes: ArrayBuffer | Uint8Array): Promise<ParsedDocxDocument> {
  const entries = await readZipEntries(bytes);
  const docPartPath = resolveDocumentPartPath(entries);
  const docBytes = getZipEntry(entries, docPartPath);
  if (!docBytes) {
    throw new OoxmlZipError('corrupted', '未读取到 Word 文档正文（word/document.xml 缺失）。');
  }

  const docRoot = parseXmlDocument(docBytes);
  const body = findFirstChild(docRoot, 'body');
  if (!body) {
    throw new OoxmlZipError('corrupted', 'Word 文档缺少正文节点（w:body）。');
  }

  const styles = parseStylesMap(entries);
  const numbering = parseNumberingMap(entries);
  const { relsPath, baseDir } = relsPathForPart(docPartPath);
  const rels = parseRelationships(entries, relsPath, baseDir);

  const imageState: ImageExtractionState = {
    entries,
    rels,
    allImages: [],
    totalBytes: 0,
    warnings: [],
    counter: 0,
  };

  const blocks: DocxBlock[] = [];
  const outline: MaterialOutlineItem[] = [];
  const activeHeading: { id?: string; text?: string } = {};
  let blockIndex = 0;
  let paragraphCount = 0;
  let tableCount = 0;
  let wordCount = 0;

  const collectBodyChildren = (container: XmlNode): XmlNode[] => {
    const out: XmlNode[] = [];
    for (const child of container.children) {
      if (child.tag === 'p' || child.tag === 'tbl') {
        out.push(child);
      } else if (child.tag === 'sdt') {
        const content = findFirstChild(child, 'sdtContent');
        if (content) out.push(...collectBodyChildren(content));
      }
    }
    return out;
  };

  const elements = collectBodyChildren(body);
  for (const el of elements) {
    if (blockIndex >= MAX_DOCX_BLOCKS) {
      imageState.warnings.push(`文档块数超过 ${MAX_DOCX_BLOCKS}，已按安全上限截断展示。`);
      break;
    }

    if (el.tag === 'tbl') {
      const table = extractTableBlock(el, blockIndex, activeHeading);
      if (table) {
        blockIndex += 1;
        tableCount += 1;
        blocks.push(table);
        for (const row of table.rows) {
          for (const cell of row) wordCount += countDocumentWords(cell.text);
        }
      }
      continue;
    }

    if (el.tag !== 'p') continue;
    const pPr = findFirstChild(el, 'pPr');
    const pStyleNode = pPr ? findFirstChild(pPr, 'pStyle') : undefined;
    const styleId = pStyleNode?.attrs['w:val'] ?? pStyleNode?.attrs.val;
    const directOutlineNode = pPr ? findFirstChild(pPr, 'outlineLvl') : undefined;
    const directOutlineRaw = directOutlineNode?.attrs['w:val'] ?? directOutlineNode?.attrs.val;
    const directOutlineLvl = directOutlineRaw !== undefined ? Number.parseInt(directOutlineRaw, 10) : Number.NaN;

    const headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | null = Number.isInteger(directOutlineLvl) && directOutlineLvl >= 0 && directOutlineLvl <= 5
      ? ((directOutlineLvl + 1) as 1 | 2 | 3 | 4 | 5 | 6)
      : resolveStyleHeadingLevel(styleId, styles);

    const numPr = pPr ? findFirstChild(pPr, 'numPr') : undefined;
    const { runs, text, images, unsupportedMedia } = extractParagraphContent(el, imageState);
    if (!text && images.length === 0 && unsupportedMedia.length === 0) continue;

    wordCount += countDocumentWords(text);

    if (headingLevel && text) {
      const headingId = slugifyHeadingText(text, outline.length + 1);
      const currentBlockIndex = blockIndex++;
      blocks.push({
        type: 'heading',
        blockIndex: currentBlockIndex,
        id: headingId,
        level: headingLevel,
        text,
        runs,
      });
      activeHeading.id = headingId;
      activeHeading.text = text;
      if (outline.length < MAX_OUTLINE_ITEMS) {
        outline.push({
          id: headingId,
          title: text.slice(0, 120),
          level: headingLevel,
        });
      }
      if (images.length > 0 || unsupportedMedia.length > 0) {
        blocks.push({
          type: 'paragraph',
          blockIndex: blockIndex++,
          text: '',
          runs: [],
          headingId,
          headingText: text,
          ...(images.length > 0 ? { images } : {}),
          ...(unsupportedMedia.length > 0 ? { unsupportedMedia } : {}),
        });
      }
      continue;
    }

    if (numPr && text) {
      const ilvlNode = findFirstChild(numPr, 'ilvl');
      const numIdNode = findFirstChild(numPr, 'numId');
      const ilvl = Math.max(0, Math.min(8, Number.parseInt(ilvlNode?.attrs['w:val'] ?? ilvlNode?.attrs.val ?? '0', 10) || 0));
      const numId = numIdNode?.attrs['w:val'] ?? numIdNode?.attrs.val ?? '';
      const orderedFromNum = numbering.get(numId)?.get(ilvl);
      const ordered = orderedFromNum !== undefined
        ? orderedFromNum
        : Boolean(styleId && /number/i.test(styleId));
      const currentBlockIndex = blockIndex++;
      paragraphCount += 1;

      const listItem: DocxListItem = {
        blockIndex: currentBlockIndex,
        level: ilvl,
        ordered,
        text,
        runs,
        ...(activeHeading.id ? { headingId: activeHeading.id } : {}),
        ...(activeHeading.text ? { headingText: activeHeading.text } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(unsupportedMedia.length > 0 ? { unsupportedMedia } : {}),
      };

      const prevBlock = blocks[blocks.length - 1];
      if (prevBlock && prevBlock.type === 'list' && prevBlock.ordered === ordered) {
        prevBlock.items.push(listItem);
      } else {
        blocks.push({
          type: 'list',
          blockIndex: currentBlockIndex,
          ordered,
          items: [listItem],
          ...(activeHeading.id ? { headingId: activeHeading.id } : {}),
          ...(activeHeading.text ? { headingText: activeHeading.text } : {}),
        });
      }
      continue;
    }

    paragraphCount += 1;
    blocks.push({
      type: 'paragraph',
      blockIndex: blockIndex++,
      text,
      runs,
      ...(activeHeading.id ? { headingId: activeHeading.id } : {}),
      ...(activeHeading.text ? { headingText: activeHeading.text } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(unsupportedMedia.length > 0 ? { unsupportedMedia } : {}),
    });
  }

  return {
    blocks,
    outline,
    images: imageState.allImages,
    wordCount,
    paragraphCount,
    tableCount,
    imageCount: imageState.allImages.length,
    warnings: imageState.warnings,
  };
}

function escapeMarkdownTableCell(raw: string): string {
  return raw.replaceAll('|', '\\|').replace(/\r?\n+/g, ' ').trim();
}

/**
 * Render parsed `.docx` structure into clean, read-only companion Markdown for Agents.
 * Never embeds base64 image payloads; keeps headings, lists, tables, and image captions compact.
 */
export function renderDocxToMarkdown(doc: ParsedDocxDocument, filename?: string): string {
  const lines: string[] = [];
  if (filename) {
    lines.push(`<!-- source: ${filename}; words: ${doc.wordCount}; tables: ${doc.tableCount}; images: ${doc.imageCount} -->`, '');
  }

  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      lines.push(`${'#'.repeat(block.level)} ${block.text}`, '');
      continue;
    }
    if (block.type === 'paragraph') {
      if (block.text) lines.push(block.text, '');
      if (block.images) {
        for (const img of block.images) {
          lines.push(`[内嵌图片：${img.alt}]`, '');
        }
      }
      continue;
    }
    if (block.type === 'list') {
      let orderedCounter = 1;
      for (const item of block.items) {
        const indent = '  '.repeat(item.level);
        const marker = item.ordered ? `${orderedCounter++}. ` : '- ';
        lines.push(`${indent}${marker}${item.text}`);
        if (item.images) {
          for (const img of item.images) {
            lines.push(`${indent}  [内嵌图片：${img.alt}]`);
          }
        }
      }
      lines.push('');
      continue;
    }
    if (block.type === 'table' && block.rows.length > 0) {
      const colCount = Math.max(...block.rows.map((r) => r.length), 1);
      const headerRow = block.rows[0];
      const paddedHeader = Array.from({ length: colCount }, (_v, idx) => escapeMarkdownTableCell(headerRow[idx]?.text ?? ''));
      lines.push(`| ${paddedHeader.join(' | ')} |`);
      lines.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
      for (const row of block.rows.slice(1)) {
        const padded = Array.from({ length: colCount }, (_v, idx) => escapeMarkdownTableCell(row[idx]?.text ?? ''));
        lines.push(`| ${padded.join(' | ')} |`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}
