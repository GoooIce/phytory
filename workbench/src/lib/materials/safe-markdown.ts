export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'em'; children: MarkdownInline[] }
  | { type: 'del'; children: MarkdownInline[] }
  | { type: 'code'; text: string }
  | { type: 'sup'; children: MarkdownInline[] }
  | { type: 'sub'; children: MarkdownInline[] }
  | { type: 'math'; tex: string }
  | { type: 'link'; href: string; children: MarkdownInline[] }
  | { type: 'rel-path'; path: string; children: MarkdownInline[] }
  | { type: 'footnote-ref'; id: string }
  | { type: 'image-alt'; alt: string }
  | { type: 'br' };

export type MarkdownTableAlignment = 'left' | 'center' | 'right' | null;
export type MarkdownCalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export interface MarkdownListItem {
  children: MarkdownInline[];
  checked?: boolean;
  sublists?: MarkdownListBlock[];
}

export interface MarkdownListBlock {
  type: 'list';
  ordered: boolean;
  start: number;
  items: MarkdownListItem[];
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInline[] }
  | { type: 'paragraph'; children: MarkdownInline[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'math-block'; tex: string }
  | { type: 'blockquote'; callout?: MarkdownCalloutKind; blocks: MarkdownBlock[] }
  | MarkdownListBlock
  | { type: 'table'; headers: MarkdownInline[][]; alignments: MarkdownTableAlignment[]; rows: MarkdownInline[][][] }
  | { type: 'footnotes'; items: Array<{ id: string; blocks: MarkdownBlock[] }> }
  | { type: 'hr' };

export type MathNode =
  | { type: 'text'; text: string }
  | { type: 'sup'; children: MathNode[] }
  | { type: 'sub'; children: MathNode[] }
  | { type: 'frac'; num: MathNode[]; den: MathNode[] };

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  sim: '∼', simeq: '≃', equiv: '≡', propto: '∝', infty: '∞',
  sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
  dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮', degree: '°',
  '%': '%', '_': '_', '{': '{', '}': '}', ',': ' ', ';': ' ', quad: '  ', qquad: '    ',
};

function readMathGroup(src: string, start: number): { content: string; next: number } {
  let i = start;
  while (i < src.length && src[i] === ' ') i++;
  if (src[i] === '{') {
    let depth = 1;
    let j = i + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === '\\' && j + 1 < src.length) { j += 2; continue; }
      if (src[j] === '{') depth++;
      else if (src[j] === '}') depth--;
      j++;
    }
    return { content: src.slice(i + 1, Math.max(i + 1, j - 1)), next: j };
  }
  if (src[i] === '\\') {
    const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
    if (m) return { content: m[0], next: i + m[0].length };
  }
  return { content: src[i] ?? '', next: Math.min(src.length, i + 1) };
}

function pushMathText(out: MathNode[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

/** Convert common scientific LaTeX expressions into safe, structured display nodes without external deps. */
export function parseSafeMath(tex: string): MathNode[] {
  const out: MathNode[] = [];
  let i = 0;
  while (i < tex.length) {
    const ch = tex[i];
    if (ch === '\\') {
      const cmdMatch = /^\\([A-Za-z]+|[^A-Za-z\s])/.exec(tex.slice(i));
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        i += cmdMatch[0].length;
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const numG = readMathGroup(tex, i);
          const denG = readMathGroup(tex, numG.next);
          out.push({ type: 'frac', num: parseSafeMath(numG.content), den: parseSafeMath(denG.content) });
          i = denG.next;
          continue;
        }
        if (cmd === 'sqrt') {
          const arg = readMathGroup(tex, i);
          pushMathText(out, '√(');
          out.push(...parseSafeMath(arg.content));
          pushMathText(out, ')');
          i = arg.next;
          continue;
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'mathbf' || cmd === 'mathit' || cmd === 'operatorname' || cmd === 'textbf' || cmd === 'mathbb') {
          const arg = readMathGroup(tex, i);
          pushMathText(out, arg.content);
          i = arg.next;
          continue;
        }
        if (cmd === 'left' || cmd === 'right' || cmd === 'big' || cmd === 'Big') {
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, cmd)) {
          pushMathText(out, LATEX_SYMBOLS[cmd]);
          continue;
        }
        pushMathText(out, cmd);
        continue;
      }
    }
    if (ch === '^') {
      const arg = readMathGroup(tex, i + 1);
      out.push({ type: 'sup', children: parseSafeMath(arg.content) });
      i = arg.next;
      continue;
    }
    if (ch === '_') {
      const arg = readMathGroup(tex, i + 1);
      out.push({ type: 'sub', children: parseSafeMath(arg.content) });
      i = arg.next;
      continue;
    }
    if (ch === '{' || ch === '}') {
      i++;
      continue;
    }
    pushMathText(out, ch);
    i++;
  }
  return out;
}

