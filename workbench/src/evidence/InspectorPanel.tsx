import { writeClipboardText } from '../lib/browser-compat.ts';
import { useRequestConfirmation } from './RequestConfirmation.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { inspectorSelection, type InspectorAttemptView } from '../lib/evidence/inspector.ts';
import {
  AuditHashUnavailableError,
  assertAuditExportAllowed,
  buildAuditBundle,
  downloadAuditBundle,
  summarizeFindings,
} from '../lib/evidence/audit.ts';
import { deliveryMessage, handOffQuestion } from '../lib/request-handoff.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from '../canvas/icons.tsx';
import { EvidenceSpecimen } from './EvidenceSpecimen.tsx';
import { ReturnToVerification } from '../canvas/VerificationSourceNavigation.tsx';
import { ReturnToEvidenceLocator, useLocatedResearchRecord, useResearchLocationFocus } from '../canvas/ResearchEvidenceLocator.tsx';
import { acceptedAnswerReading, researchNodeIdentity } from '../lib/evidence/verification-reference.ts';
import { getDomainApiBase } from '../lib/domain-extensions.ts';

type CheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'done'; text: string }
  | { status: 'error'; text: string };

type AuditState =
  | { status: 'idle' }
  | { status: 'blocked' | 'done' | 'error'; text: string; hash?: string };

