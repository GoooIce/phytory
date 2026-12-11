// Display vocabulary shared by every native node renderer. The contract
// words (validated / repaired / failed, fixture, stale) are never translated
// into a second status vocabulary; Chinese labels are only for kinds.

import type { StepKind, ValidationState } from '../lib/model.ts';
import type { IconName } from './icons.tsx';

export const KIND_LABEL: Record<StepKind, string> = {
  thought: '思考',
  human: '研究者',
  prompt: '步骤',
  note: '笔记',
  file: '文件',
  link: '链接',
  frame: '区域',
};

export const EVIDENCE_KIND_LABEL: Record<string, string> = {
  evidence_bundle: '证据包',
  entity_relations: '关系证据',
  entity_neighborhood: '邻域证据',
  tool_result: '工具结果',
  module_stability: '模块稳定性',
};

export function evidenceKindLabel(kind: string | undefined): string {
  if (kind === undefined || kind === '') return '证据';
  return EVIDENCE_KIND_LABEL[kind] ?? kind;
}

export const VALIDATION_LABEL: Record<ValidationState, string> = {
  validated: 'validated',
  repaired: 'repaired',
  failed: 'failed',
};

export const TYPE_BADGE: Record<string, { icon: IconName; label: string; className: string }> = {
  ruleout: { icon: 'close', label: '排除', className: 'is-ruleout' },
  decision: { icon: 'scale', label: '决定', className: 'is-decision' },
  pivot: { icon: 'undo', label: '转向', className: 'is-pivot' },
  open: { icon: 'help', label: '待定', className: 'is-open' },
  insight: { icon: 'spark', label: '洞察', className: 'is-insight' },
};

export const FRAME_COLORS: Record<string, { label: string; dot: string }> = {
  gray: { label: '灰', dot: '#8b8175' },
  blue: { label: '蓝', dot: '#3b82f6' },
  green: { label: '绿', dot: '#10b981' },
  amber: { label: '琥珀', dot: '#f59e0b' },
  purple: { label: '紫', dot: '#8b5cf6' },
  red: { label: '红', dot: '#ef4444' },
};

export function frameColorClass(color: string): string {
  return FRAME_COLORS[color] === undefined ? 'wb-frame--gray' : `wb-frame--${color}`;
}

export function statusTitle(
  validation: ValidationState | undefined,
  fixture: boolean,
  staleness: string | undefined,
  locale: 'zh' | 'en' = 'zh',
): string {
  const parts: string[] = [];
  if (locale === 'en') {
    if (validation !== undefined) parts.push(`Answer validation: ${VALIDATION_LABEL[validation]}`);
    if (fixture) parts.push('fixture: sample data, not citable or exportable as scientific evidence');
    if (staleness === 'stale') parts.push('stale: upstream changed; flagged without rewriting');
    return parts.join('\n');
  }
  if (validation !== undefined) parts.push(`回答校验：${VALIDATION_LABEL[validation]}`);
  if (fixture) parts.push('fixture：示例数据，不可引用或导出为论文证据');
  if (staleness === 'stale') parts.push('stale：上游已变化，仅打标，不改写');
  return parts.join('\n');
}
