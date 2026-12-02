import { useState } from 'react';
import { excerptAnswerFigure } from '../lib/research-excerpt.ts';
import { useWorkbench } from '../store.ts';

/** Capture the rendered, validated SVG, not agent-authored drawing commands. */
export function ResearchFigureExcerpt({ sourceNodeId, readOnly: readOnlyProp }: { sourceNodeId: string; readOnly?: boolean }) {
  const blocked = useWorkbench(state => Boolean(
    readOnlyProp
    || state.readOnly
    || state.presentation
    || state.switchingProject
    || state.nodes.find(n => n.id === sourceNodeId)?.data.archived,
  ));
  const projectId = useWorkbench(state => state.source === 'project' ? state.projectId : null);
  const focusNode = useWorkbench(state => state.focusNode);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (blocked || !projectId) return null;
  const capture = async (button: HTMLButtonElement) => {
    if (blocked) return;
    try {
      const svg = button.closest('details')?.querySelector<SVGSVGElement>('svg')
        ?? button.closest('[data-workbench-node-id]')?.querySelector<SVGSVGElement>('[data-specimen-figure] svg, figure[data-figure] svg');
      if (!svg) throw new Error('当前回答没有可摘录的图表');
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) throw new Error('请先展开当前图表');
      const clone = svg.cloneNode(true) as SVGSVGElement;
      const originals = [svg, ...svg.querySelectorAll<SVGElement>('*')];
      const copies = [clone, ...clone.querySelectorAll<SVGElement>('*')];
      const properties = ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size', 'font-weight', 'opacity', 'text-anchor'];
      originals.forEach((element, index) => {
        const computed = getComputedStyle(element);
        for (const property of properties) copies[index].style.setProperty(property, computed.getPropertyValue(property));
      });
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(Math.ceil(rect.width))); clone.setAttribute('height', String(Math.ceil(rect.height)));
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
      try {
        const image = new Image(); image.src = url; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = Math.ceil(rect.width); canvas.height = Math.ceil(rect.height);
        const context = canvas.getContext('2d'); if (!context) throw new Error('无法读取图表');
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0);
        setSavedId(excerptAnswerFigure(projectId, sourceNodeId, canvas.toDataURL('image/png'))); setError('');
      } finally { URL.revokeObjectURL(url); }
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  };
  return <div className="nodrag nopan"><button type="button" className="wb-toolbar-btn" onClick={event => void capture(event.currentTarget)}>摘整张图</button>
    {error ? <p role="alert">{error}</p> : null}
    {savedId ? <p role="status">已摘到画布 <button type="button" onClick={() => focusNode(savedId)}>查看摘录</button></p> : null}
  </div>;
}
