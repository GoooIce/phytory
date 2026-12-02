export const MAX_OOXML_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_OOXML_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_OOXML_ENTRIES = 20_000;

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export type OoxmlZipErrorCode =
  | 'ole2-legacy'
  | 'encrypted'
  | 'zip-bomb'
  | 'corrupted'
  | 'unsupported-compression'
  | 'xml-corrupted'
  | 'unsupported-runtime';

export class OoxmlZipError extends Error {
  readonly code: OoxmlZipErrorCode;

  constructor(code: OoxmlZipErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OoxmlZipError';
    this.code = code;
  }
}

export interface ReadZipOptions {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
}

export function hasOle2Magic(u8: Uint8Array): boolean {
  if (u8.length < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (u8[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

function toUint8Array(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

async function inflateRawBytes(
  compressed: Uint8Array,
  expectedSize: number,
  maxEntryBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new OoxmlZipError('unsupported-runtime', '当前运行环境不支持 DecompressionStream。');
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
        if (total > maxEntryBytes) {
          throw new OoxmlZipError('zip-bomb', '文件解压内容过大，无法在线预览。');
        }
        chunks.push(value);
      }
    }
  } catch (error) {
    if (error instanceof OoxmlZipError) throw error;
    throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。', { cause: error });
  } finally {
    reader.releaseLock();
  }

  if (expectedSize > 0 && expectedSize !== 0xffffffff && total !== expectedSize) {
    throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function normalizeEntryName(rawName: string): string {
  return rawName.replaceAll('\\', '/').replace(/^\/+/, '');
}

/**
 * Pure-JS hardened ZIP reader for OOXML packages (`.xlsx`, `.docx`, `.pptx`).
 * Enforces OLE2 detection, encryption detection (ZIP bit 0 and OOXML EncryptionInfo/EncryptedPackage),
 * entry count cap, and per-entry / total decompressed Zip Bomb guards.
 */
export async function readZipEntries(
  bytes: ArrayBuffer | Uint8Array,
  options: ReadZipOptions = {},
): Promise<Map<string, Uint8Array>> {
  const maxEntryBytes = options.maxEntryBytes ?? MAX_OOXML_ENTRY_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_OOXML_TOTAL_BYTES;
  const maxEntries = options.maxEntries ?? MAX_OOXML_ENTRIES;

  const u8 = toUint8Array(bytes);
  if (hasOle2Magic(u8)) {
    throw new OoxmlZipError(
      'ole2-legacy',
      '检测到旧版二进制 Office（OLE2）或受加密保护的文件，无法在线解析，请使用系统默认应用打开。',
    );
  }
  if (u8.byteLength < 22) {
    throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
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
    throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > eocdOffset || totalEntries === 0xffff) {
    throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
  }
  if (totalEntries > maxEntries) {
    throw new OoxmlZipError('zip-bomb', '文件包含过多压缩条目，超出在线预览安全限制。');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries = new Map<string, Uint8Array>();
  let cursor = cdOffset;
  let totalDecompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & 0x0001) !== 0) {
      throw new OoxmlZipError('encrypted', '文件受密码保护，无法在线解析，请使用系统默认应用打开。');
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
    }
    const entryName = normalizeEntryName(decoder.decode(u8.subarray(cursor + 46, cursor + 46 + nameLen)));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/')) continue;
    if (entryName.toLowerCase() === 'encryptioninfo' || entryName.toLowerCase() === 'encryptedpackage') {
      throw new OoxmlZipError('encrypted', '文件受密码保护，无法在线解析，请使用系统默认应用打开。');
    }
    if (uncompressedSize > maxEntryBytes && uncompressedSize !== 0xffffffff) {
      throw new OoxmlZipError('zip-bomb', '文件解压内容过大，无法在线预览。');
    }
    if (localHeaderOffset + 30 > u8.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > u8.byteLength) {
      throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
    }

    const rawSlice = u8.subarray(dataStart, dataStart + compressedSize);
    let data: Uint8Array;
    if (method === 0) {
      if (compressedSize > maxEntryBytes) {
        throw new OoxmlZipError('zip-bomb', '文件解压内容过大，无法在线预览。');
      }
      if (compressedSize !== uncompressedSize && uncompressedSize !== 0) {
        throw new OoxmlZipError('corrupted', '文件压缩包格式无效或已损坏。');
      }
      data = u8.slice(dataStart, dataStart + compressedSize);
    } else if (method === 8) {
      data = await inflateRawBytes(rawSlice, uncompressedSize, maxEntryBytes);
    } else {
      throw new OoxmlZipError('unsupported-compression', '文件使用了暂不支持的压缩方式。');
    }

    totalDecompressed += data.byteLength;
    if (totalDecompressed > maxTotalBytes) {
      throw new OoxmlZipError('zip-bomb', '文件解压总大小超出安全限制，无法在线预览。');
    }
    entries.set(entryName, data);
  }

  return entries;
}

export function getZipEntry(entries: Map<string, Uint8Array>, targetPath: string): Uint8Array | undefined {
  const normalized = normalizeEntryName(targetPath);
  const direct = entries.get(normalized);
  if (direct) return direct;
  const lower = normalized.toLowerCase();
  for (const [key, value] of entries) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export interface XmlNode {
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
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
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
      if (end < 0) throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');
      idx = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');
      stack[stack.length - 1].text += xml.slice(lt + 9, end);
      idx = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');
      idx = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end < 0) throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');
      idx = end + 1;
      continue;
    }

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
    if (cursor >= xml.length) throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');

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

export function parseXmlDocument(bytes: Uint8Array): XmlNode {
  const xml = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || !doc.documentElement) {
      throw new OoxmlZipError('xml-corrupted', '文档 XML 结构已损坏。');
    }
    return domElementToXmlNode(doc.documentElement);
  }
  return parseXmlFallback(xml);
}

