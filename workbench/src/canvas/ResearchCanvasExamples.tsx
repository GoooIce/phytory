import { useState } from 'react';
import { canWriteGraph, useWorkbench } from '../store.ts';
import { installResearchCanvasExample, type ResearchCanvasExampleId } from '../lib/research-canvas-examples.ts';

export function ResearchCanvasExamples() {
  const disabled = useWorkbench((state) => !canWriteGraph(state, 'graph-edit', { requireReady: true }).ok);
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
          if (!canWriteGraph(live, 'graph-edit', { requireReady: true }).ok) return;
          setBusy(true);
          try {
            const state = useWorkbench.getState();
            const exampleId = value as ResearchCanvasExampleId;
            const title = exampleId === 'excerpt-derivation'
              ? '摘录与派生示例'
              : exampleId;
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
        <option value="excerpt-derivation">摘录与派生示例</option>
      </select>
    </label>
  );
}
