/** Read-only /paper-draft academic gate verification (ADR-0006, Tier2-B). */
import { existsSync } from 'node:fs'
import { evaluatePaperDraftAcademicGate, validatePaperDraftDeliverables } from '../../packages/workbench-protocols/src/phytory-paper-draft-gate-contract.mjs'
import { createDualTransportHandlers } from './host-utils.mjs'
import { assertSafeWorkspacePath } from './phytory-store.mjs'
import { getOrCreatePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'

const PAPER_DRAFT_GATE_BASE_PATH = '/api/phytory/paper-draft-gate'

export async function verifyPaperDraftGateOnWorkspace(workspaceRoot, input = {}) {
  const rawSources = Array.isArray(input.upstreamSources) ? input.upstreamSources : []
  const verifiedSources = []

  for (const src of rawSources) {
    if (!src || typeof src !== 'object') continue
    if (src.kind === 'paper-audit' || (typeof src.path === 'string' && /^research\/paper-audits\/.+\.md$/i.test(src.path.trim()))) {
      const rel = String(src.path ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      const parts = rel.split('/').filter(Boolean)
      try {
        const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, parts)
        if (existsSync(targetPath)) {
          verifiedSources.push({ ...src, path: parts.join('/') })
        }
      } catch {
        // Non-existent or unsafe audit path does not count as authoritative evidence.
      }
      continue
    }
    verifiedSources.push(src)
  }

  const gate = evaluatePaperDraftAcademicGate({
    claimSensitive: input.claimSensitive !== false,
    upstreamSources: verifiedSources,
  })

  const deliverables = (typeof input.draftMarkdown === 'string' || typeof input.humanizedMarkdown === 'string')
    ? validatePaperDraftDeliverables({
        draftMarkdown: input.draftMarkdown ?? '',
        humanizedMarkdown: input.humanizedMarkdown ?? '',
      })
    : null

  return { gate, deliverables }
}

function buildPaperDraftGateTransportOptions(ctx, config = {}) {
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  const routes = [
    {
      path: '/',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'paper draft academic gate',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const result = await verifyPaperDraftGateOnWorkspace(workspacePath, body)
        return { workspaceId, ...result }
      },
    },
  ]
  return {
    hub,
    options: {
      basePath: PAPER_DRAFT_GATE_BASE_PATH,
      webServerKind: 'exact',
      webServerLabel: 'paper draft academic gate route',
      routes,
      mountPrefix: config.mountPrefix,
      trustedHosts: config.trustedHosts,
      allowBareSubpaths: false,
      notFoundMessage: '未知的学术门禁路由',
      onUnexpectedError: (error) => ({
        status: 500,
        body: { error: error instanceof Error ? error.message : '学术门禁复核失败' },
      }),
    },
  }
}

export function createPaperDraftGateHandler(ctx, config = {}) {
  const { options } = buildPaperDraftGateTransportOptions(ctx, config)
  const { nodeHandler, fetchHandler } = createDualTransportHandlers(options)
  nodeHandler.fetchHandler = fetchHandler
  return nodeHandler
}

export function registerPaperDraftGate(ctx, config = {}) {
  const { hub, options } = buildPaperDraftGateTransportOptions(ctx, config)
  const mounted = hub.mountRouteModule(options)
  return mounted.dispose
}
