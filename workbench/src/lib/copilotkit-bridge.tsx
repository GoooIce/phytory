/**
 * CopilotKit Generative UI rendering bridge for the Phytory workbench.
 *
 * Boundary (ADR 0035):
 * - DeepSeek Harness (dsh) remains the sole owner of the Agent loop, model calls,
 *   tool execution, and scientific answer validation.
 * - CopilotKit (`@copilotkit/react-core/v2/context`) serves strictly as the
 *   frontend Generative UI context and validated React component rendering layer
 *   replacing `@a2ui/react` and `@a2ui/web_core`. No external runtimeUrl or
 *   direct model provider request is ever configured here.
 */

import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  CopilotKitContext,
  CopilotKitCoreReact,
  EMPTY_SET,
  type CopilotKitContextValue,
} from '@copilotkit/react-core/v2/context';
import type { z } from 'zod';
import type {
  SurfaceComponentApi,
  SurfaceComponentNode,
  SurfaceDataModel,
  SurfaceModel,
} from './research-preview-surface.ts';

export interface CopilotComponentContext {
  surfaceId: string;
  componentModel: SurfaceComponentNode;
  dataModel: SurfaceDataModel;
}

export interface CopilotComponentRenderArgs {
  context: CopilotComponentContext;
  buildChild: (id: string) => ReactNode;
}

export interface CopilotCatalogComponent extends SurfaceComponentApi {
  render: (args: CopilotComponentRenderArgs) => ReactNode;
}

export function createCopilotCatalogComponent(
  spec: { name: string; schema: z.ZodTypeAny },
  render: (args: CopilotComponentRenderArgs) => ReactNode,
): CopilotCatalogComponent {
  return {
    name: spec.name,
    schema: spec.schema,
    render,
  };
}

/** Reactive read hook bound to a validated SurfaceDataModel pointer path. */
export function useSurfaceValue<T = unknown>(dataModel: SurfaceDataModel, path: string): T | undefined {
  useSyncExternalStore(
    (onStoreChange) => dataModel.subscribe(onStoreChange),
    () => dataModel.version,
    () => dataModel.version,
  );
  return dataModel.get<T>(path);
}

/**
 * Root CopilotKit provider for the workbench.
 * Runs completely headless/local (no runtimeUrl) so dsh stays the single runtime.
 */
export function WorkbenchCopilotProvider({ children }: { children: ReactNode }) {
  const value = useMemo<CopilotKitContextValue>(() => ({
    copilotkit: new CopilotKitCoreReact({
      renderToolCalls: [],
      renderActivityMessages: [],
      renderCustomMessages: [],
    }),
    showIntelligenceIndicator: false,
    executingToolCallIds: EMPTY_SET,
  }), []);

  return (
    <CopilotKitContext.Provider value={value}>
      {children}
    </CopilotKitContext.Provider>
  );
}

/** Renders a validated scientific SurfaceModel through registered React components. */
export function CopilotSurface({ surface }: { surface: SurfaceModel<CopilotCatalogComponent> }) {
  useSyncExternalStore(
    (onStoreChange) => surface.dataModel.subscribe(onStoreChange),
    () => surface.dataModel.version,
    () => surface.dataModel.version,
  );

  const visited = new Set<string>();
  const buildChild = (id: string): ReactNode => {
    if (visited.has(id)) return null;
    const node = surface.components.get(id);
    if (!node) return null;
    const impl = surface.catalog.get(node.component);
    if (!impl) return null;
    visited.add(id);
    try {
      return impl.render({
        context: {
          surfaceId: surface.id,
          componentModel: node,
          dataModel: surface.dataModel,
        },
        buildChild,
      });
    } finally {
      visited.delete(id);
    }
  };

  return <>{buildChild('root')}</>;
}
