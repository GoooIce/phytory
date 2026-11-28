import { createContext, memo, useContext, useLayoutEffect, useRef, useState } from 'react';
import { shallow } from 'zustand/shallow';
import { z } from 'zod';
import {
  CopilotSurface,
  createCopilotCatalogComponent,
  useSurfaceValue,
  type CopilotCatalogComponent,
} from '../lib/copilotkit-bridge.tsx';
import {
  SurfaceCatalog,
  createResearchPreviewProcessor,
  researchPreviewVersion as version,
  type SurfaceModel,
} from '../lib/research-preview-surface.ts';
import type { VerificationSource } from '../lib/verification-sources.ts';

export interface CanvasContextSourceReading {
  nodeId: string;
  label: string;
  direct: boolean;
  layer: string;
  status: string;
  identity: { label: string; value: string }[];
}

export type CanvasResearchReading =
  | { kind: 'criterion'; statement: string; gap: string; source: string; attribution?: string }
  | { kind: 'criterionSource'; text: string; source: string }
  | { kind: 'coverage'; matched: number | null; returned: number | null; published: number | null; currentEdge?: { src: string | null; dst: string | null } | null }
  | { kind: 'interpretation'; text: string }
  | { kind: 'verificationStop' }
  | { kind: 'investigationStop' }
  | { kind: 'goal'; text: string }
  | { kind: 'verificationSources'; investigation: string | null; evidence: string | null }
  | { kind: 'contextSources'; stage: 'preview' | 'saved' | 'authorization'; directCount: number;
      missingDirectCount: number; items: CanvasContextSourceReading[] }
  | { kind: 'target'; pair: string; condition: string; datasetVersion: string };

type Criterion = Extract<CanvasResearchReading, { kind: 'criterion' }>;
const components = {
  criterion: 'VerificationCriterion', coverage: 'RelationCoverage',
  interpretation: 'AcceptedInterpretation', target: 'HypothesisTarget',
  goal: 'ResearchGoal', verificationSources: 'VerificationSources',
  criterionSource: 'VerificationCriterionSource',
  verificationStop: 'VerificationInterruption',
  investigationStop: 'InvestigationInterruption',
  contextSources: 'ExecutionContextSources',
} satisfies Record<CanvasResearchReading['kind'], string>;

