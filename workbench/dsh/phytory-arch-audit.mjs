/**
 * Host Architecture Deepening Audit engine & HTTP routes
 * (`/improve-codebase-architecture`, `/codebase-design`, `/setup-ts-deep-modules`)
 * (Spec #33, ADR-0005, Ticket #45).
 *
 * Mounts `/thoughtdag/api/phytory/arch-audit/*`:
 *   - GET  /thoughtdag/api/phytory/arch-audit?workspaceId=...
 *   - POST /thoughtdag/api/phytory/arch-audit/run
 *   - GET  /thoughtdag/api/phytory/arch-audit/report?workspaceId=...&reportId=...
 *   - POST /thoughtdag/api/phytory/arch-audit/archive
 *   - POST /thoughtdag/api/phytory/arch-audit/promote
 *   - POST /thoughtdag/api/phytory/arch-audit/reject-adr
 *   - POST /thoughtdag/api/phytory/arch-audit/setup-ts-deep-modules
 *
 * Never writes to `/api/human-records` or `/api/human-decisions` (ADR-0002).
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import {
  ARCH_AUDIT_API_BASE,
  ARCH_AUDIT_SCHEMA_VERSION,
  ARCH_AUDIT_TOOL_NAME,
  evaluateAdrThreeConditions,
  normalizeArchAuditCandidate,
  normalizeCanvasTopologySuggestion,
  validateArchAuditReport,
} from '../../packages/workbench-protocols/src/phytory-arch-audit-contract.mjs'
import {
  assertSkillInvocationAllowed,
  buildEffectiveSkillsCatalog,
} from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import { slugifyWorkItemTitle } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { applyDomainDocProposal, evaluateDomainDocProposal } from './phytory-domain-docs.mjs'
import { rebuildPhytoryIndex } from './phytory-index.mjs'
import { assembleOfflineSandboxHtml } from './phytory-offline-sandbox.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  createWorkItem,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
} from './phytory-store.mjs'
import { detectWorkspaceSignals } from './skills.mjs'

const execFileAsync = promisify(execFile)
const MAX_JSON_BODY = 1024 * 1024
const MAX_SCANNED_FILES = 160
const MAX_READ_BYTES = 128 * 1024

const HARD_EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  'dist',
  'build',
  '.build',
  'raw_data',
])

const HARD_EXCLUDED_PREFIXES = [
  '.phytory/runtime',
  'data/raw',
  'raw_data',
]

const RAW_DATA_OR_BINARY_EXTS = new Set([
  '.fastq', '.fq', '.bam', '.sam', '.cram', '.vcf', '.bcf', '.h5', '.h5ad', '.hdf5',
  '.parquet', '.feather', '.duckdb', '.sqlite', '.sqlite3', '.npy', '.npz', '.rds', '.rda', '.rdata',
  '.zip', '.gz', '.tar', '.bz2', '.xz', '.7z', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf',
  '.mp4', '.mov', '.avi', '.so', '.dylib', '.dll', '.node', '.exe', '.pyc', '.pyo',
])

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const PIPELINE_EXTENSIONS = new Set(['.py', '.r', '.R', '.sh', '.smk', '.nf'])
const SCANNABLE_EXTENSIONS = new Set([...CODE_EXTENSIONS, ...PIPELINE_EXTENSIONS])

function toPosix(p) {
  return String(p || '').split('\\').join('/')
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function enforceUserOnlySkill(skillName, { invokedBy, callerSkill = null }) {
  const catalog = buildEffectiveSkillsCatalog({ workspaceSignals: ['typescript', 'git'], includeHidden: true })
  const check = assertSkillInvocationAllowed({
    targetSkill: skillName,
    callerSkill,
    invokedBy: invokedBy ?? 'skill',
    catalog,
  })
  if (!check.allowed) {
    const err = new HostRouteError(403, check.reason || `技能 /${skillName} 仅允许由人类主动触发`)
    err.code = check.code || 'USER_ONLY_SKILL_BLOCKED'
    throw err
  }
}

async function loadGitignoreMatchers(workspaceReal) {
  const ignorePath = join(workspaceReal, '.gitignore')
  if (!existsSync(ignorePath)) return []
  try {
    const raw = await readFile(ignorePath, 'utf8')
    const patterns = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
      const clean = trimmed.replace(/^\//, '').replace(/\/+$/, '')
      if (clean) patterns.push(clean)
    }
    return patterns
  } catch {
    return []
  }
}

function matchesSimpleIgnore(relPosix, patterns) {
  for (const p of patterns) {
    if (p.includes('*')) {
      const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')
      if (new RegExp(`(?:^|/)${escaped}(?:/|$)`).test(relPosix)) return true
    } else if (relPosix === p || relPosix.startsWith(`${p}/`) || relPosix.includes(`/${p}/`)) {
      return true
    }
  }
  return false
}

async function collectGitHotspots(workspaceReal) {
  if (!existsSync(join(workspaceReal, '.git'))) {
    return { available: false, counts: new Map() }
  }
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['log', '--max-count=40', '--name-only', '--pretty=format:'],
      { cwd: workspaceReal, timeout: 4000, maxBuffer: 1024 * 1024 },
    )
    const counts = new Map()
    for (const line of stdout.split(/\r?\n/)) {
      const rel = toPosix(line.trim())
      if (!rel) continue
      counts.set(rel, (counts.get(rel) ?? 0) + 1)
    }
    return { available: true, counts }
  } catch {
    return { available: false, counts: new Map() }
  }
}

async function collectNonGitWorkItemHotspots(workspaceReal) {
  const mentions = new Map()
  if (!isPhytoryInitialized(workspaceReal)) return mentions
  try {
    const truth = await scanPhytoryTruth(workspaceReal)
    const activeItems = truth.workItems.filter((item) => item.state !== 'done' && item.state !== 'resolved' && item.state !== 'cancelled')
    for (const item of activeItems) {
      const text = `${item.title}\n${item.body ?? ''}`
      const refs = text.matchAll(/\b([A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|cjs|py|r|R|sh))\b/g)
      for (const m of refs) {
        const rel = toPosix(m[1])
        mentions.set(rel, (mentions.get(rel) ?? 0) + 3)
      }
    }
  } catch {
    // Non-fatal fallback
  }
  return mentions
}

function analyzeFileStructure(relPosix, content) {
  const lines = content.split(/\r?\n/)
  const ext = extname(relPosix)
  const isPipeline = PIPELINE_EXTENSIONS.has(ext)
  const domain = isPipeline ? 'pipeline' : 'code'

  const importMatches = [
    ...content.matchAll(/^\s*(?:import|from)\s+['"]?([A-Za-z0-9_./@-]+)['"]?/gm),
    ...content.matchAll(/\brequire\(['"]([^'"]+)['"]\)/g),
  ]
  const imports = [...new Set(importMatches.map((m) => m[1]))]
  const functionDefs = [
    ...content.matchAll(/^\s*(?:export\s+)?(?:async\s+)?(?:function|def)\s+([A-Za-z0-9_]+)/gm),
  ].map((m) => m[1])

  const hasRawIo = /\b(?:open\(|readFile|readFileSync|csv\.|split\(","|pandas\.read_|read\.csv)/i.test(content)
  const shallowScore = (functionDefs.length >= 2 && lines.length < 40 ? 2 : 0)
    + (imports.length >= 4 ? 1 : 0)
    + (hasRawIo ? 1 : 0)

  return {
    path: relPosix,
    domain,
    lineCount: lines.length,
    imports,
    functionCount: functionDefs.length,
    hasRawIo,
    shallowScore,
  }
}

async function scanWorkspaceReadOnly(workspaceReal) {
  const gitignorePatterns = await loadGitignoreMatchers(workspaceReal)
  const ignoredDirs = new Set(['.phytory/runtime', ...gitignorePatterns.slice(0, 12)])
  let skippedLargeFiles = 0
  const scanned = []

  const stack = [workspaceReal]
  while (stack.length > 0 && scanned.length < MAX_SCANNED_FILES) {
    const current = stack.pop()
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (scanned.length >= MAX_SCANNED_FILES) break
      if (entry.isSymbolicLink()) continue
      const fullPath = join(current, entry.name)
      const relPosix = toPosix(relative(workspaceReal, fullPath))
      if (!relPosix) continue

      if (entry.isDirectory()) {
        if (HARD_EXCLUDED_DIRS.has(entry.name)) {
          ignoredDirs.add(relPosix)
          continue
        }
        if (HARD_EXCLUDED_PREFIXES.some((prefix) => relPosix === prefix || relPosix.startsWith(`${prefix}/`))) {
          ignoredDirs.add(relPosix)
          continue
        }
        if (matchesSimpleIgnore(relPosix, gitignorePatterns)) {
          ignoredDirs.add(relPosix)
          continue
        }
        stack.push(fullPath)
        continue
      }

      if (!entry.isFile()) continue
      if (HARD_EXCLUDED_PREFIXES.some((prefix) => relPosix.startsWith(`${prefix}/`))) continue
      if (matchesSimpleIgnore(relPosix, gitignorePatterns)) continue

      const ext = extname(entry.name).toLowerCase()
      if (RAW_DATA_OR_BINARY_EXTS.has(ext)) {
        skippedLargeFiles += 1
        continue
      }
      if (!SCANNABLE_EXTENSIONS.has(extname(entry.name)) && !SCANNABLE_EXTENSIONS.has(ext)) continue

      const st = await lstat(fullPath).catch(() => null)
      if (!st || st.isSymbolicLink() || !st.isFile()) continue
      if (st.size > MAX_READ_BYTES) {
        skippedLargeFiles += 1
        continue
      }
      const content = await readFile(fullPath, 'utf8').catch(() => null)
      if (typeof content !== 'string') continue
      scanned.push(analyzeFileStructure(relPosix, content))
    }
  }

  return {
    scanned,
    excludedSummary: {
      runtimeExcluded: true,
      ignoredDirs: [...ignoredDirs].sort(),
      skippedLargeFiles,
      scannedFiles: scanned.length,
    },
  }
}

function buildCandidatesFromScan(scanned, hotspotMap, hotspotSource) {
  const ranked = scanned
    .map((file) => ({
      ...file,
      heat: (hotspotMap.get(file.path) ?? 0) + file.shallowScore,
    }))
    .sort((a, b) => b.heat - a.heat || a.path.localeCompare(b.path))

  const pipelineFiles = ranked.filter((f) => f.domain === 'pipeline')
  const codeFiles = ranked.filter((f) => f.domain === 'code')
  const candidates = []

  if (pipelineFiles.length > 0) {
    const group = pipelineFiles.slice(0, 4)
    const files = group.map((f) => f.path)
    const primary = group[0].path
    candidates.push(
      normalizeArchAuditCandidate({
        id: 'cand-pipeline-seam',
        title: `收口分析管线数据读取与校验边界（${basename(primary)} 等 ${files.length} 处）`,
        severity: files.length >= 2 ? 'high' : 'medium',
        domain: 'pipeline',
        summary: `基于 ${hotspotSource === 'git-log' ? 'Git 近期变更热点' : '活跃工作项与受限目录清单'}，${files.join('、')} 存在分散的数据读取或浅层封装，缺少统一的只读输入接口与验证接缝。`,
        files,
        vocabularyTags: ['module', 'interface', 'depth', 'seam', 'adapter'],
        currentProblem: `多个分析脚本直接处理原始文本/表格切分，调用方与底层文件格式耦合，缺少独立可复现的验证接缝（seam）。`,
        deepeningProposal: `沉淀一个只读数据加载深模块（deep module），向上游分析步骤暴露窄而稳定的校验接口，并将格式解析细节收进单一 adapter。`,
        dualOptions: {
          optionA: {
            label: '方案 A：合并为统一只读数据加载深模块',
            interfaceSummary: '暴露单一 loadValidatedInput(path, schema) 接口，统一处理编码、字段校验与异常报告。',
            seamImpact: '在数据加载入口建立最高层验证接缝，可离线用小夹具直接跑黑盒回归。',
            tradeoff: '需要同步调整关联脚本的导入入口，但后续新增分析步骤零重复解析代码。',
          },
          optionB: {
            label: '方案 B：保留各自入口，下沉薄只读 adapter 校验函数',
            interfaceSummary: '保持现有脚本 CLI 入口不变，共用一套只读 schema 校验与解析辅助模块。',
            seamImpact: '先在共享解析层补齐接缝测试，不破坏上游外部批处理脚本契约。',
            tradeoff: '迁移风险更低，但入口层仍保留少量重复胶水代码。',
          },
        },
      }),
    )
  }

  if (codeFiles.length > 0) {
    const group = codeFiles.slice(0, 4)
    const files = group.map((f) => f.path)
    const primary = group[0].path
    candidates.push(
      normalizeArchAuditCandidate({
        id: 'cand-code-deep-module',
        title: `深化高频代码模块边界与依赖方向（${basename(primary)} 等 ${files.length} 处）`,
        severity: group.some((f) => f.shallowScore >= 2) ? 'high' : 'medium',
        domain: 'code',
        summary: `扫描发现 ${files.join('、')} 存在浅层透传函数或跨文件分散调用，建议收敛公开 interface 并提升局部性（locality）。`,
        files,
        vocabularyTags: ['module', 'interface', 'depth', 'leverage', 'locality'],
        currentProblem: '高频修改文件间存在浅层转发与隐式依赖，定位改动时需跨多处文件同步核对。',
        deepeningProposal: '把内部实现收束到明确模块入口后，只保留窄公共接口并在该边界挂接端到端行为测试。',
        dualOptions: {
          optionA: {
            label: '方案 A：合并浅层模块为单一深模块入口',
            interfaceSummary: '将内部辅助函数私有化，仅从单一公开入口导出领域级操作。',
            seamImpact: '测试直接针对公开模块入口断言行为，彻底解耦内部重构。',
            tradeoff: '需一次性整理调用方导入路径，但长期维护杠杆最高。',
          },
          optionB: {
            label: '方案 B：引入显式 facade 门面并分期收缩内部依赖',
            interfaceSummary: '先建立窄门面约束新调用，再配合确定性门禁逐步清理旧直连导入。',
            seamImpact: '可先按 expand → migrate → contract 节奏平滑过渡。',
            tradeoff: '短期存在过渡层，但对并行协作分支干扰最小。',
          },
        },
      }),
    )
  }

  if (candidates.length === 0) {
    candidates.push(
      normalizeArchAuditCandidate({
        id: 'cand-baseline-seam',
        title: '建立工作区核心入口模块与验证接缝基线',
        severity: 'low',
        domain: 'code',
        summary: '当前工作区代码文件较少，建议在扩展分析脚本或业务模块前先确立窄公共接口与黑盒验证接缝。',
        files: [],
        vocabularyTags: ['module', 'interface', 'seam'],
      }),
    )
  }

  return candidates
}

function buildCanvasTopologySuggestions(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return []
  const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : []
  const edges = Array.isArray(snapshot.edges) ? snapshot.edges : []
  const connected = new Set()
  for (const edge of edges) {
    if (typeof edge?.source === 'string') connected.add(edge.source)
    if (typeof edge?.target === 'string') connected.add(edge.target)
  }

  const thoughtNodes = nodes.filter((n) => n && (n.kind === 'thought' || !n.kind))
  const isolatedThoughts = thoughtNodes.filter((n) => typeof n.id === 'string' && !connected.has(n.id))
  const suggestions = []

  if (isolatedThoughts.length >= 3) {
    suggestions.push(
      normalizeCanvasTopologySuggestion({
        id: 'topo-isolated-thoughts',
        kind: 'fragmented-cluster',
        title: `发现 ${isolatedThoughts.length} 张零散未连线的思维节点`,
        suggestion: '这是一项独立的画布整理建议：可按主题手动归入区域框，或挑选成熟想法显式升格为接诊单/决策票。系统不会自动移动画布节点或改动布局。',
        nodeIds: isolatedThoughts.slice(0, 10).map((n) => n.id),
      }),
    )
  }

  if (nodes.length >= 8 && edges.length < Math.floor(nodes.length / 3)) {
    suggestions.push(
      normalizeCanvasTopologySuggestion({
        id: 'topo-sparse-canvas',
        kind: 'low-cohesion-view',
        title: '画布节点分组较分散，建议按阶段收束视觉区域',
        suggestion: '可手动使用区域框整理探索与结论节点，保持前沿聚光视图清晰；本透镜仅输出建议，绝不自动改写画布坐标。',
        nodeIds: nodes.slice(0, 8).map((n) => String(n.id ?? '')).filter(Boolean),
      }),
    )
  }

  if (suggestions.length === 0 && nodes.length > 0) {
    suggestions.push(
      normalizeCanvasTopologySuggestion({
        id: 'topo-clean',
        kind: 'healthy-topology',
        title: '当前画布拓扑结构较为清晰',
        suggestion: '未发现明显碎片化孤立节点簇；如需进一步归类，可随时手动调整区域框。',
        nodeIds: [],
      }),
    )
  }

  return suggestions
}

function buildAuditMermaidDiagram(candidates, scanned) {
  const lines = ['flowchart LR']
  const hotFiles = scanned.slice(0, 5)
  if (hotFiles.length === 0) {
    lines.push('  WS[工作区只读扫描] --> SEAM((验证接缝基线))')
    return lines.join('\n')
  }
  hotFiles.forEach((f, idx) => {
    const id = `F${idx + 1}`
    const label = basename(f.path).replace(/[[\](){}|]/g, '')
    lines.push(`  ${id}[${label}] --> C1(深模块边界收口)`)
  })
  candidates.forEach((cand, idx) => {
    const cid = `M${idx + 1}`
    const shortTitle = cand.title.slice(0, 16).replace(/[[\](){}|]/g, '')
    lines.push(`  C1 -->|${cand.vocabularyTags[0] || 'seam'}| ${cid}((${shortTitle}))`)
  })
  return lines.join('\n')
}

function renderAuditReportHtml(report) {
  const hotspotBadge = report.hotspotSource === 'git-log'
    ? 'Git 提交热点定位'
    : '非 Git 回退（活跃工作项 + 受限目录清单）'

  const candidateCardsHtml = report.candidates.map((cand) => {
    const payload = JSON.stringify({
      reportId: report.reportId,
      candidateId: cand.id,
      title: cand.title,
      summary: cand.summary,
      severity: cand.severity,
      domain: cand.domain,
      files: cand.files,
      vocabularyTags: cand.vocabularyTags,
    })
    const safePayloadAttr = escapeHtml(payload)
    const vocabBadges = cand.vocabularyTags
      .map((tag) => `<span class="sb-badge">${escapeHtml(tag)}</span>`)
      .join('')
    const filesHtml = cand.files.length > 0
      ? `<p>涉及文件：${cand.files.map((f) => `<code>${escapeHtml(f)}</code>`).join(' ')}</p>`
      : ''
    return `
      <article class="sb-card" data-audit-candidate-card="${escapeHtml(cand.id)}">
        <div style="margin-bottom:8px;">
          <span class="sb-badge sb-badge--${escapeHtml(cand.severity)}">${escapeHtml(cand.severity.toUpperCase())}</span>
          <span class="sb-badge">${cand.domain === 'pipeline' ? '科研分析管线' : '代码模块'}</span>
          ${vocabBadges}
        </div>
        <h3>${escapeHtml(cand.title)}</h3>
        <p>${escapeHtml(cand.summary)}</p>
        ${filesHtml}
        <p><strong>现状问题：</strong>${escapeHtml(cand.currentProblem)}</p>
        <p><strong>深化方向：</strong>${escapeHtml(cand.deepeningProposal)}</p>
        <button
          type="button"
          class="sb-btn"
          data-select-candidate-btn="${escapeHtml(cand.id)}"
          data-candidate-payload="${safePayloadAttr}"
        >
          点选此候选项并回到节点深化讨论
        </button>
      </article>
    `
  }).join('\n')

  const topologySection = report.canvasTopologySuggestions.length > 0
    ? `
      <section class="sb-card" data-canvas-topology-lens="">
        <h2>画布碎片化拓扑整理透镜（独立建议，不改动画布布局）</h2>
        <p>以下建议仅面向思维导图画布整理，不与代码模块架构混用，也不会自动移动或改写节点坐标。</p>
        <ul>
          ${report.canvasTopologySuggestions
            .map((item) => `<li><strong>${escapeHtml(item.title)}</strong>：${escapeHtml(item.suggestion)}</li>`)
            .join('\n')}
        </ul>
      </section>
    `
    : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>架构深化审计报告 · ${escapeHtml(report.reportId)}</title>
</head>
<body>
  <main class="sb-page">
    <header class="sb-card">
      <div>
        <span class="sb-badge">离线受限沙箱</span>
        <span class="sb-badge">${escapeHtml(hotspotBadge)}</span>
        <span class="sb-badge">已扫描 ${report.excludedSummary.scannedFiles} 个文件 · 已排除 .phytory/runtime/ 与原始大数据</span>
      </div>
      <h1>架构深化只读审计报告</h1>
      <p>报告编号：<code>${escapeHtml(report.reportId)}</code> · 落盘位置：<code>${escapeHtml(report.reportPath)}</code></p>
      <p>本报告完全离线渲染，使用 <code>/codebase-design</code> 词表评估模块深度与验证接缝；外部参考说明可经宿主确认后在系统浏览器查看：<a href="https://martinfowler.com/architecture/" data-external-ref-link="">架构设计参考</a>。</p>
    </header>

    <section class="sb-card">
      <h2>模块依赖与深化候选拓扑（离线 Mermaid）</h2>
      <div class="mermaid">${escapeHtml(report.mermaidDiagram || 'flowchart LR\nA[Input] --> B[DeepModule]')}</div>
    </section>

    <section>
      <h2>深化重构候选项（${report.candidates.length}）</h2>
      ${candidateCardsHtml}
    </section>

    ${topologySection}
  </main>
  <script>
    (function () {
      document.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-select-candidate-btn]') : null;
        if (!btn) return;
        try {
          var payload = JSON.parse(btn.getAttribute('data-candidate-payload') || '{}');
          if (window.phytorySandbox && typeof window.phytorySandbox.selectCandidate === 'function') {
            window.phytorySandbox.selectCandidate(payload);
          }
        } catch (err) {
          // Ignore malformed button payload
        }
      });
    })();
  </script>
</body>
</html>`
}

function buildDependencyCruiserConfigText() {
  return `/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: '禁止模块间循环依赖，保持清晰的分层与验证接缝。',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-module-internals',
      severity: 'error',
      comment: '跨模块仅允许导入公开入口，禁止直连内部实现细节。',
      from: { path: '^src/([^/]+)/' },
      to: { path: '^src/(?!$1/)[^/]+/internal/' },
    },
    {
      name: 'no-orphans',
      severity: 'warn',
      comment: '提示未被任何入口引用的孤立浅模块。',
      from: { orphan: true, pathNot: ['\\\\.test\\\\.ts$', '\\\\.d\\\\.ts$'] },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules|\\\\.phytory/runtime' },
    tsPreCompilationDeps: true,
  },
};
`
}

function buildBrake1TsCheckScriptText() {
  return `#!/usr/bin/env node
/**
 * Brake 1 (Deterministic Guardrail) read-only check for TypeScript deep-module boundaries.
 * Generated via /setup-ts-deep-modules after explicit human confirmation (never mutates .git/hooks).
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const configPath = resolve(process.cwd(), '.dependency-cruiser.cjs')
if (!existsSync(configPath)) {
  console.error('[ts-deep-modules-check] Missing .dependency-cruiser.cjs')
  process.exit(1)
}
const raw = readFileSync(configPath, 'utf8')
if (!raw.includes('no-circular')) {
  console.error('[ts-deep-modules-check] Expected no-circular boundary rule')
  process.exit(1)
}
console.log(JSON.stringify({ status: 'pass', check: 'ts-deep-modules', configPath: '.dependency-cruiser.cjs' }))
`
}

async function readAuditJson(workspaceReal, reportId) {
  const safeId = String(reportId || '').trim()
  if (!/^[A-Za-z0-9._-]+$/.test(safeId)) {
    throw new HostRouteError(400, '无效的 reportId')
  }
  const locations = [
    ['.phytory', 'artifacts', 'audits', `${safeId}.json`],
    ['.phytory', 'runtime', 'audits', `${safeId}.json`],
  ]
  for (const parts of locations) {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
    if (existsSync(targetPath)) {
      const parsed = JSON.parse(await readFile(targetPath, 'utf8'))
      const validated = validateArchAuditReport(parsed)
      if (!validated.ok) throw new HostRouteError(500, validated.error)
      return validated.report
    }
  }
  throw new HostRouteError(404, `未找到架构审计报告：${safeId}`)
}

async function listAuditsInWorkspace(workspaceReal) {
  const seen = new Map()
  const dirs = [
    { tier: 'archived', parts: ['.phytory', 'artifacts', 'audits'] },
    { tier: 'runtime', parts: ['.phytory', 'runtime', 'audits'] },
  ]
  for (const dirInfo of dirs) {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, dirInfo.parts)
    if (!existsSync(targetPath)) continue
    const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const raw = await readFile(join(targetPath, entry.name), 'utf8')
        const parsed = validateArchAuditReport(JSON.parse(raw))
        if (parsed.ok && !seen.has(parsed.report.reportId)) {
          seen.set(parsed.report.reportId, parsed.report)
        }
      } catch {
        // Skip malformed report sidecar
      }
    }
  }
  return [...seen.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * Run a Fresh read-only architecture deepening audit and persist the temporary offline HTML
 * report under `.phytory/runtime/audits/` (keeping Git clean until user archives it).
 */
