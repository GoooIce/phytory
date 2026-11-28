import { writeClipboardText } from '../lib/browser-compat.ts';
import { BRAND } from '../lib/brand.ts';
// Ticket 09: the pre-export claim check panel (route `review`).
//
// This is the browser surface of `lib/export/claim-check.ts`: it reads the
// local package drafts, records the human's per-package selected/rejected
// choice and reason, runs the seven checks against read-only hypothesis
// details, and writes the local audit + internal brief. The only writes are
// `genieyumi.export.selection.v1` and `genieyumi.export.audit.v1`: no registry,
// server, policy or answer-envelope write exists here, and the export itself is
// a local record — not greenhouse authorization.

import { useCallback, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../store.ts';
import type { HypothesisDetail } from '../lib/hypothesis/ledger.ts';
import { getHypothesis } from '../lib/hypothesis/client.ts';
import {
  readPackageRecords,
  type PackageRecord,
  type PackageStorage,
} from '../lib/package/record.ts';
import {
  appendAudit,
  auditCanonicalJson,
  buildAudit,
  buildInternalBrief,
  collectForbiddenWording,
  exportDecision,
  readSelections,
  runClaimChecks,
  sha256Hex,
  writeSelection,
  type CheckId,
  type CheckLocate,
  type ClaimCheck,
  type ExportAudit,
  type ExportTier,
  type SelectionEntry,
  type SelectionMap,
  type SelectionStatus,
} from '../lib/export/claim-check.ts';

/** The run button fetches one detail per member; the cap keeps a click cheap. */
const MAX_FETCH = 15;

const STATUS_TEXT: Record<ClaimCheck['status'], string> = {
  resolved: 'resolved（已解决）',
  unresolved: 'unresolved（未解决）',
  not_recorded: 'not_recorded（未记录）',
};

const TIER_TEXT: Record<ExportTier, string> = {
  internal_brief: 'internal_brief（默认；未解决的项作为具名 caveat 带出）',
  manuscript_export: 'manuscript_export（任何一项未解决即阻断）',
};

function browserStorage(): PackageStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function draftsOf(storage: PackageStorage | null): PackageRecord[] {
  return readPackageRecords(storage).filter((record) => record.draftState === 'draft');
}

function selectionOf(selections: SelectionMap, packageId: string): { status: SelectionStatus; reason: string } {
  const entry = selections[packageId];
  if (entry === undefined) return { status: 'selected', reason: '' };
  return { status: entry.status, reason: entry.reason };
}

export function ClaimCheckPanel() {
  const openHypothesis = useWorkbench((state) => state.openHypothesis);
  const setRoute = useWorkbench((state) => state.setRoute);
  const notify = useWorkbench((state) => state.notify);

  const storage = useMemo(() => browserStorage(), []);
  const [records] = useState<PackageRecord[]>(() => draftsOf(storage));
  const [selections, setSelections] = useState<SelectionMap>(() => readSelections(storage));
  const [tier, setTier] = useState<ExportTier>('internal_brief');
  const [checks, setChecks] = useState<ClaimCheck[] | null>(null);
  const [audit, setAudit] = useState<ExportAudit | null>(null);
  const [brief, setBrief] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cache = useRef(new Map<string, HypothesisDetail>());
  const [cacheTick, setCacheTick] = useState(0);

  const membersOf = useCallback((record: PackageRecord): HypothesisDetail[] => (
    record.genes
      .map((gene) => cache.current.get(gene.hypothesisId))
      .filter((detail): detail is HypothesisDetail => detail !== undefined)
  ), []);

  const selectedRecords = records.filter((record) => selectionOf(selections, record.packageId).status === 'selected');

  const inputFor = useCallback((chosen: PackageRecord[]) => ({
    tier,
    packages: chosen.map((record) => ({ record, members: membersOf(record) })),
  }), [tier, membersOf]);

  const selectionEntries: SelectionEntry[] = records.map((record) => {
    const entry = selectionOf(selections, record.packageId);
    return { packageId: record.packageId, status: entry.status, reason: entry.reason };
  });

  // Every violation in a selected package's sheet or in a recorded reason
  // hard-blocks both tiers.
  const violations = useMemo(
    () => collectForbiddenWording(inputFor(selectedRecords), selectionEntries),
    // `cacheTick` refreshes the sheet text after a fetch; the rest are inputs.
    [tier, selections, records, cacheTick],
  );

  const decision = checks === null
    ? { tier, blocked: tier === 'manuscript_export', blockers: [] as CheckId[], wordingViolations: violations }
    : exportDecision(inputFor(selectedRecords), checks, violations);

  const missingReason = records.filter((record) => selectionOf(selections, record.packageId).reason.trim() === '');

  const setSelection = (packageId: string, status: SelectionStatus, reason: string) => {
    setSelections(writeSelection(storage, packageId, { status, reason }));
    setMessage(null);
    setAudit(null);
    setBrief(null);
  };

  const setReason = (packageId: string, reason: string) => {
    const current = selectionOf(selections, packageId);
    setSelections(writeSelection(storage, packageId, { status: current.status, reason }));
    setAudit(null);
    setBrief(null);
  };

  const run = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const ids: string[] = [];
      for (const record of selectedRecords) {
        for (const gene of record.genes) {
          if (!ids.includes(gene.hypothesisId)) ids.push(gene.hypothesisId);
        }
      }
      const pending = ids.filter((id) => !cache.current.has(id));
      const toFetch = pending.slice(0, MAX_FETCH);
      if (pending.length > toFetch.length) {
        setMessage(`一次最多读取 ${MAX_FETCH} 个假设；其余保持 not_recorded。`);
      }
      const fetched = await Promise.all(toFetch.map(async (id) => {
        try {
          return [id, await getHypothesis(id)] as const;
        } catch {
          // A failed read stays missing evidence; it is never assumed resolved.
          return [id, null] as const;
        }
      }));
      for (const [id, detail] of fetched) {
        if (detail !== null) cache.current.set(id, detail);
      }
      setCacheTick((tick) => tick + 1);
      const report = runClaimChecks(inputFor(records.filter(
        (record) => selectionOf(selections, record.packageId).status === 'selected',
      )));
      setChecks(report.checks);
      setAudit(null);
      setBrief(null);
    } finally {
      setBusy(false);
    }
  };

  const exportLocal = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const input = inputFor(selectedRecords);
      // Recompute from the cached details so the audit always matches the
      // current selection and tier instead of a stale run.
      const current = runClaimChecks(input).checks;
      setChecks(current);
      const gate = exportDecision(input, current, collectForbiddenWording(input, selectionEntries));
      if (gate.blocked) {
        setMessage(gate.blockers.length > 0
          ? `导出被阻断：${gate.blockers.join('、')} 未解决/未记录。`
          : '导出被阻断：包表或选择理由里出现禁用措辞。');
        return;
      }
      const now = new Date().toISOString();
      const canonical = auditCanonicalJson(input, current, selectionEntries, now);
      const hash = await sha256Hex(canonical);
      const record = buildAudit(input, current, hash, selectionEntries, now);
      appendAudit(storage, record);
      setAudit(record);
      setBrief(buildInternalBrief(input, current, hash, now, selectionEntries));
      setMessage(`本地审计已追加（${record.limitations.length} 条 limitation）；${record.tier} · sha256 ${hash.slice(0, 12)}…`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const locate = (entry: CheckLocate) => {
    if (entry.kind === 'hypothesis') {
      openHypothesis(entry.id);
      return;
    }
    setRoute('hypotheses');
  };

  const copyBrief = async () => {
    if (brief === null) return;
    try {
      await writeClipboardText(brief);
      notify('success', '内部简报已复制。');
    } catch {
      notify('error', '复制失败；请检查剪贴板权限。');
    }
  };

  const blocked = decision.blocked;
  // An export needs at least one selected package and a reason for every
  // decision: both appear in the local audit.
  const canExport = records.length > 0 && selectedRecords.length > 0 && missingReason.length === 0 && !busy && !blocked;
  const briefHref = brief === null
    ? undefined
    : `data:text/plain;charset=utf-8,${encodeURIComponent(brief)}`;

  return (
    <section className="wb-check" data-claim-check-panel="" aria-label="包导出前检查">
      <header className="wb-check-head">
        <div>
          <div className="wb-index-kicker">包导出前检查</div>
          <h2>本地包草稿 · 七项导出前检查</h2>
          <p>
            只读本地包草稿与假设详情；导出写的是浏览器 localStorage 里的本地记录，
            不发服务器请求，也不是温室授权。
          </p>
        </div>
        {records.length > 0 ? (
          <div className="wb-check-controls">
            <label>
              tier
              <select
                value={tier}
                onChange={(event) => {
                  setTier(event.target.value === 'manuscript_export' ? 'manuscript_export' : 'internal_brief');
                  setAudit(null);
                  setBrief(null);
                }}
                data-claim-tier=""
              >
                <option value="internal_brief">internal_brief</option>
                <option value="manuscript_export">manuscript_export</option>
              </select>
            </label>
            <span className="wb-check-token" data-claim-wording="descriptive">claim wording: descriptive</span>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              onClick={() => { void run(); }}
              disabled={busy || selectedRecords.length === 0}
              data-claim-run=""
            >
              {busy ? '读取中…' : '运行检查'}
            </button>
          </div>
        ) : null}
      </header>

      {records.length === 0 ? (
        <div className="wb-index-state" data-claim-empty="">
          没有本地包草稿。先在假设账本里起草并保存一个包，这里才有可检查的对象。
        </div>
      ) : (
        <>
          <table className="wb-index-table wb-check-table" data-claim-packages="">
            <thead>
              <tr>
                <th scope="col">包 / 代谢物</th>
                <th scope="col">基因</th>
                <th scope="col">本地 tier</th>
                <th scope="col">选择</th>
                <th scope="col">理由（进审计）</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => {
                const entry = selectionOf(selections, record.packageId);
                return (
                  <tr key={record.packageId} data-claim-package={record.packageId} data-claim-package-draft={record.draftState}>
                    <td className="wb-index-project">
                      {record.packageId}
                      <span className="wb-check-meta">{record.metabolite.id} · {record.metabolite.method}</span>
                    </td>
                    <td>{record.genes.length} / 3</td>
                    <td>{record.exportTier}</td>
                    <td>
                      <div className="wb-check-choice">
                        <label>
                          <input
                            type="radio"
                            name={`claim-selection-${record.packageId}`}
                            checked={entry.status === 'selected'}
                            onChange={() => setSelection(record.packageId, 'selected', entry.reason)}
                            data-claim-selection="selected"
                          />
                          选中
                        </label>
                        <label>
                          <input
                            type="radio"
                            name={`claim-selection-${record.packageId}`}
                            checked={entry.status === 'rejected'}
                            onChange={() => setSelection(record.packageId, 'rejected', entry.reason)}
                            data-claim-selection="rejected"
                          />
                          排除
                        </label>
                      </div>
                    </td>
                    <td>
                      <input
                        className="wb-check-reason"
                        value={entry.reason}
                        onChange={(event) => setReason(record.packageId, event.target.value)}
                        placeholder="为什么选中或排除这个包"
                        data-claim-reason=""
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="wb-check-note">
            校验用的措辞固定为 descriptive · tier {TIER_TEXT[tier]}
          </div>

          {checks === null ? (
            <div className="wb-index-state" data-claim-not-run="">
              还没有运行检查；未检查的项不能当作 resolved。
            </div>
          ) : (
            <div className="wb-check-rows" data-claim-checks="">
              {checks.map((check) => (
                <article
                  key={check.id}
                  className="wb-check-row"
                  data-claim-check={check.id}
                  data-check-status={check.status}
                >
                  <header className="wb-check-row-head">
                    <span className="wb-check-label">{check.label}</span>
                    <span className="wb-check-status" data-claim-status={check.status}>{STATUS_TEXT[check.status]}</span>
                  </header>
                  <p className="wb-check-detail" data-claim-detail="">{check.detail}</p>
                  <p className="wb-check-packages">
                    影响：{check.packageIds.length === 0 ? 'not_recorded' : check.packageIds.join('、')}
                  </p>
                  {check.locate.length === 0 ? null : (
                    <div className="wb-check-locate">
                      {check.locate.map((entry) => (
                        <button
                          key={`${entry.kind}:${entry.id}`}
                          type="button"
                          className="wb-toolbar-btn"
                          data-claim-locate={entry.id}
                          data-claim-locate-kind={entry.kind}
                          onClick={() => locate(entry)}
                        >
                          定位 {entry.id}
                        </button>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}

          <div
            className={`wb-check-gate${blocked ? ' is-blocked' : ''}`}
            data-claim-blocked={blocked ? 'true' : 'false'}
            role="status"
          >
            {blocked ? (
              <>
                <strong>导出被阻断。</strong>
                {decision.blockers.length > 0 ? (
                  <span className="wb-check-blockers">
                    未解决/未记录：{decision.blockers.map((id) => (
                      <span key={id} className="wb-check-blocker" data-claim-blocker={id}>{id}</span>
                    ))}
                  </span>
                ) : null}
                {decision.wordingViolations.length > 0 ? (
                  <span className="wb-check-violations">
                    禁用措辞：{decision.wordingViolations.map((entry) => (
                      <span
                        key={`${entry.id}:${entry.match}:${entry.packageId ?? ''}`}
                        className="wb-check-violation"
                        data-claim-wording-violation={entry.id}
                      >
                        {entry.id} · {entry.match}
                        {entry.packageId === undefined || entry.packageId === null ? null : (
                          <button
                            type="button"
                            className="wb-toolbar-btn"
                            data-claim-locate={entry.packageId}
                            data-claim-locate-kind="package"
                            onClick={() => locate({ kind: 'package', id: entry.packageId as string })}
                          >
                            定位 {entry.packageId}
                          </button>
                        )}
                      </span>
                    ))}
                  </span>
                ) : null}
                {decision.blockers.length === 0 && decision.wordingViolations.length === 0
                  ? <span>还没有运行检查；manuscript_export 在检查前一律阻断。</span>
                  : null}
              </>
            ) : (
              <span>
                {tier === 'internal_brief'
                  ? 'internal_brief 允许带具名 caveat 导出；每一项未解决/未记录都写进 limitation。'
                  : '所有检查都是 resolved。'}
              </span>
            )}
          </div>

          {missingReason.length > 0 ? (
            <div className="wb-index-warning" data-claim-reason-required="">
              每个包都要写明理由（选中或排除都进审计）：{missingReason.map((record) => record.packageId).join('、')}
            </div>
          ) : null}
          {selectedRecords.length === 0 ? (
            <div className="wb-index-warning" data-claim-none-selected="">
              没有选中的包；没有被检查、也没有可导出的内容。
            </div>
          ) : null}

          <div className="wb-check-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              onClick={() => { void exportLocal(); }}
              disabled={!canExport}
              data-claim-export=""
            >
              导出本地简报 + 审计
            </button>
            <span className="wb-check-actions-note">
              这是本地记录，不是温室授权；也不写 registry、policy 或服务器。
            </span>
          </div>

          {message === null ? null : (
            <div className="wb-review-message" role="status" data-claim-message="">{message}</div>
          )}

          {audit === null ? null : (
            <div className="wb-check-audit" data-claim-audit="">
              <h3>本地审计已追加</h3>
              <p>tier {audit.tier} · claim wording {audit.claimWording} · createdAt {audit.createdAt}</p>
              <p>content sha256 <code data-claim-audit-hash="">{audit.contentSha256}</code></p>
              <p data-claim-limitations="">limitation {audit.limitations.length} 条</p>
              <ul>
                {audit.limitations.map((entry) => (
                  <li key={entry.checkId}>{entry.checkId} · {entry.status} · {entry.text}</li>
                ))}
              </ul>
              <p>被排除的包 excluded（{audit.rejectedPackages.length}）：</p>
              <ul>
                {audit.rejectedPackages.length === 0
                  ? <li>无</li>
                  : audit.rejectedPackages.map((entry) => (
                    <li key={entry.packageId}>{entry.packageId} · {entry.reason}</li>
                  ))}
              </ul>
              <p>选择理由 selections（{audit.selections.length}）：</p>
              <ul>
                {audit.selections.length === 0
                  ? <li>无</li>
                  : audit.selections.map((entry) => (
                    <li key={entry.packageId}>{entry.packageId} · {entry.reason}</li>
                  ))}
              </ul>
              <p className="wb-check-note">
                审计只写浏览器 localStorage（genieyumi.export.audit.v1）；这是本地记录，不是温室授权。
              </p>
            </div>
          )}

          {brief === null ? null : (
            <div className="wb-check-brief">
              <div className="wb-check-brief-head">
                <h3>内部简报 internal brief</h3>
                <button type="button" className="wb-toolbar-btn" onClick={() => { void copyBrief(); }} data-claim-copy-brief="">
                  复制简报
                </button>
                <a className="wb-toolbar-btn" href={briefHref} download={`${BRAND.filePrefix}-internal-brief.txt`} data-claim-download-brief="">
                  下载简报
                </a>
              </div>
              <textarea className="wb-check-brief-text" readOnly value={brief} data-claim-brief="" rows={12} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
