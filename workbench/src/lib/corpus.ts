// Representative domain-free graph corpus for the base workbench.
// Domain packs may contribute additional corpora via `getDomainCorpora()`.
// Every evidence-bearing node here is marked `fixture` and stays non-citable.

import { getDomainCorpora } from './domain-extensions.ts';
import type {
  StepKind,
  WorkbenchEdge,
  WorkbenchEdgeData,
  WorkbenchEvidence,
  WorkbenchGraph,
  WorkbenchNode,
  WorkbenchNodeData,
} from './model.ts';
import type { ValidationState } from './model.ts';
import type {
  EvidenceAttempt,
  EvidenceKind,
  EvidenceQueryDirection,
  EvidenceRecord,
  EvidenceSearched,
  EvidenceStats,
  EvidenceValidation,
} from './evidence/types.ts';

const BASE = Date.UTC(2026, 9, 20, 9, 0, 0);
const HOUR = 3_600_000;

function iso(hours: number): string {
  return new Date(BASE + hours * HOUR).toISOString();
}

interface NodeOverrides extends Partial<WorkbenchNodeData> {
  width?: number;
  height?: number;
}

function node(
  id: string,
  kind: StepKind,
  position: { x: number; y: number },
  overrides: NodeOverrides = {},
): WorkbenchNode {
  const { width, height, ...data } = overrides;
  return {
    id,
    position,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    data: {
      kind,
      question: '',
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      ...data,
    },
  };
}

function edge(id: string, source: string, target: string, data: WorkbenchEdgeData = {}): WorkbenchEdge {
  return { id, source, target, data };
}

function fixtureEvidence(
  kind: string,
  finding: string,
  validation: ValidationState,
  staleness: WorkbenchEvidence['staleness'] = 'current',
): WorkbenchEvidence {
  return { kind, finding, fixture: true, validation, staleness };
}

function moduleNode(index: number, x: number, y: number): WorkbenchNode {
  const status = index % 5 === 0 ? 'unstable' : index % 3 === 0 ? 'inconclusive' : 'stable';
  const validation: ValidationState = index % 7 === 0 ? 'failed' : index % 4 === 0 ? 'repaired' : 'validated';
  const type = status === 'unstable' ? 'ruleout' : status === 'inconclusive' ? 'open' : 'insight';
  return node(`m-${String(index).padStart(2, '0')}`, 'thought', { x, y }, {
    question: `模块 ${index} 的稳定性检查是否通过？`,
    response: `模块 ${index} 在 discovery 与 holdout 集的效应量均已记录；决策规则为 alpha=0.05, min_eff=0.2。`,
    summary: `模块 ${index}: ${status}`,
    topic: `模块 ${index}`,
    summaryType: type,
    isRoot: false,
    isBranch: true,
    tokenCount: 320 + index * 7,
    evidence: fixtureEvidence(
      'module_stability',
      `模块 ${index} 的 holdout 稳定性为 ${status}。`,
      validation,
      index % 6 === 0 ? 'stale' : 'current',
    ),
    evidenceSummary: `模块 ${index} 的 holdout 稳定性为 ${status}。`,
    validation,
    createdAt: iso(index + 1),
    modifiedAt: iso(index + 2),
  });
}

function gridModules(count = 20): WorkbenchNode[] {
  return Array.from({ length: count }, (_, index) => {
    const column = index % 4;
    const row = Math.floor(index / 4);
    return moduleNode(index + 1, 1160 + column * 570, -120 + row * 300);
  });
}

function moduleEdges(nodes: WorkbenchNode[], rootId: string, startIndex: number): WorkbenchEdge[] {
  return nodes
    .filter((entry) => entry.id.startsWith('m-'))
    .map((entry, index) => edge(`e-${rootId}-${entry.id}`, rootId, entry.id, {
      contextOrder: startIndex + index,
    }));
}

function threeNode(): WorkbenchGraph {
  const root = node('ev-root', 'thought', { x: 0, y: 0 }, {
    question: 'FeatureA 与 TargetB 的关联是否稳健？',
    response: '在 discovery 与 holdout 两个 split 中，FeatureA 与 TargetB 均呈负关联。下一步要回答 @「哪条模块证据支持这个关联？」。',
    summary: 'FeatureA 与 TargetB 的负关联在 holdout 中保持。',
    topic: 'TargetB 关联',
    summaryType: 'decision',
    isRoot: true,
    tokenCount: 1280,
    evidence: fixtureEvidence(
      'evidence_bundle',
      'FeatureA 与 TargetB 的负关联在 holdout 中保持（rho=-0.31, q=0.04）。',
      'validated',
    ),
    evidenceSummary: 'FeatureA 与 TargetB 的负关联在 holdout 中保持（rho=-0.31, q=0.04）。',
    validation: 'validated',
    createdAt: iso(0),
    modifiedAt: iso(1),
  });
  const followUp = node('ev-module-check', 'thought', { x: 0, y: 500 }, {
    question: '哪条模块证据支持这个关联？',
    response: '模块 7 的 discovery/holdout 方向一致，但 holdout 的 q=0.11，只能算 inconclusive。',
    summary: '模块 7 方向一致，但 holdout q=0.11。',
    topic: '模块 7',
    summaryType: 'open',
    isBranch: true,
    tokenCount: 760,
    evidence: fixtureEvidence(
      'module_stability',
      '模块 7 的 holdout 稳定性为 inconclusive（q=0.11）。',
      'repaired',
      'stale',
    ),
    evidenceSummary: '模块 7 的 holdout 稳定性为 inconclusive（q=0.11）。',
    validation: 'repaired',
    createdAt: iso(2),
    modifiedAt: iso(3),
  });
  const note = node('note-methods', 'note', { x: 620, y: 60 }, {
    question: '# Methods\nDiscovery/holdout 拆分、BH 校正与 family 定义写在只读快照里。',
    tokenCount: 96,
    createdAt: iso(-2),
  });
  return {
    nodes: [root, followUp, note],
    edges: [
      edge('e-root-followup', root.id, followUp.id),
      edge('e-note-root', note.id, root.id, { isCrossLink: true, contextDepth: 'full' }),
    ],
    source: 'corpus',
    corpusId: 'three-node',
  };
}

