import { useEffect, useRef, useState } from 'react';
import { CONDITION_LABEL, DIRECTION_LABEL, type ResearchCondition, type ResearchDirection, type ResearchEntity, type ResearchMode } from '../lib/research.ts';
import { compositionQuestion, type ResearchComposition } from '../lib/canvas-drafts.ts';
import { datasetVersion, searchEntities } from '../lib/host-bridge.ts';
import { Icon } from '../canvas/icons.tsx';
import { getResearchExampleLabel, resolveResearchExample } from '../lib/research-example.ts';
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import { researchIdentityIssues } from '../lib/research-identity.ts';
import { isImeComposing } from '../lib/a11y.ts';

export type EntityType = 'gene' | 'metabolite' | 'microbe' | 'root_trait' | 'variant';
type Side = 'src' | 'dst';

const TYPE_LABEL: Record<EntityType, string> = {
  gene: '基因',
  metabolite: '代谢物',
  microbe: '微生物',
  root_trait: '根系性状',
  variant: '变异位点',
};
const TYPES = Object.keys(TYPE_LABEL) as EntityType[];
const CONDITIONS = Object.keys(CONDITION_LABEL) as ResearchCondition[];
const DIRECTIONS = Object.keys(DIRECTION_LABEL) as ResearchDirection[];

function entityLabel(entity: ResearchEntity | undefined): string {
  if (entity === undefined) return '未选择';
  return entity.label ? `${entity.label}（${entity.type}:${entity.id}）` : `${entity.type}:${entity.id}`;
}

