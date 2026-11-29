/**
 * Zero-dependency YAML Frontmatter parser and serializer for `.phytory/` Markdown truth files.
 *
 * Preserves unknown fields and deeply nested `extensions.<packId>` namespaces losslessly,
 * and reports exact 1-based line numbers on malformed YAML without mutating source files.
 */

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const SAFE_UNQUOTED_KEY_RE = /^[A-Za-z0-9_.-]+$/
const UNSAFE_UNQUOTED_VALUE_RE = /(?:^[\s#&*!|>'"%@`?:,{}\[\]-])|(?::\s)|(?:\s#)|(?:[\r\n\t])|(?:\s$)/

class YamlParseError extends Error {
  constructor(line, message) {
    super(message)
    this.line = line
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stripInlineComment(raw) {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (inDouble) {
      if (ch === '\\') { i += 1; continue }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'" && raw[i + 1] === "'") { i += 1; continue }
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') { inDouble = true; continue }
    if (ch === "'") { inSingle = true; continue }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd()
    }
  }
  return raw.trimEnd()
}

function splitFlowElements(inner, lineNo) {
  const parts = []
  let start = 0
  let depthBracket = 0
  let depthBrace = 0
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (inDouble) {
      if (ch === '\\') { i += 1; continue }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'" && inner[i + 1] === "'") { i += 1; continue }
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') { inDouble = true; continue }
    if (ch === "'") { inSingle = true; continue }
    if (ch === '[') depthBracket += 1
    else if (ch === ']') depthBracket -= 1
    else if (ch === '{') depthBrace += 1
    else if (ch === '}') depthBrace -= 1
    else if (ch === ',' && depthBracket === 0 && depthBrace === 0) {
      parts.push(inner.slice(start, i))
      start = i + 1
    }
    if (depthBracket < 0 || depthBrace < 0) {
      throw new YamlParseError(lineNo, 'Unexpected closing bracket in flow collection')
    }
  }
  if (inSingle || inDouble) {
    throw new YamlParseError(lineNo, 'Unclosed string literal in flow collection')
  }
  if (depthBracket !== 0 || depthBrace !== 0) {
    throw new YamlParseError(lineNo, 'Unclosed flow collection')
  }
  parts.push(inner.slice(start))
  return parts
}

function findMappingColon(text) {
  let inSingle = false
  let inDouble = false
  let depthBracket = 0
  let depthBrace = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inDouble) {
      if (ch === '\\') { i += 1; continue }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'" && text[i + 1] === "'") { i += 1; continue }
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') { inDouble = true; continue }
    if (ch === "'") { inSingle = true; continue }
    if (ch === '[') { depthBracket += 1; continue }
    if (ch === ']') { depthBracket -= 1; continue }
    if (ch === '{') { depthBrace += 1; continue }
    if (ch === '}') { depthBrace -= 1; continue }
    if (ch === ':' && depthBracket === 0 && depthBrace === 0) {
      const next = text[i + 1]
      if (next === undefined || next === ' ' || next === '\t') return i
    }
  }
  return -1
}

function parseKeyToken(rawKey, lineNo) {
  const trimmed = rawKey.trim()
  if (!trimmed) throw new YamlParseError(lineNo, 'Empty mapping key')
  let key
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new YamlParseError(lineNo, 'Unclosed double-quoted mapping key')
    }
    try {
      key = JSON.parse(trimmed)
    } catch {
      throw new YamlParseError(lineNo, 'Invalid double-quoted mapping key')
    }
  } else if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new YamlParseError(lineNo, 'Unclosed single-quoted mapping key')
    }
    key = trimmed.slice(1, -1).replaceAll("''", "'")
  } else {
    key = trimmed
  }
  if (typeof key !== 'string' || !key) {
    throw new YamlParseError(lineNo, 'Mapping key must be a non-empty string')
  }
  if (FORBIDDEN_KEYS.has(key)) {
    throw new YamlParseError(lineNo, `Forbidden mapping key "${key}"`)
  }
  return key
}

