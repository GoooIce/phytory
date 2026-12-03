import { useRef, useState } from 'react';
import { excerptAnswer } from '../lib/research-excerpt.ts';
import { useWorkbench } from '../store.ts';

/** Select from the original answer, not its shortened card projection. */
export function ResearchAnswerExcerpt({ sourceNodeId, response, readOnly: readOnlyProp }: { sourceNodeId: string; response: string; readOnly?: boolean }) {
  const blocked = useWorkbench(state => Boolean(
    readOnlyProp
    || state.readOnly
    || state.presentation
    || state.switchingProject
    || state.nodes.find(n => n.id === sourceNodeId)?.data.archived,
  ));
  const projectId = useWorkbench(state => state.source === 'project' ? state.projectId : null);
  const focusNode = useWorkbench(state => state.focusNode);
  const input = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (blocked || !projectId || !response) return null;
  const save = () => {
    if (blocked) return;
    const element = input.current;
    if (!element) return;
    try {
      const id = excerptAnswer(projectId, sourceNodeId, response.slice(element.selectionStart, element.selectionEnd));
      setSavedId(id);
      setError('');
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  };
  return <div className="nodrag nopan" data-research-answer-excerpt="">
    <button type="button" className="wb-toolbar-btn" onClick={() => setOpen(value => !value)}>摘录回答原文</button>
    {open ? <div>
      <label>选择回答原文<textarea ref={input} readOnly value={response} rows={5} aria-label="选择回答原文" /></label>
      <button type="button" className="wb-toolbar-btn" onClick={save}>摘录所选文字</button>
      {error ? <p role="alert">{error}</p> : null}
      {savedId ? <p role="status">已摘到画布 <button type="button" className="wb-toolbar-btn" onClick={() => focusNode(savedId)}>查看摘录</button></p> : null}
    </div> : null}
  </div>;
}
