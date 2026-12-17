export type {
  BlockCatalog,
  BlockRenderArgs,
  BlockSpec,
  EvaluatedSurfaceNode,
  GenerativeContainerSurface,
  GenerativeSurfaceSource,
  PhytoryUiStateBinding,
  PhytoryUiWorkspaceDataBinding,
  SurfaceEnv,
  SurfaceEvaluation,
  SurfaceIntent,
} from './types.ts';

export {
  canonicalWorkspaceDataBindingKey,
  clearWorkspaceDataSliceCache,
  workspaceDataBindingSchema,
} from './workspace-data.tsx';

export {
  VIEWPORT3D_ALLOWED_EXTENSIONS,
  buildConfinedWorkspaceAssetUrl,
  createWebglViewportBudget,
  defaultWebglViewportBudget,
  validateConfinedWorkspaceMediaPath,
  viewport3dPropsSchema,
  type WebglViewportBudget,
} from './Viewport3DBlock.tsx';

export {
  MEDIACOMPARE_ALLOWED_EXTENSIONS,
  mediaComparePropsSchema,
} from './MediaCompareBlock.tsx';

export {
  specChartPropsSchema,
  vegaLiteSubsetSpecSchema,
} from './SpecChartBlock.tsx';

export {
  applyLocalStateIntent,
  createBlockCatalog,
  defineBlockSpec,
  evaluateSurface,
} from './evaluator.ts';

export {
  DEFAULT_EXPLORATION_CATALOG,
  GenerativeSurface,
  clampSliderValue,
  createExplorationCatalog,
  nextDataTableSortState,
  transformDataTableRows,
  type DataTableOptions,
  type DataTableSortState,
  type GenerativeSurfaceProps,
  type TransformedDataTableRow,
} from './GenerativeSurface.tsx';

export {
  extractMarkdownGenerativePreviews,
  extractPhytoryArtifactPreviewSummary,
  extractPhytoryUiPreviewSummary,
  stripGenerativeFencesForLineCount,
  type GenerativeBlockPreviewSummary,
  type GenerativePreviewKpi,
  type GenerativePreviewStateItem,
  type GenerativePreviewTone,
} from './preview-summary.ts';
