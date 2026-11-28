export type CanvasViewSource = { type: 'node'; node_id: string }
  | { type: 'publication' | 'prediction'; call_id: string }
  | { type: 'verification' | 'request' };
export type CanvasViewPreset = 'ResearchScope' | 'ResearchProgress' | 'EvidenceLocator' | 'ResearchFigure' | 'ResearchQuestions'
  | 'EvidenceSpecimen' | 'InvestigationPreview';
export type CanvasViewAction = 'source' | 'select_pair' | 'quote' | 'draft_verification';
export type CanvasViewComponent = { id: string; actions?: CanvasViewAction[] } & (
  | { kind: 'criterion' | 'quote' | 'reading' | 'answer' | 'source' | 'figure'; source: CanvasViewSource }
  | { kind: 'status'; source?: CanvasViewSource }
  | { kind: 'preset'; source: CanvasViewSource; preset?: CanvasViewPreset }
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
