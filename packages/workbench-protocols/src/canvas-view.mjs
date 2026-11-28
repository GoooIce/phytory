/** Native canvas controls, mounted only in the workbench agent presets. */
import { CANVAS_VIEW_SCHEMA, readCanvasViewDeclaration } from './canvas-view-control.mjs'
import { buildNativeCanvasTool } from './canvas-native-control.mjs'
import { buildCanvasPredictionTool } from './canvas-prediction.mjs'

export function buildCanvasViewTool() {
  return buildNativeCanvasTool({
    name: 'declare_canvas_view',
    description: 'Declare ordered canvas display references for the current native request. Control only: no scientific text, values, figure_spec or action code. Does not authorize reads or finish the turn.',
    parameters: CANVAS_VIEW_SCHEMA,
    read: readCanvasViewDeclaration,
    protocol: 'canvas-view.v1',
    key: 'declaration',
  })
}

export const name = 'workbench-canvas-view'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  ctx.tools.register(buildCanvasViewTool())
  ctx.tools.register(buildCanvasPredictionTool({ policy: config?.predictionPolicy }))
}
