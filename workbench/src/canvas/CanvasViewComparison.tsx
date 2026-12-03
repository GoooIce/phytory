import { useMemo, useRef, useState } from 'react';
import { updateCanvasProject, useWorkbench } from '../store.ts';
import type { SavedCanvasView } from '../lib/canvas-composed-view.ts';
import { uniqueCanvasViewNode } from '../lib/canvas-composed-view.ts';
import { canvasViewComparisonMaterials, changeCanvasViewComparisons, createCanvasComparisonReference,
  prepareCanvasComparisonDraft, type CanvasComparisonReference } from '../lib/canvas-view-comparison.ts';
import { canonicalJson } from '../lib/evidence/audit.ts';
import { researchNodeIdentity } from '../lib/evidence/verification-reference.ts';
import { EvidenceSpecimen } from '../evidence/EvidenceSpecimen.tsx';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';

type State = ReturnType<typeof useWorkbench.getState>;
const sameReference = (a: CanvasComparisonReference, b: CanvasComparisonReference) => canonicalJson(a) === canonicalJson(b);
const activeHere = (state: State, view: SavedCanvasView) => state.source === 'project'
  && state.projectId === view.projectId && !state.switchingProject && state.projectRecovery === null;
const isBlockedForNode = (state: State, nodeId: string, readOnlyProp = false) =>
  Boolean(readOnlyProp || state.readOnly || state.presentation || state.switchingProject || state.nodes.find(node => node.id === nodeId)?.data.archived);
const editableHere = (state: State, nodeId: string, view: SavedCanvasView, readOnlyProp = false) =>
  activeHere(state, view) && !isBlockedForNode(state, nodeId, readOnlyProp);

/** The renderer supplies this view's saved identity; no renderer or request
 * wiring is owned here. Local selection is scoped to that exact attempt. */
export function CanvasViewComparison({ nodeId, view, readOnly = false }: { nodeId: string; view: SavedCanvasView; readOnly?: boolean }) {
  const receipt = view.declarations.at(-1);
  return <ComparisonPanel key={JSON.stringify([view.projectId, nodeId, view.ownerNodeId, view.viewId, receipt?.attemptId])}
    nodeId={nodeId} view={view} readOnly={readOnly} />;
}

