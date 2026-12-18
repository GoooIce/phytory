/**
 * Unified host persistence & hydration module for `<workspace>/.phytory/views/<viewId>.json`
 * saved exploration views (ADR-0034 Clause 3 Route A `phytory-ui` & Route B `generative_artifact`, Ticket #257).
 *
 * Enforces all four host write guards across both tracks:
 *   1. Explicit confirmation (`confirmed: true`)
 *   2. `RESERVED_REPORT_SLUGS` (`stage` / `analysis-index` / `variable-dictionary`)
 *   3. Full-segment symlink-hardened `atomicWriteText`
 *   4. Host report cache invalidation (`invalidateReportCache`)
 */
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  GENERATIVE_ARTIFACT_REVISIONS_DIRNAME,
  buildReportStageCardFromArtifact,
  isSessionArtifactScopeId,
} from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs'
import {
  WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION,
  normalizeReportStageCard,
  validateViewSlug,
  validateWorkspaceSavedView,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import { inspectWorkspaceArtifactForSavedView } from './generative-artifacts.mjs'
import {
  failHostRoute as fail,
  isPlainObject,
  resolveWorkspace,
  validateWorkspaceId,
} from './host-utils.mjs'
import { atomicWriteText } from './phytory-store.mjs'

export const RESERVED_REPORT_SLUGS = new Set([
  'stage',
  'analysis-index',
  'variable-dictionary',
])

const DEFAULT_MAX_VIEWS = 50
const DEFAULT_MAX_VIEW_FILE_BYTES = 128 * 1024

function isArtifactSavedViewCandidate(rawView) {
  if (!isPlainObject(rawView)) return false
  const cleanKind = typeof rawView.kind === 'string' ? rawView.kind.trim() : ''
  if (cleanKind === 'generative_artifact' || cleanKind === 'generative-artifact') {
    return true
  }
  if (cleanKind === 'declarative') {
    return false
  }
  return (
    rawView.artifactId !== undefined
    || rawView.schemaVersion === WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION
    || rawView.schema_version === WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION
  )
}

/**
 * Load and validate workspace `.phytory/views/*.json` saved generative exploration views
 * strictly read-only.
 */
export async function loadWorkspaceSavedViews(
  workspacePath,
  {
    maxViews = DEFAULT_MAX_VIEWS,
    maxFileBytes = DEFAULT_MAX_VIEW_FILE_BYTES,
  } = {},
) {
  const views = []
  const warnings = []
  const wsReal = await realpath(workspacePath).catch(() => null)
  if (!wsReal) return { views, warnings }

  const phytoryDir = join(wsReal, '.phytory')
  const phytoryLst = await lstat(phytoryDir).catch(() => null)
  if (!phytoryLst || phytoryLst.isSymbolicLink() || !phytoryLst.isDirectory()) {
    return { views, warnings }
  }

  const viewsDir = join(phytoryDir, 'views')
  const viewsLst = await lstat(viewsDir).catch(() => null)
  if (!viewsLst || viewsLst.isSymbolicLink() || !viewsLst.isDirectory()) {
    return { views, warnings }
  }

  const entries = await readdir(viewsDir, { withFileTypes: true }).catch(() => [])
  const jsonFiles = entries
    .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort()
    .slice(0, maxViews)

  const seenIds = new Set()
  for (const fileName of jsonFiles) {
    const absPath = join(viewsDir, fileName)
    const relPath = `.phytory/views/${fileName}`
    const st = await lstat(absPath).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > maxFileBytes) {
      warnings.push(`跳过无效或过大的工作区视图配置：${relPath}`)
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(await readFile(absPath, 'utf8'))
    } catch {
      warnings.push(`工作区视图 JSON 解析失败：${relPath}`)
      continue
    }
    const slugFallback = fileName.slice(0, -'.json'.length)
    const candidate = isPlainObject(parsed) && !parsed.viewId && !parsed.id
      ? { ...parsed, viewId: slugFallback }
      : parsed
    const check = validateWorkspaceSavedView(candidate)
    if (!check.ok) {
      warnings.push(`工作区视图未通过校验（${relPath}）：${check.error}`)
      continue
    }
    if (seenIds.has(check.view.viewId)) {
      warnings.push(`重复的工作区视图 ID（${relPath}）：${check.view.viewId}`)
      continue
    }
    seenIds.add(check.view.viewId)
    views.push({
      ...check.view,
      viewPath: relPath,
      fingerprint: `${Math.trunc(st.mtimeMs)}:${st.size}`,
    })
  }

  return { views, warnings }
}