export async function runArchitectureAudit(workspaceRoot, options = {}) {
  enforceUserOnlySkill('improve-codebase-architecture', {
    invokedBy: options.invokedBy,
    callerSkill: options.callerSkill ?? null,
  })

  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  const executeScan = async () => {
    const [scanResult, gitHotspots] = await Promise.all([
      scanWorkspaceReadOnly(workspaceReal),
      collectGitHotspots(workspaceReal),
    ])
    const hotspotSource = gitHotspots.available ? 'git-log' : 'non-git-fallback'
    const hotspotMap = gitHotspots.available
      ? gitHotspots.counts
      : await collectNonGitWorkItemHotspots(workspaceReal)

    const candidates = buildCandidatesFromScan(scanResult.scanned, hotspotMap, hotspotSource)
    const canvasTopologySuggestions = options.includeCanvasTopologyLens === true
      ? buildCanvasTopologySuggestions(options.canvasTopologySnapshot)
      : []
    const mermaidDiagram = buildAuditMermaidDiagram(candidates, scanResult.scanned)
    return {
      hotspotSource,
      excludedSummary: scanResult.excludedSummary,
      candidates,
      canvasTopologySuggestions,
      mermaidDiagram,
    }
  }

  // If a Fresh subagent queue coordinator is injected, run inside a dedicated read-only foreground job.
  let scanOutput
  if (options.coordinator && typeof options.coordinator.enqueue === 'function') {
    const dispatched = options.coordinator.enqueue({
      lane: 'foreground',
      prompt: `Fresh read-only architecture audit for ${workspaceReal}`,
      cwd: workspaceReal,
      metadata: { kind: 'arch-audit-read-only', freshWindow: true },
    })
    scanOutput = await executeScan()
    scanOutput.subagentJobId = dispatched.id
  } else {
    scanOutput = await executeScan()
  }

  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const reportId = `audit-${stamp}-${randomUUID().slice(0, 6)}`
  const reportRelPath = `.phytory/runtime/audits/${reportId}.html`
  const jsonRelPath = `.phytory/runtime/audits/${reportId}.json`

  const validated = validateArchAuditReport({
    schema_version: ARCH_AUDIT_SCHEMA_VERSION,
    reportId,
    createdAt: new Date().toISOString(),
    workspacePath: workspaceReal,
    hotspotSource: scanOutput.hotspotSource,
    storageTier: 'runtime',
    reportPath: reportRelPath,
    mermaidDiagram: scanOutput.mermaidDiagram,
    excludedSummary: scanOutput.excludedSummary,
    candidates: scanOutput.candidates,
    canvasTopologySuggestions: scanOutput.canvasTopologySuggestions,
  })
  if (!validated.ok) {
    throw new HostRouteError(500, validated.error)
  }

  const report = validated.report
  const rawHtml = renderAuditReportHtml(report)
  await atomicWriteText(workspaceReal, ['.phytory', 'runtime', 'audits', `${reportId}.html`], rawHtml)
  await atomicWriteText(workspaceReal, ['.phytory', 'runtime', 'audits', `${reportId}.json`], JSON.stringify(report, null, 2))

  const assembled = await assembleOfflineSandboxHtml({
    rawHtml,
    mode: 'audit',
    reportId,
    workspaceRoot: workspaceReal,
    assetsRoot: join(workspaceReal, '.phytory', 'runtime', 'audits'),
    title: `架构深化审计报告 · ${reportId}`,
  })

  const workspaceSignals = detectWorkspaceSignals(workspaceReal)

  return {
    audit: report,
    reportPath: reportRelPath,
    jsonPath: jsonRelPath,
    assembledHtml: assembled.html,
    bridgeNonce: assembled.bridgeNonce,
    csp: assembled.csp,
    workspaceSignals,
    tsDeepModulesAvailable: workspaceSignals.includes('typescript'),
    ...(scanOutput.subagentJobId ? { subagentJobId: scanOutput.subagentJobId } : {}),
  }
}

