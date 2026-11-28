import type { TableSheetProfile } from './types.ts';

const MAX_PREVIEW_COLUMNS = 24;
const MAX_SAMPLE_ROWS = 5;
const MAX_CELL_CHARS = 300;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const BUILTIN_DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

function hasOle2Magic(u8: Uint8Array): boolean {
  if (u8.length < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (u8[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

async function inflateRawBytes(compressed: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持 DecompressionStream。');
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > MAX_ENTRY_BYTES) {
          throw new Error('表格解压内容过大，无法在线预览。');
        }
        chunks.push(value);
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('过大')) throw error;
    throw new Error('表格文件格式无效或已损坏。', { cause: error });
  } finally {
    reader.releaseLock();
  }

  if (expectedSize > 0 && expectedSize !== 0xffffffff && total !== expectedSize) {
    throw new Error('表格文件格式无效或已损坏。');
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readZipEntries(bytes: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const u8 = new Uint8Array(bytes);
  if (hasOle2Magic(u8)) {
    throw new Error('旧版二进制 .xls 或加密工作簿，暂不支持在线解析，请取回原文件查看。');
  }
  if (u8.byteLength < 22) {
    throw new Error('表格文件格式无效或已损坏。');
  }

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const minOffset = Math.max(0, u8.byteLength - 65557);
  let eocdOffset = -1;
  for (let offset = u8.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === u8.byteLength) {
        eocdOffset = offset;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('表格文件格式无效或已损坏。');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > eocdOffset || totalEntries === 0xffff) {
    throw new Error('表格文件格式无效或已损坏。');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries = new Map<string, Uint8Array>();
  let cursor = cdOffset;
  let totalDecompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error('表格文件格式无效或已损坏。');
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('表格文件格式无效或已损坏。');
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & 0x0001) !== 0) {
      throw new Error('表格受密码保护，无法在线解析，请取回原文件查看。');
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('表格文件格式无效或已损坏。');
    }
    const entryName = decoder.decode(u8.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (entryName.endsWith('/')) continue;
    if (uncompressedSize > MAX_ENTRY_BYTES && uncompressedSize !== 0xffffffff) {
      throw new Error('表格文件体积过大，无法在线预览。');
    }
    if (localHeaderOffset + 30 > u8.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error('表格文件格式无效或已损坏。');
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > u8.byteLength) {
      throw new Error('表格文件格式无效或已损坏。');
    }

    const rawSlice = u8.subarray(dataStart, dataStart + compressedSize);
    let data: Uint8Array;
    if (method === 0) {
      if (compressedSize !== uncompressedSize && uncompressedSize !== 0) {
        throw new Error('表格文件格式无效或已损坏。');
      }
      data = u8.slice(dataStart, dataStart + compressedSize);
    } else if (method === 8) {
      data = await inflateRawBytes(rawSlice, uncompressedSize);
    } else {
      throw new Error('表格使用了暂不支持的压缩方式。');
    }

    totalDecompressed += data.byteLength;
    if (totalDecompressed > MAX_TOTAL_BYTES) {
      throw new Error('表格解压总大小超出限制，无法在线预览。');
    }
    entries.set(entryName, data);
  }

  return entries;
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return '';
  });
}

function parseXmlFallback(xml: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  let idx = 0;

  while (idx < xml.length) {
    const lt = xml.indexOf('<', idx);
    if (lt < 0) {
      stack[stack.length - 1].text += decodeXmlEntities(xml.slice(idx));
      break;
    }
    if (lt > idx) {
      stack[stack.length - 1].text += decodeXmlEntities(xml.slice(idx, lt));
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('表格 XML 结构已损坏。');
      idx = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('表格 XML 结构已损坏。');
      stack[stack.length - 1].text += xml.slice(lt + 9, end);
      idx = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('表格 XML 结构已损坏。');
      idx = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end < 0) throw new Error('表格 XML 结构已损坏。');
      idx = end + 1;
      continue;
    }

    // Parse tag up to '>' outside quotes
    let cursor = lt + 1;
    let quote: '"' | "'" | null = null;
    while (cursor < xml.length) {
      const ch = xml[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      cursor++;
    }
    if (cursor >= xml.length) throw new Error('表格 XML 结构已损坏。');

    const rawTag = xml.slice(lt + 1, cursor).trim();
    idx = cursor + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith('/')) {
      const closing = localName(rawTag.slice(1).trim());
      if (stack.length > 1 && stack[stack.length - 1].tag === closing) {
        stack.pop();
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceMatch = /\s/.exec(body);
    const fullName = spaceMatch ? body.slice(0, spaceMatch.index) : body;
    const attrPart = spaceMatch ? body.slice(spaceMatch.index) : '';
    const attrs: Record<string, string> = {};
    const attrRegex = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(attrPart)) !== null) {
      const key = localName(attrMatch[1]);
      const val = decodeXmlEntities(attrMatch[2] ?? attrMatch[3] ?? '');
      attrs[key] = val;
      if (attrMatch[1] !== key) attrs[attrMatch[1]] = val;
    }

    const node: XmlNode = { tag: localName(fullName), attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children[0] ?? root;
}

function domElementToXmlNode(el: Element): XmlNode {
  const attrs: Record<string, string> = {};
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    const key = localName(attr.name);
    attrs[key] = attr.value;
    if (attr.name !== key) attrs[attr.name] = attr.value;
  }
  const children: XmlNode[] = [];
  let text = '';
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) {
      children.push(domElementToXmlNode(child as Element));
    } else if (child.nodeType === 3 || child.nodeType === 4) {
      text += child.nodeValue ?? '';
    }
  }
  return { tag: localName(el.tagName), attrs, children, text };
}

