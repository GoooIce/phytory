import { useWorkbench } from '../store.ts';
import { openResearchCanvasSource, researchCanvasSourceReturns } from '../lib/research-canvas-examples.ts';

/** Both main and extra summary sources remain independently navigable. */
export function ResearchCanvasSourceReturns({ nodeId }: { nodeId: string }) {
  useWorkbench(state => state.nodes);
  const sources = researchCanvasSourceReturns(nodeId);
  if (!sources.length) return null;
  return <nav className="research-canvas-source-returns nodrag nopan" aria-label="汇总的来源问答"
    data-research-canvas-source-returns={nodeId} onClick={event => event.stopPropagation()}>
    {sources.map(source => <button key={source.nodeId} type="button" className="wb-toolbar-btn"
      data-research-canvas-source-return={source.nodeId} data-research-canvas-source-step={source.step}
      disabled={!source.available} onClick={() => openResearchCanvasSource(nodeId, source.nodeId)}>
      {source.label}{source.fixture ? ' · 示例' : ''}{!source.available ? '（不可用）' : ''}
    </button>)}
  </nav>;
}
