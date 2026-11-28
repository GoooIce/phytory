import type { ReactNode } from 'react';
import type { MaterialPreviewProps } from './types.ts';

export type MaterialPreviewRenderer = (props: MaterialPreviewProps) => ReactNode;

const renderers = new Map<string, MaterialPreviewRenderer>();

export function registerMaterialPreviewRenderer(pluginId: string, renderer: MaterialPreviewRenderer): void {
  renderers.set(pluginId, renderer);
}

export function renderRegisteredMaterialPreview(pluginId: string, props: MaterialPreviewProps): ReactNode {
  const renderer = renderers.get(pluginId);
  return renderer ? renderer(props) : null;
}