function parity(): WorkbenchGraph {
  const root = node('n-root', 'thought', { x: 0, y: 0 }, {
    question: 'FeatureA 与 TargetB 的关联是否稳健？',
    response: 'FeatureA 与 TargetB 在 discovery 与 holdout 中均呈负关联。下一步要回答 @「变量 TargetB 在对照表型上的主效应是否独立？」。',
    summary: 'FeatureA 与 TargetB 的负关联在 holdout 中保持。',
    topic: 'TargetB 关联',
    summaryType: 'decision',
    isRoot: true,
    tokenCount: 1280,
    evidence: fixtureEvidence(
      'evidence_bundle',
      'FeatureA 与 TargetB 的负关联在 holdout 中保持（rho=-0.31, q=0.04）。',
      'validated',
    ),
    evidenceSummary: 'FeatureA 与 TargetB 的负关联在 holdout 中保持（rho=-0.31, q=0.04）。',
    validation: 'validated',
    createdAt: iso(0),
    modifiedAt: iso(1),
  });
  const context = node('n-context', 'thought', { x: 0, y: 460 }, {
    question: '变量 TargetB 在对照表型上的主效应是否独立？',
    response: '控制协变量后，TargetB 在对照表型上没有独立主效应；原关联更可能来自上游通路。',
    summary: 'TargetB 在对照表型上无独立主效应。',
    topic: 'TargetB 效应',
    summaryType: 'ruleout',
    isBranch: true,
    tokenCount: 980,
    evidence: fixtureEvidence(
      'entity_relations',
      'TargetB 在对照表型上的主效应不显著（LMM beta=0.02, p=0.41）。',
      'repaired',
    ),
    evidenceSummary: 'TargetB 在对照表型上的主效应不显著（LMM beta=0.02, p=0.41）。',
    validation: 'repaired',
    branchContext: '从“变量 TargetB”这一段继续追问。',
    createdAt: iso(2),
    modifiedAt: iso(2.5),
  });
  const open = node('n-open', 'thought', { x: 0, y: 920 }, {
    question: '是否需要复核混杂敏感性？',
    response: '需要先复核混杂敏感性，再决定是否把 TargetB 写入候选清单。',
    summary: '复核混杂敏感性后再决定是否写入候选清单。',
    topic: '混杂敏感性',
    summaryType: 'open',
    isBranch: true,
    tokenCount: 540,
    evidence: fixtureEvidence(
      'entity_relations',
      '混杂敏感性复核尚未完成，当前结论为 open。',
      'validated',
      'stale',
    ),
    evidenceSummary: '混杂敏感性复核尚未完成，当前结论为 open。',
    validation: 'validated',
    createdAt: iso(3),
    modifiedAt: iso(4),
  });
  const archived = node('n-archived', 'thought', { x: 620, y: 920 }, {
    question: '旧版分析：只看 discovery',
    response: '旧版分析只使用 discovery，不能作为 holdout 证据。',
    summary: '旧版只看 discovery，已归档。',
    topic: '旧版分析',
    summaryType: 'insight',
    isBranch: true,
    archived: true,
    tokenCount: 300,
    createdAt: iso(2.2),
    modifiedAt: iso(2.4),
  });
  const merge = node('n-merge', 'thought', { x: 0, y: 1380 }, {
    question: '两条线索合并后，下一步做什么？',
    response: '合并结论：先补混杂敏感性，再决定是否把 TargetB 写入候选清单。',
    summary: '先补混杂敏感性，再写候选清单。',
    topic: '下一步',
    summaryType: 'decision',
    tokenCount: 640,
    createdAt: iso(5),
    modifiedAt: iso(5.2),
  });
  const prompt = node('p-summarize', 'prompt', { x: 0, y: 1840 }, {
    question: '汇总候选清单',
    instruction: '把已验证的模块与指标整理成候选清单；fixture 不得引用。',
    createdAt: iso(6),
  });
  const human = node('p-confirm', 'human', { x: 0, y: 2140 }, {
    question: '研究者确认',
    instruction: '请确认是否把 TargetB 写入候选清单。',
    createdAt: iso(6.2),
  });
  const evaluator = node('n-eval', 'thought', { x: 1160, y: 1380 }, {
    question: '评价：这个关联的证据链是否完整？',
    response: '证据链缺少混杂敏感性复核，暂不能标记为已验证结论。',
    summary: '缺少混杂敏感性复核。',
    topic: '证据链评价',
    summaryType: 'ruleout',
    isEvaluator: true,
    tokenCount: 420,
    createdAt: iso(5.5),
  });
  const note = node('c-note', 'note', { x: -640, y: 40 }, {
    question: '# Methods\nDiscovery/holdout 拆分、BH 校正与 family 定义写在只读快照里。',
    tokenCount: 96,
    createdAt: iso(-2),
  });
  const file = node('c-file', 'file', { x: -640, y: 360 }, {
    question: '',
    attachmentNames: ['sample_edges.csv'],
    tokenCount: 240,
    createdAt: iso(-1.5),
  });
  const link = node('c-link', 'link', { x: -640, y: 640 }, {
    question: '公开文献中 FeatureA 的已知关联。',
    linkTitle: 'Public Reference: FeatureA',
    linkUrl: 'https://example.org/reference',
    tokenCount: 180,
    createdAt: iso(-1),
  });
  const modules = gridModules();
  const frameModules = node('f-modules', 'frame', { x: 1080, y: -260 }, {
    width: 1180,
    height: 1180,
    frameColor: 'blue',
    frameCarry: true,
    question: '模块稳定性批次',
    createdAt: iso(-3),
  });
  const frameRoot = node('f-root', 'frame', { x: -120, y: -100 }, {
    width: 980,
    height: 520,
    frameColor: 'amber',
    frameCarry: false,
    question: '主证据链',
    createdAt: iso(-3.5),
  });
  const nodes = [
    root, context, open, archived, merge, prompt, human, evaluator,
    note, file, link, ...modules, frameModules, frameRoot,
  ];
  return {
    nodes,
    edges: [
      edge('e-root-context', root.id, context.id),
      edge('e-context-open', context.id, open.id),
      edge('e-context-archived', context.id, archived.id, { isBranchFromSelection: true }),
      ...moduleEdges(modules, root.id, 1),
      edge('e-context-merge', context.id, merge.id, { contextOrder: 1 }),
      edge('e-open-merge', open.id, merge.id, { contextOrder: 2 }),
      edge('e-merge-prompt', merge.id, prompt.id),
      edge('e-prompt-human', prompt.id, human.id),
      edge('e-note-root', note.id, root.id, { isCrossLink: true, contextDepth: 'full' }),
      edge('e-file-root', file.id, root.id),
      edge('e-link-open', link.id, open.id, { isCrossLink: true }),
      edge('e-root-eval', root.id, evaluator.id, { isWatch: true }),
    ],
    source: 'corpus',
    corpusId: 'parity',
  };
}

