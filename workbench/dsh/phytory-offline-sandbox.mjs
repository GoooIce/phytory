/**
 * Host Offline Sandboxed HTML Assembler & Safe External Link Bridge
 * (Spec #33, ADR-0005, Ticket #45; directly reusable by Ticket #46 `/teach`).
 *
 * Mounts `/thoughtdag/api/phytory/sandbox/*`:
 *   - POST /thoughtdag/api/phytory/sandbox/assemble
 *       Safely loads an Agent-generated HTML file under `.phytory/{runtime,artifacts}/audits/`
 *       or `.phytory/artifacts/learning/`, strips external CDNs, inlines safe local `./assets/*`
 *       as data URIs, and injects strict CSP + MIT offline Mermaid + base CSS + bridge runtime.
 *   - POST /thoughtdag/api/phytory/sandbox/open-external
 *       Opens a user-confirmed public `http:`/`https:` URL in the OS browser.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import {
  OFFLINE_SANDBOX_API_BASE,
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
  stripExternalCdnTags,
  validateExternalLinkUrl,
} from '../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs'
import {
  buildOfflineMermaidInlineScript,
} from '../../packages/workbench-protocols/src/phytory-offline-mermaid.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { resolveSafeWorkspaceFile } from './phytory-store.mjs'

const MAX_JSON_BODY = 512 * 1024
const MAX_LOCAL_ASSET_BYTES = 2 * 1024 * 1024

const ALLOWED_SANDBOX_PREFIXES = [
  '.phytory/runtime/audits/',
  '.phytory/artifacts/audits/',
  '.phytory/artifacts/learning/',
]

const INLINE_ASSET_MIME = Object.freeze({
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
})

export const OFFLINE_SANDBOX_BASE_CSS = `
:root {
  color-scheme: light;
  --sb-bg: #fafaf9;
  --sb-surface: #ffffff;
  --sb-ink: #1c1917;
  --sb-muted: #57534e;
  --sb-line: #e7e5e4;
  --sb-accent: #5b21b6;
  --sb-accent-soft: #f5f3ff;
  --sb-accent-line: #ddd6fe;
  --sb-high: #b91c1c;
  --sb-high-bg: #fef2f2;
  --sb-med: #b45309;
  --sb-med-bg: #fffbeb;
  --sb-low: #047857;
  --sb-low-bg: #ecfdf5;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--sb-bg);
  color: var(--sb-ink);
  font: 14px/1.6 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
main, .sb-page {
  max-width: 920px;
  margin: 0 auto;
  padding: 20px 22px 32px;
}
h1, h2, h3 {
  margin: 0 0 10px;
  line-height: 1.3;
  color: var(--sb-ink);
}
h1 { font-size: 20px; }
h2 { font-size: 16px; margin-top: 20px; }
h3 { font-size: 14.5px; }
p { margin: 0 0 10px; color: var(--sb-muted); }
code {
  font: 12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  background: #f5f5f4;
  padding: 1px 5px;
  border-radius: 4px;
}
a { color: var(--sb-accent); text-decoration: underline; }
.sb-card {
  background: var(--sb-surface);
  border: 1px solid var(--sb-line);
  border-radius: 10px;
  padding: 14px 16px;
  margin-bottom: 12px;
}
.sb-badge {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--sb-accent-soft);
  color: var(--sb-accent);
  border: 1px solid var(--sb-accent-line);
  margin-right: 6px;
}
.sb-badge--high { background: var(--sb-high-bg); color: var(--sb-high); border-color: #fecaca; }
.sb-badge--medium { background: var(--sb-med-bg); color: var(--sb-med); border-color: #fde68a; }
.sb-badge--low { background: var(--sb-low-bg); color: var(--sb-low); border-color: #a7f3d0; }
.sb-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 7px;
  border: 1px solid var(--sb-accent);
  background: var(--sb-accent);
  color: #ffffff;
  font: 600 12.5px/1.2 system-ui, sans-serif;
  cursor: pointer;
}
.sb-btn:hover { opacity: 0.92; }
.sb-btn--ghost {
  background: var(--sb-surface);
  color: var(--sb-accent);
}
.phytory-mermaid-rendered {
  margin: 12px 0;
  padding: 12px;
  background: var(--sb-surface);
  border: 1px solid var(--sb-line);
  border-radius: 10px;
  overflow-x: auto;
}
.phytory-mermaid-svg {
  display: block;
  max-width: 100%;
  height: auto;
}
`

function buildSandboxBridgeInlineScript({ bridgeNonce, reportId, mode }) {
  return `(function () {
  var CHANNEL = ${JSON.stringify(OFFLINE_SANDBOX_CHANNEL)};
  var NONCE = ${JSON.stringify(bridgeNonce)};
  var EXT_EVENT = ${JSON.stringify(OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT)};
  var DEFAULT_REPORT_ID = ${JSON.stringify(reportId || '')};
  var SANDBOX_MODE = ${JSON.stringify(mode || 'audit')};

  function postToHost(payload) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, '*');
    }
  }

  window.phytorySandbox = {
    channel: CHANNEL,
    mode: SANDBOX_MODE,
    selectCandidate: function (candidate) {
      if (!candidate || typeof candidate !== 'object') return;
      postToHost({
        channel: CHANNEL,
        type: 'audit:select-candidate',
        reportId: String(candidate.reportId || DEFAULT_REPORT_ID || ''),
        candidateId: String(candidate.candidateId || candidate.id || ''),
        title: String(candidate.title || ''),
        summary: candidate.summary ? String(candidate.summary) : undefined,
        severity: candidate.severity || 'medium',
        domain: candidate.domain || 'code',
        files: Array.isArray(candidate.files) ? candidate.files : [],
        vocabularyTags: Array.isArray(candidate.vocabularyTags) ? candidate.vocabularyTags : []
      });
    },
    navigateLocal: function (input) {
      if (!input || typeof input !== 'object') return;
      postToHost({
        channel: CHANNEL,
        type: 'teach:navigate-local',
        trackSlug: String(input.trackSlug || ''),
        targetPath: String(input.targetPath || ''),
        anchor: input.anchor ? String(input.anchor) : undefined
      });
    },
    submitQuizSummary: function (input) {
      if (!input || typeof input !== 'object') return;
      postToHost({
        channel: CHANNEL,
        type: 'teach:submit-quiz-summary',
        trackSlug: String(input.trackSlug || ''),
        lessonId: String(input.lessonId || ''),
        score: Number(input.score),
        total: Number(input.total),
        masteredTerms: Array.isArray(input.masteredTerms) ? input.masteredTerms : [],
        missedTopics: Array.isArray(input.missedTopics) ? input.missedTopics : [],
        completedAt: input.completedAt ? String(input.completedAt) : new Date().toISOString()
      });
    }
  };

  // Intercept external link clicks inside sandboxed iframe and ask host for confirmation before OS browser open.
  document.addEventListener('click', function (event) {
    var target = event.target;
    while (target && target !== document && target.tagName !== 'A') {
      target = target.parentElement;
    }
    if (!target || target.tagName !== 'A') return;
    var href = target.getAttribute('href') || '';
    if (/^https?:\\/\\//i.test(href)) {
      event.preventDefault();
      event.stopPropagation();
      postToHost({
        channel: CHANNEL,
        type: EXT_EVENT,
        nonce: NONCE,
        url: href,
        label: (target.textContent || href).trim().slice(0, 200)
      });
    } else if (/^(?:javascript|data|vbscript|file):/i.test(href)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
})();`
}

async function resolveSafeAssetUnderRoot(rawRef, assetsRootReal) {
  const match = /^(?:\.\.?\/)assets\/(.+)$/.exec(String(rawRef ?? '').trim())
  if (!match) return null
  const subpath = match[1]
  if (!subpath || subpath.includes('..') || subpath.includes('\\') || subpath.includes('\0')) return null
  const assetsDirReal = await realpath(resolve(assetsRootReal, 'assets')).catch(() => null)
  if (!assetsDirReal) return null
  const relAssetsDir = relative(assetsRootReal, assetsDirReal)
  if (relAssetsDir.startsWith('..') || isAbsolute(relAssetsDir)) return null

  const candidatePath = resolve(assetsDirReal, subpath)
  const relFromAssets = relative(assetsDirReal, candidatePath)
  if (!relFromAssets || relFromAssets.startsWith('..') || isAbsolute(relFromAssets)) return null

  try {
    const lst = await lstat(candidatePath)
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_LOCAL_ASSET_BYTES) return null
    const realAsset = await realpath(candidatePath)
    const relReal = relative(assetsDirReal, realAsset)
    if (!relReal || relReal.startsWith('..') || isAbsolute(relReal)) return null
    return { realAsset, relAsset: `assets/${relReal.replace(/\\/g, '/')}` }
  } catch {
    return null
  }
}

async function inlineSafeRelativeAssets(html, assetsRoot, workspaceRoot) {
  if (!assetsRoot || !workspaceRoot) {
    return { html, inlinedAssetCount: 0 }
  }
  const workspaceReal = await realpath(resolve(workspaceRoot)).catch(() => null)
  const assetsRootReal = await realpath(resolve(assetsRoot)).catch(() => null)
  if (!workspaceReal || !assetsRootReal) {
    return { html, inlinedAssetCount: 0 }
  }
  const relRoot = relative(workspaceReal, assetsRootReal)
  if (relRoot.startsWith('..') || isAbsolute(relRoot)) {
    return { html, inlinedAssetCount: 0 }
  }

  let inlinedAssetCount = 0
  let nextHtml = html

  // 1. Inline local `./assets/*` and `../assets/*` images as data URIs
  const imgMatches = [...nextHtml.matchAll(/(<img\b[^>]*\bsrc\s*=\s*)(["'])((?:\.\.?\/)assets\/[^"']+)\2/gi)]
  for (const match of imgMatches) {
    const [full, prefix, quote, relRef] = match
    const safe = await resolveSafeAssetUnderRoot(relRef, assetsRootReal)
    if (!safe) continue
    const mime = INLINE_ASSET_MIME[extname(safe.realAsset).toLowerCase()]
    if (!mime) continue
    try {
      const buf = await readFile(safe.realAsset)
      const dataUri = `data:${mime};base64,${buf.toString('base64')}`
      nextHtml = nextHtml.replace(full, `${prefix}${quote}${dataUri}${quote}`)
      inlinedAssetCount += 1
    } catch {
      // Fail closed: leave un-inlined and blocked by CSP
    }
  }

  // 2. Inline local `./assets/*.css` and `../assets/*.css` stylesheets into `<style>`
  const cssMatches = [...nextHtml.matchAll(/<link\b[^>]*\brel\s*=\s*["']?stylesheet["']?[^>]*\bhref\s*=\s*(["'])((?:\.\.?\/)assets\/[^"']+\.css)\1[^>]*\/?>/gi)]
  for (const match of cssMatches) {
    const [full, , relRef] = match
    const safe = await resolveSafeAssetUnderRoot(relRef, assetsRootReal)
    if (!safe || extname(safe.realAsset).toLowerCase() !== '.css') continue
    try {
      const css = (await readFile(safe.realAsset, 'utf8')).replace(/<\/style/gi, '<\\/style')
      nextHtml = nextHtml.replace(full, `<style data-phytory-inlined-asset="${safe.relAsset}">\n${css}\n</style>`)
      inlinedAssetCount += 1
    } catch {
      // Fail closed
    }
  }

  // 3. Inline local `./assets/*.js` and `../assets/*.js` scripts into `<script>`
  const jsMatches = [...nextHtml.matchAll(/<script\b[^>]*\bsrc\s*=\s*(["'])((?:\.\.?\/)assets\/[^"']+\.js)\1[^>]*>\s*<\/script>/gi)]
  for (const match of jsMatches) {
    const [full, , relRef] = match
    const safe = await resolveSafeAssetUnderRoot(relRef, assetsRootReal)
    if (!safe || extname(safe.realAsset).toLowerCase() !== '.js') continue
    try {
      const js = (await readFile(safe.realAsset, 'utf8')).replace(/<\/script/gi, '<\\/script')
      nextHtml = nextHtml.replace(full, `<script data-phytory-inlined-asset="${safe.relAsset}">\n${js}\n</script>`)
      inlinedAssetCount += 1
    } catch {
      // Fail closed
    }
  }

  return { html: nextHtml, inlinedAssetCount }
}

/**
 * Assemble a self-contained offline HTML document ready for `<iframe sandbox="allow-scripts">`.
 * Strips remote CDN tags, injects strict CSP, base CSS, MIT offline Mermaid runtime,
 * and nonce-bound host bridge script.
 */
