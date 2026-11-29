/**
 * Zero-dependency MIT-licensed deterministic offline Mermaid-to-SVG renderer
 * bundled directly with Phytory host for air-gapped / intranet sandboxed HTML reports
 * and `/teach` lessons (Spec #33, ADR-0005, Ticket #45).
 *
 * Supports:
 *   - `flowchart LR|RL|TD|TB|BT` and `graph LR|RL|TD|TB|BT`
 *   - `sequenceDiagram`
 *   - `stateDiagram` / `stateDiagram-v2`
 *   - `classDiagram`
 *   - Node shapes: `[rect]`, `(rounded)`, `((circle))`, `{diamond}`, `[(database)]`
 *   - Edge labels: `-->|label|`, `-- label -->`, `-.->|label|`, `==>|label|`
 *   - Zero external network/CDN requests; safe XML text escaping.
 */

export const OFFLINE_MERMAID_LICENSE = 'MIT'
export const OFFLINE_MERMAID_VERSION = 'phytory-offline-mermaid-1.0.0'

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function parseNodeToken(rawToken) {
  const token = String(rawToken || '').trim().replace(/;+$/, '')
  if (!token) return null
  const patterns = [
    { shape: 'circle', re: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/ },
    { shape: 'database', re: /^([A-Za-z0-9_.-]+)\[\((.+)\)\]$/ },
    { shape: 'diamond', re: /^([A-Za-z0-9_.-]+)\{(.+)\}$/ },
    { shape: 'rounded', re: /^([A-Za-z0-9_.-]+)\((.+)\)$/ },
    { shape: 'rect', re: /^([A-Za-z0-9_.-]+)\[(.+)\]$/ },
    { shape: 'rect', re: /^([A-Za-z0-9_.-]+)$/ },
  ]
  for (const p of patterns) {
    const m = p.re.exec(token)
    if (m) {
      const id = m[1]
      const rawLabel = (m[2] ?? id).trim().replace(/^["']|["']$/g, '')
      return { id, label: rawLabel || id, shape: p.shape }
    }
  }
  return null
}

function parseFlowchart(lines) {
  const header = lines[0] || ''
  const dirMatch = /\b(LR|RL|TD|TB|BT)\b/i.exec(header)
  const direction = (dirMatch ? dirMatch[1].toUpperCase() : 'TD')
  const nodes = new Map()
  const edges = []

  const upsertNode = (parsed) => {
    if (!parsed) return
    const existing = nodes.get(parsed.id)
    if (!existing) {
      nodes.set(parsed.id, { ...parsed, order: nodes.size })
    } else if (existing.label === existing.id && parsed.label !== parsed.id) {
      nodes.set(parsed.id, { ...existing, label: parsed.label, shape: parsed.shape })
    }
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || line.startsWith('%%') || /^(?:subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|click\b)/i.test(line)) {
      continue
    }
    const edgeMatch = /^(.+?)\s*(-->|-.->|==>|---)\s*(?:\|([^|]+)\|)?\s*(.+)$/.exec(line)
      ?? /^(.+?)\s*--\s*([^>-]+?)\s*(-->)\s*(.+)$/.exec(line)
    if (edgeMatch) {
      let leftRaw
      let arrow
      let label
      let rightRaw
      if (edgeMatch[3] === '-->') {
        leftRaw = edgeMatch[1]
        label = edgeMatch[2].trim()
        arrow = edgeMatch[3]
        rightRaw = edgeMatch[4]
      } else {
        leftRaw = edgeMatch[1]
        arrow = edgeMatch[2]
        label = (edgeMatch[3] || '').trim()
        rightRaw = edgeMatch[4]
      }
      const from = parseNodeToken(leftRaw)
      const to = parseNodeToken(rightRaw)
      if (from && to) {
        upsertNode(from)
        upsertNode(to)
        edges.push({
          from: from.id,
          to: to.id,
          label,
          dashed: arrow === '-.->',
          thick: arrow === '==>',
        })
      }
      continue
    }
    const solo = parseNodeToken(line)
    if (solo) upsertNode(solo)
  }

  return { direction, nodes: [...nodes.values()], edges }
}

function renderFlowchartSvg(parsed) {
  const { direction, nodes, edges } = parsed
  const horizontal = direction === 'LR' || direction === 'RL'
  const reversed = direction === 'RL' || direction === 'BT'

  if (nodes.length === 0) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 80" width="360" height="80" role="img" aria-label="Empty Mermaid diagram"><rect x="4" y="4" width="352" height="72" rx="8" fill="#fafaf9" stroke="#d6d3d1"/><text x="180" y="44" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" fill="#57534e">暂无可渲染的 Mermaid 节点</text></svg>'
  }

  // Topological layer assignment (cycle-safe)
  const inDegree = new Map(nodes.map((n) => [n.id, 0]))
  const adj = new Map(nodes.map((n) => [n.id, []]))
  for (const e of edges) {
    if (e.from !== e.to && adj.has(e.from) && inDegree.has(e.to)) {
      adj.get(e.from).push(e.to)
      inDegree.set(e.to, inDegree.get(e.to) + 1)
    }
  }
  const layer = new Map(nodes.map((n) => [n.id, 0]))
  const queue = nodes.filter((n) => inDegree.get(n.id) === 0).map((n) => n.id)
  const visited = new Set()
  while (queue.length > 0) {
    const id = queue.shift()
    if (visited.has(id)) continue
    visited.add(id)
    const curLayer = layer.get(id) ?? 0
    for (const next of adj.get(id) ?? []) {
      if ((layer.get(next) ?? 0) <= curLayer) {
        layer.set(next, curLayer + 1)
      }
      const rem = (inDegree.get(next) ?? 1) - 1
      inDegree.set(next, rem)
      if (rem <= 0) queue.push(next)
    }
  }

  const maxLayer = Math.max(...[...layer.values()], 0)
  const buckets = new Map()
  for (const node of nodes) {
    const rawL = layer.get(node.id) ?? 0
    const l = reversed ? maxLayer - rawL : rawL
    if (!buckets.has(l)) buckets.set(l, [])
    buckets.get(l).push(node)
  }

  const nodeW = 168
  const nodeH = 48
  const gapMain = horizontal ? 76 : 56
  const gapCross = horizontal ? 36 : 44
  const pad = 28

  const coords = new Map()
  let maxX = 0
  let maxY = 0
  const layerKeys = [...buckets.keys()].sort((a, b) => a - b)

  for (const l of layerKeys) {
    const bucket = buckets.get(l)
    bucket.forEach((node, idx) => {
      const x = horizontal ? pad + l * (nodeW + gapMain) : pad + idx * (nodeW + gapCross)
      const y = horizontal ? pad + idx * (nodeH + gapCross) : pad + l * (nodeH + gapMain)
      coords.set(node.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 })
      maxX = Math.max(maxX, x + nodeW + pad)
      maxY = Math.max(maxY, y + nodeH + pad)
    })
  }

  const width = Math.max(360, Math.round(maxX))
  const height = Math.max(120, Math.round(maxY))

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="phytory-mermaid-svg" role="img" aria-label="Mermaid architecture diagram">`,
    '<defs><marker id="pm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#6b5ce7"/></marker></defs>',
  ]

  for (const e of edges) {
    const a = coords.get(e.from)
    const b = coords.get(e.to)
    if (!a || !b) continue
    const x1 = horizontal ? a.x + nodeW : a.cx
    const y1 = horizontal ? a.cy : a.y + nodeH
    const x2 = horizontal ? b.x : b.cx
    const y2 = horizontal ? b.cy : b.y
    const mx = (x1 + x2) / 2
    const my = (y1 + y2) / 2
    const d = horizontal
      ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
    const strokeDash = e.dashed ? ' stroke-dasharray="5 4"' : ''
    const strokeW = e.thick ? '2.4' : '1.6'
    parts.push(`<path d="${d}" fill="none" stroke="#6b5ce7" stroke-width="${strokeW}"${strokeDash} marker-end="url(#pm-arrow)"/>`)
    if (e.label) {
      const labelText = escapeXml(e.label.slice(0, 28))
      const pillW = Math.max(44, labelText.length * 8 + 14)
      parts.push(`<rect x="${Math.round(mx - pillW / 2)}" y="${Math.round(my - 11)}" width="${pillW}" height="20" rx="10" fill="#ffffff" stroke="#ddd6fe"/>`)
      parts.push(`<text x="${Math.round(mx)}" y="${Math.round(my + 3)}" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="11" fill="#4c1d95">${labelText}</text>`)
    }
  }

  for (const node of nodes) {
    const pos = coords.get(node.id)
    if (!pos) continue
    const text = escapeXml(node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label)
    if (node.shape === 'diamond') {
      const pts = `${pos.cx},${pos.y} ${pos.x + nodeW},${pos.cy} ${pos.cx},${pos.y + nodeH} ${pos.x},${pos.cy}`
      parts.push(`<polygon points="${pts}" fill="#fefce8" stroke="#ca8a04" stroke-width="1.5"/>`)
    } else if (node.shape === 'circle') {
      parts.push(`<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="24" fill="#eef2ff" stroke="#4f46e5" stroke-width="1.6"/>`)
    } else if (node.shape === 'rounded') {
      parts.push(`<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="12" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.5"/>`)
    } else {
      parts.push(`<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="6" fill="#ffffff" stroke="#a8a29e" stroke-width="1.5"/>`)
    }
    parts.push(`<text x="${Math.round(pos.cx)}" y="${Math.round(pos.cy + 4)}" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="12.5" font-weight="600" fill="#1c1917">${text}</text>`)
  }

  parts.push('</svg>')
  return parts.join('')
}