function parseScalar(raw, lineNo) {
  const trimmed = stripInlineComment(raw).trim()
  if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new YamlParseError(lineNo, 'Unclosed double-quoted string')
    }
    try {
      return JSON.parse(trimmed)
    } catch {
      throw new YamlParseError(lineNo, 'Invalid double-quoted string escape')
    }
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new YamlParseError(lineNo, 'Unclosed single-quoted string')
    }
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) {
      throw new YamlParseError(lineNo, 'Unclosed flow sequence')
    }
    const inner = trimmed.slice(1, -1).trim()
    if (inner === '') return []
    const items = splitFlowElements(inner, lineNo)
    return items.map(part => {
      if (part.trim() === '') throw new YamlParseError(lineNo, 'Empty element in flow sequence')
      return parseScalar(part, lineNo)
    })
  }
  if (trimmed.startsWith('{')) {
    if (!trimmed.endsWith('}')) {
      throw new YamlParseError(lineNo, 'Unclosed flow mapping')
    }
    const inner = trimmed.slice(1, -1).trim()
    if (inner === '') return {}
    const out = {}
    const entries = splitFlowElements(inner, lineNo)
    for (const entry of entries) {
      const colon = findMappingColon(entry)
      if (colon < 0) throw new YamlParseError(lineNo, 'Invalid entry in flow mapping')
      const key = parseKeyToken(entry.slice(0, colon), lineNo)
      const valRaw = entry.slice(colon + 1)
      out[key] = parseScalar(valRaw, lineNo)
    }
    return out
  }
  if (NUMBER_RE.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  return trimmed
}

function countIndent(line, lineNo) {
  let i = 0
  while (i < line.length) {
    if (line[i] === ' ') i += 1
    else if (line[i] === '\t') throw new YamlParseError(lineNo, 'Tab indentation is not allowed in YAML frontmatter')
    else break
  }
  return i
}

