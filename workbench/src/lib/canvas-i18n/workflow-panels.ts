/**
 * Bilingual (`zh` / `en`) localization dictionary for Wayfinder Map, Spec/Slice
 * workflow, and Execution/Delivery panels.
 */
import type { WorkbenchLocale } from "../settings.ts";
import type { DecisionTicketType } from "../../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs";
import type { SlicePattern } from "../../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs";
import type { ConflictResolutionAction } from "../../../../packages/workbench-protocols/src/phytory-execution-contract.mjs";

export function getWayfinderCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const decisionTypeOptions: ReadonlyArray<{ value: DecisionTicketType; label: string }> = [
    { value: 'grilling', label: en ? 'Grilling' : '拷问' },
    { value: 'research', label: en ? 'Research' : '调研' },
    { value: 'prototype', label: en ? 'Prototype' : '原型' },
    { value: 'task', label: en ? 'Task' : '任务' },
  ];
  const decisionTypeBadge: Record<DecisionTicketType, string> = {
    grilling: en ? 'Grilling' : '拷问 grilling',
    research: en ? 'Research' : '调研 research',
    prototype: en ? 'Prototype' : '原型 prototype',
    task: en ? 'Task' : '任务 task',
  };

  return {
    decisionTypeOptions,
    decisionTypeBadge,
    map: {
      overviewDestPrefix: en ? 'Destination: ' : '目标：',
      overviewResolved: (done: number, total: number) => (en ? `Resolved ${done}/${total}` : `已决 ${done}/${total}`),
      activeFrontier: (n: number) => (en ? `Active frontier ${n}` : `活跃前沿 ${n}`),
      handedSpecOverview: (title: string, state: string) => (
        en ? `Handed-off Spec: ${title} (${state})` : `已交接规格：${title}（${state}）`
      ),
      destinationLabel: en ? 'Destination: ' : '终点目标：',
      decisionsSummary: (pointers: number, resolved: number, total: number) => (
        en
          ? `Decisions ${pointers} · Tickets ${resolved}/${total}`
          : `已决指针 ${pointers} · 已决票 ${resolved}/${total}`
      ),
      handedSpecTooltip: (path: string) => (en ? `Focus Spec frame: ${path}` : `点击聚焦规格区域框：${path}`),
      handedSpecBtn: (title: string, state: string) => (
        en ? `Handed-off Spec · ${title} (${state})` : `已交接规格 · ${title} (${state})`
      ),
      closeToSpec: en ? 'Hide /to-spec' : '收起 /to-spec',
      openToSpec: en ? '/to-spec Lock Spec' : '/to-spec 冻结规格',
      fogSummary: (n: number) => (en ? `Fog · Not yet specified (${n})` : `迷雾区 · Not yet specified（${n}）`),
      fogEmpty: en ? 'All fog items cleared for this Wayfinder Map.' : '当前探索地图已清空全部迷雾。',
      fogTypeAria: (text: string) => (en ? `Choose Decision Ticket type for "${text}"` : `选择「${text}」毕业后的决策票类型`),
      processing: en ? 'Working…' : '处理中…',
      graduateBtn: en ? 'Graduate to ticket' : '毕业为决策票',
      moveOosBtn: en ? 'Move to out of scope' : '划入超出范围',
      oosSummary: (n: number) => (en ? `Out of scope (${n})` : `超出范围 · Out of scope（${n}）`),
      oosEmpty: en ? 'No out-of-scope items.' : '暂无超出范围条目。',
      decisionsPanelSummary: (n: number) => (en ? `Decisions so far (${n})` : `已决指针 · Decisions so far（${n}）`),
      openResearchBtn: en ? 'Open research report' : '打开调研报告',
      notifyGraduatedDispatched: (id: string) => (
        en
          ? `Graduated fog to research ticket ${id} and queued Fresh subagent`
          : `已将迷雾毕业为调研决策票 ${id}，并加入 Fresh 子代理队列`
      ),
      notifyGraduated: (id: string, title: string) => (
        en
          ? `Atomically graduated fog to Decision Ticket ${id} (${title})`
          : `已将迷雾原子毕业为决策票 ${id}（${title}）`
      ),
      notifyMovedOos: en ? 'Moved fog item to Out of Scope' : '已将该迷雾条目原子移入「超出范围」',
      notifyResearchOpened: (rel: string) => (en ? `Requested opening research report: ${rel}` : `已请求打开调研报告：${rel}`),
      notifyResearchPath: (path: string) => (en ? `Research report path: ${path}` : `调研报告路径：${path}`),
    },
    decision: {
      execAfk: en ? 'AFK subagent' : 'AFK 子代理',
      execFresh: en ? 'Fresh top-level session' : 'Fresh 顶层会话',
      dispatching: en ? 'Dispatching…' : '派发中…',
      dispatchBtn: en ? 'Dispatch Fresh subagent' : '派发 Fresh 子代理',
      claiming: en ? 'Claiming…' : '认领中…',
      claimFreshBtn: en ? 'Claim in Fresh session' : '认领并开 Fresh 会话',
      researchReportPrefix: en ? 'Research report: ' : '调研报告：',
      openReportBtn: en ? 'Open report' : '打开报告',
      notifyClaimed: (sessionId: string, ticketId: string) => (
        en
          ? `Claimed Decision Ticket ${ticketId} in Fresh session (${sessionId})`
          : `已在独立 Fresh 会话（${sessionId}）认领决策票 ${ticketId}`
      ),
      notifyDispatched: (title: string) => (
        en
          ? `Queued "${title}" for host Fresh subagent; report will auto-save and update the map`
          : `已将「${title}」加入宿主 Fresh 子代理队列，完成后会自动落盘报告并回填地图`
      ),
      notifyAuthorized: (summary: string) => (en ? `Saved with authorization: ${summary}` : `已按授权落盘：${summary}`),
      notifyUndone: en ? 'Undid domain model update' : '已一键撤回该次领域模型写入',
    },
  };
}

