import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { Icon } from '../canvas/icons.tsx';
import { useWorkbench } from '../store.ts';
import {
  fetchRunRecord,
  getRun,
  listRunRoots,
  listRuns,
  type RunCatalog,
  type RunDetail,
  type RunRoot,
  type RunRow,
  type RunReadDiagnostic,
} from '../lib/runs/client.ts';
import {
  NOTES,
  blindOrderLabel,
  claimableLabel,
  conclusionFor,
  countLabel,
  dimensionRows,
  fidelityLabel,
  formatBytes,
  formatCalls,
  formatCount,
  formatWallClock,
  originLabel,
  phaseLabel,
  phasesForDisplay,
  provenanceLabel,
  raterFamilyWarning,
  selectionReasonLines,
  shortRevision,
  stripComposite,
  terminalLabel,
  terminalShape,
  truncationLabel,
} from '../lib/runs/projection.ts';
import { handoffFromRun } from '../lib/runs/handoff.ts';
import { downloadJson } from '../lib/runs/download.ts';
import { readFailureCause } from '../lib/evidence/absence.ts';
import { AbsenceNote } from './AbsenceNote.tsx';

type RunReadError = Error & { read_diagnostic?: RunReadDiagnostic };

function runFailureCause(error: RunReadError) {
  const cause = error.read_diagnostic?.cause;
  return cause === 'truncated' || cause === 'unconfigured' || cause === 'disabled'
    ? cause : readFailureCause(error, 'runs');
}

function value(input: unknown): string {
  if (input === null || input === undefined || input === '') return 'not_recorded';
  if (typeof input === 'number') return Number.isFinite(input) ? String(input) : 'not_recorded';
  if (typeof input === 'boolean') return input ? 'true' : 'false';
  return String(input);
}

function StateMark({ state, label }: { state: string | null; label: string }) {
  return (
    <span className="wb-runs-mark" data-run-state={state ?? 'not_recorded'}>
      <span className="wb-runs-glyph" aria-hidden="true" data-run-state-shape={terminalShape(state)}>
        {terminalShape(state)}
      </span>
      <span>{label}</span>
    </span>
  );
}

function RunRowView({
  row,
  active,
  onSelect,
  rowRef,
}: {
  row: RunRow;
  active: boolean;
  onSelect: (row: RunRow) => void;
  rowRef: (element: HTMLDivElement | null) => void;
}) {
  const stateLabel = row.invalid
    ? `record 不可读${row.error_code === null ? '' : ` · ${row.error_code}`}`
    : row.legacy
      ? 'legacy · record.json 缺失'
      : terminalLabel(row.terminal_state);
  return (
    <div
      ref={rowRef}
      id={`run-row-${row.token}`}
      role="option"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={`wb-runs-row${active ? ' is-active' : ''}${row.invalid ? ' is-invalid' : ''}`}
      data-runs-row={row.token}
      data-run-state={row.terminal_state ?? (row.legacy ? 'legacy' : 'invalid')}
      data-run-record-state={row.record_state}
      onClick={() => onSelect(row)}
    >
      <span
        className="wb-runs-row-glyph"
        aria-hidden="true"
        data-run-state-shape={row.invalid ? '!' : row.legacy ? '⌁' : terminalShape(row.terminal_state)}
      >
        {row.invalid ? '!' : row.legacy ? '⌁' : terminalShape(row.terminal_state)}
      </span>
      <div className="wb-runs-row-body">
        <div className="wb-runs-row-title">
          <code>{row.run_id}</code>
          <span className="wb-runs-row-state">{stateLabel}</span>
        </div>
        <div className="wb-runs-row-meta">
          <span>fidelity=<b>{row.fidelity}</b></span>
          <span>{claimableLabel(row.claimable)}</span>
          <span>selection_origin={value(row.selection_origin)}</span>
          <span>provenance_status=<b>{row.provenance_status}</b></span>
        </div>
        <div className="wb-runs-row-meta">
          <span>selected={row.selected === null ? 'not_recorded' : shortRevision(row.selected)}</span>
          <span>candidates={formatCount(row.candidates_total)}</span>
          <span>wall={formatWallClock(row.wall_clock_ms)}</span>
          <span>calls={formatCalls(row.llm_calls, row.llm_calls_max)}</span>
          <span>credit={formatCount(row.credit_rows)}</span>
          <span>dataset={value(row.dataset_version)}</span>
        </div>
      </div>
    </div>
  );
}

function DetailSection({
  title,
  subtitle,
  children,
  section,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  section: 'shortlist' | 'why' | 'l1' | 'l2' | 'l3';
}) {
  return (
    <section className="wb-runs-section" data-runs-section={section}>
      <h3>{title}</h3>
      {subtitle ? <p className="wb-runs-muted">{subtitle}</p> : null}
      {children}
    </section>
  );
}

