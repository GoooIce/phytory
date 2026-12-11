/**
 * Pure `/to-spec` & `/to-tickets` Quiz flow helpers and Fresh execution prompt builders
 * (Spec #33, Ticket #40; zero DOM dependency).
 */
import {
  validateSliceDraftPlan,
  type SliceDraftInput,
  type SlicePlanMode,
  type ValidateSliceDraftPlanResult,
} from '../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { WorkbenchLocale } from './settings.ts';

export function buildDefaultVerticalSliceDrafts(
  specTitle: string,
  verificationSeam?: string | null,
  locale: WorkbenchLocale = 'zh',
): SliceDraftInput[] {
  const en = locale === 'en';
  const titleBase = specTitle.trim() || (en ? 'Current Spec' : '当前规格');
  const seamHint = verificationSeam?.trim()
    ? (en ? ` (Verification: ${verificationSeam.trim()})` : `（验收：${verificationSeam.trim()}）`)
    : '';
  return [
    {
      draftKey: 's1',
      title: en ? `${titleBase}: End-to-end protocol & host truth loop` : `${titleBase}：协议与宿主真源端到端闭环`,
      delivery: en
        ? `Complete core contracts, atomic host persistence, and public interface checks${seamHint}`
        : `完成核心契约、宿主原子落盘与公开接口验证${seamHint}`,
      slicePattern: 'vertical',
      blockedByDraftKeys: [],
    },
    {
      draftKey: 's2',
      title: en ? `${titleBase}: Canvas projection & interaction loop` : `${titleBase}：画布投影与交互闭环`,
      delivery: en
        ? 'Project host truth onto canvas UI and pass end-to-end behavior verification'
        : '将宿主真源投影至画布交互视图并通过端到端行为验收',
      slicePattern: 'vertical',
      blockedByDraftKeys: ['s1'],
    },
  ];
}

export function buildDefaultWideRefactorSliceDrafts(
  specTitle: string,
  locale: WorkbenchLocale = 'zh',
): SliceDraftInput[] {
  const en = locale === 'en';
  const titleBase = specTitle.trim() || (en ? 'Shared contract refactor' : '共享契约重构');
  return [
    {
      draftKey: 'expand',
      title: en ? `${titleBase}: Expand compatible contract (expand)` : `${titleBase}：扩展兼容契约（expand）`,
      delivery: en
        ? 'Introduce dual-read/dual-write compatibility with zero regressions across callers and tests'
        : '引入双读双写兼容契约，保持现有调用方与全量测试零回归',
      slicePattern: 'expand',
      blockedByDraftKeys: [],
    },
    {
      draftKey: 'migrate-1',
      title: en ? `${titleBase}: Parallel migration batch A (host)` : `${titleBase}：并行迁移批次 A（宿主层）`,
      delivery: en
        ? 'Switch host storage and route callers to the new contract with regression checks'
        : '将宿主存储与路由调用方切换至新契约并验证回归测试',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['expand'],
    },
    {
      draftKey: 'migrate-2',
      title: en ? `${titleBase}: Parallel migration batch B (workbench)` : `${titleBase}：并行迁移批次 B（工作台层）`,
      delivery: en
        ? 'Switch canvas projection and UI components to the new contract and verify build & tests'
        : '将画布投影与交互组件切换至新契约并验证单测与构建',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['expand'],
    },
    {
      draftKey: 'contract',
      title: en ? `${titleBase}: Remove legacy compatibility layer (contract)` : `${titleBase}：收缩移除旧兼容层（contract）`,
      delivery: en
        ? 'Delete deprecated compatibility paths after all migrate slices close and pass full gates'
        : '在全部 migrate 结案后删除旧字段兼容路径并过全量门禁',
      slicePattern: 'contract',
      blockedByDraftKeys: ['migrate-1', 'migrate-2'],
    },
  ];
}

export function evaluateSliceQuizPreview(
  drafts: readonly SliceDraftInput[],
  planMode: SlicePlanMode,
): ValidateSliceDraftPlanResult {
  return validateSliceDraftPlan(drafts, { planMode });
}

export function buildSingleSliceImplementPrompt(
  slice: Pick<WorkItemRecord, 'id' | 'title' | 'relativePath' | 'slicePattern' | 'parentSlug'>,
  spec?: { title?: string | null; verificationSeam?: string | null } | null,
): string {
  const pattern = slice.slicePattern || 'vertical';
  const lines = [
    `/implement ${slice.id} — ${slice.title}`,
    `切片真源：${slice.relativePath}（slice_pattern: ${pattern}）`,
  ];
  if (spec?.title) {
    lines.push(`所属规格：${spec.title}${slice.parentSlug ? `（${slice.parentSlug}）` : ''}`);
  }
  if (spec?.verificationSeam) {
    lines.push(`最高层验证接缝：${spec.verificationSeam}`);
  }
  lines.push('请在独立 Fresh 顶层会话中按 TDD 红绿循环推进，并完整通过三道刹车验收。');
  return lines.join('\n');
}

export function buildSpecImplementAllPrompt(
  specMeta: { slug: string; title: string; verificationSeam?: string | null },
  frontierSlices: ReadonlyArray<Pick<WorkItemRecord, 'id' | 'title'>>,
): string {
  const frontierSummary = frontierSlices.length > 0
    ? frontierSlices.map((s) => `${s.id}「${s.title}」`).join('、')
    : '当前暂无未阻塞前沿切片';
  const lines = [
    `/implement-spec ${specMeta.slug} — ${specMeta.title}`,
    `可执行前沿（${frontierSlices.length}）：${frontierSummary}`,
  ];
  if (specMeta.verificationSeam) {
    lines.push(`最高层验证接缝：${specMeta.verificationSeam}`);
  }
  lines.push('请按双轨隔离策略顺序推进前沿切片，每片合入前通过刹车 1，集成后统一完成刹车 2 与刹车 3 签收。');
  return lines.join('\n');
}
