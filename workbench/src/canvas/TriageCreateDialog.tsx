import { useEffect, useId, useRef, useState } from 'react';
import {
  TRIAGE_CATEGORIES,
  type TriageCategory,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import { NODE_WIDTH } from '../lib/graph.ts';
import { intakeTriageApi } from '../lib/phytory-triage-client.ts';
import { buildTriageIntakeThoughtDraft } from '../lib/phytory-triage-flow.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { useWorkbench } from '../store.ts';

const CATEGORY_OPTIONS: ReadonlyArray<{ value: '' | TriageCategory; label: string }> = [
  { value: '', label: '入池后由 /triage 自动判定分类' },
  { value: 'bug', label: '故障异常（bug）' },
  { value: 'enhancement', label: '功能增强（enhancement）' },
  { value: 'research-lead', label: '科研线索（research-lead）' },
];

export function TriageCreateDialog() {
  const open = useWorkbench((s) => s.triageCreatePromptOpen);
  const canvasBlocked = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
  const effectiveOpen = open && !canvasBlocked;
  const closeTriageCreatePrompt = useWorkbench((s) => s.closeTriageCreatePrompt);
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((s) => s.applyPhytorySnapshot);
  const select = useWorkbench((s) => s.select);
  const focusNode = useWorkbench((s) => s.focusNode);
  const notify = useWorkbench((s) => s.notify);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<'' | TriageCategory>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (effectiveOpen) {
      setTitle('');
      setBody('');
      setCategory('');
      setError(null);
      setBusy(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [effectiveOpen]);

  const submitIntake = async (launchInteractiveSkill: boolean) => {
    const live = useWorkbench.getState();
    if (canvasBlocked || live.readOnly || live.presentation || live.switchingProject) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请先填写接诊单标题');
      return;
    }
    if (!phytoryWorkspaceId) {
      setError('请先绑定本地工作区并初始化 .phytory/ 目录');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await intakeTriageApi(phytoryWorkspaceId, {
        title: cleanTitle,
        body: body.trim(),
        ...(category && TRIAGE_CATEGORIES.includes(category) ? { category } : {}),
        state: 'needs-triage',
        runAnalysis: launchInteractiveSkill,
      });
      applyPhytorySnapshot(res.snapshot);
      closeTriageCreatePrompt();
      const targetNodeId = workItemNodeId(res.item.id);

      if (launchInteractiveSkill) {
        const wb = useWorkbench.getState();
        if (wb.readOnly || wb.presentation || wb.switchingProject) return;
        const triageNode = wb.nodes.find((n) => n.id === targetNodeId);
        const draft = buildTriageIntakeThoughtDraft({
          triageItemId: res.item.id,
          triageTitle: res.item.title,
          triagePath: res.item.relativePath,
        });
        const thoughtId = `thought-triage-intake-${crypto.randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        const pos = triageNode
          ? { x: Math.round(triageNode.position.x + NODE_WIDTH + 96), y: Math.round(triageNode.position.y) }
          : { x: 560, y: 120 };
        useWorkbench.setState((current) => ({
          nodes: [
            ...current.nodes,
            {
              id: thoughtId,
              position: pos,
              data: {
                kind: 'thought' as const,
                question: draft.question,
                response: '',
                summary: draft.summary,
                topic: '/triage',
                isCollapsed: false,
                archived: false,
                tokenCount: 0,
                branchContext: draft.branchContext,
                evidence: null,
                evidenceSummary: '',
                instruction: '',
                linkUrl: '',
                linkTitle: '',
                attachmentNames: [],
                frameColor: 'gray',
                frameCarry: true,
                createdAt: now,
                modifiedAt: now,
                highlights: [],
                highlightCount: 0,
                isRoot: false,
                isBranch: true,
                isEvaluator: false,
                importSource: false,
                draftSkill: 'triage',
                dshPreset: 'standard',
                dshTurnState: 'draft' as const,
                questionDraft: {
                  version: 1 as const,
                  requestId: thoughtId,
                  projectId: current.projectId ?? 'default',
                  composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
                  question: draft.question,
                  branchDraftText: draft.question,
                  intent: 'branch' as const,
                  branchParentNodeId: targetNodeId,
                  sourceNodeIds: [targetNodeId],
                  sourceSnapshots: [],
                  contextText: draft.question,
                  workspaceId: phytoryWorkspaceId,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            },
          ],
          edges: [
            ...current.edges,
            {
              id: `prov-triage-intake:${targetNodeId}->${thoughtId}`,
              source: targetNodeId,
              target: thoughtId,
              data: {
                isCrossLink: true,
                edgeRole: 'provenance' as const,
                createdAt: now,
              },
            },
          ],
          selectedIds: [thoughtId],
          selectedId: thoughtId,
          dirty: true,
          revision: current.revision + 1,
        }));
        focusNode(thoughtId, { draftInput: true });
        notify('success', `已创建接诊单 ${res.item.id} 并拉起 /triage 交互分诊`);
      } else {
        select(targetNodeId);
        focusNode(targetNodeId);
        notify('success', `已新建接诊单 ${res.item.id}（落盘 ${res.item.relativePath}）`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-triage-create-dialog"
      aria-labelledby={titleId}
      data-triage-create-dialog=""
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closeTriageCreatePrompt();
      }}
    >
      {effectiveOpen ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">新建接诊单</h1>
          <p className="wb-work-init-note">
            新条目会按顺序号落盘到 <code>.phytory/work/triage/</code> 并投影进画布接诊轻量区域框，状态严格限定在五态分诊角色内。
          </p>

          <label className="wb-work-init-field">
            <span>线索标题</span>
            <input
              type="text"
              value={title}
              data-triage-create-title=""
              disabled={busy}
              placeholder="例如：审稿意见要求补充批次校正对照，或导入 CSV 报错"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          <label className="wb-work-init-field">
            <span>原始背景 / 复现线索</span>
            <textarea
              rows={4}
              value={body}
              data-triage-create-body=""
              disabled={busy}
              placeholder="记录来源、报错现象、合作者原话或待核对的文件路径"
              onChange={(event) => setBody(event.target.value)}
            />
          </label>

          <label className="wb-work-init-field">
            <span>初始双栖分类（可选）</span>
            <select
              value={category}
              data-triage-create-category=""
              disabled={busy}
              onChange={(event) => setCategory(event.target.value as '' | TriageCategory)}
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value || 'auto'} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          {error ? <p className="wb-work-init-error" role="alert" data-triage-create-error="">{error}</p> : null}

          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-triage-create-cancel=""
              onClick={closeTriageCreatePrompt}
            >
              取消
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-triage-create-interactive=""
              onClick={() => { void submitIntake(true); }}
            >
              {busy ? '创建中…' : '新建并运行 /triage'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy}
              data-triage-create-manual=""
              onClick={() => { void submitIntake(false); }}
            >
              {busy ? '创建中…' : '手动新建接诊单'}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