function parseYamlLines(lines, startLineOffset) {
  let index = 0

  const skipBlankAndComments = () => {
    while (index < lines.length) {
      const trimmed = lines[index].trim()
      if (trimmed === '' || trimmed.startsWith('#')) index += 1
      else break
    }
  }

  const peekIndent = () => {
    skipBlankAndComments()
    if (index >= lines.length) return -1
    return countIndent(lines[index], startLineOffset + index)
  }

  const parseBlockScalar = (parentIndent, indicator) => {
    const folded = indicator.startsWith('>')
    const chomp = indicator.endsWith('-') ? 'strip' : indicator.endsWith('+') ? 'keep' : 'clip'
    const rawBlock = []
    let contentIndent = null
    while (index < lines.length) {
      const line = lines[index]
      const lineNo = startLineOffset + index
      if (line.trim() === '') {
        rawBlock.push('')
        index += 1
        continue
      }
      const indent = countIndent(line, lineNo)
      if (indent <= parentIndent) break
      if (contentIndent === null) contentIndent = indent
      rawBlock.push(line.slice(Math.min(contentIndent, indent)))
      index += 1
    }
    let text = folded ? rawBlock.join(' ').replace(/\s+$/u, '') : rawBlock.join('\n')
    if (chomp === 'strip') text = text.replace(/\n+$/u, '')
    else if (chomp === 'clip') text = text.replace(/\n+$/u, '') + (rawBlock.length > 0 ? '\n' : '')
    return text
  }

  const parseNode = (minIndent) => {
    const indent = peekIndent()
    if (indent < minIndent || index >= lines.length) return null
    const trimmed = lines[index].slice(indent)
    if (trimmed === '-' || trimmed.startsWith('- ')) {
      return parseSequence(indent)
    }
    return parseMapping(indent)
  }

  const parseSequence = (seqIndent) => {
    const out = []
    while (index < lines.length) {
      const indent = peekIndent()
      if (indent < seqIndent || index >= lines.length) break
      const lineNo = startLineOffset + index
      if (indent > seqIndent) {
        throw new YamlParseError(lineNo, 'Unexpected indentation inside sequence')
      }
      const rest = lines[index].slice(indent)
      if (!(rest === '-' || rest.startsWith('- '))) break
      const afterDash = rest.length === 1 ? '' : rest.slice(2)
      index += 1

      const stripped = stripInlineComment(afterDash).trim()
      if (stripped === '') {
        const nextIndent = peekIndent()
        if (nextIndent > seqIndent) {
          out.push(parseNode(nextIndent))
        } else {
          out.push(null)
        }
        continue
      }
      if (stripped === '|' || stripped === '|-' || stripped === '|+' || stripped === '>' || stripped === '>-' || stripped === '>+') {
        out.push(parseBlockScalar(seqIndent, stripped))
        continue
      }
      const colon = findMappingColon(afterDash)
      if (colon >= 0) {
        // Inline mapping entry inside a sequence item: `- key: value`
        const itemIndent = seqIndent + 2
        const obj = {}
        const key = parseKeyToken(afterDash.slice(0, colon), lineNo)
        const valText = afterDash.slice(colon + 1)
        const valStripped = stripInlineComment(valText).trim()
        if (valStripped === '') {
          const nextIndent = peekIndent()
          obj[key] = nextIndent > itemIndent ? parseNode(nextIndent) : null
        } else if (valStripped === '|' || valStripped === '|-' || valStripped === '|+' || valStripped === '>' || valStripped === '>-' || valStripped === '>+') {
          obj[key] = parseBlockScalar(itemIndent, valStripped)
        } else {
          obj[key] = parseScalar(valText, lineNo)
        }
        const nextIndent = peekIndent()
        if (nextIndent === itemIndent) {
          Object.assign(obj, parseMapping(itemIndent))
        } else if (nextIndent > itemIndent) {
          throw new YamlParseError(startLineOffset + index, 'Unexpected indentation in sequence mapping item')
        }
        out.push(obj)
        continue
      }
      out.push(parseScalar(afterDash, lineNo))
    }
    return out
  }

  const parseMapping = (mapIndent) => {
    const out = {}
    while (index < lines.length) {
      const indent = peekIndent()
      if (indent < mapIndent || index >= lines.length) break
      const lineNo = startLineOffset + index
      if (indent > mapIndent) {
        throw new YamlParseError(lineNo, 'Unexpected indentation inside mapping')
      }
      const content = lines[index].slice(indent)
      if (content === '-' || content.startsWith('- ')) break
      const colon = findMappingColon(content)
      if (colon < 0) {
        throw new YamlParseError(lineNo, 'Expected "key: value" mapping entry')
      }
      const key = parseKeyToken(content.slice(0, colon), lineNo)
      const valRaw = content.slice(colon + 1)
      index += 1

      const valStripped = stripInlineComment(valRaw).trim()
      if (valStripped === '') {
        const nextIndent = peekIndent()
        if (nextIndent > mapIndent) {
          out[key] = parseNode(nextIndent)
        } else if (nextIndent === mapIndent && index < lines.length) {
          const nextContent = lines[index].slice(nextIndent)
          if (nextContent === '-' || nextContent.startsWith('- ')) {
            out[key] = parseSequence(nextIndent)
          } else {
            out[key] = null
          }
        } else {
          out[key] = null
        }
      } else if (valStripped === '|' || valStripped === '|-' || valStripped === '|+' || valStripped === '>' || valStripped === '>-' || valStripped === '>+') {
        out[key] = parseBlockScalar(mapIndent, valStripped)
      } else {
        out[key] = parseScalar(valRaw, lineNo)
      }
    }
    return out
  }

  const firstIndent = peekIndent()
  if (firstIndent < 0) return {}
  if (firstIndent !== 0) {
    throw new YamlParseError(startLineOffset + index, 'Top-level frontmatter keys must not be indented')
  }
  const result = parseMapping(0)
  skipBlankAndComments()
  if (index < lines.length) {
    throw new YamlParseError(startLineOffset + index, 'Unexpected trailing content in YAML frontmatter')
  }
  return result
}

/**
 * Parse a Markdown document with YAML Frontmatter.
 * Returns `{ ok: true, frontmatter, body }` or `{ ok: false, error: { line, message } }`.
 */