function twentyModules(): WorkbenchGraph {
  const root = node('n-root', 'thought', { x: 0, y: 0 }, {
    question: '模块稳定性批次是否整体通过？',
    response: '20 个模块按预注册规则逐条判定。',
    summary: '20 个模块逐条判定。',
    topic: '模块批次',
    summaryType: 'decision',
    isRoot: true,
    tokenCount: 800,
    createdAt: iso(0),
  });
  const modules = gridModules(20);
  return {
    nodes: [root, ...modules],
    edges: moduleEdges(modules, root.id, 1),
    source: 'corpus',
    corpusId: 'twenty-modules',
  };
}

function multiBranch(): WorkbenchGraph {
  const root = node('n-root', 'thought', { x: 0, y: 0 }, {
    question: '哪条路径能解释这个关联？',
    response: '先分成特征侧、表型侧与混杂路径三条线。',
    summary: '三条路径待分流。',
    summaryType: 'open',
    isRoot: true,
    createdAt: iso(0),
  });
  const a = node('n-a', 'thought', { x: 0, y: 420 }, {
    question: '特征侧是否成立？',
    summary: '特征侧方向一致。',
    summaryType: 'insight',
    isBranch: true,
    createdAt: iso(1),
  });
  const b = node('n-b', 'thought', { x: 620, y: 420 }, {
    question: '表型侧是否成立？',
    summary: '表型侧无主效应。',
    summaryType: 'ruleout',
    isBranch: true,
    createdAt: iso(1.2),
  });
  const c = node('n-c', 'thought', { x: 1240, y: 420 }, {
    question: '混杂路径是否成立？',
    summary: '混杂路径待复核。',
    summaryType: 'open',
    isBranch: true,
    createdAt: iso(1.4),
  });
  const merge = node('n-merge', 'thought', { x: 0, y: 860 }, {
    question: '合并三条路径后结论是什么？',
    summary: '只有特征侧通过，需补混杂复核。',
    summaryType: 'decision',
    createdAt: iso(2),
  });
  return {
    nodes: [root, a, b, c, merge],
    edges: [
      edge('e-root-a', root.id, a.id),
      edge('e-root-b', root.id, b.id, { isBranchFromSelection: true }),
      edge('e-root-c', root.id, c.id, { isBranchFromSelection: true }),
      edge('e-a-merge', a.id, merge.id, { contextOrder: 1 }),
      edge('e-b-merge', b.id, merge.id, { contextOrder: 2 }),
      edge('e-c-merge', c.id, merge.id, { contextOrder: 3 }),
    ],
    source: 'corpus',
    corpusId: 'multi-branch',
  };
}