function ContextSourcesReading({ stage, directCount, missingDirectCount, items }: Extract<CanvasResearchReading, { kind: 'contextSources' }>) {
  const inheritedCount = items.filter(item => !item.direct).length;
  return <section data-canvas-context-sources="" data-context-source-stage={stage} aria-label="本次上下文来源">
    <details className="nodrag nopan" open={stage === 'authorization' && inheritedCount > 0}>
      <summary data-context-source-count="">{stage === 'saved' ? '已保存来源' : '本次发送来源'} {items.length} 项 · 直接选用 {items.length - inheritedCount} · 沿线带入 {inheritedCount}</summary>
      <ol className="nodrag nopan nowheel" style={{ maxHeight: 260, overflow: 'auto', overflowWrap: 'anywhere' }} tabIndex={0}
        aria-label="按完整输入顺序排列的来源" onKeyDown={event => event.stopPropagation()}>
        {items.map((item, index) => <li key={JSON.stringify([index, item.nodeId])} data-context-source-node={item.nodeId}
          data-context-source-role={item.direct ? 'direct' : 'inherited'} data-context-source-order={index + 1}>
          <strong>{item.direct ? '直接选用' : '沿线带入'}</strong> · <span title={item.label}>{item.label.length > 130 ? `${item.label.slice(0, 130)}…` : item.label}</span>
          <div><small>{item.layer} · {item.status}</small></div>
          <details><summary>节点与快照身份</summary><dl>
            {item.identity.map(field => <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}
          </dl></details>
        </li>)}
      </ol>
    </details>
    {missingDirectCount > 0 ? <p role="status">直接选择了 {directCount} 项，其中 {missingDirectCount} 项尚未进入完整输入，请核对来源。</p> : null}
  </section>;
}

/** Native canvas navigation, scoped by the mounting node, never supplied by
 * the A2UI data model. */
export const VerificationSourceActions = createContext<{
  open: (source: VerificationSource) => void;
  restore?: { source: VerificationSource; nonce: number };
} | null>(null);

export const CriterionExcerptAction = createContext<((original: string, start: number, end: number) => void) | null>(null);

/** A textarea exposes UTF-16 offsets after normalizing line endings. Map its
 * boundaries back to the exact native text before recording a citation. */
function originalOffset(text: string, offset: number) {
  let raw = 0;
  for (let i = 0; i < offset && raw < text.length; i++) {
    raw += text.startsWith('\r\n', raw) ? 2 : 1;
  }
  return raw;
}

function CriterionSourceReading({ text, source }: Extract<CanvasResearchReading, { kind: 'criterionSource' }>) {
  const quote = useContext(CriterionExcerptAction);
  const reader = useRef<HTMLTextAreaElement>(null);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const canQuote = quote !== null;
  useLayoutEffect(() => {
    const input = reader.current;
    if (!input) return;
    // The native workbench lives in a shadow root. Its textarea owns the
    // selection, while document.activeElement only identifies the host.
    const syncSelection = () => {
      const { selectionStart, selectionEnd } = input;
      if (selectionStart === selectionEnd) { setRange(null); return; }
      const start = originalOffset(text, selectionStart), end = originalOffset(text, selectionEnd);
      setRange(previous => previous?.start === start && previous.end === end ? previous : { start, end });
    };
    const events = ['select', 'selectionchange', 'keyup', 'pointerup'] as const;
    for (const name of events) input.addEventListener(name, syncSelection);
    syncSelection();
    return () => { for (const name of events) input.removeEventListener(name, syncSelection); };
  }, [canQuote, text]);
  return <section aria-label="判据只读来源" data-criterion-source="">
    <p>{source}</p>
    {quote ? <>
      <textarea ref={reader} readOnly value={text} rows={7} aria-label="判据来源原文，可选择文字"
        className="wb-criterion-original wb-criterion-picker nodrag nopan nowheel" />
      <button type="button" className="wb-toolbar-btn" disabled={!range} data-quote-selected-passage="" onClick={() => {
        const input = reader.current;
        if (!input || input.selectionEnd <= input.selectionStart || input.value !== text.replace(/\r\n?/g, '\n')) return;
        quote(text, originalOffset(text, input.selectionStart), originalOffset(text, input.selectionEnd));
      }}>引用选中原文</button>
      {range && <small className="wb-reading-basis" data-criterion-native-range=""> 原文选区 · UTF-16 [{range.start}, {range.end})</small>}
    </> : <pre className="wb-criterion-original wb-verification-statement nodrag nopan nowheel" tabIndex={0}>{text}</pre>}
  </section>;
}

function SourceLinks({ value }: { value: Extract<CanvasResearchReading, { kind: 'verificationSources' }> }) {
  const actions = useContext(VerificationSourceActions);
  const returning = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);
  const nonce = actions?.restore?.nonce;
  useLayoutEffect(() => {
    if (nonce !== undefined) (returning.current ?? section.current)?.focus();
  }, [nonce]);
  return <nav ref={section} tabIndex={-1} className="wb-verification-sources" aria-label="核验来源">
    <h3>画布上的核验来源</h3>
    {(['investigation', 'evidence'] as const).map(source => {
      const role = source === 'investigation' ? '原调查' : '来源配对证据';
      const name = value[source];
      return <div key={source}><span>{role}</span>{name && actions
        ? <button type="button" className="wb-source-link nodrag nopan" data-verification-source={source}
          ref={actions.restore?.source === source ? returning : undefined} title={name} aria-label={`在画布定位${role}，${name}`}
          onClick={() => actions.open(source)}>{name}</button>
        : <small>{name ?? '现有记录无法定位'}</small>}</div>;
    })}
  </nav>;
}