export async function archiveArchitectureAudit(workspaceRoot, reportId) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const report = await readAuditJson(workspaceReal, reportId)
  const { targetPath: htmlPath } = await assertSafeWorkspacePath(workspaceReal, report.reportPath.split('/'))
  if (!existsSync(htmlPath)) {
    throw new HostRouteError(404, `未找到待归档的审计报告 HTML：${report.reportPath}`)
  }
  const rawHtml = await readFile(htmlPath, 'utf8')
  const archivedHtmlParts = ['.phytory', 'artifacts', 'audits', `${report.reportId}.html`]
  const archivedJsonParts = ['.phytory', 'artifacts', 'audits', `${report.reportId}.json`]
  const archivedPath = archivedHtmlParts.join('/')

  const updatedReport = {
    ...report,
    storageTier: 'archived',
    archivedPath,
    reportPath: archivedPath,
  }
  await atomicWriteText(workspaceReal, archivedHtmlParts, rawHtml)
  await atomicWriteText(workspaceReal, archivedJsonParts, JSON.stringify(updatedReport, null, 2))

  // Update runtime sidecar so status reflects archival if inspected later
  const runtimeJsonParts = ['.phytory', 'runtime', 'audits', `${report.reportId}.json`]
  const { targetPath: runtimeJsonPath } = await assertSafeWorkspacePath(workspaceReal, runtimeJsonParts)
  if (existsSync(runtimeJsonPath)) {
    await atomicWriteText(workspaceReal, runtimeJsonParts, JSON.stringify(updatedReport, null, 2))
  }

  return {
    ok: true,
    audit: updatedReport,
    archivedPath,
  }
}