function frames(): WorkbenchGraph {
  const left = node('n-left', 'thought', { x: 80, y: 100 }, {
    question: '左区证据是什么？',
    summary: '左区证据已 validated。',
    evidence: fixtureEvidence('entity_relations', '左区证据已验证。', 'validated'),
    evidenceSummary: '左区证据已验证。',
    validation: 'validated',
    createdAt: iso(0),
  });
  const middle = node('n-middle', 'thought', { x: 680, y: 100 }, {
    question: '中区证据是什么？',
    summary: '中区证据 repaired。',
    validation: 'repaired',
    createdAt: iso(1),
  });
  const nested = node('n-nested', 'thought', { x: 1240, y: 100 }, {
    question: '嵌套区证据是什么？',
    summary: '嵌套区证据 open。',
    summaryType: 'open',
    createdAt: iso(2),
  });
  const note = node('n-note', 'note', { x: 80, y: 560 }, {
    question: '# 区域说明\n左区与中区用于对照，右区是后续批次。',
    createdAt: iso(-1),
  });
  const frameLeft = node('f-left', 'frame', { x: 0, y: 0 }, {
    width: 1160,
    height: 480,
    frameColor: 'green',
    frameCarry: true,
    question: '对照区',
    createdAt: iso(-2),
  });
  const frameRight = node('f-right', 'frame', { x: 1180, y: 0 }, {
    width: 760,
    height: 480,
    frameColor: 'purple',
    frameCarry: false,
    question: '后续批次',
    createdAt: iso(-2.5),
  });
  return {
    nodes: [frameLeft, frameRight, left, middle, nested, note],
    edges: [
      edge('e-left-middle', left.id, middle.id),
      edge('e-middle-nested', middle.id, nested.id),
      edge('e-note-left', note.id, left.id),
    ],
    source: 'corpus',
    corpusId: 'frames',
  };
}

function importedSession(): WorkbenchGraph {
  const nodes: WorkbenchNode[] = [];
  for (let index = 0; index < 8; index += 1) {
    nodes.push(node(`i-${index + 1}`, 'thought', { x: index % 2 === 0 ? 0 : 620, y: index * 360 }, {
      question: index === 0 ? '导入会话：先确认 TargetB 的候选地位。' : `导入回合 ${index + 1}：继续核对证据。`,
      response: `导入回合 ${index + 1} 的原始回答。`,
      summary: `导入回合 ${index + 1} 的结论。`,
      topic: `回合 ${index + 1}`,
      summaryType: index === 3 ? 'ruleout' : index === 6 ? 'decision' : 'insight',
      isRoot: index === 0,
      isBranch: index > 0,
      importSource: true,
      tokenCount: 200 + index * 50,
      createdAt: iso(index),
      modifiedAt: iso(index + 0.5),
    }));
  }
  const annotation = node('i-note', 'note', { x: 1240, y: 1080 }, {
    question: '# 导入批注\n第 4 回合排除了一个混杂路径。',
    createdAt: iso(3.5),
  });
  const edges: WorkbenchEdge[] = [];
  for (let index = 1; index < nodes.length; index += 1) {
    edges.push(edge(`e-${nodes[index - 1].id}-${nodes[index].id}`, nodes[index - 1].id, nodes[index].id));
  }
  edges.push(edge('e-annotation', annotation.id, 'i-4', { isCrossLink: true }));
  return { nodes: [...nodes, annotation], edges, source: 'corpus', corpusId: 'imported-session' };
}

function perf50(): WorkbenchGraph {
  const nodes: WorkbenchNode[] = [];
  for (let index = 0; index < 50; index += 1) {
    const column = Math.floor(index / 10);
    const row = index % 10;
    nodes.push(node(`p-${String(index + 1).padStart(2, '0')}`, 'thought', {
      x: column * 580,
      y: row * 300,
    }, {
      question: `性能样本 ${index + 1}：这条证据是否通过？`,
      response: `性能样本 ${index + 1} 的回答文本，用于测量 50 节点画布的拖拽与缩放。`,
      summary: `样本 ${index + 1}：通过`,
      topic: `样本 ${index + 1}`,
      summaryType: index % 4 === 0 ? 'decision' : 'insight',
      isRoot: index === 0,
      isBranch: index > 0,
      tokenCount: 200,
      createdAt: iso(index * 0.1),
    }));
  }
  const edges = nodes.slice(1).map((entry, index) => edge(`e-${index}`, nodes[index].id, entry.id));
  return { nodes, edges, source: 'corpus', corpusId: 'perf-50' };
}

function perf200(): WorkbenchGraph {
  const nodes: WorkbenchNode[] = [];
  for (let index = 0; index < 200; index += 1) {
    const column = Math.floor(index / 10);
    const row = index % 10;
    nodes.push(node(`p2-${String(index + 1).padStart(3, '0')}`, 'thought', {
      x: column * 580,
      y: row * 300,
    }, {
      question: `200 节点样本 ${index + 1}：这条证据是否通过？`,
      response: `200 节点样本 ${index + 1} 的回答文本，用于测量大图打开、拖拽与缩放。`,
      summary: `200 样本 ${index + 1}：通过`,
      topic: `200 样本 ${index + 1}`,
      summaryType: index % 4 === 0 ? 'decision' : 'insight',
      isRoot: index === 0,
      isBranch: index > 0,
      tokenCount: 200,
      createdAt: iso(index * 0.05),
    }));
  }
  const edges = nodes.slice(1).map((entry, index) => edge(`e-p2-${index}`, nodes[index].id, entry.id));
  return { nodes, edges, source: 'corpus', corpusId: 'perf-200' };
}

function empty(): WorkbenchGraph {
  return { nodes: [], edges: [], source: 'corpus', corpusId: 'empty' };
}

const EVIDENCE_DATASET = 'ds-demo.1';