export function sanitizeMarkdownHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  // Reject control characters and whitespace obfuscation (e.g., "java\tscript:")
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  if (trimmed.startsWith('//')) return null;
  if (trimmed.startsWith('#')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function isSafeRelativeFilePath(rawTarget: string): string | null {
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  if (!/^[\w./@-]+$/.test(trimmed)) return null;
  if (trimmed.includes('..')) return null;
  return trimmed;
}

function pushText(out: MarkdownInline[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    out.push({ type: 'text', text });
  }
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordBoundaryChar(ch: string | undefined): boolean {
  return !ch || !WORD_CHAR_RE.test(ch);
}

function findClosingMarker(
  source: string,
  start: number,
  marker: string,
  requireWordBoundary = false,
  deadAfter?: Map<string, number>,
): number {
  const key = requireWordBoundary ? `${marker}:wb` : marker;
  const deadStart = deadAfter?.get(key);
  if (deadStart !== undefined && start >= deadStart) {
    return -1;
  }
  let cursor = start;
  while (cursor < source.length) {
    const idx = source.indexOf(marker, cursor);
    if (idx < 0) {
      if (deadAfter) {
        deadAfter.set(key, deadStart === undefined ? start : Math.min(deadStart, start));
      }
      return -1;
    }
    if (idx > 0 && source[idx - 1] === '\\') {
      cursor = idx + 1;
      continue;
    }
    if (requireWordBoundary && !isWordBoundaryChar(source[idx + marker.length])) {
      cursor = idx + 1;
      continue;
    }
    return idx;
  }
  if (deadAfter) {
    deadAfter.set(key, deadStart === undefined ? start : Math.min(deadStart, start));
  }
  return -1;
}

function findInlineMathClose(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n') return -1;
    if (ch === '\\') { i += 2; continue; }
    if (ch === '$' && source[i - 1] !== ' ' && source[i - 1] !== '\t') {
      // Avoid closing before a digit like `$5 and $10`
      const next = source[i + 1];
      if (!next || !/\d/.test(next)) return i;
    }
    i++;
  }
  return -1;
}

function findMatchingCloseBracket(source: string, openIndex: number): number {
  let depth = 0;
  for (let idx = openIndex; idx < source.length; idx += 1) {
    const c = source[idx];
    if (c === '\\' && idx + 1 < source.length) {
      idx += 1;
      continue;
    }
    if (c === '\n') return -1;
    if (c === '[') depth += 1;
    else if (c === ']') {
      depth -= 1;
      if (depth === 0) return idx;
    }
  }
  return -1;
}

export function parseMarkdownInlines(source: string): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  const deadAfter = new Map<string, number>();
  let noCloseBracketFrom = Infinity;
  let noCloseParenFrom = Infinity;
  let noSingleTickFrom = Infinity;
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    // Escaped ASCII punctuation (including \$)
    if (ch === '\\' && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!~|<>$]/.test(source[i + 1])) {
      pushText(out, source[i + 1]);
      i += 2;
      continue;
    }

    // Hard line break
    if (ch === '\n') {
      out.push({ type: 'br' });
      i += 1;
      continue;
    }

    // Safe inline HTML tags: <br>, <br/>, <sup>...</sup>, <sub>...</sub>, and <https://...> autolinks
    if (ch === '<') {
      const brMatch = /^<br\s*\/?>/i.exec(source.slice(i));
      if (brMatch) {
        out.push({ type: 'br' });
        i += brMatch[0].length;
        continue;
      }
      const supMatch = /^<(sup|sub)>([^<\n]{1,80})<\/\1>/i.exec(source.slice(i));
      if (supMatch) {
        const tag = supMatch[1].toLowerCase() as 'sup' | 'sub';
        out.push({ type: tag, children: parseMarkdownInlines(supMatch[2]) });
        i += supMatch[0].length;
        continue;
      }
      const autoLinkMatch = /^<((?:https?:\/\/|mailto:)[^<>\s]+)>/i.exec(source.slice(i));
      if (autoLinkMatch) {
        const safeHref = sanitizeMarkdownHref(autoLinkMatch[1]);
        if (safeHref) {
          out.push({ type: 'link', href: safeHref, children: [{ type: 'text', text: autoLinkMatch[1] }] });
          i += autoLinkMatch[0].length;
          continue;
        }
      }
    }

    // Inline code `...`
    if (ch === '`') {
      let tickLen = 1;
      while (source[i + tickLen] === '`') tickLen++;
      if (tickLen > 1 || i + tickLen < noSingleTickFrom) {
        const delimiter = '`'.repeat(tickLen);
        const end = source.indexOf(delimiter, i + tickLen);
        if (end > i + tickLen - 1) {
          const raw = source.slice(i + tickLen, end);
          out.push({ type: 'code', text: raw.trim() });
          i = end + tickLen;
          continue;
        }
        if (tickLen === 1) {
          noSingleTickFrom = Math.min(noSingleTickFrom, i + tickLen);
        }
      }
    }

    // Inline math $...$ (Pandoc/GFM rules: no space after opening $, no space before closing $)
    if (ch === '$' && source[i + 1] !== '$' && source[i + 1] && source[i + 1] !== ' ' && source[i + 1] !== '\t') {
      const prev = source[i - 1];
      if (!prev || !/\d/.test(prev)) {
        const close = findInlineMathClose(source, i + 1);
        if (close > i + 1) {
          const tex = source.slice(i + 1, close).trim();
          // Guard against currency pairs like "$10 to $20" where inner text is purely plain numbers + spaces
          if (tex && !/^\d[\d,.\s]*$/.test(tex)) {
            out.push({ type: 'math', tex });
            i = close + 1;
            continue;
          }
        }
      }
    }

    // Footnote reference [^id]
    if (ch === '[' && source[i + 1] === '^') {
      const fnMatch = /^\[\^([A-Za-z0-9_-]{1,32})\]/.exec(source.slice(i));
      if (fnMatch) {
        out.push({ type: 'footnote-ref', id: fnMatch[1] });
        i += fnMatch[0].length;
        continue;
      }
    }

    // Image ![alt](src) -> safe alt fallback only
    if (ch === '!' && source[i + 1] === '[' && i + 2 < noCloseBracketFrom) {
      const closeBracket = source.indexOf(']', i + 2);
      if (closeBracket < 0) {
        noCloseBracketFrom = Math.min(noCloseBracketFrom, i + 2);
      } else if (source[closeBracket + 1] === '(' && closeBracket + 2 < noCloseParenFrom) {
        const closeParen = source.indexOf(')', closeBracket + 2);
        if (closeParen < 0) {
          noCloseParenFrom = Math.min(noCloseParenFrom, closeBracket + 2);
        } else {
          const alt = source.slice(i + 2, closeBracket).trim();
          out.push({ type: 'image-alt', alt: alt || '图片' });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Link [label](href) (supports balanced nested brackets like `[查看 [S1]](https://...)`)
    if (ch === '[' && i + 1 < noCloseBracketFrom) {
      const closeBracket = findMatchingCloseBracket(source, i);
      if (closeBracket < 0) {
        if (source.indexOf(']', i + 1) < 0) {
          noCloseBracketFrom = Math.min(noCloseBracketFrom, i + 1);
        }
      } else if (source[closeBracket + 1] === '(' && closeBracket + 2 < noCloseParenFrom) {
        const closeParen = source.indexOf(')', closeBracket + 2);
        if (closeParen < 0) {
          noCloseParenFrom = Math.min(noCloseParenFrom, closeBracket + 2);
        } else {
          const label = source.slice(i + 1, closeBracket);
          const rawTarget = source.slice(closeBracket + 2, closeParen).trim();
          const hrefToken = rawTarget.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').replace(/^<|>$/g, '');
          const safeHref = sanitizeMarkdownHref(hrefToken);
          const children = parseMarkdownInlines(label);
          if (safeHref) {
            out.push({ type: 'link', href: safeHref, children });
          } else {
            const relPath = isSafeRelativeFilePath(hrefToken);
            if (relPath) {
              out.push({ type: 'rel-path', path: relPath, children });
            } else {
              out.push(...children);
            }
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bare HTTP(S) URLs
    if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(source.slice(i)) && (i === 0 || !WORD_CHAR_RE.test(source[i - 1]))) {
      const urlMatch = /^https?:\/\/[^\s<>[\]'"`]+/i.exec(source.slice(i));
      if (urlMatch) {
        let rawUrl = urlMatch[0];
        while (rawUrl.length > 8 && /[.,;:!?。，；：！？）】》]$/.test(rawUrl)) {
          rawUrl = rawUrl.slice(0, -1);
        }
        const safeHref = sanitizeMarkdownHref(rawUrl);
        if (safeHref) {
          out.push({ type: 'link', href: safeHref, children: [{ type: 'text', text: rawUrl }] });
          i += rawUrl.length;
          continue;
        }
      }
    }

    // Strikethrough ~~...~~
    if (ch === '~' && source[i + 1] === '~') {
      const end = findClosingMarker(source, i + 2, '~~', false, deadAfter);
      if (end > i + 2) {
        out.push({ type: 'del', children: parseMarkdownInlines(source.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // Strong **...** or __...__
    if ((ch === '*' && source[i + 1] === '*') || (ch === '_' && source[i + 1] === '_')) {
      const marker = ch + ch;
      const isUnderscore = ch === '_';
      if (!isUnderscore || (isWordBoundaryChar(source[i - 1]) && source[i + 2] !== ' ')) {
        const end = findClosingMarker(source, i + 2, marker, isUnderscore, deadAfter);
        if (end > i + 2 && (!isUnderscore || source[end - 1] !== ' ')) {
          out.push({ type: 'strong', children: parseMarkdownInlines(source.slice(i + 2, end)) });
          i = end + 2;
          continue;
        }
      }
    }

    // Emphasis *...* or _..._
    if ((ch === '*' || ch === '_') && source[i + 1] !== ' ') {
      const isUnderscore = ch === '_';
      if (!isUnderscore || isWordBoundaryChar(source[i - 1])) {
        const end = findClosingMarker(source, i + 1, ch, isUnderscore, deadAfter);
        if (end > i + 1 && source[end - 1] !== ' ') {
          out.push({ type: 'em', children: parseMarkdownInlines(source.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }

    pushText(out, ch);
    i += 1;
  }

  return out;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableDelimiterRow(line: string): MarkdownTableAlignment[] | null {
  if (!line.includes('|') && !line.trim().startsWith('-')) return null;
  const cells = splitTableCells(line);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center');
    else if (cell.endsWith(':')) alignments.push('right');
    else if (cell.startsWith(':')) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

function isHorizontalRule(line: string): boolean {
  return /^(?:\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim());
}

function leadingSpaces(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') count += 1;
    else if (line[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function matchListLine(line: string): { indent: number; ordered: boolean; start: number; text: string; checked?: boolean } | null {
  const indent = leadingSpaces(line);
  const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
  const ol = /^\s*(\d+)\.\s+(.*)$/.exec(line);
  if (!ul && !ol) return null;
  const ordered = Boolean(ol);
  const start = ol ? Math.max(1, Number.parseInt(ol[1], 10)) : 1;
  let text = ol ? ol[2] : ul![1];
  let checked: boolean | undefined;
  const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
  if (task) {
    checked = task[1].toLowerCase() === 'x';
    text = task[2];
  }
  return { indent, ordered, start, text, ...(checked !== undefined ? { checked } : {}) };
}

function parseListBlock(lines: string[], startIndex: number): { block: MarkdownListBlock; nextIndex: number } {
  const first = matchListLine(lines[startIndex])!;
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const start = first.start;
  const items: MarkdownListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const m = matchListLine(lines[i]);
    if (!m || m.indent !== baseIndent || m.ordered !== ordered) break;
    const textLines = [m.text];
    const sublists: MarkdownListBlock[] = [];
    i++;

    while (i < lines.length) {
      if (lines[i].trim() === '') {
        // Peek ahead: if next non-empty line is indented deeper, keep going inside this item
        let peek = i + 1;
        while (peek < lines.length && lines[peek].trim() === '') peek++;
        if (peek < lines.length && leadingSpaces(lines[peek]) > baseIndent) {
          i = peek;
          continue;
        }
        break;
      }
      const nextList = matchListLine(lines[i]);
      if (nextList) {
        if (nextList.indent > baseIndent) {
          const nested = parseListBlock(lines, i);
          sublists.push(nested.block);
          i = nested.nextIndex;
          continue;
        }
        break;
      }
      if (leadingSpaces(lines[i]) > baseIndent) {
        textLines.push(lines[i].trim());
        i++;
        continue;
      }
      break;
    }

    items.push({
      children: parseMarkdownInlines(textLines.join('\n')),
      ...(m.checked !== undefined ? { checked: m.checked } : {}),
      ...(sublists.length > 0 ? { sublists } : {}),
    });
  }

  return {
    block: { type: 'list', ordered, start, items },
    nextIndex: i,
  };
}

function parseBlocksInternal(lines: string[], footnotesOut?: Map<string, string[]>): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Footnote definition [^id]: content
    if (footnotesOut) {
      const fnDef = /^\[\^([A-Za-z0-9_-]{1,32})\]:\s*(.*)$/.exec(line);
      if (fnDef) {
        const id = fnDef[1];
        const bodyLines = [fnDef[2]];
        i++;
        while (i < lines.length && (lines[i].startsWith('  ') || lines[i].startsWith('\t'))) {
          bodyLines.push(lines[i].replace(/^(?: {2,4}|\t)/, ''));
          i++;
        }
        footnotesOut.set(id, bodyLines);
        continue;
      }
    }

    // Display math block $$...$$ (single-line or multi-line)
    const trimmed = line.trim();
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        blocks.push({ type: 'math-block', tex: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        if (curTrim.endsWith('$$')) {
          const before = curTrim.slice(0, -2).trim();
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'math-block', tex: mathLines.join('\n').trim() });
      continue;
    }

    // Fenced code block ``` or ~~~
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        if (lines[i].trim().startsWith(fence[0].repeat(fence.length)) && lines[i].trim().replace(new RegExp(`^${fence[0]}+`), '').trim() === '') {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // ATX Heading
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const text = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      blocks.push({ type: 'heading', level, children: parseMarkdownInlines(text) });
      i++;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Blockquote / GitHub Callout Alert (> [!NOTE], > [!WARNING], etc.)
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && (/^\s*>/.test(lines[i]) || (lines[i].trim() !== '' && quoteLines.length > 0 && !/^(#{1,6}\s|```|~~~|[-*+]\s|\d+\.\s|\$\$)/.test(lines[i])))) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      let callout: MarkdownCalloutKind | undefined;
      if (quoteLines.length > 0) {
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(quoteLines[0].trim());
        if (alertMatch) {
          callout = alertMatch[1].toLowerCase() as MarkdownCalloutKind;
          if (alertMatch[2].trim()) quoteLines[0] = alertMatch[2].trim();
          else quoteLines.shift();
        }
      }
      blocks.push({
        type: 'blockquote',
        ...(callout ? { callout } : {}),
        blocks: parseBlocksInternal(quoteLines),
      });
      continue;
    }

    // GFM Pipe Table
    if (i + 1 < lines.length && lines[i].includes('|')) {
      const alignments = parseTableDelimiterRow(lines[i + 1]);
      if (alignments) {
        const headerCells = splitTableCells(lines[i]);
        const colCount = Math.max(headerCells.length, alignments.length);
        const headers = Array.from({ length: colCount }, (_v, idx) => parseMarkdownInlines(headerCells[idx] ?? ''));
        const rows: MarkdownInline[][][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          const rowCells = splitTableCells(lines[i]);
          rows.push(Array.from({ length: colCount }, (_v, idx) => parseMarkdownInlines(rowCells[idx] ?? '')));
          i++;
        }
        blocks.push({ type: 'table', headers, alignments, rows });
        continue;
      }
    }

    // Setext Heading (single line followed by === or ---)
    if (i + 1 < lines.length && /^(?:={3,}|-{3,})\s*$/.test(lines[i + 1].trim()) && !/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const level = lines[i + 1].trim().startsWith('=') ? 1 : 2;
      blocks.push({ type: 'heading', level, children: parseMarkdownInlines(line.trim()) });
      i += 2;
      continue;
    }

    // Unordered, Ordered, Nested, or Task List
    if (matchListLine(line)) {
      const parsedList = parseListBlock(lines, i);
      blocks.push(parsedList.block);
      i = parsedList.nextIndex;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !/^\s*(`{3,}|~{3,})/.test(lines[i])
      && !/^#{1,6}\s+/.test(lines[i])
      && !/^\s*>/.test(lines[i])
      && !lines[i].trim().startsWith('$$')
      && !isHorizontalRule(lines[i])
      && !matchListLine(lines[i])
      && !(footnotesOut && /^\[\^[A-Za-z0-9_-]{1,32}\]:/.test(lines[i]))
    ) {
      if (i + 1 < lines.length && lines[i].includes('|') && parseTableDelimiterRow(lines[i + 1])) {
        break;
      }
      if (paraLines.length === 0 && i + 1 < lines.length && /^(?:={3,}|-{3,})\s*$/.test(lines[i + 1].trim())) {
        break;
      }
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', children: parseMarkdownInlines(paraLines.join('\n')) });
    } else {
      blocks.push({ type: 'paragraph', children: parseMarkdownInlines(line) });
      i++;
    }
  }

  return blocks;
}

export function parseSafeMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const footnotes = new Map<string, string[]>();
  const blocks = parseBlocksInternal(lines, footnotes);
  if (footnotes.size > 0) {
    blocks.push({
      type: 'footnotes',
      items: [...footnotes.entries()].map(([id, fnLines]) => ({
        id,
        blocks: parseBlocksInternal(fnLines),
      })),
    });
  }
  return blocks;
}
