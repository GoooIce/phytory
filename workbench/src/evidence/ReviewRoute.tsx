import { writeClipboardText } from '../lib/browser-compat.ts';
import { useActionConfirmation } from './RequestConfirmation.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../canvas/icons.tsx';
import { useWorkbench } from '../store.ts';
import { datasetVersion } from '../lib/host-bridge.ts';
import { focusResearchEntry } from '../lib/focus-research.ts';
import { buildCanvasDraft, previewDraft, serializeDraft } from '../lib/evidence/canvas-snapshot.ts';
import { ClaimCheckPanel } from './ClaimCheckPanel.tsx';
import { AbsenceNote } from './AbsenceNote.tsx';
import { readFailureCause, type AbsenceCause } from '../lib/evidence/absence.ts';
import {
  ReviewClientError,
  absoluteUrl,
  artifactUrl,
  freezeSnapshot,
  listReviewSnapshots,
  previewUrl,
  reviewHtmlUrl,
  revokeSnapshot,
  shareSnapshot,
  type FrozenSnapshotResponse,
  type ReviewListItem,
} from '../lib/evidence/review-client.ts';

function hashPrefix(hash: string | null | undefined): string {
  return typeof hash === 'string' && hash.length >= 12 ? hash.slice(0, 12) : 'not_recorded';
}