function statsOf(
  statName: string,
  estimate: number | null,
  options: Partial<EvidenceStats> = {},
): EvidenceStats {
  return {
    statName,
    estimate,
    direction: estimate === null ? null : estimate >= 0 ? '+' : '-',
    nEff: 94,
    nDenominator: 205,
    pRaw: 0.0011,
    pAdj: 0.0042,
    q: 0.04,
    family: { unit: 'edge', size: 20, batch: 'batch_w2', outcome: 'outcome' },
    ci: { low: -0.5, high: -0.12 },
    method: 'spearman',
    fdrLayer: 'BH',
    analysisId: 'analysis_w2',
    confidence: { level: 'normal', reasons: [] },
    ...options,
  };
}

function attemptOf(index: number, ok: boolean, raw: string, extra: Partial<EvidenceAttempt> = {}): EvidenceAttempt {
  return { index, ok, raw, ...extra };
}

function validationOf(state: ValidationState, attempts: EvidenceAttempt[]): EvidenceValidation {
  return { state, attempts };
}

const OK_RAW = JSON.stringify({ answer_type: 'tool_result', tool: 'query_edges', ok: true });
const FAIL_RAW = JSON.stringify({ answer_type: 'tool_result', tool: 'query_edges', error: 'INVALID_STAT' });

function evidenceRecordOf(options: {
  id: string;
  kind: EvidenceKind;
  summary: string;
  payload: Record<string, any>;
  stats?: EvidenceStats;
  validation: EvidenceValidation;
  fixture: boolean;
  subject?: EvidenceRecord['subject'];
  labels?: EvidenceRecord['labels'];
  queryDirection?: EvidenceQueryDirection | null;
  searched?: EvidenceSearched;
  staleness?: EvidenceRecord['provenance']['staleness'];
  capturedAt: string;
}): EvidenceRecord {
  return {
    id: options.id,
    kind: options.kind,
    schemaVersion: 2,
    datasetVersion: EVIDENCE_DATASET,
    condition: 'cond_a',
    subject: options.subject,
    payload: options.payload,
    provenance: {
      datasetVersion: EVIDENCE_DATASET,
      condition: 'cond_a',
      analysisId: 'analysis_w2',
      hypothesisId: 'H-DEMO',
      hypothesisRevision: 2,
      pair: options.payload.pair,
      fixture: options.fixture,
      staleness: options.staleness ?? 'current',
      tool: 'query_edges',
    },
    validation: options.validation,
    summary: options.summary,
    stats: options.stats,
    labels: options.labels,
    queryDirection: options.queryDirection ?? null,
    searched: options.searched,
    fixture: options.fixture,
    capturedAt: options.capturedAt,
  };
}