export async function promoteAuditCandidate(workspaceRoot, workspaceId, input = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const report = await readAuditJson(workspaceReal, input.reportId)
  const candidate = report.candidates.find((c) => c.id === input.candidateId)
  if (!candidate) {
    throw new HostRouteError(404, `在审计报告 ${report.reportId} 中未找到候选项 ${String(input.candidateId || '')}`)
  }
  const target = input.target === 'slice' ? 'slice' : 'spec'
  const chosenKey = input.selectedOption === 'optionB' ? 'optionB' : 'optionA'
  const chosenOption = candidate.dualOptions[chosenKey]
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : candidate.title

  const bodyLines = [
    `## 来源审计报告`,
    `- 报告编号：\`${report.reportId}\`（\`${report.reportPath}\`）`,
    `- 候选项：\`${candidate.id}\` · 词汇标签：${candidate.vocabularyTags.join(', ')}`,
    ...(candidate.files.length > 0 ? [`- 涉及文件：${candidate.files.map((f) => `\`${f}\``).join('、')}`] : []),
    '',
    '## 选定深化方案',
    `- **${chosenOption.label}**`,
    `- 对外接口：${chosenOption.interfaceSummary}`,
    `- 验证接缝：${chosenOption.seamImpact}`,
    `- 取舍说明：${chosenOption.tradeoff}`,
    ...(typeof input.discussionNotes === 'string' && input.discussionNotes.trim()
      ? ['', '## 讨论补充约束', input.discussionNotes.trim()]
      : []),
  ]

  let item
  if (target === 'spec') {
    const slug = slugifyWorkItemTitle(title, 'spec')
    item = await createWorkItem(workspaceReal, {
      kind: 'spec',
      title,
      slug,
      state: 'draft',
      verificationSeam: chosenOption.seamImpact,
      body: bodyLines.join('\n'),
    })
  } else {
    let parentSlug = typeof input.parentSlug === 'string' && input.parentSlug.trim()
      ? input.parentSlug.trim()
      : null
    if (!parentSlug) {
      const truth = await scanPhytoryTruth(workspaceReal)
      const existingSpec = truth.workItems.find((w) => w.kind === 'spec')
      if (existingSpec) {
        parentSlug = existingSpec.slug
      } else {
        const containerSpec = await createWorkItem(workspaceReal, {
          kind: 'spec',
          title: `架构深化规格：${candidate.title}`,
          slug: slugifyWorkItemTitle(`arch-${candidate.id}`, 'spec'),
          state: 'draft',
          verificationSeam: chosenOption.seamImpact,
          body: `由架构深化审计报告 \`${report.reportId}\` 升格生成的承接规格。`,
        })
        parentSlug = containerSpec.slug
      }
    }
    item = await createWorkItem(workspaceReal, {
      kind: 'slice',
      title,
      parentSlug,
      state: 'open',
      claimedBy: null,
      slicePattern: chosenKey === 'optionB' ? 'expand-migrate-contract' : 'vertical',
      body: bodyLines.join('\n'),
    })
  }

  const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId || 'local', { revision: 1 })
  return {
    ok: true,
    target,
    candidateId: candidate.id,
    item,
    snapshot,
  }
}

