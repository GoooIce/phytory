import { writeClipboardText } from '../lib/browser-compat.ts';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  evidenceFindingGroups,
  indexSummary,
  type EvidenceFindingGroup,
  type EvidenceIndexRow,
} from '../lib/evidence/index.ts';
import {
  EMPTY_INDEX_FILTER,
  SORT_LABELS,
  filterCount,
  filterEvidenceGroups,
  indexFilterOptions,
  paginateGroups,
  sortEvidenceGroups,
  staleSummary,
  versionStatusOf,
  type EvidenceIndexFilter,
  type EvidenceSortDirection,
  type EvidenceSortKey,
} from '../lib/evidence/query.ts';
import { isCitable } from '../lib/evidence/record.ts';
import { FIXTURE_PLAIN } from '../lib/evidence/absence.ts';
import {
  MAX_COMPARE,
  compareBanners,
  compareGate,
  compareGroups,
  compareTray,
  toggleCompareSelection,
} from '../lib/evidence/compare.ts';
import { copyCitation, exportEvidenceCsv, exportEvidenceJson } from '../lib/evidence/export.ts';
import { loadEvidenceScan, rowIsCurrent, type EvidenceScan } from '../lib/evidence/storage.ts';
import { datasetVersion } from '../lib/host-bridge.ts';
import { focusResearchEntry } from '../lib/focus-research.ts';
import { buildCanvasDraft, serializeDraft } from '../lib/evidence/canvas-snapshot.ts';
import { ReviewClientError, absoluteUrl, freezeSnapshot, shareSnapshot } from '../lib/evidence/review-client.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from '../canvas/icons.tsx';
import { AbsenceNote } from './AbsenceNote.tsx';
import { EvidenceSpecimen } from './EvidenceSpecimen.tsx';
import { ModulePairTable } from './ModulePairTable.tsx';
import { LineageDiff } from './LineageDiff.tsx';
import { useActionConfirmation } from './RequestConfirmation.tsx';

type ArrayFilterKey = Exclude<keyof EvidenceIndexFilter, 'search'>;

function projectLabel(group: EvidenceFindingGroup): string {
  return group.meta.projectName ?? group.meta.projectId ?? '示例图集';
}

function turnLabel(group: EvidenceFindingGroup, index: number): string {
  const row = group.rows[index];
  if (row.branch) return `B${index + 1}`;
  if (row.turn !== null) return `T${row.turn}`;
  return `#${index + 1}`;
}

export function groupCountText(group: EvidenceFindingGroup): string {
  return `${group.turns} 个 turn · ${group.attempts} 次答案提交 · ${group.failures} 次修复`;
}

function FilterFacet({
  label,
  facet,
  values,
  selected,
  onToggle,
  labels,
}: {
  label: string;
  facet: ArrayFilterKey;
  values: string[];
  selected: string[];
  onToggle: (facet: ArrayFilterKey, value: string) => void;
  labels?: Record<string, string>;
}) {
  if (values.length === 0) return null;
  return (
    <fieldset className="wb-index-facet" data-index-facet={facet}>
      <legend>{label}</legend>
      {values.map((value) => (
        <label key={value} className="wb-index-facet-option">
          <input
            type="checkbox"
            checked={selected.includes(value)}
            onChange={() => onToggle(facet, value)}
            data-index-option={`${facet}:${value}`}
          />
          <span>{labels?.[value] ?? value}</span>
        </label>
      ))}
    </fieldset>
  );
}