export function ReviewRoute() {
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const source = useWorkbench((state) => state.source);
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const corpusId = useWorkbench((state) => state.corpusId);
  const notify = useWorkbench((state) => state.notify);
  const { confirmAction, actionDialog } = useActionConfirmation();
  const actionLock = useRef(false);
  const setRoute = useWorkbench((state) => state.setRoute);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [list, setList] = useState<ReviewListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<AbsenceCause | null>(null);
  const loadRequest = useRef(0);
  const [signedAs, setSignedAs] = useState('');
  const [role, setRole] = useState('');
  const [note, setNote] = useState('');
  const [frozen, setFrozen] = useState<FrozenSnapshotResponse | null>(null);
  const [shares, setShares] = useState<Record<string, { token: string; url: string }>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const project = useMemo(() => ({
    id: projectId ?? corpusId ?? 'example',
    name: projectName ?? (source === 'corpus' ? '示例图集' : '未命名画布'),
    kind: source === 'corpus' ? 'corpus' : 'canvas',
  }), [projectId, projectName, corpusId, source]);

  const draft = useMemo(() => buildCanvasDraft({ project, nodes, edges }), [project, nodes, edges]);
  const preview = useMemo(() => previewDraft(draft, currentVersion), [draft, currentVersion]);

  const load = useCallback(() => {
    const request = ++loadRequest.current;
    setLoading(true);
    setListError(null);
    setDisabled(false);
    setList([]);
    setCurrentVersion(null);
    void datasetVersion().then(version => { if (request === loadRequest.current) setCurrentVersion(version); });
    void listReviewSnapshots(project.id)
      .then((items) => {
        if (request !== loadRequest.current) return;
        setList(items);
        setDisabled(false);
      })
      .catch((error: unknown) => {
        if (request !== loadRequest.current) return;
        const cause = readFailureCause(error, 'review');
        if (cause === 'disabled') {
          setDisabled(true);
          return;
        }
        setListError(cause);
      })
      .finally(() => { if (request === loadRequest.current) setLoading(false); });
  }, [project.id]);

  useEffect(() => {
    load();
  }, [load]);

  const freeze = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    const confirmed = await confirmAction({ title: '确认冻结到 host',
      message: `项目 ${project.name} · ${project.id}；dataset ${currentVersion ?? 'not_recorded'}；${preview.evidenceCount} 条记录。将向本地 host 保存不可变审阅快照（包含节点/边与证据）；创建后不能改写或在此删除。此步骤不生成公开链接。`, confirmLabel: '冻结到 host' });
    if (!confirmed) { actionLock.current = false; return; }
    setBusy(true);
    setMessage(null);
    try {
      const result = await freezeSnapshot(serializeDraft(draft).draft as any, { signedAs: signedAs || null, role: role || null });
      setFrozen(result);
      setMessage(`已冻结 ${result.id}；hash ${hashPrefix(result.hash)}；dataset ${String(result.dataset?.version ?? 'not_recorded')}。`);
      load();
    } catch (error) {
      if (error instanceof ReviewClientError) {
        const first = error.issues?.[0];
        setMessage(`${error.code}：${error.message}${first ? `（${first.path ?? ''} ${first.message ?? ''}）` : ''}`);
      } else {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };

  const share = async (item: ReviewListItem, mode: 'append' | 'rotate') => {
    const id = item.id;
    if (actionLock.current) return;
    actionLock.current = true;
    const consequence = mode === 'append'
      ? `现有 ${item.activeLinkCount} 个链接继续有效。`
      : `现有 ${item.activeLinkCount} 个链接将立即失效，仅新链接有效。`;
    const confirmed = await confirmAction({ title: mode === 'append' ? '新增只读链接' : '轮换全部只读链接',
      message: `快照 ${id}。${consequence}任何持有链接的人都可读取和下载，无需账号；链接没有自动到期时间。撤销只会终止服务器访问，不能收回已经下载的副本。`, confirmLabel: mode === 'append' ? '新增链接' : '使旧链接失效并生成新链接' });
    if (!confirmed) { actionLock.current = false; return; }
    setBusy(true);
    setMessage(null);
    try {
      const result = await shareSnapshot(id, { signedAs: signedAs || null, role: role || null, note: note || null,
        mode, expectedActiveCount: item.activeLinkCount, expectedAccessRevision: item.accessRevision });
      setShares((current) => ({ ...current, [id]: { token: result.token, url: absoluteUrl(result.url) } }));
      setMessage(mode === 'append' ? '已新增只读链接，原有链接继续有效；无自动到期。'
        : '已轮换只读链接，旧链接已失效；下载副本不受撤销影响。');
      load();
    } catch (error) {
      if (error instanceof ReviewClientError && error.code === 'SHARE_STATE_CHANGED') {
        setMessage('有效链接已发生变化，尚未执行本次操作。请查看最新数量后重新确认。');
        load();
      } else if (error instanceof ReviewClientError && error.code === 'NO_CITABLE_EVIDENCE') {
        setMessage('该快照没有可引用的 live 记录（fixture/failed 不算），不能提交分享。');
      } else {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };

  const revoke = async (item: ReviewListItem) => {
    if (actionLock.current) return;
    actionLock.current = true;
    const ok = await confirmAction({
      title: '撤销只读链接',
      message: `撤销后 ${item.id} 的 ${item.activeLinkCount} 个有效链接立即失效；快照内容不变，已下载的副本无法收回。`,
      confirmLabel: '撤销链接',
    });
    if (!ok) { actionLock.current = false; return; }
    setBusy(true);
    try {
      await revokeSnapshot(item.id, { expectedActiveCount: item.activeLinkCount, expectedAccessRevision: item.accessRevision });
      setShares((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      setMessage('链接已撤销；快照仍可本地打开和下载（需重新生成链接）。');
      load();
    } catch (error) {
      if (error instanceof ReviewClientError && error.code === 'SHARE_STATE_CHANGED') {
        setMessage('有效链接已发生变化，尚未撤销。请查看最新数量后重新确认。');
        load();
      } else setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };

  const copyLink = async (url: string) => {
    try {
      await writeClipboardText(url);
      notify('success', '只读链接已复制。');
    } catch {
      notify('error', '复制失败；请检查剪贴板权限。');
    }
  };

  return (
    <section className="wb-review" data-review-route="" aria-label="审阅与分享">
      {actionDialog}
      <header className="wb-review-head">
        <div>
          <div className="wb-index-kicker">审阅与分享</div>
          <h1>不可变快照 · 只读分享链接</h1>
          <p>
            当前项目 <strong>{preview.project}</strong> · {preview.nodeCount} 节点 · {preview.edgeCount} 边 ·
            {preview.evidenceCount} 条记录 · dataset {currentVersion ?? 'freshness unchecked · 当前版本未读到'}
          </p>
        </div>
        <button type="button" className="wb-toolbar-btn" onClick={load} disabled={loading} data-review-refresh="">
          <Icon name="refresh" />{loading ? '读取中…' : '刷新'}
        </button>
      </header>

      {/* Ticket 09: the local pre-export claim check, above the snapshot table. */}
      <ClaimCheckPanel />

      {disabled ? (
        <div className="wb-index-warning" data-review-disabled="">
          <AbsenceNote cause="disabled" subject="审阅能力" owner="宿主运维" />
          <span>诊断：REVIEW_DISABLED；能力启用后可刷新本页。</span>
        </div>
      ) : null}

      {listError ? (
        <div className="wb-index-warning" role="alert" data-review-error="">
          <AbsenceNote cause={listError} subject="审阅快照" owner="宿主审阅服务" onRetry={load} />
        </div>
      ) : null}

      {!disabled ? (
        <div className="wb-review-freeze" data-review-freeze-preview="">
          <h2>冻结预览</h2>
          <p>将包含：当前项目的节点/边、{preview.evidenceCount} 条 EvidenceRecord（含 attempts/raw/diff）。</p>
          <p>将排除：{preview.excludedCategories.join('；')}。</p>
          <p>脱敏字段：{preview.redactions.join('、')}。导出承诺为“无已知路径 metadata”；冻结前会对所有字符串做本机路径扫描，命中即阻断。</p>
          <p>
            citable {preview.citableCount} · repaired {preview.repairedCount} · failed {preview.failedCount} ·
            fixture {preview.fixtureCount} · stale-at-freeze {preview.staleCount}
          </p>
          <div className="wb-review-actor">
            <label>手工署名<input value={signedAs} onChange={(event) => setSignedAs(event.target.value)} placeholder="可选；优先用于显示" data-review-signed-as="" /></label>
            <label>role<input value={role} onChange={(event) => setRole(event.target.value)} placeholder="PI / 博士后 / 审阅者" data-review-role="" /></label>
            <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" onClick={() => { void freeze(); }} disabled={busy || preview.evidenceCount === 0} data-review-freeze="">
              <Icon name="archive" />冻结为审阅快照
            </button>
          </div>
          {preview.evidenceCount === 0 ? (
            <div className="wb-index-warning" data-review-no-evidence="">
              当前画布没有 EvidenceRecord；冻结按钮因此不可用。
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => {
                  setRoute('research');
                  focusResearchEntry();
                }}
                data-review-empty-research=""
              >
                去研究起点提问
              </button>
            </div>
          ) : null}
          {message ? <div className="wb-review-message" role="status" data-review-message="">{message}</div> : null}
          {frozen ? (
            <div className="wb-review-frozen" data-review-frozen={frozen.id}>
              <div>id {frozen.id}</div>
              <div>hash {frozen.hashAlgorithm}:{hashPrefix(frozen.hash)}…</div>
              <div>actor {String(frozen.actor?.signedAs ?? frozen.actor?.osUser ?? 'not_recorded')} · dataset {String(frozen.dataset?.version ?? 'not_recorded')}</div>
              <a className="wb-toolbar-btn" href={previewUrl(frozen.id)} target="_blank" rel="noreferrer" data-review-preview-link="">打开本地只读页</a>
            </div>
          ) : null}
        </div>
      ) : null}

      {!disabled ? (
        <div className="wb-review-list">
          <h2>当前项目快照（{list.length}）</h2>
          {loading ? <div className="wb-index-state">读取当前项目快照…</div> : null}
          {!loading && listError === null && list.length === 0 ? (
            <div className="wb-index-state" data-review-empty=""><AbsenceNote cause="recorded_empty" subject="当前项目的审阅快照列表" owner="宿主审阅服务" /></div>
          ) : null}
          {list.length > 0 ? (
            <table className="wb-index-table wb-review-table" data-review-table="">
              <thead>
                <tr><th scope="col">id</th><th scope="col">created</th><th scope="col">actor</th><th scope="col">dataset</th><th scope="col">hash</th><th scope="col">状态</th><th scope="col">动作</th></tr>
              </thead>
              <tbody>
                {list.map((item) => {
                  const shared = shares[item.id];
                  return (
                    <tr key={item.id} data-review-row={item.id} data-review-shared={item.shared ? 'true' : 'false'} data-review-revoked={item.revoked ? 'true' : 'false'}>
                      <td className="wb-index-project">{item.id}</td>
                      <td>{item.createdAt}</td>
                      <td>{String(item.actor?.signedAs ?? item.actor?.osUser ?? 'not_recorded')}</td>
                      <td>{String(item.dataset?.version ?? 'not_recorded')}</td>
                      <td className="wb-index-project">{hashPrefix(item.hash)}</td>
                      <td>{item.revoked ? '已撤销' : item.shared ? `已分享 · ${item.activeLinkCount} 个有效链接` : '已冻结'}</td>
                      <td>
                        <div className="wb-review-actions">
                          <a className="wb-toolbar-btn" href={previewUrl(item.id)} target="_blank" rel="noreferrer" data-review-open="">本地打开</a>
                          <button type="button" className="wb-toolbar-btn" onClick={() => { void share(item, 'append'); }} disabled={busy} data-review-share="">新增链接</button>
                          <button type="button" className="wb-toolbar-btn" onClick={() => { void share(item, 'rotate'); }} disabled={busy || !item.shared} data-review-rotate="">轮换全部链接</button>
                          {shared ? (
                            <>
                              <button type="button" className="wb-toolbar-btn" onClick={() => { void copyLink(shared.url); }} data-review-copy-link="">复制链接</button>
                              <a className="wb-toolbar-btn" href={reviewHtmlUrl(item.id, shared.token)} download data-review-download="html">下载 HTML</a>
                              <a className="wb-toolbar-btn" href={artifactUrl(item.id, 'snapshot.json', shared.token)} download data-review-download="json">下载 JSON</a>
                              <a className="wb-toolbar-btn" href={artifactUrl(item.id, 'evidence.csv', shared.token)} download data-review-download="csv">下载 CSV</a>
                              <a className="wb-toolbar-btn" href={artifactUrl(item.id, 'manifest.json', shared.token)} download data-review-download="manifest">下载 manifest</a>
                              <a className="wb-toolbar-btn" href={artifactUrl(item.id, 'diff', shared.token)} target="_blank" rel="noreferrer" data-review-download="diff">diff</a>
                            </>
                          ) : null}
                          <button type="button" className="wb-toolbar-btn" onClick={() => { void revoke(item); }} disabled={busy || !item.shared} data-review-revoke="">撤销</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
          <label className="wb-review-note">提交备注（可选）<input value={note} onChange={(event) => setNote(event.target.value)} data-review-note="" /></label>
        </div>
      ) : null}
    </section>
  );
}
