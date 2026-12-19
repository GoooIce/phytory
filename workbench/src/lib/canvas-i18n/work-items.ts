/**
 * Bilingual (`zh` / `en`) localization helpers and dictionary for work-item cards,
 * triage/promotion flows, and diagnostic loops.
 */
import type { WorkbenchLocale } from "../settings.ts";
import type {
  TriageCategory,
  TriageExitTarget,
  TriageWontfixReason,
} from "../../../../packages/workbench-protocols/src/phytory-triage-contract.mjs";
import type { TriageState } from "../../../../packages/workbench-protocols/src/phytory-work-contract.mjs";
import type {
  DiagnosticPhaseNumber,
  DiagnosticProbeVerdict,
  DiagnosticReproKind,
} from "../../../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs";
import type { PromotionTargetKind } from "../phytory-writeback.ts";

export function getTriageAndPromotionCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const categoryOptions: ReadonlyArray<{ value: '' | TriageCategory; label: string }> = [
    { value: '', label: en ? 'Auto-classify via /triage after intake' : '入池后由 /triage 自动判定分类' },
    { value: 'bug', label: en ? 'Bug / failure (bug)' : '故障异常（bug）' },
    { value: 'enhancement', label: en ? 'Enhancement (enhancement)' : '功能增强（enhancement）' },
    { value: 'research-lead', label: en ? 'Research lead (research-lead)' : '科研线索（research-lead）' },
  ];
  const categoryLabels: Record<TriageCategory, string> = {
    bug: en ? 'Bug · bug' : '故障异常 · bug',
    enhancement: en ? 'Enhancement · enhancement' : '功能增强 · enhancement',
    'research-lead': en ? 'Research lead · research-lead' : '科研线索 · research-lead',
  };
  const triageStateLabels: Record<TriageState, string> = {
    'needs-triage': en ? 'Needs triage (needs-triage)' : '待接诊（needs-triage）',
    'needs-info': en ? 'Needs info (needs-info)' : '待补充信息（needs-info）',
    'ready-for-agent': en ? 'Ready for agent (ready-for-agent)' : '待代理执行（ready-for-agent）',
    'ready-for-human': en ? 'Ready for human (ready-for-human)' : '待人工处理（ready-for-human）',
    wontfix: en ? 'Won\'t fix (wontfix)' : '不纳入（wontfix）',
  };
  const wontfixReasonLabels: Record<TriageWontfixReason, string> = {
    'out-of-scope': en ? 'Out of scope · declined' : '超出范围 · 拒绝纳入',
    'already-implemented': en
      ? 'Already implemented / covered (skips Out-of-Scope Memory)'
      : '已实现 / 已有覆盖（不写排除记忆）',
    duplicate: en ? 'Duplicate item' : '重复条目',
    'cannot-reproduce': en ? 'Cannot reproduce' : '无法复现',
  };
  const exitLabels: Record<TriageExitTarget, string> = {
    implement: en ? 'Routed to /implement' : '已直达 /implement',
    'diagnosing-bugs': en ? 'Converted to Diagnostic Loop' : '已转为故障诊断环',
    wayfinder: en ? 'Converted to Wayfinder Map' : '已转为探索地图',
    'grill-with-docs': en ? 'Routed to /grill-with-docs' : '已转入 /grill-with-docs',
  };
  const promotionTargets: ReadonlyArray<{ kind: PromotionTargetKind; label: string; desc: string }> = [
    {
      kind: 'triage',
      label: en ? 'Triage item' : '接诊单',
      desc: en
        ? 'Persists to .phytory/work/triage/ inside the 5-state triage inbox.'
        : '落盘到 .phytory/work/triage/，进入五态分诊收件区。',
    },
    {
      kind: 'decision',
      label: en ? 'Decision ticket' : '决策票',
      desc: en
        ? 'Persists under the chosen Wayfinder Map\'s issues/ as an independent sub-question.'
        : '落盘到指定探索地图的 issues/，作为独立子问题推进。',
    },
    {
      kind: 'fog',
      label: en ? 'Fog item' : '迷雾条目',
      desc: en
        ? 'Appends to the chosen Wayfinder Map\'s fog list to graduate into a Decision Ticket later.'
        : '追加到指定探索地图的迷雾区列表，待后续破雾再毕业为决策票。',
    },
    {
      kind: 'context-pointer',
      label: en ? 'Context pointer' : '上下文指针',
      desc: en
        ? 'Saves to .phytory/artifacts/handoffs/ and pins beside the canvas without entering the blocking dependency graph.'
        : '落盘到 .phytory/artifacts/handoffs/ 并钉在画布旁，不进入阻塞依赖图。',
    },
  ];

  return {
    create: {
      title: en ? 'New triage item' : '新建接诊单',
      noteBeforeCode: en
        ? 'New items persist sequentially to '
        : '新条目会按顺序号落盘到 ',
      noteAfterCode: en
        ? ' and project into the canvas triage frame, strictly bounded to the 5 triage states.'
        : ' 并投影进画布接诊轻量区域框，状态严格限定在五态分诊角色内。',
      errEmptyTitle: en ? 'Please enter a triage title first' : '请先填写接诊单标题',
      errNoWorkspace: en
        ? 'Bind a local workspace and initialize .phytory/ first'
        : '请先绑定本地工作区并初始化 .phytory/ 目录',
      titleLabel: en ? 'Lead title' : '线索标题',
      titlePlaceholder: en
        ? 'e.g. Reviewer requested batch correction control, or CSV import failed'
        : '例如：审稿意见要求补充批次校正对照，或导入 CSV 报错',
      bodyLabel: en ? 'Background / reproduction clues' : '原始背景 / 复现线索',
      bodyPlaceholder: en
        ? 'Record source, observed error, collaborator quote, or file paths to check'
        : '记录来源、报错现象、合作者原话或待核对的文件路径',
      categoryLabel: en ? 'Initial dual-domain category (optional)' : '初始双栖分类（可选）',
      categoryOptions,
      cancel: en ? 'Cancel' : '取消',
      creating: en ? 'Creating…' : '创建中…',
      createInteractive: en ? 'Create & run /triage' : '新建并运行 /triage',
      createManual: en ? 'Create triage item' : '手动新建接诊单',
      notifyInteractive: (id: string) => (
        en
          ? `Created triage item ${id} and started /triage`
          : `已创建接诊单 ${id} 并拉起 /triage 交互分诊`
      ),
      notifyManual: (id: string, path: string) => (
        en
          ? `Created triage item ${id} (saved to ${path})`
          : `已新建接诊单 ${id}（落盘 ${path}）`
      ),
    },
    panel: {
      categoryLabels,
      triageStateLabels,
      wontfixReasonLabels,
      exitLabels,
      briefPresent: en ? 'Brief ready' : '已含 Brief',
      briefMissing: en ? 'Missing Brief' : '待补 Brief',
      closedPrefix: en ? 'Closed · ' : '已结案 · ',
      oosPrefix: en ? 'Out-of-scope memory: ' : '排除记忆：',
      existingRefPrefix: en ? 'Existing implementation: ' : '现存实现：',
      fillBriefBtn: en ? 'Complete Brief' : '补全 Brief',
      dismissBriefHintBtn: en ? 'Not now' : '暂不补全',
      triageNotesHeading: en ? 'Triage Notes (needs info)' : 'Triage Notes（待补充信息）',
      confirmedFactsLabel: en ? 'Confirmed facts:' : '已确认事实：',
      openQuestionsLabel: en ? 'Open questions:' : '待补充问题：',
      noQuestionsHint: en
        ? 'No open questions recorded yet; add them in the /triage workflow below.'
        : '暂未记录待补充问题，可在下方 /triage 流程补录。',
      toggleWorkflowOpen: en ? 'Hide /triage 5-step panel' : '收起 /triage 五步面板',
      toggleWorkflowClosed: en ? '/triage dedup & classify' : '/triage 查重与分诊',
      deriveQuestionnaireBtn: en ? 'Draft Discovery Questionnaire' : '起草发现问卷提示词',
      exitImplementBusy: en ? 'Routing…' : '流转中…',
      exitImplement: en ? 'Direct to /implement' : '直达 /implement',
      exitDiagBusy: en ? 'Converting…' : '转换中…',
      exitDiag: en ? 'Convert to Diagnostic Loop' : '转为故障诊断环',
      exitWayfinderBusy: en ? 'Converting…' : '转换中…',
      exitWayfinder: en ? 'Convert to Wayfinder Map' : '转为探索地图',
      exitGrillBusy: en ? 'Routing…' : '转入中…',
      exitGrill: en ? 'Route to /grill-with-docs' : '转入 /grill-with-docs',
      step1Title: en ? 'Step 1 · Gather context & 4-source dedup' : '第 1 步 · 收集上下文与四源查重',
      rerunDedupBusy: en ? 'Checking…' : '查重中…',
      rerunDedupBtn: en ? 'Re-run dedup' : '重新查重',
      dedupOosTitle: (n: number) => (en ? `Out-of-Scope Memory (${n})` : `排除记忆（${n}）`),
      dedupOosEmpty: en ? 'No hits in .phytory/out-of-scope/' : '未命中 .phytory/out-of-scope/',
      dedupOosDecisionsTitle: (n: number) => (en ? `out_of_scope Decision Tickets (${n})` : `out_of_scope 决策票（${n}）`),
      dedupOosDecisionsEmpty: en ? 'No rejected decision tickets matched' : '未命中已拒决策票',
      dedupWorkItemsTitle: (n: number) => (en ? `Active work items (${n})` : `活跃工作项（${n}）`),
      dedupWorkItemsEmpty: en ? 'No similar work items matched' : '未命中相近工作项',
      dedupCodebaseTitle: (n: number) => (en ? `Existing code & analysis artifacts (${n})` : `现存代码与分析产物（${n}）`),
      dedupCodebaseEmpty: en ? 'No existing implementation files matched' : '未命中现存实现文件',
      dedupSearching: en ? 'Searching all four sources…' : '正在检索四类来源…',
      dedupIdle: en ? 'Click "Re-run dedup" to inspect context.' : '点击「重新查重」检索上下文。',
      step2Title: en ? 'Step 2 · Dual-domain category & 5-state recommendation' : '第 2 步 · 双栖三分类与分诊推荐',
      categoryFieldLabel: en ? 'Dual-domain category' : '双栖分类',
      stateFieldLabel: en ? 'Target triage state' : '目标五态分诊状态',
      step3Title: en ? 'Step 3 · Reproduction & fact verification' : '第 3 步 · 复现与事实核验',
      verifyStatusLabel: en ? 'Verification status' : '核验状态',
      verifyVerified: en ? 'Reproduced / verified' : '已复现 / 已核验',
      verifyNeedsRepro: en ? 'Needs reproduction clues' : '待补充复现线索',
      verifyNotReproduced: en ? 'Not reproduced yet' : '暂未复现',
      verifyNotNeeded: en ? 'Not needed' : '无需复现',
      verifySummaryLabel: en ? 'Verification summary' : '核验摘要',
      verifySummaryPlaceholder: en
        ? 'Command, file, or data metric verification outcome'
        : '命令、文件或数据口径核验结果',
      step4Title: en
        ? 'Step 4 · Optional inline grilling & domain-modeling'
        : '第 4 步 · 按需原地展开 grilling 与 domain-modeling',
      inlineGrillBtn: en ? 'Start inline grilling' : '拉起原地拷问',
      step4Hint: en
        ? 'Proceed directly to Step 5 if scope is clear; launch grilling when terminology or hard constraints need alignment.'
        : '范围清晰时可直接进入第 5 步落盘；涉及术语变更或硬约束时可拉起拷问并同步回写文档。',
      step5Title: en ? 'Step 5 · Persist state & structured Brief' : '第 5 步 · 落盘状态与结构化 Brief',
      wontfixReasonLabel: en ? 'Closure reason' : '关闭原因',
      conceptSlugLabel: en ? 'Rejected concept slug' : '被拒概念标识（slug）',
      conceptTitleLabel: en ? 'Concept title' : '概念名称',
      oosWriteNoteBefore: en ? 'Will create or append to ' : '将按概念写入或追加 ',
      oosWriteNoteAfter: en
        ? ' while preserving prior request pointers.'
        : '，并保留历史 Prior requests。',
      existingRefLabel: en ? 'Existing implementation path' : '现存实现位置',
      existingRefPlaceholder: en
        ? 'e.g. pipeline/stat_charts.py or existing work-item path'
        : '例如 pipeline/stat_charts.py 或现存工作项路径',
      noOosPolicyNote: en
        ? 'This closure will not write to Out-of-Scope Memory (.phytory/out-of-scope/); only the rationale and existing location are recorded.'
        : '此次关闭不会写入排除记忆（.phytory/out-of-scope/），仅在结案说明中记录依据与现存位置。',
      rationaleLabel: en ? 'Closure rationale' : '关闭理由',
      rationalePlaceholder: en
        ? 'Explain why this is declined or where it is already covered'
        : '说明不纳入的实质原因，或现存已覆盖位置',
      factsInputLabel: en
        ? 'Confirmed facts (one per line, saved to Triage Notes)'
        : '已确认事实（每行一条，将写入 Triage Notes）',
      factsPlaceholder: en
        ? 'e.g. Input table resides at data/cohort.csv'
        : '例如：输入数据表位于 data/cohort.csv',
      questionsInputLabel: en
        ? 'Open questions (one per line, used for Discovery Questionnaire)'
        : '待补充问题（每行一条，可供一键派生发现问卷）',
      questionsPlaceholder: en
        ? 'e.g. Should the missing-value cutoff be 5% or 10%?'
        : '例如：样本缺失阈值应设为 5% 还是 10%？',
      briefBgLabel: en ? 'Structured Brief · Background & scope' : '结构化 Brief · 背景与范围',
      briefBgPlaceholder: en
        ? 'Concise summary of context, impact, and acceptance boundary'
        : '一句话讲清背景、影响面与验收边界',
      briefNextLabel: en ? 'Structured Brief · Recommended next step' : '结构化 Brief · 建议下一步',
      briefNextPlaceholder: en
        ? 'e.g. Route to /implement, or convert to Wayfinder Map'
        : '例如：交给 /implement 修复，或转为探索地图',
      saving: en ? 'Saving…' : '落盘中…',
      saveDecisionBtn: en ? 'Save triage decision' : '落盘分诊结论',
      cancel: en ? 'Cancel' : '取消',
      notifyOosWritten: (id: string, path: string) => (
        en ? `Closed ${id} and updated Out-of-Scope Memory: ${path}` : `已关闭 ${id} 并写入排除记忆：${path}`
      ),
      notifyAlreadyImpl: (id: string) => (
        en
          ? `Closed ${id} as already implemented (Out-of-Scope Memory untouched)`
          : `已按「已实现/已有覆盖」关闭 ${id}（未写入排除记忆）`
      ),
      notifyNotesSaved: (id: string) => (
        en ? `Appended structured Triage Notes to ${id}` : `已为 ${id} 追加结构化 Triage Notes`
      ),
      notifyFinalized: (id: string) => (
        en ? `Saved triage decision and structured Brief for ${id}` : `已落盘 ${id} 的分诊结论与结构化 Brief`
      ),
      notifyQuestionnaireDraft: en
        ? 'Created Discovery Questionnaire prompt draft; add recipients and target path before sending'
        : '已创建发现问卷提示词草稿，可补充收件人与保存位置后发送',
      notifyConvertedDiag: (id: string) => (
        en ? `Converted to Diagnostic Loop ${id} with provenance edge` : `已一键转为故障诊断环 ${id} 并连出溯源引用边`
      ),
      notifyPromotedWayfinder: (title: string) => (
        en
          ? `Converted to Wayfinder Map "${title}"; original triage closed with provenance edge`
          : `已转为探索地图「${title}」，原接诊单已关闭并保留溯源边`
      ),
      notifyExitDraft: (target: 'implement' | 'grill-with-docs', id: string) => (
        en
          ? (target === 'implement'
            ? `Routed ${id} directly to /implement (no shell Spec) with provenance edge`
            : `Closed triage ${id} and moved into /grill-with-docs`)
          : (target === 'implement'
            ? `已从 ${id} 直达 /implement（无空壳规格）并连出溯源引用边`
            : `已关闭原接诊单 ${id} 并转入 /grill-with-docs`)
      ),
    },
    promotion: {
      title: en ? 'Convert to work item' : '转为工作项',
      noteBeforeCode: en
        ? 'The original thought node remains untouched in place; converting creates a standalone record under local '
        : '原思维节点会完整保留在原地，不修改原有正文；转换后会在本地 ',
      noteAfterCode: en
        ? ' linked by a non-blocking provenance edge. The same node can be converted into multiple work items.'
        : ' 生成独立条目，并连出一条非阻塞的溯源引用边。同一思维节点可多次转为不同工作项。',
      targetGroupAria: en ? 'Select target work item kind' : '选择目标工作项类型',
      targets: promotionTargets,
      effortLabel: en ? 'Target Wayfinder Map' : '所属探索地图',
      noEffortsOption: en ? 'No Wayfinder Maps in this workspace yet' : '当前工作区暂无探索地图',
      effortOption: (title: string, slug: string) => (en ? `${title} (${slug})` : `${title}（${slug}）`),
      titleFieldLabel: en ? 'Title' : '标题',
      bodyFieldLabel: en ? 'Body / excerpt' : '正文 / 摘录',
      errEmptyTitle: en ? 'Please enter a title for the work item' : '请输入工作项标题',
      errNoEffort: en
        ? 'No Wayfinder Map exists in this workspace yet; create one first or choose Triage item / Context pointer'
        : '当前工作区还没有探索地图，请先创建探索地图或改选接诊单 / 上下文指针',
      errFailed: en ? 'Failed to convert to work item' : '转为工作项失败',
      cancel: en ? 'Cancel' : '取消',
      submitting: en ? 'Converting…' : '转换中…',
      submit: en ? 'Convert to work item' : '确认转为工作项',
    },
  };
}

