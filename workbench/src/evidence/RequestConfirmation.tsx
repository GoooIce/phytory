import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { listLiveSessions, type HostSession } from '../lib/host-bridge.ts';
import { sessionLabel } from '../lib/session-label.ts';
import type { RequestTarget } from '../lib/request-handoff.ts';
import { researchQuestionIdentityIssues } from '../lib/structured-research/index.ts';
import { CanvasResearchSurface, type CanvasResearchReading } from '../canvas/CanvasResearchSurface.tsx';

export interface RequestConfirmationOptions {
  title?: string;
  question: string;
  datasetVersion: string | null;
  consequence?: string;
  preferredSessionId?: string | null;
}
interface ActionOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  preview?: { facts: { label: string; value: string }[]; input: string; consequence: string;
    criterion?: { owner: string; value: Extract<CanvasResearchReading, { kind: 'criterion' }> };
    contextSources?: { owner: string; value: Extract<CanvasResearchReading, { kind: 'contextSources' }> } };
}
interface Pending extends ActionOptions {
  owner?: string;
  request?: RequestConfirmationOptions;
  resolve: (value: RequestTarget | boolean | null) => void;
}

export function canRestoreConfirmationFocus(
  active: boolean,
  currentOwner: string | undefined,
  pendingOwner: string | undefined,
): boolean {
  return active && currentOwner === pendingOwner;
}

