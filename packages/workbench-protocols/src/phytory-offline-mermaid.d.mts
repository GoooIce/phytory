export declare const OFFLINE_MERMAID_LICENSE: 'MIT';
export declare const OFFLINE_MERMAID_VERSION: string;

export interface OfflineMermaidRenderResult {
  ok: boolean;
  diagramType: 'flowchart' | 'sequence' | 'state' | 'class' | 'unknown';
  svg: string;
  error?: string;
}

export declare function renderMermaidToSvg(source: string): OfflineMermaidRenderResult;
export declare function buildOfflineMermaidInlineScript(): string;
