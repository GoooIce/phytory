import type { TableSheetProfile } from './types.ts';

export interface TablePreview {
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
}

export interface DelimitedParseOptions {
  sourceTruncated?: boolean;
  totalBytes?: number;
  bytesDecoded?: number;
}

function parseDelimitedRows(
  text: string,
  delimiter: ',' | '\t',
  options?: { truncated?: boolean },
): { rows: string[][]; warnings: number } {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let warnings = 0;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      cell = '';
      if (row.some(item => item !== '')) {
        rows.push(row);
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  // When reading a bounded prefix of a larger file, drop any trailing incomplete line/quote after the last complete row.
  const hasTrailingPartial = inQuotes || row.length > 0 || cell !== '';
  if (options?.truncated && hasTrailingPartial && rows.length >= 1) {
    return { rows, warnings };
  }

  if (inQuotes) warnings += 1;
  row.push(cell.trim());
  if (row.some(item => item !== '')) {
    rows.push(row);
  }
  return { rows, warnings };
}

function detectDelimiter(text: string, filename = ''): ',' | '\t' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tsv')) return '\t';
  if (lower.endsWith('.csv')) return ',';
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.includes('\t') ? '\t' : ',';
}

export function parseDelimitedProfile(
  text: string,
  filename = '',
  options?: DelimitedParseOptions,
): TableSheetProfile {
  const delimiter = detectDelimiter(text, filename);
  const { rows, warnings: parseWarnings } = parseDelimitedRows(text, delimiter, {
    truncated: options?.sourceTruncated,
  });
  if (rows.length === 0) {
    return {
      headerVersion: 1,
      header: [],
      columns: 0,
      rows: [],
      rowCount: 0,
      warnings: parseWarnings,
      ...(options?.sourceTruncated ? { sampled: true } : {}),
    };
  }
  const truncateCell = (value: string) => (value.length > 300 ? `${value.slice(0, 300)}…` : value);
  const rawHeader = rows[0];
  let columns = rawHeader.length;
  const header = rawHeader.map(cell => truncateCell(cell));
  let warnings = parseWarnings;
  const body = rows.slice(1);
  for (const r of body) {
    if (r.length !== rawHeader.length) warnings += 1;
    if (r.length > columns) columns = r.length;
  }
  while (header.length < columns) header.push('');
  const sampleWidth = Math.min(24, columns);
  const sampleRows = body.slice(0, 5).map(r =>
    Array.from({ length: sampleWidth }, (_v, idx) => truncateCell(r[idx] ?? '')),
  );
  const sampled = options?.sourceTruncated === true;
  const estimatedRowCount = sampled
    && typeof options?.totalBytes === 'number'
    && typeof options?.bytesDecoded === 'number'
    && options.bytesDecoded > 0
    && options.totalBytes > options.bytesDecoded
    && body.length > 0
    ? Math.max(body.length, Math.round((body.length * options.totalBytes) / options.bytesDecoded))
    : undefined;
  return {
    headerVersion: 1,
    header,
    columns,
    rows: sampleRows,
    rowCount: body.length,
    warnings,
    ...(sampled ? { sampled: true } : {}),
    ...(typeof estimatedRowCount === 'number' ? { estimatedRowCount } : {}),
  };
}

export function parseDelimitedPreview(
  text: string,
  filename = '',
  maxRows = 10,
  options?: Pick<DelimitedParseOptions, 'sourceTruncated'>,
): TablePreview {
  const delimiter = detectDelimiter(text, filename);
  const { rows: parsedRows } = parseDelimitedRows(text, delimiter, {
    truncated: options?.sourceTruncated,
  });
  if (parsedRows.length === 0) {
    return { headers: [], rows: [], totalRows: 0, truncated: Boolean(options?.sourceTruncated) };
  }
  const headers = parsedRows[0];
  const bodyRows = parsedRows.slice(1);
  return {
    headers,
    rows: bodyRows.slice(0, maxRows),
    totalRows: bodyRows.length,
    truncated: Boolean(options?.sourceTruncated || bodyRows.length > maxRows),
  };
}