function MobileReader({
  group,
  onBack,
}: {
  group: EvidenceFindingGroup;
  onBack: () => void;
}) {
  const [turnIndex, setTurnIndex] = useState(group.rows.length - 1);
  const row = group.rows[turnIndex] ?? group.row;
  const record = group.records[turnIndex] ?? group.record;
  const [copied, setCopied] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const shareLock = useRef(false);
  const { confirmAction, actionDialog } = useActionConfirmation();
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const source = useWorkbench((state) => state.source);
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const corpusId = useWorkbench((state) => state.corpusId);
  const citable = isCitable(record);
  const directionText = row.queryDirection === 'both' ? '双向' : row.queryDirection === 'out' ? '仅出边' : row.queryDirection === 'in' ? '仅入边' : '方向未记录';
  const fixture = record.fixture === true || record.provenance?.fixture === true;
  const share = async () => {
    if (!citable || fixture || shareLock.current) return;
    shareLock.current = true;
    let frozenId: string | null = null;
    try {
      const draft = buildCanvasDraft({
        project: {
          id: projectId ?? corpusId ?? 'example',
          name: projectName ?? (source === 'corpus' ? '示例图集' : '未命名画布'),
          kind: source === 'corpus' ? 'corpus' : 'canvas',
        },
        nodes,
        edges,
      });
      const confirmed = await confirmAction({
        title: '确认冻结画布并生成分享链接',
        message: `项目 ${draft.project.name} · ${draft.project.id}；当前所读记录 ${row.recordId} · dataset ${row.datasetVersion}。将向本地 host 冻结整个当前画布的节点、边与证据（不是仅这一条），保存不可变快照，不能从这里撤回。随后为新快照生成一个只读 bearer 链接并尝试复制。任何持有链接的人都能读取和下载，无需账号，没有自动到期时间。同一快照只保留一个有效 token；以后轮换该快照的链接会立即使旧链接失效。撤销只终止服务器访问，不能收回已下载副本。`,
        confirmLabel: '冻结并生成链接',
      });
      if (!confirmed) return;
      setShareBusy(true);
      setShareNote(null);
      setShareUrl(null);
      const frozen = await freezeSnapshot(serializeDraft(draft).draft as any, {});
      frozenId = frozen.id;
      const link = await shareSnapshot(frozen.id, {});
      const address = absoluteUrl(link.url);
      setShareUrl(address);
      try {
        await writeClipboardText(address);
        setShareNote(`已冻结 ${frozen.id} 并复制只读链接；dataset ${String(frozen.dataset?.version ?? 'not_recorded')}。没有自动到期时间。`);
      } catch {
        setShareNote(`已冻结 ${frozen.id} 并生成链接；自动复制失败，可使用下方链接。不要重复生成。`);
      }
    } catch (error) {
      if (error instanceof ReviewClientError && error.code === 'REVIEW_DISABLED') {
        setShareNote('审阅模式未启用；在本地以 GENIEYUMI_REVIEW_BRIDGE=1 启动后才能分享。');
      } else if (error instanceof ReviewClientError && error.code === 'NO_CITABLE_EVIDENCE') {
        setShareNote(`已冻结 ${frozenId ?? 'not_recorded'}，但没有可引用的 live 记录，不能分享。`);
      } else {
        setShareNote(`${frozenId === null ? '冻结或分享结果尚未确认。' : `已冻结 ${frozenId}；分享结果尚未确认。`}请在审阅页核对，不会自动重试。${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      shareLock.current = false;
      setShareBusy(false);
    }
  };
  return (
    <section
      className="wb-mobile-reader"
      data-mobile-evidence-reader=""
      data-mobile-record={row.recordId}
      data-mobile-group={group.key}
      data-group-turns={group.turns}
      data-group-attempts={group.attempts}
      data-group-failures={group.failures}
    >
      {actionDialog}
      <header className="wb-mobile-reader-head">
        <button type="button" className="wb-toolbar-btn" onClick={onBack} data-mobile-back="">
          <Icon name="chevron-left" />返回证据
        </button>
        <span className="wb-mobile-reader-group" data-mobile-group-count="">{groupCountText(group)}</span>
        <button
          type="button"
          className="wb-toolbar-btn"
          disabled={!citable}
          data-mobile-copy-citation=""
          onClick={() => {
            void copyCitation(record).then((ok) => {
              setCopied(ok);
              window.setTimeout(() => setCopied(false), 2_000);
            });
          }}
        >
          <Icon name="copy-clipboard" />{copied ? '已复制' : '复制引用'}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          disabled={!citable || fixture || shareBusy}
          title={fixture ? '离线样例不可分享' : '冻结当前画布并生成只读链接'}
          onClick={() => { void share(); }}
          data-mobile-share=""
        >
          <Icon name="link" />{shareBusy ? '生成中…' : '分享'}
        </button>
      </header>
      <div className="wb-mobile-reader-meta">
        <span data-mobile-direction={row.queryDirection ?? 'not_recorded'}>{directionText}</span>
        <span>{row.condition} · dataset {row.datasetVersion}</span>
        <span>{row.fixture ? '离线样例：不可引用/分享' : 'live/imported'}</span>
      </div>
      {shareNote ? <div className="wb-index-note" data-mobile-share-note="">{shareNote}</div> : null}
      {shareUrl ? <a href={shareUrl} target="_blank" rel="noreferrer" data-mobile-share-link="">打开已生成的只读链接</a> : null}
      {group.turns > 1 ? (
        <div className="wb-mobile-turns" role="tablist" aria-label="证据 turn" data-mobile-turns="">
          {group.rows.map((turn, index) => (
            <button
              key={turn.recordId}
              type="button"
              role="tab"
              aria-selected={index === turnIndex}
              className={`wb-mobile-turn${index === turnIndex ? ' is-active' : ''}`}
              data-mobile-turn={index + 1}
              data-mobile-turn-record={turn.recordId}
              data-mobile-turn-attempts={turn.attemptCount}
              onClick={() => setTurnIndex(index)}
            >
              {turnLabel(group, index)}
              <span>{turn.attemptCount} 次</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="wb-mobile-reader-body" tabIndex={0} aria-label="证据详情">
        {record.kind === 'module_stability' && record.payload?.scope === 'module' ? (
          <ModulePairTable record={record} />
        ) : (
          <EvidenceSpecimen record={record} variant="full" answerNodeId={row.projectId === projectId ? row.nodeId : undefined} />
        )}
        {group.superseded === true ? (
          group.supersededBy ? (
            <LineageDiff before={group.record} after={group.supersededBy} newNodeId={group.supersededByNodeId} />
          ) : (
            <div className="wb-index-warning" data-lineage-incomplete="">
              重跑未通过或未完成：尚无新的 primary record；旧证据仍算待处理 stale，没有被改写。
            </div>
          )
        ) : null}
      </div>
    </section>
  );
}

/**
 * Internal evidence route. It reads the same persisted canvases the canvas
 * writes and renders the same anatomy as the inspector; it is not an evidence
 * store and does not query the dataset. Rows are findings (`findingKey`), not
 * nodes: a finding answered by four turns is one row that expands to four
 * turn rows.
 */
export function EvidenceIndexRoute() {
  const [scan, setScan] = useState<EvidenceScan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<EvidenceIndexFilter>(EMPTY_INDEX_FILTER);
  const [sortKey, setSortKey] = useState<EvidenceSortKey>('time');
  const [sortDirection, setSortDirection] = useState<EvidenceSortDirection>('desc');
  const [page, setPage] = useState(1);
  const [railOpen, setRailOpen] = useState(false);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [versionState, setVersionState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [compare, setCompare] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareNote, setCompareNote] = useState<string | null>(null);
  const [focusGroup, setFocusGroup] = useState<string | null>(null);
  const [includeFixtures, setIncludeFixtures] = useState(false);
  const [detail, setDetail] = useState<EvidenceFindingGroup | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const [focusNote, setFocusNote] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [layout, setLayout] = useState<'table' | 'cards'>('table');
  const observerRef = useRef<ResizeObserver | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef(0);
  const selectedId = useWorkbench((state) => state.selectedId);
  const notify = useWorkbench((state) => state.notify);
  const projectKey = useWorkbench((state) => `${state.source ?? ''}:${state.projectId ?? ''}:${state.corpusId ?? ''}`);
  const readOnly = useWorkbench((state) => state.readOnly);
  const setRoute = useWorkbench((state) => state.setRoute);
  const focusNode = useWorkbench((state) => state.focusNode);
  const evidenceFocus = useWorkbench((state) => state.evidenceFocus);
  const clearEvidenceFocus = useWorkbench((state) => state.clearEvidenceFocus);
  // A callback ref (not an effect) so the observer is re-attached when the
  // index section remounts after the reader closes. A detached section
  // reports width 0; ignoring it keeps the last band instead of flipping a
  // just-opened reader back to the table.
  const attachSection = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (element === null) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next <= 0) return;
      setWidth(next);
      setLayout(next >= 1080 ? 'table' : 'cards');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  const load = () => {
    setLoading(true);
    setError(null);
    void loadEvidenceScan()
      .then((result) => {
        setScan(result);
        setError(result.error);
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [projectKey]);

  const loadVersion = useCallback(() => {
    setVersionState('loading');
    void datasetVersion()
      .then((version) => {
        setCurrentVersion(version);
        setVersionState(version === null ? 'error' : 'ready');
      })
      .catch(() => {
        setCurrentVersion(null);
        setVersionState('error');
      });
  }, []);

  // One read per tab open (and project switch); stale stays display-only and
  // is never written back to a record.
  useEffect(() => {
    loadVersion();
  }, [loadVersion, projectKey]);

  const entries = scan?.entries ?? [];
  const groups = useMemo(() => evidenceFindingGroups(entries), [entries]);
  const options = useMemo(() => indexFilterOptions(groups), [groups]);
  const filtered = useMemo(
    () => filterEvidenceGroups(groups, filter, currentVersion),
    [groups, filter, currentVersion],
  );
  const ordered = useMemo(
    () => sortEvidenceGroups(filtered, sortKey, sortDirection),
    [filtered, sortKey, sortDirection],
  );
  const pageData = useMemo(() => paginateGroups(ordered, page), [ordered, page]);
  const summary = useMemo(() => indexSummary(entries.map((entry) => entry.row)), [entries]);
  const stale = useMemo(() => staleSummary(groups, currentVersion), [groups, currentVersion]);
  const visibleKeys = useMemo(() => new Set(ordered.map((group) => group.key)), [ordered]);
  const tray = useMemo(() => compareTray(groups, compare, visibleKeys), [groups, compare, visibleKeys]);
  const comparedGroups = useMemo(() => compareGroups(groups, compare), [groups, compare]);
  const banners = useMemo(() => compareBanners(comparedGroups), [comparedGroups]);
  const gate = useMemo(() => compareGate(comparedGroups), [comparedGroups]);

  // A node inspector asks the index to show one record. Focus is transient:
  // it clears the filters, jumps to the row's page and never becomes a
  // selection or a compare slot.
  useEffect(() => {
    if (evidenceFocus === null || groups.length === 0) return;
    const group = groups.find((candidate) => (
      candidate.row.projectId === evidenceFocus.projectId
      && candidate.rows.some((row) => row.recordId === evidenceFocus.recordId)
    ));
    if (group === undefined) {
      clearEvidenceFocus();
      return;
    }
    const orderedAll = sortEvidenceGroups(groups, 'time', 'desc');
    const index = orderedAll.findIndex((candidate) => candidate.key === group.key);
    setFilter(EMPTY_INDEX_FILTER);
    setPage(index < 0 ? 1 : Math.floor(index / 100) + 1);
    setFocusGroup(group.key);
    clearEvidenceFocus();
  }, [evidenceFocus, groups, clearEvidenceFocus]);

  useEffect(() => {
    if (focusGroup === null) return;
    const frame = requestAnimationFrame(() => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-evidence-row]')];
      const row = rows.find((element) => element.getAttribute('data-evidence-group') === focusGroup);
      if (row === undefined) return;
      row.scrollIntoView({ block: 'center' });
      row.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusGroup, pageData.page, layout]);
  const scope = `${scan?.projects ?? 0} 个画布 · ${groups.length} 个 finding · ${entries.length} 条主记录`;
  const filtersActive = filterCount(filter) > 0;
  const projectLabels = useMemo(
    () => Object.fromEntries(options.projects.map((project) => [project.value, project.label])),
    [options.projects],
  );

  const openCanvas = async (row: EvidenceIndexRow) => {
    setFocusNote(null);
    if (!rowIsCurrent(row)) {
      if (row.projectId === null) {
        setFocusNote('这条记录不属于可切换的持久化画布。');
        return;
      }
      const switched = await useWorkbench.getState().switchProject(row.projectId);
      if (!switched) {
        setFocusNote('切换画布失败；请在画布选择器中检查该画布是否仍存在。');
        return;
      }
    }
    setRoute('canvas');
    focusNode(row.nodeId);
  };

  const copyGroupCitation = async (group: EvidenceFindingGroup) => {
    if (!isCitable(group.record)) {
      notify('error', '离线样例或未通过校验的记录不能复制引用。');
      return;
    }
    const ok = await copyCitation(group.record);
    notify(ok ? 'success' : 'error', ok ? '引用已复制。' : '复制失败；请检查剪贴板权限。');
  };

  const exportCsv = () => {
    const excluded = includeFixtures ? 0 : ordered.filter((group) => group.row.fixture).length;
    const count = exportEvidenceCsv(ordered, includeFixtures);
    setNote(count === 0
      ? '没有可导出的记录：fixture 默认排除，请勾选「包含离线样例」或先打开 live 记录。'
      : `已导出 ${count} 个 finding 为 CSV。${excluded > 0 ? `已排除 ${excluded} 条离线样例。` : ''}`);
  };
  const exportJson = () => {
    const excluded = includeFixtures ? 0 : ordered.filter((group) => group.row.fixture).length;
    const count = exportEvidenceJson(ordered, includeFixtures, scope, {
      filter,
      sortKey,
      sortDirection,
      currentVersion,
    });
    setNote(count === 0
      ? '没有可导出的记录：fixture 默认排除，请勾选「包含离线样例」或先打开 live 记录。'
      : `已导出 ${count} 个 finding 为 JSON。${excluded > 0 ? `已排除 ${excluded} 条离线样例。` : ''}`);
  };
  const exportSelectedCsv = () => {
    const selected = comparedGroups;
    const count = exportEvidenceCsv(selected, includeFixtures);
    setNote(count === 0
      ? '没有可导出的选中记录：fixture 默认排除。'
      : `已导出选中的 ${count} 个 finding 为 CSV。`);
  };
  const exportSelectedJson = () => {
    const selected = comparedGroups;
    const count = exportEvidenceJson(selected, includeFixtures, `selected ${selected.length}`, {
      filter,
      sortKey,
      sortDirection,
      currentVersion,
      scope: 'selected',
    });
    setNote(count === 0
      ? '没有可导出的选中记录：fixture 默认排除。'
      : `已导出选中的 ${count} 个 finding 为 JSON。`);
  };
  const toggleExpanded = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const toggleFilter = (facet: ArrayFilterKey, value: string) => {
    setPage(1);
    setFocusGroup(null);
    setFilter((current) => {
      const values = current[facet];
      const next = values.includes(value)
        ? values.filter((candidate) => candidate !== value)
        : [...values, value];
      return { ...current, [facet]: next };
    });
  };
  const setSearch = (value: string) => {
    setPage(1);
    setFocusGroup(null);
    setFilter((current) => ({ ...current, search: value }));
  };
  const resetFilters = () => {
    setFilter(EMPTY_INDEX_FILTER);
    setPage(1);
    setFocusGroup(null);
  };
  const applyStaleFilter = (kind: 'superseded' | 'stale' | 'versionMismatch' | 'current' | 'unknown') => {
    setFilter(kind === 'versionMismatch'
      ? { ...EMPTY_INDEX_FILTER, version: ['mismatch'] }
      : { ...EMPTY_INDEX_FILTER, staleness: [kind] });
    setPage(1);
  };
  const toggleCompare = (key: string) => {
    // A dataset-version mismatch is the one pairing that is refused outright:
    // the two sides answer different questions and no banner can repair that.
    const incoming = groups.find((group) => group.key === key);
    const existing = groups.find((group) => group.key === compare[0]);
    if (incoming !== undefined && existing !== undefined && compare[0] !== key
      && incoming.row.datasetVersion !== existing.row.datasetVersion) {
      setCompareNote(`dataset 版本不同（${existing.row.datasetVersion} vs ${incoming.row.datasetVersion}）；不能并排比较。`);
      return;
    }
    const result = toggleCompareSelection(compare, key);
    setCompare(result.selected);
    setCompareNote(result.rejected ? `最多并排比较 ${MAX_COMPARE} 条；请先取消一条。` : null);
  };
  const closeCompare = () => {
    setCompareOpen(false);
    setCompare([]);
    setCompareNote(null);
  };
  const changeSort = (key: EvidenceSortKey) => {
    setSortKey(key);
    setSortDirection(key === 'time' || key === 'absEstimate' || key === 'nEff' ? 'desc' : 'asc');
    setPage(1);
    setFocusGroup(null);
  };
  const ariaSort = (key: EvidenceSortKey): 'ascending' | 'descending' | 'none' => (
    sortKey === key ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'
  );

  const scrollContainer = () => document.querySelector('[data-native-workbench]')?.shadowRoot?.querySelector<HTMLElement>('.wb-main') ?? null;
  const openGroup = (group: EvidenceFindingGroup) => {
    scrollRef.current = scrollContainer()?.scrollTop ?? window.scrollY;
    setDetail(group);
  };
  const closeGroup = () => {
    setDetail(null);
    requestAnimationFrame(() => {
      const container = scrollContainer();
      if (container) container.scrollTop = scrollRef.current;
      else window.scrollTo({ top: scrollRef.current });
    });
  };

  if (detail !== null) {
    return <MobileReader group={detail} onBack={closeGroup} />;
  }

  return (
    <section
      ref={attachSection}
      className="wb-index"
      data-evidence-index=""
      data-index-layout={layout}
      data-index-width={Math.round(width)}
      aria-label="证据索引"
    >
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">证据索引</div>
          <h1>只读投影 · 不触发模型或 dataset 查询</h1>
          <p data-index-scope="">
            {scope} · 当前 dataset {versionState === 'ready' ? currentVersion : versionState === 'loading' ? '读取中…' : 'unknown'}
            {scan?.truncated ? ' · 已截断到 2000 行' : ''}
          </p>
        </div>
        <div className="wb-index-actions">
          <button type="button" className="wb-toolbar-btn" onClick={load} disabled={loading} data-index-refresh="">
            <Icon name="refresh" />{loading ? '读取中…' : '刷新'}
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={exportCsv} disabled={ordered.length === 0} data-index-export-csv="">
            <Icon name="file" />CSV
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={exportJson} disabled={ordered.length === 0} data-index-export-json="">
            <Icon name="file" />JSON
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={exportSelectedCsv} disabled={comparedGroups.length === 0} data-index-export-selected-csv="">
            选中 CSV
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={exportSelectedJson} disabled={comparedGroups.length === 0} data-index-export-selected-json="">
            选中 JSON
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('canvas')} data-index-open-canvas="">
            <Icon name="layout" />打开画布
          </button>
        </div>
      </header>

      <div className="wb-index-tools">
        <label className="wb-index-search">
          <span>搜索</span>
          <input
            ref={searchRef}
            type="search"
            value={filter.search}
            placeholder="发现、实体、ID"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              const index = event.currentTarget.closest('[data-evidence-index]');
              index?.querySelector<HTMLElement>('[data-evidence-row]')?.focus();
            }}
            data-index-search=""
          />
        </label>
        <button
          type="button"
          className="wb-toolbar-btn"
          aria-expanded={railOpen}
          onClick={() => setRailOpen((current) => !current)}
          data-index-filter-toggle=""
        >
          <Icon name="filter" />筛选{filtersActive ? ` · ${filterCount(filter)}` : ''}
        </button>
        <label className="wb-index-sort">
          <span>排序</span>
          <select
            value={sortKey}
            data-index-sort=""
            onChange={(event) => changeSort(event.target.value as EvidenceSortKey)}
          >
            {(Object.keys(SORT_LABELS) as EvidenceSortKey[]).map((key) => (
              <option key={key} value={key}>{SORT_LABELS[key]}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            setSortDirection((current) => (current === 'asc' ? 'desc' : 'asc'));
            setPage(1);
          }}
          data-index-sort-direction={sortDirection}
          aria-label={`排序方向：${sortDirection === 'asc' ? '升序' : '降序'}`}
        >
          {sortDirection === 'asc' ? '↑ 升序' : '↓ 降序'}
        </button>
        {filtersActive ? (
          <button type="button" className="wb-toolbar-btn" onClick={resetFilters} data-index-filter-reset="">
            清除筛选
          </button>
        ) : null}
        <label className="wb-index-toggle">
          <input
            type="checkbox"
            checked={includeFixtures}
            onChange={(event) => setIncludeFixtures(event.target.checked)}
            data-index-include-fixtures=""
          />
          <span>导出包含{FIXTURE_PLAIN}（内部使用）</span>
        </label>
        <div className="wb-index-summary" data-index-summary="">
          <span>总 {summary.total}</span>
          <span>finding {groups.length}</span>
          <span>记录 {entries.length}</span>
          <span>可引用 {summary.citable}</span>
          <span>fixture {summary.fixture}</span>
          <span>stale {summary.stale}</span>
          <span>repaired {summary.repaired}</span>
          <span>failed {summary.failed}</span>
        </div>
      </div>

      <div className="wb-index-stale" data-index-stale-summary="">
        <span>扫描 {stale.scope} 个 finding</span>
        <button type="button" className="wb-pill wb-pill--stale" onClick={() => applyStaleFilter('stale')} data-index-stale-filter="stale">
          已过期 {stale.stale}
        </button>
        <button type="button" className="wb-pill wb-pill--warm" onClick={() => applyStaleFilter('versionMismatch')} data-index-stale-filter="versionMismatch">
          版本不一致 {stale.versionMismatch}
        </button>
        <button type="button" className="wb-pill wb-pill--material" onClick={() => applyStaleFilter('current')} data-index-stale-filter="current">
          当前 {stale.current}
        </button>
        <button type="button" className="wb-pill wb-pill--none" onClick={() => applyStaleFilter('unknown')} data-index-stale-filter="unknown">
          未检查 {stale.unknown}
        </button>
        <button type="button" className="wb-pill wb-pill--lineage" onClick={() => applyStaleFilter('superseded')} data-index-stale-filter="superseded">
          已被重跑替代 {stale.superseded}
        </button>
        {versionState === 'error' ? (
          <span className="wb-index-version-error" data-index-version-error="">
            <AbsenceNote cause="api_error" subject="当前 dataset 版本" onRetry={loadVersion} />
          </span>
        ) : null}
      </div>

      <div className="wb-index-compare-tray" data-index-compare-tray="">
        <span>比较 {compare.length}/{MAX_COMPARE}</span>
        {tray.map((item) => (
          <span
            key={item.key}
            className="wb-index-compare-item"
            data-compare-selection={item.key}
            data-compare-hidden={item.hidden ? 'true' : 'false'}
          >
            {item.group?.row.finding ?? item.key}
            {item.hidden ? <em>（已被筛选隐藏）</em> : null}
            <button type="button" className="wb-link-btn" onClick={() => toggleCompare(item.key)} data-compare-remove={item.key}>
              移除
            </button>
          </span>
        ))}
        <button
          type="button"
          className="wb-toolbar-btn"
          disabled={compare.length !== MAX_COMPARE}
          onClick={() => setCompareOpen(true)}
          data-index-compare-open=""
        >
          并排比较
        </button>
        {compareNote !== null ? <span role="status" data-index-compare-note="">{compareNote}</span> : null}
      </div>

      {error ? <div className="wb-index-warning" role="alert" data-index-error="">扫描警告：{error}</div> : null}
      {note ? <div className="wb-index-note" data-index-note="">{note}</div> : null}
      {focusNote ? <div className="wb-index-warning" data-index-focus-note="">{focusNote}</div> : null}
      {scan?.truncated ? <div className="wb-index-warning">超过 2000 行，已截断；请缩小筛选或项目范围。</div> : null}

      <div className="wb-index-body">
        <aside
          className={`wb-index-rail${railOpen || width >= 1080 ? ' is-open' : ''}`}
          aria-label="证据筛选"
          data-index-rail=""
        >
          <div className="wb-index-rail-head">
            <strong>筛选</strong>
            <button
              type="button"
              className="wb-link-btn"
              onClick={() => setRailOpen(false)}
              data-index-rail-close=""
            >
              收起
            </button>
          </div>
          <FilterFacet
            label="项目"
            facet="project"
            values={options.projects.map((project) => project.value)}
            selected={filter.project}
            onToggle={toggleFilter}
            labels={projectLabels}
          />
          <FilterFacet label="dataset" facet="dataset" values={options.dataset} selected={filter.dataset} onToggle={toggleFilter} />
          <FilterFacet label="条件" facet="condition" values={options.condition} selected={filter.condition} onToggle={toggleFilter} />
          <FilterFacet label="实体类型" facet="entityType" values={options.entityType} selected={filter.entityType} onToggle={toggleFilter} />
          <FilterFacet
            label="回答校验"
            facet="validation"
            values={options.validation}
            selected={filter.validation}
            onToggle={toggleFilter}
            labels={{ validated: '已验证', repaired: '已修复', failed: '未通过', unrecorded: '未记录' }}
          />
          <FilterFacet
            label="统计置信度"
            facet="confidence"
            values={options.confidence}
            selected={filter.confidence}
            onToggle={toggleFilter}
            labels={{ normal: '正常', degraded: '降级', unknown: '未计算' }}
          />
          <FilterFacet
            label="假设状态"
            facet="hypothesis"
            values={options.hypothesis}
            selected={filter.hypothesis}
            onToggle={toggleFilter}
            labels={{
              supported: '支持',
              refuted: '反驳',
              inconclusive: '证据不足',
              not_run: '未运行',
              not_linked: '未关联假设',
              unknown: '状态不可读',
            }}
          />
          <FilterFacet
            label="来源"
            facet="fixture"
            values={options.fixture}
            selected={filter.fixture}
            onToggle={toggleFilter}
            labels={{ live: 'live/imported', fixture: FIXTURE_PLAIN }}
          />
          <FilterFacet
            label="新鲜度"
            facet="staleness"
            values={options.staleness}
            selected={filter.staleness}
            onToggle={toggleFilter}
            labels={{ current: '当前', stale: '已过期', unknown: '未检查', superseded: '已被重跑替代' }}
          />
          <FilterFacet
            label="dataset 版本比对"
            facet="version"
            values={options.version}
            selected={filter.version}
            onToggle={toggleFilter}
            labels={{ match: '与当前一致', mismatch: '版本不一致', unknown: '无法比较' }}
          />
          <FilterFacet
            label="查询方向"
            facet="direction"
            values={options.direction}
            selected={filter.direction}
            onToggle={toggleFilter}
            labels={{ both: '双向', out: '仅出边', in: '仅入边', not_recorded: '未记录' }}
          />
          <FilterFacet label="kind" facet="kind" values={options.kind} selected={filter.kind} onToggle={toggleFilter} />
        </aside>

        <div className="wb-index-main">
      {compareOpen && comparedGroups.length === MAX_COMPARE ? (
        <section
          className="wb-index-compare"
          data-index-compare-view=""
          data-compare-citable={gate.citable ? 'true' : 'false'}
          aria-label="两条证据并排比较"
        >
          <header className="wb-index-compare-head">
            <h2>并排比较 · 只读</h2>
            <button type="button" className="wb-toolbar-btn" onClick={closeCompare} data-index-compare-close="">
              <Icon name="close" />关闭并清空
            </button>
          </header>
          {banners.length > 0 ? (
            <div className="wb-index-warning" data-index-compare-banner="">{banners.join(' ')}</div>
          ) : null}
          <table className="wb-compare-facts" data-compare-facts="">
            <caption>四字段差异；缺值写 not_recorded，不推断。</caption>
            <thead>
              <tr>
                <th scope="col">侧</th>
                <th scope="col">condition</th>
                <th scope="col">dataset</th>
                <th scope="col">revision</th>
                <th scope="col">scan coverage</th>
              </tr>
            </thead>
            <tbody>
              {gate.sides.map((side, index) => (
                <tr key={side.key} data-compare-fields={index + 1} data-compare-field-citable={side.citable ? 'true' : 'false'}>
                  <th scope="row">侧 {index + 1}</th>
                  <td data-compare-field="condition">{side.condition ?? 'not_recorded'}</td>
                  <td data-compare-field="dataset">{side.datasetVersion ?? 'not_recorded'}</td>
                  <td data-compare-field="revision">{side.revision === null ? 'not_recorded' : `r${side.revision}`}</td>
                  <td data-compare-field="scan">{side.scanCoverage ?? 'not_recorded'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {gate.citable ? null : (
            <div className="wb-index-warning" role="alert" data-compare-uncitable="">
              整块不可引用：{gate.reasons.join('；')}。引用串与导出文件都会带此标记；截图与自行选区不在此保证内。
            </div>
          )}
          <p className="wb-hyp-readonly" data-compare-scope="">
            比较只保证界面与它生成的导出文件；截图与自行选区不在此保证内。
          </p>
          <div className="wb-index-compare-grid">
            {comparedGroups.map((group, index) => (
              <article
                key={group.key}
                className="wb-index-compare-side"
                data-compare-side={index + 1}
                data-compare-record={group.row.recordId}
              >
                <EvidenceSpecimen record={group.record} variant="compact" />
                <div className="wb-index-compare-actions">
                  <button type="button" className="wb-toolbar-btn" onClick={() => { void openCanvas(group.row); }} data-compare-focus="">
                    定位
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    disabled={!isCitable(group.record) || !gate.citable}
                    title={gate.citable ? undefined : '整块不可引用；原因见上方'}
                    onClick={() => { void copyGroupCitation(group); }}
                    data-compare-copy=""
                  >
                    复制引用
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}
      {loading ? <div className="wb-index-state" data-index-loading="">读取本地画布中的证据记录…</div> : null}
      {!loading && entries.length === 0 ? (
        <div data-index-empty="">
          <AbsenceNote cause="no_record" subject="已保存的证据记录">
          {readOnly ? null : (
            <div className="wb-index-empty-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => {
                  setRoute('research');
                  focusResearchEntry();
                }}
                data-index-empty-research=""
              >
                <Icon name="spark" />去研究起点提问
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => setRoute('sessions')}
                data-index-empty-sessions=""
              >
                <Icon name="book" />去会话导入
              </button>
            </div>
          )}
          </AbsenceNote>
        </div>
      ) : null}
      {!loading && entries.length > 0 && ordered.length === 0 ? (
        <div className="wb-index-state" data-index-empty="">
          当前筛选下没有记录。
          <button type="button" className="wb-toolbar-btn" onClick={resetFilters}>清除筛选</button>
        </div>
      ) : null}

      {!compareOpen && ordered.length > 0 && layout === 'table' ? (
        <div className="wb-index-scroll">
          <table className="wb-index-table" data-index-table="">
            <caption>{scope}；一 finding 一行，展开查看各 turn；集合留在记录内部。</caption>
            <thead>
              <tr>
                <th scope="col" aria-sort={ariaSort('time')}>发现</th>
                <th scope="col">实体/配对</th>
                <th scope="col">条件 · dataset</th>
                <th scope="col">统计量</th>
                <th scope="col" aria-sort={ariaSort('absEstimate')}>estimate</th>
                <th scope="col" aria-sort={ariaSort('nEff')}>n</th>
                <th scope="col" aria-sort={ariaSort('pAdj')}>p_adj</th>
                <th scope="col" aria-sort={ariaSort('q')}>q</th>
                <th scope="col">回答校验</th>
                <th scope="col">置信度</th>
                <th scope="col">来源</th>
                <th scope="col">hypothesis</th>
                <th scope="col">记录时间</th>
                <th scope="col">turn / 修复</th>
                <th scope="col">比较</th>
                <th scope="col">定位</th>
              </tr>
            </thead>
            <tbody>
              {pageData.rows.map((group) => {
                const row = group.row;
                const current = rowIsCurrent(row);
                const isOpen = expanded.has(group.key);
                return (
                  <Fragment key={group.key}>
                    <tr
                      data-evidence-row=""
                      data-evidence-group={group.key}
                      data-group-turns={group.turns}
                      data-group-attempts={group.attempts}
                      data-group-failures={group.failures}
                      data-group-state={group.currentState}
                      data-record-id={row.recordId}
                      data-record-ids={group.rows.map((turn) => turn.recordId).join(',')}
                      data-node-id={row.nodeId}
                      data-project-id={row.projectId ?? ''}
                      data-fixture={row.fixture ? 'true' : 'false'}
                      data-citable={row.citable ? 'true' : 'false'}
                      data-validation={row.validationState ?? 'none'}
                      data-stale={row.staleness === 'stale' ? 'true' : 'false'}
                      data-row-focused={focusGroup === group.key ? 'true' : 'false'}
                      className={[
                        selectedId === row.nodeId ? 'is-current' : '',
                        focusGroup === group.key ? 'is-focused' : '',
                      ].filter(Boolean).join(' ')}
                      tabIndex={0}
                      aria-label={`${row.finding}；${groupCountText(group)}；Enter 打开，Space 加入比较，C 复制引用`}
                      onKeyDown={(event) => {
                        if ((event.target as HTMLElement).closest('button')) return;
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void openCanvas(row);
                        } else if (event.key === ' ') {
                          event.preventDefault();
                          toggleCompare(group.key);
                        } else if (event.key.toLowerCase() === 'c') {
                          event.preventDefault();
                          void copyGroupCitation(group);
                        }
                      }}
                    >
                      <td className="wb-index-finding">
                        <span>{row.finding}</span>
                        <span className="wb-index-project">{projectLabel(group)}</span>
                      </td>
                      <td className="wb-index-subject">{row.subject}</td>
                      <td>
                        <span>{row.condition} · {row.datasetVersion}</span>
                        <span className="wb-index-project" data-row-pin={row.datasetVersion}>
                          pin {row.datasetVersion} · analysis {row.analysisId ?? 'not_recorded'}
                        </span>
                        {versionStatusOf(group, currentVersion) === 'mismatch' ? (
                          <span className="wb-pill wb-pill--warm" data-row-version-mismatch="">版本不一致</span>
                        ) : null}
                      </td>
                      <td>{row.statLabel}</td>
                      <td className="wb-index-num" data-row-estimate="">
                        {row.estimateText}
                        <span className="wb-index-project">{row.ciText}</span>
                      </td>
                      <td className="wb-index-num">{row.nEffText}</td>
                      <td className="wb-index-num">{row.pAdjText}</td>
                      <td className="wb-index-num">{row.qText}</td>
                      <td>
                        <span className={`wb-pill wb-pill--${group.currentState === 'unrecorded' ? 'none' : group.currentState}`} data-row-validation="">
                          {row.validationText}
                        </span>
                      </td>
                      <td>{row.confidenceText}</td>
                      <td>
                        <span className={`wb-pill ${row.fixture ? 'wb-pill--fixture' : 'wb-pill--material'}`}>
                          {row.fixture ? 'fixture' : 'live/imported'}
                        </span>
                        {row.staleness === 'stale' ? <span className="wb-pill wb-pill--stale">stale</span> : null}
                        <span className="wb-pill wb-pill--material" data-row-direction={row.queryDirection ?? 'not_recorded'}>
                          {row.queryDirection === 'both' ? '双向' : row.queryDirection === 'out' ? '仅出边' : row.queryDirection === 'in' ? '仅入边' : '方向未记录'}
                        </span>
                        {group.superseded === true ? (
                          <span className="wb-pill wb-pill--lineage" data-row-superseded="">已被重跑替代</span>
                        ) : null}
                      </td>
                      <td className="wb-index-hypothesis">
                        {row.hypothesis ? `假设 ${row.hypothesis.id} · r${row.hypothesis.revision ?? 'not_recorded'} · ${row.hypothesis.status}` : '未关联假设'}
                      </td>
                      <td className="wb-index-time">{row.capturedAt ?? '未记录时间'}</td>
                      <td className="wb-index-turns">
                        <span data-group-count="">{groupCountText(group)}</span>
                        {group.turns > 1 ? (
                          <button
                            type="button"
                            className="wb-link-btn"
                            aria-expanded={isOpen}
                            data-group-expand=""
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleExpanded(group.key);
                            }}
                          >
                            {isOpen ? '收起 turns' : '展开 turns'}
                          </button>
                        ) : null}
                        {row.kind === 'module_stability' && group.record.payload?.scope === 'module' ? (
                          <button
                            type="button"
                            className="wb-link-btn"
                            onClick={(event) => {
                              event.stopPropagation();
                              openGroup(group);
                            }}
                            data-open-module-pairs=""
                          >
                            配对表（{group.row.relationCount ?? group.record.payload.pairs?.length ?? 0}）
                          </button>
                        ) : null}
                        {group.superseded === true ? (
                          <button
                            type="button"
                            className="wb-link-btn"
                            onClick={(event) => {
                              event.stopPropagation();
                              openGroup(group);
                            }}
                            data-open-lineage=""
                          >
                            谱系 diff
                          </button>
                        ) : null}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          aria-pressed={compare.includes(group.key)}
                          onClick={() => toggleCompare(group.key)}
                          data-compare-toggle={group.key}
                        >
                          {compare.includes(group.key) ? '已选' : '比较'}
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          title={current ? '在画布中定位' : '切换到该画布并定位'}
                          onClick={() => { void openCanvas(row); }}
                          data-row-focus=""
                          data-row-cross-project={current ? 'false' : 'true'}
                        >
                          定位
                        </button>
                      </td>
                    </tr>
                    {isOpen ? group.rows.map((turn, index) => (
                      <tr
                        key={turn.recordId}
                        className="wb-index-turn"
                        data-evidence-turn=""
                        data-group-key={group.key}
                        data-turn-index={index + 1}
                        data-turn={turn.turn ?? ''}
                        data-record-id={turn.recordId}
                        data-validation={turn.validationState ?? 'none'}
                        data-attempt-count={turn.attemptCount}
                      >
                        <td className="wb-index-turn-label" colSpan={11}>
                          <span>{turnLabel(group, index)}</span>
                          <span>{turn.validationText} · {turn.attemptCount} 次答案提交 · {turn.failedAttemptCount} 次修复</span>
                          <span className="wb-index-project">{turn.recordId}</span>
                        </td>
                        <td colSpan={5}>
                          <button
                            type="button"
                            className="wb-toolbar-btn"
                            onClick={() => { void openCanvas(turn); }}
                            data-turn-focus=""
                          >
                            定位此 turn
                          </button>
                        </td>
                      </tr>
                    )) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {!compareOpen && ordered.length > 0 && layout === 'cards' ? (
        <div className="wb-index-cards">
          {pageData.rows.map((group) => (
            <div
              key={group.key}
              className="wb-index-card"
              data-evidence-card=""
              data-evidence-group={group.key}
              data-row-focused={focusGroup === group.key ? 'true' : 'false'}
              data-record-id={group.row.recordId}
              data-group-turns={group.turns}
              data-group-attempts={group.attempts}
              data-group-failures={group.failures}
              data-fixture={group.row.fixture ? 'true' : 'false'}
            >
              <button type="button" className="wb-index-card-open" onClick={() => openGroup(group)} data-card-open="">
                <span className="wb-index-card-finding">{group.row.finding}</span>
                <span className="wb-index-card-meta">{group.row.subject} · {group.row.statLabel} {group.row.estimateText}</span>
                <span className="wb-index-card-meta" data-card-pin={group.row.datasetVersion}>
                  {group.row.condition} · dataset {group.row.datasetVersion} · analysis {group.row.analysisId ?? 'not_recorded'}
                </span>
                <span className="wb-index-card-meta">{group.row.ciText} · {group.row.hypothesis ? `假设 ${group.row.hypothesis.id} · r${group.row.hypothesis.revision ?? 'not_recorded'} · ${group.row.hypothesis.status}` : '未关联假设'} · {group.row.capturedAt ?? '未记录时间'}</span>
                <span className="wb-index-card-group" data-group-count="">{groupCountText(group)}</span>
                <span className="wb-index-card-seals">
                  <span className={`wb-pill wb-pill--${group.currentState === 'unrecorded' ? 'none' : group.currentState}`}>{group.row.validationText}</span>
                  {group.row.fixture ? <span className="wb-pill wb-pill--fixture">fixture</span> : null}
                  {group.row.staleness === 'stale' ? <span className="wb-pill wb-pill--stale">stale</span> : null}
                  {versionStatusOf(group, currentVersion) === 'mismatch' ? <span className="wb-pill wb-pill--warm">版本不一致</span> : null}
                  {group.superseded === true ? <span className="wb-pill wb-pill--lineage">已被重跑替代</span> : null}
                  <span className="wb-pill wb-pill--material" data-card-direction={group.row.queryDirection ?? 'not_recorded'}>
                    {group.row.queryDirection === 'both' ? '双向' : group.row.queryDirection === 'out' ? '仅出边' : group.row.queryDirection === 'in' ? '仅入边' : '方向未记录'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                aria-pressed={compare.includes(group.key)}
                onClick={() => toggleCompare(group.key)}
                data-compare-toggle={group.key}
              >
                {compare.includes(group.key) ? '已选' : '比较'}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {!compareOpen && ordered.length > 0 ? (
        <nav className="wb-index-pagination" aria-label="证据索引分页" data-index-pagination="">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={pageData.page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            data-index-page-prev=""
          >
            上一页
          </button>
          <span data-index-page-count="">
            第 {pageData.page} / {pageData.pageCount} 页 · {pageData.total} 个 finding · 每页 {pageData.pageSize}
          </span>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={pageData.page >= pageData.pageCount}
            onClick={() => setPage((current) => Math.min(pageData.pageCount, current + 1))}
            data-index-page-next=""
          >
            下一页
          </button>
        </nav>
      ) : null}
        </div>
      </div>
    </section>
  );
}