function evidenceKinds(): WorkbenchGraph {
  const src = { type: 'feature', id: 'FEAT_001', label: 'TargetB' };
  const dst = { type: 'analyte', id: 'ANA_001', label: 'FeatureA' };
  const outcome = { type: 'phenotype', id: 'PHENO_001', label: 'primary outcome' };
  const directEdge = {
    edge_id: 'edge-w2-direct',
    edge_type: 'assoc',
    src,
    dst,
    evidence: {
      condition: 'cond_a',
      stat_name: 'spearman_rho',
      stat_value: -0.31,
      direction: '-',
      p_raw: 0.0011,
      p_adj: 0.0042,
      n_eff: 94,
      method: 'spearman',
      fdr_layer: 'BH',
      analysis_id: 'analysis_w2',
    },
    confidence: { level: 'degraded', reasons: ['n_eff_below_100'] },
    dataset_version: EVIDENCE_DATASET,
  };
  const lmmEdge = {
    edge_id: 'edge-w2-lmm',
    edge_type: 'assoc',
    src,
    dst: outcome,
    evidence: {
      condition: 'cond_a',
      stat_name: 'lmm_beta',
      stat_value: 0.02,
      direction: '+',
      p_raw: 0.31,
      p_adj: 0.41,
      n_eff: 120,
      method: 'lmm',
      fdr_layer: 'BH',
      analysis_id: 'analysis_w2',
    },
    confidence: { level: 'normal', reasons: [] },
    dataset_version: EVIDENCE_DATASET,
  };
  const bootstrapEdge = {
    edge_id: 'edge-w2-bootstrap',
    edge_type: 'mediation',
    src,
    dst: outcome,
    evidence: {
      condition: 'cond_a',
      stat_name: 'bootstrap_indirect',
      stat_value: -0.11,
      direction: '-',
      p_raw: 0.008,
      p_adj: 0.02,
      n_eff: 500,
      method: 'bootstrap_indirect',
      fdr_layer: 'BH',
      analysis_id: 'analysis_w2',
    },
    confidence: { level: 'normal', reasons: [] },
    dataset_version: EVIDENCE_DATASET,
  };
  const repaired = validationOf('repaired', [
    attemptOf(1, false, FAIL_RAW, {
      code: 'INVALID_STAT',
      message: 'stat label did not match stat_name',
      attemptedAnswer: { answer_type: 'tool_result', tool: 'query_edges', stat_value: 0.02 },
      diff: [{ path: '$.payload.relations[0].edge.evidence.stat_name', before: 'spearman_rho', after: 'lmm_beta' }],
    }),
    attemptOf(2, true, OK_RAW),
  ]);
  const validated = validationOf('validated', [attemptOf(1, true, OK_RAW)]);
  const failedOnly = validationOf('failed', [
    attemptOf(1, false, FAIL_RAW, {
      code: 'INVALID_STAT',
      message: 'stat_value outside the declared family',
      attemptedAnswer: { answer_type: 'tool_result', tool: 'query_edges' },
    }),
  ]);
  const bundleRecord = evidenceRecordOf({
    id: 'rec-w2-bundle',
    kind: 'evidence_bundle',
    summary: 'FeatureA 与 TargetB 的负关联在 holdout 中保持（rho=-0.31, q=0.04）。',
    payload: {
      direct: { status: 'available', returned: 1, total: 1, edges: [directEdge] },
      confounder: {
        status: 'available',
        confounder: { type: 'analyte', id: 'ANA_000' },
        rho: -0.12,
        n: 94,
        ci_low: -0.2,
        ci_high: -0.04,
        outcome: 'outcome',
        hypothesis_id: 'H-DEMO',
        revision: 2,
      },
      family: { status: 'available', q_value: 0.04, family_size: 20, q_batch: 'batch_w2', q_outcome: 'outcome' },
    },
    stats: statsOf('spearman_rho', -0.31, {
      family: { unit: 'edge', size: 20, batch: 'batch_w2', outcome: 'outcome' },
      confidence: { level: 'degraded', reasons: ['n_eff_below_100'] },
    }),
    validation: validated,
    fixture: true,
    subject: { type: 'feature', id: src.id, label: src.label },
    labels: { src: src.label, dst: dst.label },
    capturedAt: '2026-10-20T09:00:00.000Z',
  });
  const relationsRecord = evidenceRecordOf({
    id: 'rec-w2-relations',
    kind: 'entity_relations',
    summary: 'TargetB 在对照表型上的主效应不显著（LMM beta=0.02, p_adj=0.41）。',
    payload: { condition: 'cond_a', relations: [{ edge: lmmEdge }] },
    stats: statsOf('lmm_beta', 0.02, {
      direction: '+',
      nEff: 120,
      nDenominator: 180,
      pRaw: 0.31,
      pAdj: 0.41,
      q: null,
      ci: { low: -0.03, high: 0.07 },
      method: 'lmm',
      confidence: { level: 'normal', reasons: [] },
      family: { unit: 'edge', size: 12, batch: 'batch_w2', outcome: 'phenotype' },
    }),
    validation: repaired,
    fixture: false,
    subject: { type: 'feature', id: src.id, label: src.label },
    labels: { src: src.label, dst: outcome.label },
    queryDirection: 'out',
    staleness: 'stale',
    capturedAt: '2026-10-20T10:00:00.000Z',
  });
  const bootstrapRecord = evidenceRecordOf({
    id: 'rec-w2-bootstrap',
    kind: 'entity_relations',
    summary: '间接路径存在弱效应（bootstrap 间接效应 -0.11, q=0.03）。',
    payload: { condition: 'cond_a', relations: [{ edge: bootstrapEdge }] },
    stats: statsOf('bootstrap_indirect', -0.11, {
      nEff: 500,
      nDenominator: 500,
      pRaw: 0.008,
      pAdj: 0.02,
      q: 0.03,
      ci: { low: -0.2, high: -0.03 },
      method: 'bootstrap_indirect',
      family: { unit: 'edge', size: 8, batch: 'batch_w2', outcome: 'outcome' },
    }),
    validation: validated,
    fixture: false,
    subject: { type: 'feature', id: src.id, label: src.label },
    queryDirection: 'out',
    capturedAt: '2026-10-20T11:00:00.000Z',
  });
  const kmeStats = statsOf('kme', 0.78, {
    nEff: 88,
    nDenominator: 94,
    pRaw: 0.0004,
    pAdj: 0.001,
    q: 0.01,
    ci: { low: 0.55, high: 0.9 },
    method: 'kme',
    family: { unit: 'module', size: 20, batch: 'batch_w2', outcome: 'module_membership' },
  });
  const neighborhoodRecord = evidenceRecordOf({
    id: 'rec-w2-neighborhood',
    kind: 'entity_neighborhood',
    summary: 'FeatureA 的邻域有 1 条入边与 1 条出边；最强 kME=0.78。',
    payload: {
      root: { type: 'analyte', id: dst.id, label: dst.label },
      relations: [
        { direction: 'out', edge_id: 'edge-w2-neighborhood-out', src, dst, stats: kmeStats },
        {
          direction: 'in',
          edge_id: 'edge-w2-neighborhood-in',
          src: dst,
          dst: { type: 'feature', id: 'FEAT_002', label: 'FEAT_002' },
          stats: { ...kmeStats, pAdj: 0.02, q: 0.03 },
        },
      ],
    },
    stats: kmeStats,
    validation: validated,
    fixture: false,
    subject: { type: 'analyte', id: dst.id, label: dst.label },
    labels: { src: dst.label, dst: 'network' },
    queryDirection: 'both',
    searched: { direction: 'both', modalities: ['feature', 'analyte'], total: 12, returned: 2, limit: 50, offset: 0 },
    capturedAt: '2026-10-20T12:00:00.000Z',
  });
  const modulePairRecord = evidenceRecordOf({
    id: 'rec-w2-module-pair',
    kind: 'module_stability',
    summary: '模块 7 的 holdout 稳定性为 stable（rho=-0.28, q=0.04）。',
    payload: {
      scope: 'pair',
      pair: {
        src: { type: 'feature', id: 'FEAT_001', label: 'TargetB' },
        dst: { type: 'feature', id: 'FEAT_003', label: 'FEAT_003' },
      },
      pair_id: 'pair-7',
      condition: 'cond_a',
      module_label: 'module-7',
      selection: 'core',
      hub_excluded: false,
      split: 'holdout',
      discovery_rho: -0.3,
      holdout_rho: -0.28,
      ci_low: -0.5,
      ci_high: -0.1,
      holdout_p: 0.02,
      q_value: 0.04,
      status: 'stable',
      reason: null,
      n_discovery: 114,
      n_holdout: 91,
      family_unit: 'condition × module',
    },
    stats: statsOf('spearman_rho', -0.28, {
      nEff: 91,
      nDenominator: null,
      pRaw: 0.02,
      pAdj: 0.04,
      q: 0.04,
      ci: { low: -0.5, high: -0.1 },
      method: 'Spearman + split（discovery/holdout）',
      confidence: { level: 'unknown', reasons: ['report_snapshot'] },
      family: { unit: 'condition × module', size: 20, batch: null, outcome: null },
    }),
    validation: validated,
    fixture: true,
    subject: { type: 'module', id: 'module-7', label: 'module-7' },
    capturedAt: '2026-10-20T13:00:00.000Z',
  });
  const moduleSummaryRecord = evidenceRecordOf({
    id: 'rec-w2-module-summary',
    kind: 'module_stability',
    summary: '20 个模块中 15 个 stable；报告 gate 通过。',
    payload: {
      scope: 'module',
      condition: 'cond_a',
      module_label: 'module-batch-7',
      dataset_version: EVIDENCE_DATASET,
      tested: 20,
      stable: 15,
      inconclusive: 3,
      unstable: 2,
      stable_rate: 0.75,
      core_stable: 6,
      random_stable: 9,
      gate: 'pass',
      gate_arm: 'report',
      gate_detail: { modules_passing: 20, modules_required: 18 },
      control_false_positive_rate: 0.04,
      control_n: 100,
      q_range: [0.01, 0.2],
      family_label: 'module batch 7 · BH',
      family_unit: 'condition × module',
      family_size: 20,
      pairs: [
        { pair_id: 'pair-1', selection: 'core', discovery_rho: -0.3, holdout_rho: -0.28, q_value: 0.04, status: 'stable' },
        { pair_id: 'pair-2', selection: 'random', discovery_rho: 0.2, holdout_rho: 0.1, q_value: 0.2, status: 'inconclusive' },
      ],
    },
    validation: validated,
    fixture: false,
    subject: { type: 'module', id: 'module-batch-7', label: 'module-batch-7' },
    capturedAt: '2026-10-20T14:00:00.000Z',
  });
  const toolRecord = evidenceRecordOf({
    id: 'rec-w2-tool',
    kind: 'tool_result',
    summary: '数据集概览：6 个实体类型、4 个统计量、dataset ds-demo.1。',
    payload: {
      tool: 'dataset_overview',
      data: { dataset_version: EVIDENCE_DATASET, entity_types: 6, stat_names: 4 },
    },
    validation: validated,
    fixture: false,
    capturedAt: '2026-10-20T15:00:00.000Z',
  });

  const positions: Record<string, { x: number; y: number }> = {
    'ek-bundle': { x: 0, y: 0 },
    'ek-relations': { x: 620, y: 0 },
    'ek-bootstrap': { x: 1240, y: 0 },
    'ek-neighborhood': { x: 0, y: 480 },
    'ek-module-pair': { x: 620, y: 480 },
    'ek-module-summary': { x: 1240, y: 480 },
    'ek-tool': { x: 0, y: 960 },
    'ek-failed': { x: 620, y: 960 },
  };
  const makeNode = (
    id: string,
    question: string,
    summary: string,
    record: EvidenceRecord | null,
    extra: Partial<WorkbenchNodeData> = {},
  ) => node(id, 'thought', positions[id], {
    question,
    response: `${summary} 这是 W2 证据样例的查询记录。`,
    summary,
    topic: summary.slice(0, 12),
    summaryType: record?.validation?.state === 'repaired' ? 'open' : 'decision',
    isRoot: id === 'ek-bundle',
    isBranch: id !== 'ek-bundle',
    tokenCount: 320,
    record,
    evidence: record === null ? null : {
      kind: record.kind,
      finding: record.summary,
      fixture: record.fixture === true,
      validation: record.validation?.state,
      staleness: record.provenance?.staleness,
    },
    validationRecord: record?.validation ?? failedOnly,
    validation: record?.validation?.state ?? 'failed',
    evidenceSummary: record?.summary ?? '',
    createdAt: `2026-10-20T${String(9 + Object.keys(positions).indexOf(id)).padStart(2, '0')}:00:00.000Z`,
    ...extra,
  });
  const nodes = [
    makeNode('ek-bundle', 'FeatureA 与 TargetB 的关联是否稳健？', bundleRecord.summary, bundleRecord),
    makeNode('ek-relations', 'TargetB 在对照表型上的主效应？', relationsRecord.summary, relationsRecord),
    makeNode('ek-bootstrap', '是否存在间接路径？', bootstrapRecord.summary, bootstrapRecord),
    makeNode('ek-neighborhood', 'FeatureA 的邻域有哪些关系？', neighborhoodRecord.summary, neighborhoodRecord),
    makeNode('ek-module-pair', '模块 7 的稳定性是否通过？', modulePairRecord.summary, modulePairRecord),
    makeNode('ek-module-summary', '20 个模块整体是否通过？', moduleSummaryRecord.summary, moduleSummaryRecord),
    makeNode('ek-tool', '数据集概览', toolRecord.summary, toolRecord),
    makeNode('ek-failed', '未通过校验的回合', '这条回合没有 primary record，只有 attempts。', null, {
      validationRecord: failedOnly,
      validation: 'failed',
      evidence: null,
    }),
  ];
  const edges = nodes.slice(1).map((entry) => edge(`e-w2-${entry.id}`, 'ek-bundle', entry.id));
  return { nodes, edges, source: 'corpus', corpusId: 'evidence-kinds' };
}

