import {
  OoxmlZipError,
  collectText,
  findChildren,
  findFirstChild,
  parseXmlDocument,
  readZipEntries,
  resolveZipRelativePath,
} from './ooxml-zip.ts';
import type { TableSheetProfile } from './types.ts';

export { readZipEntries } from './ooxml-zip.ts';

const MAX_PREVIEW_COLUMNS = 24;
const MAX_SAMPLE_ROWS = 5;
const MAX_CELL_CHARS = 300;

const BUILTIN_DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

function normalizeZipTarget(target: string): string {
  return resolveZipRelativePath('xl/', target);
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
  let entries: Map<string, Uint8Array>;
  try {
    entries = await readZipEntries(bytes);
  } catch (error) {
    if (error instanceof OoxmlZipError && error.code === 'ole2-legacy') {
      throw new Error('旧版二进制 .xls 或加密工作簿，暂不支持在线解析，请取回原文件查看。', { cause: error });
    }
    throw error;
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
