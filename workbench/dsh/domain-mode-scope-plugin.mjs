/**
 * Scoped Cordis plugin mounted strictly inside a Domain Mode `agentPreset`
 * isolated scope (ADR-0017 / ADR-0018).
 *
 * Responsibilities inside the preset's isolated scope only (never root realm):
 *   1. Enforce ADR-0002 Human Ledger / Hypothesis Ledger isolation & Runtime Host
 *      Approval redline framing strictly BEFORE any optional `environmentNote`.
 *   2. Inject optional plain-text `domainMode.environmentNote` (`<= 2,000` chars)
 *      with `interpolate: false` so literal `{{...}}` text never throws and base
 *      constraints are never overridden.
 *   3. Mount the zero-copy read-only `domain-packs` SkillProvider for this domain
 *      mode at `rank: 600` (`BUNDLED_SKILL_RANK`), so workspace `.dsh/skills/`
 *      (rank 100) cleanly overrides pack skills while builtin presets stay isolated.
 *
 * NEVER calls `ctx.provide(...)` -> zero `leakedServices` risk.
 */
import { DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS } from '../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import { getSharedPackBindingsForPack } from './active-tasks-registry.mjs'
import {
  DOMAIN_PACK_SKILL_PROVIDER_NAME,
  DOMAIN_PACK_SKILL_RANK,
  createDomainPacksSkillProvider,
  getDomainModeEntryByPresetId,
  getRegisteredDomainMcpServersForPreset,
} from './domain-skill-registry.mjs'
import {
  createDomainPresetMcpCoordinator,
  registerDomainPackMcpPreExecuteGuard,
} from './domain-pack-mcp.mjs'
import {
  createDynamicSkillMountingService,
  getSharedDynamicSkillMountingService,
} from './dynamic-skill-mounting.mjs'
import { safeService } from './host-utils.mjs'

export const name = 'phytory-domain-mode-scope'
export const inject = ['systemPrompt', 'skills']

/**
 * Strictly after `MCP_SERVERS` (3100) and strictly before `DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER` (9500).
 */
export const DOMAIN_MODE_BASE_REDLINES_ORDER = 3200
/**
 * Strictly after `DELIVERABLE_FILE_REFERENCES` (9000) and base redlines (3200),
 * before `STRUCTURED_OUTPUT` (9900) and `DEPLOYMENT_PERSONA_SUFFIX` (10200).
 */
export const DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER = 9500

const BASE_REDLINES_TEXT = [
  'Phytory Base Hard Constraints (non-overridable in Domain Mode):',
  '- Human Ledger & Hypothesis Ledger Isolation (ADR-0002): never write, mutate, or forge human-authored records or hypothesis adjudication entries; treat all domain-pack external outputs as external / not_evidence unless explicitly verified through frozen workspace evidence.',
  '- Runtime Host Approval Boundary: never bypass, suppress, or circumvent host approval prompts or read-only dataset boundaries.',
  '- Any supplemental Domain Mode environment note below is strictly subordinate to these base constraints.',
].join('\n')

export function formatDomainEnvironmentNote(packName, environmentNote) {
  const safePack = typeof packName === 'string' && packName.trim() ? packName.trim() : 'Domain Pack'
  const trimmed = String(environmentNote).slice(0, DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS)
  return `[Domain Environment Note — ${safePack}]\n${trimmed}`
}

export function apply(ctx, config = {}) {
  const packId = typeof config.packId === 'string' && config.packId.trim() ? config.packId.trim() : 'domain-pack'
  const packName = typeof config.packName === 'string' && config.packName.trim() ? config.packName.trim() : packId
  const presetId = typeof config.presetId === 'string' && config.presetId.trim() ? config.presetId.trim() : null

  const systemPrompt = safeService(ctx, 'systemPrompt')
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    systemPrompt.section({
      name: `phytory:domain-mode:${packId}:base-redlines`,
      order: DOMAIN_MODE_BASE_REDLINES_ORDER,
      interpolate: false,
      text: BASE_REDLINES_TEXT,
    })

    if (
      typeof config.environmentNote === 'string' &&
      config.environmentNote.trim().length > 0 &&
      !config.environmentNote.includes('\0')
    ) {
      systemPrompt.section({
        name: `phytory:domain-mode:${packId}:environment-note`,
        order: DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER,
        interpolate: false,
        text: formatDomainEnvironmentNote(packName, config.environmentNote),
      })
    }
  }

  const skills = safeService(ctx, 'skills')
  if (skills && typeof skills.registerProvider === 'function' && presetId) {
    const entry = getDomainModeEntryByPresetId(presetId)
    const skillEntries = entry?.skills ?? (Array.isArray(config.skills) ? config.skills : [])
    if (skillEntries.length > 0) {
      const sidecarsSvc = safeService(ctx, 'phytorySidecars')
      const getBindingsForPack = (targetPackId) => {
        if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
          return sidecarsSvc.getBindings(targetPackId)
        }
        return getSharedPackBindingsForPack(targetPackId)
      }
      skills.registerProvider(() =>
        createDomainPacksSkillProvider({
          entries: skillEntries,
          getBindingsForPack,
          providerName: DOMAIN_PACK_SKILL_PROVIDER_NAME,
          rank: DOMAIN_PACK_SKILL_RANK,
        }),
      )
    }
  }

  // Scoped lazy MCP lifecycle & fail-closed pre-execute guard (ADR-0019):
  // Zero child processes spawned at boot; mounts inside this preset scope only
  // when an active agent enters `presetId` and reaps cleanly when idle.
  if (presetId && typeof ctx?.on === 'function') {
    const entry = getDomainModeEntryByPresetId(presetId)
    registerDomainPackMcpPreExecuteGuard(ctx, {
      presetId,
      getServers: () => getRegisteredDomainMcpServersForPreset(presetId),
      stateDir: typeof config.stateDir === 'string' ? config.stateDir : null,
    })
    createDomainPresetMcpCoordinator(ctx, {
      packId,
      presetId,
      packVersionDir: entry?.packVersionDir ?? null,
      dshNodeModulesDir: typeof config.dshNodeModulesDir === 'string' ? config.dshNodeModulesDir : null,
      nodeBin: typeof config.nodeBin === 'string' ? config.nodeBin : undefined,
      pythonBin: typeof config.pythonBin === 'string' ? config.pythonBin : null,
    })
  }

  // Per-turn dynamic `<skill_content>` injection strictly inside dynamic Domain Modes.
  // Prepended so `@deepseek-ai/dsh-tool-skill` resolves explicit `/name` inside `next()`,
  // allowing deduplication without touching user prompts or calling `ctx.skills.invalidate()`.
  if (
    presetId
    && config.skillMounting === 'dynamic'
    && config.enablePreStepMounting !== false
    && typeof ctx?.on === 'function'
  ) {
    let fallbackService = null
    const resolveService = () => {
      if (config.dynamicSkillMountingService) return config.dynamicSkillMountingService
      const shared = getSharedDynamicSkillMountingService()
      if (shared) return shared
      if (!fallbackService) {
        fallbackService = createDynamicSkillMountingService(ctx, config)
      }
      return fallbackService
    }

    ctx.on(
      'agent/pre-step',
      async (payload, next) => {
        const service = resolveService()
        const handler = service.createPreStepHandler({ presetId })
        return handler(payload, next)
      },
      { prepend: true },
    )
  }
}
