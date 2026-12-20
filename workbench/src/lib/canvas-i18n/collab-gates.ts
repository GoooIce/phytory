/**
 * Bilingual (`zh` / `en`) localization dictionary for collaboration panels,
 * Human Wizard, retro proposals, handoff, router, and paper-draft gates.
 */
import type { WorkbenchLocale } from "../settings.ts";
import type { RetroSeverity, RetroTargetKind } from "../../../../packages/workbench-protocols/src/phytory-retro-contract.mjs";

export function getCollabAndGatesCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const retroSeverityLabels: Record<RetroSeverity, string> = {
    critical: en ? 'Critical' : '严重',
    high: en ? 'High' : '高',
    medium: en ? 'Medium' : '中',
    low: en ? 'Low' : '低',
  };
  const retroTargetKindLabels: Record<RetroTargetKind, string> = {
    check: en ? 'Brake 1 Guardrail' : '刹车 1 确定性门禁',
    'check-entrypoint': en ? 'Check Entrypoint' : '检查入口',
    agents: 'AGENTS.md',
    'coding-standards': 'CODING_STANDARDS.md',
    glossary: en ? 'GLOSSARY.md' : 'GLOSSARY.md 术语表',
    wiki: en ? 'Workspace Wiki' : '工作区百科',
    skill: en ? 'Skill Doc' : '技能文档',
    'git-hook': en ? 'Local Git Hook' : '本地 Git Hook',
    'ci-config': en ? 'CI Config' : 'CI 配置',
  };
  const paperDraftGateLabels: Record<string, string> = {
    authoritative_evidence: en
      ? 'Authoritative evidence (frozen EvidenceRecord / paper-audits)'
      : '权威证据源（冻结 EvidenceRecord / paper-audits）',
    non_claims_table: en
      ? 'Non-Claims Table'
      : '非主张边界表（Non-Claims Table）',
    internal_draft_redline_header: en
      ? 'Internal draft redline header'
      : '内部草稿红线声明头',
    six_layer_academic_humanizer: en
      ? 'MIT 6-layer academic humanizer (.humanized.md)'
      : 'MIT 六层去 AI 腔（.humanized.md）',
  };

  return {
    wizard: {
      draftTitle: (workItemTitle?: string | null) => (
        en
          ? (workItemTitle ? `Human Wizard: ${workItemTitle}` : 'External Credentials & Environment Wizard')
          : (workItemTitle ? `人工向导：${workItemTitle}` : '外部平台凭证与环境接入向导')
      ),
      draftDescription: en
        ? 'One manual action per step; all secrets are written directly by the host and never enter model context or checkpoint state.'
        : '每步聚焦一项人工操作；所有敏感密钥经宿主直写，不进入模型上下文与断点状态。',
      stepConsoleTitle: en ? 'Issue a project-scoped token in the external console' : '在外部控制台签发项目专用密钥',
      stepConsoleDesc: en
        ? 'Open the external console to generate a least-privilege token (read-only or project-scoped).'
        : '打开外部平台控制台生成最小权限访问密钥（只读或项目受限范围）。',
      stepEnvTitle: en ? 'Write project API key to .env' : '写入项目 API 密钥到 .env',
      stepEnvDesc: en
        ? 'Write directly to workspace .env via host masked input (verifies .gitignore first in Git repos).'
        : '经宿主掩码框直接写入工作区 .env（Git 仓会先校验 .gitignore）。',
      stepVaultTitle: en ? 'Write host credential token' : '写入宿主本机凭据令牌',
      stepVaultDesc: en
        ? 'Write directly via host-only channel to the isolated dsh-home private credentials file (0o600 owner-only), never exposed to model context.'
        : '经宿主只写通道直接存入隔离 dsh-home 下的本机私有凭据文件（0o600 仅属主可读），不进入模型上下文。',
      stepParamTitle: en ? 'Enter non-sensitive environment tag' : '填写非敏感环境标识',
      stepParamDesc: en
        ? 'Record the target environment label (non-sensitive params are persisted for checkpoint resume).'
        : '记录当前环境标签（非敏感参数可保存在断点续跑状态中）。',
      stepParamLabel: en ? 'Target environment' : '目标环境',
      stepCutoverTitle: en ? 'Switch to production environment config' : '切换到正式环境配置',
      stepCutoverNote: en
        ? 'This switches the external write target and cannot be auto-rolled back. Confirm read-only connectivity checks have passed.'
        : '该操作会切换外部写入目标且不可自动回滚，请确认已完成只读连通性检查。',
      drawerAriaLabel: en ? 'Human Wizard drawer' : '人工向导抽屉',
      drawerTitle: en ? 'Human Wizard (/wizard)' : '人工向导（/wizard）',
      loadingDef: en ? 'Loading wizard definition…' : '加载向导定义…',
      emptySubtitle: en ? 'No wizard created yet' : '尚未创建向导',
      emptyHeading: en ? 'No human wizard exists yet' : '当前还没有人工向导',
      emptyBody: en
        ? 'Opening this drawer does not write template files to disk. Open an existing wizard below, or create one explicitly when ready.'
        : '打开此抽屉不会自动向磁盘写入示例模板文件。可从下方切换已有向导，或在需要时显式创建。',
      emptyBodyForWorkItem: (workItemId: string) => (
        en
          ? `No wizard is linked to ${workItemId} yet. Opening this drawer does not write template files to disk. Open an existing wizard below, or create one explicitly when ready.`
          : `工作项 ${workItemId} 尚未关联人工向导；打开此抽屉不会自动向磁盘写入示例模板文件。可切换已有向导，或按需显式创建。`
      ),
      createDefaultBtn: en ? 'Create credentials wizard' : '创建凭证接入向导',
      creatingBtn: en ? 'Creating…' : '创建中…',
      initActionLabel: en ? 'Create Human Wizard' : '创建人工向导',
      existingWizardsHeading: en ? 'Existing wizards (checkpoint resume)' : '已有向导（断点续跑）',
      notifyDefaultCreated: en
        ? 'Created credentials wizard (template.sh passed bash -n)'
        : '已创建凭证接入向导（template.sh 已通过 bash -n 校验）',
      closeBtn: en ? 'Close' : '关闭',
      loadingProbes: en ? 'Loading Human Wizard and probing local credential keys…' : '正在加载人工向导并实时探查本地凭证键…',
      zeroSecretBadge: en ? 'Zero-secret context · Host direct-write' : '密钥零经手 · 宿主直写',
      archivedScope: (path: string) => (en ? `Archived: ${path}` : `已归档：${path}`),
      runtimeScope: (slug: string) => (en ? `Runtime state: .phytory/runtime/wizards/${slug}/` : `临时运行态：.phytory/runtime/wizards/${slug}/`),
      bashCheckOk: en ? 'template.sh · bash -n passed' : 'template.sh · bash -n 通过',
      hideScriptBtn: en ? 'Hide template.sh' : '收起 template.sh',
      showScriptBtn: en ? 'View template.sh' : '查看 template.sh',
      copyScriptBtn: en ? 'Copy script' : '复制脚本',
      downloadScriptBtn: en ? 'Export .sh' : '导出 .sh',
      archivingBtn: en ? 'Archiving…' : '归档中…',
      archiveBtn: en ? 'Archive to scripts/ for reuse' : '长期复用并归档至 scripts/',
      switchSavedHeading: en ? 'Switch existing wizard (checkpoint resume)' : '切换已有向导（断点续跑）',
      statusAutoSkipped: en ? 'Probed & skipped' : '已探键跳过',
      statusDone: en ? 'Done' : '已完成',
      statusBoundary: en ? 'Boundary Confirmation' : '需边界确认',
      statusPending: en ? 'Pending' : '待完成',
      openExternalBtn: en ? 'Open external console ↗' : '一键打开外部控制台 ↗',
      secretKeyPrefix: en ? 'Key: ' : '键名：',
      secretTargetPrefix: en ? 'Direct target: ' : '直写目标：',
      probeSkipBefore: en ? 'Host live probe confirmed ' : '宿主实时探查确认 ',
      probeSkipSource: (source: string) => (en ? ` (source: ${source})` : `（来源：${source}）`),
      probeSkipAfter: en
        ? ' is already configured and auto-skipped on resume. Re-write below if you need to overwrite it.'
        : ' 已配置，续跑自动跳过。如需覆盖可在下方重新直写。',
      gitignoreBlockedTitle: (envFile: string) => (en ? `Blocked write to ${envFile}` : `已阻断写入 ${envFile}`),
      patchGitignoreBtn: en ? 'Patch .gitignore & retry' : '一键补全 .gitignore 后继续',
      secretPlaceholder: (key: string) => (
        en ? `Enter ${key} (masked, host direct-write only)` : `输入 ${key}（掩码显示，仅宿主直写）`
      ),
      writingSecretBtn: en ? 'Writing…' : '写入中…',
      writeSecretBtn: en ? 'Host direct-write' : '宿主直写',
      receiptBefore: en ? 'Redacted receipt: ' : '脱敏回执：',
      receiptMid: (dest: string, preview: string) => (
        en
          ? ` written directly to ${dest} (${preview}); plaintext never entered chat context or checkpoint state.`
          : ` 已直写至 ${dest}（${preview}），明文未进入对话上下文与断点状态。`
      ),
      saveParamBtn: en ? 'Save parameter' : '保存参数',
      boundaryConfirmTitle: en ? 'Boundary Confirmation (irreversible step)' : '边界确认（不可逆步骤）',
      boundaryConfirmFallback: en
        ? 'Please confirm you have verified the target environment. This action cannot be automatically undone.'
        : '请确认已核对目标环境，该操作不可自动撤销。',
      cancelBtn: en ? 'Cancel' : '取消',
      approveBoundaryBtn: en ? 'Confirm boundary & complete' : '确认边界并完成',
      triggerBoundaryBtn: en ? 'Run irreversible step (requires Boundary Confirmation)' : '执行此不可逆步骤（需边界确认）',
      markCompleteBtn: en ? 'Mark complete' : '标记已完成',
      executorPresetsHeading: en ? 'External executor quick presets' : '外部执行器快捷模板',
      notifyPresetReady: (exec: string) => (
        en ? `Generated ${exec} setup wizard (script passed bash -n)` : `已生成 ${exec} 接入向导（脚本已通过 bash -n 校验）`
      ),
      notifyEnterSecret: (key: string) => (en ? `Please enter a value for ${key}` : `请输入 ${key} 的值`),
      notifySecretWritten: (key: string, preview: string) => (
        en ? `Wrote ${key} directly via host (redacted receipt: ${preview})` : `已通过宿主直写 ${key}（脱敏回执：${preview}）`
      ),
      notifyGitignoreUnconfirmed: (envFile: string) => (
        en ? `Could not verify ${envFile} is ignored in .gitignore` : `未能确认 .gitignore 已忽略 ${envFile}`
      ),
      notifyGitignorePatched: (envFile: string) => (
        en ? `Added ${envFile} to .gitignore` : `已将 ${envFile} 补全到 .gitignore`
      ),
      notifyStepCompleted: en ? 'Step completed and zero-secret resume state updated' : '步骤已完成并更新无密文续跑状态',
      notifyArchived: (path: string) => (
        en ? `Archived reusable script to ${path} (passed bash -n)` : `已归档可复用脚本至 ${path}（已过 bash -n 校验）`
      ),
      notifyCopiedScript: en ? 'Copied bash -n validated template.sh script' : '已复制经 bash -n 校验的 template.sh 脚本',
      notifyDownloadedScript: (slug: string) => (en ? `Exported ${slug}.sh` : `已导出 ${slug}.sh`),
    },
    retro: {
      severityLabels: retroSeverityLabels,
      targetKindLabels: retroTargetKindLabels,
      statusApplied: en ? 'Applied atomically' : '已原子回写',
      statusBoundary: en ? 'Needs Boundary Confirmation' : '需边界确认',
      statusPending: en ? 'Pending selection' : '待勾选',
      notifySelectFirst: en ? 'Select at least 1 retro proposal before applying.' : '请先勾选至少 1 条复盘改进项再执行回写。',
      notifyAppliedAll: (n: number) => (
        en
          ? `Applied ${n} retro proposal(s) atomically; unchecked items remain untouched.`
          : `已原子回写 ${n} 条复盘改进项；未勾选条目保持未改动。`
      ),
      notifyAppliedPartial: (applied: number, blocked: number) => (
        en
          ? `Applied ${applied} proposal(s); ${blocked} more require extra confirmation before writing.`
          : `已回写 ${applied} 条提案，另有 ${blocked} 条需补充确认后才能写入。`
      ),
      notifyBlocked: (err: string) => (en ? `Write skipped: ${err}` : `未执行写入：${err}`),
      notifyApplyFailed: en ? 'Failed to apply retro proposals' : '复盘改进项回写失败',
      notifyBrake1Failed: en ? 'Brake 1 read-only sandbox verification failed' : '刹车 1 只读沙箱校验失败',
      overviewSummary: (total: number, applied: number) => (
        en ? `${total} proposal(s) · ${applied} applied` : `${total} 条提案 · 已回写 ${applied}`
      ),
      badgeFresh: en ? 'Fresh read-only retro' : 'Fresh 只读复盘',
      badgeRedacted: (n: number) => (en ? `${n} redacted` : `日志脱敏 ${n} 处`),
      badgeGitRepo: en ? 'Git repo' : 'Git 仓库',
      badgeNonGit: en ? 'Non-Git dir' : '非 Git 目录',
      artifactPathPrefix: en ? 'Saved: ' : '落盘：',
      policyBeforeChecks: en
        ? 'Atomic writes run only on explicitly checked proposals; mechanical checks default to '
        : '仅对逐条勾选批准的提案执行原子回写；机械性检查优先落盘 ',
      policyBetween: en
        ? ' and run inside Brake 1 read-only sandbox, never silently editing '
        : ' 并接入刹车 1 只读沙箱，绝不静默改写 ',
      policyAfterHooks: en ? ' or global config.' : ' 或全局配置。',
      emptyState: en ? 'This read-only retrospective found no new proposals to persist.' : '本次只读复盘未发现待沉淀的新提案。',
      hideDiffBtn: en ? 'Hide diff' : '收起 diff',
      showDiffBtn: (added: number, removed: number) => (
        en ? `View diff (+${added}/-${removed})` : `查看 diff (+${added}/-${removed})`
      ),
      secondaryConfirmBefore: en
        ? 'Secondary explicit confirmation: allow editing '
        : '二次显式确认：允许修改当前 Git 仓库的 ',
      secondaryConfirmAfter: en ? ' in this Git repo (never modifies global config)' : '（不改动全局配置）',
      nonGitHookBlocked: en
        ? 'Writing local Git hooks or CI configs is blocked in non-Git workspaces.'
        : '非 Git 仓库禁止写入本地 Git Hook 或 CI 配置。',
      glossaryAuthLabel: en ? 'Explicitly authorize revising existing glossary term definition' : '明确授权修订既有术语定义',
      applyingBtn: en ? 'Applying atomically…' : '原子回写中…',
      applyBtn: (checked: number, total: number) => (
        en ? `Apply checked proposals only (${checked}/${total})` : `仅回写已勾选提案（${checked}/${total}）`
      ),
      verifyingBrake1Btn: en ? 'Verifying in sandbox…' : '沙箱校验中…',
      verifyBrake1Btn: en ? 'Dry-run checks in Brake 1 read-only sandbox' : '在刹车 1 只读沙箱试跑门禁',
    },
    handoff: {
      storageArtifact: en ? 'Archived · .phytory/artifacts/handoffs/' : '已归档 · .phytory/artifacts/handoffs/',
      storageRuntime: en ? 'Runtime temp · .phytory/runtime/handoffs/' : '运行态暂存 · .phytory/runtime/handoffs/',
      storageTmpdir: en ? 'Temp dir · $TMPDIR' : '临时目录 · $TMPDIR',
      notifyArchived: (path: string) => (en ? `Archived Handoff Packet to ${path}` : `已归档交接包到 ${path}`),
      notifyArchiveFailed: en ? 'Failed to archive Handoff Packet' : '归档交接包失败',
      notifyContinued: (sessionId: string) => (
        en
          ? `Launched Fresh top-level session (${sessionId}) linked back with a provenance edge.`
          : `已拉起 Fresh 顶层会话（${sessionId}），并用溯源引用边连回原节点。`
      ),
      notifyContinueFailed: en ? 'Failed to launch Fresh session' : '拉起 Fresh 会话失败',
      notifyExported: (path: string) => (en ? `Exported redacted Handoff Packet to ${path}` : `已导出脱敏交接包到 ${path}`),
      notifyExportFailed: en ? 'Failed to export Handoff Packet' : '导出交接包失败',
      notifyCopied: en ? 'Copied redacted Handoff Packet Markdown.' : '已复制脱敏后的交接包 Markdown。',
      notifyCopyFallback: en ? 'Clipboard unavailable; export to $TMPDIR directly instead.' : '剪贴板暂不可用，可直接导出到 $TMPDIR 使用。',
      panelAriaLabel: en ? 'Handoff Packet' : '便携交接包',
      panelTitle: en ? 'Handoff Packet (/handoff)' : '便携交接包（/handoff）',
      redactedCount: (n: number) => (en ? `${n} redacted` : `已脱敏 ${n} 处`),
      collapseBtn: en ? 'Collapse' : '收起',
      fileLabel: en ? 'File: ' : '文件：',
      exportPathLabel: en ? 'Export path: ' : '导出路径：',
      pointersLabel: en ? 'Context pointers: ' : '上下文指针：',
      suggestedSkillsLabel: en ? 'Suggested skills: ' : 'Suggested skills：',
      continuingBtn: en ? 'Launching…' : '拉起中…',
      continueBtn: en ? 'Launch Fresh session in app' : '应用内拉起 Fresh 会话续跑',
      exportingBtn: en ? 'Exporting…' : '导出中…',
      exportBtn: en ? 'Export $TMPDIR' : '导出 $TMPDIR',
      copyMarkdownBtn: en ? 'Copy Markdown' : '复制 Markdown',
      archivingBtn: en ? 'Archiving…' : '归档中…',
      archiveBtn: en ? 'Archive to artifacts/handoffs/' : '归档到 artifacts/handoffs/',
    },
    waitWhat: {
      notifyFailed: en ? 'Plain-language explanation request failed' : '白话解释请求失败',
      ariaLabel: en ? 'Inline plain-language explanation' : '原地白话解释',
      title: en ? 'Plain Explanation (/wait-what)' : '白话解释（/wait-what）',
      zeroSideEffectPill: en ? 'Zero nodes · Zero disk writes' : '不建节点 · 不写盘',
      glossaryPill: en ? 'Aligned with GLOSSARY.md' : '对齐 GLOSSARY.md',
      collapseBtn: en ? 'Collapse' : '收起',
      placeholder: en ? 'Ask about another term (inline explanation, zero disk writes)…' : '再点一个想听懂的词（原地解释，不写盘）…',
      busyBtn: en ? 'Explaining…' : '解释中…',
      submitBtn: en ? 'Explain' : '解释',
    },
    router: {
      contextPointersPrefix: en ? '\n\nContext pointers: ' : '\n\n上下文指针：',
      contextPointersSep: en ? '; ' : '；',
      contextPointersHeading: en ? '## Context Pointers' : '## 上下文指针',
      needBindWorkspaceReason: en
        ? 'Bind a local workspace directory before creating or opening local work items.'
        : '创建或打开本地工作项需要先绑定本地工作区目录。',
      needInitWorkspaceReason: en
        ? 'This workspace has not initialized .phytory/ truth storage yet. Initialize it first.'
        : '当前工作区尚未初始化 .phytory/ 真源目录，请先完成初始化。',
      notifyLocatedWorkItem: (id: string) => (
        en
          ? `Located Work-Item Projection node ${id} and connected a provenance edge.`
          : `已定位工作项投影节点 ${id} 并连出溯源引用边。`
      ),
      notifyCreatedWorkItem: (title: string) => (
        en
          ? `Created work item "${title}" with a non-blocking provenance edge.`
          : `已创建工作项「${title}」并连出非阻塞溯源引用边。`
      ),
      notifySpawnedThought: (skill: string) => (
        en
          ? `Spawned prefilled Thought Node to the right (/${skill}).`
          : `已在右侧派生预填思维节点（/${skill}）。`
      ),
      ariaLabel: en ? 'Phytory Skill router action card' : '禾络技能路由动作卡',
      title: en ? '/ask-phytory Direct Entries' : '/ask-phytory 直达入口',
      entryCount: (n: number) => (en ? `${n} recommended` : `${n} 个推荐方向`),
      roleMethodology: en ? 'Methodology' : '方法论编排',
      roleResearchAction: en ? 'Research Action' : '科研专项',
      busyBtn: en ? 'Working…' : '处理中…',
      disambiguationPrefix: (a: string, b: string) => (
        en ? `Compare /${a} vs /${b}: ` : `辨析 /${a} 与 /${b}：`
      ),
    },
    phaseBoundary: {
      notifyFreshOpened: en
        ? 'Opened a Fresh blank session node (/clear) carrying only essential conclusion pointers.'
        : '已新开空白 Fresh 会话节点（/clear），只保留必要结论指针。',
      handoffTitle: (q: string) => (en ? `Phase Boundary Handoff: ${q}` : `阶段边界交接：${q}`),
      handoffFallbackQuestion: en ? 'Current session' : '当前会话',
      handoffFallbackSummary: en ? 'Phase wrapped up; ready to continue in a fresh window' : '阶段已收口，准备换窗续跑',
      handoffCurrentState: en ? 'Phase boundary reached' : '阶段边界已收口',
      handoffNextStep: en ? 'Continue the next phase in a clean Fresh window' : '在干净的 Fresh 窗口继续下一阶段',
      handoffSourcePointer: en ? 'Source node' : '来源节点',
      handoffWikiPointer: en ? 'Workspace Wiki index' : '工作区百科索引',
      handoffSkillReason: en ? 'Route directly to the next phase entry' : '按下一阶段目标路由直达入口',
      notifyHandoffCreated: (path: string) => (
        en
          ? `Created redacted Handoff Packet (${path}). Launch a Fresh top-level session or export.`
          : `已生成脱敏交接包（${path}），可一键拉起 Fresh 顶层会话或导出。`
      ),
      handoffDraftText: en
        ? '/handoff Generate a Handoff Packet and continue in a Fresh top-level session'
        : '/handoff 生成便携交接包并准备 Fresh 顶层会话续跑',
      notifyHandoffDraftPrefilled: en ? 'Prefilled /handoff draft.' : '已预填 /handoff 交接草稿。',
      subagentPrompt: (nodeId: string) => (
        en
          ? `Run an independent read-only verification and synthesis based on phase findings from node ${nodeId}.`
          : `基于节点 ${nodeId} 的阶段结论执行独立只读核查与资料整理。`
      ),
      notifySubagentDispatched: (jobId: string, status: string) => (
        en
          ? `Queued subagent job ${jobId} in host runner (status: ${status}).`
          : `已将子代理任务 ${jobId} 送入宿主排队器（状态：${status}）。`
      ),
      notifySubagentUnavailable: en
        ? 'Subagent queue unavailable; use a Fresh session to continue instead.'
        : '子代理排队器暂不可用，可改用 Fresh 会话推进。',
      notifyCompactPrefilled: en
        ? 'Prefilled manual /compact (auto-compaction is never triggered mid-phase).'
        : '已预填手动 /compact（阶段中途绝不自动压缩）。',
      ariaLabel: en ? 'Phase Boundary context guidance' : '阶段边界上下文引导',
      heading: en ? 'Phase Boundary Guidance' : '阶段边界引导',
      hintOver: en
        ? 'Context is over the Smart Zone; never truncated or auto-compacted. Switch to "Output Citation" or use /handoff.'
        : '上下文已超区，不会静默切断或自动压缩；建议切至「输出引用」或 /handoff 交接',
      hintWarn: en
        ? 'Approaching the Smart Zone threshold; start a Fresh session or switch to "Output Citation" for the next phase.'
        : '上下文接近预警线，建议新开 Fresh 会话或切至「输出引用」衔接下一阶段',
      hintNormal: en
        ? 'Phase complete. Choose how to carry context into the next phase by priority.'
        : '阶段已收口，可按优先级选择下一阶段上下文方式',
      collapseBtn: en ? 'Collapse' : '收起',
      optionsGroupAriaLabel: en ? 'Phase Boundary 5-option selector' : '阶段边界五选一',
      outputCitationTitle: en
        ? 'Start an output-only follow-up carrying only the final output and artifact pointers, isolating long upstream history'
        : '新建仅引输出草稿，只带入当前节点最终输出与产物指针，隔离上游长会话',
      notifyOutputCitation: en
        ? 'Opened an "Output Citation" follow-up draft isolating upstream session history.'
        : '已新开「仅引输出」追问草稿，隔离上游长会话历史。',
      outputCitationBtn: en ? 'Output Citation' : '输出引用',
    },
    paperDraftGate: {
      gateLabels: paperDraftGateLabels,
      missingEvidenceTitle: en
        ? '/paper-draft Academic Gate: missing authoritative evidence'
        : '/paper-draft 学术门禁：缺少权威证据源',
      missingEvidenceReason: en
        ? 'Missing authoritative evidence: before drafting claim-sensitive sections with /paper-draft, link at least 1 validated frozen EvidenceRecord or research/paper-audits/<slug>.md.'
        : '缺少权威证据源：/paper-draft 起草主张敏感章节前，必须至少连线 1 份已校验冻结 EvidenceRecord 或 research/paper-audits/<slug>.md。',
    },
    domainReceipts: {
      notifyNoWorkspace: en ? 'No local workspace bound; cannot open file' : '未绑定本地工作区，无法打开文件',
      notifyOpenedFile: (path: string) => (en ? `Requested opening file: ${path}` : `已请求打开文件：${path}`),
      notifyOpenExternally: (path: string) => (en ? `Open in external editor: ${path}` : `请在外部编辑器打开：${path}`),
      conflictBadge: en ? 'Conflict hard-blocked' : '冲突已硬拦截',
      conflictTitleSupersede: en
        ? 'Proposal conflicts with an accepted ADR; write blocked'
        : '提案与现行 ADR 冲突，已阻止写盘',
      conflictTitleRevision: en
        ? 'Proposal modifies an existing glossary term; write blocked'
        : '提案修改既有术语定义，已阻止写盘',
      conflictExistingTerm: (term: string, def: string) => (
        en ? ` — existing term "${term}": ${def}` : ` — 已有术语「${term}」：${def}`
      ),
      conflictExistingAdr: (title: string, status: string) => (
        en ? ` — active ADR "${title}" (${status})` : ` — 现行 ADR「${title}」（${status}）`
      ),
      authorizingBtn: en ? 'Authorizing & writing…' : '授权落盘中…',
      authorizeSupersedeBtn: en
        ? 'Explicitly authorize new superseding ADR (marks old ADR superseded)'
        : '明确授权新建取代 ADR（同步标旧 ADR 为 superseded）',
      authorizeRevisionBtn: en
        ? 'Explicitly authorize revising existing term & write'
        : '明确授权修订已有术语并落盘',
      dismissConflictBtn: en ? 'Do not write' : '暂不写入',
      pillUndone: en ? 'Undone' : '已撤回',
      pillAdr: en ? 'ADR written' : 'ADR 已落盘',
      pillGlossary: en ? 'Glossary updated' : '术语表已更新',
      hideDiffBtn: en ? 'Hide diff' : '收起 diff',
      showDiffBtn: en ? 'View diff' : '查看 diff',
      undoingBtn: en ? 'Undoing…' : '撤回中…',
      undoBtn: en ? 'Undo' : '一键撤回',
      openFileBtn: en ? 'Open file' : '打开文件',
      secondaryUpdatedPrefix: en ? ' · also updated ' : ' · 同步更新 ',
      diffCounts: (added: number, removed: number) => (en ? ` (+${added} / -${removed})` : `（+${added} / -${removed}）`),
    },
    inlineQa: {
      roundHeading: (idx: number) => (en ? `Round ${idx} inline Q&A` : `第 ${idx} 轮内联问答`),
      adoptingBtn: en ? 'Applying…' : '采纳中…',
      adoptRecommendedBtn: en ? 'Adopt recommended for this round' : '按推荐采纳本轮',
      recommendedPrefix: en ? 'Recommended: ' : '推荐：',
      listSep: en ? ', ' : '、',
      proposedGlossary: (term: string) => (en ? `Proposed term: ${term}` : `拟沉淀术语：${term}`),
      proposedAdr: (title: string) => (en ? `Proposed ADR: ${title}` : `拟记录 ADR：${title}`),
      recommendedTag: en ? 'Recommended' : '推荐',
      customLabel: en ? 'Additional notes (optional)' : '自由补充（可选）',
      customPlaceholder: en
        ? 'Optional constraints, exact numbers, or alternative approach…'
        : '可补充限制条件、具体数值或替代方案…',
      cancelRoundBtn: en ? 'Cancel round' : '取消本轮',
      submittingBtn: en ? 'Submitting…' : '提交中…',
      submitRoundBtn: en ? 'Submit answers' : '提交本轮回复',
      ariaLabel: en ? 'Multi-turn structured Q&A' : '多轮结构化问答',
      decidedStripHeading: (count: number) => (en ? `Decided points (${count} round${count === 1 ? '' : 's'})` : `已决要点（${count} 轮）`),
      openDrawerBtn: en ? 'Read in right drawer' : '右侧抽屉精读',
      drawerEmpty: en ? 'No multi-turn Q&A records for this node yet.' : '当前节点暂无多轮问答记录。',
      drawerRoundTitle: (idx: number) => (en ? `Round ${idx}` : `第 ${idx} 轮`),
      statusRecorded: en ? 'Recorded' : '已记录',
      statusCancelled: en ? 'Cancelled' : '已取消',
      statusOpen: en ? 'Awaiting reply' : '待回答',
      drawerRecPrefix: en ? 'Recommended: ' : '推荐项：',
      drawerRecRationale: (r: string) => (en ? ` (${r})` : `（${r}）`),
      drawerAnswerPrefix: en ? 'Decision: ' : '已选结论：',
      drawerCustomPrefix: (text: string) => (en ? `Note: ${text}` : `补充：${text}`),
      drawerAnswerSep: en ? '; ' : '；',
      drawerSkipped: en ? 'Skipped' : '跳过此题',
      drawerUnanswered: en ? 'Not answered yet' : '尚未作答',
    },
  };
}
