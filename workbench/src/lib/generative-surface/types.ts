import type { ReactNode } from 'react';
import type { z } from 'zod';
import type {
  PhytoryUiBlockDescriptor,
  PhytoryUiStateBinding,
  PhytoryUiSurfaceIntent,
  PhytoryUiWorkspaceDataBinding,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';
import type { WorkspaceDataSliceResult } from '../workspace-reports-client.ts';

export type SurfaceIntent =
  | PhytoryUiSurfaceIntent
  | { type: 'locate_source'; ref: string; kind: 'node' | 'evidence' | 'file' };

export type { PhytoryUiStateBinding, PhytoryUiWorkspaceDataBinding };

export type GenerativeContainerSurface =
  | 'chat'
  | 'stage'
  | 'canvas-card'
  | 'drawer'
  | 'fullscreen';

export interface SurfaceEnv<TContext = unknown> {
  readonly locale: WorkbenchLocale;
  readonly readOnly: boolean;
  readonly isStreaming: boolean;
  readonly workspaceId?: string | null;
  readonly containerSurface?: GenerativeContainerSurface;
  readonly workspaceDataSlices?: Readonly<Record<string, WorkspaceDataSliceResult>>;
  readonly loadWorkspaceDataSlice?: (
    binding: PhytoryUiWorkspaceDataBinding,
    workspaceId: string,
    signal?: AbortSignal,
  ) => Promise<WorkspaceDataSliceResult>;
  readonly canDispatchIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => boolean;
  readonly hostContext?: TContext;
}

export interface BlockRenderArgs<TProps, TContext = unknown> {
  readonly nodeId: string;
  readonly props: TProps;
  readonly env: SurfaceEnv<TContext>;
  readonly dispatch: (intent: SurfaceIntent) => void;
  readonly renderChildren: (childIds: readonly string[]) => ReactNode;
  readonly getNode: (id: string) => EvaluatedSurfaceNode | undefined;
}

export interface BlockSpec<TProps = Record<string, unknown>, TContext = unknown> {
  readonly name: string;
  readonly schema: z.ZodType<TProps>;
  readonly positionalArgs?: readonly string[];
  readonly minArgs?: number;
  readonly maxArgs?: number;
  readonly childArgIndices?: readonly number[];
  readonly stateVarArgIndices?: readonly number[];
  readonly actionArgIndices?: readonly number[];
  readonly promptDescription?: string;
  readonly provenanceLocked?: boolean;
  readonly render: (args: BlockRenderArgs<TProps, TContext>) => ReactNode;
}

export interface BlockCatalog<TContext = unknown> {
  readonly id: string;
  readonly specs: readonly BlockSpec<unknown, TContext>[];
  get(name: string): BlockSpec<unknown, TContext> | undefined;
  has(name: string): boolean;
  toProtocolSpecs(): readonly PhytoryUiBlockDescriptor[];
  toSystemPromptSlice(): string;
}

export interface StructuredBlockInput {
  readonly id: string;
  readonly blockName: string;
  readonly props: Record<string, unknown>;
  readonly children?: readonly string[];
}

export type GenerativeSurfaceSource =
  | {
      readonly kind: 'structured-blocks';
      readonly blocks: readonly StructuredBlockInput[];
      readonly rootIds?: readonly string[];
    }
  | {
      readonly kind: 'phytory-ui';
      readonly code: string;
      readonly isStreaming: boolean;
    };

export interface EvaluatedSurfaceNode {
  readonly id: string;
  readonly blockName: string;
  readonly props: unknown;
  readonly children: readonly string[];
}

export interface SurfaceEvaluation {
  readonly status: 'ready' | 'streaming' | 'failed';
  readonly adapter: 'structured-blocks' | 'phytory-ui';
  readonly securityRejected: boolean;
  readonly rootIds: readonly string[];
  readonly nodes: ReadonlyMap<string, EvaluatedSurfaceNode>;
  readonly unresolvedRefs: readonly string[];
  readonly initialState: Readonly<Record<string, unknown>>;
  readonly state: Readonly<Record<string, unknown>>;
  readonly diagnostics: readonly string[];
}
