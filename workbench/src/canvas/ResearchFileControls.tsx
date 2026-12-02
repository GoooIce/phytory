import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { readResearchFile, replaceResearchFile, researchTableColumns, type ResearchLocalFile } from '../lib/research-file.ts';
import { useWorkbench } from '../store.ts';

export function ResearchFileControls({ nodeId, reference }: { nodeId: string; reference: ResearchLocalFile }) {
  const projectId = useWorkbench((state) => {
    if (state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) return null;
    const node = state.nodes.find((candidate) => candidate.id === nodeId);
    if (node?.data.archived) return null;
    return state.projectId;
  });
  const update = useWorkbench(state => state.updateNodeData);
  const [columns, setColumns] = useState<string[]>([]);
  const [error, setError] = useState('');
  const referenceRef = useRef(reference);
  useLayoutEffect(() => {
    referenceRef.current = reference;
  });
  useEffect(() => {
    let disposed = false;
    void readResearchFile(referenceRef.current).then(file => { if (!disposed) { setColumns(researchTableColumns(file.text, reference.name)); setError(''); } })
      .catch(caught => { if (!disposed) setError(caught instanceof Error ? caught.message : String(caught)); });
    return () => { disposed = true; };
  }, [reference.handleId, reference.name]);
  return <div className="nodrag nopan">
    <span>{reference.name} · {reference.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</span>
    {projectId ? <label className="wb-toolbar-btn">替换文件
      <input type="file" aria-label="替换文件" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
        if (file && projectId) void replaceResearchFile(projectId, nodeId, file).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
      }} />
    </label> : null}
    {columns.length ? <fieldset><legend>选列</legend>{columns.map(column => <label key={column}>
      <input type="checkbox" checked={reference.selectedColumns.includes(column)} disabled={!projectId} onChange={event => {
        if (!projectId) return;
        const selectedColumns = event.currentTarget.checked ? [...reference.selectedColumns, column] : reference.selectedColumns.filter(value => value !== column);
        update(nodeId, { researchFile: { ...reference, selectedColumns } });
      }} />{column}</label>)}</fieldset> : null}
    {error ? <p role="alert">无法读取 {reference.name}：{error}</p> : null}
  </div>;
}