export async function evaluateOrApplyRejectAdr(workspaceRoot, input = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const report = await readAuditJson(workspaceReal, input.reportId)
  const candidate = report.candidates.find((c) => c.id === input.candidateId)
  if (!candidate) {
    throw new HostRouteError(404, `未找到候选项：${String(input.candidateId || '')}`)
  }

  const evalConditions = evaluateAdrThreeConditions(input.conditions)
  if (!evalConditions.qualified) {
    return {
      ok: true,
      adrQualified: false,
      applied: false,
      missingConditions: evalConditions.missingConditions,
      message: '未同时满足 ADR 三条件，仅记录本次暂不采纳，不新增 ADR 文件。',
    }
  }

  const proposal = {
    target: 'adr',
    action: input.authorizeSupersede === true ? 'supersede' : 'add',
    adrTitle: typeof input.adrTitle === 'string' && input.adrTitle.trim()
      ? input.adrTitle.trim()
      : `暂不采纳重构候选项：${candidate.title}`,
    adrDecision: typeof input.adrDecision === 'string' && input.adrDecision.trim()
      ? input.adrDecision.trim()
      : `因当前硬约束暂不执行「${candidate.title}」，记录此决策以避免后续架构审计反复重提。`,
    consideredOptions: Array.isArray(input.consideredOptions) && input.consideredOptions.length > 0
      ? input.consideredOptions
      : [candidate.dualOptions.optionA.label, candidate.dualOptions.optionB.label, '维持现状（保留既有硬约束）'],
    consequences: Array.isArray(input.consequences) && input.consequences.length > 0
      ? input.consequences
      : ['后续运行 /improve-codebase-architecture 时直接引用本 ADR，不再重复建议同类改造。'],
    ...(typeof input.conflictsWithAdr === 'string' ? { conflictsWithAdr: input.conflictsWithAdr } : {}),
    ...(typeof input.supersedesAdr === 'string' ? { supersedesAdr: input.supersedesAdr } : {}),
  }

  if (input.apply !== true) {
    const preview = await evaluateDomainDocProposal(workspaceReal, proposal)
    return {
      ok: true,
      adrQualified: true,
      applied: false,
      preview,
    }
  }

  const applied = await applyDomainDocProposal(workspaceReal, proposal, {
    authorizeSupersede: input.authorizeSupersede === true,
    nodeId: input.nodeId,
    sessionId: input.sessionId,
  })
  return {
    ok: true,
    adrQualified: true,
    applied: true,
    receipt: applied.receipt,
  }
}