function renderSequenceSvg(lines) {
  const participants = []
  const messages = []
  const ensureParticipant = (name) => {
    const clean = name.trim()
    if (clean && !participants.includes(clean)) participants.push(clean)
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || line.startsWith('%%')) continue
    const pMatch = /^participant\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(line)
    if (pMatch) {
      ensureParticipant(pMatch[1])
      continue
    }
    const mMatch = /^([A-Za-z0-9_.-]+)\s*(--?>>?|->>?|-->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line)
    if (mMatch) {
      ensureParticipant(mMatch[1])
      ensureParticipant(mMatch[3])
      messages.push({
        from: mMatch[1],
        to: mMatch[3],
        dashed: mMatch[2].startsWith('--'),
        text: mMatch[4].trim(),
      })
    }
  }

  if (participants.length === 0) {
    return renderFlowchartSvg({ direction: 'LR', nodes: [], edges: [] })
  }

  const colW = 176
  const pad = 24
  const width = Math.max(380, pad * 2 + participants.length * colW)
  const topY = 58
  const rowH = 44
  const height = Math.max(150, topY + (messages.length + 1) * rowH + 24)
  const xOf = new Map(participants.map((p, idx) => [p, pad + idx * colW + colW / 2]))

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="phytory-mermaid-svg" role="img" aria-label="Mermaid sequence diagram">`,
    '<defs><marker id="pm-seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#4f46e5"/></marker></defs>',
  ]

  for (const p of participants) {
    const cx = xOf.get(p)
    parts.push(`<line x1="${cx}" y1="${topY}" x2="${cx}" y2="${height - 16}" stroke="#d6d3d1" stroke-dasharray="4 4"/>`)
    parts.push(`<rect x="${cx - 64}" y="14" width="128" height="34" rx="8" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.5"/>`)
    parts.push(`<text x="${cx}" y="35" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="12.5" font-weight="600" fill="#1c1917">${escapeXml(p)}</text>`)
  }

  messages.forEach((msg, idx) => {
    const y = topY + (idx + 1) * rowH
    const x1 = xOf.get(msg.from)
    const x2 = xOf.get(msg.to)
    const dash = msg.dashed ? ' stroke-dasharray="5 4"' : ''
    parts.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="#4f46e5" stroke-width="1.6"${dash} marker-end="url(#pm-seq-arrow)"/>`)
    parts.push(`<text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="11.5" fill="#292524">${escapeXml(msg.text)}</text>`)
  })

  parts.push('</svg>')
  return parts.join('')
}

/**
 * Deterministically render Mermaid text into an inline SVG string offline.
 */
export function renderMermaidToSvg(source) {
  const raw = String(source ?? '').trim()
  if (!raw) {
    return { ok: false, diagramType: 'unknown', svg: '', error: 'Mermaid 定义为空' }
  }
  const lines = raw.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
  const first = lines[0] || ''

  if (/^sequenceDiagram\b/i.test(first)) {
    return { ok: true, diagramType: 'sequence', svg: renderSequenceSvg(lines) }
  }

  if (/^stateDiagram(?:-v2)?\b/i.test(first)) {
    const normalized = ['flowchart LR', ...lines.slice(1).map((line) => line.replace(/\[\*\]/g, 'StartEnd((●))'))]
    return { ok: true, diagramType: 'state', svg: renderFlowchartSvg(parseFlowchart(normalized)) }
  }

  if (/^classDiagram\b/i.test(first)) {
    const normalized = ['flowchart TD', ...lines.slice(1).map((line) => line.replace(/<\|--|--\|>|\*--|o--/g, '-->'))]
    return { ok: true, diagramType: 'class', svg: renderFlowchartSvg(parseFlowchart(normalized)) }
  }

  const flowLines = /^(?:flowchart|graph)\b/i.test(first) ? lines : ['flowchart TD', ...lines]
  return {
    ok: true,
    diagramType: 'flowchart',
    svg: renderFlowchartSvg(parseFlowchart(flowLines)),
  }
}

/**
 * Return a self-contained inline browser script implementing `window.phytoryMermaid`
 * and an offline `window.mermaid` compatibility API for `<iframe sandbox="allow-scripts">`.
 */
export function buildOfflineMermaidInlineScript() {
  return `(function () {
  var escapeXml = ${escapeXml.toString()};
  var parseNodeToken = ${parseNodeToken.toString()};
  var parseFlowchart = ${parseFlowchart.toString()};
  var renderFlowchartSvg = ${renderFlowchartSvg.toString()};
  var renderSequenceSvg = ${renderSequenceSvg.toString()};
  var renderMermaidToSvg = ${renderMermaidToSvg.toString()};

  function renderAll(root) {
    var scope = root || document;
    var blocks = scope.querySelectorAll('.mermaid, pre > code.language-mermaid');
    var rendered = 0;
    for (var i = 0; i < blocks.length; i += 1) {
      var el = blocks[i];
      if (el.getAttribute('data-mermaid-rendered') === 'true') continue;
      var src = el.textContent || '';
      var out = renderMermaidToSvg(src);
      if (!out.ok || !out.svg) continue;
      var wrapper = document.createElement('div');
      wrapper.className = 'phytory-mermaid-rendered';
      wrapper.setAttribute('data-mermaid-rendered', 'true');
      wrapper.setAttribute('data-diagram-type', out.diagramType);
      wrapper.innerHTML = out.svg;
      var target = (el.tagName === 'CODE' && el.parentElement && el.parentElement.tagName === 'PRE')
        ? el.parentElement
        : el;
      target.replaceWith(wrapper);
      rendered += 1;
    }
    return rendered;
  }

  var api = {
    license: ${JSON.stringify(OFFLINE_MERMAID_LICENSE)},
    version: ${JSON.stringify(OFFLINE_MERMAID_VERSION)},
    renderToSvg: renderMermaidToSvg,
    renderAll: renderAll,
    initialize: function () { return api; },
    run: function (opts) { return Promise.resolve(renderAll(opts && opts.nodes ? document : document)); },
    contentLoaded: function () { return renderAll(document); }
  };

  window.phytoryMermaid = api;
  window.mermaid = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { renderAll(document); });
  } else {
    renderAll(document);
  }
})();`
}