function Confirmation({ pending, finish, canRestoreFocus }: { pending: Pending; finish: (value: RequestTarget | boolean | null) => void; canRestoreFocus: () => boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [sessions, setSessions] = useState<HostSession[]>([]);
  const [loading, setLoading] = useState(Boolean(pending.request));
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState(() => {
    const preferred = pending.request?.preferredSessionId?.trim();
    return preferred ? `session:${preferred}` : '';
  });
  const canRestoreFocusRef = useRef(canRestoreFocus);
  const hasPreview = Boolean(pending.preview);
  const hasPreviewRef = useRef(hasPreview);
  useLayoutEffect(() => {
    canRestoreFocusRef.current = canRestoreFocus;
    hasPreviewRef.current = hasPreview;
  });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const root = dialog.getRootNode() as Document | ShadowRoot;
    const previous = root.activeElement;
    dialog.showModal();
    if (hasPreviewRef.current) dialog.querySelector<HTMLButtonElement>('[data-confirm-cancel]')?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (canRestoreFocusRef.current() && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!pending.request) return;
    let active = true;
    const preferred = pending.request.preferredSessionId?.trim() || null;
    void listLiveSessions().then((items) => {
      if (!active) return;
      setSessions(items);
      setChoice((current) => {
        if (current) return current;
        if (preferred && items.some((session) => session.id === preferred)) return `session:${preferred}`;
        const hostCurrent = window.__dshThoughtDagHost?.currentSession?.()?.id?.trim() || null;
        if (hostCurrent && items.some((session) => session.id === hostCurrent)) return `session:${hostCurrent}`;
        if (items.length > 0) return `session:${items[0].id}`;
        return 'manual';
      });
    })
      .catch(() => {
        if (!active) return;
        setError('会话列表读取失败；可取消后重新选择，或使用 dsh 手动入口。');
        setChoice((current) => current || 'manual');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [pending.request]);
  const preferredId = pending.request?.preferredSessionId?.trim() || null;
  const preferredFallback: HostSession | undefined = preferredId && !sessions.some((session) => session.id === preferredId)
    ? { id: preferredId, title: '原目标会话', cwd: null, createdAt: null, mtime: null, seq: null, live: false }
    : undefined;
  const allSessions = preferredFallback ? [preferredFallback, ...sessions] : sessions;
  const selected = allSessions.find((session) => choice === `session:${session.id}`);
  const manual = choice === 'manual';
  const identityIssues = pending.request ? researchQuestionIdentityIssues(pending.request.question) : [];
  const valid = identityIssues.length === 0 && (!pending.request || manual || selected !== undefined);
  return (
    <dialog ref={ref} className="wb-confirm nodrag nopan" aria-labelledby={titleId} data-confirm-dialog="" data-request-confirmation={pending.request ? '' : undefined}
      data-execution-confirmation={pending.preview ? '' : undefined}
      style={{ width: pending.preview?.criterion ? 'min(760px, calc(100vw - 32px))' : 'min(640px, calc(100vw - 32px))', maxHeight: '85vh', overflow: 'auto', boxSizing: 'border-box', color: 'inherit', background: 'var(--wb-surface, #fff)' }}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); finish(null); }}>
      <h2 id={titleId}>{pending.title}</h2>
      {pending.request ? <>
        <p>dataset <strong data-request-dataset="">{pending.request.datasetVersion ?? 'not_recorded（版本未读到）'}</strong></p>
        <label>接收目标
          <select autoFocus value={choice} onChange={(event) => setChoice(event.target.value)} data-request-target="" style={{ width: '100%' }}>
            {loading && !choice ? <option value="">读取 live 会话…</option> : null}
            {allSessions.map((session) => <option key={session.id} value={`session:${session.id}`}>{sessionLabel(session)} · {session.id}</option>)}
            <option value="manual">dsh 手动入口（复制后自行粘贴发送）</option>
          </select>
        </label>
        {loading ? <p role="status">读取 live 会话…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {selected ? <p data-request-target-identity="">{selected.title ?? '未命名会话'} · id {selected.id} · {selected.createdAt === null ? '创建时间未记录' : new Date(selected.createdAt).toLocaleString()}{selected.parentSession ? ` · parent ${selected.parentSession}` : ''}</p> : null}
        <h3>将发送的完整问题</h3>
        <pre data-request-exact-question="" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{pending.request.question}</pre>
        {identityIssues.length > 0 ? <p role="alert" data-request-identity-block="">{identityIssues.join(' ')} 请取消后重新选择实体，另存修正问题；原请求和证据保持不变。</p> : null}
        <p data-request-consequence="">{manual
          ? '确认后复制问题并打开 dsh 手动入口；不会自动发送。你在 host 中选择会话并粘贴发送后才执行。'
          : '确认后向所选 dsh 会话提交一次 agent 调用；会话参与者可见此问题。提交后无法从这里撤回执行，可能消耗模型额度。目标失效不会替换为其他会话，送达未知时不会自动重试。'}</p>
        {pending.request.consequence ? <p>{pending.request.consequence}</p> : null}
      </> : <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{pending.message}</p>}
      {pending.preview && <>
        <dl className="wb-execution-facts" data-execution-confirm-facts="">
          {pending.preview.facts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {pending.preview.criterion && <CanvasResearchSurface {...pending.preview.criterion} />}
        {pending.preview.contextSources && <CanvasResearchSurface {...pending.preview.contextSources} />}
        <details open className="wb-execution-input">
          <summary>完整执行输入</summary>
          <pre tabIndex={0} role="region" aria-label="完整执行输入" data-execution-confirm-input="">{pending.preview.input}</pre>
        </details>
        <p data-execution-confirm-consequence="">{pending.preview.consequence}</p>
      </>}
      <div className="wb-confirm-actions">
        <button type="button" className="wb-toolbar-btn" data-confirm-cancel="" onClick={() => finish(null)}>取消</button>
        <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" data-confirm-accept="" disabled={!valid}
          onClick={() => finish(pending.request ? manual ? { kind: 'manual' } : selected ? { kind: 'session', session: selected } : null : true)}>
          {pending.request ? manual ? '复制并打开手动入口' : '确认目标并发送' : pending.confirmLabel ?? '确认'}
        </button>
      </div>
    </dialog>
  );
}

function useConfirmation(owner?: string) {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);
  const active = useRef(false);
  const currentOwner = useRef(owner);
  useLayoutEffect(() => {
    currentOwner.current = owner;
    active.current = true;
    setPending(null);
    return () => { active.current = false; current.current?.resolve(null); current.current = null; };
  }, [owner]);
  const finish = (value: RequestTarget | boolean | null) => {
    const item = current.current;
    current.current = null;
    setPending(null);
    item?.resolve(value);
  };
  const ask = (options: Omit<Pending, 'resolve' | 'owner'>) => new Promise<RequestTarget | boolean | null>((resolve) => {
    if (current.current) { resolve(null); return; }
    const item: Pending = { ...options, owner: currentOwner.current, resolve };
    current.current = item;
    setPending(item);
  });
  return { ask, dialog: pending ? <Confirmation pending={pending} finish={finish}
    canRestoreFocus={() => canRestoreConfirmationFocus(active.current, currentOwner.current, pending.owner)} /> : null };
}

export function useRequestConfirmation(): {
  confirmRequest: (options: RequestConfirmationOptions) => Promise<RequestTarget | null>;
  requestDialog: ReactNode;
} {
  const { ask, dialog } = useConfirmation();
  return {
    confirmRequest: async (request) => {
      const result = await ask({ title: request.title ?? '确认会话接收目标', message: '', request });
      return typeof result === 'object' ? result : null;
    },
    requestDialog: dialog,
  };
}

export function useActionConfirmation(owner?: string) {
  const { ask, dialog } = useConfirmation(owner);
  return { confirmAction: async (options: ActionOptions) => (await ask(options)) === true, actionDialog: dialog };
}
