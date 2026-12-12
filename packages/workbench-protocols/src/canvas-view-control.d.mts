export type CanvasViewSource = { type: 'node'; node_id: string }
  | { type: 'inline' }
  | { type: 'publication' | 'prediction'; call_id: string }
  | { type: 'verification' | 'request' };
export type CanvasViewPreset = 'ResearchScope' | 'ResearchProgress' | 'EvidenceLocator' | 'ResearchFigure' | 'ResearchQuestions'
  | 'EvidenceSpecimen' | 'InvestigationPreview';
export type CanvasViewAction = 'source' | 'select_pair' | 'quote' | 'draft_verification';
export type ComposedViewBlockKind =
  | 'summary'
  | 'table'
  | 'chart'
  | 'checklist'
  | 'source'
  | 'delivery_brief'
  | 'kpi_strip'
  | 'ranked_candidates'
  | 'variable_dictionary'
  | 'generative_layout'
  | 'extension';
export const COMPOSED_VIEW_BLOCK_KINDS: readonly ComposedViewBlockKind[];
export type CanvasViewComponent = { id: string; actions?: CanvasViewAction[]; title?: string; markdown?: string; payload?: unknown } & (
  | { kind: 'criterion' | 'quote' | 'reading' | 'answer' | 'source' | 'figure'; source: CanvasViewSource }
  | { kind: 'status'; source?: CanvasViewSource }
  | { kind: 'preset'; source: CanvasViewSource; preset?: CanvasViewPreset }
  | { kind: 'summary' | 'table' | 'chart' | 'checklist' | 'source' | 'delivery_brief' | 'kpi_strip' | 'ranked_candidates' | 'variable_dictionary' | 'generative_layout'; source?: CanvasViewSource }
  | { kind: 'extension'; source?: CanvasViewSource; extension_type: string }
);
export interface CanvasViewDeclaration {
  view_id: string;
  layout: 'row' | 'column';
  components: CanvasViewComponent[];
}
export const CANVAS_VIEW_PRESETS: readonly CanvasViewPreset[];
export const CANVAS_VIEW_SCHEMA: object;
export function readCanvasViewDeclaration(value: unknown): CanvasViewDeclaration | null;
export type CanvasPredictionCondition = string;
export interface CanvasPrediction {
  prediction_id: string;
  text: string;
  target_condition: CanvasPredictionCondition;
  supersedes_call_id?: string;
}
export interface PredictionPolicyOptions {
  conditions?: readonly string[];
  readTools?: readonly string[];
  pairedTools?: readonly string[];
}
export interface PredictionPolicy {
  conditions: readonly string[];
  readTools: readonly string[];
  pairedTools: readonly string[];
  schema: object;
  readCanvasPrediction(value: unknown): CanvasPrediction | null;
  canvasPredictionReadsCondition(name: string, args: unknown, condition: string): boolean;
}
export const CANVAS_PREDICTION_SCHEMA: object;
export function createPredictionPolicy(options?: PredictionPolicyOptions): PredictionPolicy;
export function readCanvasPrediction(value: unknown, policy?: PredictionPolicy): CanvasPrediction | null;
export function canvasPredictionReadsCondition(
  name: string,
  args: unknown,
  condition: string,
  policy?: PredictionPolicy | readonly string[],
): boolean;