export function getSpecWorkflowCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const specStateLabels: Record<string, string> = {
    draft: en ? 'Draft' : '草稿 draft',
    locked: en ? 'Locked' : '已冻结 locked',
    completed: en ? 'Completed' : '已完成 completed',
    superseded: en ? 'Superseded' : '已取代 superseded',
  };
  const slicePatternLabels: Record<SlicePattern, string> = {
    vertical: en ? 'vertical · Vertical slice' : 'vertical · 垂直切片',
    expand: en ? 'expand · Expand compatibility' : 'expand · 扩展兼容',
    migrate: en ? 'migrate · Parallel migration' : 'migrate · 并行迁移',
    contract: en ? 'contract · Contract & clean' : 'contract · 收缩清理',
  };
  const sliceControlPatternLabels: Record<string, string> = {
    vertical: en ? 'vertical · Vertical slice' : 'vertical · 垂直切片',
    expand: en ? 'expand · Expand stage' : 'expand · 扩展阶段',
    migrate: en ? 'migrate · Migration batch' : 'migrate · 迁移批次',
    contract: en ? 'contract · Contract & clean' : 'contract · 收缩清理',
  };

  return {
    specStateLabels,
    slicePatternLabels,
    sliceControlPatternLabels,
    tickets: {
      overviewSlices: (resolved: number, total: number) => (en ? `Slices ${resolved}/${total}` : `切片 ${resolved}/${total}`),
      overviewFrontier: (n: number) => (en ? `Frontier ${n}` : `前沿 ${n}`),
      partialSpecBadge: en ? 'Partial Spec · Open items in Out of Scope' : '局部规格 · 未决项见 Out of Scope',
      seamPrefix: en ? 'Verification Seam: ' : '验证接缝：',
      completedCount: (resolved: number, total: number) => (en ? `Done ${resolved}/${total}` : `完成 ${resolved}/${total}`),
      hideQuizBtn: en ? 'Hide /to-tickets draft' : '收起 /to-tickets 草案',
      openQuizBtn: en ? '/to-tickets Split slices' : '/to-tickets 拆解切片',
      implementAllBtn: en ? '/implement-spec Run frame' : '/implement-spec 整框推进',
      notifyImplementAll: (title: string, frontierCount: number) => (
        en
          ? `Created /implement-spec launcher for Spec "${title}" (${frontierCount} frontier item(s))`
          : `已为规格「${title}」创建 /implement-spec 顺序推进入口（当前前沿 ${frontierCount} 项）`
      ),
      defaultSeamText: en
        ? 'Verify external behavior end-to-end at the highest public interface (host truth routes and 1440×900 desktop canvas).'
        : '围绕最高层公开接口（宿主真源路由与 1440×900 浏览器画布）端到端验收外部行为。',
      notifyLocked: (id: string) => (
        en
          ? `Verification Seam confirmed; Spec ${id} locked (draft → locked).`
          : `验证接缝已确认，规格 ${id} 已从 draft 冻结为 locked。`
      ),
      newSliceTitle: (idx: number) => (en ? `Execution slice ${idx}` : `执行切片 ${idx}`),
      newSliceDelivery: en ? 'End-to-end verifiable delivery' : '端到端可验证交付',
      notifyPreviewed: (count: number) => (
        en
          ? `Previewed ${count} slice draft(s) (zero disk writes); confirm below to commit.`
          : `已完成 ${count} 张切片草案预检（零写盘），请确认后点击拍板落盘。`
      ),
      notifyCommitted: (slices: number, edges: number, frontier: number) => (
        en
          ? `Committed ${slices} execution slice(s) and ${edges} blocking edge(s) in two phases (${frontier} frontier).`
          : `Quiz 拍板完成：两阶段原子落盘 ${slices} 张执行切片与 ${edges} 条阻塞边（前沿 ${frontier}）。`
      ),
      seamLockHeading: en
        ? 'Single pre-lock check · Highest Verification Seam'
        : '锁稿前唯一一轮确认 · 最高层验证接缝（Verification Seam）',
      seamLockHint: en
        ? '/to-spec never re-interviews requirements; confirm the highest public verification seam to lock the Spec and update the source map pointer.'
        : '/to-spec 不重新采访需求，只在锁稿前确认最高层公开验收边界。确认后规格立即冻结为 locked，并更新源地图指针。',
      seamFieldLabel: en ? 'Highest Verification Seam' : '最高层验证接缝',
      seamNotesLabel: en ? 'Additional verification boundary notes (optional)' : '补充验收边界说明（可选）',
      seamNotesPlaceholder: en
        ? 'e.g. What this seam catches and which internals it deliberately avoids'
        : '例如：该接缝能捕获什么、明确不测哪些内部细节',
      locking: en ? 'Locking…' : '锁稿中…',
      confirmLockBtn: en ? 'Confirm seam & lock Spec' : '确认验证接缝并冻结规格',
      quizHeading: en
        ? '/to-tickets · Numbered slice draft Quiz (zero disk writes before confirm)'
        : '/to-tickets · 内联编号切片草案 Quiz（拍板前绝不写盘）',
      collapse: en ? 'Hide' : '收起',
      planModeAria: en ? 'Slice split mode' : '切片切分模式',
      modeVertical: en ? 'Vertical slices (vertical)' : '常规垂直切片（vertical）',
      modeWideRefactor: en ? 'Wide refactor (expand → migrate → contract)' : '宽重构（expand → migrate → contract）',
      addSliceBtn: en ? '+ Add slice' : '+ 新增切片',
      topoLayer: (layer: number) => (en ? `Layer ${layer}` : `拓扑层 ${layer}`),
      slicePatternAria: (key: string) => (en ? `Slice ${key} pattern` : `切片 ${key} 切分模式`),
      deleteBtn: en ? 'Remove' : '删除',
      sliceTitleAria: (key: string) => (en ? `Slice ${key} title` : `切片 ${key} 标题`),
      sliceDeliveryAria: (key: string) => (en ? `Slice ${key} end-to-end delivery` : `切片 ${key} 端到端交付`),
      blockersLabel: en ? 'Blocked by:' : '前置阻塞：',
      validSummary: (sliceCount: number, layers: number, previewCount: number | null) => (
        en
          ? `Topology valid: ${sliceCount} execution slice(s) across ${layers} layer(s) (forces state: open, claimed_by: null, zero triage tags).${previewCount !== null ? ` Server preview passed (${previewCount} slice(s), zero disk writes).` : ''}`
          : `拓扑校验通过：共 ${sliceCount} 张执行切片，${layers} 个拓扑层（将强制写入 state: open、claimed_by: null，零接诊标签）。${previewCount !== null ? ` 已完成服务端零写盘预检（${previewCount} 张）。` : ''}`
      ),
      previewing: en ? 'Previewing…' : '预检中…',
      previewBtn: en ? 'Server preview (no write)' : '服务端预检（零写盘）',
      committing: en ? 'Committing…' : '两阶段落盘中…',
      commitBtn: en ? 'Confirm & commit two-phase' : '拍板确认并两阶段落盘',
    },
    handoff: {
      defaultSpecTitle: (title: string) => (en ? `${title} — Spec` : `${title} — 规格`),
      errBindWorkspace: en ? 'Bind and initialize a local workspace first.' : '请先绑定并初始化本地工作区。',
      protoExcerptTitle: en ? 'Prototype decision excerpt' : '原型决策摘录',
      notifyCreatedFromMap: (decisions: number, reports: number, specId: string) => (
        en
          ? `Ingested ${decisions} resolved ticket(s) and ${reports} research report(s) into draft Spec ${specId}. Confirm Verification Seam to lock.`
          : `已无损读取 ${decisions} 张已决票与 ${reports} 份调研报告，生成规格草稿 ${specId}。请在规格框内完成验证接缝锁稿。`
      ),
      mapHandoffHeading: en ? '/to-spec · Wayfinder Map to Spec (Fresh session)' : '/to-spec · 探索地图交接规格（Fresh 会话）',
      collapse: en ? 'Hide' : '收起',
      mapHandoffHint: en
        ? 'Reads all resolved Decision Tickets, linked research reports, and prototype excerpts losslessly; keeps the source map open with a Handed-off Spec pointer.'
        : '交接时将逐一通读全部已结案决策票全文、关联调研报告与原型片段；源探索地图保持打开并挂出「已交接规格」指针。',
      checkingMap: en ? 'Inspecting Wayfinder Map…' : '检查探索地图状态…',
      checkMapBtn: en ? 'Check open tickets & read full text' : '检查决策票收口并读取全文',
      blockedTitle: en ? 'Open decision tickets remain; Spec creation blocked by default' : '存在未关闭决策票，默认阻断生成规格',
      remainingFog: (count: number, texts: string) => (
        en ? `Remaining fog items (${count}): ${texts}` : `剩余迷雾区条目（${count}）：${texts}`
      ),
      partialConfirmText: (resolvedCount: number) => (
        en
          ? `I explicitly confirm creating a partial Spec from the ${resolvedCount} resolved ticket(s) and recording open items under Out of Scope`
          : `我明确确认：仅就已定子集（${resolvedCount} 张已决票）产出局部规格，并将上述未决项写入规格的 Out of Scope`
      ),
      readingSubset: en ? 'Reading resolved subset…' : '读取已定子集全文…',
      proceedPartialBtn: en ? 'Confirm & read resolved subset' : '确认放行并读取已定子集',
      ingestedDecisions: (n: number) => (en ? `Resolved tickets read: ${n}` : `已无损读取已决票全文：${n} 份`),
      ingestedReports: (n: number) => (en ? `Research reports: ${n}` : `调研报告全文：${n} 份`),
      ingestedPrototypes: (n: number) => (en ? `Prototype excerpts: ${n}` : `原型片段：${n} 条`),
      partialBadge: en ? 'Partial Spec (open items recorded in Out of Scope)' : '局部规格（未决项将写入 Out of Scope）',
      specTitleLabel: en ? 'Spec title' : '规格标题',
      protoFieldLabel: en ? 'Additional prototype decision excerpt (optional)' : '补充原型决策片段（可选）',
      protoPlaceholder: en
        ? 'Optional: summarize any side /prototype conclusion'
        : '若中途拉过 /prototype 旁路，可在此附精简原型结论',
      creatingDraft: en ? 'Writing draft Spec…' : '写入规格草稿…',
      createDraftBtn: en ? 'Create draft Spec (proceed to seam lock)' : '生成规格草稿（进入验证接缝锁稿）',
      sessionDefaultTitle: (cleaned: string) => (
        en
          ? (cleaned ? `${cleaned.slice(0, 32)} — Spec` : 'Single-session Spec')
          : (cleaned ? `${cleaned.slice(0, 32)} — 规格` : '单会话立题规格')
      ),
      sessionDecisionFallback: en ? 'Single-session scoping outcome' : '单会话立题结论',
      sessionProtoTitle: en ? 'Side prototype excerpt' : '旁路原型决策片段',
      notifyCreatedFromSession: (id: string) => (
        en
          ? `Created draft Spec ${id} directly from session; confirm Verification Seam in the Spec frame to lock.`
          : `已从单会话立题直连生成规格草稿 ${id}，请在规格区域框确认验证接缝后锁稿。`
      ),
      sessionTriggerBtn: en ? '/to-spec Lock Spec' : '/to-spec 冻结规格',
      sessionHeading: en ? '/to-spec · Single-session direct handoff' : '/to-spec · 单会话立题同窗直连',
      cancel: en ? 'Cancel' : '取消',
      sessionProtoLabel: en ? 'Prototype excerpt (if /prototype was used)' : '原型决策片段（如有 /prototype 旁路）',
      sessionProtoPlaceholder: en
        ? 'Optional: summary from Handoff Packet or prototype check'
        : '可选：填写便携交接包或原型验证结论摘要',
      creatingSessionDraft: en ? 'Creating…' : '生成中…',
      createSessionDraftBtn: en ? 'Create draft Spec with provenance edge' : '生成规格草稿并连出溯源边',
    },
    sliceControls: {
      executableFrontier: en ? 'Executable frontier' : '可执行前沿',
      blockedTitle: en ? 'Upstream slices are still open; clear blockers to run /implement' : '前置切片尚未结案，解除阻塞后即可启动 /implement',
      nonOpenTitle: (state: string) => (en ? `Slice state is currently ${state}` : `当前切片状态为 ${state}`),
      readyTitle: en ? 'Run /implement in a Fresh top-level session' : '在新开 Fresh 顶层会话中执行 /implement',
      notifyCreated: (id: string) => (en ? `Created Fresh /implement launcher for slice ${id}` : `已为切片 ${id} 创建 Fresh /implement 执行入口`),
    },
  };
}

export function getExecutionAndDeliveryCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const checkStatusLabels: Record<string, string> = {
    pass: en ? 'Pass' : '通过',
    fail: en ? 'Fail' : '失败',
    not_run: en ? 'Not run' : '未触发',
  };
  const conflictActionLabels: Record<ConflictResolutionAction, string> = {
    'top-level-session': en ? 'Resolve in top-level session' : '顶层会话消解',
    'external-editor-reverify': en ? 'Re-verify after external edit' : '外部修改后重验',
    rerun: en ? 'Clean & rerun' : '清理重跑',
  };
  const findingSeverityLabels: Record<string, string> = {
    blocking: en ? 'Blocking' : '阻塞',
    warning: en ? 'Warning' : '提醒',
    note: en ? 'Note' : '建议',
  };
  const viewKindLabels: Record<string, string> = {
    file_tree: en ? 'File tree' : '文件树',
    call_tree: en ? 'Call tree' : '调用树',
    component_tree: en ? 'Component tree' : '组件树',
    mermaid: 'Mermaid',
    diff: en ? 'Key diff' : '核心差异',
    pseudocode: en ? 'Key pseudocode' : '关键伪代码',
  };
  const pointerKindLabels: Record<string, string> = {
    evidence_record: en ? 'Frozen EvidenceRecord' : '冻结 EvidenceRecord',
    analysis_chart: 'analysis-chart/1',
    workspace_file: en ? 'Workspace file' : '工作区文件',
    external_url: en ? 'External read-only ref' : '外部只读引用',
  };

  return {
    checkStatusLabels,
    conflictActionLabels,
    findingSeverityLabels,
    viewKindLabels,
    pointerKindLabels,
    execution: {
      notifyStarted: (track: string, branch?: string | null) => (
        en
          ? `Started sequential /implement-spec frontier run (${track === 'git-worktree' ? `integration branch ${branch}` : 'non-Git sandbox cwd'})`
          : `已启动 /implement-spec 按前沿顺序执行（${track === 'git-worktree' ? `集成分支 ${branch}` : '非 Git 沙箱 cwd'}）`
      ),
      notifyCleaned: en ? 'Cleaned up temporary worktree/sandbox directory' : '已清理临时 worktree/沙箱目录',
      branchPrefix: en ? 'Branch: ' : '分支：',
      windowsAclHeading: en ? 'Windows isolation boundary (partial): ' : 'Windows 隔离边界（partial）：',
      trackLabel: en ? 'Isolation track: ' : '隔离轨：',
      trackAuto: en ? 'Auto-detect dual track' : '自动识别双轨',
      trackGit: 'Git Worktree',
      trackNonGit: en ? 'Non-Git sandbox cwd' : '非 Git 沙箱 cwd',
      runningSpec: en ? 'Running…' : '顺序执行中…',
      runSpecBtn: en ? 'Run /implement-spec frontier' : '运行 /implement-spec 前沿',
      cleanupBtn: en ? 'Clean temp dir' : '清理临时目录',
      statMerged: (n: number) => (en ? `Merged ${n}` : `已合入 ${n}`),
      statUserSkill: (n: number) => (en ? `Awaiting user skill ${n}` : `待人工触发技能 ${n}`),
      statFuse: (n: number) => (en ? `2-round fuse ${n}` : `2 轮熔断 ${n}`),
      statConflict: (n: number) => (en ? `Conflict paused ${n}` : `局部冲突暂停 ${n}`),
      statTakeover: (n: number) => (en ? `Takeover ${n}` : `顶层接管 ${n}`),
      notifySingleDispatched: (id: string) => (en ? `Dispatched single-ticket /implement for slice ${id}` : `切片 ${id} 已完成单票 /implement 调度`),
      notifyUserSkillTriggered: (skill: string) => (
        en
          ? `Triggered /${skill} in a Fresh top-level session on manual click`
          : `已按人工点击在顶层 Fresh 会话触发 /${skill}`
      ),
      notifyConflictResolved: (id: string, actionLabel: string) => (
        en ? `Applied conflict action on ${id}: ${actionLabel}` : `切片 ${id} 已执行冲突处理：${actionLabel}`
      ),
      notifyResumedFused: (id: string) => (en ? `Resumed slice ${id} in top-level verification` : `切片 ${id} 已重新进入顶层验证流程`),
      notifyRolledBack: (id: string, restored: number, removed: number) => (
        en
          ? `Rolled back slice ${id} from pre-merge snapshot (restored ${restored}, removed ${removed})`
          : `已从合入前备份回滚切片 ${id}（恢复 ${restored} 项，清理 ${removed} 项）`
      ),
      skillPolicyUserOnly: en ? 'User-only' : '仅人工触发',
      skillPolicyComposable: en ? 'Composable' : '可组合调用',
      sandboxCwdPill: en ? 'Sandbox cwd' : '沙箱 cwd',
      sliceBranchToggle: en ? 'Dedicated slice branch' : '单票独立分支',
      runningSlice: en ? 'Running…' : '执行中…',
      runSliceBtn: en ? 'Run /implement' : '执行 /implement',
      userOnlyGateTitle: (skill: string) => (en ? `Manual gate: awaiting /${skill}` : `人工门禁：等待手动触发 /${skill}`),
      userOnlyGateDescBefore: en ? 'This is a ' : '该技能属于 ',
      userOnlyGateDescAfter: en
        ? ' research action skill; sequential execution pauses here and never runs it silently.'
        : ' 科研专项技能，顺序执行到达此处时自动停住，不会静默运行。',
      startingSkill: en ? 'Starting…' : '启动中…',
      triggerSkillBtn: (skill: string) => (en ? `Manually run /${skill}` : `点击人工触发 /${skill}`),
      brake1Heading: en ? 'Brake 1 · Deterministic Guardrails' : '刹车 1 · 确定性门禁',
      fuseTitle: en ? 'Human intervention · Brake 1 hit 2-round fuse limit' : '待人工介入 · 刹车 1 已达 2 轮熔断上限',
      resumeBrake1Btn: en ? 'Re-run Brake 1 after manual fix' : '人工修复后重跑刹车 1',
      conflictDesc: en ? 'This slice is paused while remaining frontier slices wait. Conflicting files:' : '当前切片暂停，其余前沿切片等待。冲突清单：',
      takeoverTitle: en ? 'Switched to top-level interactive session for takeover' : '已切回顶层交互会话等待接管',
      resumeTakeoverBtn: en ? 'Confirm & continue top-level run' : '确认后继续顶层执行',
      rollbackBtn: en ? 'Roll back from pre-merge snapshot' : '从合入前快照回滚',
    },
    reviewDelivery: {
      axisPass: en ? 'Pass' : '通过',
      axisBlocked: en ? 'Blocked' : '存在阻塞',
      axisClean: en ? 'No blocking findings detected' : '未检出阻塞或异常项',
      standardsTitle: en ? 'Standards axis' : 'Standards 轴',
      standardsSubtitle: en ? 'Coding standards · Boundaries · Smells (fresh review)' : '代码规范 · 架构边界 · 坏味道（冷眼独立）',
      specTitle: en ? 'Spec axis' : 'Spec 轴',
      specSubtitle: en ? 'Locked Spec · Slice acceptance contract (fresh review)' : '冻结规格 · 切片验收契约（冷眼独立）',
      mergeDialogTitle: en ? 'Boundary Confirmation: merge integration branch into base' : '边界确认：合并集成分支至基础分支',
      mergeDialogBeforeSource: en ? 'This will merge integration branch ' : '此操作会将集成分支 ',
      mergeDialogBetween: en ? ' into base branch ' : ' 合并进基础分支 ',
      mergeDialogAfterBase: en
        ? ' and clean up temporary git worktrees and runtime directories.'
        : '，同时自动清理临时 git worktree 与运行目录。',
      mergeDoorLabel: en ? 'Door type: ' : '门类型：',
      mergeDoorOneWay: en ? 'One-way door (high rollback cost)' : '单向门（one-way · 回退成本高）',
      mergeDoorTwoWay: en ? 'Two-way door (reversible)' : '双向门（two-way · 可回退）',
      mergeBlastLabel: en ? 'Blast radius: ' : '影响半径：',
      mergeBlastFallback: en ? 'Confirm you have verified delivery evidence and blast radius.' : '请确认已完成交付证据与影响半径核查。',
      mergePrHint: en
        ? 'To use an external GitHub Pull Request instead, cancel and select "Keep integration branch & copy PR body".'
        : '如希望改走外部 GitHub Pull Request 审核，请点击取消并改选「保留集成分支并复制 PR 正文」。',
      mergeCancelBtn: en ? 'Cancel (keep base branch untouched)' : '取消（保留基础分支不变）',
      merging: en ? 'Merging & cleaning…' : '正在合并并清理…',
      mergeConfirmBtn: (base: string) => (en ? `Confirm merge into ${base}` : `确认合并至 ${base}`),
      toolbarHeading: en ? 'Brake 2 · Dual-axis review & Brake 3 sign-off' : '刹车 2 · 冷眼双轴复核与刹车 3 交付签收',
      paperReviewTooltip: en
        ? '/paper-review is a user-only read-only research skill requiring explicit opt-in'
        : '/paper-review 为 user-only 只读科研技能，需人工显式勾选',
      paperReviewToggle: en ? 'Opt in read-only /paper-review' : '显式启用只读 /paper-review',
      paperReviewOverlay: en ? 'Overlay read-only review' : '叠加只读审稿',
      paperReviewSwitch: en ? 'Switch read-only review' : '切换只读审稿',
      runningBrake2: en ? 'Reviewing…' : '复核中…',
      runBrake2Btn: en ? 'Run Brake 2 /code-review' : '运行刹车 2 /code-review',
      paperReviewBoxHeading: (mode: string) => (
        en
          ? `Read-only /paper-review (${mode === 'switch' ? 'switch mode' : 'overlay mode'} · draft untouched)`
          : `只读 /paper-review（${mode === 'switch' ? '切换模式' : '叠加模式'} · 未修改原稿）`
      ),
      paperReviewClean: en ? 'Read-only paper review found no actionable issues.' : '只读论文审稿未发现需处理的审稿问题。',
      brake2FusedTitle: en ? 'Human intervention · Brake 2 hit 2-round fuse limit' : '待人工介入 · 刹车 2 已达 2 轮熔断上限',
      resumeBrake2Btn: en ? 'Re-run Brake 2 after manual fix' : '人工修复后重跑刹车 2',
      mergeToBaseBtn: en ? 'Merge into base branch' : '合并至基础分支',
      keepBranchCopyPrBtn: en ? 'Keep integration branch & copy PR body' : '保留集成分支并复制 PR 正文',
      signoffNonGitBtn: en ? 'Sign off & clean runtime dir' : '签收结案并清理运行目录',
      earlyGateTitle: en ? 'High-risk slice paused early at Brake 3 (require_human_gate: true)' : '高风险切片提前停在刹车 3（require_human_gate: true）',
      earlyGateDesc: en
        ? 'This slice passed Brake 1 and paused early for human inspection per Frontmatter.'
        : '该切片已通过刹车 1，按 Frontmatter 声明提前交由人工检查并签收。',
      sliceRunningBrake2: en ? 'Reviewing…' : '双轴复核中…',
      sliceRunBrake2Btn: en ? 'Run Brake 2 /code-review' : '单票运行刹车 2 /code-review',
      drawerEmpty: en ? 'No delivery brief linked to this node yet.' : '当前节点尚未关联交付证据摘要。',
      notifyB2Fused: en ? 'Brake 2 auto-repair reached the 2-round fuse limit; awaiting human intervention' : '刹车 2 自动返修已达 2 轮熔断上限，停在「待人工介入」态',
      notifyB2Passed: en ? 'Brake 2 dual-axis review passed; generated delivery-brief/1' : '刹车 2 冷眼双轴复核通过，已自动生成 delivery-brief/1 交付证据摘要',
      notifyB2StillBlocked: en ? 'Brake 2 still has blocking findings' : '刹车 2 仍存在阻塞项',
      notifyB2ResumedPass: en ? 'Brake 2 rerun passed; ready for Brake 3 sign-off' : '刹车 2 重跑通过，已进入刹车 3 签收',
      notifyBriefPinned: (slug: string) => (en ? `Pinned delivery brief "${slug}" to canvas` : `已将交付证据摘要「${slug}」钉到画布工作档`),
      notifySignoffKeepPr: en ? 'Signed off, cleaned temp dir, and copied PR body (base branch untouched)' : '已签收结案、清理临时目录并复制 PR 正文（基础分支保持未改动）',
      notifySignoffMerged: (base: string) => (en ? `Merged into base branch ${base} with Boundary Confirmation and cleaned temp dir` : `已通过边界确认合并至基础分支 ${base}，并清理临时目录`),
      notifySignoffNonGit: en ? 'Completed Brake 3 sign-off and cleaned temporary run directory' : '已完成刹车 3 人类签收并清理临时运行目录',
      notifySliceB2Fused: en ? 'Single-slice Brake 2 hit 2-round fuse limit' : '单票刹车 2 触发 2 轮熔断',
      notifySliceB2Pass: en ? 'Single-slice Brake 2 passed; generated delivery brief' : '单票刹车 2 通过，已产出交付摘要',
    },
    brief: {
      uninitializedError: en ? 'Delivery brief not initialized' : '未初始化交付摘要',
      doorOneWay: en ? 'One-way door' : '单向门 one-way',
      doorTwoWay: en ? 'Two-way door' : '双向门 two-way',
      signedOff: en ? 'Signed off' : '已签收结案',
      pendingSignoff: en ? 'Brake 3 pending' : '刹车 3 待签收',
      targetKindSpec: en ? 'Spec' : '规格',
      targetKindSlice: en ? 'Slice' : '切片',
      brake1Meta: (status: string) => (en ? `· Brake 1 ${status}` : `· 刹车 1 ${status}`),
      brake2Meta: (status: string, rounds: number) => (en ? `· Brake 2 ${status} (${rounds}/2 rounds)` : `· 刹车 2 ${status}（${rounds}/2 轮）`),
      branchMeta: en ? '· Branch ' : '· 分支 ',
      copyPrBtn: en ? 'Copy PR body' : '复制 PR 正文',
      openDrawerBtn: en ? 'Read in drawer' : '抽屉精读',
      pinCanvasBtn: en ? 'Pin expanded to canvas' : '钉到画布展开',
      gradeSChip: (n: number) => (en ? `Grade S ${n}` : `S 级 ${n}`),
      gradeAChip: (n: number) => (en ? `Grade A ${n}` : `A 级 ${n}`),
      gradeSHeading: en ? 'Grade S before/after screenshots & live checks' : 'S 级前后截图 / 交互实测',
      gradeSMissing: en ? 'Grade S visual evidence: not attached (explicitly noted)' : 'S 级截图证据：未附带（已显式标注）',
      gradeAHeading: en ? 'Grade A deterministic tests & command output' : 'A 级确定性测试与脚本输出',
      researchComparisonHeading: en ? 'Research metrics & before/after figures' : '科研指标与前后图表对比',
      colMetric: en ? 'Metric' : '指标',
      colBefore: en ? 'Before' : '变更前',
      colAfter: en ? 'After' : '变更后',
      colDelta: en ? 'Delta' : '差值',
      pointerJumpTooltip: (ref: string) => (en ? `Read-only jump: ${ref}` : `只读跳转：${ref}`),
      frozenTag: en ? 'Frozen read-only' : '只读冻结',
      readOnlyTag: en ? 'Read-only' : '只读',
      blastRadiusPrefix: en ? 'Blast radius: ' : '影响半径：',
      rationalePrefix: en ? 'Rationale: ' : '判断依据：',
      rollbackPrefix: en ? 'Rollback plan: ' : '回退方案：',
      engConsumersPrefix: en ? 'Engineering consumers: ' : '工程消费方：',
      claimsPrefix: en ? 'Downstream paper claims: ' : '下游论文主张：',
      chartsPrefix: en ? 'Downstream charts: ' : '下游图表：',
      scriptsPrefix: en ? 'Analysis scripts: ' : '关联分析脚本：',
      listSep: en ? ', ' : '、',
      fallbackBanner: en
        ? 'delivery-brief/1 validation failed · fail-closed fallback to raw Markdown'
        : 'delivery-brief/1 校验未通过 · 已 fail-closed 降级展示原始 Markdown',
      notifyCopiedPr: en ? 'Copied Show-Me external PR body to clipboard' : '已复制 Show-Me 外部 PR 正文到剪贴板',
      notifyCopyPrFallback: en ? 'Clipboard unavailable; copy directly from the delivery brief body' : '未能写入系统剪贴板，请直接从交付摘要正文复制',
      notifyLocatedEvidence: (id: string) => (en ? `Located frozen EvidenceRecord node: ${id}` : `已定位冻结 EvidenceRecord 节点：${id}`),
      notifyEvidencePointer: (id: string) => (en ? `Frozen EvidenceRecord pointer: ${id}` : `冻结 EvidenceRecord 指针：${id}`),
      notifyLocatedChart: (label: string) => (en ? `Located read-only analysis-chart/1 node: ${label}` : `已定位只读 analysis-chart/1 节点：${label}`),
      notifyChartPointer: (ref: string, label: string) => (en ? `Read-only chart pointer ${ref} (${label})` : `只读图表指针 ${ref}（${label}）`),
      notifyOpenedFile: (rel: string) => (en ? `Opened read-only file pointer: ${rel}` : `已打开只读指针文件：${rel}`),
      notifyFileLocation: (rel: string) => (en ? `File located at: ${rel}` : `文件位于：${rel}`),
      notifyFilePointer: (ref: string) => (en ? `Read-only file pointer: ${ref}` : `只读文件指针：${ref}`),
      notifyGenericPointer: (ref: string) => (en ? `Read-only pointer: ${ref}` : `只读指针：${ref}`),
      overviewSignedOff: en ? 'Signed off' : '已签收',
      overviewPending: en ? 'Pending sign-off' : '待签收',
      canvasDragLabel: en ? 'Delivery Brief · Work tier' : '交付证据摘要 · 画布工作档',
    },
  };
}
