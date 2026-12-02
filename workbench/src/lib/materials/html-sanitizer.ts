import { slugifyHeadingText } from './plugins/markdown.ts';
import { countLinesInText } from './text-encoding.ts';
import type { MaterialOutlineItem } from './types.ts';

export type SafeHtmlTag =
  | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
  | 'div' | 'section' | 'article' | 'main' | 'header' | 'footer' | 'nav' | 'aside'
  | 'p' | 'blockquote' | 'pre' | 'hr' | 'br' | 'figure' | 'figcaption' | 'details' | 'summary'
  | 'ul' | 'ol' | 'li' | 'dl' | 'dt' | 'dd'
  | 'table' | 'thead' | 'tbody' | 'tfoot' | 'tr' | 'th' | 'td' | 'caption'
  | 'a' | 'img' | 'code' | 'span' | 'strong' | 'b' | 'em' | 'i' | 'u' | 's'
  | 'del' | 'ins' | 'mark' | 'sup' | 'sub' | 'small' | 'abbr' | 'kbd' | 'samp' | 'var';

export interface SafeHtmlAttrs {
  href?: string;
  target?: '_blank';
  rel?: 'noopener noreferrer';
  src?: string;
  alt?: string;
  title?: string;
  id?: string;
  colSpan?: number;
  rowSpan?: number;
  start?: number;
  style?: Record<string, string>;
}

export type SanitizedHtmlNode =
  | { type: 'text'; text: string }
  | {
      type: 'element';
      tag: SafeHtmlTag;
      attrs: SafeHtmlAttrs;
      headingId?: string;
      headingText?: string;
      children: SanitizedHtmlNode[];
    }
  | {
      type: 'blocked-media';
      alt: string;
      reason: 'external' | 'unsafe';
    };

export interface HtmlBlockedStats {
  scripts: number;
  handlers: number;
  activeElements: number;
  externalResources: number;
  unsafeLinks: number;
}

export interface SanitizedHtmlDocument {
  title?: string;
  outline: MaterialOutlineItem[];
  blocks: SanitizedHtmlNode[];
  plainText: string;
  blockedStats: HtmlBlockedStats;
  truncated: boolean;
}

export interface HtmlSkeleton {
  title?: string;
  outline: MaterialOutlineItem[];
  lineCount: number;
}

const DEFAULT_MAX_HTML_CHARS = 512 * 1024;
const DEFAULT_MAX_OUTLINE_ITEMS = 120;
const MAX_DOM_DEPTH = 64;

const SAFE_HTML_TAGS = new Set<SafeHtmlTag>([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside',
  'p', 'blockquote', 'pre', 'hr', 'br', 'figure', 'figcaption', 'details', 'summary',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'a', 'img', 'code', 'span', 'strong', 'b', 'em', 'i', 'u', 's',
  'del', 'ins', 'mark', 'sup', 'sub', 'small', 'abbr', 'kbd', 'samp', 'var',
]);

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
]);

const DROP_SUBTREE_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'applet', 'base', 'meta', 'link', 'svg', 'math', 'canvas', 'audio',
  'video', 'source', 'track', 'portal', 'template', 'noscript',
  'input', 'select', 'option', 'optgroup', 'textarea', 'button', 'map', 'area',
  'head', 'title',
]);

const ACTIVE_REPORTED_TAGS = new Set([
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'meta',
  'link', 'svg', 'math', 'canvas', 'audio', 'video', 'portal', 'template', 'noscript',
]);

const UNWRAP_TAGS = new Set([
  'html', 'body', 'form', 'center', 'font', 'label', 'fieldset', 'legend', 'colgroup', 'col',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'title', 'textarea', 'xmp']);

const BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'section', 'article', 'main',
  'header', 'footer', 'nav', 'aside', 'p', 'blockquote', 'pre', 'hr',
  'figure', 'figcaption', 'details', 'summary', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'caption',
]);

const IMPLICIT_CLOSE_SAME_TAG = new Set(['p', 'li', 'dt', 'dd', 'td', 'th', 'tr']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  micro: 'µ',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  lambda: 'λ',
  mu: 'μ',
  pi: 'π',
  sigma: 'σ',
  chi: 'χ',
  omega: 'ω',
  le: '≤',
  ge: '≥',
  ne: '≠',
  approx: '≈',
  rarr: '→',
  larr: '←',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x?[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return full; }
      }
      return full;
    }
    if (entity.startsWith('#')) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return full; }
      }
      return full;
    }
    return NAMED_ENTITIES[entity] ?? NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function stripAsciiControls(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) continue;
    out += value[i];
  }
  return out;
}