function recallContext(): WorkbenchGraph {
  const material = node('rc-material', 'note', { x: -560, y: -260 }, {
    width: 380,
    question: '方法材料：holdout 设计与 n_eff 口径',
    response: 'holdout 使用按 family 分层抽样的 20 个模块；n_eff 是有效样本量，不是原始重复数。',
    summary: '方法材料：holdout 与 n_eff 口径',
    topic: '方法',
    tokenCount: 96,
    createdAt: iso(1),
  });
  const root = node('rc-root', 'thought', { x: 0, y: -180 }, {
    question: 'TargetB 与 FeatureA 的主效应是什么？',
    response: '在 discovery 与 holdout 中，TargetB–FeatureA 均呈负关联；holdout 的效应量更接近零，但方向一致。',
    summary: 'TargetB 关联在 discovery 与 holdout 中方向一致。',
    topic: 'TargetB 关联',
    summaryType: 'decision',
    tokenCount: 310,
    isRoot: true,
    createdAt: iso(2),
    modifiedAt: iso(3),
    highlights: [
      { id: 'highlight-root-1', text: 'TargetB–FeatureA 均呈负关联', at: iso(3) },
      { id: 'highlight-root-2', text: 'holdout 的效应量更接近零，但方向一致', at: iso(4) },
    ],
    highlightCount: 2,
  });
  const child = node('rc-child', 'thought', { x: 0, y: 260 }, {
    question: '为什么 holdout 中关联减弱？',
    response: 'holdout 的 n_eff 低于 discovery，且 family 内 q 值接近阈值，当前证据不足以区分抽样波动与真实衰减。',
    summary: 'holdout 减弱可能来自 n_eff 与 family 边界。',
    topic: 'holdout 稳定性',
    summaryType: 'open',
    tokenCount: 280,
    isBranch: true,
    createdAt: iso(5),
    modifiedAt: iso(6),
    highlights: [
      { id: 'highlight-child-1', text: '当前证据不足以区分抽样波动与真实衰减', at: iso(6) },
    ],
    highlightCount: 1,
  });
  const reference = node('rc-reference', 'thought', { x: 620, y: 180 }, {
    question: 'n_eff 与模块不稳定性的关系是什么？',
    response: 'n_eff 较低时，模块稳定性检验的拒绝率更容易受抽样波动影响。',
    summary: 'n_eff 偏低会放大稳定性波动。',
    topic: 'n_eff',
    summaryType: 'insight',
    tokenCount: 180,
    createdAt: iso(7),
  });
  const edges = [
    edge('e-rc-material', 'rc-material', 'rc-root', { contextOrder: 0 }),
    edge('e-rc-root', 'rc-root', 'rc-child', { contextOrder: 1 }),
    edge('e-rc-reference', 'rc-reference', 'rc-child', { isCrossLink: true, contextOrder: 0 }),
  ];
  return { nodes: [material, root, child, reference], edges, source: 'corpus', corpusId: 'recall-context' };
}