function parseXmlDocument(bytes: Uint8Array): XmlNode {
  const xml = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || !doc.documentElement) {
      throw new Error('表格 XML 结构已损坏。');
    }
    return domElementToXmlNode(doc.documentElement);
  }
  return parseXmlFallback(xml);
}

function collectText(node: XmlNode, skipTags: Set<string> = new Set()): string {
  if (skipTags.has(node.tag)) return '';
  let out = node.text;
  for (const child of node.children) {
    out += collectText(child, skipTags);
  }
  return out;
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter(child => child.tag === tag);
}

function findFirstChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find(child => child.tag === tag);
}

function normalizeZipTarget(target: string): string {
  const clean = target.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.startsWith('xl/')) return clean;
  if (clean.startsWith('../')) return clean.replace(/^\.\.\//, '');
  return `xl/${clean.replace(/^\.\//, '')}`;
}

function isExcelDateFormatCode(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  return /[ymdhis]/.test(stripped);
}

function formatExcelSerialDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial)) return String(serial);
  let days = Math.floor(serial);
  const fraction = serial - days;
  if (!date1904) {
    if (days >= 60) days -= 1; // Excel 1900 leap-year bug
  }
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 31);
  const totalSeconds = Math.round(fraction * 86400);
  const dt = new Date(epochMs + days * 86400 * 1000 + totalSeconds * 1000);
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  if (Math.abs(fraction) < 1e-6 || totalSeconds === 0) {
    return `${yyyy}-${mm}-${dd}`;
  }
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mi = String(dt.getUTCMinutes()).padStart(2, '0');
  const ss = String(dt.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function colRefToIndex(ref: string): number | null {
  const match = /^([A-Za-z]+)\d+$/.exec(ref.trim());
  if (!match) return null;
  const letters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function truncateCell(value: string): string {
  return value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS)}…` : value;
}

function parseSharedStrings(entries: Map<string, Uint8Array>): string[] {
  const bytes = entries.get('xl/sharedStrings.xml');
  if (!bytes) return [];
  const root = parseXmlDocument(bytes);
  const skip = new Set(['rPh']);
  return findChildren(root, 'si').map(si => collectText(si, skip));
}

function parseDateStyleIndices(entries: Map<string, Uint8Array>): Set<number> {
  const dateStyles = new Set<number>();
  const bytes = entries.get('xl/styles.xml');
  if (!bytes) return dateStyles;
  const root = parseXmlDocument(bytes);
  const customDateFmtIds = new Set<number>();
  const numFmts = findFirstChild(root, 'numFmts');
  if (numFmts) {
    for (const fmt of findChildren(numFmts, 'numFmt')) {
      const id = Number.parseInt(fmt.attrs.numFmtId ?? '', 10);
      const code = fmt.attrs.formatCode ?? '';
      if (Number.isFinite(id) && isExcelDateFormatCode(code)) {
        customDateFmtIds.add(id);
      }
    }
  }
  const cellXfs = findFirstChild(root, 'cellXfs');
  if (cellXfs) {
    const xfs = findChildren(cellXfs, 'xf');
    xfs.forEach((xf, index) => {
      const numFmtId = Number.parseInt(xf.attrs.numFmtId ?? '', 10);
      if (Number.isFinite(numFmtId) && (BUILTIN_DATE_FORMAT_IDS.has(numFmtId) || customDateFmtIds.has(numFmtId))) {
        dateStyles.add(index);
      }
    });
  }
  return dateStyles;
}

function parseSheetXml(
  sheetBytes: Uint8Array,
  sheetName: string,
  sharedStrings: string[],
  dateStyles: Set<number>,
  date1904: boolean,
): TableSheetProfile {
  const root = parseXmlDocument(sheetBytes);
  const sheetData = findFirstChild(root, 'sheetData');
  const profile: TableSheetProfile = {
    headerVersion: 1,
    sheetName,
    header: [],
    columns: 0,
    rows: [],
    rowCount: 0,
    warnings: 0,
  };
  if (!sheetData) return profile;

  let headerSet = false;
  for (const rowNode of findChildren(sheetData, 'row')) {
    const cellsByCol = new Map<number, string>();
    let nextCol = 0;
    let maxNonEmptyCol = -1;

    for (const cNode of findChildren(rowNode, 'c')) {
      const ref = cNode.attrs.r;
      const col = ref ? (colRefToIndex(ref) ?? nextCol) : nextCol;
      nextCol = col + 1;

      const type = cNode.attrs.t ?? 'n';
      const styleIdx = cNode.attrs.s ? Number.parseInt(cNode.attrs.s, 10) : -1;
      let rawVal = '';

      if (type === 'inlineStr') {
        const isNode = findFirstChild(cNode, 'is');
        rawVal = isNode ? collectText(isNode, new Set(['rPh'])) : '';
      } else {
        const vNode = findFirstChild(cNode, 'v');
        const vText = vNode ? collectText(vNode) : '';
        if (type === 's') {
          const sIdx = Number.parseInt(vText, 10);
          rawVal = Number.isFinite(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
        } else if (type === 'b') {
          rawVal = vText === '1' || vText.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
        } else if (type === 'e') {
          profile.warnings += 1;
          rawVal = vText || '#ERROR';
        } else if (type === 'str') {
          rawVal = vText;
        } else if (vText !== '' && Number.isFinite(styleIdx) && dateStyles.has(styleIdx)) {
          const num = Number(vText);
          rawVal = Number.isFinite(num) ? formatExcelSerialDate(num, date1904) : vText;
        } else {
          rawVal = vText;
        }
      }

      const trimmed = rawVal.trim();
      if (trimmed !== '') {
        cellsByCol.set(col, rawVal);
        if (col > maxNonEmptyCol) maxNonEmptyCol = col;
      }
    }

    if (maxNonEmptyCol < 0) continue;

    if (!headerSet) {
      headerSet = true;
      const width = maxNonEmptyCol + 1;
      profile.columns = Math.max(profile.columns, width);
      profile.header = Array.from({ length: width }, (_v, idx) => truncateCell((cellsByCol.get(idx) ?? '').trim()));
    } else {
      profile.rowCount += 1;
      const width = maxNonEmptyCol + 1;
      if (width > profile.columns) {
        profile.columns = width;
        while (profile.header.length < width) profile.header.push('');
      }
      if (profile.rows.length < MAX_SAMPLE_ROWS) {
        const sampleWidth = Math.min(MAX_PREVIEW_COLUMNS, Math.max(profile.columns, width));
        const row = Array.from({ length: sampleWidth }, (_v, idx) => truncateCell(cellsByCol.get(idx) ?? ''));
        profile.rows.push(row);
      }
    }
  }

  return profile;
}

export async function parseXlsxSummary(
  bytes: ArrayBuffer,
): Promise<{ sheets: TableSheetProfile[]; profile: TableSheetProfile }> {
  const entries = await readZipEntries(bytes);
  if (entries.has('EncryptionInfo') || entries.has('EncryptedPackage')) {
    throw new Error('表格受密码保护，无法在线解析，请取回原文件查看。');
  }
  const workbookBytes = entries.get('xl/workbook.xml');
  if (!workbookBytes) {
    throw new Error('未读取到工作表');
  }

  const workbookRoot = parseXmlDocument(workbookBytes);
  const workbookPr = findFirstChild(workbookRoot, 'workbookPr');
  const date1904 = workbookPr?.attrs.date1904 === '1' || workbookPr?.attrs.date1904 === 'true';

  const relMap = new Map<string, string>();
  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsRoot = parseXmlDocument(relsBytes);
    for (const rel of findChildren(relsRoot, 'Relationship')) {
      const id = rel.attrs.Id;
      const target = rel.attrs.Target;
      if (id && target) {
        relMap.set(id, normalizeZipTarget(target));
      }
    }
  }

  const sheetsNode = findFirstChild(workbookRoot, 'sheets');
  const sheetRefs = sheetsNode ? findChildren(sheetsNode, 'sheet') : [];
  if (sheetRefs.length === 0) {
    throw new Error('未读取到工作表');
  }

  const sharedStrings = parseSharedStrings(entries);
  const dateStyles = parseDateStyleIndices(entries);

  const sheets: TableSheetProfile[] = [];
  sheetRefs.forEach((sheetNode, index) => {
    const name = sheetNode.attrs.name || `工作表 ${index + 1}`;
    const rId = sheetNode.attrs['r:id'] ?? sheetNode.attrs.id ?? '';
    const targetPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${index + 1}.xml`;
    const sheetBytes = entries.get(targetPath);
    if (!sheetBytes) return;
    sheets.push(parseSheetXml(sheetBytes, name, sharedStrings, dateStyles, date1904));
  });

  if (sheets.length === 0) {
    throw new Error('未读取到工作表');
  }

  return { sheets, profile: sheets[0] };
}
