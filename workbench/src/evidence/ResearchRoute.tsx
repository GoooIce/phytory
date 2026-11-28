import { writeClipboardText } from '../lib/browser-compat.ts';
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { useWorkbench } from '../store.ts';
import { CONDITION_LABEL, composeQuestion, type ResearchEntity } from '../lib/research.ts';
import { searchEntities } from '../lib/host-bridge.ts';
import { ResearchComposer, useResearchComposer, type EntityType } from './ResearchComposer.tsx';
import { deliveryMessage, handOffQuestion } from '../lib/request-handoff.ts';
import { Icon } from '../canvas/icons.tsx';
import { CanvasQuestionComposer } from '../canvas/CanvasQuestionComposer.tsx';
import type { CanvasQuestionDraft } from '../lib/canvas-drafts.ts';
import researchGoalEntryCss from './research-goal-entry.css?inline';

import { useRequestConfirmation } from './RequestConfirmation.tsx';

/** The key supplied by the route remounts this buffer when its project changes.
 * Only this auxiliary input uses this storage; saved canvas drafts keep their
 * existing owner and no selected node becomes an implicit source. */
function ResearchGoalEntry({ projectId, inputRef, onCanvasCreated }: {
  projectId: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onCanvasCreated: (projectId: string) => void;
}) {
  const readOnly = useWorkbench(state => state.readOnly);
  const switchingProject = useWorkbench(state => state.switchingProject);
  const createCanvas = useWorkbench(state => state.createCanvas);
  const focusNode = useWorkbench(state => state.focusNode);
  const setRoute = useWorkbench(state => state.setRoute);
  const storageKey = projectId === null ? null : `phytory:research-goal-entry:v1:${encodeURIComponent(projectId)}`;
  const legacyStorageKey = projectId === null ? null : `genieyumi:research-goal-entry:v1:${encodeURIComponent(projectId)}`;
  const [buffer, setBuffer] = useState(() => {
    try {
      if (storageKey === null) return { goal: '', error: null as string | null };
      const current = localStorage.getItem(storageKey);
      const legacy = current === null && legacyStorageKey !== null ? localStorage.getItem(legacyStorageKey) : null;
      return { goal: current ?? legacy ?? '', error: null as string | null };
    } catch {
      return { goal: '', error: '无法读取浏览器中的研究目标。新输入仍可编辑；离开前请复制保留。' };
    }
  });
  const [preparing, setPreparing] = useState(false);
  const [creatingCanvas, setCreatingCanvas] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createCanvasLock = useRef(false);
  const [savedDraftId, setSavedDraftId] = useState<string | null>(null);
  const savedDraftExists = useWorkbench(state => state.nodes.some(node => node.id === savedDraftId));
  const helpId = useId();
  const errorId = useId();
  const lengthErrorId = useId();
  const goal = buffer.goal;
  const goalTooLong = goal.length > 24000;
  const canEdit = projectId !== null && !readOnly && !switchingProject;

  const createGoalCanvas = async () => {
    if (createCanvasLock.current || projectId !== null || readOnly || switchingProject) return;
    createCanvasLock.current = true;
    setCreatingCanvas(true);
    setCreateError(null);
    try {
      const id = await createCanvas();
      if (id === null) setCreateError(useWorkbench.getState().saveError ?? '未能新建画布，请重试。');
      else onCanvasCreated(id);
    } catch (error) {
      setCreateError(`新建画布失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      createCanvasLock.current = false;
      setCreatingCanvas(false);
    }
  };

  const updateGoal = (text: string) => {
    if (!canEdit || storageKey === null) return;
    try {
      if (text === '') localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, text);
      setBuffer({ goal: text, error: null });
    } catch {
      setBuffer({ goal: text, error: '浏览器未能保存研究目标。文字仍在此页；刷新或离开前请复制保留。' });
    }
  };

  const onSaved = (draft: CanvasQuestionDraft) => {
    if (draft.projectId !== projectId) return;
    setSavedDraftId(draft.requestId);
    // Clear only this route's unsent buffer after the shared save succeeds.
    // If storage cannot be cleared, retain the text and expose that failure.
    try {
      if (storageKey !== null) localStorage.removeItem(storageKey);
      setBuffer({ goal: '', error: null });
    } catch {
      setBuffer(current => ({ ...current, error: '草稿已保存，但未能清除浏览器中的原目标。原文仍保留，可重试清除。' }));
    }
  };

  return <div className="wb-research-goal-entry">
    <textarea
      ref={inputRef}
      aria-label="研究目标"
      aria-describedby={`${helpId}${buffer.error ? ` ${errorId}` : ''}${goalTooLong ? ` ${lengthErrorId}` : ''}`}
      aria-invalid={goalTooLong || undefined}
      className="wb-research-goal-input"
      data-research-goal-entry=""
      value={goal}
      rows={5}
      maxLength={24000}
      disabled={!canEdit}
      placeholder="例如：梳理当前研究材料与已登记实体的关联，并列出待核对的问题。"
      onChange={event => updateGoal(event.target.value)}
    />
    <p id={helpId} className="wb-research-goal-help">
      {projectId === null ? '先新建或打开一个画布，再准备研究目标。'
        : readOnly ? '当前画布为只读；请打开可编辑的画布。'
          : switchingProject ? '正在切换画布，请稍候。'
            : '目标仅保存在当前浏览器的这个画布中。准备与保存不创建会话；明确开始后才运行，可能消耗模型额度。'}
    </p>
    {goalTooLong ? <p id={lengthErrorId} className="wb-index-warning" role="alert" data-research-goal-length-error="">
      恢复的目标超过 24000 字符，暂不能准备研究。原文已保留；请复制备份后缩短或清空输入。
    </p> : null}
    {buffer.error ? <div id={errorId} className="wb-index-warning" role="alert" data-research-goal-storage-error="">
      <span>{buffer.error}</span>
      <button type="button" className="wb-toolbar-btn" disabled={!canEdit} onClick={() => updateGoal(goal)}>
        重试保存本地目标
      </button>
      <button type="button" className="wb-toolbar-btn" disabled={!canEdit} onClick={() => updateGoal('')}>
        清除本地目标
      </button>
    </div> : null}
    {createError ? <p className="wb-index-warning" role="alert" data-research-goal-create-error="">{createError}</p> : null}
    <div className="wb-research-goal-actions">
      {projectId === null && !readOnly ? <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary"
        data-research-goal-create-canvas="" disabled={creatingCanvas || switchingProject} aria-busy={creatingCanvas}
        onClick={() => { void createGoalCanvas(); }}>
        {creatingCanvas ? '创建中…' : '新建画布以准备研究'}
      </button> : null}
      <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" data-research-prepare-goal=""
        disabled={!canEdit || !goal.trim() || goalTooLong} onClick={() => { if (!goalTooLong) setPreparing(true); }}>
        准备研究目标
      </button>
      {savedDraftId ? <div className="wb-research-goal-saved" data-research-goal-draft-id={savedDraftId}>
        <span role="status">{savedDraftExists ? '草稿已保存，尚未开始。' : '草稿节点已不在当前画布。'}</span>
        <button type="button" className="wb-toolbar-btn" data-research-goal-show-draft=""
          disabled={!savedDraftExists || switchingProject} onClick={() => { focusNode(savedDraftId); setRoute('canvas'); }}>
          在画布查看并开始
        </button>
      </div> : null}
    </div>
    {preparing ? <CanvasQuestionComposer entry={{ initialGoal: goal, entryPoint: 'research' }} onGoalChange={updateGoal} onClose={() => setPreparing(false)} onSaved={onSaved} /> : null}
  </div>;
}

/**
 * Goal-first preparation reuses the canvas draft dialog without execution.
 * The advanced legacy form retains its explicit auxiliary host handoff and
 * pending request readers; neither entry creates evidence itself.
 */
export function ResearchRoute() {
  const projectId = useWorkbench(state => state.projectId);
  const source = useWorkbench(state => state.source);
  const goalInputRef = useRef<HTMLTextAreaElement>(null);
  const [goalFocusProjectId, setGoalFocusProjectId] = useState<string | null>(null);
  // Keep the one-shot create result above the project-keyed input remount.
  // Ordinary project/route changes never request focus.
  useEffect(() => {
    if (goalFocusProjectId === null) return;
    setGoalFocusProjectId(null);
    const state = useWorkbench.getState();
    if (state.route === 'research' && state.source === 'project' && state.projectId === goalFocusProjectId
      && !state.readOnly && !state.switchingProject) goalInputRef.current?.focus();
  }, [goalFocusProjectId]);
  const selectedId = useWorkbench((state) => state.selectedId);
  const createRequestNode = useWorkbench((state) => state.createRequestNode);
  const createRequestBatch = useWorkbench((state) => state.createRequestBatch);
  const nodes = useWorkbench((state) => state.nodes);
  const markRequestDelivery = useWorkbench((state) => state.markRequestDelivery);
  const focusNode = useWorkbench((state) => state.focusNode);
  const setRoute = useWorkbench((state) => state.setRoute);
  const composer = useResearchComposer();
  const { mode, setMode, setSide, condition, setType, setQuery, setResults, setSelected, setSearched, setError, version, status, setStatus, preview } = composer;
  const [sending, setSending] = useState(false);
  const sendLock = useRef(false);
  const { confirmRequest, requestDialog } = useRequestConfirmation();
  const [draftId, setDraftId] = useState<string | null>(null);
  const [bulkText, setBulkText] = useState('');
  const [bulkState, setBulkState] = useState<'idle' | 'resolving' | 'ready'>('idle');
  const [bulkNote, setBulkNote] = useState<string | null>(null);
  const [bulkResults, setBulkResults] = useState<Array<{
    line: string;
    status: 'resolved' | 'no_id_mapping' | 'unrecognised' | 'not_found' | 'lookup_failed';
    entity?: ResearchEntity;
  }>>([]);

  const copy = async () => {
    if (preview === '') return;
    try {
      await writeClipboardText(preview);
      setStatus('问题已复制。');
    } catch {
      setStatus('复制失败；请选中预览文本手动复制。');
    }
  };

  const createDraft = (): string | null => {
    if (preview === '' || sending || composer.identityIssues.length > 0) return null;
    const id = createRequestNode(preview, { fromNodeId: selectedId });
    setDraftId(id);
    return id;
  };

  const showDraft = () => {
    if (draftId === null) return;
    focusNode(draftId);
    setRoute('canvas');
  };

  const send = async () => {
    if (preview === '' || sendLock.current || composer.identityIssues.length > 0) return;
    sendLock.current = true;
    const question = preview;
    try {
      const target = await confirmRequest({ question, datasetVersion: version,
        consequence: '确认后才创建浏览器中的请求草稿；草稿不是证据，也没有 pipeline 回执。' });
      if (target === null) return;
      setSending(true);
      setStatus(null);
      setError(null);
      const id = createRequestNode(question, { fromNodeId: selectedId });
      setDraftId(id);
      markRequestDelivery(id, 'pending', target.kind === 'session' ? target.session.id : null);
      const result = await handOffQuestion(question, target);
      markRequestDelivery(id, result.delivery, result.sessionId);
      setStatus(deliveryMessage(result));
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  };

  // Anchors the reader already holds: the entities this canvas has evidence
  // for. No store entry means no list — never a sample row.
  const recentEntities = useMemo(() => {
    const seen = new Map<string, ResearchEntity>();
    for (const node of nodes) {
      const record = node.data.record;
      if (record === null || record === undefined) continue;
      const pair = (record.provenance as any)?.pair ?? (record.payload as any)?.pair ?? null;
      for (const endpoint of [pair?.src, pair?.dst]) {
        if (endpoint === null || endpoint === undefined) continue;
        const type = typeof endpoint.type === 'string' ? endpoint.type : null;
        const id = typeof endpoint.id === 'string' ? endpoint.id : null;
        if (type === null || id === null) continue;
        const key = `${type}:${id}`;
        if (!seen.has(key)) {
          seen.set(key, { type, id, label: typeof endpoint.label === 'string' ? endpoint.label : null });
        }
        if (seen.size >= 5) return [...seen.values()];
      }
    }
    return [...seen.values()];
  }, [nodes]);

  const resolveBulk = async () => {
    const lines = bulkText.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (lines.length === 0) {
      setBulkNote('先粘贴基因 ID，每行一个。');
      return;
    }
    if (lines.length > 50) {
      setBulkNote('一次最多 50 行；请分批。');
      return;
    }
    setBulkState('resolving');
    setBulkNote(null);
    const results = await Promise.all(lines.map(async (line) => {
      if (/^rs\d+$/i.test(line)) return { line, status: 'no_id_mapping' as const };
      if (!/^[A-Za-z0-9_.:-]{2,64}$/.test(line)) return { line, status: 'unrecognised' as const };
      try {
        const items = await searchEntities('gene', line, 5);
        const exact = items.find((item) => item.id.toUpperCase() === line.toUpperCase());
        return exact === undefined
          ? { line, status: 'not_found' as const }
          : { line, status: 'resolved' as const, entity: { type: exact.type, id: exact.id, label: exact.label } };
      } catch {
        return { line, status: 'lookup_failed' as const };
      }
    }));
    setBulkResults(results);
    setBulkState('ready');
  };

  const createBulkDrafts = () => {
    const resolved = bulkResults.filter((result): result is { line: string; status: 'resolved'; entity: ResearchEntity } => result.status === 'resolved' && result.entity !== undefined);
    if (resolved.length === 0) return;
    const ids = createRequestBatch(resolved.map((result) => ({
      question: composeQuestion({ mode: 'entity', src: result.entity, condition, direction: 'both' }),
    })));
    setRoute('canvas');
    setStatus(`已创建 ${ids.length} 个草稿节点；没有发送给 dsh。`);
  };

  return (
    <section className="wb-research" data-research-route="" aria-label="研究起点">
      <style>{researchGoalEntryCss}</style>
      {requestDialog}
      <header className="wb-research-head">
        <div>
          <h1>你想研究什么？</h1>
          <p>
            用自己的话写下目标，再核对来源、数据范围与预算。
          </p>
        </div>
      </header>

      <ResearchGoalEntry key={`${source}:${projectId}`} projectId={source === 'project' ? projectId : null}
        inputRef={goalInputRef} onCanvasCreated={setGoalFocusProjectId} />

      <details className="wb-research-advanced-entry" data-research-advanced-entry="">
        <summary>高级：精确实体、配对与批量 ID（旧入口）</summary>

      {recentEntities.length === 0 ? null : (
        <div className="wb-research-recent" data-research-recent="">
          <span className="wb-research-recent-label">从这里继续</span>
          {recentEntities.map((entity) => (
            <button
              key={`${entity.type}:${entity.id}`}
              type="button"
              className="wb-pill wb-pill--material"
              data-research-recent-entity={`${entity.type}:${entity.id}`}
              onClick={() => {
                setMode('entity');
                setSide('src');
                setType(entity.type as EntityType);
                setQuery(entity.label ?? entity.id);
                setSelected((current) => ({ ...current, src: entity }));
                setResults([]);
                setSearched(false);
              }}
            >
              {entity.label ?? entity.id}
            </button>
          ))}
          <span className="wb-hyp-readonly">来自当前画布已有证据；不是示例。</span>
        </div>
      )}

      <details className="wb-research-bulk" data-research-bulk="" open={bulkText !== ''}>
        <summary>批量粘贴基因 ID（每行一个，最多 50）</summary>
        <p className="wb-hyp-readonly">
          解析只发生在 dsh 的工具里；未解析的行不会被提交，rsID 在本版本没有映射。
        </p>
        <textarea
          className="wb-research-bulk-text"
          value={bulkText}
          rows={4}
          placeholder={'ENTITY_A\nrs123456\nENTITY_B'}
          data-research-bulk-text=""
          onChange={(event) => { setBulkText(event.target.value); setBulkState('idle'); }}
        />
        <div className="wb-hyp-actions">
          <button type="button" className="wb-toolbar-btn" onClick={() => { void resolveBulk(); }} disabled={bulkState === 'resolving'} data-research-bulk-resolve="">
            {bulkState === 'resolving' ? '解析中…' : '解析'}
          </button>
          {bulkResults.length > 0 ? (
            <button type="button" className="wb-toolbar-btn" onClick={createBulkDrafts} data-research-bulk-drafts="">
              创建 {bulkResults.filter((result) => result.status === 'resolved').length} 个草稿
            </button>
          ) : null}
          {bulkNote === null ? null : <span className="wb-index-warning" role="alert" data-research-bulk-note="">{bulkNote}</span>}
        </div>
        {bulkResults.length === 0 ? null : (
          <ul className="wb-research-bulk-results" data-research-bulk-results="">
            {bulkResults.map((result) => (
              <li key={result.line} data-research-bulk-row={result.line} data-research-bulk-status={result.status}>
                <code>{result.line}</code>
                <span>
                  {result.status === 'resolved'
                    ? `→ ${result.entity?.label ?? result.entity?.id}（${result.entity?.type}:${result.entity?.id}）`
                    : result.status === 'no_id_mapping'
                      ? '本版本没有 rsID 映射，无法解析'
                      : result.status === 'unrecognised'
                        ? '格式不识别'
                        : result.status === 'not_found'
                          ? '本版本没有这个基因 ID'
                          : '查找失败；这也不代表没有这个实体'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>

      <div className="wb-research-grid">
        <ResearchComposer controller={composer} />

        <div className="wb-research-preview">
          <div className="wb-research-preview-head">
            <h2>问题预览</h2>
            <span className="wb-pill wb-pill--material">{mode === 'entity' ? '单实体' : '配对'} · {CONDITION_LABEL[condition]}</span>
          </div>
          <pre data-research-preview="">{preview || '选择实体后生成问题。'}</pre>
          {status ? <div className="wb-index-note" data-research-status="">{status}</div> : null}
          <p>仅创建草稿会保存到当前浏览器画布；不发送给 dsh，没有 pipeline 回执。</p>
          <div className="wb-research-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { void send(); }}
              disabled={preview === '' || sending || composer.identityIssues.length > 0}
              data-research-send=""
            >
              <Icon name="refresh" />{sending ? '发送中…' : '创建草稿并发送到 dsh'}
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void copy(); }} disabled={preview === ''} data-research-copy="">
              <Icon name="copy-clipboard" />复制问题
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { if (preview !== '') createDraft(); }} disabled={preview === '' || sending || composer.identityIssues.length > 0} data-research-draft="">
              <Icon name="sticky" />仅创建草稿
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { setSelected({}); setResults([]); setStatus(null); setError(null); }}
              data-research-clear=""
            >
              <Icon name="close" />清空
            </button>
          </div>
          {draftId ? (
            <div className="wb-research-draft" data-research-draft-id={draftId}>
              <span>浏览器请求草稿：{draftId}。仅 host 确认接收后才标记待回答。</span>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={showDraft}
                data-research-show-draft=""
              >
                <Icon name="fit" />在画布查看
              </button>
            </div>
          ) : null}
          <div className="wb-research-foot">
            草稿只记录问题；证据必须由 dsh agent 的工具/validator 产生。答案到达后，用「会话」查看 trace，
            或从证据索引确认是否已有记录。
          </div>
        </div>
      </div>
      </details>
    </section>
  );
}