export function getWorkItemCardCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const kindLabels: Record<string, string> = {
    effort: en ? 'Wayfinder Map' : '探索地图',
    decision: en ? 'Decision ticket' : '决策票',
    triage: en ? 'Triage item' : '接诊单',
    spec: en ? 'Spec' : '规格',
    slice: en ? 'Execution slice' : '执行切片',
    diagnostic: en ? 'Diagnostic loop' : '故障诊断环',
  };
  const artifactCategoryLabels: Record<string, string> = {
    deliveries: en ? 'Delivery brief' : '交付摘要',
    retros: en ? 'Retro proposal' : '复盘改进项',
    wizards: en ? 'Human wizard' : '人工向导',
    handoffs: en ? 'Context pointer' : '上下文指针',
    packs: en ? 'Domain artifact' : '领域成品',
  };
  const stateLabels: Record<string, string> = {
    open: en ? 'Open' : '开放',
    resolved: en ? 'Resolved' : '已决',
    out_of_scope: en ? 'Out of scope' : '超出范围',
    'needs-triage': en ? 'Needs triage' : '待接诊',
    'needs-info': en ? 'Needs info' : '待补充信息',
    'ready-for-agent': en ? 'Ready for agent' : '待代理执行',
    'ready-for-human': en ? 'Ready for human' : '待人工处理',
    wontfix: en ? 'Won\'t fix' : '不纳入',
    draft: en ? 'Draft' : '草稿',
    locked: en ? 'Locked' : '已冻结',
    completed: en ? 'Completed' : '已完成',
    superseded: en ? 'Superseded' : '已被取代',
    in_progress: en ? 'In progress' : '执行中',
    verifying: en ? 'Verifying' : '校验中',
    done: en ? 'Done' : '已完成',
    cancelled: en ? 'Cancelled' : '已取消',
  };

  return {
    kindLabels,
    artifactCategoryLabels,
    stateLabels,
    status: {
      retryFuse: en ? '2-round fuse · Needs review' : '2 轮熔断 · 待介入',
      mergeConflict: en ? 'Merge conflict · Action needed' : '合入冲突 · 待处理',
      awaitingUserSkill: en ? 'Awaiting manual skill trigger' : '待人工触发技能',
      brake3: en ? 'Brake 3 · Awaiting sign-off' : '刹车 3 · 待签收',
      diagRedMissing: en ? 'Phase 1 · Red repro required' : '阶段 1 · 待录变红复现',
      needsAttention: en ? 'Needs human review' : '待人工介入',
      recoverable: en ? 'Lease recovered · Ready to resume' : '锁已回收 · 可恢复重跑',
      runningLease: en ? 'Execution lease running' : '执行租约运行中',
      frontier: en ? 'Frontier' : '前沿 Frontier',
      blocked: (n: number) => (en ? `Blocked (${n})` : `阻塞 blocked (${n})`),
      conflict: en ? 'Conflict' : '冲突待决',
    },
    parseError: {
      noWorkspace: en ? 'No bound local workspace; cannot locate file path' : '未绑定本地工作区，无法定位文件路径',
      openedExternal: (rel: string) => (en ? `Requested external editor to open: ${rel}` : `已请求外部编辑器打开：${rel}`),
      openExternalHint: (path: string) => (en ? `Open and fix in an external editor: ${path}` : `请使用外部编辑器打开修复：${path}`),
      overviewTitle: (file: string) => (en ? `Parse error: ${file}` : `解析异常：${file}`),
      overviewSummary: (line: number, msg: string) => (en ? `Line ${line} · ${msg}` : `第 ${line} 行 · ${msg}`),
      overviewStatusLabel: en ? 'Frontmatter parse error' : 'Frontmatter 解析异常',
      badge: en ? 'Parse error · Read-only' : '解析异常 · 只读',
      locationHeading: (line: number, msg: string) => (en ? `Line ${line}: ${msg}` : `第 ${line} 行：${msg}`),
      bodyBefore: en ? 'The disk file was left untouched (' : '原磁盘文件保持未改动（',
      bodyAfter: en
        ? '). Fix the YAML Frontmatter in an external editor and save to restore projection automatically.'
        : '）。请在外部编辑器修复 YAML Frontmatter，保存后画布会自动恢复正常投影。',
      opening: en ? 'Opening…' : '打开中…',
      openBtn: en ? 'Open in external editor' : '在外部编辑器打开',
    },
    card: {
      ariaLabel: (kind: string, id: string, title: string) => (en ? `${kind} ${id}: ${title}` : `${kind} ${id}：${title}`),
      overviewClaimedSuffix: (owner: string) => (en ? ` · Claimed: ${owner}` : ` · 认领：${owner}`),
      expandAria: en ? 'Expand work-item card' : '展开工作项卡片',
      collapseAria: en ? 'Collapse work-item card' : '折叠工作项卡片',
      expandTitle: en ? 'Expand' : '展开',
      collapseTitle: en ? 'Collapse' : '折叠',
      conflictTitle: en ? 'External edit conflict detected; your canvas draft is preserved' : '检测到外部修改冲突，已保留你的画布编辑',
      conflictDescBefore: en ? 'Disk file ' : '磁盘文件 ',
      conflictDescAfter: en
        ? ' changed externally while you were editing. Adopt the latest disk version or overwrite disk with your local edits.'
        : ' 在你编辑期间已被外部改写。请选择采用磁盘最新内容，或用当前画布编辑覆盖磁盘。',
      adoptDisk: en ? 'Adopt disk version' : '采用磁盘最新',
      overwriteLocal: en ? 'Overwrite with local edits' : '保留当前编辑覆盖',
      hideDiff: en ? 'Hide diff' : '收起差异',
      showDiff: en ? 'Show diff' : '查看差异',
      diffDiskTitle: (t: string) => (en ? `- Title (disk): ${t}` : `- 标题（磁盘）：${t}`),
      diffLocalTitle: (t: string) => (en ? `+ Title (local): ${t}` : `+ 标题（本地）：${t}`),
      diffSameBody: en ? 'Body content matches' : '正文内容一致',
      titleDoubleClickHint: en ? 'Double-click to view and edit in the right drawer' : '双击在右侧抽屉查看与编辑',
      stateSelectAria: en ? 'Change work-item state' : '切换工作项状态',
      unclaim: en ? 'Unclaim' : '取消认领',
      claim: en ? 'Claim' : '认领',
      details: en ? 'Details' : '详情',
      viewing: en ? 'Viewing' : '查看中',
      diagStageSummary: (recorded: boolean) => (
        en
          ? `Diagnostic stage: ${recorded ? 'Red repro recorded (continue in drawer)' : 'Red repro required'}`
          : `诊断阶段：${recorded ? '已录变红复现（详情抽屉推进）' : '待录变红复现'}`
      ),
      diskTruthTooltip: en ? 'Local truth path on disk (dragging node coordinates never alters this file)' : '磁盘真源路径（拖拽坐标不会改动此文件）',
      claimedPill: (owner: string) => (en ? `Claimed: ${owner}` : `认领：${owner}`),
      leasePill: (runId: string) => (en ? `Lease: ${runId}` : `租约：${runId}`),
      extPackPill: (packId: string) => (en ? `Pack: ${packId}` : `扩展：${packId}`),
      blockersPrefix: en ? 'Blocked by: ' : '前置未结案：',
      blockersSep: en ? ', ' : '、',
      pinToCanvas: en ? 'Pin to canvas' : '钉到画布',
      notifyPinned: (title: string) => (en ? `Pinned "${title}" to canvas` : `已将「${title}」钉到画布视图`),
      notifyStateChanged: (id: string, stateLabel: string) => (
        en ? `Updated ${id} state to "${stateLabel}"` : `已将 ${id} 状态切换为「${stateLabel}」`
      ),
      notifyClaimed: (id: string) => (en ? `Claimed ${id}` : `已认领 ${id}`),
      notifyUnclaimed: (id: string) => (en ? `Released claim on ${id}` : `已释放 ${id} 的认领归属`),
    },
    drawerEditor: {
      heading: en ? 'Work-item editing & actions' : '工作项编辑与操作',
      bodyHeading: en ? 'Details' : '工作项正文',
      emptyBody: en ? 'No body content recorded yet.' : '暂无正文内容。',
      linkedArtifactsHeading: en ? 'Linked artifacts' : '关联产物',
      errEmptyTitle: en ? 'Work-item title cannot be empty' : '工作项标题不能为空',
      notifySaved: (title: string) => (en ? `Saved "${title}" atomically to disk` : `已将「${title}」原子写回磁盘真源`),
      diagTitlePrefix: (title: string) => (en ? `Diagnostic: ${title}` : `诊断：${title}`),
      notifyConvertedDiag: (triageId: string, diagId: string) => (
        en ? `Converted triage ${triageId} to Diagnostic Loop ${diagId}` : `已从接诊单 ${triageId} 转入故障诊断环 ${diagId}`
      ),
      cancel: en ? 'Cancel' : '取消',
      saving: en ? 'Saving…' : '保存中…',
      saveToDisk: en ? 'Save to disk' : '保存写盘',
      editBtn: en ? 'Edit title & body' : '编辑标题与正文',
      humanWizardBtn: en ? 'Human Wizard' : '人工向导',
      convertDiagBtn: en ? 'Convert to Diagnostic Loop' : '转故障诊断环',
    },
  };
}