/** Locate an author's own heading. The whole original stays selectable, in order. */
function CriterionQuote({ statement, gap, source, attribution }: Criterion) {
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const anchor = Array.from(statement.matchAll(/^(?:#{1,6}[ \t]+[^\r\n]+|\*\*[^\r\n]+\*\*)[ \t]*$/gm))
    .find(match => /预测|判据|可证伪|prediction|criteria|criterion/iu.test(match[0]));
  useLayoutEffect(() => {
    const box = scroll.current, start = heading.current;
    if (!box || !start) return;
    const locate = () => {
      if (!box.clientHeight) return false;
      box.scrollTop += start.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientTop - 6;
      return true;
    };
    if (locate()) return;
    // Native dialogs acquire geometry when showModal() runs in the parent.
    const observer = new ResizeObserver(() => { if (locate()) observer.disconnect(); });
    observer.observe(box);
    return () => observer.disconnect();
  }, [statement]);
  return <section className="wb-criterion" data-canvas-criterion="" aria-label="核验引用原文与出处">
    <h3>{attribution ? '选定的判据原文' : '历史引用原文'}</h3>
    <p data-criterion-attribution="">{attribution ?? '历史记录未注明判据出处；不将其重新认定为公开预测。'}</p>
    <div ref={scroll} className="wb-criterion-original nodrag nopan nowheel" role="region" aria-label="本次选定的逐字引用" tabIndex={0}
      data-canvas-criterion-statement="">{anchor?.index === undefined ? statement : <>{statement.slice(0, anchor.index)}<span
        ref={heading} data-canvas-criterion-heading="">{anchor[0]}</span>{statement.slice(anchor.index + anchor[0].length)}</>}</div>
    <details className="nodrag nopan"><summary>来源请求与选定缺口</summary>
      <p>原调查请求 <code>{source}</code></p><p>{gap}</p>
    </details>
  </section>;
}

function Reading({ value }: { value: CanvasResearchReading }) {
  switch (value.kind) {
    case 'criterion':
      return <CriterionQuote {...value} />;
    case 'criterionSource':
      return <CriterionSourceReading {...value} />;
    case 'coverage':
      return <><dl className="wb-relation-coverage" aria-label="候选关系范围">
        <div><dt>查询匹配</dt><dd>{value.matched ?? '未记录'}</dd></div>
        <div><dt>本次返回</dt><dd>{value.returned ?? '未记录'}</dd></div>
        <div><dt>本卡发表</dt><dd>{value.published ?? '未记录'}</dd></div>
      </dl>{value.currentEdge ? <div className="wb-current-relation" data-current-relation="">
        <span>当前展示配对</span> <strong>{value.currentEdge.src ?? '来源端点未记录'} → {value.currentEdge.dst ?? '目标端点未记录'}</strong>
      </div> : value.published != null && value.published > 0
        ? <p className="wb-reading-basis">当前展示配对未记录。</p> : null}</>;
    case 'goal':
      return <h2 className="wb-current-goal nodrag nopan nowheel" tabIndex={0} data-canvas-current-goal="">{value.text}</h2>;
    case 'verificationSources':
      return <SourceLinks value={value} />;
    case 'contextSources':
      return <ContextSourcesReading {...value} />;
    case 'verificationStop':
      return <div role="status"><h3>本次核验因执行错误中断</h3>
        <p>本次请求尚无通过校验的回答。可从这里沿原调查和配对证据准备新的核验草稿。</p></div>;
    case 'investigationStop':
      return <div role="status"><h3>执行在读取数据前停止</h3>
        <p>原生记录显示本次调查因执行错误结束，工具调用为 0，尚无已接收的回答或发表。</p>
        <p>可使用本节点的“准备新修订”，沿原目标和预算准备新草稿；新草稿仍需核对并重新授权后才会执行。</p></div>;
    case 'interpretation':
      return <div><h3>判读原文</h3><p className="wb-reading-text nodrag nopan nowheel"
        role="region" aria-label="判读原文" tabIndex={0} data-specimen-narration="">{value.text}</p></div>;
    case 'target':
      return <dl className="wb-hypothesis-target" aria-label="沿用的账本范围">
        <div><dt>配对</dt><dd>{value.pair}</dd></div>
        <div><dt>条件</dt><dd>{value.condition}</dd></div>
        <div><dt>数据版本</dt><dd>{value.datasetVersion}</dd></div>
      </dl>;
  }
}

const catalogId = 'urn:genieyumi:canvas-research:1';
const surfaceId = 'canvas-reading';
const catalog = new SurfaceCatalog<CopilotCatalogComponent>(catalogId, version, Object.entries(components).map(([kind, name]) =>
  createCopilotCatalogComponent({ name, schema: z.object({ reading: z.literal('/reading') }).strict() }, ({ context }) => {
    const value = useSurfaceValue<CanvasResearchReading>(context.dataModel, '/reading');
    return value?.kind === kind ? <Reading value={value} /> : null;
  })));

function OwnedReading({ value }: { value: CanvasResearchReading }) {
  const kind = value.kind;
  const processor = useRef<ReturnType<typeof createResearchPreviewProcessor<CopilotCatalogComponent>> | null>(null);
  const [surface, setSurface] = useState<SurfaceModel<CopilotCatalogComponent> | null>();
  useLayoutEffect(() => {
    const current = createResearchPreviewProcessor(catalog);
    try {
      current.processMessages({ version, createSurface: { surfaceId, catalogId,
        components: [{ id: 'root', component: components[kind], reading: '/reading' }] } });
      processor.current = current;
    } catch { setSurface(null); }
    return () => { processor.current = null; current.dispose(); };
  }, [kind]);
  useLayoutEffect(() => {
    const current = processor.current;
    if (!current) return;
    try {
      current.processMessages({ version, updateDataModel: { surfaceId, path: '/reading', value } });
      setSurface(current.getSurface(surfaceId) ?? null);
    } catch { setSurface(null); }
  }, [value]);
  return <div data-canvas-reading={kind} data-canvas-reading-runtime={surface ? 'copilotkit' : surface === null ? 'native' : 'pending'}>
    {surface ? <CopilotSurface surface={surface} /> : surface === null && <Reading value={value} />}
  </div>;
}

/** Each mounted node owns its read-only processor. Only the native view supplies data. */
export const CanvasResearchSurface = memo(function CanvasResearchSurface({ owner, value }: { owner: string; value: CanvasResearchReading }) {
  return <OwnedReading key={JSON.stringify([owner, value.kind])} value={value} />;
}, (previous, next) => previous.owner === next.owner && shallow(previous.value, next.value));
