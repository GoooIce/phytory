export type {
  BlockCatalog,
  BlockRenderArgs,
  BlockSpec,
  EvaluatedSurfaceNode,
  GenerativeSurfaceSource,
  PhytoryUiStateBinding,
  StructuredBlockInput,
  SurfaceEnv,
  SurfaceEvaluation,
  SurfaceIntent,
} from './types.ts';

export {
  applyLocalStateIntent,
  createBlockCatalog,
  defineBlockSpec,
  evaluateSurface,
} from './evaluator.ts';

export {
  DEFAULT_EXPLORATION_CATALOG,
  GenerativeSurface,
  createExplorationCatalog,
  type GenerativeSurfaceProps,
} from './GenerativeSurface.tsx';
