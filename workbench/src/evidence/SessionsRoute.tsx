import { writeClipboardText } from '../lib/browser-compat.ts';
import { useActionConfirmation } from './RequestConfirmation.tsx';
import { sessionLabel } from '../lib/session-label.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  listSessions,
  hostRejected,
  openDshSession,
  openHostChat,
  readSessionLog,
  type HostSession,
} from '../lib/host-bridge.ts';
import { traceSummary, type TraceRow } from '../lib/trace.ts';
import { parseSessionJsonl, type ParsedSession, type SessionTurn } from '../lib/session-turns.ts';
import { Icon } from '../canvas/icons.tsx';
import {
  answerApproval,
  forkSession,
  injectSession,
  streamAgentTurn,
  type AgentApproval,
} from '../lib/agent-stream.ts';
import { updateCanvasProject, useWorkbench } from '../store.ts';
import { copySessionTurns } from '../lib/session-copies.ts';
import {
  currentSessionCopyVisit,
  readSessionCopyTargets,
  returnFromSessionCopyVisit,
  setSessionCopyTarget,
} from '../lib/session-copies.ts';
import { settleSessionCopies } from '../lib/session-copy-runtime.ts';
import { takeQueuedChatPromptForEmptyDraft } from '../lib/chat-drafts.ts';

function whenOf(session: HostSession): string {
  const value = session.createdAt ?? session.mtime;
  if (value === null) return '时间未记录';
  return new Date(value).toLocaleString();
}

function roleLabel(role: TraceRow['role']): string {
  if (role === 'user') return '用户';
  if (role === 'assistant') return '助手';
  if (role === 'tool') return '工具';
  if (role === 'turn') return '回合';
  if (role === 'system') return '系统';
  return '事件';
}

/** Native session atlas + read-only trace. Chat itself stays dsh's own chat;
 *  this route lists sessions, reads their logs and hands a selected session
 *  back to the host chat through the same-origin bridge message. */