export function collectText(node: XmlNode, skipTags: Set<string> = new Set()): string {
  if (skipTags.has(node.tag)) return '';
  let out = node.text;
  for (const child of node.children) {
    out += collectText(child, skipTags);
  }
  return out;
}

export function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter(child => child.tag === tag);
}

export function findFirstChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find(child => child.tag === tag);
}

export function findDescendants(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (child.tag === tag) out.push(child);
    findDescendants(child, tag, out);
  }
  return out;
}

/**
 * Safely resolve an internal ZIP target relative to `baseDir` (e.g. `ppt/slides/` + `../media/image1.png` -> `ppt/media/image1.png`).
 * Returns empty string if the target attempts to traverse above archive root.
 */
export function resolveZipRelativePath(baseDir: string, target: string): string {
  const raw = target.replaceAll('\\', '/').trim();
  if (!raw) return '';
  const combined = raw.startsWith('/')
    ? raw.slice(1)
    : `${baseDir.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+$/, '')}/${raw}`;
  const segments: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return '';
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join('/');
}

export interface OoxmlRelationship {
  id: string;
  type: string;
  target: string;
  resolvedPath: string;
  isExternal: boolean;
}

export function parseRelationships(
  entries: Map<string, Uint8Array>,
  relsPath: string,
  baseDir: string,
): Map<string, OoxmlRelationship> {
  const map = new Map<string, OoxmlRelationship>();
  const bytes = getZipEntry(entries, relsPath);
  if (!bytes) return map;
  const root = parseXmlDocument(bytes);
  for (const rel of findChildren(root, 'Relationship')) {
    const id = rel.attrs.Id ?? '';
    const target = rel.attrs.Target ?? '';
    const type = rel.attrs.Type ?? '';
    if (!id || !target) continue;
    const isExternal = (rel.attrs.TargetMode ?? '').toLowerCase() === 'external'
      || /^[a-z][a-z0-9+.-]*:/i.test(target);
    const resolvedPath = isExternal ? '' : resolveZipRelativePath(baseDir, target);
    map.set(id, { id, type, target, resolvedPath, isExternal });
  }
  return map;
}

/**
 * Restrict embedded OOXML images to safe raster formats (no SVG scripts, no EMF/WMF).
 */
export function inferImageMimeType(path: string, bytes?: Uint8Array): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.svg') || lower.endsWith('.emf') || lower.endsWith('.wmf')) return null;

  if (bytes && bytes.length >= 4) {
    // PNG magic
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    // JPEG magic
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    // GIF magic
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    // WEBP magic: RIFF....WEBP
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'image/webp';
    }
    // BMP magic
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  }
  return null;
}

export function classifyOoxmlError(
  error: unknown,
): { code: 'encrypted' | 'legacy-binary' | 'oversized' | 'corrupted'; message: string } {
  if (error instanceof OoxmlZipError) {
    if (error.code === 'encrypted') return { code: 'encrypted', message: error.message };
    if (error.code === 'ole2-legacy') return { code: 'encrypted', message: error.message };
    if (error.code === 'zip-bomb') return { code: 'oversized', message: error.message };
    return { code: 'corrupted', message: error.message };
  }
  const message = error instanceof Error && error.message
    ? error.message
    : '未能解析该 Office 文档，请检查文件是否损坏或受密码保护。';
  if (/加密|密码|encrypted|password/i.test(message)) return { code: 'encrypted', message };
  if (/旧版|\.doc\b|\.ppt\b|\.xls\b/i.test(message)) return { code: 'legacy-binary', message };
  if (/过大|超出.*限制/i.test(message)) return { code: 'oversized', message };
  return { code: 'corrupted', message };
}