const DIAG_PHASES_EN: Record<DiagnosticPhaseNumber, { label: string; shortLabel: string }> = {
  1: { label: 'Sanitize & Red Repro', shortLabel: '1 Repro' },
  2: { label: 'Minimize', shortLabel: '2 Minimize' },
  3: { label: 'Rank Hypotheses', shortLabel: '3 Hypoth.' },
  4: { label: 'Single-Var Probes', shortLabel: '4 Probes' },
  5: { label: 'Regression Fix', shortLabel: '5 Fix' },
  6: { label: 'Cleanup Checklist', shortLabel: '6 Cleanup' },
};

const DIAG_REPRO_KINDS_EN: Record<DiagnosticReproKind, string> = {
  'unit-test': 'Unit test',
  'cli-http': 'CLI / HTTP script',
  'numeric-drift': 'Numeric drift diff script',
  'hitl-script': 'HITL repro script',
};

const DIAG_CLEANUP_ITEMS_EN: Record<string, string> = {
  remove_debug_probes: 'Removed all [DEBUG-<tag>] probes and temporary instrumentation code',
  clean_temp_logs: 'Cleaned up temporary debug logs, diff scripts, and scratch repro files',
  verify_redaction_clean: 'Verified zero plaintext secrets, auth headers, private IPs, or local absolute paths remain',
  confirm_regression_or_seam: 'Recorded red-to-green regression verification or a Missing Verification Seam finding',
};