/**
 * Verify that every path segment from `baseDir` down to the target leaf exists without
 * traversing any symbolic link (intermediate segments must be non-symlink directories;
 * the leaf must be a non-symlink regular file).
 */
async function hasConfinedNonSymlinkFilePath(baseDir, segments) {
  if (!Array.isArray(segments) || segments.length === 0) return false
  let current = baseDir
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (typeof seg !== 'string' || seg === '' || seg === '.' || seg === '..' || seg.includes('\\')) {
      return false
    }
    current = join(current, seg)
    const st = await lstat(current).catch(() => null)
    if (!st || st.isSymbolicLink()) return false
    const isLeaf = i === segments.length - 1
    if (isLeaf) {
      if (!st.isFile()) return false
    } else if (!st.isDirectory()) {
      return false
    }
  }
  return true
}

/**
 * Hydrate a validated `.phytory/views/<viewId>.json` definition into its canonical `ReportStageCard`
 * using the shared `@phytory/workbench-protocols` builders.
 */
export async function hydrateSavedViewStageCard({
  savedView,
  workspacePath,
  workspaceId,
}) {
  if (savedView.kind === 'generative_artifact' && savedView.artifactId) {
    const entry = savedView.entry || 'index.html'
    let status = 'ready'
    let statusReason
    let diskRevision = null

    const entrySegments = entry.split('/').filter(Boolean)
    const entryOk = await hasConfinedNonSymlinkFilePath(workspacePath, [
      '.phytory',
      'artifacts',
      savedView.artifactId,
      ...entrySegments,
    ])
    if (!entryOk) {
      status = 'unavailable'
      statusReason = `微应用入口文件不可用：${savedView.artifactPath || `.phytory/artifacts/${savedView.artifactId}/${entry}`}`
    } else {
      const artifactDir = join(workspacePath, '.phytory', 'artifacts', savedView.artifactId)
      const manifestOk = await hasConfinedNonSymlinkFilePath(artifactDir, [
        GENERATIVE_ARTIFACT_REVISIONS_DIRNAME,
        'manifest.json',
      ])
      if (manifestOk) {
        const manifestPath = join(artifactDir, GENERATIVE_ARTIFACT_REVISIONS_DIRNAME, 'manifest.json')
        try {
          const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
          if (
            typeof manifest?.currentRevision === 'number'
            && Number.isInteger(manifest.currentRevision)
            && manifest.currentRevision >= 1
          ) {
            diskRevision = manifest.currentRevision
          }
        } catch {
          /* ignore malformed manifest on read-only list */
        }
      }
    }

    const revision = diskRevision ?? savedView.savedRevision ?? 1
    return buildReportStageCardFromArtifact({
      scopeId: workspaceId,
      artifactId: savedView.artifactId,
      viewId: savedView.viewId,
      id: savedView.viewId,
      title: savedView.title,
      subtitle: savedView.subtitle,
      description: savedView.description,
      badge: savedView.badge || '生成式微应用',
      source: 'workspace_view',
      span: savedView.span || 'full',
      stageViewId: savedView.stageViewId,
      entry,
      artifactPath: savedView.artifactPath || `.phytory/artifacts/${savedView.artifactId}/${entry}`,
      revision,
      status,
      statusReason,
      stale: false,
      fingerprint: savedView.fingerprint || `generative-artifact:${workspaceId}:${savedView.artifactId}:rev-${revision}`,
      viewPath: savedView.viewPath,
      savedRevision: savedView.savedRevision,
      savedHash: savedView.savedHash,
      savedAt: savedView.savedAt,
      provenance: savedView.provenance,
    })
  }

  return normalizeReportStageCard({
    id: savedView.viewId,
    viewId: savedView.viewId,
    kind: 'saved_view',
    title: savedView.title,
    ...(savedView.subtitle ? { subtitle: savedView.subtitle } : {}),
    ...(savedView.description ? { description: savedView.description } : {}),
    badge: savedView.badge || '已保存视图',
    source: 'workspace_view',
    ...(savedView.span ? { span: savedView.span } : {}),
    ...(savedView.stageViewId ? { stageViewId: savedView.stageViewId } : {}),
    status: 'ready',
    stale: false,
    ...(savedView.fingerprint ? { fingerprint: savedView.fingerprint } : {}),
    ...(savedView.blocks ? { blocks: savedView.blocks } : {}),
    ...(savedView.chart ? { chart: savedView.chart } : {}),
    ...(savedView.table ? { table: savedView.table } : {}),
    ...(savedView.isolatedPanelUrl ? { isolatedPanelUrl: savedView.isolatedPanelUrl } : {}),
    provenance: {
      ...(savedView.provenance ?? {}),
      viewId: savedView.viewId,
      viewPath: savedView.viewPath,
      ...(savedView.savedAt ? { savedAt: savedView.savedAt } : {}),
    },
  })
}