export async function assembleOfflineSandboxHtml({
  rawHtml,
  mode = 'audit',
  reportId = '',
  bridgeNonce,
  assetsRoot,
  workspaceRoot,
  title = 'Phytory 离线沙箱预览',
}) {
  const nonce = typeof bridgeNonce === 'string' && bridgeNonce.length >= 16
    ? bridgeNonce
    : randomBytes(16).toString('hex')

  const stripped = stripExternalCdnTags(typeof rawHtml === 'string' ? rawHtml : '')
  const assetResult = await inlineSafeRelativeAssets(stripped.html, assetsRoot, workspaceRoot)
  let doc = assetResult.html.trim()

  if (!doc) {
    doc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>${title}</title></head><body><main><p>暂无可预览的离线内容。</p></main></body></html>`
  } else if (!/<html\b/i.test(doc)) {
    doc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>${title}</title></head><body>${doc}</body></html>`
  }

  // Strip any existing CSP meta tags so host CSP always wins cleanly
  doc = doc.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '')

  const headInjection = [
    `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_SANDBOX_CSP}" />`,
    `<style data-phytory-sandbox-base-css="">${OFFLINE_SANDBOX_BASE_CSS}</style>`,
    `<script data-phytory-sandbox-bridge="">${buildSandboxBridgeInlineScript({ bridgeNonce: nonce, reportId, mode })}</script>`,
  ].join('\n')

  const bodyEndInjection = `<script data-phytory-offline-mermaid="">${buildOfflineMermaidInlineScript()}</script>`

  if (/<head\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head\b[^>]*>/i, (match) => `${match}\n${headInjection}`)
  } else {
    doc = doc.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head><meta charset="utf-8" />\n${headInjection}</head>`)
  }

  if (/<\/body>/i.test(doc)) {
    doc = doc.replace(/<\/body>/i, `${bodyEndInjection}\n</body>`)
  } else {
    doc = `${doc}\n${bodyEndInjection}`
  }

  return {
    ok: true,
    html: doc,
    csp: OFFLINE_SANDBOX_CSP,
    bridgeNonce: nonce,
    strippedCdnCount: stripped.strippedCount,
    inlinedAssetCount: assetResult.inlinedAssetCount,
  }
}

function openExternalUrlWithSystem(targetUrl) {
  if (process.env.PHYTORY_DISABLE_SYSTEM_OPEN === '1') {
    return Promise.resolve({ opened: false })
  }
  return new Promise((resolveOpen) => {
    const cmd = process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open'
    const args = process.platform === 'win32'
      ? ['/c', 'start', '', targetUrl]
      : [targetUrl]
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
      child.once('error', () => resolveOpen({ opened: false }))
      child.unref()
      resolveOpen({ opened: true })
    } catch {
      resolveOpen({ opened: false })
    }
  })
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

function isAllowedSandboxHtmlPath(relativePath) {
  const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized.toLowerCase().endsWith('.html')) return false
  return ALLOWED_SANDBOX_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

export function createPhytoryOfflineSandboxHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/sandbox`
  const trusted = trustedHostSet(config.trustedHosts)
  const openExternal = typeof config.openExternal === 'function'
    ? config.openExternal
    : openExternalUrlWithSystem

  const handler = async function handlePhytoryOfflineSandbox(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      if (req.method === 'POST' && subpath === '/assemble') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        if (!isAllowedSandboxHtmlPath(body.relativePath)) {
          fail(403, '只允许装配 .phytory/runtime/audits/、.phytory/artifacts/audits/ 或 .phytory/artifacts/learning/ 下的 HTML 文件')
        }
        const resolved = await resolveSafeWorkspaceFile(workspace.path, body.relativePath)
        if (!isAllowedSandboxHtmlPath(resolved.relativePath)) {
          fail(403, '只允许装配 .phytory/runtime/audits/、.phytory/artifacts/audits/ 或 .phytory/artifacts/learning/ 下的 HTML 文件')
        }
        const rawHtml = await readFile(resolved.targetPath, 'utf8')
        const learningTrackMatch = /^\.phytory\/artifacts\/learning\/([^/]+)\//.exec(resolved.relativePath)
        const effectiveAssetsRoot = learningTrackMatch
          ? resolve(resolved.workspaceReal, '.phytory', 'artifacts', 'learning', learningTrackMatch[1])
          : dirname(resolved.targetPath)
        const assembled = await assembleOfflineSandboxHtml({
          rawHtml,
          mode: body.mode === 'teach' ? 'teach' : 'audit',
          reportId: typeof body.reportId === 'string' ? body.reportId : resolved.relativePath,
          workspaceRoot: resolved.workspaceReal,
          assetsRoot: effectiveAssetsRoot,
          title: typeof body.title === 'string' ? body.title : undefined,
        })
        return send(res, 200, {
          ...assembled,
          workspaceId,
          relativePath: resolved.relativePath,
        })
      }

      if (req.method === 'POST' && subpath === '/open-external') {
        const body = await readJsonBody(req)
        if (body.confirmed !== true) {
          fail(400, '打开外部链接前必须先经过用户确认（confirmed: true）')
        }
        const checked = validateExternalLinkUrl(body.url)
        if (!checked.ok) {
          fail(400, checked.error)
        }
        const openResult = await openExternal(checked.url)
        return send(res, 200, {
          ok: true,
          url: checked.url,
          opened: openResult?.opened !== false,
        })
      }

      fail(404, '未找到对应的离线沙箱接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: '离线 HTML 沙箱服务处理失败' })
    }
  }

  return { handler, prefix }
}

export function registerPhytoryOfflineSandbox(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  const { handler, prefix } = createPhytoryOfflineSandboxHandler(ctx, config)
  const mount = () => {
    if (!webServer || typeof webServer.register !== 'function') return () => {}
    return webServer.register({ kind: 'prefix', path: prefix, handler })
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory offline html sandbox bridge')
  }
  return mount()
}

export { OFFLINE_SANDBOX_API_BASE }
