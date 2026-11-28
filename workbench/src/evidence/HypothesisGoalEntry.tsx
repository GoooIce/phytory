import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CanvasResearchSurface } from '../canvas/CanvasResearchSurface.tsx';
import { CanvasQuestionComposer } from '../canvas/CanvasQuestionComposer.tsx';
import type { CanvasComposerEntry } from '../canvas/canvas-draft-actions.tsx';
import { goalBufferKey, readGoalBuffer } from '../lib/research-goal-buffer.ts';
import { hypothesisScopeComposition, hypothesisScopeKey, type HypothesisGoalScope } from '../lib/hypothesis-goal-scope.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { useWorkbench } from '../store.ts';

const initialGoal = '请根据本地证据提出一个可证伪的观察性假设。先写下选定的配对、待核验预测，以及什么结果支持或反驳它，再用可比记录核验。请给出判定和出处，缺少可比记录时说明证据不足。';
const entryPoint = 'hypothesis' as const;

export function HypothesisGoalEntry({ appliedScope = null, scopeUnavailable = '请先应用完整配对并明确条件与版本。' }: {
  appliedScope?: HypothesisGoalScope | null; scopeUnavailable?: string;
}) {
  const source = useWorkbench(state => state.source);
  const projectId = useWorkbench(state => state.projectId);
  const readOnly = useWorkbench(state => state.readOnly);
  const switching = useWorkbench(state => state.switchingProject);
  const recovery = useWorkbench(state => state.projectRecovery);
  const trigger = useRef<HTMLButtonElement>(null);
  const scopeTrigger = useRef<HTMLButtonElement>(null);
  const activeTrigger = useRef<HTMLButtonElement | null>(null);
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ projectId: string; entry: CanvasComposerEntry } | null>(null);
  const helpId = useId();
  const writable = source === 'project' && projectId !== null && !readOnly && !switching && !recovery;
  const canCreate = source === 'corpus' && !readOnly && !switching;
  const showEditor = editor !== null && writable && editor.projectId === projectId;

  // Creating a project temporarily disables the trigger. Give the dialog its
  // return focus target before its showModal effect captures activeElement.
  useLayoutEffect(() => {
    if (showEditor) activeTrigger.current?.focus({ preventScroll: true });
  }, [showEditor]);
  useEffect(() => {
    if (editor && (!writable || editor.projectId !== projectId)) setEditor(null);
  }, [editor, writable, projectId]);

  async function prepare(scope?: HypothesisGoalScope) {
    if (creating.current || (!writable && !canCreate)) return;
    activeTrigger.current = scope ? scopeTrigger.current : trigger.current;
    setError(null);
    try {
      let target = projectId;
      if (canCreate) {
        creating.current = true;
        setBusy(true);
        target = await useWorkbench.getState().createCanvas();
        if (target === null) throw new Error(useWorkbench.getState().saveError ?? '未能新建画布，请重试。');
      }
      const state = useWorkbench.getState();
      if (!target || state.route !== 'hypotheses' || state.projectId !== target || state.source !== 'project'
        || state.readOnly || state.switchingProject || state.projectRecovery) return;
      // Supplying initialGoal starts autosave. Only seed a genuinely new buffer.
      const key = goalBufferKey({ projectId: target, entryPoint, intent: 'root', sourceNodeIds: [],
        hypothesisScope: scope ? hypothesisScopeKey(scope) : undefined });
      const buffer = readGoalBuffer(localStorage, key);
      setEditor({ projectId: target, entry: scope
        ? { entryPoint, researchMode: 'evidence', hypothesisScope: scope, initialComposition: hypothesisScopeComposition(scope), ...(buffer ? {} : { initialGoal }) }
        : buffer ? { entryPoint } : { entryPoint, researchMode: 'evidence', initialGoal } });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  const independentAction = <button key="independent" type="button" ref={trigger}
    className={`wb-toolbar-btn${appliedScope ? '' : ' wb-toolbar-btn--primary'}`} data-hypothesis-prepare-goal=""
    disabled={busy || (!writable && !canCreate)} aria-busy={busy} aria-describedby={helpId}
    onClick={() => { void prepare(); }}>新建独立假设草稿</button>;
  const inheritedAction = <button key="inherited" type="button" ref={scopeTrigger}
    className={`wb-toolbar-btn${appliedScope ? ' wb-toolbar-btn--primary' : ''}`} data-hypothesis-inherit-scope=""
    disabled={busy || !appliedScope || (!writable && !canCreate)} aria-busy={busy} aria-describedby={helpId}
    onClick={() => { if (appliedScope) void prepare(structuredClone(appliedScope)); }}>沿用当前配对与条件</button>;

  return <div className="wb-hyp-goal-entry" data-hypothesis-goal-entry="">
    {appliedScope ? <div className="wb-hyp-goal-target" data-hypothesis-inherit-help="">
      <CanvasResearchSurface
        owner={JSON.stringify(['hypothesis-ledger-target', source, projectId, hypothesisScopeKey(appliedScope)])}
        value={{ kind: 'target', pair: `${appliedScope.src.type}:${appliedScope.src.id} → ${appliedScope.dst.type}:${appliedScope.dst.id}`,
          condition: `${CONDITION_LABEL[appliedScope.condition]}（${appliedScope.condition}）`, datasetVersion: appliedScope.datasetVersion }} />
    </div> : null}
    <div className="wb-hyp-goal-actions" role="group" aria-label="准备假设草稿">
      {appliedScope ? [inheritedAction, independentAction] : [independentAction, inheritedAction]}
    </div>
    <p id={helpId} data-hypothesis-goal-help="">
      {busy ? '正在新建画布…' : switching ? '正在切换画布，请稍候。'
        : readOnly || source === 'share' ? '当前画布只读。请打开可编辑的画布后准备假设。'
        : canCreate ? '将新建空白画布，再打开可编辑的预测目标。'
        : writable ? '保存的是未发送草稿；核对并确认执行后才开始研究。'
        : '请先打开可编辑的画布。'}
    </p>
    {!appliedScope ? <p data-hypothesis-inherit-help="">{scopeUnavailable}</p> : null}
    {error && <p role="alert" data-hypothesis-goal-error="">{error}</p>}
    {showEditor && <CanvasQuestionComposer entry={editor.entry}
      onClose={() => setEditor(null)} onSaved={draft => {
        const state = useWorkbench.getState();
        if (state.projectId === draft.projectId && state.route === 'hypotheses' && !state.switchingProject && !state.readOnly) {
          state.focusNode(draft.requestId);
          state.setRoute('canvas');
        }
      }} />}
  </div>;
}
