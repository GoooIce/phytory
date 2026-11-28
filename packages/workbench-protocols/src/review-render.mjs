/**
 * Static artifacts for a frozen CanvasReviewSnapshot: a self-contained HTML
 * page (no JS, no external resources), a flat evidence CSV and the manifest.
 *
 * All dynamic text is escaped; the HTML never claims to be live data.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function text(value, fallback = 'not_recorded') {
  if (value === null || value === undefined || value === '') return fallback
  return String(value)
}

function num(value, fallback = 'not_recorded') {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback
}

function pairOf(record) {
  const pair = record?.provenance?.pair ?? record?.payload?.pair
  if (pair?.src || pair?.dst) return pair
  const direct = Array.isArray(record?.payload?.direct?.edges) ? record.payload.direct.edges[0] : null
  if (direct?.src || direct?.dst) return direct
  const relation = Array.isArray(record?.payload?.relations) ? record.payload.relations[0] : null
  const edge = relation?.edge ?? relation
  if (edge?.src || edge?.dst) return edge
  return record?.subject ? { src: record.subject } : null
}

function endpoint(endpointValue, label) {
  if (!endpointValue) return 'not_recorded'
  const name = label ?? endpointValue.label ?? 'label missing'
  return `${name}（${text(endpointValue.type)}:${text(endpointValue.id)}）`
}

function statLabel(name) {
  switch (name) {
    case 'spearman_rho': return 'Spearman ρ'
    case 'lmm_beta': return 'LMM β'
    case 'kme': return 'kME'
    case 'bootstrap_indirect': return '间接效应（bootstrap）'
    default: return text(name)
  }
}

function validationWord(state) {
  if (state === 'validated') return '已验证'
  if (state === 'repaired') return '已修复'
  if (state === 'failed') return '未通过'
  return '未记录回答校验'
}

function confidenceText(stats) {
  const level = stats?.confidence?.level ?? 'unknown'
  const reasons = Array.isArray(stats?.confidence?.reasons) ? stats.confidence.reasons : []
  const word = level === 'normal' ? '统计置信度正常' : level === 'degraded' ? '统计置信度降级' : '统计置信度未计算'
  return `${word}${reasons.length > 0 ? `（${reasons.join('；')}）` : ''}`
}

function statRows(record) {
  const stats = record.stats ?? null
  if (!stats) {
    return '<tr><td>统计量</td><td>not_recorded（回答校验与 attempt 仍可审计）</td></tr>'
  }
  const family = stats.family
    ? [stats.family.unit ?? 'family', stats.family.size !== undefined && stats.family.size !== null ? `n=${stats.family.size}` : null, stats.family.batch ? `batch ${stats.family.batch}` : null].filter(Boolean).join(' · ')
    : 'not_recorded'
  const ci = stats.ci ? `[${num(stats.ci.low, 'not_computed')}, ${num(stats.ci.high, 'not_computed')}]` : 'not_computed'
  return [
    `<tr><td>统计量</td><td>${escapeHtml(statLabel(stats.statName))}</td></tr>`,
    `<tr><td>estimate</td><td>${escapeHtml(num(stats.estimate))}</td></tr>`,
    `<tr><td>95% CI</td><td>${escapeHtml(ci)}</td></tr>`,
    `<tr><td>n_eff</td><td>${escapeHtml(num(stats.nEff))}${stats.nDenominator !== null && stats.nDenominator !== undefined ? ` / ${escapeHtml(num(stats.nDenominator))}` : ''}</td></tr>`,
    `<tr><td>p_raw</td><td>${escapeHtml(num(stats.pRaw))}</td></tr>`,
    `<tr><td>p_adj（边级 BH）</td><td>${escapeHtml(num(stats.pAdj))}</td></tr>`,
    `<tr><td>q（家族 BH）</td><td>${escapeHtml(num(stats.q))}</td></tr>`,
    `<tr><td>family</td><td>${escapeHtml(family)}</td></tr>`,
    `<tr><td>统计置信度</td><td>${escapeHtml(confidenceText(stats))}</td></tr>`,
  ].join('')
}

function attemptsHtml(record) {
  const attempts = Array.isArray(record?.validation?.attempts) ? record.validation.attempts : []
  if (attempts.length === 0) return '<p class="muted">没有记录 submit_answer attempts。</p>'
  return attempts.map((attempt, index) => {
    const diff = Array.isArray(attempt.diff) && attempt.diff.length > 0
      ? `<table class="table"><thead><tr><th>path</th><th>修复前</th><th>修复后</th></tr></thead><tbody>${attempt.diff.map((entry) => `<tr><td>${escapeHtml(entry.path)}</td><td>${escapeHtml(JSON.stringify(entry.before))}</td><td>${escapeHtml(JSON.stringify(entry.after))}</td></tr>`).join('')}</tbody></table>`
      : ''
    return `<details class="attempt"><summary>attempt #${index + 1} · ${attempt.ok ? 'ok' : '未通过'}</summary>${attempt.code ? `<p class="code">${escapeHtml(attempt.code)}</p>` : ''}${attempt.message ? `<p class="code">${escapeHtml(attempt.message)}</p>` : ''}${diff}<pre>${escapeHtml(attempt.raw ?? '')}</pre>${attempt.attemptedAnswer ? `<pre>${escapeHtml(JSON.stringify(attempt.attemptedAnswer, null, 2))}</pre>` : ''}</details>`
  }).join('')
}

function recordHtml(record, body, index) {
  const pair = pairOf(record)
  const node = body.graph.nodes.find((candidate) => candidate.evidenceId === record.id)
  const citable = record.citable === true
  return `
  <article class="record" data-record="${escapeHtml(record.id)}" id="record-${index + 1}">
    <header class="record-head">
      <div>
        <h2>${escapeHtml(endpoint(pair?.src, record.labels?.src))} → ${escapeHtml(endpoint(pair?.dst, record.labels?.dst))}</h2>
        <p class="muted">${escapeHtml(text(record.condition))} · dataset ${escapeHtml(text(record.datasetVersion ?? record.provenance?.datasetVersion))} · node ${escapeHtml(node?.id ?? 'not_recorded')}</p>
      </div>
      <div class="seals">
        <span class="seal">${escapeHtml(validationWord(record.validation?.state))}</span>
        <span class="seal">${escapeHtml(text(record.kind))}</span>
        ${record.fixture === true || record.provenance?.fixture === true ? '<span class="seal warn">离线样例</span>' : ''}
        ${record.staleAtFreeze === true ? '<span class="seal warn">冻结时已过期</span>' : ''}
        ${citable ? '<span class="seal ok">可引用</span>' : '<span class="seal bad">不可引用</span>'}
      </div>
    </header>
    <section>
      <h3>结论与边界</h3>
      <p class="finding">${escapeHtml(record.summary ?? record.citation ?? 'finding not_recorded')}</p>
      <p class="boundary">观测性关联，非因果；箭头仅表示查询方向。</p>
    </section>
    <section>
      <h3>主统计带</h3>
      <table class="table"><tbody>${statRows(record)}</tbody></table>
    </section>
    <section>
      <h3>Provenance 与 citation</h3>
      <table class="table"><tbody>
        <tr><td>analysis</td><td>${escapeHtml(text(record.provenance?.analysisId ?? record.stats?.analysisId))}</td></tr>
        <tr><td>method</td><td>${escapeHtml(text(record.stats?.method))}</td></tr>
        <tr><td>hypothesis</td><td>${escapeHtml(text(record.hypothesis?.id))} · r${escapeHtml(text(record.hypothesis?.revision))}</td></tr>
        <tr><td>citation</td><td>${escapeHtml(text(record.citation))}</td></tr>
      </tbody></table>
    </section>
    <section>
      <h3>submit_answer attempts（折叠）</h3>
      ${attemptsHtml(record)}
    </section>
    ${!citable ? `<p class="warn-box">${record.fixture === true || record.provenance?.fixture === true ? '离线样例：不可引用为论文证据。' : record.validation?.state === 'failed' ? '未通过校验，不可作为证据。' : '没有回答校验状态：不可引用。'}</p>` : ''}
  </article>`
}

export function renderReviewHtml(body, manifest, diff = null) {
  const records = Array.isArray(body.evidence) ? body.evidence : []
  const hash = manifest?.hash ?? 'not_recorded'
  const actor = body.actor?.signedAs ?? body.actor?.osUser ?? 'not_recorded'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'">
<meta name="referrer" content="no-referrer">
<title>证据审阅快照 ${escapeHtml(body.id)}</title>
<style>
  :root { color-scheme: light; --ink: #1f2937; --muted: #6b7280; --line: #e5e7eb; --wash: #f9fafb; --green: #047857; --amber: #b45309; --red: #b91c1c; }
  body { margin: 0; padding: 18px; font: 13px/1.55 Inter, system-ui, -apple-system, sans-serif; color: var(--ink); background: #fff; }
  h1 { margin: 0 0 4px; font-size: 20px; } h2 { margin: 0; font-size: 15px; } h3 { margin: 0 0 6px; font-size: 12px; color: var(--muted); }
  header.page { border-bottom: 2px solid var(--ink); padding-bottom: 10px; margin-bottom: 14px; }
  .muted { color: var(--muted); font-size: 11px; } .boundary { border: 1px solid var(--line); background: var(--wash); padding: 6px 8px; font-size: 11px; }
  .seals { display: flex; flex-wrap: wrap; gap: 4px; } .seal { border: 1px solid var(--line); border-radius: 999px; padding: 1px 7px; font-size: 10px; white-space: nowrap; }
  .seal.ok { color: var(--green); border-color: #a7f3d0; background: #ecfdf5; } .seal.warn { color: var(--amber); border-color: #fde68a; background: #fffbeb; } .seal.bad { color: var(--red); border-color: #fecaca; background: #fef2f2; }
  .record { border: 1px solid var(--line); border-radius: 10px; padding: 10px; margin: 0 0 14px; break-inside: avoid; }
  .record-head { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
  section { margin: 10px 0; } .table { width: 100%; border-collapse: collapse; font-size: 11px; } .table th, .table td { text-align: left; border-bottom: 1px solid var(--line); padding: 3px 6px; vertical-align: top; }
  .table th { color: var(--muted); font-weight: 600; } .finding { font-size: 14px; font-weight: 600; margin: 0 0 4px; }
  pre { margin: 4px 0; padding: 6px; background: var(--wash); border: 1px solid var(--line); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 10px; }
  details { margin: 4px 0; } summary { cursor: pointer; font-size: 11px; } .code { color: var(--red); font-size: 10px; margin: 2px 0; }
  .warn-box { border: 1px solid #fde68a; background: #fffbeb; color: var(--amber); padding: 6px 8px; font-size: 11px; }
  .meta { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; font-size: 11px; }
  @media print { body { padding: 0; } .record { break-inside: avoid; } details { display: block; } }
</style>
</head>
<body>
<header class="page">
  <h1>证据审阅快照（冻结副本）</h1>
  <p class="muted">这是冻结副本，不会随当前数据更新。只读；没有编辑、重跑或追问入口。</p>
  <p class="muted">snapshot ${escapeHtml(body.id)} · ${escapeHtml(text(body.createdAt))} · actor ${escapeHtml(actor)} · dataset ${escapeHtml(text(body.dataset?.version))} · hash ${escapeHtml(hash.slice(0, 16))}…</p>
</header>
${diff && diff.status !== 'current' ? `<div class="warn-box" data-review-stale-banner>
  ${diff.status === 'stale'
    ? `当前 dataset 已变化：快照冻结于 ${escapeHtml(text(body.dataset?.version))}，当前为 ${escapeHtml(text(diff.currentDatasetVersion))}；以下 diff 只并列字段，不修改快照。`
    : '当前 dataset 状态未检查：dataset API 不可达，不能把这当作“当前”。'}
</div>` : ''}
${diff && Array.isArray(diff.records) && diff.records.some((record) => record.status === 'changed') ? `<section data-review-diff>
  <h3>读取时数值 diff（不属于快照 hash）</h3>
  <table class="table"><thead><tr><th>record</th><th>field</th><th>before</th><th>after</th></tr></thead><tbody>
  ${diff.records.flatMap((record) => (record.changed ?? []).map((entry) => `<tr><td>${escapeHtml(record.recordId)}</td><td>${escapeHtml(entry.field)}</td><td>${escapeHtml(JSON.stringify(entry.before))}</td><td>${escapeHtml(JSON.stringify(entry.after))}</td></tr>`)).join('')}
  </tbody></table>
</section>` : ''}
<section>
  <h3>审阅件信息</h3>
  <div class="meta">
    <span>项目</span><span>${escapeHtml(text(body.project?.name))}（${escapeHtml(text(body.project?.id))}）</span>
    <span>dataset</span><span>${escapeHtml(text(body.dataset?.version))} · ${escapeHtml(text(body.dataset?.genomeBuild))}</span>
    <span>记录版本</span><span>${escapeHtml((body.dataset?.recordVersions ?? []).join(', ') || 'not_recorded')}</span>
    <span>scope</span><span>${escapeHtml(JSON.stringify(body.scope ?? {}))}</span>
    <span>versions</span><span>${escapeHtml(JSON.stringify(body.versions ?? {}))}</span>
    <span>排除项</span><span>${escapeHtml((body.exclusions ?? []).join(', ') || 'none')}</span>
    <span>脱敏字段</span><span>${escapeHtml((body.redactions ?? []).join(', ') || 'none')}</span>
    <span>hash 算法</span><span>sha256；覆盖 body 精确字节；重算方式：sha256sum snapshot.json</span>
  </div>
  <p class="muted">完整性边界：防止意外损坏、错误覆盖和链接级替换；不是第三方数字签名。</p>
</section>
${records.map((record, index) => recordHtml(record, body, index)).join('\n')}
<section>
  <h3>版本与排除附录</h3>
  <pre>${escapeHtml(JSON.stringify({ versions: body.versions, exclusions: body.exclusions, redactions: body.redactions, capture: body.capture }, null, 2))}</pre>
</section>
</body>
</html>`
}

function csvCell(value) {
  if (value === null || value === undefined) return '""'
  const stringValue = String(value)
  const numeric = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(stringValue)
  const safe = !numeric && /^[=+\-@\t\r]/.test(stringValue) ? `'${stringValue}` : stringValue
  return `"${safe.replace(/"/g, '""')}"`
}

export function renderEvidenceCsv(body) {
  const columns = [
    'snapshot_id', 'snapshot_created_at', 'project_id', 'project_name', 'dataset_version',
    'condition', 'node_id', 'record_id', 'kind', 'src_type', 'src_id', 'src_label',
    'dst_type', 'dst_id', 'dst_label', 'stat_name', 'estimate', 'direction', 'n_eff',
    'n_denominator', 'p_raw', 'p_adj', 'q', 'family_unit', 'family_size',
    'confidence_level', 'confidence_reasons', 'validation_status', 'fixture',
    'stale_at_freeze', 'citable', 'citation',
  ]
  const rows = (body.evidence ?? []).map((record) => {
    const pair = pairOf(record) ?? {}
    const node = body.graph.nodes.find((candidate) => candidate.evidenceId === record.id)
    const stats = record.stats ?? {}
    return [
      body.id, body.createdAt, body.project?.id, body.project?.name, body.dataset?.version,
      record.condition, node?.id ?? 'not_recorded', record.id, record.kind,
      pair.src?.type ?? 'not_recorded', pair.src?.id ?? 'not_recorded', record.labels?.src ?? pair.src?.label ?? 'label_missing',
      pair.dst?.type ?? 'not_recorded', pair.dst?.id ?? 'not_recorded', record.labels?.dst ?? pair.dst?.label ?? 'label_missing',
      stats.statName ?? 'not_recorded', stats.estimate ?? 'not_recorded', stats.direction ?? 'not_recorded',
      stats.nEff ?? 'not_recorded', stats.nDenominator ?? 'not_recorded', stats.pRaw ?? 'not_recorded',
      stats.pAdj ?? 'not_recorded', stats.q ?? 'not_recorded', stats.family?.unit ?? 'not_recorded',
      stats.family?.size ?? 'not_recorded', stats.confidence?.level ?? 'unknown',
      (stats.confidence?.reasons ?? []).join('; ') || 'none', record.validation?.state ?? 'unverified',
      record.fixture === true || record.provenance?.fixture === true ? 'true' : 'false',
      record.staleAtFreeze === true ? 'true' : 'false', record.citable === true ? 'true' : 'false',
      record.citation ?? 'not_recorded',
    ]
  })
  return `${[columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

export function renderManifestJson(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/** Bounded, read-only value diff between snapshot stats and the current pair. */
export function diffRecord(record, current) {
  const before = record.stats ?? {}
  const after = current ?? {}
  const fields = ['statName', 'estimate', 'nEff', 'pAdj', 'q', 'condition', 'analysisId', 'confidenceLevel']
  const changed = []
  const beforeValues = {
    statName: before.statName,
    estimate: before.estimate,
    nEff: before.nEff,
    pAdj: before.pAdj,
    q: before.q,
    condition: record.condition,
    analysisId: record.provenance?.analysisId,
    confidenceLevel: before.confidence?.level,
  }
  const afterValues = {
    statName: after.statName,
    estimate: after.estimate,
    nEff: after.nEff,
    pAdj: after.pAdj,
    q: after.q,
    condition: after.condition,
    analysisId: after.analysisId,
    confidenceLevel: after.confidence?.level ?? after.confidenceLevel,
  }
  for (const field of fields) {
    if (beforeValues[field] !== afterValues[field]) {
      changed.push({ field, before: beforeValues[field] ?? null, after: afterValues[field] ?? null })
    }
  }
  return { recordId: record.id, status: changed.length === 0 ? 'current' : 'changed', changed }
}