/**
 * Guarded persistence entrypoint for `<workspace>/.phytory/views/<viewId>.json`
 * shared by both `phytory-ui` declarative views and `generative_artifact` micro-app views.
 */
export async function persistWorkspaceSavedView({
  ctx,
  workspaceId: rawWorkspaceId,
  viewId: rawViewId,
  slug: rawSlug,
  view: rawView,
  confirmed,
  sourceScopeId: rawSourceScopeId = null,
  generativeArtifactsService = null,
  invalidateReportCache = null,
  nowFn = () => Date.now(),
}) {
  if (confirmed !== true) {
    fail(400, 'explicit confirmation (confirmed: true) is required to save a workspace view')
  }

  if (typeof rawWorkspaceId === 'string' && isSessionArtifactScopeId(rawWorkspaceId.trim())) {
    fail(400, '未绑定本地工作区，无法持久化保存至 .phytory/views/')
  }

  const workspaceId = validateWorkspaceId(rawWorkspaceId, { message: 'invalid workspaceId' })
  const workspace = resolveWorkspace(ctx, workspaceId, {
    registryUnavailableMessage: 'workspace registry unavailable',
    notFoundMessage: 'workspace not found',
  })

  if (!isPlainObject(rawView)) {
    fail(400, 'view must be a JSON object')
  }

  const candidateSlugSource = rawViewId !== undefined && rawViewId !== null
    ? rawViewId
    : (rawSlug !== undefined && rawSlug !== null
        ? rawSlug
        : (rawView.viewId !== undefined ? rawView.viewId : rawView.id))
  const slugCheck = validateViewSlug(candidateSlugSource)
  if (!slugCheck.ok) {
    fail(400, slugCheck.error)
  }
  if (RESERVED_REPORT_SLUGS.has(slugCheck.slug.toLowerCase())) {
    fail(400, `viewId "${slugCheck.slug}" is reserved for workspace stage configuration`)
  }

  const nowIso = new Date(nowFn()).toISOString()
  let viewCandidate
  if (isArtifactSavedViewCandidate(rawView)) {
    const cleanSourceScope = typeof rawSourceScopeId === 'string' && rawSourceScopeId.trim()
      ? rawSourceScopeId.trim()
      : (typeof rawView.sourceScopeId === 'string' && rawView.sourceScopeId.trim()
          ? rawView.sourceScopeId.trim()
          : null)
    const { sourceScopeId: _ignoredSourceScope, ...cleanRawView } = rawView
    let inspectedArtifact
    if (
      cleanSourceScope
      && isSessionArtifactScopeId(cleanSourceScope)
      && generativeArtifactsService
      && typeof generativeArtifactsService.migrateSandboxArtifactToWorkspace === 'function'
    ) {
      const migrated = await generativeArtifactsService.migrateSandboxArtifactToWorkspace({
        sourceScopeId: cleanSourceScope,
        workspaceId,
        artifactId: cleanRawView.artifactId,
      })
      inspectedArtifact = migrated.artifact
    } else if (generativeArtifactsService && typeof generativeArtifactsService.inspectArtifact === 'function') {
      inspectedArtifact = (await generativeArtifactsService.inspectArtifact({
        workspaceId,
        artifactId: cleanRawView.artifactId,
        includeSource: false,
      })).artifact
    } else {
      inspectedArtifact = await inspectWorkspaceArtifactForSavedView({
        workspacePath: workspace.path,
        workspaceId,
        artifactId: cleanRawView.artifactId,
      })
    }
    const entryPath = cleanRawView.entry !== undefined && cleanRawView.entry !== null
      ? cleanRawView.entry
      : inspectedArtifact.entry
    viewCandidate = {
      ...cleanRawView,
      ...(cleanRawView.schemaVersion === undefined && cleanRawView.schema_version === undefined
        ? { schemaVersion: WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION }
        : {}),
      viewId: slugCheck.slug,
      id: slugCheck.slug,
      kind: cleanRawView.kind ?? 'generative_artifact',
      artifactId: inspectedArtifact.artifactId,
      title: cleanRawView.title !== undefined ? cleanRawView.title : inspectedArtifact.title,
      ...(cleanRawView.subtitle === undefined && inspectedArtifact.subtitle ? { subtitle: inspectedArtifact.subtitle } : {}),
      ...(cleanRawView.badge === undefined && inspectedArtifact.badge ? { badge: inspectedArtifact.badge } : {}),
      ...(cleanRawView.description === undefined && inspectedArtifact.description
        ? { description: inspectedArtifact.description }
        : {}),
      entry: entryPath,
      ...(cleanRawView.artifactPath === undefined && typeof entryPath === 'string'
        ? { artifactPath: `.phytory/artifacts/${inspectedArtifact.artifactId}/${entryPath}` }
        : {}),
      savedRevision: cleanRawView.savedRevision !== undefined ? cleanRawView.savedRevision : inspectedArtifact.revision,
      savedHash: cleanRawView.savedHash !== undefined ? cleanRawView.savedHash : inspectedArtifact.hash,
      savedAt: cleanRawView.savedAt ?? cleanRawView.updatedAt ?? nowIso,
    }
  } else {
    const { sourceScopeId: _ignoredSourceScope, ...cleanRawView } = rawView
    viewCandidate = {
      ...cleanRawView,
      viewId: slugCheck.slug,
      id: slugCheck.slug,
      savedAt: cleanRawView.savedAt ?? cleanRawView.updatedAt ?? nowIso,
    }
  }

  const viewCheck = validateWorkspaceSavedView(viewCandidate)
  if (!viewCheck.ok) {
    fail(400, viewCheck.error)
  }

  const toPersist = {
    ...viewCheck.view,
    savedAt: viewCheck.view.savedAt ?? nowIso,
    readOnly: true,
  }

  const relativeParts = ['.phytory', 'views', `${slugCheck.slug}.json`]
  await atomicWriteText(workspace.path, relativeParts, `${JSON.stringify(toPersist, null, 2)}\n`)
  if (typeof invalidateReportCache === 'function') {
    invalidateReportCache(workspaceId, viewCheck.view.viewId)
  }

  return {
    ok: true,
    workspaceId,
    viewId: slugCheck.slug,
    relativePath: relativeParts.join('/'),
    view: viewCheck.view,
  }
}