export function RunsRoute() {
  const notify = useWorkbench((state) => state.notify);
  const openRunLedger = useWorkbench((state) => state.openRunLedger);
  const runFocus = useWorkbench((state) => state.runFocus);
  const clearRunFocus = useWorkbench((state) => state.clearRunFocus);
  const reading = useWorkbench((state) => state.reading.runs);
  const readingRestore = useWorkbench((state) => state.readingRestore);
  const rememberReading = useWorkbench((state) => state.rememberReading);
  const rootFilter = reading?.root ?? '';
  // API `token` is a public lookup id. Navigation persists it as `locator`.
  const restoreToken = reading?.locator ?? null;
  const [catalog, setCatalog] = useState<RunCatalog | null>(null);
  const [allRoots, setAllRoots] = useState<RunRoot[]>([]);
  const [loadedDetail, setDetail] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingDetail, setDetailLoading] = useState(false);
  const [error, setError] = useState<RunReadError | null>(null);
  const [loadedDetailError, setDetailError] = useState<RunReadError | null>(null);
  const [detailLocator, setDetailLocator] = useState<string | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showCompare, setShowCompare] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [width, setWidth] = useState(0);
  const catalogRequest = useRef(0);
  const detailRequest = useRef(0);
  const returnFocus = useRef<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  // Hide the previous object's data immediately, before the read effect runs.
  const detail = detailLocator === restoreToken ? loadedDetail : null;
  const detailError = detailLocator === restoreToken ? loadedDetailError : null;
  const detailLoading = restoreToken !== null && (detailLocator !== restoreToken || loadingDetail);

  useEffect(() => {
    if (useWorkbench.getState().reading.runs === undefined) {
      rememberReading({ runs: { root: '', locator: null } });
    }
  }, [rememberReading]);

  const attach = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (element === null) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  const load = useCallback(() => {
    const request = ++catalogRequest.current;
    const current = () => {
      const state = useWorkbench.getState();
      return request === catalogRequest.current && state.route === 'runs'
        && (state.reading.runs?.root ?? '') === rootFilter && state.readingRestore === readingRestore;
    };
    setLoading(true);
    setError(null);
    setCatalog(null);
    void listRuns(rootFilter === '' ? undefined : rootFilter)
      .then((payload) => {
        if (!current()) return;
        setCatalog(payload);
        if (rootFilter === '') setAllRoots(payload.roots);
        setActiveIndex((current) => Math.min(current, Math.max(0, payload.runs.length - 1)));
      })
      .catch((caught: unknown) => {
        if (!current()) return;
        setCatalog(null);
        setError(caught instanceof Error ? caught : new Error(String(caught)));
      })
      .finally(() => { if (current()) setLoading(false); });
  }, [rootFilter, readingRestore]);

  useEffect(() => { load(); return () => { catalogRequest.current += 1; }; }, [load]);

  useEffect(() => {
    let alive = true;
    void listRunRoots()
      .then((roots) => { if (alive) setAllRoots(roots); })
      .catch(() => { /* the catalog error already states the failure */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (detail !== null) {
      headingRef.current?.focus();
      return;
    }
    if (restoreToken === null && returnFocus.current !== null) {
      rowRefs.current.get(returnFocus.current)?.focus();
      returnFocus.current = null;
    }
  }, [detail, restoreToken]);

  const rows = catalog?.runs ?? [];
  const layout = width >= 1100 ? 'split' : 'stack';
  const showList = layout === 'split' || detail === null;
  const showDetail = layout === 'split' || detail !== null || detailLoading || detailError !== null;

  useEffect(() => {
    const request = ++detailRequest.current;
    const current = () => {
      const state = useWorkbench.getState();
      return request === detailRequest.current && state.route === 'runs'
        && state.reading.runs?.locator === restoreToken && state.readingRestore === readingRestore;
    };
    setDetailLocator(restoreToken);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(restoreToken !== null);
    setShowCompare(false);
    setShowWhy(false);
    setShowRaw(false);
    if (restoreToken !== null) void getRun(restoreToken)
      .then((payload) => {
        if (!current()) return;
        if (payload.run.token !== restoreToken) throw new Error('返回的 run locator 与所选对象不一致。');
        setDetail(payload);
      })
      .catch((caught: unknown) => {
        if (!current()) return;
        setDetail(null);
        setDetailError(caught instanceof Error ? caught : new Error(String(caught)));
      })
      .finally(() => { if (current()) setDetailLoading(false); });
    return () => { detailRequest.current += 1; };
  }, [restoreToken, readingRestore, detailRetry]);

  const open = useCallback((row: Pick<RunRow, 'token'>) => {
    const saved = useWorkbench.getState().reading.runs;
    if (saved?.locator === row.token) setDetailRetry((value) => value + 1);
    else rememberReading({ runs: { root: saved?.root ?? '', locator: row.token } });
  }, [rememberReading]);

  // The catalog may be partial or unavailable. A pointer still receives its
  // own GET and error; never substitute another row or wait for catalog membership.
  useEffect(() => {
    if (runFocus === null) return;
    if (useWorkbench.getState().reading.runs?.locator !== runFocus.token) {
      rememberReading({ runs: { root: rootFilter, locator: runFocus.token } });
    }
    clearRunFocus();
  }, [runFocus, rootFilter, rememberReading, clearRunFocus]);

  useEffect(() => {
    const index = catalog?.runs.findIndex((row) => row.token === restoreToken) ?? -1;
    if (index >= 0) setActiveIndex(index);
  }, [catalog, restoreToken]);

  const close = useCallback(() => {
    detailRequest.current += 1;
    const saved = useWorkbench.getState().reading.runs;
    returnFocus.current = saved?.locator ?? null;
    rememberReading({ runs: { root: saved?.root ?? '', locator: null } });
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }, [rememberReading]);

  const setRootFilter = (root: string) => {
    detailRequest.current += 1;
    rememberReading({ runs: { root, locator: null } });
  };

  const move = (delta: number) => {
    if (rows.length === 0) return;
    const next = Math.min(rows.length - 1, Math.max(0, activeIndex + delta));
    setActiveIndex(next);
    rowRefs.current.get(rows[next].token)?.focus();
  };

  const onListKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      if (rows[0]) rowRefs.current.get(rows[0].token)?.focus();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      const last = rows.length - 1;
      setActiveIndex(last);
      if (rows[last]) rowRefs.current.get(rows[last].token)?.focus();
      return;
    }
    if (event.key === 'Enter' && rows[activeIndex] !== undefined) {
      event.preventDefault();
      open(rows[activeIndex]);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (restoreToken !== null) {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [restoreToken, close]);

  const exportRecord = async () => {
    if (detail === null || detail.record === null) {
      notify('error', '这个 run 没有可导出的 canonical record。');
      return;
    }
    try {
      const raw = await fetchRunRecord(detail.run.token);
      downloadJson(`${detail.run.run_id}.record.json`, stripComposite(raw));
      notify('success', 'run record 已导出；复合分不会进入导出。');
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  const unavailableRoots = (catalog?.roots ?? []).filter((root) => !root.available);
  const rootChoices = allRoots.length > 0 ? allRoots : catalog?.roots ?? [];
  const diagnostic = catalog?.read_diagnostic;
  const truncated = catalog?.truncated === true || catalog?.roots.some((root) => root.truncated) === true;
  const capabilityCause = diagnostic?.cause === 'unconfigured' || diagnostic?.cause === 'disabled' ? diagnostic.cause : null;
  const empty = catalog !== null && rows.length === 0 && !truncated && capabilityCause === null
    && unavailableRoots.length === 0 && diagnostic?.cause !== 'api_error'
    && (diagnostic?.cause === 'recorded_empty' || catalog.roots.length > 0);
  const unknownRoots = catalog !== null && rows.length === 0 && catalog.roots.length === 0 && diagnostic === undefined;
  const handoff = handoffFromRun(detail);

  const compareRows = useMemo(
    () => dimensionRows(detail?.record?.critiques ?? []),
    [detail],
  );
  const phases = useMemo(
    () => phasesForDisplay(detail?.record?.phases ?? [], detail?.run.candidates_total ?? null),
    [detail],
  );

  return (
    <section
      ref={attach}
      className="wb-runs"
      aria-label="搜索运行只读记录"
      data-runs-route=""
      data-runs-layout={layout}
    >
      <header className="wb-runs-head">
        <div>
          <div className="wb-index-kicker">搜索运行 · 只读交接</div>
          <h1>从 canonical record 读取一次搜索；不启动、不重跑、不手选</h1>
          <p data-runs-scope="">
            runs {formatCount(catalog?.runs.length ?? null)}
            {' · '}
            {catalog === null ? 'counts not_recorded' : countLabel(catalog.counts)}
            {truncated || unavailableRoots.length > 0 || diagnostic?.cause === 'api_error' ? ' · 仅已读取目录范围，计数不代表全部运行' : null}
          </p>
        </div>
        <div className="wb-runs-head-actions">
          <label className="wb-runs-filter">
            <span>root</span>
            <select
              value={rootFilter}
              onChange={(event) => setRootFilter(event.target.value)}
              data-runs-root-filter=""
            >
              <option value="">全部已配置 root</option>
              {rootFilter !== '' && !rootChoices.some((root) => root.id === rootFilter) ? (
                <option value={rootFilter}>已保存 root · {rootFilter}（当前列表未列出）</option>
              ) : null}
              {rootChoices.map((root) => (
                <option key={root.id} value={root.id}>
                  {root.label} · {root.available ? `${root.run_count} runs` : '不可用'}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="wb-toolbar-btn" onClick={() => { load(); setDetailRetry((value) => value + 1); }} disabled={loading} data-runs-refresh="">
            <Icon name="refresh" />{loading ? '读取中…' : '刷新'}
          </button>
        </div>
      </header>

      <div className="wb-runs-roots" data-runs-roots="">
        {(catalog?.roots ?? []).map((root) => (
          <span
            key={root.id}
            className={`wb-runs-root${root.available ? '' : ' is-missing'}`}
            data-runs-root={root.id}
            data-run-root-available={root.available ? 'true' : 'false'}
          >
            <span className="wb-runs-root-shape" aria-hidden="true">{root.available ? '■' : '▧'}</span>
            {root.label} · {root.available ? `${root.run_count} runs` : '不可用'}
          </span>
        ))}
        {catalog !== null && unavailableRoots.length > 0 ? (
          <span className="wb-runs-muted">已配置 root 读取失败；不代表没有运行记录。</span>
        ) : null}
      </div>

      {error !== null ? (
        <div data-runs-error="">
          <AbsenceNote cause={runFailureCause(error)} subject="运行目录" owner="宿主运维" onRetry={load}>
            <span>{error.message}{error.read_diagnostic?.reason ? ` · ${error.read_diagnostic.reason}` : ''} · 请宿主运维检查运行目录读取服务。</span>
          </AbsenceNote>
        </div>
      ) : null}
      {!loading && unavailableRoots.map((root) => (
        <div key={root.id} data-runs-root-diagnostic={root.id}>
          <AbsenceNote cause={root.read_diagnostic?.cause === 'unconfigured' ? 'unconfigured' : root.read_diagnostic?.cause === 'disabled' ? 'disabled' : 'api_error'} subject={`${root.label} 运行目录`} owner="宿主运维" onRetry={load}>
            <span>{root.label} · {root.read_diagnostic?.reason ?? root.reason ?? 'read_failed'} · 请宿主运维检查此运行目录的配置与访问权限，再重试。</span>
          </AbsenceNote>
        </div>
      ))}
      {!loading && capabilityCause !== null ? (
        <AbsenceNote cause={capabilityCause} subject="运行目录读取服务" owner="宿主运维">
          <span>{diagnostic?.reason} · 请宿主运维检查运行目录输入配置。</span>
        </AbsenceNote>
      ) : null}
      {!loading && (unknownRoots || diagnostic?.cause === 'api_error' && unavailableRoots.length === 0) ? (
        <AbsenceNote cause="api_error" subject="运行目录" owner="宿主运维" onRetry={load}>
          <span>{diagnostic?.reason ?? 'configuration_unknown'} · 无法确认目录读取范围；请宿主运维检查运行目录读取服务。</span>
        </AbsenceNote>
      ) : null}
      {!loading && truncated ? (
        <div data-runs-catalog-truncated="">
          <AbsenceNote cause="truncated" subject="运行目录" owner="宿主运维">
            <span>run_limit · 每个 root 最多读取 {catalog?.max_runs_per_root ?? '已配置上限数量的'} 个 run；请宿主运维核对未载入的运行记录。筛选仅切换已配置 root，不会加载被截断的条目。</span>
          </AbsenceNote>
        </div>
      ) : null}

      <div className="wb-runs-panes">
        {showList ? (
          <div className="wb-runs-list-pane" data-runs-list-pane="">
            {loading ? <div className="wb-index-state" data-runs-loading="">读取 run record…</div> : null}
            {!loading && empty ? (
              <div className="wb-runs-empty" data-runs-empty="no_runs">
                <AbsenceNote cause="recorded_empty" subject="当前运行目录范围" owner="宿主运维">
                  <span>当前扫描范围内没有 run；本页面只读。</span>
                  {rootFilter !== '' ? <button type="button" className="wb-toolbar-btn" onClick={() => setRootFilter('')} data-runs-clear-filter="">查看全部已配置 root</button> : null}
                </AbsenceNote>
              </div>
            ) : null}
            {!loading && rows.length > 0 ? (
              <div
                className="wb-runs-list"
                role="listbox"
                aria-label="运行列表"
                aria-activedescendant={rows[activeIndex] === undefined ? undefined : `run-row-${rows[activeIndex].token}`}
                tabIndex={0}
                onKeyDown={onListKey}
                data-runs-list=""
              >
                {rows.map((row, index) => (
                  <RunRowView
                    key={row.token}
                    row={row}
                    active={index === activeIndex}
                    onSelect={(target) => { setActiveIndex(index); open(target); }}
                    rowRef={(element) => {
                      if (element === null) rowRefs.current.delete(row.token);
                      else rowRefs.current.set(row.token, element);
                    }}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {showDetail ? (
          <div className="wb-runs-detail-pane" data-runs-detail-pane="">
            {detailLoading ? <div className="wb-index-state" data-runs-detail-loading="">读取 run detail…</div> : null}
            {detailError !== null ? (
              <div data-runs-detail-error="" data-runs-requested-token={restoreToken ?? ''} data-runs-requested-locator={restoreToken ?? ''}>
                <AbsenceNote cause={runFailureCause(detailError)} subject="选中的运行记录" owner="宿主运维" onRetry={restoreToken === null ? undefined : () => open({ token: restoreToken })}>
                  <span>run locator · {restoreToken}</span>
                  <span>{detailError.message}{detailError.read_diagnostic?.reason ? ` · ${detailError.read_diagnostic.reason}` : ''} · 请宿主运维核对这条运行记录；未切换到其他 run。</span>
                  <button type="button" className="wb-toolbar-btn" onClick={close} data-runs-back="">返回列表</button>
                </AbsenceNote>
              </div>
            ) : null}
            {detail === null && !detailLoading && detailError === null ? (
              <div className="wb-runs-empty" data-runs-detail-empty="">
                <span className="wb-runs-empty-shape" aria-hidden="true">○</span>
                <strong>选择一个 run 读取终态、选中项与盲评。</strong>
                <span>列表行支持方向键与 Enter；Escape 返回列表。</span>
              </div>
            ) : null}
            {detail !== null ? (
              <article className="wb-runs-detail" data-runs-detail={detail.run.token}>
                <header className="wb-runs-detail-head">
                  <div>
                    <div className="wb-runs-detail-kicker">run detail · L0</div>
                    <h2 ref={headingRef} tabIndex={-1} data-runs-detail-title="">
                      {detail.run.run_id}
                    </h2>
                    <p data-runs-conclusion="">{conclusionFor(detail.run)}</p>
                  </div>
                  <div className="wb-runs-actions">
                    <button type="button" className="wb-toolbar-btn" onClick={close} data-runs-back="">返回列表</button>
                    {handoff !== null ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--primary"
                        onClick={() => openRunLedger(handoff)}
                        data-runs-open-ledger=""
                        data-runs-open-ledger-origin={handoff.selectionOrigin ?? 'not_recorded'}
                        data-runs-open-ledger-revision={handoff.revision ?? 'not_recorded'}
                      >
                        <Icon name="chevron-right" />open in hypothesis ledger
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      onClick={() => { void exportRecord(); }}
                      disabled={detail.record === null}
                      data-runs-export=""
                    >
                      <Icon name="file" />导出 run record
                    </button>
                  </div>
                </header>

                {detail.run.selection_origin === 'demo' ? (
                  <div className="wb-runs-banner" data-runs-demo="">
                    <strong>selection_origin=demo</strong>
                    <span>provenance_status={detail.run.provenance_status} · 非 live 搜索选中；没有候选比较。</span>
                  </div>
                ) : null}
                {detail.legacy ? (
                  <div className="wb-runs-banner" data-runs-legacy="">
                    <strong>record_state=legacy</strong>
                    <span>record.json 不存在；终态、fidelity 与 selection 不补造。</span>
                  </div>
                ) : null}
                {detail.invalid ? (
                  <div className="wb-runs-banner is-invalid" role="alert" data-runs-invalid="">
                    <strong>record 不可读</strong>
                    <span>{detail.error_code ?? 'INVALID_RECORD'} · 不显示推断值；原始记录未被修改。</span>
                  </div>
                ) : null}

                <section className="wb-runs-first" data-runs-first-screen="" data-runs-l0="">
                  <div className="wb-runs-state-row">
                    <StateMark
                      state={detail.run.terminal_state}
                      label={detail.legacy ? 'legacy' : terminalLabel(detail.run.terminal_state)}
                    />
                    <span className="wb-runs-raw" data-run-terminal="">
                      terminal_state={value(detail.run.terminal_state)}
                    </span>
                    <span className="wb-runs-raw" data-run-truncation="">
                      truncation={value(detail.run.truncation)}
                      {' · '}{truncationLabel(detail.run.truncation)}
                    </span>
                    <span className="wb-runs-raw" data-run-reason-code="">
                      reason_code={value(detail.run.reason_code)}
                    </span>
                  </div>

                  <dl className="wb-runs-facts">
                    <dt>selected revision</dt>
                    <dd data-run-selected="">{detail.legacy ? 'not_recorded' : shortRevision(detail.run.selected)}</dd>
                    <dt>wall clock</dt>
                    <dd data-run-wall="">{formatWallClock(detail.run.wall_clock_ms)}</dd>
                    <dt>LLM calls</dt>
                    <dd data-run-calls="">{formatCalls(detail.run.llm_calls, detail.run.llm_calls_max)}</dd>
                    <dt>credit rows</dt>
                    <dd data-run-credit="">{formatCount(detail.run.credit_rows)}</dd>
                    <dt>dataset</dt>
                    <dd data-run-dataset="">{value(detail.run.dataset_version)}</dd>
                    <dt>fidelity</dt>
                    <dd data-run-fidelity="">{detail.run.fidelity} · {fidelityLabel(detail.run.fidelity)}</dd>
                    <dt>claimable</dt>
                    <dd data-run-claimable="">{claimableLabel(detail.run.claimable)}</dd>
                    <dt>selection_origin</dt>
                    <dd data-run-origin="">{originLabel(detail.run.selection_origin)}</dd>
                    <dt>provenance_status</dt>
                    <dd data-run-provenance="">{provenanceLabel(detail.run.provenance_status)}</dd>
                    <dt>consequence.source</dt>
                    <dd data-run-consequence-source="">
                      {value(detail.record?.consequence?.source)}
                    </dd>
                    <dt>candidates</dt>
                    <dd data-run-candidates="">
                      candidates_total={formatCount(detail.run.candidates_total)}
                      {' · '}selected={formatCount(detail.run.selected_count)}
                      {' · '}never_selected={formatCount(detail.run.never_selected)}
                    </dd>
                  </dl>

                  {detail.run.decision_support_tie ? (
                    <div className="wb-runs-tie" data-runs-decision-tie="">
                      <strong>decision_support_tie=true</strong>
                      <span>这是成本/证据并列，不是 rater 平票；两者分开计数。</span>
                    </div>
                  ) : null}
                  {detail.run.selection_outcome === 'unresolved' ? (
                    <div className="wb-runs-tie" data-runs-unresolved="">
                      <strong>selection_outcome=unresolved</strong>
                      <span>没有人工裁决入口；Phase 2A 是只读交接。</span>
                    </div>
                  ) : null}
                  {detail.run.terminal_state === 'no_pair_no_run' ? (
                    <p className="wb-runs-note" lang="en" data-runs-no-pair="">{NOTES.noPair}</p>
                  ) : null}
                </section>

                <DetailSection
                  title="候选与分母"
                  subtitle="selected 只表示这一次 run 的唯一选中项；侧枝保留为未选中，不参与偏好排序。"
                  section="shortlist"
                >
                  {detail.legacy || detail.invalid ? (
                    <div className="wb-index-state" data-runs-candidates-missing="">not_recorded（legacy/invalid 不补造）</div>
                  ) : (detail.run.candidates_total ?? 0) === 0 && (detail.run.selected_count ?? 0) === 0 ? (
                    <div className="wb-runs-empty" data-runs-empty="no_candidates">
                      <span className="wb-runs-empty-shape" aria-hidden="true">○</span>
                      <strong>{NOTES.zeroCandidates}</strong>
                      <span>没有占位节点，也没有加载骨架；执行过的阶段见下方 L1。</span>
                    </div>
                  ) : (
                    <>
                      <p className="wb-runs-denominator" data-runs-denominator="">
                        candidates_total={formatCount(detail.run.candidates_total)}
                        {' · '}selected={formatCount(detail.run.selected_count)}
                        {' · '}never_selected={formatCount(detail.run.never_selected)}
                      </p>
                      <div className="wb-runs-candidates">
                        {(detail.record?.candidates ?? []).map((candidate, index) => {
                          const selected = candidate.candidate_disposition === 'selected';
                          return (
                            <div
                              key={`${candidate.candidate_id ?? candidate.hypothesis_id ?? 'candidate'}-${index}`}
                              className={`wb-runs-candidate${selected ? ' is-selected' : ''}`}
                              data-runs-candidate={candidate.candidate_id ?? candidate.hypothesis_id ?? ''}
                              data-candidate-disposition={candidate.candidate_disposition}
                              data-candidate-tie={candidate.decision_support_tie ? 'true' : 'false'}
                            >
                              <div className="wb-runs-candidate-title">
                                <span className="wb-runs-glyph" aria-hidden="true">{selected ? '◆' : '◇'}</span>
                                <code>{value(candidate.hypothesis_id)} r{value(candidate.revision)}</code>
                                <span className="wb-runs-muted">{value(candidate.operation)}</span>
                              </div>
                              <div className="wb-runs-candidate-meta">
                                <span>candidate_disposition=<b>{candidate.candidate_disposition}</b></span>
                                <span>candidate_id={value(candidate.candidate_id)}</span>
                                <span>decision_support_tie={candidate.decision_support_tie ? 'true' : 'false'}</span>
                              </div>
                              {selected ? (
                                <p className="wb-runs-scope" lang="en" data-runs-selected-scope="">{NOTES.selectedScope}</p>
                              ) : candidate.compiled === false ? (
                                <p className="wb-runs-scope" lang="en" data-runs-side-branch="">{NOTES.sideBranch}</p>
                              ) : candidate.compiled === true ? (
                                <p className="wb-runs-scope" data-runs-not-selected="">not selected; compiled; no search credit</p>
                              ) : (
                                <p className="wb-runs-scope" data-runs-compile-unknown="">not selected; compilation not recorded</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </DetailSection>

                <DetailSection
                  title="为什么选中 / 为什么未解决"
                  subtitle="只读 selection row 的 reason_codes；不从五维 verdict 反推。"
                  section="why"
                >
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-expanded={showWhy}
                    aria-controls="runs-why-body"
                    onClick={() => setShowWhy((current) => !current)}
                    data-runs-why-toggle=""
                  >
                    {showWhy ? '收起 selection reason' : '展开 selection reason'}
                  </button>
                  {showWhy ? (
                    <div id="runs-why-body" className="wb-runs-why" data-runs-why-body="">
                      <ul>
                        {selectionReasonLines({
                          selection_reason: detail.record?.selection_reason ?? null,
                          unresolved_reason: detail.record?.unresolved_reason ?? null,
                          selection_outcome: detail.run.selection_outcome,
                          selection: detail.record?.selection ?? null,
                        }).map((line) => <li key={line}><code>{line}</code></li>)}
                      </ul>
                      {(detail.record?.critiques.length ?? 0) > 0 ? (
                        <p className="wb-runs-note" lang="en" data-runs-verdict-not-reason="">{NOTES.verdictIsNotReason}</p>
                      ) : null}
                      <p className="wb-runs-muted">Phase 2A 没有人工选择、批准或推进到编译的控制。</p>
                    </div>
                  ) : null}
                </DetailSection>

                <DetailSection
                  title="L1 · 阶段与预算"
                  subtitle="已完成阶段保留结果与时长；未开始的阶段显示 not_started，不显示 running。"
                  section="l1"
                >
                  <div className="wb-runs-phase-list">
                    {phases.map((phase) => (
                      <div
                        key={phase.phase}
                        className={`wb-runs-phase is-${phase.status}`}
                        data-runs-phase={phase.phase}
                        data-phase-status={phase.status}
                      >
                        <span className="wb-runs-phase-shape" aria-hidden="true">
                          {phase.status === 'ok' || phase.status === 'select' ? '●' : phase.status === 'skipped' ? '⊘' : phase.status === 'failed' ? '✕' : '○'}
                        </span>
                        <span className="wb-runs-phase-name">{phaseLabel(phase.phase)} <code>{phase.phase}</code></span>
                        <span className="wb-runs-phase-status">{phase.status}</span>
                        <span className="wb-runs-muted">{phase.reason ?? value(phase.outcome)}</span>
                        <span className="wb-runs-phase-time">{phase.wall_ms === null ? '' : formatWallClock(phase.wall_ms)}</span>
                      </div>
                    ))}
                  </div>
                  <div className="wb-runs-budget">
                    <table className="wb-index-table wb-runs-table">
                      <thead>
                        <tr><th scope="col">预算</th><th scope="col">declared</th><th scope="col">observed</th></tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>LLM calls</td>
                          <td>{value(detail.record?.budget?.declared?.llm_calls_max)}</td>
                          <td data-budget-observed-calls="">{value(detail.record?.budget?.observed?.llm_calls)}</td>
                        </tr>
                        <tr>
                          <td>starts</td>
                          <td>{value(detail.record?.budget?.declared?.starts_max)}</td>
                          <td data-budget-observed-starts="">{value(detail.record?.budget?.observed?.starts)}</td>
                        </tr>
                        <tr>
                          <td>retries</td>
                          <td>{value(detail.record?.budget?.declared?.retries_max)}</td>
                          <td>{value(detail.record?.budget?.observed?.retries)}</td>
                        </tr>
                        <tr>
                          <td>wall clock</td>
                          <td>{value(detail.record?.budget?.declared?.wall_clock_max_s)} s</td>
                          <td>{formatWallClock(detail.run.wall_clock_ms)}</td>
                        </tr>
                        <tr>
                          <td>token cap</td>
                          <td>{value(detail.record?.budget?.declared?.token_cap)}</td>
                          <td>{detail.record?.budget?.observed?.token_usage_complete === true ? 'complete' : 'unknown'}</td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="wb-runs-muted" data-runs-cause-counts="">
                      call_timeout={value(detail.record?.cause_counts?.call_timeout)}
                      {' · '}provider_error={value(detail.record?.cause_counts?.provider_error)}
                      {' · '}credit_rows={formatCount(detail.run.credit_rows)}
                    </p>
                  </div>
                </DetailSection>

                <DetailSection
                  title="L2 · 盲评"
                  subtitle="两个 rater、五个维度、交换后的顺序标签。这里没有总分。"
                  section="l2"
                >
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-expanded={showCompare}
                    aria-controls="runs-compare-body"
                    onClick={() => setShowCompare((current) => !current)}
                    data-runs-compare-toggle=""
                  >
                    {showCompare ? '收起 blinded comparison' : '展开 blinded comparison'}
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-runs-inline-action"
                    onClick={() => { void exportRecord(); }}
                    disabled={detail.record === null}
                    data-runs-export-inline=""
                  >
                    <Icon name="file" />导出 run record
                  </button>
                  {showCompare ? (
                    <div id="runs-compare-body" className="wb-runs-compare" data-runs-compare-body="">
                      <p className="wb-runs-note" lang="en" data-runs-no-score="">{NOTES.noScore}</p>
                      {(detail.record?.critiques.length ?? 0) === 0 ? (
                        <div className="wb-index-state" data-runs-compare-missing="">no blinded comparison recorded</div>
                      ) : (
                        <>
                          <div className="wb-runs-raters">
                            {(detail.record?.critiques ?? []).map((critique) => (
                              <div key={critique.critique_id ?? String(critique.rater_slot)} className="wb-runs-rater" data-runs-rater={value(critique.rater_slot)}>
                                <h4>rater {value(critique.rater_slot)}</h4>
                                <dl className="wb-runs-kv">
                                  <dt>model id</dt><dd>{value(critique.rater_model)}</dd>
                                  <dt>model family</dt><dd>{value(critique.model_family)}</dd>
                                  <dt>order</dt><dd>{blindOrderLabel(critique.blind_order)}</dd>
                                  <dt>valid</dt><dd>{value(critique.valid)}</dd>
                                  <dt>agreement</dt><dd>{value(critique.agreement)}</dd>
                                </dl>
                              </div>
                            ))}
                          </div>
                          {raterFamilyWarning(detail.record?.critiques ?? []) ? (
                            <p className="wb-runs-warning" lang="en" data-runs-family-warning="">{NOTES.familyWarning}</p>
                          ) : null}
                          <div className="wb-runs-dim-grid" data-runs-dimensions="">
                            {compareRows.map((row) => (
                              <div
                                key={row.dimension}
                                className="wb-runs-dim"
                                data-runs-dimension={row.dimension}
                                data-dimension-agreement={row.agreement}
                              >
                                <div className="wb-runs-dim-name">{row.label} <code>{row.dimension}</code></div>
                                <div className="wb-runs-dim-cell"><span>rater_a</span><b>{row.a}</b></div>
                                <div className="wb-runs-dim-cell"><span>rater_b</span><b>{row.b}</b></div>
                                <div className="wb-runs-dim-cell"><span>agree/differ</span><b>{row.agreement}</b></div>
                              </div>
                            ))}
                          </div>
                          <p className="wb-runs-muted">A/B 是盲标签；两个 rater 的顺序已交换，agree/differ 已按交换还原。critique 全文与 weakness 不进入 record。</p>
                        </>
                      )}
                    </div>
                  ) : null}
                </DetailSection>

                <DetailSection
                  title="L3 · 原始物"
                  subtitle="record 哈希、派生输入与文件名；不显示文件系统路径。"
                  section="l3"
                >
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-expanded={showRaw}
                    aria-controls="runs-raw-body"
                    onClick={() => setShowRaw((current) => !current)}
                    data-runs-raw-toggle=""
                  >
                    {showRaw ? '收起原始物' : '展开原始物'}
                  </button>
                  {showRaw ? (
                    <div id="runs-raw-body" className="wb-runs-raw" data-runs-raw-body="">
                      <dl className="wb-runs-kv">
                        <dt>record_sha256</dt><dd><code>{value(detail.record?.record_sha256)}</code></dd>
                        <dt>source_registry_sha</dt><dd><code>{value(detail.record?.source_registry_sha)}</code></dd>
                        <dt>tool_version</dt><dd>{value(detail.record?.derived_from?.tool_version)}</dd>
                        <dt>manifest_sha256</dt><dd><code>{value(detail.record?.derived_from?.out_dir_manifest_sha256)}</code></dd>
                        <dt>derived_at</dt><dd>{value(detail.record?.derived_from?.derived_at)}</dd>
                      </dl>
                      <ul className="wb-runs-artifacts">
                        {detail.artifacts.map((artifact) => (
                          <li key={artifact.name} data-runs-artifact={artifact.name}>
                            <code>{artifact.name}</code> · {formatBytes(artifact.bytes)}
                          </li>
                        ))}
                      </ul>
                      <p className="wb-runs-note" lang="en" data-runs-quality-caveat="">
                        quality_json: not_recorded · {NOTES.qualityCaveat}
                      </p>
                      {detail.record === null ? (
                        <div className="wb-index-state">canonical record 不存在；不生成替代物。</div>
                      ) : (
                        <pre className="wb-runs-pre" tabIndex={0} data-runs-raw-json="">
                          {JSON.stringify(stripComposite(detail.record), null, 2)}
                        </pre>
                      )}
                    </div>
                  ) : null}
                </DetailSection>

                <footer className="wb-runs-foot" data-runs-foot="">
                  <span>只读：没有 selection / approve / reject / advance / rerun 控制。</span>
                  <span>Phase 2A 不启动搜索；2B 的门未开。</span>
                </footer>
              </article>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
