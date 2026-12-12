/**
 * Controlled host `dsh` tool `emit_stage_action` (ADR-0016).
 *
 * Allows the Session Mode assistant to emit strictly read-only, validated
 * Workspace Report Stage actions (`focus_report`, `set_report_filters`,
 * `emit_composed_report`, `pin_report`, or registered `<packId>:<actionName>`
 * domain-pack actions). Never mutates files, databases, work items, or ledgers.
 */
import {
  BASE_STAGE_ACTIONS,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  validateStageAction,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  collectInlineDomainStageActions,
  resolveDomainPackHostRuntime,
} from './domain-pack-runtime.mjs'
import { safeService } from './host-utils.mjs'

export function buildStageActionTool({ getRegisteredPackActions } = {}) {
  const resolveRegisteredPackActions = () => {
    if (typeof getRegisteredPackActions === 'function') {
      return getRegisteredPackActions() ?? []
    }
    if (Array.isArray(getRegisteredPackActions) || getRegisteredPackActions instanceof Map) {
      return getRegisteredPackActions
    }
    return []
  }

  return {
    name: STAGE_ACTION_TOOL_NAME,
    description: [
      'Emit a strictly read-only declarative Workspace Report Stage action (`stage-action/1`)',
      `for Session Mode. Supports base actions (${BASE_STAGE_ACTIONS.join(', ')}) and`,
      'registered namespaced `<packId>:<actionName>` domain-pack actions.',
      'Only updates read-only stage view state or refreshes read-only reports;',
      'never writes files, databases, work items, or ledgers, and never emits raw HTML/JS.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: `Stage action name: one of ${BASE_STAGE_ACTIONS.join(', ')}, or a registered <packId>:<actionName>.`,
        },
        reportId: {
          type: 'string',
          description: 'Target report card ID (for focus_report, set_report_filters, pin_report, or pack actions).',
        },
        filters: {
          type: 'object',
          description: 'Filter key-value map for set_report_filters or set_shared_filters.',
          additionalProperties: true,
        },
        sharedFilters: {
          type: 'object',
          description: 'Workspace-level shared filter key-value map for set_shared_filters.',
          additionalProperties: true,
        },
        excludeSemanticMissing: {
          type: 'boolean',
          description: 'Toggle whether semantic missing codes are excluded from read-only aggregations (set_shared_filters).',
        },
        replace: {
          type: 'boolean',
          description: 'When true, replaces existing sharedFilters instead of merging (set_shared_filters).',
        },
        stageViewId: {
          type: 'string',
          description: 'Target workspace stage view ID for switch_stage_view.',
        },
        viewId: {
          type: 'string',
          description: 'Alias for stageViewId in switch_stage_view.',
        },
        entity: {
          type: ['object', 'null'],
          description: 'Focused entity object ({ key, value, label? }) or null to clear (focus_entity).',
          additionalProperties: true,
        },
        key: {
          type: 'string',
          description: 'Entity key shorthand for focus_entity.',
        },
        value: {
          type: ['string', 'number'],
          description: 'Entity value shorthand for focus_entity.',
        },
        label: {
          type: 'string',
          description: 'Optional display label shorthand for focus_entity.',
        },
        clear: {
          type: 'boolean',
          description: 'When true, clears the current focused entity (focus_entity).',
        },
        pinned: {
          type: 'boolean',
          description: 'Pin state for pin_report (defaults to true).',
        },
        report: {
          type: 'object',
          description: 'Structured composed report payload for emit_composed_report (title, blocks, chart, table, provenance).',
          additionalProperties: true,
        },
        id: { type: 'string', description: 'Optional report ID when emitting a composed report.' },
        title: { type: 'string', description: 'Title when emitting a composed report.' },
        badge: { type: 'string', description: 'Optional badge when emitting a composed report.' },
        subtitle: { type: 'string', description: 'Optional subtitle when emitting a composed report.' },
        blocks: {
          type: 'array',
          description: 'Controlled blocks (summary, table, chart, checklist, source, delivery_brief, kpi_strip, ranked_candidates, variable_dictionary, generative_layout, extension).',
          items: { type: 'object', additionalProperties: true },
        },
        chart: {
          type: 'object',
          description: 'Optional analysis-chart/1 Flint chart payload.',
          additionalProperties: true,
        },
        table: {
          type: 'object',
          description: 'Optional structured table payload ({ columns, rows }).',
          additionalProperties: true,
        },
        provenance: {
          type: 'object',
          description: 'Optional provenance metadata.',
          additionalProperties: true,
        },
        params: {
          type: 'object',
          description: 'Flat typed parameter object for a registered <packId>:<actionName> action.',
          additionalProperties: true,
        },
        reason: {
          type: 'string',
          description: 'Optional short explanation of why this read-only stage action was emitted.',
        },
        readOnly: {
          type: 'boolean',
          description: 'Must remain true; read-only invariant.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const registeredPackActions = resolveRegisteredPackActions()
      const check = validateStageAction(args, { registeredPackActions })
      if (!check.ok) {
        throw new Error(`Invalid stage action: ${check.error}`)
      }
      const { action: actionName, readOnly: _ignoredReadOnly, ...rest } = check.action
      return {
        schema_version: STAGE_ACTION_SCHEMA_VERSION,
        action: actionName,
        read_only: true,
        ...rest,
      }
    },
  }
}

export function registerStageActionTool(ctx, config = {}) {
  const tools = safeService(ctx, 'tools')
  if (!tools || typeof tools.register !== 'function') {
    return () => {}
  }
  const domainRuntime = resolveDomainPackHostRuntime({
    domainRuntime: config.domainRuntime,
    ctx,
  })
  const getRegisteredPackActions = typeof config.getRegisteredPackActions === 'function'
    ? config.getRegisteredPackActions
    : () => (domainRuntime
      ? domainRuntime.getStageActions(config.domainExtensions)
      : collectInlineDomainStageActions(config.domainExtensions))
  const def = buildStageActionTool({ getRegisteredPackActions })
  const mount = () => {
    const dispose = tools.register(def)
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench stage action tool')
  }
  return mount()
}