export async function setupTsDeepModules(workspaceRoot, input = {}) {
  enforceUserOnlySkill('setup-ts-deep-modules', {
    invokedBy: input.invokedBy,
    callerSkill: input.callerSkill ?? null,
  })

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const signals = detectWorkspaceSignals(workspaceReal)
  if (!signals.includes('typescript')) {
    const err = new HostRouteError(
      400,
      '当前工作区未检测到 TypeScript 工程信号（tsconfig.json 或 package.json 中的 TypeScript 依赖），/setup-ts-deep-modules 保持隐藏且不写入规则。',
    )
    err.code = 'TS_SIGNAL_REQUIRED'
    throw err
  }

  const cruiserConfig = buildDependencyCruiserConfigText()
  const brake1Check = buildBrake1TsCheckScriptText()
  const hookIntoBrake1 = input.hookIntoBrake1 !== false

  if (input.confirmedByHuman !== true) {
    return {
      ok: true,
      mode: 'preview',
      workspaceSignals: signals,
      files: [
        { relativePath: '.dependency-cruiser.cjs', content: cruiserConfig },
        ...(hookIntoBrake1 ? [{ relativePath: '.phytory/checks/ts-deep-modules-check.mjs', content: brake1Check }] : []),
      ],
      touchesGitHooks: false,
    }
  }

  if (!isPhytoryInitialized(workspaceReal)) {
    await initPhytoryWorkspace(workspaceReal)
  }

  await atomicWriteText(workspaceReal, ['.dependency-cruiser.cjs'], cruiserConfig)
  const writtenPaths = ['.dependency-cruiser.cjs']
  if (hookIntoBrake1) {
    await atomicWriteText(workspaceReal, ['.phytory', 'checks', 'ts-deep-modules-check.mjs'], brake1Check)
    writtenPaths.push('.phytory/checks/ts-deep-modules-check.mjs')
  }

  return {
    ok: true,
    mode: 'applied',
    workspaceSignals: signals,
    writtenPaths,
    brake1Hooked: hookIntoBrake1,
    touchesGitHooks: false,
  }
}

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BODY) fail(413, '请求体过大')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(400, '请求体不是合法的 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象')
  }
  return parsed
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId')
  }
  return raw.trim()
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用')
  }
  const workspace = registry.get(workspaceId)
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`)
  }
  return workspace
}

export function createPhytoryArchAuditHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/arch-audit`
  const trusted = trustedHostSet(config.trustedHosts)
  const coordinator = config.coordinator ?? null

  const handler = async function handlePhytoryArchAudit(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      if (req.method === 'GET' && (subpath === '/' || subpath === '')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const [{ isGitRepo, gitHead }, audits] = await Promise.all([
          getWorkspaceGitInfo(workspace.path),
          listAuditsInWorkspace(workspace.path),
        ])
        const workspaceSignals = detectWorkspaceSignals(workspace.path)
        return send(res, 200, {
          workspaceId,
          isGitRepo,
          gitHead,
          workspaceSignals,
          tsDeepModulesAvailable: workspaceSignals.includes('typescript'),
          hasDependencyCruiserConfig: existsSync(join(workspace.path, '.dependency-cruiser.cjs')),
          audits,
        })
      }

      if (req.method === 'GET' && subpath === '/report') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const reportId = url.searchParams.get('reportId')
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
        const report = await readAuditJson(workspaceReal, reportId)
        const { targetPath: htmlPath } = await assertSafeWorkspacePath(workspaceReal, report.reportPath.split('/'))
        const rawHtml = await readFile(htmlPath, 'utf8')
        const assembled = await assembleOfflineSandboxHtml({
          rawHtml,
          mode: 'audit',
          reportId: report.reportId,
          workspaceRoot: workspaceReal,
          assetsRoot: join(workspaceReal, '.phytory', report.storageTier === 'archived' ? 'artifacts' : 'runtime', 'audits'),
        })
        return send(res, 200, {
          audit: report,
          assembledHtml: assembled.html,
          bridgeNonce: assembled.bridgeNonce,
          csp: assembled.csp,
        })
      }

      if (req.method === 'POST' && subpath === '/run') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await runArchitectureAudit(workspace.path, {
          invokedBy: body.invokedBy,
          callerSkill: body.callerSkill ?? null,
          includeCanvasTopologyLens: body.includeCanvasTopologyLens === true,
          canvasTopologySnapshot: body.canvasTopologySnapshot,
          coordinator,
        })
        return send(res, 200, { workspaceId, ...result })
      }

      if (req.method === 'POST' && subpath === '/archive') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await archiveArchitectureAudit(workspace.path, body.reportId)
        return send(res, 200, { workspaceId, ...result })
      }

      if (req.method === 'POST' && subpath === '/promote') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await promoteAuditCandidate(workspace.path, workspaceId, body)
        return send(res, 201, result)
      }

      if (req.method === 'POST' && subpath === '/reject-adr') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await evaluateOrApplyRejectAdr(workspace.path, body)
        return send(res, 200, result)
      }

      if (req.method === 'POST' && subpath === '/setup-ts-deep-modules') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await setupTsDeepModules(workspace.path, body)
        return send(res, 200, result)
      }

      fail(404, '未找到对应的架构审计接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        )
      }
      return send(res, 500, { error: '架构深化审计服务处理失败' })
    }
  }

  return { handler, prefix }
}

