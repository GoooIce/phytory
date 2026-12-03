/**
 * Inline Domain Model Update Receipt Strip & Red-Highlighted Conflict Hard-Block Banner
 * for `/grill-with-docs` and `grilling` Decision Tickets (Spec #33, Ticket #39).
 */
import { useState } from 'react';
import type { DomainDocReceipt } from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type { DomainDocConflictBlockState } from '../lib/domain-model-session.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';

export function DomainModelReceiptStrip({
  nodeId,
  workspaceId,
  receipts,
  conflict,
  readOnly: readOnlyProp,
  onUndoReceipt,
  onAuthorizeConflict,
  onDismissConflict,
}: {
  nodeId: string;
  workspaceId: string | null;
  receipts: readonly DomainDocReceipt[];
  conflict?: DomainDocConflictBlockState | null;
  readOnly?: boolean;
  onUndoReceipt?: (receiptId: string) => Promise<void>;
  onAuthorizeConflict?: (mode: 'authorizeRevision' | 'authorizeSupersede') => Promise<void>;
  onDismissConflict?: () => void;
}) {
  const notify = useWorkbench((state) => state.notify);
  const storeReadOnly = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<string, boolean>>({});
  const [busyReceiptId, setBusyReceiptId] = useState<string | null>(null);
  const [authorizing, setAuthorizing] = useState(false);

  if (receipts.length === 0 && !conflict) return null;

  const toggleDiff = (receiptId: string) => {
    setExpandedDiffIds((prev) => ({ ...prev, [receiptId]: !prev[receiptId] }));
  };

  const handleOpenFile = async (relativePath: string) => {
    if (readOnly) return;
    if (!workspaceId) {
      notify('error', '未绑定本地工作区，无法打开文件');
      return;
    }
    try {
      const res = await openPhytoryWorkspaceFile(workspaceId, relativePath);
      notify(
        'info',
        res.opened
          ? `已请求打开文件：${res.relativePath}`
          : `请在外部编辑器打开：${res.absolutePath ?? res.relativePath}`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleUndo = async (receiptId: string) => {
    if (readOnly || !onUndoReceipt || busyReceiptId) return;
    setBusyReceiptId(receiptId);
    try {
      await onUndoReceipt(receiptId);
    } finally {
      setBusyReceiptId(null);
    }
  };

  const handleAuthorize = async () => {
    if (readOnly || !conflict || !onAuthorizeConflict || authorizing) return;
    setAuthorizing(true);
    try {
      await onAuthorizeConflict(conflict.requiresAuthorization);
    } finally {
      setAuthorizing(false);
    }
  };

  return (
    <div
      className="wb-domain-receipts nodrag nopan"
      data-domain-receipt-strip={nodeId}
      onClick={(event) => event.stopPropagation()}
    >
      {conflict ? (
        <section
          className="wb-domain-conflict-block"
          role="alert"
          data-domain-conflict-block={nodeId}
          data-domain-conflict-target={conflict.proposal.target}
        >
          <div className="wb-domain-conflict-head">
            <span className="wb-domain-conflict-badge">冲突已硬拦截</span>
            <strong>
              {conflict.requiresAuthorization === 'authorizeSupersede'
                ? '提案与现行 ADR 冲突，已阻止写盘'
                : '提案修改既有术语定义，已阻止写盘'}
            </strong>
          </div>
          <p className="wb-domain-conflict-msg">{conflict.message}</p>
          <ul className="wb-domain-conflict-list">
            {conflict.conflicts.map((item, idx) => (
              <li key={`${item.filePath}-${idx}`} data-domain-conflict-source={item.filePath}>
                <code>
                  {item.filePath}
                  {typeof item.lineNumber === 'number' ? `:${item.lineNumber}` : ''}
                </code>
                {item.existingTerm ? (
                  <span> — 已有术语「{item.existingTerm}」：{item.existingDefinition}</span>
                ) : item.adrTitle ? (
                  <span> — 现行 ADR「{item.adrTitle}」（{item.adrStatus ?? 'accepted'}）</span>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="wb-domain-conflict-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-domain-conflict-authorize-btn"
              data-domain-conflict-authorize={conflict.requiresAuthorization}
              disabled={readOnly || authorizing}
              onClick={() => void handleAuthorize()}
            >
              {authorizing
                ? '授权落盘中…'
                : conflict.requiresAuthorization === 'authorizeSupersede'
                  ? '明确授权新建取代 ADR（同步标旧 ADR 为 superseded）'
                  : '明确授权修订已有术语并落盘'}
            </button>
            {onDismissConflict && !readOnly ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-domain-conflict-dismiss={nodeId}
                disabled={readOnly || authorizing}
                onClick={onDismissConflict}
              >
                暂不写入
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {receipts.map((receipt) => {
        const diffOpen = Boolean(expandedDiffIds[receipt.receiptId]);
        const isUndoing = busyReceiptId === receipt.receiptId;
        return (
          <div
            key={receipt.receiptId}
            className={`wb-domain-receipt-row${receipt.undone ? ' is-undone' : ''}`}
            data-domain-receipt-id={receipt.receiptId}
            data-domain-receipt-target={receipt.target}
            data-domain-receipt-undone={receipt.undone ? 'true' : 'false'}
          >
            <div className="wb-domain-receipt-main">
              <span className={`wb-domain-receipt-pill wb-domain-receipt-pill--${receipt.undone ? 'undone' : receipt.target}`}>
                {receipt.undone ? '已撤回' : receipt.target === 'adr' ? 'ADR 已落盘' : '术语表已更新'}
              </span>
              <span className="wb-domain-receipt-summary" title={receipt.relativePath}>
                {receipt.summary}
              </span>
            </div>
            <div className="wb-domain-receipt-actions">
              <button
                type="button"
                className="wb-work-mini-btn"
                data-domain-receipt-diff-btn={receipt.receiptId}
                onClick={() => toggleDiff(receipt.receiptId)}
              >
                {diffOpen ? '收起 diff' : '查看 diff'}
              </button>
              {!receipt.undone && onUndoReceipt && !readOnly ? (
                <button
                  type="button"
                  className="wb-work-mini-btn"
                  data-domain-receipt-undo-btn={receipt.receiptId}
                  disabled={readOnly || isUndoing}
                  onClick={() => void handleUndo(receipt.receiptId)}
                >
                  {isUndoing ? '撤回中…' : '一键撤回'}
                </button>
              ) : null}
              {!readOnly ? (
                <button
                  type="button"
                  className="wb-work-mini-btn"
                  data-domain-receipt-open-btn={receipt.receiptId}
                  onClick={() => void handleOpenFile(receipt.relativePath)}
                >
                  打开文件
                </button>
              ) : null}
            </div>
            {diffOpen ? (
              <div className="wb-domain-receipt-diff" data-domain-receipt-diff={receipt.receiptId}>
                <div className="wb-domain-receipt-diff-meta">
                  <code>{receipt.relativePath}</code>
                  {receipt.secondaryPath ? <span> · 同步更新 <code>{receipt.secondaryPath}</code></span> : null}
                  <span>（+{receipt.diff.addedCount} / -{receipt.diff.removedCount}）</span>
                </div>
                <pre className="wb-domain-receipt-diff-pre">
                  {receipt.diff.lines.map((line, index) => (
                    <div key={`${line.kind}-${index}`} className={`wb-diff-line wb-diff-line--${line.kind}`}>
                      {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                      {line.text || ' '}
                    </div>
                  ))}
                </pre>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