function ApprovalCard({ approval, onAnswer, connected, sessionId }: {
  approval: AgentApproval;
  onAnswer: (body: { outcome?: string; answers?: unknown[] }) => Promise<void>;
  connected: boolean;
  sessionId: string | null;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const locked = useRef(false);
  const submit = async (body: { outcome?: string; answers?: unknown[] }) => {
    if (locked.current || uncertain || !connected) return;
    locked.current = true;
    setPending(true);
    setError(null);
    try { await onAnswer(body); }
    catch (caught) {
      const rejected = hostRejected(caught);
      setUncertain(!rejected);
      setError(`${rejected ? '本地引擎拒绝了本次提交；请求和输入已保留，可核对后重新提交。' : '提交结果未知；可能已处理，请在对话会话核对，不会自动重试。'} ${caught instanceof Error ? caught.message : String(caught)}`);
    } finally { locked.current = false; setPending(false); }
  };
  const disabled = pending || uncertain || !connected;
  const notice = <>
    <p>提交到会话 {sessionId ?? 'not_recorded'} 的请求 {approval.id}；许可可能立即继续执行，不能撤回。</p>
    {pending ? <p role="status" data-approval-pending="">正在等待 host 回执；禁止重复提交。</p> : null}
    {error ? <p role="alert" data-approval-error="">{error}</p> : null}
    {!connected ? <p data-approval-disconnected="">观察流已结束或断开；这只是曾观察到的请求，无法确认本地引擎是否仍在等待。请在对话会话核对。</p> : null}
  </>;
  const questions = approval.questions ?? [];
  const supported = approval.kind === undefined || approval.kind === 'confirm' || (approval.kind === 'form' && questions.length > 0);
  if (!supported || approval.auto === true) return <div className="wb-approval" data-approval-card="" data-approval-id={approval.id} data-approval-kind={approval.kind ?? 'unknown'} data-approval-readonly="">
    <strong>{approval.name}</strong><p>{approval.auto ? '自动策略事件，不是人工许可。' : `不支持的请求类型 ${approval.kind ?? 'unknown'}；只读，请在对话会话处理。`}</p>
    <pre>{approval.query}</pre>{notice}
  </div>;
  if (questions.length > 0) {
    return (
      <div className="wb-approval" data-approval-card="" data-approval-id={approval.id} data-approval-kind="form">
        <div className="wb-approval-head">
          <span className="wb-approval-kicker">需要你的回答</span>
          <span className="wb-approval-tool">{approval.name}</span>
        </div>
        {questions.map((question) => (
          <div key={question.id} className="wb-approval-question">
            {question.header ? <div className="wb-approval-header">{question.header}</div> : null}
            <div>{question.question}</div>
            {question.detail ? <div className="wb-approval-detail">{question.detail}</div> : null}
            <div className="wb-approval-options">
              {question.options.map((option) => {
                const active = (picked[question.id] ?? []).includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    className={`wb-toolbar-btn${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    disabled={disabled}
                    title={option.description}
                    onClick={() => setPicked((current) => {
                      const existing = current[question.id] ?? [];
                      const next = question.multiSelect
                        ? (existing.includes(option.label) ? existing.filter((label) => label !== option.label) : [...existing, option.label])
                        : [option.label];
                      return { ...current, [question.id]: next };
                    })}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {question.custom ? (
              <input
                className="wb-approval-input"
                aria-label={question.question}
                disabled={disabled}
                type={question.secret ? "password" : "text"}
                value={custom[question.id] ?? ''}
                placeholder="也可以自己写"
                onChange={(event) => setCustom((current) => ({ ...current, [question.id]: event.target.value }))}
              />
            ) : null}
          </div>
        ))}
        {notice}
        <div className="wb-approval-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={disabled} data-approval-allow=""
            onClick={() => { void submit({
              answers: questions.map((question) => ({
                id: question.id,
                selected: picked[question.id] ?? [],
                ...(custom[question.id] ? { custom: custom[question.id] } : {}),
              })),
            }); }}
          >
            提交
          </button>
          <button type="button" className="wb-toolbar-btn" disabled={disabled} data-approval-reject="" onClick={() => { void submit({ answers: [] }); }}>
            跳过
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="wb-approval" data-approval-card="" data-approval-id={approval.id} data-approval-kind="confirm">
      <div className="wb-approval-head">
        <span className="wb-approval-kicker">需要你的许可</span>
        <span className="wb-approval-tool">{approval.name}</span>
      </div>
      {approval.reason ? <div className="wb-approval-detail">{approval.reason}</div> : null}
      {approval.query ? <div className="wb-approval-query">{approval.query}</div> : null}
      {approval.arguments ? (
        <details>
          <summary>参数</summary>
          <pre className="wb-approval-args" tabIndex={0}>{approval.arguments}</pre>
        </details>
      ) : null}
      {notice}
        <div className="wb-approval-actions">
        <button type="button" className="wb-toolbar-btn" disabled={disabled} data-approval-allow="" onClick={() => { void submit({ outcome: 'allowed-once' }); }}>
          允许一次
        </button>
        {approval.rule ? (
          <button type="button" className="wb-toolbar-btn" disabled={disabled} data-approval-session="" onClick={() => { void submit({ outcome: 'allowed-session' }); }}>
            本会话允许此步
          </button>
        ) : null}
        <button type="button" className="wb-toolbar-btn wb-toolbar-btn--danger" disabled={disabled} data-approval-reject="" onClick={() => { void submit({ outcome: 'rejected' }); }}>
          拒绝
        </button>
      </div>
    </div>
  );
}

export function SessionsRoute({
  initialSessions = [],
  initialRows = [],
  initialLogText = '',
}: {
  initialSessions?: HostSession[];
  initialRows?: TraceRow[];
  initialLogText?: string;
} = {}) {
  const [sessions, setSessions] = useState<HostSession[]>(initialSessions);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const reading = useWorkbench.getState().reading;
    return reading.session?.id ?? reading.sessions?.id ?? null;
  });
  const rememberReading = useWorkbench((state) => state.rememberReading);
  const readingRestore = useWorkbench((state) => state.readingRestore);
  useEffect(() => {
    const reading = useWorkbench.getState().reading;
    setSelectedId(reading.session?.id ?? reading.sessions?.id ?? null);
  }, [readingRestore]);
  const [rows, setRows] = useState<TraceRow[]>(initialRows);
  const traceRowsRef = useRef<HTMLDivElement>(null);
  const [logText, setLogText] = useState(initialLogText);
  const [parsedSession, setParsedSession] = useState<ParsedSession | null>(() => (
    initialLogText ? parseSessionJsonl(initialLogText, { includeTrace: true }) : null
  ));
  const [loading, setLoading] = useState(true);
  const [traceLoading, setTraceLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const projectId = useWorkbench(state => state.projectId);
  const projects = useWorkbench(state => state.projects);
  const canvasBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const [copyProjectId, setCopyProjectId] = useState(() => currentSessionCopyVisit()?.projectId ?? '');
  const [copySelection, setCopySelection] = useState<number[]>([]);
  const [copySettingsVersion, setCopySettingsVersion] = useState(0);
  const [copyBusy, setCopyBusy] = useState(false);
  const draftKey = JSON.stringify([projectId, selectedId]);
  const draft = useWorkbench(state => state.chatDrafts[draftKey] ?? '');
  const setChatDraft = useWorkbench(state => state.setChatDraft);
  const setDraft = (text: string) => setChatDraft(draftKey, text);
  const selectSession = (id: string) => {
    // Explicitly assign both draft and pending text, preserving occupied targets.
    if (selectedId === null) useWorkbench.getState().assignUnassignedChatDraft(projectId, id);
    setSelectedId(id);
    setCopySelection([]);
    rememberReading({ session: { id } });
  };
  const [sending, setSending] = useState(false);
  const chatLock = useRef(false);
  const [streamOpen, setStreamOpen] = useState(false);
  const [approvalSessionId, setApprovalSessionId] = useState<string | null>(null);
  const [streamText, setStreamText] = useState('');
  const [chatStatus, setChatStatus] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<AgentApproval[]>([]);
  const [injectText, setInjectText] = useState('');
  const { confirmAction, actionDialog } = useActionConfirmation();
  const actionLock = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => { abortRef.current?.abort(); }, []);
  const importSessionTurns = useWorkbench((state) => state.importSessionTurns);
  const setRoute = useWorkbench((state) => state.setRoute);
  const focusNode = useWorkbench((state) => state.focusNode);
  const nodes = useWorkbench((state) => state.nodes);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentRole = useWorkbench((state) => state.agentRole);
  const chatPrompt = useWorkbench((state) => state.chatPrompts[draftKey] ?? null);
  const queueChatPrompt = useWorkbench((state) => state.queueChatPrompt);

  const load = () => {
    setLoading(true);
    setError(null);
    void listSessions()
      .then((result) => {
        setSessions(result.sessions);
        setError(result.error);
        // Preserve a saved missing ID so the UI can explain failed restoration.
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  useEffect(() => {
    const nextDraft = takeQueuedChatPromptForEmptyDraft(useWorkbench.getState().chatDrafts, chatPrompt, draftKey);
    if (nextDraft !== null) {
      setChatDraft(draftKey, nextDraft);
      queueChatPrompt(null, draftKey);
    }
  }, [chatPrompt, queueChatPrompt, setChatDraft, draftKey]);

  const selected = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );
  const summary = useMemo(() => traceSummary(rows), [rows]);
  const parsed = useMemo(
    () => parsedSession ?? parseSessionJsonl(logText, { includeTrace: true }),
    [parsedSession, logText],
  );
  const turns: SessionTurn[] = parsed.turns;
  useEffect(() => {
    const visit = currentSessionCopyVisit();
    if (visit?.sessionId !== selectedId || visit.turn === undefined) return;
    traceRowsRef.current?.querySelector<HTMLElement>(`[data-trace-turn="${visit.turn}"]`)?.scrollIntoView({ block: 'center' });
  }, [rows, selectedId]);
  let copying = false;
  let copySettingsError: string | null = null;
  try { copying = readSessionCopyTargets(localStorage).some(target => target.projectId === copyProjectId && target.sessionId === selectedId); }
  catch (caught) { copySettingsError = caught instanceof Error ? caught.message : String(caught); }
  void copySettingsVersion;

  const copyTurns = async (chosen: SessionTurn[], restore = false) => {
    if (!selected || !copyProjectId || !chosen.length || copyBusy) return;
    setCopyBusy(true);
    try {
      const changed = await updateCanvasProject(copyProjectId, graph => copySessionTurns(graph, selected.id, chosen, { restore, sessionTitle: selected.title }) ?? (restore ? graph : null));
      setImportStatus(changed ? '已将所选问答加入指定画布。' : '指定画布已有这些回合，或当前不可写。');
      if (restore && changed && currentSessionCopyVisit()?.projectId === copyProjectId) {
        const switched = await useWorkbench.getState().switchProject(copyProjectId);
        if (!switched) throw new Error('副本已保存，但未能返回目标画布');
        returnFromSessionCopyVisit();
        setRoute('canvas');
      }
    } catch (caught) { setImportStatus(`复制失败：${caught instanceof Error ? caught.message : String(caught)}`); }
    finally { setCopyBusy(false); }
  };
  const toggleAutoCopy = async () => {
    if (!selected || !copyProjectId || copyBusy) return;
    setCopyBusy(true);
    try {
      const fresh = copying ? [] : parseSessionJsonl(await readSessionLog(selected)).turns;
      const completed = fresh.filter(turn => turn.finished === true);
      setSessionCopyTarget(localStorage, copyProjectId, selected.id, !copying, Math.max(-1, ...completed.map(turn => turn.index)));
      if (copying) await settleSessionCopies(selected.id);
      setCopySettingsVersion(value => value + 1);
      setImportStatus(copying ? '已停止此画布的自动复制，已有问答保留。' : '已开启此画布的自动复制；只复制之后完成的回合。');
    } catch (caught) { setImportStatus(`自动复制设置失败：${caught instanceof Error ? caught.message : String(caught)}`); }
    finally { setCopyBusy(false); }
  };

  useEffect(() => {
    if (selected === null) {
      setParsedSession(null);
      setRows([]);
      setLogText('');
      return;
    }
    let active = true;
    setTraceLoading(true);
    setTraceError(null);
    setParsedSession(null);
    setRows([]);
    setLogText('');
    void readSessionLog(selected)
      .then((text) => {
        if (active) {
          const decoded = parseSessionJsonl(text, { includeTrace: true });
          setParsedSession(decoded);
          setLogText(text);
          setRows(decoded.traceRows ?? []);
          setCopySelection(currentSessionCopyVisit()?.sessionId === selected.id ? []
            : decoded.turns.filter(turn => turn.question.trim() && turn.response.trim()).map(turn => turn.index));
        }
      })
      .catch((caught: unknown) => {
        if (active) setTraceError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (active) setTraceLoading(false);
      });
    return () => { active = false; };
  }, [selected]);

  const openInDsh = () => {
    if (selected === null) return;
    openDshSession(selected.id);
    setStatus('已请求打开该对话会话。');
  };

  const applyLog = (text: string) => {
    const decoded = parseSessionJsonl(text, { includeTrace: true });
    setParsedSession(decoded);
    setLogText(text);
    setRows(decoded.traceRows ?? []);
  };

  const sendChat = async () => {
    const question = draft.trim();
    if (question === '' || chatLock.current || selected?.live !== true || approvals.length > 0) return;
    chatLock.current = true;
    setDraft('');
    setSending(true);
    setStreamText('');
    setChatStatus(null);
    setChatError(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const continueId = selected?.live === true ? selected.id : null;
    setApprovalSessionId(continueId);
    try {
      const result = await streamAgentTurn({
        question,
        sessionId: continueId,
        cwd: selected?.cwd ?? null,
        model: agentModel,
        harness: agentRole === null ? undefined : { extraContext: `Role: ${agentRole.name}\n${agentRole.prompt}` },
        handlers: {
          signal: controller.signal,
          onText: (_chunk, full) => setStreamText(full),
          onSession: (session) => {
            setStreamOpen(true);
            setApprovalSessionId(session);
            setSessions((current) => current.some((entry) => entry.id === session)
              ? current
              : [{ id: session, title: null, cwd: selected?.cwd ?? null, createdAt: Date.now(), mtime: null, seq: null, parentSession: null, live: true }, ...current]);
            selectSession(session);
          },
          onApproval: (approval) => {
            setStreamOpen(true);
            setApprovals((current) => current.some((entry) => entry.id === approval.id) ? current : [...current, approval]);
          },
          onApprovalDecided: (decision) => {
            if (!['allowed-once', 'allowed-session', 'rejected', 'cancelled', 'answered'].includes(decision.outcome)) return;
            setApprovals((current) => current.filter((entry) => entry.id !== decision.id));
            setChatStatus(`${decision.auto ? 'host 自动策略' : 'host 已确认'}：${decision.outcome}（${decision.id}）`);
          },
        },
      });
      setStreamOpen(false);
      const sessionId = result.sessionId;
      if (sessionId === null) throw new Error('agent turn returned no session id');
      selectSession(sessionId);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const session = sessions.find((entry) => entry.id === sessionId)
        ?? { id: sessionId, title: null, cwd: selected?.cwd ?? null, createdAt: Date.now(), mtime: null, seq: null, parentSession: null, live: true };
      const text = await readSessionLog(session);
      applyLog(text);
      setChatStatus('agent 回合完成；可选择回合加入指定画布。');
    } catch (caught) {
      setChatError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      chatLock.current = false;
      setStreamOpen(false);
      setSending(false);
      abortRef.current = null;
    }
  };

  const answer = (approval: AgentApproval) => async (body: { outcome?: string; answers?: unknown[] }) => {
    await answerApproval(approval.id, body);
    setApprovals((current) => current.filter((entry) => entry.id !== approval.id));
    setChatStatus(body.outcome === 'rejected' || body.answers?.length === 0 ? 'host 已确认拒绝/跳过该请求。' : 'host 已确认提交。');
  };

  const fork = async () => {
    if (selected === null || !selected.live || actionLock.current) return;
    actionLock.current = true;
    try {
      const lastTurn = parsed.turns.at(-1)?.turn ?? null;
      if (!await confirmAction({ title: '确认创建分叉会话',
        message: `来源 ${selected.title ?? '未命名会话'} · ${selected.id}，回合 ${lastTurn ?? '尾部'}。将在 host 保存继承此前上下文的子会话；原会话保留，不触发 agent。创建后不能在此撤销。`, confirmLabel: '创建分叉' })) return;
      setActionBusy(true);
      const child = await forkSession(selected.id, lastTurn);
      setSessions((current) => current.some((entry) => entry.id === child)
        ? current
        : [{ id: child, title: null, cwd: selected.cwd, createdAt: Date.now(), mtime: null, seq: null, parentSession: selected.id, live: true }, ...current]);
      selectSession(child);
      setChatStatus(`已从回合 ${lastTurn ?? '尾部'} 分叉到 ${child}。`);
    } catch (caught) {
      setChatError(`${hostRejected(caught) ? 'host 拒绝了分叉。' : '分叉结果未知；先核对 host，不会自动重试。'} ${caught instanceof Error ? caught.message : String(caught)}`);
    } finally { actionLock.current = false; setActionBusy(false); }
  };

  const inject = async () => {
    if (selected === null || !selected.live || injectText.trim() === '' || actionLock.current) return;
    actionLock.current = true;
    const text = injectText.trim();
    try {
      if (!await confirmAction({ title: '确认向对话会话注入上下文',
        message: `目标 ${selected.title ?? '未命名会话'} · ${selected.id}。以下全文将写入该会话上下文，后续模型步骤可见；不唤醒 agent，不能从这里撤回。\n\n${text}`, confirmLabel: '注入上下文' })) return;
      setActionBusy(true);
      await injectSession(selected.id, text);
      setInjectText('');
      setChatStatus('已向会话注入上下文（不唤醒 agent）。');
    } catch (caught) {
      setChatError(`${hostRejected(caught) ? 'host 拒绝了注入，输入已保留。' : '注入结果未知；输入已保留，请先核对会话，不会自动重试。'} ${caught instanceof Error ? caught.message : String(caught)}`);
    } finally { actionLock.current = false; setActionBusy(false); }
  };

  const importTurns = () => {
    const live = useWorkbench.getState();
    if (selected === null || live.readOnly || live.presentation || live.switchingProject) return;
    const result = importSessionTurns(selected.id, turns, { sessionTitle: selected.title });
    if (turns.length === 0) {
      setImportStatus('没有可导入的 Q/A 回合（需要用户消息后跟一个助手回答）。');
      return;
    }
    if (result.added + result.updated === 0) {
      setImportStatus(`这个会话的回合已经导入过（已在 ${result.already}）；为避免重复，未再次导入。`);
      return;
    }
    // Only a new EvidenceRecord is worth leaving the route for. Session text
    // without a record lands on the canvas too, but switching would imply it
    // had been recorded.
    if (result.latestEvidenceId !== null) {
      focusNode(result.latestEvidenceId);
      setRoute('canvas');
      setImportStatus(`已新增 ${result.added} 个回合、${result.evidence} 条证据记录；已在画布选中最新证据节点。`);
      return;
    }
    setImportStatus(`已同步 ${result.added + result.updated} 个回合并放到画布，但没有生成证据记录（只有 submit_answer 成功才会生成）。用轨迹行的「在画布查看」定位。`);
  };

  /** Trace row → canvas handoff. The row knows its harness turn; the imported
   *  node carries it, so no text matching is involved. Reads the live store so
   *  it also works immediately after an import in the same click. */
  const locateRow = (sessionId: string, turn: number | null): boolean => {
    if (turn === null) return false;
    const target = useWorkbench.getState().nodes
      .find((node) => node.data.importSessionId === sessionId && node.data.importTurn === turn)?.id ?? null;
    if (target === null) return false;
    focusNode(target);
    setRoute('canvas');
    return true;
  };

  const copyId = async () => {
    if (selected === null) return;
    try {
      await writeClipboardText(selected.id);
      setStatus('会话 ID 已复制。');
    } catch {
      setStatus('复制失败；请手动选择会话 ID。');
    }
  };

  return (
    <section className="wb-sessions" data-sessions-route="" aria-label="会话地图">
      {actionDialog}
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">会话地图</div>
          <h1>只读会话与轨迹</h1>
          <p>{loading ? '读取对话会话…' : `${sessions.length} 个会话 · 对话由禾络本地引擎承载`}</p>
        </div>
        <div className="wb-index-actions">
          <button type="button" className="wb-toolbar-btn" onClick={load} disabled={loading} data-sessions-refresh="">
            <Icon name="refresh" />刷新
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => { if (!openHostChat()) setError('没有找到新会话入口按钮'); }}
            data-sessions-open-chat=""
          >
            <Icon name="book" />打开对话会话
          </button>
        </div>
      </header>

      {error ? <div className="wb-index-warning" role="alert" data-sessions-error="">{error}</div> : null}
      {status ? <div className="wb-index-note" data-sessions-status="">{status}</div> : null}

      <div className="wb-sessions-grid">
        <div className="wb-sessions-list" data-session-list="">
          {!loading && sessions.length === 0 ? (
            <div className="wb-index-state wb-index-state--stack" data-sessions-empty="">
              <p>还没有可读的对话会话。新建会话后，这里会显示它的只读轨迹。</p>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => { if (!openHostChat()) setError('没有找到新会话入口按钮'); }}
                data-sessions-empty-open-chat=""
              >
                <Icon name="book" />打开对话会话
              </button>
            </div>
          ) : null}
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className={`wb-session-row${session.id === selectedId ? ' is-active' : ''}`}
              data-session-row=""
              data-session-id={session.id}
              data-session-live={session.live ? 'true' : 'false'}
              disabled={sending || actionBusy}
              onClick={() => selectSession(session.id)}
            >
              <span className="wb-session-title">{sessionLabel(session)}</span>
              <span className="wb-session-meta">
                <span className={`wb-pill ${session.live ? 'wb-pill--validated' : 'wb-pill--material'}`}>
                  {session.live ? 'live' : 'disk'}
                </span>
                <span>{whenOf(session)}</span>
              </span>
              <span className="wb-session-cwd">id {session.id}{session.parentSession ? ` · parent ${session.parentSession}` : ''}</span>
            </button>
          ))}
        </div>

        <div className="wb-trace" data-trace="">
          {selected === null ? (
            <div className="wb-index-state" data-session-recovery={selectedId ?? undefined} role="status">{selectedId !== null
              ? `保存的会话 ${selectedId} 当前不可用（${loading ? '列表读取中' : error ? '列表读取失败' : '当前列表未找到'}）；未替换为其他会话。请刷新列表或明确选择另一会话。`
              : '选择一个会话查看只读轨迹。'}</div>
          ) : (
            <>
              <header className="wb-trace-head">
                <div className="wb-trace-title">
                  <span className="wb-trace-kicker">轨迹</span>
                  <strong>{sessionLabel(selected)}</strong>
                  <span className="wb-trace-id">{selected.id}</span>
                </div>
                <div className="wb-inspector-actions">
                  <button type="button" className="wb-toolbar-btn" onClick={openInDsh} data-session-open="">
                    <Icon name="book" />在对话中打开
                  </button>
                  <button type="button" className="wb-toolbar-btn" onClick={() => { void copyId(); }} data-session-copy="">
                    <Icon name="copy-clipboard" />复制 ID
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    onClick={importTurns}
                    disabled={canvasBlocked || turns.length === 0}
                    title="把会话回合导入画布；submit_answer 结果会投影为 EvidenceRecord"
                    data-session-import=""
                  >
                    <Icon name="file" />导入回合
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    onClick={() => { void fork(); }}
                    disabled={!selected.live || actionBusy}
                    title="从尾回合分叉出子会话"
                    data-session-fork=""
                  >
                    <Icon name="chevron-right" />分叉
                  </button>
                </div>
              </header>
              <section className="wb-index-note" data-session-copy="">
                <strong>创建会话副本</strong>
                {currentSessionCopyVisit()?.sessionId === selected.id ? <button type="button" className="wb-toolbar-btn"
                  data-session-copy-return="" onClick={async () => {
                    const visit = currentSessionCopyVisit();
                    if (!visit) return;
                    if (useWorkbench.getState().projectId !== visit.projectId && !await useWorkbench.getState().switchProject(visit.projectId)) {
                      setImportStatus('未能返回原画布，草稿仍保留。'); return;
                    }
                    returnFromSessionCopyVisit(); setRoute('canvas');
                  }}>返回原画布</button> : null}
                <label>目标画布 <select data-session-copy-project="" value={copyProjectId} onChange={event => setCopyProjectId(event.target.value)}>
                  <option value="">请选择目标画布</option>
                  {projects.filter(project => !project.archived).map(project => <option key={project.id} value={project.id}>{project.name ?? project.id}</option>)}
                </select></label>
                <p>选择要带入的问答；其他会话历史不会自动成为上下文。</p>
                {copySettingsError ? <p role="alert">自动复制设置不可读取：{copySettingsError}</p> : null}
                {turns.filter(turn => turn.question.trim() && turn.response.trim()).map(turn => <label key={turn.index}>
                  <input type="checkbox" checked={copySelection.includes(turn.index)} onChange={event => setCopySelection(current => event.target.checked ? [...current, turn.index] : current.filter(index => index !== turn.index))} />
                  第 {turn.turn ?? turn.index + 1} 轮：{turn.question}
                </label>)}
                <div className="wb-inspector-actions">
                  <button type="button" className="wb-toolbar-btn" data-session-copy-create="" disabled={!copyProjectId || !copySelection.length || copyBusy}
                    onClick={() => void copyTurns(turns.filter(turn => copySelection.includes(turn.index)))}>创建会话副本</button>
                  {currentSessionCopyVisit()?.sessionId === selected.id ? <button type="button" className="wb-toolbar-btn" data-session-copy-add="" disabled={copyProjectId !== currentSessionCopyVisit()?.projectId || !copySelection.length || copyBusy}
                    onClick={() => void copyTurns(turns.filter(turn => copySelection.includes(turn.index)), true)}>加入当前副本</button> : null}
                  <button type="button" className="wb-toolbar-btn" data-session-copy-auto="" aria-pressed={copying} disabled={!copyProjectId || copyBusy || copySettingsError !== null}
                    onClick={() => void toggleAutoCopy()}>{copying ? '停止自动复制后续问答' : '自动复制后续问答'}</button>
                </div>
                <p>自动复制默认关闭；设置保存在本浏览器，离开会话页后继续。</p>
              </section>
              <div className="wb-trace-summary" data-trace-summary="">
                <span>{summary.turns} 回合</span>
                <span>{summary.user} 用户</span>
                <span>{summary.assistant} 助手</span>
                <span>{summary.tools} 工具</span>
                <span>{summary.errors} 错误</span>
                <span>{rows.length} 行</span>
              </div>
              <div className="wb-session-inject">
                <input
                  value={injectText}
                  placeholder="注入上下文（不唤醒 agent）"
                  onChange={(event) => setInjectText(event.target.value)}
                  disabled={!selected.live || actionBusy}
                  data-session-inject-text=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  onClick={() => { void inject(); }}
                  disabled={!selected.live || actionBusy || injectText.trim() === ''}
                  data-session-inject=""
                >
                  <Icon name="copy-clipboard" />注入
                </button>
              </div>
              {importStatus ? <div className="wb-index-note" data-session-import-status="">{importStatus}</div> : null}
              {traceLoading ? <div className="wb-index-state">读取会话日志…</div> : null}
              {traceError ? <div className="wb-index-warning" role="alert" data-trace-error="">{traceError}</div> : null}
              {!traceLoading && traceError === null && rows.length === 0 ? (
                <div className="wb-index-state" data-trace-empty="">日志没有可显示的事件。</div>
              ) : null}
              <div ref={traceRowsRef} className="wb-trace-rows" tabIndex={0} aria-label="会话轨迹">
                {rows.map((row) => {
                  const nodeId = row.turn === null || selected === null
                    ? null
                    : nodes.find((node) => node.data.importSessionId === selected.id && node.data.importTurn === row.turn)?.id ?? null;
                  return (
                  <div
                    key={`${row.index}-${row.seq ?? 'x'}`}
                    className={`wb-trace-row is-${row.role}${row.status === 'error' ? ' is-error' : ''}`}
                    data-trace-row=""
                    data-trace-role={row.role}
                    data-trace-type={row.type}
                    data-trace-status={row.status ?? ''}
                    data-trace-turn={row.turn ?? undefined}
                    data-trace-node={nodeId ?? ''}
                  >
                    <div className="wb-trace-row-head">
                      <span className={`wb-trace-role is-${row.role}`}>{roleLabel(row.role)}</span>
                      <span className="wb-trace-type">{row.title}</span>
                      {row.seq !== null ? <span className="wb-trace-seq">seq {row.seq}</span> : null}
                      {row.turn === null ? null : nodeId === null ? (
                        <button
                          type="button"
                          className="wb-link-btn wb-trace-handoff"
                          disabled={canvasBlocked}
                          onClick={() => {
                            if (selected === null) return;
                            importTurns();
                            locateRow(selected.id, row.turn);
                          }}
                          title="把这个会话的回合同步到画布，再定位到这一回合"
                          data-trace-import-view=""
                        >
                          导入并查看
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="wb-link-btn wb-trace-handoff"
                          onClick={() => { if (selected !== null) locateRow(selected.id, row.turn); }}
                          data-trace-open-canvas=""
                        >
                          在画布查看
                        </button>
                      )}
                    </div>
                    {row.text !== '' ? <pre className="wb-trace-text" tabIndex={0}>{row.text}</pre> : null}
                  </div>
                  );
                })}
              </div>
            </>
          )}

          <div className="wb-chat" data-chat="">
            <div className="wb-chat-head">
              <strong>对话 · {agentModel}{agentRole ? ` · ${agentRole.name}` : ''}</strong>
              <button type="button" className={`wb-toolbar-btn${copying ? ' is-active' : ''}`} data-chat-mirror=""
                aria-pressed={copying} disabled={!selected || !copyProjectId || copyBusy || copySettingsError !== null} onClick={() => void toggleAutoCopy()}
                title="对上方选定的会话和画布启停后续问答的自动复制">
                <Icon name="refresh" />{copying ? '停止自动复制后续问答' : '自动复制后续问答'}
              </button>
            </div>
            <p data-chat-destination="">{selected?.live ? `目标 ${selected.title ?? '未命名会话'} · ${selected.id}；发送将在本地引擎执行，无法在此撤回，可能消耗模型额度。` : '先明确选择活跃会话，或使用上方手动入口。'} dataset 随会话结果记录；本页未读取版本。</p>
            {approvals.map((approval) => (
              <ApprovalCard key={approval.id} approval={approval} connected={streamOpen} sessionId={approvalSessionId} onAnswer={answer(approval)} />
            ))}
            {streamText !== '' ? (
              <div className="wb-chat-stream" data-chat-stream="">
                <span className="wb-chat-role">assistant</span>
                <pre tabIndex={0}>{streamText}</pre>
              </div>
            ) : null}
            {chatStatus ? <div className="wb-index-note" data-chat-status="">{chatStatus}</div> : null}
            {chatError ? <div className="wb-index-warning" role="alert" data-chat-error="">{chatError}</div> : null}
            {chatPrompt ? <div className="wb-index-note" data-chat-pending-prompt="">
              <p>其他视图带入了内容；当前未发送文本已保留。</p>
              <pre>{chatPrompt}</pre>
              <button type="button" className="wb-toolbar-btn" data-chat-append-prompt=""
                onClick={() => { setDraft(`${draft}${draft ? '\n\n' : ''}${chatPrompt}`); queueChatPrompt(null, draftKey); }}>追加到当前文本</button>
              <button type="button" className="wb-toolbar-btn" onClick={() => queueChatPrompt(null, draftKey)}>忽略带入内容</button>
            </div> : null}
            <div className="wb-chat-composer">
              <textarea
                value={draft}
                rows={3}
                placeholder={selected?.live !== true ? '先选择活跃会话；新会话请使用上方入口' : '继续所选会话；实际观察到的审批会显示在上方'}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void sendChat();
                  }
                }}
                data-chat-input=""
              />
              <div className="wb-chat-actions">
                <button type="button" className="wb-toolbar-btn" onClick={() => { void sendChat(); }} disabled={draft.trim() === '' || sending || selected?.live !== true || approvals.length > 0} data-chat-send="">
                  <Icon name="refresh" />{sending ? '运行中…' : '发送'}
                </button>
                {sending ? (
                  <button type="button" className="wb-toolbar-btn wb-toolbar-btn--danger" onClick={() => abortRef.current?.abort()} data-chat-stop="">
                    停止
                  </button>
                ) : null}
                <span className="wb-chat-hint">Enter 发送 · Shift+Enter 换行。未发送文本随当前画布和会话保留，刷新页面后清空。</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