export function buildArchitectureAuditTool(ctx, config = {}) {
  return {
    name: ARCH_AUDIT_TOOL_NAME,
    description: 'Run a Fresh read-only architecture deepening audit and write an offline sandboxed HTML report to .phytory/runtime/audits/. User-only.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        invokedBy: { type: 'string', enum: ['user', 'skill', 'subagent', 'background'] },
        includeCanvasTopologyLens: { type: 'boolean' },
      },
      required: ['workspaceId', 'invokedBy'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const workspace = resolveWorkspace(ctx, validateWorkspaceId(args.workspaceId))
      const result = await runArchitectureAudit(workspace.path, {
        invokedBy: args.invokedBy,
        includeCanvasTopologyLens: args.includeCanvasTopologyLens === true,
        coordinator: config.coordinator ?? null,
      })
      return {
        reportId: result.audit.reportId,
        reportPath: result.reportPath,
        hotspotSource: result.audit.hotspotSource,
        candidateCount: result.audit.candidates.length,
        tsDeepModulesAvailable: result.tsDeepModulesAvailable,
      }
    },
  }
}

export function registerPhytoryArchAudit(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  const tools = safeService(ctx, 'tools')
  const { handler, prefix } = createPhytoryArchAuditHandler(ctx, config)
  const mount = () => {
    const disposers = []
    if (webServer && typeof webServer.register === 'function') {
      disposers.push(webServer.register({ kind: 'prefix', path: prefix, handler }))
    }
    if (tools && typeof tools.register === 'function') {
      disposers.push(tools.register(buildArchitectureAuditTool(ctx, config)))
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory architecture deepening audit')
  }
  return mount()
}

export { ARCH_AUDIT_API_BASE }