export function parseMarkdownFrontmatter(rawText) {
  if (typeof rawText !== 'string') {
    return { ok: false, error: { line: 1, message: 'Document content must be a UTF-8 string' } }
  }
  const normalized = rawText.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return { ok: false, error: { line: 1, message: 'Missing YAML frontmatter opening delimiter (---)' } }
  }
  const allLines = normalized.split('\n')
  let closingIndex = -1
  for (let i = 1; i < allLines.length; i += 1) {
    if (allLines[i] === '---' || allLines[i] === '...') {
      closingIndex = i
      break
    }
  }
  if (closingIndex < 0) {
    return { ok: false, error: { line: 1, message: 'Missing YAML frontmatter closing delimiter (---)' } }
  }
  const yamlLines = allLines.slice(1, closingIndex)
  const bodyLines = allLines.slice(closingIndex + 1)
  // Strip single blank separator line between closing `---` and Markdown body when present.
  const body = bodyLines.length > 0 && bodyLines[0] === ''
    ? bodyLines.slice(1).join('\n')
    : bodyLines.join('\n')

  try {
    const frontmatter = parseYamlLines(yamlLines, 2)
    return { ok: true, frontmatter, body }
  } catch (error) {
    if (error instanceof YamlParseError) {
      return { ok: false, error: { line: error.line, message: error.message } }
    }
    return { ok: false, error: { line: 2, message: error instanceof Error ? error.message : String(error) } }
  }
}

function formatKey(key) {
  return SAFE_UNQUOTED_KEY_RE.test(key) ? key : JSON.stringify(key)
}

function formatScalar(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'string') {
    if (
      value === ''
      || value === 'null'
      || value === '~'
      || value === 'true'
      || value === 'false'
      || NUMBER_RE.test(value)
      || UNSAFE_UNQUOTED_VALUE_RE.test(value)
    ) {
      return JSON.stringify(value)
    }
    return value
  }
  return JSON.stringify(value)
}

function serializeValue(value, indent) {
  const pad = ' '.repeat(indent)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const lines = []
    for (const item of value) {
      if (isPlainObject(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined)
        if (entries.length === 0) {
          lines.push(`${pad}- {}`)
          continue
        }
        entries.forEach(([k, v], idx) => {
          const prefix = idx === 0 ? `${pad}- ` : `${pad}  `
          const keyStr = formatKey(k)
          if (Array.isArray(v)) {
            if (v.length === 0) lines.push(`${prefix}${keyStr}: []`)
            else lines.push(`${prefix}${keyStr}:\n${serializeValue(v, indent + 4)}`)
          } else if (isPlainObject(v)) {
            if (Object.keys(v).length === 0) lines.push(`${prefix}${keyStr}: {}`)
            else lines.push(`${prefix}${keyStr}:\n${serializeValue(v, indent + 4)}`)
          } else {
            lines.push(`${prefix}${keyStr}: ${formatScalar(v)}`)
          }
        })
      } else if (Array.isArray(item)) {
        if (item.length === 0) lines.push(`${pad}- []`)
        else lines.push(`${pad}-\n${serializeValue(item, indent + 2)}`)
      } else {
        lines.push(`${pad}- ${formatScalar(item)}`)
      }
    }
    return lines.join('\n')
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return '{}'
    const lines = []
    for (const [k, v] of entries) {
      const keyStr = formatKey(k)
      if (Array.isArray(v)) {
        if (v.length === 0) lines.push(`${pad}${keyStr}: []`)
        else lines.push(`${pad}${keyStr}:\n${serializeValue(v, indent + 2)}`)
      } else if (isPlainObject(v)) {
        if (Object.keys(v).length === 0) lines.push(`${pad}${keyStr}: {}`)
        else lines.push(`${pad}${keyStr}:\n${serializeValue(v, indent + 2)}`)
      } else {
        lines.push(`${pad}${keyStr}: ${formatScalar(v)}`)
      }
    }
    return lines.join('\n')
  }
  return `${pad}${formatScalar(value)}`
}

/**
 * Serialize Frontmatter object and Markdown body to a clean UTF-8 document string.
 */
export function serializeMarkdownFrontmatter(frontmatter, body = '') {
  const safeFm = isPlainObject(frontmatter) ? frontmatter : {}
  const entries = Object.entries(safeFm).filter(([, v]) => v !== undefined)
  const yamlBody = entries.length === 0 ? '' : `${serializeValue(safeFm, 0)}\n`
  const normalizedBody = typeof body === 'string' ? body.replace(/\r\n/g, '\n') : ''
  if (normalizedBody === '') {
    return `---\n${yamlBody}---\n`
  }
  return `---\n${yamlBody}---\n\n${normalizedBody}`
}
