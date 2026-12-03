import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildPromotionDraftFromNode,
  type PromotionTargetKind,
} from '../lib/phytory-writeback.ts';
import { useWorkbench } from '../store.ts';

const TARGET_OPTIONS: ReadonlyArray<{
  kind: PromotionTargetKind;
  label: string;
  desc: string;
}> = [
  {
    kind: 'triage',
    label: '接诊单',
    desc: '落盘到 .phytory/work/triage/，进入五态分诊收件区。',
  },
  {
    kind: 'decision',
    label: '决策票',
    desc: '落盘到指定探索地图的 issues/，作为独立子问题推进。',
  },
  {
    kind: 'fog',
    label: '迷雾条目',
    desc: '追加到指定探索地图的迷雾区列表，待后续破雾再毕业为决策票。',
  },
  {
    kind: 'context-pointer',
    label: '上下文指针',
    desc: '落盘到 .phytory/artifacts/handoffs/ 并钉在画布旁，不进入阻塞依赖图。',
  },
];

export function WorkItemPromotionDialog() {
  const prompt = useWorkbench((state) => state.promotionPrompt);
  const nodes = useWorkbench((state) => state.nodes);
  const snapshot = useWorkbench((state) => state.phytorySnapshot);
  const canvasBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const closePromotionPrompt = useWorkbench((state) => state.closePromotionPrompt);
  const promoteThoughtNode = useWorkbench((state) => state.promoteThoughtNode);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [targetKind, setTargetKind] = useState<PromotionTargetKind>('triage');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [effortSlug, setEffortSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sourceNode = useMemo(
    () => (prompt ? nodes.find((node) => node.id === prompt.sourceNodeId) ?? null : null),
    [nodes, prompt],
  );
  const effectiveOpen = Boolean(prompt && sourceNode && !canvasBlocked && !sourceNode.data.archived);
  const efforts = useMemo(
    () => (snapshot?.workItems ?? []).filter((item) => item.kind === 'effort'),
    [snapshot?.workItems],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (effectiveOpen && sourceNode) {
      const draft = buildPromotionDraftFromNode(sourceNode);
      setTargetKind('triage');
      setTitle(draft.title);
      setBody(draft.body);
      setEffortSlug(efforts[0]?.slug ?? '');
      setError(null);
      setBusy(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [effectiveOpen, sourceNode, efforts]);

  const needsEffort = targetKind === 'decision' || targetKind === 'fog';
  const selectedEffort = efforts.find((item) => item.slug === effortSlug) ?? efforts[0] ?? null;

  const handleSubmit = async () => {
    const live = useWorkbench.getState();
    const liveSource = prompt ? live.nodes.find((node) => node.id === prompt.sourceNodeId) ?? null : null;
    if (!effectiveOpen || !prompt || !sourceNode || live.readOnly || live.presentation || live.switchingProject || liveSource?.data.archived) return;
    if (!title.trim()) {
      setError('请输入升格后的标题');
      return;
    }
    if (needsEffort && !selectedEffort) {
      setError('当前工作区还没有探索地图，请先创建探索地图或改选接诊单 / 上下文指针');
      return;
    }
    setBusy(true);
    setError(null);
    const result = await promoteThoughtNode({
      sourceNodeId: prompt.sourceNodeId,
      targetKind,
      title: title.trim(),
      body,
      ...(needsEffort && selectedEffort
        ? { targetEffortSlug: selectedEffort.slug, targetEffortId: selectedEffort.id }
        : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? '升格失败');
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-promote-dialog"
      aria-labelledby={titleId}
      data-work-promotion-dialog=""
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closePromotionPrompt();
      }}
    >
      {effectiveOpen ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">显式升格思维节点</h1>
          <p className="wb-work-init-note">
            原思维节点会完整保留在原地，不修改原有正文；升格后会在本地 <code>.phytory/</code> 生成独立条目，并连出一条非阻塞的溯源引用边。同一思维节点可以重复升格多项工作。
          </p>

          <div className="wb-promote-kinds" role="radiogroup" aria-label="选择升格目标类型">
            {TARGET_OPTIONS.map((opt) => (
              <label
                key={opt.kind}
                className={`wb-promote-kind-option${targetKind === opt.kind ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="promote-kind"
                  value={opt.kind}
                  checked={targetKind === opt.kind}
                  data-promote-kind={opt.kind}
                  disabled={busy}
                  onChange={() => {
                    setTargetKind(opt.kind);
                    setError(null);
                  }}
                />
                <span>
                  <strong>{opt.label}</strong>
                  <small>{opt.desc}</small>
                </span>
              </label>
            ))}
          </div>

          {needsEffort ? (
            <label className="wb-work-init-field">
              <span>所属探索地图</span>
              <select
                value={selectedEffort?.slug ?? ''}
                data-promote-effort-select=""
                disabled={busy || efforts.length === 0}
                onChange={(event) => setEffortSlug(event.target.value)}
              >
                {efforts.length === 0 ? (
                  <option value="">当前工作区暂无探索地图</option>
                ) : (
                  efforts.map((effort) => (
                    <option key={effort.id} value={effort.slug}>
                      {effort.title}（{effort.slug}）
                    </option>
                  ))
                )}
              </select>
            </label>
          ) : null}

          <label className="wb-work-init-field">
            <span>标题</span>
            <input
              type="text"
              value={title}
              data-promote-title=""
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          {targetKind !== 'fog' ? (
            <label className="wb-work-init-field">
              <span>正文 / 摘录</span>
              <textarea
                rows={4}
                value={body}
                data-promote-body=""
                disabled={busy}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
          ) : null}

          {error ? <p className="wb-work-init-error" role="alert" data-promote-error="">{error}</p> : null}

          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-promote-cancel=""
              onClick={closePromotionPrompt}
            >
              取消
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || (needsEffort && !selectedEffort)}
              data-promote-submit=""
              onClick={() => { void handleSubmit(); }}
            >
              {busy ? '升格中…' : '确认升格'}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
