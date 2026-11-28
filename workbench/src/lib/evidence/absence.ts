// One vocabulary for resource access and scientific absences that used to look
// like the same grey line, each with the machine word kept intact, the plain
// reading, who produces it, and whether the reader can proceed.

export type AbsenceCause =
  | 'no_record'
  | 'not_generated'
  | 'version_mismatch'
  | 'identity_mismatch'
  | 'excluded_fixture'
  | 'api_error'
  | 'disabled'
  | 'missing_object'
  | 'recorded_empty'
  | 'not_run'
  | 'unconfigured'
  | 'truncated'
  | 'loading';

export interface AbsenceView {
  cause: AbsenceCause;
  /** The machine word; never softened into "暂无". */
  word: string;
  line: string;
  /** Who produces the missing thing. */
  owner: string;
  /** Whether the reader can keep working from this state. */
  canContinue: boolean;
  /** Only a failed read is worth a retry. */
  retryable: boolean;
}

export interface AbsenceOptions {
  /** What is missing, e.g. "这个表型的 scan summary". */
  subject?: string;
  owner?: string;
}

const WORDS: Record<AbsenceCause, string> = {
  no_record: 'not_recorded',
  not_generated: 'not_generated',
  version_mismatch: 'version_mismatch',
  identity_mismatch: 'identity_mismatch',
  excluded_fixture: 'fixture_excluded',
  api_error: 'api_error',
  disabled: 'capability_disabled',
  missing_object: 'object_not_found',
  recorded_empty: 'recorded_empty',
  not_run: 'not_run',
  unconfigured: 'unconfigured',
  truncated: 'truncated',
  loading: 'loading',
};

export function isAbsenceCause(value: unknown): value is AbsenceCause {
  return typeof value === 'string' && Object.hasOwn(WORDS, value);
}

const LINES: Record<AbsenceCause, (subject: string) => string> = {
  no_record: (subject) => `${subject}没有相应记录；请按下方归属查看产生记录的流程。`,
  not_generated: (subject) => `${subject}还没有生成——这是“没做过”，不是“做过了没有结果”。`,
  version_mismatch: (subject) => `${subject}来自另一个 dataset 版本，不能和当前版本对齐。`,
  identity_mismatch: (subject) => `${subject}的对象、修订或 dataset 与本次阅读不一致；未将这些来源拼入当前对象。`,
  excluded_fixture: () => '离线样例默认被排除；这不是“没有证据”。',
  api_error: () => '读取失败；这同样不代表没有记录。',
  disabled: (subject) => `${subject}已明确停用；请联系宿主运维启用此能力。`,
  missing_object: (subject) => `${subject}不存在或已不可访问；请返回列表选择可读取的对象。`,
  recorded_empty: (subject) => `${subject}已读取，记录的结果为空；不代表其他条件或范围没有结果。`,
  not_run: (subject) => `${subject}已确认未运行；没有统计量可供判读。`,
  unconfigured: (subject) => `${subject}未配置；请联系宿主运维检查此能力的输入配置。`,
  truncated: (subject) => `${subject}仅载入部分记录；当前页面不能代表全部结果。`,
  loading: (subject) => `${subject}读取中；记录是否存在尚未确认。`,
};

const OWNERS: Record<AbsenceCause, string> = {
  no_record: 'dsh 回答（研究起点 / 会话导入）',
  not_generated: '离线流水线（对应的 make 目标）',
  version_mismatch: '摄入或重跑',
  identity_mismatch: '来源记录维护者',
  excluded_fixture: '导出筛选',
  api_error: '宿主接口',
  disabled: '宿主运维',
  missing_object: '对象所有者',
  recorded_empty: '对应数据源',
  not_run: 'Research Lab / 调查流水线',
  unconfigured: '宿主运维',
  truncated: '列表读取服务',
  loading: '宿主读取服务',
};

/** An HTTP status alone cannot establish whether a capability is configured. */
export function readFailureCause(error: unknown, capability: 'review' | 'runs' | 'hypotheses'): AbsenceCause {
  const failure = error !== null && typeof error === 'object'
    ? error as { status?: number; code?: string }
    : {};
  if (capability === 'review' && failure.code === 'REVIEW_DISABLED') return 'disabled';
  if (failure.status === 404 && ['SNAPSHOT_NOT_FOUND', 'RUN_NOT_FOUND', 'HYPOTHESIS_NOT_FOUND'].includes(failure.code ?? '')) {
    return 'missing_object';
  }
  return 'api_error';
}

export function absenceFor(cause: AbsenceCause, options: AbsenceOptions = {}): AbsenceView {
  const subject = options.subject ?? '这里';
  return {
    cause,
    word: WORDS[cause],
    line: LINES[cause](subject),
    owner: options.owner ?? OWNERS[cause],
    canContinue: ['no_record', 'not_generated', 'excluded_fixture', 'recorded_empty', 'not_run', 'truncated'].includes(cause),
    retryable: cause === 'api_error',
  };
}

/** The one place the fixture state is named; the machine word stays English. */
export const FIXTURE_MACHINE = 'fixture';
export const FIXTURE_PLAIN = '离线样例';