function hasExternalUrlScheme(value: string): boolean {
  const cleaned = stripAsciiControls(decodeHtmlEntities(value)).toLowerCase();
  return cleaned.startsWith('http://') || cleaned.startsWith('https://') || cleaned.startsWith('//');
}

export function sanitizeHtmlHref(rawHref: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return null;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  if (decoded.startsWith('//')) return null;
  if (decoded.startsWith('#')) return decoded;
  try {
    const parsed = new URL(decoded);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeHtmlImageSrc(
  rawSrc: string,
): { ok: true; src: string } | { ok: false; reason: 'external' | 'unsafe' } {
  const decoded = decodeHtmlEntities(rawSrc).trim();
  if (!decoded) return { ok: false, reason: 'unsafe' };
  const compact = stripAsciiControls(decoded);
  const lower = compact.toLowerCase();

  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return { ok: false, reason: 'unsafe' };
  }
  if (lower.startsWith('data:')) {
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(compact);
    if (!match) {
      return { ok: false, reason: 'unsafe' };
    }
    const subtype = match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase();
    return { ok: true, src: `data:image/${subtype};base64,${match[2]}` };
  }
  return { ok: false, reason: 'external' };
}

const SAFE_CSS_PROPERTY_MAP: Record<string, string> = {
  color: 'color',
  'background-color': 'backgroundColor',
  'text-align': 'textAlign',
  'font-weight': 'fontWeight',
  'font-style': 'fontStyle',
  'text-decoration': 'textDecoration',
  'white-space': 'whiteSpace',
};

const SAFE_CSS_VALUE_RE = /^[#A-Za-z0-9\s.,()%+-]+$/;

function sanitizeInlineStyle(
  rawStyle: string,
  stats: HtmlBlockedStats,
): Record<string, string> | undefined {
  const decoded = decodeHtmlEntities(rawStyle);
  const withoutComments = decoded.replace(/\/\*[\s\S]*?\*\//g, '');
  const unescaped = withoutComments.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, '$1');
  const lowerAll = unescaped.toLowerCase();
  if (/(?:@import|url\s*\(|expression\s*\(|-moz-binding|behavior\s*:|javascript:|vbscript:)/i.test(lowerAll)) {
    const urlMatches = lowerAll.match(/url\s*\(\s*['"]?\s*([^)'"\s]+)/gi) ?? [];
    for (const match of urlMatches) {
      const inner = match.replace(/^url\s*\(\s*['"]?\s*/i, '');
      if (inner.startsWith('http://') || inner.startsWith('https://') || inner.startsWith('//')) {
        stats.externalResources += 1;
      }
    }
    if (/@import/i.test(lowerAll)) {
      stats.externalResources += 1;
    }
  }

  const out: Record<string, string> = {};
  for (const decl of withoutComments.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const rawProp = decl.slice(0, colon).trim().toLowerCase();
    const camelProp = SAFE_CSS_PROPERTY_MAP[rawProp];
    if (!camelProp) continue;
    const rawVal = decl.slice(colon + 1).trim();
    if (!rawVal || rawVal.length > 80) continue;
    const valUnescaped = rawVal.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, '$1');
    if (/(?:url\s*\(|expression\s*\(|var\s*\(|image-set\s*\(|javascript:|vbscript:)/i.test(valUnescaped)) {
      continue;
    }
    if (!SAFE_CSS_VALUE_RE.test(rawVal)) continue;
    out[camelProp] = rawVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function scanCssTextForExternalFetches(cssText: string, stats: HtmlBlockedStats): void {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const unescaped = withoutComments.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, '$1').toLowerCase();
  if (/@import\b/.test(unescaped)) {
    stats.externalResources += 1;
  }
  const urlMatches = unescaped.match(/url\s*\(\s*['"]?\s*([^)'"\s]+)/g) ?? [];
  for (const m of urlMatches) {
    const target = m.replace(/^url\s*\(\s*['"]?\s*/, '');
    if (target.startsWith('http://') || target.startsWith('https://') || target.startsWith('//')) {
      stats.externalResources += 1;
    }
  }
}

interface ParsedAttr {
  name: string;
  value: string;
}

type HtmlToken =
  | { type: 'text'; text: string }
  | { type: 'start'; tag: string; attrs: ParsedAttr[]; selfClosing: boolean }
  | { type: 'end'; tag: string };

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isTagNameChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || ch === '-' || ch === '_' || ch === ':';
}

function tokenizeHtml(raw: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    const lt = raw.indexOf('<', i);
    if (lt === -1) {
      const tail = raw.slice(i);
      if (tail) tokens.push({ type: 'text', text: decodeHtmlEntities(tail) });
      break;
    }
    if (lt > i) {
      tokens.push({ type: 'text', text: decodeHtmlEntities(raw.slice(i, lt)) });
    }

    // Comment <!-- ... -->
    if (raw.startsWith('<!--', lt)) {
      const endComment = raw.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Doctype / declaration / PI <!...> or <?...>
    const nextCh = raw[lt + 1] ?? '';
    if (nextCh === '!' || nextCh === '?') {
      const gt = raw.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // End tag </tag>
    if (nextCh === '/') {
      let j = lt + 2;
      while (j < len && isWhitespace(raw[j])) j += 1;
      const nameStart = j;
      while (j < len && isTagNameChar(raw[j])) j += 1;
      const tagName = raw.slice(nameStart, j).toLowerCase();
      const gt = raw.indexOf('>', j);
      i = gt === -1 ? len : gt + 1;
      if (tagName) {
        tokens.push({ type: 'end', tag: tagName });
      }
      continue;
    }

    // Start tag <tag ...>
    let j = lt + 1;
    if (j >= len || !((raw[j] >= 'a' && raw[j] <= 'z') || (raw[j] >= 'A' && raw[j] <= 'Z'))) {
      tokens.push({ type: 'text', text: '<' });
      i = lt + 1;
      continue;
    }
    const nameStart = j;
    while (j < len && isTagNameChar(raw[j])) j += 1;
    const tagName = raw.slice(nameStart, j).toLowerCase();

    const attrs: ParsedAttr[] = [];
    let selfClosing = false;

    while (j < len) {
      while (j < len && isWhitespace(raw[j])) j += 1;
      if (j >= len) break;
      if (raw[j] === '>') {
        j += 1;
        break;
      }
      if (raw[j] === '/' && raw[j + 1] === '>') {
        selfClosing = true;
        j += 2;
        break;
      }
      if (raw[j] === '/') {
        j += 1;
        continue;
      }

      const attrStart = j;
      while (j < len && !isWhitespace(raw[j]) && raw[j] !== '=' && raw[j] !== '>' && !(raw[j] === '/' && raw[j + 1] === '>')) {
        j += 1;
      }
      const attrName = raw.slice(attrStart, j).toLowerCase();
      while (j < len && isWhitespace(raw[j])) j += 1;

      let attrValue = '';
      if (j < len && raw[j] === '=') {
        j += 1;
        while (j < len && isWhitespace(raw[j])) j += 1;
        if (j < len && (raw[j] === '"' || raw[j] === "'")) {
          const quote = raw[j];
          j += 1;
          const valStart = j;
          const endQuote = raw.indexOf(quote, j);
          if (endQuote === -1) {
            attrValue = raw.slice(valStart);
            j = len;
          } else {
            attrValue = raw.slice(valStart, endQuote);
            j = endQuote + 1;
          }
        } else {
          const valStart = j;
          while (j < len && !isWhitespace(raw[j]) && raw[j] !== '>') j += 1;
          attrValue = raw.slice(valStart, j);
        }
      }
      if (attrName) {
        attrs.push({ name: attrName, value: decodeHtmlEntities(attrValue) });
      }
    }

    i = j;
    tokens.push({ type: 'start', tag: tagName, attrs, selfClosing });

    // Consume raw text tags until matching </tagName>
    if (!selfClosing && RAW_TEXT_TAGS.has(tagName)) {
      const lowerRest = raw.slice(i).toLowerCase();
      const closeNeedle = `</${tagName}`;
      let searchFrom = 0;
      let closeIdx = -1;
      while (searchFrom < lowerRest.length) {
        const idx = lowerRest.indexOf(closeNeedle, searchFrom);
        if (idx === -1) break;
        const after = lowerRest[idx + closeNeedle.length];
        if (after === undefined || after === '>' || isWhitespace(after) || after === '/') {
          closeIdx = idx;
          break;
        }
        searchFrom = idx + closeNeedle.length;
      }
      if (closeIdx === -1) {
        const content = raw.slice(i);
        if (content) {
          tokens.push({
            type: 'text',
            text: tagName === 'title' || tagName === 'textarea' ? decodeHtmlEntities(content) : content,
          });
        }
        i = len;
      } else {
        const content = raw.slice(i, i + closeIdx);
        if (content) {
          tokens.push({
            type: 'text',
            text: tagName === 'title' || tagName === 'textarea' ? decodeHtmlEntities(content) : content,
          });
        }
        const gt = raw.indexOf('>', i + closeIdx);
        i = gt === -1 ? len : gt + 1;
        tokens.push({ type: 'end', tag: tagName });
      }
    }
  }

  return tokens;
}

interface RawAstElement {
  type: 'element';
  tag: string;
  attrs: ParsedAttr[];
  children: RawAstNode[];
}

type RawAstNode = { type: 'text'; text: string } | RawAstElement;

function buildRawAst(tokens: HtmlToken[]): RawAstNode[] {
  const root: RawAstElement = { type: 'element', tag: '#root', attrs: [], children: [] };
  const stack: RawAstElement[] = [root];

  for (const token of tokens) {
    if (token.type === 'text') {
      const parent = stack[stack.length - 1];
      const prev = parent.children[parent.children.length - 1];
      if (prev && prev.type === 'text') prev.text += token.text;
      else parent.children.push({ type: 'text', text: token.text });
      continue;
    }

    if (token.type === 'start') {
      const tag = token.tag;
      // Implicitly close sibling tags such as <p>, <li>, <td>, <th>, <tr>
      if (IMPLICIT_CLOSE_SAME_TAG.has(tag)) {
        const top = stack[stack.length - 1];
        if (top.tag === tag) {
          stack.pop();
        } else if ((tag === 'td' || tag === 'th') && (top.tag === 'td' || top.tag === 'th')) {
          stack.pop();
        } else if (tag === 'tr' && (top.tag === 'td' || top.tag === 'th')) {
          stack.pop();
          if (stack[stack.length - 1]?.tag === 'tr') stack.pop();
        }
      }

      if (stack.length >= MAX_DOM_DEPTH) {
        continue;
      }

      const el: RawAstElement = { type: 'element', tag, attrs: token.attrs, children: [] };
      stack[stack.length - 1].children.push(el);
      if (!token.selfClosing && !VOID_TAGS.has(tag)) {
        stack.push(el);
      }
      continue;
    }

    // End tag
    const closeTag = token.tag;
    for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
      if (stack[idx].tag === closeTag) {
        stack.length = idx;
        break;
      }
    }
  }

  return root.children;
}

function collectRawText(nodes: RawAstNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') out += node.text;
    else out += collectRawText(node.children);
  }
  return out;
}

function collectSanitizedPlainText(nodes: SanitizedHtmlNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.text;
    } else if (node.type === 'blocked-media') {
      if (node.alt) out += `[${node.alt}]`;
    } else {
      if (node.tag === 'br') {
        out += '\n';
        continue;
      }
      if (node.tag === 'hr') {
        out += '\n---\n';
        continue;
      }
      const isBlock = BLOCK_TAGS.has(node.tag);
      if (isBlock && out && !out.endsWith('\n')) out += '\n';
      const inner = collectSanitizedPlainText(node.children);
      out += inner;
      if (node.tag === 'td' || node.tag === 'th') {
        if (inner && !out.endsWith('\t') && !out.endsWith('\n')) out += '\t';
      } else if (isBlock && out && !out.endsWith('\n')) {
        out += '\n';
      }
    }
  }
  return out;
}

function countBlockedAttrsOnDroppedElement(attrs: ParsedAttr[], stats: HtmlBlockedStats): void {
  for (const attr of attrs) {
    if (attr.name.startsWith('on')) {
      stats.handlers += 1;
    } else if (
      (attr.name === 'src' || attr.name === 'href' || attr.name === 'data' || attr.name === 'srcset')
      && hasExternalUrlScheme(attr.value)
    ) {
      stats.externalResources += 1;
    } else if (attr.name === 'content' && /url\s*=?\s*(?:https?:)?\/\//i.test(attr.value)) {
      stats.externalResources += 1;
    }
  }
}

export function sanitizeHtmlToDocument(
  rawHtml: string,
  options: { maxChars?: number; maxOutlineItems?: number } = {},
): SanitizedHtmlDocument {
  const maxChars = options.maxChars ?? DEFAULT_MAX_HTML_CHARS;
  const maxOutlineItems = options.maxOutlineItems ?? DEFAULT_MAX_OUTLINE_ITEMS;
  const truncated = rawHtml.length > maxChars;
  const working = truncated ? rawHtml.slice(0, maxChars) : rawHtml;

  const tokens = tokenizeHtml(working);
  const rawAst = buildRawAst(tokens);

  const blockedStats: HtmlBlockedStats = {
    scripts: 0,
    handlers: 0,
    activeElements: 0,
    externalResources: 0,
    unsafeLinks: 0,
  };
  let documentTitle: string | undefined;
  const headings: MaterialOutlineItem[] = [];

  const scanHeadOrDroppedSubtree = (el: RawAstElement): void => {
    if (el.tag === 'title' && !documentTitle) {
      const candidate = collectRawText(el.children).replace(/\s+/g, ' ').trim();
      if (candidate) documentTitle = candidate.slice(0, 160);
    }
    if (el.tag === 'script') {
      blockedStats.scripts += 1;
      countBlockedAttrsOnDroppedElement(el.attrs, blockedStats);
    } else if (el.tag === 'style') {
      scanCssTextForExternalFetches(collectRawText(el.children), blockedStats);
    } else if (ACTIVE_REPORTED_TAGS.has(el.tag)) {
      blockedStats.activeElements += 1;
      countBlockedAttrsOnDroppedElement(el.attrs, blockedStats);
    }
    for (const child of el.children) {
      if (child.type === 'element') {
        scanHeadOrDroppedSubtree(child);
      }
    }
  };

  const sanitizeNodes = (nodes: RawAstNode[], depth: number): SanitizedHtmlNode[] => {
    if (depth >= MAX_DOM_DEPTH) return [];
    const out: SanitizedHtmlNode[] = [];

    for (const node of nodes) {
      if (node.type === 'text') {
        if (node.text) out.push({ type: 'text', text: node.text });
        continue;
      }

      const tag = node.tag;
      if (DROP_SUBTREE_TAGS.has(tag)) {
        scanHeadOrDroppedSubtree(node);
        continue;
      }

      // Inspect common attributes (stripping all on*, srcset, etc.)
      const attrMap = new Map<string, string>();
      for (const attr of node.attrs) {
        if (attr.name.startsWith('on')) {
          blockedStats.handlers += 1;
          continue;
        }
        if (attr.name === 'srcset') {
          if (attr.value.split(',').some(part => hasExternalUrlScheme(part.trim().split(/\s+/)[0] ?? ''))) {
            blockedStats.externalResources += 1;
          }
          continue;
        }
        if (attr.name === 'background' || attr.name === 'poster' || attr.name === 'lowsrc' || attr.name === 'dynsrc' || attr.name === 'ping') {
          if (hasExternalUrlScheme(attr.value)) {
            blockedStats.externalResources += 1;
          }
          continue;
        }
        if (!attrMap.has(attr.name)) {
          attrMap.set(attr.name, attr.value);
        }
      }

      if (UNWRAP_TAGS.has(tag)) {
        out.push(...sanitizeNodes(node.children, depth + 1));
        continue;
      }

      if (!SAFE_HTML_TAGS.has(tag as SafeHtmlTag)) {
        out.push(...sanitizeNodes(node.children, depth + 1));
        continue;
      }

      const safeTag = tag as SafeHtmlTag;

      if (safeTag === 'img') {
        const rawSrc = attrMap.get('src') ?? '';
        const alt = (attrMap.get('alt') ?? '').replace(/\s+/g, ' ').trim();
        const checked = sanitizeHtmlImageSrc(rawSrc);
        if (!checked.ok) {
          if (checked.reason === 'external') blockedStats.externalResources += 1;
          else blockedStats.unsafeLinks += 1;
          out.push({ type: 'blocked-media', alt, reason: checked.reason });
          continue;
        }
        const safeAttrs: SafeHtmlAttrs = {
          src: checked.src,
          ...(alt ? { alt } : {}),
        };
        const titleAttr = attrMap.get('title')?.trim();
        if (titleAttr) safeAttrs.title = titleAttr;
        out.push({ type: 'element', tag: 'img', attrs: safeAttrs, children: [] });
        continue;
      }

      const children = sanitizeNodes(node.children, depth + 1);
      const safeAttrs: SafeHtmlAttrs = {};

      const idAttr = attrMap.get('id')?.trim();
      if (idAttr && /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/.test(idAttr)) {
        safeAttrs.id = idAttr;
      }
      const titleAttr = attrMap.get('title')?.trim();
      if (titleAttr) safeAttrs.title = titleAttr;

      const styleAttr = attrMap.get('style');
      if (styleAttr) {
        const safeStyle = sanitizeInlineStyle(styleAttr, blockedStats);
        if (safeStyle) safeAttrs.style = safeStyle;
      }

      if (safeTag === 'td' || safeTag === 'th') {
        const cs = Number.parseInt(attrMap.get('colspan') ?? '', 10);
        if (Number.isFinite(cs) && cs > 1 && cs <= 64) safeAttrs.colSpan = cs;
        const rs = Number.parseInt(attrMap.get('rowspan') ?? '', 10);
        if (Number.isFinite(rs) && rs > 1 && rs <= 64) safeAttrs.rowSpan = rs;
      }

      if (safeTag === 'ol') {
        const start = Number.parseInt(attrMap.get('start') ?? '', 10);
        if (Number.isFinite(start) && start >= 0 && start <= 100_000) safeAttrs.start = start;
      }

      if (safeTag === 'a') {
        const rawHref = attrMap.get('href');
        const safeHref = rawHref ? sanitizeHtmlHref(rawHref) : null;
        if (!safeHref) {
          if (rawHref) blockedStats.unsafeLinks += 1;
          out.push({ type: 'element', tag: 'span', attrs: safeAttrs, children });
          continue;
        }
        safeAttrs.href = safeHref;
        if (!safeHref.startsWith('#')) {
          safeAttrs.target = '_blank';
          safeAttrs.rel = 'noopener noreferrer';
        }
      }

      if (HEADING_TAGS.has(safeTag)) {
        const headingText = collectSanitizedPlainText(children).replace(/\s+/g, ' ').trim();
        const level = Number.parseInt(safeTag.slice(1), 10);
        if (headingText) {
          const headingId = slugifyHeadingText(headingText, headings.length + 1);
          if (headings.length < maxOutlineItems) {
            headings.push({
              id: headingId,
              title: headingText.slice(0, 120),
              level,
            });
          }
          out.push({
            type: 'element',
            tag: safeTag,
            attrs: safeAttrs,
            headingId,
            headingText: headingText.slice(0, 120),
            children,
          });
          continue;
        }
      }

      out.push({
        type: 'element',
        tag: safeTag,
        attrs: safeAttrs,
        children,
      });
    }

    return out;
  };

  const blocks = sanitizeNodes(rawAst, 0);
  const rawPlain = collectSanitizedPlainText(blocks);
  const normalizedPlain = rawPlain
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, '').trim())
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
    .join('\n')
    .trim();

  const plainText = documentTitle && !normalizedPlain.startsWith(documentTitle)
    ? `${documentTitle}\n\n${normalizedPlain}`.trim()
    : (normalizedPlain || documentTitle || '');

  const outline: MaterialOutlineItem[] = [];
  if (documentTitle) {
    outline.push({
      id: 'html-title',
      title: documentTitle.slice(0, 120),
      level: 0,
    });
  }
  for (const h of headings) {
    if (outline.length >= maxOutlineItems) break;
    outline.push(h);
  }

  return {
    ...(documentTitle ? { title: documentTitle } : {}),
    outline,
    blocks,
    plainText,
    blockedStats,
    truncated,
  };
}

export function extractHtmlSkeleton(
  rawHtml: string,
  options: { maxChars?: number; maxOutlineItems?: number } = {},
): HtmlSkeleton {
  const doc = sanitizeHtmlToDocument(rawHtml, options);
  return {
    ...(doc.title ? { title: doc.title } : {}),
    outline: doc.outline,
    lineCount: countLinesInText(rawHtml),
  };
}