export function localizeDiagnosticPhaseMeta(
  phase: DiagnosticPhaseNumber,
  fallback: { label: string; shortLabel: string },
  locale: WorkbenchLocale = 'zh',
): { label: string; shortLabel: string } {
  if (locale !== 'en') return fallback;
  return DIAG_PHASES_EN[phase] ?? fallback;
}

export function localizeDiagnosticReproKind(
  kind: DiagnosticReproKind,
  fallback: string,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return fallback;
  return DIAG_REPRO_KINDS_EN[kind] ?? fallback;
}

export function localizeDiagnosticCleanupLabel(
  itemId: string,
  fallbackLabel: string,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return fallbackLabel;
  return DIAG_CLEANUP_ITEMS_EN[itemId] ?? fallbackLabel;
}

export function getDiagnosticLoopCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const hypothesisStatus: Record<string, string> = {
    pending: en ? 'Pending' : '待证伪',
    testing: en ? 'Testing' : '验证中',
    falsified: en ? 'Falsified' : '已证伪',
    confirmed: en ? 'Supported' : '已支持',
    excluded: en ? 'Excluded' : '已排除',
  };
  const probeVerdict: Record<DiagnosticProbeVerdict, string> = {
    falsified: en ? 'Falsified' : '证伪假说',
    supported: en ? 'Supported' : '支持假说',
    inconclusive: en ? 'Inconclusive' : '暂未定论',
  };

  return {
    hypothesisStatus,
    probeVerdict,
    errNoWorkspace: en
      ? 'This canvas has no bound local workspace; cannot update Diagnostic Loop truth'
      : '当前画布尚未绑定本地工作区，无法更新故障诊断环真源',
    redactSuffix: (count: number) => (
      en ? ` (redacted ${count} sensitive item(s))` : `（已自动脱敏 ${count} 处敏感信息）`
    ),
    notifySwitchedPhase: (phase: number) => (en ? `Switched to Phase ${phase}` : `已切换至 Phase ${phase}`),
    notifyRecordedRed: en ? 'Recorded failing red reproduction; unlocked Phases 2–5' : '已录得实跑变红复现输出，解锁 Phase 2–5',
    notifySavedMin: en ? 'Saved Phase 2 minimal reproduction criteria' : '已保存 Phase 2 最小复现口径',
    errEmptyHyp: en ? 'Please enter a falsifiable hypothesis first' : '请先填写可证伪假说内容',
    notifyUpdatedHyps: en ? 'Updated Phase 3 falsifiable hypothesis list' : '已更新 Phase 3 可证伪假说清单',
    notifyReorderedHyps: en ? 'Updated hypothesis priority order' : '已更新假说优先级排序',
    notifyRecordedProbe: (tag: string) => (en ? `Recorded single-variable probe ${tag}` : `已记录单变量探针 ${tag}`),
    notifyRegressionPassed: en ? 'Recorded red-to-green regression pass' : '已记录红变绿回归验证通过',
    notifyRegressionRecorded: en ? 'Recorded regression check result' : '已记录回归校验结果',
    notifyMissingSeam: en
      ? 'Recorded Missing Verification Seam finding for follow-up seam or slice work'
      : '已留档「接缝缺失架构发现」，可后续补齐验证接缝或拆立执行切片',
    sideSummary: (id: string, phase: number) => (en ? `Side experiment (${id} · Phase ${phase})` : `旁路实验（${id} · Phase ${phase}）`),
    sideTopic: (id: string) => (en ? `Side experiment · ${id}` : `旁路实验 · ${id}`),
    notifySideThought: en
      ? 'Spawned side thought node to the right (isolated from work-item dependency graph)'
      : '已在右侧拉出旁路思维节点（不进入工作项依赖图）',
    stepperAria: en ? 'Diagnostic Loop 6-phase progress' : '故障诊断环六阶段进度',
    stepTitle: (phase: number, label: string, locked: boolean) => (
      en
        ? `Phase ${phase}: ${label}${locked ? ' (locked by Phase 1 red-repro gate)' : ''}`
        : `Phase ${phase}：${label}${locked ? '（Phase 1 变红硬门禁锁定）' : ''}`
    ),
    redactionPill: (count: number) => (
      en
        ? `Dual redaction${count > 0 ? ` · ${count} masked` : ' · Active'}`
        : `双重脱敏${count > 0 ? ` · 已遮蔽 ${count} 处` : ' · 已启用'}`
    ),
    pullSideBtn: en ? 'Spawn side thought node →' : '向右拉出旁路思维节点',
    p1Unlocked: (count: number) => (
      en
        ? `Phase 1 unlocked: ${count} failing red repro output(s) recorded.`
        : `Phase 1 已解锁：已录得 ${count} 条实跑变红复现输出。`
    ),
    p1Locked: en
      ? 'Phase 1 hard gate: record at least 1 real failing reproduction output before entering Phase 2 / Phase 3.'
      : 'Phase 1 硬门禁：未录得至少 1 条实跑变红复现输出前，禁止进入 Phase 2 / Phase 3。',
    p1DomainProbesTitle: en ? 'Domain Pack Phase 1 read-only repro templates' : '领域包 Phase 1 只读复现模板',
    applyTemplateBtn: en ? 'Apply template' : '填入模板',
    reproKindAria: en ? 'Reproduction script kind' : '复现脚本类型',
    reproExitAria: en ? 'Exit code (non-zero)' : '退出码（非 0）',
    reproExitPlaceholder: en ? 'Exit code' : '退出码',
    reproCmdPlaceholder: en
      ? 'Reproduction command (replace secrets with $ENV_VAR or <REDACTED>)'
      : '实跑复现命令（凭据请用 $ENV_VAR 或 <REDACTED>）',
    reproOutputPlaceholder: en
      ? 'Paste real failing output (automatically redacted before saving and display)'
      : '粘贴真实变红的失败输出（写盘和渲染前会自动二次脱敏）',
    savingDisk: en ? 'Saving…' : '写盘中…',
    recordRedBtn: en ? 'Record failing repro' : '录得实跑变红输出',
    advanceToP2: en ? 'Advance to Phase 2' : '推进至 Phase 2',
    p2Title: en ? 'Phase 2 · Narrow to minimal stable failing repro' : 'Phase 2 · 收缩到最小稳定变红复现环',
    p2CmdPlaceholder: en ? 'Minimal repro command' : '最小化复现命令',
    p2InputPlaceholder: en ? 'Minimal input data or boundary condition' : '最小输入数据或边界条件',
    p2NotesPlaceholder: en ? 'Removed unrelated dependencies & minimization notes' : '已剥离的无关依赖与收缩结论',
    saveMinBtn: en ? 'Save minimization' : '保存最小化口径',
    advanceToP3: en ? 'Enter Phase 3 hypotheses' : '进入 Phase 3 假说排序',
    p3Title: en
      ? 'Phase 3 · Ranked falsifiable hypotheses (drag to reorder or exclude, non-blocking)'
      : 'Phase 3 · 排序可证伪假说（可拖拽重排或排除，不阻塞推进）',
    falsificationPrefix: en ? 'Falsification test: ' : '证伪实验：',
    moveUpAria: (rank: number) => (en ? `Move hypothesis ${rank} up` : `上移假说 ${rank}`),
    moveDownAria: (rank: number) => (en ? `Move hypothesis ${rank} down` : `下移假说 ${rank}`),
    moveUp: en ? 'Up' : '上移',
    moveDown: en ? 'Down' : '下移',
    notifyRestoredHyp: en ? 'Restored hypothesis' : '已恢复该假说',
    notifyExcludedHyp: en ? 'Excluded hypothesis' : '已排除该假说',
    restore: en ? 'Restore' : '恢复',
    exclude: en ? 'Exclude' : '排除',
    p3Empty: en
      ? 'No candidate hypotheses yet; add 3–5 mutually falsifiable root causes.'
      : '尚未列出候选假说，建议添加 3–5 条互相可证伪的候选原因。',
    p3NewHypPlaceholder: en ? 'Add falsifiable hypothesis (up to 5)' : '新增可证伪假说（最多 5 条）',
    p3NewTestPlaceholder: en ? 'Corresponding falsification observation or control test' : '对应的证伪观测或对照实验',
    addHypBtn: en ? 'Add hypothesis' : '添加假说',
    advanceToP4: en ? 'Enter Phase 4 single-var probes' : '进入 Phase 4 单变量探针',
    p4TitleBefore: en ? 'Phase 4 · Single-variable ' : 'Phase 4 · 单变量 ',
    p4TitleAfter: en ? ' probes & falsification log' : ' 探针与证伪日志',
    probeVarPrefix: en ? 'Single variable: ' : '单变量：',
    p4EmptyBefore: en
      ? 'Change only 1 variable per probe tagged with '
      : '每次只改 1 个变量并带 ',
    p4EmptyAfter: en
      ? ' so Phase 6 can remove every probe cleanly.'
      : ' 标记，方便 Phase 6 一次性清干净。',
    p4DomainProbesTitle: en ? 'Domain Pack Phase 4 read-only probes' : '领域包 Phase 4 只读单变量探针',
    applyProbeBtn: en ? 'Apply probe' : '填入探针',
    probeVerdictAria: en ? 'Falsification verdict' : '证伪结论',
    probeHypAria: en ? 'Linked hypothesis' : '关联假说',
    probeNoHypOption: en ? 'Not bound to a specific hypothesis' : '不绑定特定假说',
    probeVarPlaceholder: en ? 'Single variable changed in this probe' : '本次仅改变的单一变量',
    probeObsPlaceholder: en ? 'Observed probe output and falsification evidence' : '实测探针输出与证伪依据',
    recordProbeBtn: en ? 'Record probe' : '记录单变量探针',
    advanceToP5: en ? 'Enter Phase 5 regression fix' : '进入 Phase 5 回归修复',
    p5Title: en
      ? 'Phase 5 · Red-to-green regression check or Missing Verification Seam'
      : 'Phase 5 · 红变绿回归校验或「接缝缺失架构发现」',
    p5TabRegression: en ? 'Red-to-green regression' : '红变绿回归校验',
    p5TabMissingSeam: en ? 'Missing verification seam' : '接缝缺失架构发现',
    p5RegPassedPrefix: en ? 'Red-to-green check passed: ' : '红变绿校验已通过：',
    p5RegCmdPlaceholder: en ? 'Red-to-green regression command' : '红变绿回归校验命令',
    p5RegExitAria: en ? 'Regression exit code' : '回归退出码',
    p5RegSummaryPlaceholder: en ? 'Root cause & fix summary' : '根因与修复摘要',
    p5RegOutputPlaceholder: en ? 'Passing green output' : '变绿通过输出',
    recordRegressionBtn: en ? 'Record regression check' : '记录回归验证',
    advanceToP6: en ? 'Enter Phase 6 cleanup' : '进入 Phase 6 清理收尾',
    p5SeamHint: en
      ? 'If the codebase or research pipeline lacks a reusable verification seam, document it here to add a seam or split a slice later.'
      : '如果确认代码或科研管线缺少可复用的验证接缝，在此如实留档，后续补齐验证接缝或拆立执行切片。',
    p5SeamRecordedPrefix: en ? 'Recorded Missing Verification Seam: ' : '已留档「接缝缺失架构发现」：',
    p5SeamPathPlaceholder: en ? 'Module or script path missing a verification seam (e.g. pipeline/norm.py)' : '缺失验证接缝的模块或脚本路径（如 pipeline/norm.py）',
    p5SeamSummaryPlaceholder: en ? 'Explain why a seam is missing and the recommended boundary' : '说明为何缺少验证接缝以及建议拆开的边界',
    recordSeamBtn: en ? 'Record missing seam finding' : '留档接缝缺失发现',
    p6Title: en
      ? 'Phase 6 · Mandatory cleanup checklist (all required before closing)'
      : 'Phase 6 · 必勾清理单（全部勾选后方可结案）',
    notifyCompletedLoop: en ? 'Completed cleanup and closed Diagnostic Loop' : '已完成全部清理并结案故障诊断环',
    loopDoneBtn: en ? 'Diagnostic Loop closed' : '故障诊断环已结案',
    completeLoopBtn: en ? 'Complete cleanup & close loop' : '完成清理并结案诊断环',
    remainingCleanup: (count: number) => (
      en ? `${count} required cleanup item(s) remaining` : `尚余 ${count} 项必勾清理项`
    ),
  };
}
