import { useState } from 'react';
import { useWorkbench } from '../store.ts';
import { getDomainCanvasExamples, useDomainExtensions } from '../lib/domain-extensions.ts';
import { installResearchCanvasExample, startResearchCanvasFigureFromExcerpt, type ResearchCanvasExampleId } from '../lib/research-canvas-examples.ts';

export function ResearchCanvasExamples() {
  useDomainExtensions();
  const domainExamples = getDomainCanvasExamples();
  const excerptExamples = domainExamples.filter((entry) => entry.supportsExcerptStart);
  const disabled = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject || !state.ready);
  const selectedExcerpt = useWorkbench((state) => state.source === 'project' && state.nodes.some((node) => node.id === state.selectedId
    && !node.data.archived && Boolean(node.data.researchExcerpt)));
  const [busy, setBusy] = useState(false);

  return (
    <label className="research-canvas-examples">
      研究示例
      <select
        aria-label="选择研究示例"
        data-research-canvas-example-select=""
        value=""
        disabled={disabled || busy}
        onChange={async (event) => {
          const value = event.target.value;
          if (!value) return;
          const live = useWorkbench.getState();
          if (live.readOnly || live.presentation || live.switchingProject || !live.ready) return;
          setBusy(true);
          try {
            const state = useWorkbench.getState();
            if (value.startsWith('excerpt-start:')) {
              startResearchCanvasFigureFromExcerpt(value.slice('excerpt-start:'.length));
              useWorkbench.getState().setRoute('canvas');
              return;
            }
            const exampleId = value as ResearchCanvasExampleId;
            const descriptor = domainExamples.find((entry) => entry.id === exampleId);
            const title = exampleId === 'excerpt-derivation'
              ? '摘录与派生示例'
              : (descriptor?.canvasTitle ?? exampleId);
            const id = await state.createCanvas(title);
            if (!id) throw new Error(useWorkbench.getState().saveError ?? '示例画布未能创建');
            installResearchCanvasExample(exampleId);
            useWorkbench.getState().setRoute('canvas');
          } catch (error) {
            useWorkbench.getState().notify('error', String(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <option value="">选择示例…</option>
        {selectedExcerpt ? excerptExamples.map((entry) => (
          <option key={`excerpt-start:${entry.id}`} value={`excerpt-start:${entry.id}`}>
            {entry.selectedExcerptOptionLabel ?? `用选中摘录开始${entry.optionLabel}`}
          </option>
        )) : null}
        <option value="excerpt-derivation">摘录与派生示例</option>
        {domainExamples.map((entry) => (
          <option key={entry.id} value={entry.id}>{entry.optionLabel}</option>
        ))}
      </select>
    </label>
  );
}
