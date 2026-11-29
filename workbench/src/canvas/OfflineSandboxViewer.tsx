/**
 * Reusable Offline Sandboxed HTML Viewer (Spec #33, ADR-0005, Ticket #45; shared by Ticket #46 `/teach`).
 *
 * Security invariants:
 *   - Renders `<iframe sandbox="allow-scripts">` ONLY (never `allow-same-origin`).
 *   - Consumes host-assembled offline HTML with strict zero-network CSP and bundled MIT Mermaid.
 *   - Accepts ONLY the 3 whitelisted postMessage schemas (`audit:select-candidate`,
 *     `teach:navigate-local`, `teach:submit-quiz-summary`); drops all unknown/invalid payloads fail-closed.
 *   - Intercepts external links via per-mount nonce and asks user confirmation before opening in OS browser.
 */
import { useEffect, useRef, useState } from 'react';
import {
  OFFLINE_SANDBOX_IFRAME_ATTR,
  dispatchSandboxWindowMessage,
  openConfirmedExternalUrlApi,
  type AuditSelectCandidateMessage,
  type TeachNavigateLocalMessage,
  type TeachSubmitQuizSummaryMessage,
} from '../lib/phytory-offline-sandbox.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';

export interface OfflineSandboxViewerProps {
  mode: 'audit' | 'teach';
  title: string;
  reportId: string;
  workspaceId: string | null;
  relativePath?: string;
  assembledHtml: string;
  bridgeNonce: string;
  variant?: 'drawer' | 'pinned' | 'inline';
  isRuntimeTemporary?: boolean;
  onArchive?: () => Promise<void>;
  onPinToCanvas?: () => void;
  onOpenInDrawer?: () => void;
  onSelectCandidate?: (message: AuditSelectCandidateMessage) => void;
  onTeachNavigateLocal?: (message: TeachNavigateLocalMessage) => void;
  onTeachSubmitQuizSummary?: (message: TeachSubmitQuizSummaryMessage) => void;
}

export function OfflineSandboxViewer({
  mode,
  title,
  reportId,
  workspaceId,
  relativePath,
  assembledHtml,
  bridgeNonce,
  variant = 'drawer',
  isRuntimeTemporary = false,
  onArchive,
  onPinToCanvas,
  onOpenInDrawer,
  onSelectCandidate,
  onTeachNavigateLocal,
  onTeachSubmitQuizSummary,
}: OfflineSandboxViewerProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const notify = useWorkbench((s) => s.notify);
  const requestConfirm = useWorkbench((s) => s.requestConfirm);
  const [droppedCount, setDroppedCount] = useState(0);
  const [lastExternalUrl, setLastExternalUrl] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  const handlersRef = useRef({
    onSelectCandidate,
    onTeachNavigateLocal,
    onTeachSubmitQuizSummary,
  });
  handlersRef.current = {
    onSelectCandidate,
    onTeachNavigateLocal,
    onTeachSubmitQuizSummary,
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow ?? null;
      dispatchSandboxWindowMessage(
        { source: event.source, data: event.data },
        {
          expectedSource: iframeWindow,
          bridgeNonce,
          onSelectCandidate: (msg) => handlersRef.current.onSelectCandidate?.(msg),
          onTeachNavigateLocal: (msg) => handlersRef.current.onTeachNavigateLocal?.(msg),
          onTeachSubmitQuizSummary: (msg) => handlersRef.current.onTeachSubmitQuizSummary?.(msg),
          onExternalLinkRequest: (req) => {
            setLastExternalUrl(req.url);
            void requestConfirm({
              title: '在系统浏览器打开外部链接',
              message: `离线沙箱拦截了外部链接「${req.label}」。确认后将交由系统浏览器打开：\n${req.url}`,
              confirmLabel: '确认在系统浏览器打开',
              cancelLabel: '取消',
              defaultFocus: 'cancel',
            }).then(async (accepted: boolean) => {
              if (!accepted) return;
              try {
                const res = await openConfirmedExternalUrlApi(req.url);
                notify('info', res.opened ? `已在系统浏览器打开：${req.hostname}` : `已确认外部链接：${req.url}`);
              } catch (error) {
                notify('error', error instanceof Error ? error.message : String(error));
              }
            });
          },
          onRejected: () => {
            setDroppedCount((count) => count + 1);
          },
        },
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [bridgeNonce, requestConfirm, notify]);

  const handleOpenOriginalInBrowser = async () => {
    if (!workspaceId || !relativePath) {
      notify('error', '缺少本地工作区或文件路径，无法用系统浏览器打开原文件');
      return;
    }
    try {
      const res = await openPhytoryWorkspaceFile(workspaceId, relativePath);
      notify(
        'info',
        res.opened
          ? `已请求系统浏览器打开原文件：${res.relativePath}`
          : `请在系统浏览器打开原文件：${res.absolutePath ?? res.relativePath}`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleArchiveClick = async () => {
    if (!onArchive || archiving) return;
    setArchiving(true);
    try {
      await onArchive();
    } finally {
      setArchiving(false);
    }
  };

  return (
    <section
      className={`wb-offline-sandbox wb-offline-sandbox--${variant} nodrag nopan`}
      data-offline-sandbox-viewer=""
      data-sandbox-mode={mode}
      data-sandbox-report-id={reportId}
      data-sandbox-dropped-count={String(droppedCount)}
      {...(lastExternalUrl ? { 'data-sandbox-last-external-url': lastExternalUrl } : {})}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="wb-offline-sandbox-head">
        <div className="wb-offline-sandbox-meta">
          <span className="wb-offline-sandbox-pill">离线沙箱 · 零外网</span>
          <strong className="wb-offline-sandbox-title" title={title}>{title}</strong>
          {relativePath ? (
            <code className="wb-offline-sandbox-path" title={relativePath}>{relativePath}</code>
          ) : null}
        </div>
        <div className="wb-offline-sandbox-actions">
          {isRuntimeTemporary && onArchive ? (
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-sandbox-archive-btn=""
              disabled={archiving}
              onClick={() => void handleArchiveClick()}
            >
              {archiving ? '归档中…' : '归档到 .phytory/artifacts/audits/'}
            </button>
          ) : null}
          {variant !== 'pinned' && onPinToCanvas ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-sandbox-pin-btn=""
              onClick={onPinToCanvas}
            >
              钉到画布预览
            </button>
          ) : null}
          {variant === 'pinned' && onOpenInDrawer ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-sandbox-open-drawer-btn=""
              onClick={onOpenInDrawer}
            >
              右侧抽屉展开
            </button>
          ) : null}
          {relativePath ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-sandbox-open-browser-btn=""
              onClick={() => void handleOpenOriginalInBrowser()}
            >
              系统浏览器打开原文件
            </button>
          ) : null}
        </div>
      </header>
      <iframe
        ref={iframeRef}
        className="wb-offline-sandbox-iframe"
        sandbox={OFFLINE_SANDBOX_IFRAME_ATTR}
        srcDoc={assembledHtml}
        title={title}
        data-offline-sandbox-iframe=""
        data-sandbox-mode={mode}
        data-sandbox-report-id={reportId}
      />
    </section>
  );
}
