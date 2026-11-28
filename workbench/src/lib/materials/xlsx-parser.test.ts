import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseXlsxSummary, readZipEntries } from './xlsx-parser.ts';

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new CompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function buildZip(
  files: Record<string, string | Uint8Array>,
  options: { method?: 0 | 8; flags?: number } = {},
): Promise<ArrayBuffer> {
  const method = options.method ?? 8;
  const flags = options.flags ?? 0;
  const encoder = new TextEncoder();

  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  let count = 0;

  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === 'string' ? encoder.encode(content) : content;
    const compressed = method === 8 ? await deflateRaw(raw) : raw;
    const nameBytes = encoder.encode(name);
    const sum = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length + compressed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(compressed, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
    count += 1;
  }

  const cdSize = cdParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdSize + eocd.length;
  const archive = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) { archive.set(part, pos); pos += part.length; }
  for (const part of cdParts) { archive.set(part, pos); pos += part.length; }
  archive.set(eocd, pos);
  return archive.buffer;
}

test('parseXlsxSummary parses multi-sheet OOXML (sharedStrings, inlineStr, dates, sparse refs, caps) via deflate & store', async () => {
  const longText = 'X'.repeat(320);
  const wideHeaderCells = Array.from({ length: 28 }, (_v, i) => {
    const col = i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + (i - 26))}`;
    return `<c r="${col}1" t="inlineStr"><is><t>Col${i + 1}</t></is></c>`;
  }).join('');
  const wideDataRows = Array.from({ length: 7 }, (_v, rIdx) => {
    const rowNum = rIdx + 2;
    const cells = Array.from({ length: 28 }, (_w, cIdx) => {
      const col = cIdx < 26 ? String.fromCharCode(65 + cIdx) : `A${String.fromCharCode(65 + (cIdx - 26))}`;
      const val = rIdx === 0 && cIdx === 0 ? longText : `v${rowNum}-${cIdx + 1}`;
      return `<c r="${col}${rowNum}" t="inlineStr"><is><t>${val}</t></is></c>`;
    }).join('');
    return `<row r="${rowNum}">${cells}</row>`;
  }).join('');

  const xlsxFiles = {
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <workbookPr date1904="0"/>
        <sheets>
          <sheet name="表型汇总" sheetId="1" r:id="rId1"/>
          <sheet name="宽表样例" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>
      </Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <sst count="3" uniqueCount="3">
        <si><t>样本编号</t></si>
        <si><r><t>采样</t></r><r><t>日期</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si>
        <si><t>S-001</t></si>
      </sst>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet>
        <numFmts count="1">
          <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
        </numFmts>
        <cellXfs count="2">
          <xf numFmtId="0"/>
          <xf numFmtId="164"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet>
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
            <c r="D1" t="inlineStr"><is><r><t>是否</t></r><r><t>对照</t></r></is></c>
            <c r="E1" t="inlineStr"><is><t>状态</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>2</v></c>
            <c r="B2" s="1"><v>45658</v></c>
            <c r="D2" t="b"><v>1</v></c>
            <c r="E2" t="e"><v>#DIV/0!</v></c>
          </row>
        </sheetData>
      </worksheet>`,
    'xl/worksheets/sheet2.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet><sheetData>
        <row r="1">${wideHeaderCells}</row>
        ${wideDataRows}
      </sheetData></worksheet>`,
  };

  for (const method of [8, 0] as const) {
    const buffer = await buildZip(xlsxFiles, { method });
    const parsed = await parseXlsxSummary(buffer);
    assert.equal(parsed.sheets.length, 2);

    const s1 = parsed.sheets[0];
    assert.equal(s1.sheetName, '表型汇总');
    assert.deepEqual(s1.header, ['样本编号', '采样日期', '', '是否对照', '状态']);
    assert.equal(s1.columns, 5);
    assert.equal(s1.rowCount, 1);
    assert.equal(s1.warnings, 1);
    assert.deepEqual(s1.rows[0], ['S-001', '2025-01-01', '', 'TRUE', '#DIV/0!']);

    const s2 = parsed.sheets[1];
    assert.equal(s2.sheetName, '宽表样例');
    assert.equal(s2.columns, 28);
    assert.equal(s2.header.length, 28);
    assert.equal(s2.rowCount, 7);
    assert.equal(s2.rows.length, 5, 'sample rows capped at 5');
    assert.equal(s2.rows[0].length, 24, 'sample row width capped at 24');
    assert.equal(s2.rows[0][0], `${'X'.repeat(300)}…`, 'cell > 300 chars truncated with ellipsis');
  }
});

test('readZipEntries & parseXlsxSummary fail closed on OLE2 .xls, encrypted ZIP, EncryptedPackage, corrupt ZIP, and missing workbook', async () => {
  // OLE2 .xls magic bytes
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  await assert.rejects(parseXlsxSummary(ole2.buffer), /旧版二进制 \.xls/);

  // Encrypted ZIP bit 0
  const encZip = await buildZip({ 'xl/workbook.xml': '<workbook/>' }, { method: 0, flags: 0x0001 });
  await assert.rejects(readZipEntries(encZip), /密码保护/);

  // EncryptedPackage entry
  const encPkgZip = await buildZip({ EncryptedPackage: 'secret' }, { method: 0 });
  await assert.rejects(parseXlsxSummary(encPkgZip), /密码保护/);

  // Corrupt/truncated ZIP
  const corrupt = new TextEncoder().encode('not a valid zip file at all');
  await assert.rejects(parseXlsxSummary(corrupt.buffer), /无效或已损坏/);

  // Missing xl/workbook.xml
  const noWorkbook = await buildZip({ 'docProps/app.xml': '<Properties/>' }, { method: 0 });
  await assert.rejects(parseXlsxSummary(noWorkbook), /未读取到工作表/);
});

test('parseXlsxSummary uses DOMParser when available and fails closed on parsererror', async () => {
  const origDOMParser = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  const mkNode = (tagName: string, attrs: Record<string, string>, children: unknown[], text = ''): unknown => ({
    nodeType: 1,
    tagName,
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    firstChild: children[0] ?? (text ? { nodeType: 3, nodeValue: text, nextSibling: null } : null),
  });
  // Link nextSibling pointers for minimal DOM tree
  const link = (nodes: Array<Record<string, unknown>>) => {
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].nextSibling = nodes[i + 1] ?? null;
    }
    return nodes;
  };
  let triggerError = false;
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    value: class FakeDOMParser {
      parseFromString(xml: string, mime: string) {
        assert.equal(mime, 'application/xml');
        if (triggerError) {
          return {
            documentElement: mkNode('parsererror', {}, [], 'bad xml'),
            getElementsByTagName: (tag: string) => (tag === 'parsererror' ? [{}] : []),
          };
        }
        if (xml.includes('<workbook')) {
          const sheet = mkNode('sheet', { name: 'DOM表', 'r:id': 'rId1' }, []) as Record<string, unknown>;
          const sheets = mkNode('sheets', {}, link([sheet])) as Record<string, unknown>;
          return {
            documentElement: mkNode('workbook', {}, link([sheets])),
            getElementsByTagName: () => [],
          };
        }
        const t1 = mkNode('t', {}, [], '列A') as Record<string, unknown>;
        const is1 = mkNode('is', {}, link([t1])) as Record<string, unknown>;
        const c1 = mkNode('c', { r: 'A1', t: 'inlineStr' }, link([is1])) as Record<string, unknown>;
        const r1 = mkNode('row', { r: '1' }, link([c1])) as Record<string, unknown>;
        const v2 = mkNode('v', {}, [], '42') as Record<string, unknown>;
        const c2 = mkNode('c', { r: 'A2', t: 'n' }, link([v2])) as Record<string, unknown>;
        const r2 = mkNode('row', { r: '2' }, link([c2])) as Record<string, unknown>;
        const sd = mkNode('sheetData', {}, link([r1, r2])) as Record<string, unknown>;
        return {
          documentElement: mkNode('worksheet', {}, link([sd])),
          getElementsByTagName: () => [],
        };
      }
    },
  });
  try {
    const buffer = await buildZip({
      'xl/workbook.xml': '<workbook/>',
      'xl/worksheets/sheet1.xml': '<worksheet/>',
    }, { method: 0 });
    const res = await parseXlsxSummary(buffer);
    assert.equal(res.profile.sheetName, 'DOM表');
    assert.deepEqual(res.profile.header, ['列A']);
    assert.deepEqual(res.profile.rows, [['42']]);

    triggerError = true;
    await assert.rejects(parseXlsxSummary(buffer), /XML 结构已损坏/);
  } finally {
    if (origDOMParser) Object.defineProperty(globalThis, 'DOMParser', origDOMParser);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
  }
});