export function useResearchComposer(initial?: ResearchComposition) {
  const [mode, setModeState] = useState<ResearchMode>(initial?.mode ?? 'entity');
  const [side, setSideState] = useState<Side>('src');
  const [condition, setCondition] = useState<ResearchCondition>(initial?.condition ?? 'paired_response');
  const [direction, setDirection] = useState<ResearchDirection>(initial?.direction ?? 'both');
  const [type, setTypeState] = useState<EntityType>('gene');
  const [query, setQueryState] = useState('');
  const [results, setResults] = useState<ResearchEntity[]>([]);
  const [selected, setSelectedState] = useState<Partial<Record<Side, ResearchEntity>>>({ src: initial?.src, dst: initial?.dst });
  const [loading, setLoading] = useState(false);
  const [exampleLoading, setExampleLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersionState] = useState<string | null>(initial?.datasetVersion ?? null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const [liveVersion, setLiveVersion] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const searchEpoch = useRef(0);
  const activeSearch = useRef<number | null>(null);
  const versionEpoch = useRef(0);
  useEffect(() => () => { searchEpoch.current += 1; versionEpoch.current += 1; }, []);

  // Search results belong to an exact query, type, mode and destination slot.
  // Invalidate synchronously so an old response cannot arrive between the
  // input event and the next React effect/paint.
  const resetSearch = () => {
    searchEpoch.current += 1;
    activeSearch.current = null;
    setLoading(false);
    setExampleLoading(false);
    setResults([]);
    setSearched(false);
    setError(null);
  };
  const setQuery = (value: string) => { resetSearch(); setQueryState(value); };
  const setType = (value: EntityType) => { resetSearch(); setTypeState(value); };
  const setMode = (value: ResearchMode) => { resetSearch(); setModeState(value); };
  const setSide = (value: Side) => { resetSearch(); setSideState(value); };
  const setVersion = (value: string | null) => {
    versionEpoch.current += 1;
    setVersionLoading(false);
    setVersionError(null);
    resetSearch();
    setVersionState(value);
  };
  const setSelected: typeof setSelectedState = value => { resetSearch(); setSelectedState(value); };
  const refreshVersion = async (adoptMissing = false) => {
    const epoch = ++versionEpoch.current;
    setVersionLoading(true);
    const value = await datasetVersion();
    if (epoch !== versionEpoch.current) return;
    setLiveVersion(value);
    if (version === null && (initial === undefined || adoptMissing)) setVersion(value);
    setVersionError(value === null ? '数据集 API 不可用；仍可复制问题，请重新读取版本后搜索。' : null);
    setVersionLoading(false);
  };
  useEffect(() => {
    void refreshVersion();
  // The initial draft's dataset stays pinned until the user explicitly updates it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const composition: ResearchComposition = { mode, ...selected, condition, direction, datasetVersion: version };
  const preview = compositionQuestion(composition);
  const identityIssues = researchIdentityIssues(composition);

  const fillExample = async () => {
    if (activeSearch.current !== null) return;
    resetSearch();
    const epoch = ++searchEpoch.current;
    activeSearch.current = epoch;
    setExampleLoading(true);
    setStatus(null);
    try {
      const entities = await resolveResearchExample(version);
      if (epoch !== searchEpoch.current) return;
      setSelectedState(entities);
      setModeState('pair');
      setSideState('src');
      setTypeState('gene');
      setQueryState('');
      setStatus('已从所选数据集填入示例实体；未找到直接关系也会如实返回。');
    } catch (caught) {
      if (epoch === searchEpoch.current) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (epoch === searchEpoch.current) { activeSearch.current = null; setExampleLoading(false); }
    }
  };

  const search = async () => {
    if (activeSearch.current !== null) return;
    const text = query.trim();
    if (text.length < 2) {
      setError('至少输入 2 个字符');
      return;
    }
    if (version === null) { setError('尚未读到数据集版本；请稍后重试，原选择保持不变。'); return; }
    setLoading(true);
    setResults([]);
    setSearched(true);
    setError(null);
    const epoch = ++searchEpoch.current;
    activeSearch.current = epoch;
    try {
      const items = await searchEntities(type, text, 8, version);
      if (epoch === searchEpoch.current) setResults(items);
    } catch (caught) {
      if (epoch === searchEpoch.current) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (epoch === searchEpoch.current) {
        activeSearch.current = null;
        setLoading(false);
      }
    }
  };

  const pick = (entity: ResearchEntity) => {
    setSelected((current) => ({ ...current, [mode === 'entity' ? 'src' : side]: entity }));
    setResults([]);
    setSearched(false);
    setQuery('');
    if (mode === 'pair' && side === 'src' && selected.dst === undefined) setSide('dst');
  };

  const chooseSide = (next: Side) => {
    setSide(next);
    setQuery('');
    setResults([]);
    setSearched(false);
    setError(null);
    const entity = selected[next];
    if (entity && TYPES.includes(entity.type as EntityType)) setType(entity.type as EntityType);
  };
  const remove = (target: Side) => {
    setSelected(current => ({ ...current, [target]: undefined }));
    chooseSide(target);
  };

  return { mode, setMode, side, setSide, condition, setCondition, direction, setDirection, type, setType, query, setQuery, results, setResults, selected, setSelected, loading, searched, setSearched, error, setError, version, versionError, status, setStatus, preview, search, pick, chooseSide, remove, composition, liveVersion, setVersion, identityIssues, exampleLoading, fillExample, refreshVersion, versionLoading };
}

export function ResearchComposer({ controller }: { controller: ReturnType<typeof useResearchComposer> }) {
  useDomainExtensions();
  const exampleLabel = getResearchExampleLabel();
  const { mode, setMode, side, setSide, condition, setCondition, direction, setDirection, type, setType, query, setQuery, results, setResults, selected, loading, searched, error, search, pick, chooseSide, remove, version, versionError, liveVersion, setVersion, identityIssues, exampleLoading, fillExample, refreshVersion, versionLoading } = controller;
  return (
        <div className="wb-research-form">
          <div className="wb-research-note" data-research-dataset="">
            dataset {version ?? 'not_recorded（尚未读到版本）'}
            {liveVersion && liveVersion !== version ? <button type="button" className="wb-toolbar-btn" data-research-update-dataset="" onClick={() => setVersion(liveVersion)}>改用当前 dataset {liveVersion}</button> : null}
            {versionError ? <span role="status">{versionError}</span> : null}
            {versionError || version === null ? <button type="button" className="wb-toolbar-btn" data-research-retry-version="" disabled={versionLoading}
              onClick={() => { void refreshVersion(true); }}>{versionLoading ? '读取版本中…' : '重新读取数据集版本'}</button> : null}
          </div>
          <div className="wb-research-row" role="group" aria-label="查询模式">
            {(['entity', 'pair'] as ResearchMode[]).map((item) => (
              <button
                key={item}
                type="button"
                className={`wb-toolbar-btn${mode === item ? ' is-active' : ''}`}
                aria-pressed={mode === item}
                data-research-mode={item}
                onClick={() => { setMode(item); setSide(item === 'pair' && selected.src !== undefined && selected.dst === undefined ? 'dst' : 'src'); setResults([]); }}
              >
                {item === 'entity' ? '单实体' : '配对'}
              </button>
            ))}
            <span className="wb-toolbar-sep" aria-hidden="true" />
            <label className="wb-research-field">
              <span>条件</span>
              <select value={condition} onChange={(event) => setCondition(event.target.value as ResearchCondition)} data-research-condition="">
                {CONDITIONS.map((item) => <option key={item} value={item}>{CONDITION_LABEL[item]}</option>)}
              </select>
            </label>
            {mode === 'entity' ? (
              <label className="wb-research-field">
                <span>方向</span>
                <select value={direction} onChange={(event) => setDirection(event.target.value as ResearchDirection)} data-research-direction="">
                  {DIRECTIONS.map((item) => <option key={item} value={item}>{DIRECTION_LABEL[item]}</option>)}
                </select>
              </label>
            ) : null}
          </div>

          {mode === 'pair' ? <div className="wb-research-row" role="group" aria-label="选择要编辑的配对实体">
            {(['src', 'dst'] as Side[]).map(target => <button key={target} type="button"
              className={`wb-toolbar-btn${side === target ? ' is-active' : ''}`}
              aria-pressed={side === target} aria-label={target === 'src' ? '编辑左侧实体' : '编辑右侧实体'}
              data-research-side={target} onClick={() => chooseSide(target)}>
              {target === 'src' ? '左侧实体' : '右侧实体'} · {selected[target] ? '已选，可替换' : '待选择'}
            </button>)}
          </div> : null}
          <div className="wb-research-row">
            <label className="wb-research-field">
              <span>实体类型</span>
              <select value={type} onChange={(event) => setType(event.target.value as EntityType)} data-research-type="">
                {TYPES.map((item) => <option key={item} value={item}>{TYPE_LABEL[item]}</option>)}
              </select>
            </label>
            <label className="wb-research-field wb-research-field--grow">
              <span>{mode === 'pair' ? (side === 'src' ? '左侧实体' : '右侧实体') : '实体'}</span>
              <input
                type="search"
                value={query}
                placeholder="label 或 ID（至少 2 个字符）"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isImeComposing(event)) {
                    event.preventDefault();
                    void search();
                  }
                }}
                data-research-search=""
              />
            </label>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void search(); }} disabled={loading} data-research-search-button="">
              <Icon name="book" />{loading ? '搜索中…' : '搜索'}
            </button>
          </div>

          {error ? <div className="wb-index-warning" role="alert" data-research-error="">{error}</div> : null}
          {identityIssues.map(issue => <div key={issue} className="wb-index-warning" role="alert" data-research-identity-error="">{issue}</div>)}
          {searched && results.length === 0 && error === null && !loading ? (
            <div className="wb-research-note" data-research-no-results="">没有匹配实体；检查类型或输入。</div>
          ) : null}
          {results.length > 0 ? (
            <ul className="wb-research-results">
              {results.map((item) => (
                <li key={`${item.type}:${item.id}`}>
                  <button type="button" className="wb-research-result" data-research-result="" onClick={() => pick(item)}>
                    <span>{item.label ?? item.id}</span>
                    <span className="wb-research-id">{item.type}:{item.id}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="wb-research-selected">
            <span className="wb-research-label">已选</span>
            {selected.src ? (
              <span className="wb-research-chip" data-research-selected="src">
                {entityLabel(selected.src)}
                <button type="button" aria-label="移除左侧实体" onClick={() => remove('src')}>
                  <Icon name="close" size={11} />
                </button>
              </span>
            ) : <span className="wb-research-note">尚未选择实体</span>}
            {mode === 'pair' && selected.dst ? (
              <span className="wb-research-chip" data-research-selected="dst">
                {entityLabel(selected.dst)}
                <button type="button" aria-label="移除右侧实体" onClick={() => remove('dst')}>
                  <Icon name="close" size={11} />
                </button>
              </span>
            ) : null}
          </div>

          {exampleLabel ? (
            <div className="wb-research-examples">
              <span>示例</span>
              <button
                type="button"
                className="wb-toolbar-btn"
                data-research-example=""
                disabled={exampleLoading || loading || version === null}
                onClick={() => { void fillExample(); }}
              >
                {exampleLoading ? '核对示例实体…' : exampleLabel}
              </button>
            </div>
          ) : null}
        </div>
  );
}
