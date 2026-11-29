/**
 * Host dsh tool `emit_phytory_route` for the `/ask-phytory` pure router (Spec #33, Ticket #37).
 */
import {
  PHYTORY_ROUTE_SCHEMA_VERSION,
  PHYTORY_ROUTE_TOOL_NAME,
  ROUTE_ACTION_KINDS,
  ROUTE_POINTER_KINDS,
  ROUTE_WORK_ITEM_KINDS,
  validatePhytoryRoutePayload,
} from '../../packages/workbench-protocols/src/phytory-route-contract.mjs'
import { SKILL_ROLES } from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import { safeService } from './host-utils.mjs'

export function buildPhytoryRouteTool() {
  return {
    name: PHYTORY_ROUTE_TOOL_NAME,
    description: [
      'Emit a strictly validated `phytory-route/1` structured router action card for `/ask-phytory`.',
      'Returns 1 to 3 direct skill entries with context pointers and at most 1 disambiguation note.',
      'Never mutates work items or writes to append-only ledgers.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [PHYTORY_ROUTE_SCHEMA_VERSION] },
        summary: { type: 'string' },
        entries: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              skill: { type: 'string' },
              label: { type: 'string' },
              role: { type: 'string', enum: [...SKILL_ROLES] },
              actionKind: { type: 'string', enum: [...ROUTE_ACTION_KINDS] },
              workItemKind: { type: 'string', enum: [...ROUTE_WORK_ITEM_KINDS] },
              workItemId: { type: 'string' },
              suggestedTitle: { type: 'string' },
              prefillPrompt: { type: 'string' },
              contextPointers: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    ref: { type: 'string' },
                    kind: { type: 'string', enum: [...ROUTE_POINTER_KINDS] },
                  },
                  required: ['label', 'ref'],
                  additionalProperties: false,
                },
              },
              rationale: { type: 'string' },
            },
            required: ['skill', 'label', 'role', 'actionKind', 'prefillPrompt', 'contextPointers', 'rationale'],
            additionalProperties: false,
          },
        },
        disambiguation: {
          type: ['object', 'null'],
          properties: {
            comparedSkills: {
              type: 'array',
              minItems: 2,
              maxItems: 2,
              items: { type: 'string' },
            },
            note: { type: 'string' },
          },
          required: ['comparedSkills', 'note'],
          additionalProperties: false,
        },
      },
      required: ['schema_version', 'summary', 'entries'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      return validatePhytoryRoutePayload(args)
    },
  }
}

export function registerPhytoryRouterTool(ctx) {
  const tools = safeService(ctx, 'tools')
  if (!tools || typeof tools.register !== 'function') {
    return () => {}
  }
  const def = buildPhytoryRouteTool()
  const mount = () => {
    const dispose = tools.register(def)
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench phytory router tool')
  }
  return mount()
}