function ComparisonPanel({ nodeId, view, readOnly: readOnlyProp = false }: { nodeId: string; view: SavedCanvasView; readOnly?: boolean }) {
  const nodes = useWorkbench(state => state.nodes);
  const editable = useWorkbench(state => editableHere(state, nodeId, view, readOnlyProp));
  const openComposer = useCanvasDraftComposer();
  const materials = useMemo(() => canvasViewComparisonMaterials(nodes, view), [nodes, view]);
  const [selected, setSelected] = useState<CanvasComparisonReference[]>([]);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [error, setError] = useState('');
  const candidates = useMemo(() => nodes.flatMap(node => {
    if (!node.data.record || materials.items.some(item => !item.issue && item.reference?.nodeId === node.id)) return [];
    try {
      return [{ reference: createCanvasComparisonReference(nodes, view.projectId, node.id),
        label: researchNodeIdentity(node, nodes, view.projectId).sourceLabel }];
    } catch { return []; }
  }), [nodes, view.projectId, materials]);

  async function save(reference: CanvasComparisonReference, action: 'add' | 'remove') {
    if (saveLock.current || !editableHere(useWorkbench.getState(), nodeId, view, readOnlyProp)) return;
    saveLock.current = true;
    setSaving(true);
    setError('');
    try {
      const written = await updateCanvasProject(view.projectId, graph => {
        // Recheck after the native persistence queue, never use captured nodes.
        const latest = useWorkbench.getState();
        if (!editableHere(latest, nodeId, view, readOnlyProp)) return null;
        return changeCanvasViewComparisons(graph, nodeId, view, reference, action, isBlockedForNode(latest, nodeId, readOnlyProp));
      });
      if (!written) throw new Error('对照未能保存，请核对当前画布和编辑权限。');
      if (action === 'remove') setSelected(previous => previous.filter(item => !sameReference(item, reference)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  function navigate(id: string) {
    const state = useWorkbench.getState();
    if (activeHere(state, view) && uniqueCanvasViewNode(state.nodes, id)) state.focusNode(id, { savedEvidence: true });
  }

  function draft() {
    const state = useWorkbench.getState();
    if (!editableHere(state, nodeId, view, readOnlyProp) || saveLock.current) return;
    setError('');
    try {
      openComposer(prepareCanvasComparisonDraft({ source: 'project', projectId: view.projectId,
        nodes: state.nodes, edges: state.edges }, nodeId, view, selected, isBlockedForNode(state, nodeId, readOnlyProp)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return <section className="wb-canvas-comparison nodrag nopan nowheel" data-canvas-view-comparison={nodeId}
    aria-label="跨分支来源对照" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
    <header>
      <h3>跨分支对照</h3>
      <p>加入对照只保存查阅引用。起草时，请明确勾选本次要带入的原来源。</p>
    </header>
    {editable ? <details data-canvas-comparison-picker="">
      <summary>加入其他分支来源</summary>
      <ul className="wb-canvas-comparison-picker">
        {candidates.map(({ reference, label }) => <li key={reference.nodeId}>
          <span>{label}<small>原节点 {reference.nodeId} · 分支 {reference.requestNodeId} · 记录 {reference.recordId}</small></span>
          <button type="button" className="wb-toolbar-btn" data-canvas-comparison-add={reference.nodeId}
            disabled={saving || !!materials.issue} onClick={() => void save(reference, 'add')}>加入对照</button>
        </li>)}
      </ul>
      {!candidates.length ? <p>同一画布暂无其他可核对原生出处的来源。</p> : null}
    </details> : <p data-canvas-comparison-readonly="">当前画布仅供查阅。</p>}
    {materials.issue ? <p role="alert" data-canvas-comparison-issue="">{materials.issue}</p> : null}
    <div className="wb-canvas-comparison-grid" data-canvas-comparison-grid="">
      {materials.items.map(item => {
        const reference = item.reference, record = item.material?.record;
        const original = reference && uniqueCanvasViewNode(nodes, reference.nodeId);
        const request = reference && uniqueCanvasViewNode(nodes, reference.requestNodeId);
        const label = original ? researchNodeIdentity(original, nodes, view.projectId).sourceLabel : '原来源待核对';
        return <article key={item.key} data-canvas-comparison-item={reference?.nodeId ?? item.key}
          data-comparison-origin={item.origin} data-comparison-state={item.issue ? 'unavailable' : 'available'}>
          <h4>{item.origin === 'view' ? '当前视图来源' : '加入的对照'} · {label}</h4>
          {reference ? <p className="wb-canvas-comparison-pin" data-canvas-comparison-pin="">
            原节点 {reference.nodeId}<br />分支 {reference.requestNodeId} · 记录 {reference.recordId}<br />
            dataset {reference.datasetVersion ?? '未记录'} · 条件 {reference.condition ?? '未记录'}<br />
            尝试 {reference.attemptId} · 第 {reference.turn} 回合
          </p> : null}
          {item.issue ? <p role="alert" data-canvas-comparison-issue={reference?.nodeId ?? item.key}>{item.issue}</p> : null}
          {reference ? <div className="wb-canvas-comparison-actions">
            <button type="button" className="wb-toolbar-btn" data-canvas-comparison-source={reference.nodeId}
              disabled={!original} onClick={() => navigate(reference.nodeId)}>{item.issue ? '查看原节点（版本待核对）' : '返回原节点'}</button>
            <button type="button" className="wb-toolbar-btn" data-canvas-comparison-branch={reference.requestNodeId}
              disabled={!request} onClick={() => navigate(reference.requestNodeId)}>返回原分支</button>
            {editable && item.origin === 'comparison' ? <button type="button" className="wb-toolbar-btn"
              data-canvas-comparison-remove={reference.nodeId} disabled={saving}
              onClick={() => void save(reference, 'remove')}>移出对照</button> : null}
          </div> : null}
          {item.material?.quote ? <blockquote>{item.material.quote.text}</blockquote> : null}
          {record && !item.issue ? <details data-canvas-comparison-evidence={reference?.nodeId}>
            <summary>完整证据与出处</summary>
            <EvidenceSpecimen record={record} variant="full" answerNodeId={reference?.nodeId} savedEvidence />
          </details> : null}
          {editable && reference && !item.issue ? <label className="wb-canvas-comparison-selection">
            <input type={'checkbox'} data-canvas-comparison-select={reference.nodeId} disabled={saving}
              checked={selected.some(chosen => sameReference(chosen, reference))}
              onChange={event => setSelected(previous => event.target.checked
                ? [...previous.filter(chosen => chosen.nodeId !== reference.nodeId), reference]
                : previous.filter(chosen => chosen.nodeId !== reference.nodeId))} />
            本次起草选用原节点 {reference.nodeId}
          </label> : null}
        </article>;
      })}
    </div>
    {!materials.items.length ? <p>将其他分支中已接收、可核对出处的来源加入这里，即可并排查阅。</p> : null}
    {editable ? <footer>
      <p>已明确选择 {selected.length} 个原节点；直接来源和继承的上下文将在输入预览中逐项展示。</p>
      <button type="button" className="wb-toolbar-btn" data-canvas-comparison-draft=""
        disabled={saving || selected.length === 0} onClick={draft}>从所选来源起草综合问题…</button>
      {selected.length ? <button type="button" className="wb-toolbar-btn" data-canvas-comparison-clear-selection=""
        disabled={saving} onClick={() => setSelected([])}>清除选择</button> : null}
    </footer> : null}
    {error ? <p role="alert" data-canvas-comparison-error="">{error}</p> : null}
  </section>;
}