export interface CorpusDefinition {
  id: string;
  label: string;
  build: () => WorkbenchGraph;
}

export const BASE_CORPORA: CorpusDefinition[] = [
  { id: 'three-node', label: '三节点示例链', build: threeNode },
  { id: 'parity', label: '画布基础图集', build: parity },
  { id: 'twenty-modules', label: '20 模块稳定性', build: twentyModules },
  { id: 'multi-branch', label: '多分支与合并', build: multiBranch },
  { id: 'frames', label: 'Frame 区域', build: frames },
  { id: 'imported-session', label: '导入会话链', build: importedSession },
  { id: 'evidence-kinds', label: '证据种类与统计量', build: evidenceKinds },
  { id: 'recall-context', label: '回顾与上下文组成', build: recallContext },
  { id: 'perf-50', label: '50 节点性能', build: perf50 },
  { id: 'perf-200', label: '200 节点大图', build: perf200 },
  { id: 'empty', label: '空画布', build: empty },
];

export const CORPORA: CorpusDefinition[] = BASE_CORPORA;
export const DEFAULT_CORPUS = 'three-node';

export function getCorpora(): CorpusDefinition[] {
  const byId = new Map<string, CorpusDefinition>();
  for (const entry of BASE_CORPORA) byId.set(entry.id, entry);
  for (const entry of getDomainCorpora()) byId.set(entry.id, entry);
  return [...byId.values()];
}

export function isCorpusId(value: string | null): value is string {
  return value !== null && getCorpora().some((entry) => entry.id === value);
}

export function corpusGraph(id: string = DEFAULT_CORPUS): WorkbenchGraph {
  const corpora = getCorpora();
  const definition = corpora.find((entry) => entry.id === id)
    ?? (corpora.find((entry) => entry.id === DEFAULT_CORPUS) as CorpusDefinition);
  const graph = definition.build();
  return { ...graph, source: 'corpus', corpusId: definition.id };
}