function Attempts({ attempts }: { attempts: InspectorAttemptView[] }) {
  if (!Array.isArray(attempts) || attempts.length === 0) {
    return <div className="wb-inspector-note">没有记录答案校验尝试。</div>;
  }
  return (
    <div className="wb-inspector-attempts">
      {attempts.map((attempt) => (
        <div key={attempt.index} className={`wb-inspector-attempt${attempt.ok ? '' : ' is-bad'}`} data-inspector-attempt={attempt.index}>
          <div className="wb-inspector-attempt-head">
            <span>attempt #{attempt.index}</span>
            <span>{attempt.ok ? 'ok' : '未通过'}</span>
          </div>
          {attempt.code ? <div className="wb-inspector-code">{attempt.code}</div> : null}
          {attempt.message ? <div className="wb-inspector-code">{attempt.message}</div> : null}
          {attempt.diff.length > 0 ? (
            <table className="wb-inspector-diff">
              <thead><tr><th>path</th><th>修复前</th><th>修复后</th></tr></thead>
              <tbody>
                {attempt.diff.map((entry) => (
                  <tr key={entry.path}>
                    <td>{entry.path}</td>
                    <td>{typeof entry.before === 'string' ? entry.before : JSON.stringify(entry.before)}</td>
                    <td>{typeof entry.after === 'string' ? entry.after : JSON.stringify(entry.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <details>
            <summary>原始记录</summary>
            <pre className="wb-inspector-raw" tabIndex={0}>{attempt.raw}</pre>
            {attempt.attemptedAnswer !== null ? (
              <pre className="wb-inspector-raw" tabIndex={0}>{JSON.stringify(attempt.attemptedAnswer, null, 2)}</pre>
            ) : null}
          </details>
        </div>
      ))}
    </div>
  );
}

/**
 * The validation inspector, docked inside the native canvas. It reads the one
 * `inspectorSelection` projection and the one `EvidenceSpecimen` renderer; it
 * never reformats a stat or invents a status.
 */
export function InspectorPanel({ onClose, onReturnRequest }: { onClose: () => void; onReturnRequest?: (nodeId: string) => void }) {
  const selectedId = useWorkbench((state) => state.selectedId);
  const located = useLocatedResearchRecord(selectedId);
  const inspector = useRef<HTMLElement>(null);
  useResearchLocationFocus(inspector, located?.nonce);
  const savedEvidence = useWorkbench((state) => state.focusRequest?.id === state.selectedId && state.focusRequest?.savedEvidence === true);
  const focusRequest = useWorkbench((state) => state.focusRequest);
  const nodes = useWorkbench((state) => state.nodes);
  const setRoute = useWorkbench((state) => state.setRoute);
  const readOnly = useWorkbench((state) => state.readOnly);
  const requestConfirm = useWorkbench((state) => state.requestConfirm);
  const notify = useWorkbench((state) => state.notify);
  const createRequestNode = useWorkbench((state) => state.createRequestNode);
  const focusEvidence = useWorkbench((state) => state.focusEvidence);
  const startPresentation = useWorkbench((state) => state.startPresentation);
  const projectId = useWorkbench((state) => (state.source === 'project' ? state.projectId : null));
  const source = useWorkbench((state) => state.source);
  const node = selectedId === null ? undefined : nodes.find((candidate) => candidate.id === selectedId);
  const record = node?.data.record ?? null;
  const researchIdentity = useMemo(() => node ? researchNodeIdentity(node, nodes, projectId) : null, [node, nodes, projectId]);
  const reading = researchIdentity?.reading ?? null;
  const reference = researchIdentity?.reference ?? null;
  const readingIdentity = researchIdentity?.identityLabel ?? '已接收回答';
  const locator = located?.navigation.locator;
  const validation = node?.data.validationRecord ?? record?.validation;
  const selection = node === undefined
    ? null
    : inspectorSelection({
      id: node.id,
      data: {
        question: node.data.question,
        evidence: record ?? undefined,
        validation: validation ?? undefined,
      },
    });
  const [check, setCheck] = useState<CheckState>({ status: 'idle' });
  const [audit, setAudit] = useState<AuditState>({ status: 'idle' });
  const [copied, setCopied] = useState(false);
  const [replayStatus, setReplayStatus] = useState<string | null>(null);
  const replayLock = useRef(false);
  const { confirmRequest, requestDialog } = useRequestConfirmation();

  useLayoutEffect(() => {
    const panel = inspector.current;
    if (!panel || !savedEvidence || !reading || !focusRequest || focusRequest.verificationVisit || located) return;
    const owner = { projectId, source, selectedId, nonce: focusRequest.nonce, reading: reading.owner, narration: reading.narration };
    const root = panel.getRootNode() as Document | ShadowRoot;
    const previousFocus = root.activeElement;
    let observer: MutationObserver | undefined;
    const focusReading = () => {
      const state = useWorkbench.getState();
      if (state.switchingProject || state.source !== owner.source
        || (state.source === 'project' ? state.projectId : null) !== owner.projectId || state.selectedId !== owner.selectedId
        || state.focusRequest?.nonce !== owner.nonce || state.focusRequest?.savedEvidence !== true) {
        observer?.disconnect();
        return false;
      }
      const current = state.nodes.find(candidate => candidate.id === owner.selectedId);
      const accepted = current ? acceptedAnswerReading(current) : null;
      if (!accepted || accepted.owner !== owner.reading || accepted.narration !== owner.narration) {
        observer?.disconnect();
        return false;
      }
      // If the user has already tabbed/clicked elsewhere while rendering was
      // pending, late surface mounting must not take their focus back.
      if (root.activeElement && root.activeElement !== previousFocus && root.activeElement !== document.body) {
        observer?.disconnect();
        return true;
      }
      // The A2UI renderer mounts asynchronously. Focus only its actual saved
      // interpretation paragraph, never the loading/fallback wrapper.
      const target = panel.querySelector<HTMLElement>('[data-inspector-saved-reader] [data-canvas-reading="interpretation"] [data-specimen-narration]');
      if (!target?.isConnected || target.textContent !== owner.narration) return false;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      observer?.disconnect();
      return true;
    };
    if (!focusReading()) {
      observer = new MutationObserver(focusReading);
      observer.observe(panel, { childList: true, subtree: true, characterData: true });
    }
    return () => observer?.disconnect();
  }, [savedEvidence, focusRequest?.nonce, selectedId, projectId, source, record, located?.nonce]);

  useEffect(() => {
    setCheck({ status: 'idle' });
    setAudit({ status: 'idle' });
    setCopied(false);
    setReplayStatus(null);
  }, [selectedId]);

  if (node === undefined || selection === null) return null;

  const runCheck = async () => {
    if (record === null || selection.actions.canCheck !== true) return;
    const apiBase = getDomainApiBase();
    if (!apiBase) {
      setCheck({ status: 'error', text: '当前未加载领域数据服务，无法核对数据集版本' });
      return;
    }
    setCheck({ status: 'checking' });
    try {
      const response = await fetch(`${apiBase}/dataset/version`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json() as { dataset_version?: string };
      const current = payload.dataset_version;
      if (!current) throw new Error('dataset version response is empty');
      const pin = record.datasetVersion ?? record.provenance?.datasetVersion ?? 'not_recorded';
      setCheck({
        status: 'done',
        text: current === pin
          ? `dataset ${current} 与记录 pin 一致`
          : `记录 pin ${pin}；当前 dataset ${current}（未改写旧记录）`,
      });
    } catch (error) {
      setCheck({ status: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  const replay = async () => {
    if (record === null || selection.actions.canReplay !== true || replayLock.current) return;
    replayLock.current = true;
    const question = node.data.question.trim() !== '' ? node.data.question : selection.finding;
    try {
      const target = await confirmRequest({ title: '确认重跑目标（dsh）', question,
        datasetVersion: record.datasetVersion ?? record.provenance?.datasetVersion ?? null,
        consequence: '重跑会创建浏览器请求节点。旧证据保持不变；新结果须经 dsh 校验，数据版本以新结果为准。' });
      if (target === null) return;
      const newId = createRequestNode(question, { fromNodeId: node.id, replayOf: node.id });
      useWorkbench.getState().focusNode(node.id);
      useWorkbench.getState().markRequestDelivery(newId, 'pending', target.kind === 'session' ? target.session.id : null);
      const result = await handOffQuestion(question, target);
      useWorkbench.getState().markRequestDelivery(newId, result.delivery, result.sessionId);
      setReplayStatus(deliveryMessage(result));
    } finally {
      replayLock.current = false;
    }
  };

  const copy = async () => {
    if (selection.citation === '' || !selection.actions.canCopy) return;
    try {
      await writeClipboardText(selection.citation);
      setCopied(true);
      notify('success', '引用已复制。');
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setCopied(false);
    }
  };

  const exportAudit = async () => {
    if (record === null || !selection.actions.canExport) return;
    setAudit({ status: 'idle' });
    const nodeInput = { id: node.id, question: node.data.question, response: node.data.response };
    try {
      const first = await buildAuditBundle(record, { node: nodeInput });
      const scan = first.privacy.sensitivePathScan;
      if (scan.status === 'found') {
        const confirmed = await requestConfirm({
          title: '审计包包含疑似绝对路径',
          message: `${scan.findings.length} 个字段含疑似绝对路径（原文不会被改写）：\n\n${summarizeFindings(scan.findings)}\n\n继续导出会让这些路径出现在 JSON 中。是否继续？`,
          confirmLabel: '仍然导出',
          cancelLabel: '取消',
        });
        if (!confirmed) {
          const text = `已阻止导出：${scan.findings.length} 个字段含疑似绝对路径（首个：${scan.findings[0]?.path ?? '未知'}）`;
          setAudit({ status: 'blocked', text });
          notify('error', text);
          return;
        }
        const acknowledged = await buildAuditBundle(record, { node: nodeInput, acknowledgeSensitivePaths: true });
        assertAuditExportAllowed(acknowledged);
        downloadAuditBundle(acknowledged);
        setAudit({ status: 'done', text: '已导出审计包（SHA-256 已签；路径已确认）。', hash: acknowledged.hash });
        notify('success', '审计包已导出；已确认路径字段。');
        return;
      }
      assertAuditExportAllowed(first);
      downloadAuditBundle(first);
      setAudit({ status: 'done', text: '已导出审计包（SHA-256 已签，未发现已知路径 metadata）。', hash: first.hash });
      notify('success', '审计包已导出。');
    } catch (error) {
      if (error instanceof AuditHashUnavailableError) {
        const text = '当前环境不支持 Web Crypto SHA-256，已拒绝导出；FNV 仅防损坏，不能替代审计 hash。';
        setAudit({ status: 'error', text });
        notify('error', text);
        return;
      }
      const text = `审计导出失败：${error instanceof Error ? error.message : String(error)}`;
      setAudit({ status: 'error', text });
      notify('error', text);
    }
  };

  const returnToRequest = () => {
    const state = useWorkbench.getState();
    if (!reference || state.switchingProject || state.projectId !== projectId || state.selectedId !== node.id) return;
    const matches = state.nodes.filter(candidate => candidate.id === node.id);
    const identity = matches.length === 1 ? researchNodeIdentity(matches[0], state.nodes, state.projectId) : null;
    const current = identity?.reference;
    if (!current || current.owner !== reference.owner || identity?.identityLabel !== readingIdentity) {
      state.notify('info', '原请求已变化或无法准确定位；留存原文仍可阅读。');
      return;
    }
    if (onReturnRequest) onReturnRequest(current.requestNodeId);
    else state.focusNode(current.requestNodeId);
  };

  return (
    <aside ref={inspector} className="wb-inspector" data-inspector-panel="" data-inspector-node={node.id} aria-label="证据验证"
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement).closest('dialog')) {
          event.preventDefault();
          onClose();
        }
      }}>
      {requestDialog}
      <header className="wb-inspector-head">
        <div>
          <div className="wb-inspector-kicker">证据验证</div>
          <div className="wb-inspector-title">{reading || researchIdentity?.collection ? researchIdentity?.displayName : selection.finding}</div>
        </div>
        <div className="wb-inspector-head-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            title="在证据索引中查看"
            onClick={() => setRoute('evidence')}
          >
            <Icon name="book" /><span>索引</span>
          </button>
          <button type="button" className="wb-icon-btn" aria-label="关闭验证面板" title="关闭" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
      </header>
      <div className="wb-inspector-body">
        {focusRequest?.verificationVisit && <ReturnToVerification />}
        {reading || researchIdentity?.publication ? <section className="wb-inspector-section" aria-label={`${readingIdentity}与原请求`} data-answer-navigation={node.id}>
          <p>{readingIdentity}{reading ? ` · 已接收原文 · ${reading.condition} · ${reading.pair}` : ' · 已核对原生发表回执'}</p>
          {reference ? <>
            <button type="button" className="wb-toolbar-btn" data-answer-return-request={reference.requestNodeId}
              aria-label={`${researchIdentity?.requestLabel}：${researchIdentity?.label}`} onClick={returnToRequest}>{researchIdentity?.requestLabel}</button>
            <details data-specimen-original-question=""><summary>查看本次原问题</summary><div className="wb-verification-statement">{reference.question || '原问题未记录'}</div></details>
          </> : <p role="status">现有回执无法唯一定位{researchIdentity?.originLabel ?? '此回答'}的原请求。</p>}
        </section> : null}
        {located && locator ? <section data-research-publication={locator.binding.publicationCallId}>
          <p data-research-located={locator.target.kind === 'publication' ? 'publication' : undefined}
            tabIndex={locator.target.kind === 'publication' ? -1 : undefined}>原生发表 {locator.binding.publicationCallId}</p>
          <ReturnToEvidenceLocator navigation={located.navigation} />
        </section> : null}
        {record !== null ? (
          <div key={JSON.stringify([node.id, record.id])} data-inspector-saved-reader={node.id}>
            <EvidenceSpecimen record={record} variant="full" savedEvidence={savedEvidence} answerNodeId={node.id} showOriginalQuestion={!reference}
              locatedRow={locator?.target.kind === 'evidence-row' ? locator.target.row : undefined} />
          </div>
        ) : (
          <div className="wb-inspector-failed" data-inspector-failed="">
            <div className="wb-inspector-seals">
              <span className="wb-seal-chip is-bad">{selection.validationText}</span>
              <span className="wb-seal-chip">没有 primary record</span>
            </div>
            <h2>{selection.finding}</h2>
            <p>{selection.boundary}</p>
          </div>
        )}

        <section className="wb-inspector-section">
          <h3>验证与修复 attempts</h3>
          <Attempts attempts={selection.attempts} />
        </section>

        <section className="wb-inspector-section">
          <h3>审计与动作</h3>
          <div className="wb-inspector-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { void runCheck(); }}
              disabled={readOnly || !selection.actions.canCheck || check.status === 'checking'}
              data-inspector-check=""
            >
              <Icon name="refresh" />{check.status === 'checking' ? '检查中…' : '检查新鲜度'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { void copy(); }}
              disabled={!selection.actions.canCopy}
              data-inspector-copy=""
            >
              <Icon name="copy-clipboard" />{copied ? '已复制' : '复制引用'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { void exportAudit(); }}
              disabled={!selection.actions.canExport}
              data-inspector-export=""
            >
              <Icon name="file" />导出审计包
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => {
                if (record !== null) focusEvidence(record.id, projectId);
              }}
              disabled={record === null}
              data-inspector-index=""
              title="在证据索引中定位这条记录（只读投影）"
            >
              <Icon name="layout" />在表中查看
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => startPresentation(node.id)}
              data-inspector-present=""
              title="只读大屏演示"
            >
              <Icon name="book" />只读演示
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={readOnly || !selection.actions.canReplay}
              title={selection.actions.canReplay
                ? '创建重跑节点并在 dsh 会话中触发一次 agent 调用；旧证据不变'
                : 'fixture 或失败回合不能重跑'}
              onClick={() => { void replay(); }}
              data-inspector-replay=""
              data-inspector-replay-ready={selection.actions.canReplay ? 'true' : 'false'}
            >
              <Icon name="refresh" />准备重跑（dsh）
            </button>
          </div>
          {check.status === 'done' ? <div className="wb-inspector-note" data-inspector-check-result="ok">{check.text}</div> : null}
          {check.status === 'error' ? <div className="wb-inspector-note is-bad" data-inspector-check-result="error">{check.text}</div> : null}
          {audit.status !== 'idle' ? (
            <div
              className={`wb-inspector-note${audit.status === 'error' || audit.status === 'blocked' ? ' is-bad' : ''}`}
              role="status"
              data-audit-status={audit.status}
              data-audit-hash={audit.hash ?? ''}
            >
              {audit.text}
            </div>
          ) : null}
          {replayStatus ? <div className="wb-inspector-note" data-inspector-replay-status="">{replayStatus}</div> : null}
          {selection.fixture ? <div className="wb-inspector-note">离线样例：不可引用/导出为论文证据。</div> : null}
          {selection.validationState === 'failed' ? <div className="wb-inspector-note is-bad">未通过校验，不可作为证据。</div> : null}
        </section>
      </div>
    </aside>
  );
}
