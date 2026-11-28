// Phase 2 replay diff: a pure field-by-field projection of the old and new
// records. It never computes a new statistic and never rewrites either side.
// Collections compare their default relation (`record.stats`), which is the
// same relation the specimen's primary band shows.

import {
  confidenceReasons,
  confidenceWord,
  effectDirectionWord,
  fmtStat,
  fmtValue,
  statLabel,
} from './record.ts';
import { validationWord } from './anatomy.ts';
import type { EvidenceRecord, EvidenceStats } from './types.ts';

const KNOWN_KINDS = new Set([
  'evidence_bundle',
  'entity_relations',
  'entity_neighborhood',
  'module_stability',
  'tool_result',
]);

export interface RecordDiffField {
  key: string;
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

export interface RecordDiff {
  supported: boolean;
  comparable: boolean;
  banners: string[];
  all: RecordDiffField[];
  changed: RecordDiffField[];
  fields: RecordDiffField[];
  changedCount: number;
}

function statsOf(record: EvidenceRecord): EvidenceStats | undefined {
  return record.stats;
}

function familyText(record: EvidenceRecord): string {
  const family = statsOf(record)?.family;
  if (!family) return 'not_recorded';
  const parts = [family.unit ?? 'family'];
  if (family.size !== null && family.size !== undefined) parts.push(`n=${fmtValue(family.size)}`);
  if (family.batch) parts.push(`batch ${family.batch}`);
  return parts.join(' · ');
}

function familyRaw(record: EvidenceRecord): string {
  const family = statsOf(record)?.family;
  return family ? `${family.unit ?? ''}|${family.size ?? ''}|${family.batch ?? ''}` : '';
}

function confidenceText(record: EvidenceRecord): string {
  const stats = statsOf(record);
  if (!stats) return '统计置信度未计算';
  const reasons = confidenceReasons(stats);
  return `${confidenceWord(stats.confidence.level)}${reasons.length > 0 ? `（${reasons.join('；')}）` : ''}`;
}

function hypothesisText(record: EvidenceRecord): string {
  const hypothesis = record.hypothesis;
  if (!hypothesis) return '未关联假设';
  return `${hypothesis.id} · r${hypothesis.revision ?? 'not_recorded'} · ${hypothesis.status}`;
}

function hypothesisRaw(record: EvidenceRecord): string {
  const hypothesis = record.hypothesis;
  return hypothesis ? `${hypothesis.id}|${hypothesis.revision ?? ''}|${hypothesis.status}` : '';
}

function datasetOf(record: EvidenceRecord): string {
  return record.datasetVersion ?? record.provenance?.datasetVersion ?? '';
}

function conditionOf(record: EvidenceRecord): string {
  return record.condition ?? record.provenance?.condition ?? '';
}

function analysisOf(record: EvidenceRecord): string {
  return record.provenance?.analysisId ?? statsOf(record)?.analysisId ?? '';
}

interface FieldSpec {
  key: string;
  label: string;
  raw: (record: EvidenceRecord) => string;
  text: (record: EvidenceRecord) => string;
}

const FIELDS: FieldSpec[] = [
  {
    key: 'statName',
    label: '统计量',
    raw: (record) => statsOf(record)?.statName ?? '',
    text: (record) => statLabel(statsOf(record)?.statName).label,
  },
  {
    key: 'estimate',
    label: 'estimate',
    raw: (record) => String(statsOf(record)?.estimate ?? ''),
    text: (record) => fmtStat(statsOf(record)?.estimate),
  },
  {
    key: 'direction',
    label: '方向',
    raw: (record) => statsOf(record)?.direction ?? '',
    text: (record) => (statsOf(record) ? effectDirectionWord(statsOf(record)) : '方向未记录'),
  },
  {
    key: 'ci',
    label: '95% CI',
    raw: (record) => {
      const ci = statsOf(record)?.ci;
      return ci ? `${ci.low ?? ''}|${ci.high ?? ''}` : '';
    },
    text: (record) => {
      const ci = statsOf(record)?.ci;
      return ci ? `[${fmtStat(ci.low)}, ${fmtStat(ci.high)}]` : 'not_computed';
    },
  },
  {
    key: 'nEff',
    label: 'n_eff',
    raw: (record) => String(statsOf(record)?.nEff ?? ''),
    text: (record) => fmtValue(statsOf(record)?.nEff),
  },
  {
    key: 'nDenominator',
    label: 'n 分母',
    raw: (record) => String(statsOf(record)?.nDenominator ?? ''),
    text: (record) => fmtValue(statsOf(record)?.nDenominator),
  },
  {
    key: 'pRaw',
    label: 'p_raw',
    raw: (record) => String(statsOf(record)?.pRaw ?? ''),
    text: (record) => fmtStat(statsOf(record)?.pRaw),
  },
  {
    key: 'pAdj',
    label: 'p_adj（边级 BH）',
    raw: (record) => String(statsOf(record)?.pAdj ?? ''),
    text: (record) => fmtStat(statsOf(record)?.pAdj),
  },
  {
    key: 'q',
    label: 'q（家族 BH）',
    raw: (record) => String(statsOf(record)?.q ?? ''),
    text: (record) => fmtStat(statsOf(record)?.q),
  },
  {
    key: 'family',
    label: 'family',
    raw: familyRaw,
    text: familyText,
  },
  {
    key: 'method',
    label: 'method',
    raw: (record) => statsOf(record)?.method ?? '',
    text: (record) => statsOf(record)?.method ?? 'not_recorded',
  },
  {
    key: 'analysisId',
    label: 'analysis',
    raw: analysisOf,
    text: (record) => analysisOf(record) || 'not_recorded',
  },
  {
    key: 'datasetVersion',
    label: 'dataset',
    raw: datasetOf,
    text: (record) => datasetOf(record) || 'not_recorded',
  },
  {
    key: 'condition',
    label: 'condition',
    raw: conditionOf,
    text: (record) => conditionOf(record) || 'not_recorded',
  },
  {
    key: 'validation',
    label: '回答校验',
    raw: (record) => record.validation?.state ?? '',
    text: (record) => validationWord(record.validation),
  },
  {
    key: 'confidence',
    label: '统计置信度',
    raw: (record) => {
      const stats = statsOf(record);
      return stats ? `${stats.confidence.level}|${stats.confidence.reasons.join(',')}` : '';
    },
    text: confidenceText,
  },
  {
    key: 'hypothesis',
    label: 'hypothesis',
    raw: hypothesisRaw,
    text: hypothesisText,
  },
];

/**
 * Compare two records for a replay lineage view. A record with an unknown kind
 * gets no field diff: the shared fields alone would imply a comparability the
 * anatomy does not support.
 */
export function recordDiff(
  before: EvidenceRecord,
  after: EvidenceRecord,
  options: { showUnchanged?: boolean } = {},
): RecordDiff {
  if (!KNOWN_KINDS.has(before.kind) || !KNOWN_KINDS.has(after.kind)) {
    return {
      supported: false,
      comparable: false,
      banners: ['unknown kind：不做字段 diff。'],
      all: [],
      changed: [],
      fields: [],
      changedCount: 0,
    };
  }

  const banners: string[] = [];
  const sameDataset = datasetOf(before) === datasetOf(after);
  const sameCondition = conditionOf(before) === conditionOf(after);
  if (!sameDataset) banners.push('跨 dataset：不可直接比较；diff 只并列字段。');
  if (!sameCondition) banners.push('跨 condition：不可直接比较；diff 只并列字段。');

  const all = FIELDS.map((field): RecordDiffField => {
    const left = field.raw(before);
    const right = field.raw(after);
    return {
      key: field.key,
      label: field.label,
      before: field.text(before),
      after: field.text(after),
      changed: left !== right,
    };
  });
  const changed = all.filter((field) => field.changed);
  return {
    supported: true,
    comparable: sameDataset && sameCondition,
    banners,
    all,
    changed,
    fields: options.showUnchanged === true ? all : changed,
    changedCount: changed.length,
  };
}
