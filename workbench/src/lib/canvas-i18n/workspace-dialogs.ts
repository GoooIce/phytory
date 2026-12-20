/**
 * Bilingual (`zh` / `en`) localization dictionary for workspace setup, convention,
 * and path relocation dialogs.
 */
import type { WorkbenchLocale } from "../settings.ts";

export function getWorkspaceDialogCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  return {
    relocate: {
      notifyRelocated: (path: string) => (en ? `Relocated Reference Source: @${path}` : `已重新定位引用资料：@${path}`),
      notifyRestored: (path: string) => (en ? `Original path is available again: @${path}` : `原路径已恢复可用：@${path}`),
      errorStillMissing: (path: string) => (
        en
          ? `Original path @${path} is still missing. Select a new location below.`
          : `原路径 @${path} 仍不存在，请从下方选择新位置。`
      ),
      errorVerifyFailed: en ? 'Could not verify path; please try again later.' : '未能完成路径校验，请稍后重试。',
      notifyReplaced: (name: string) => (en ? `Re-imported and replaced Reference Source: ${name}` : `已重新导入并替换引用资料：${name}`),
      currentPathLabel: en ? 'Original path: ' : '原路径：',
      checkingBtn: en ? 'Checking…' : '检查中…',
      recheckBtn: en ? 'Recheck original path' : '重新检查原路径',
      unboundHint: en
        ? 'This canvas is not bound to a local workspace yet. Bind a workspace before choosing a target file path.'
        : '当前画布尚未绑定本地工作区，请先绑定工作区后再选择目标文件路径。',
      bindReason: en
        ? 'Bind a local workspace to relocate Reference Source paths or sync imported copies.'
        : '绑定本地工作区后，可重新定位引用资料路径或同步导入副本。',
      bindWorkspaceBtn: en ? 'Bind local workspace' : '绑定本地工作区',
      searchLabel: en ? 'Search workspace files or enter a new relative path' : '搜索工作区文件或输入新相对路径',
      placeholderFolder: en ? 'e.g. experiments/run-02' : '例如：experiments/run-02',
      placeholderFile: en ? 'e.g. docs/updated-report.md' : '例如：docs/updated-report.md',
      searchingHint: en ? 'Searching workspace files…' : '正在搜索工作区文件…',
      resultsAriaLabel: en ? 'Matching workspace files' : '匹配的工作区文件',
      kindDirectory: en ? 'Dir' : '目录',
      kindFile: en ? 'File' : '文件',
      noMatchesHint: en
        ? 'No matching workspace files. Enter a relative path directly or try another keyword.'
        : '未匹配到工作区文件，可直接输入相对路径或换个关键词搜索。',
      savingBtn: en ? 'Validating & saving…' : '校验并保存中…',
      confirmBtn: en ? 'Confirm & relocate' : '确认并重新定位',
      replacingBtn: en ? 'Replacing…' : '替换中…',
      replaceFileBtn: en ? 'Re-import replacement file' : '重新导入替换文件',
      cancelBtn: en ? 'Cancel' : '取消',
      dialogTitle: en ? 'Relocate Reference Source path' : '重新定位引用资料路径',
      dialogCloseAria: en ? 'Close relocate dialog' : '关闭重新定位窗口',
      dialogCloseBtn: en ? 'Close' : '关闭',
      dialogDescBefore: en
        ? 'The original file may have moved, been renamed, or belong to another workspace. Picking a valid path restores the '
        : '原件可能已移动、重命名或位于其他工作区。重新选择有效路径后将立即恢复 ',
      dialogDescAfter: en
        ? ' reference and refreshes its file fingerprint.'
        : ' 引用并刷新文件指纹。',
    },
    convention: {
      title: (wsTitle: string) => (
        en ? `Workspace "${wsTitle}" Shared Conventions` : `工作区「${wsTitle}」共享约定`
      ),
      scopeDesc: en
        ? 'Shared across canvases · injected as a turn snapshot, isolated from scientific evidence'
        : '跨画布共享 · 提交对话时快照注入，与科研存证隔离',
      closeBtn: en ? 'Close' : '关闭',
      fieldLabel: en ? 'Research standards & output conventions' : '研究口径与输出规范',
      textareaAriaLabel: en ? 'Workspace shared convention content' : '工作区共享约定内容',
      placeholder: en
        ? 'Record data definitions, terminology rules, and output standards shared across this workspace… (Enter to save, Shift+Enter for newline)'
        : '记录该工作区跨画布共享的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）',
      draftSaveError: en
        ? 'Draft cannot be saved in this browser; save the convention before leaving.'
        : '草稿无法保存在本浏览器，请先保存约定再离开',
      statusSaved: (version: number) => (en ? `Saved · v${version}` : `已保存 · 第 ${version} 版`),
      statusUnsaved: en ? 'Not saved yet' : '尚未保存约定',
      cancelBtn: en ? 'Cancel' : '取消',
      savingBtn: en ? 'Saving…' : '保存中…',
      saveBtn: en ? 'Save conventions' : '保存约定',
    },
    phytoryConfirm: {
      title: en ? 'Initialize .phytory/ in this workspace?' : '在当前工作区初始化 .phytory/？',
      targetDirLabel: en ? 'Target directory: ' : '目标目录：',
      detailBefore: en
        ? 'This action will create '
        : '继续操作将在此目录创建 ',
      detailBetween: en
        ? ' and '
        : ' 与 ',
      detailAfter: en
        ? ' (keeping runtime files ignored by Git). Canceling only aborts this save/write action; chat and read-only browsing continue unaffected.'
        : '（运行时文件默认由 Git 忽略）。取消仅中止本次写入，不影响聊天与只读浏览。',
      cancelBtn: en ? 'Cancel' : '取消',
      confirmBtn: en ? 'Initialize & Continue' : '初始化并继续',
      busyBtn: en ? 'Initializing…' : '正在初始化…',
      actionLabels: {
        'work-item': en ? 'Write work item' : '写入工作项真源',
        promote: en ? 'Convert to work item' : '转为工作项',
        triage: en ? 'Create triage item' : '新建接诊单',
        'to-spec': en ? 'Create or lock Spec (/to-spec)' : '生成或冻结规格（/to-spec）',
        handoff: en ? 'Create handoff packet (/handoff)' : '生成便携交接包（/handoff）',
        'import-copy': en ? 'Import external file copy' : '导入工作区外资料副本',
        'source-excerpt': en ? 'Persist Source Excerpt' : '持久化资料摘录',
        'init-workspace': en ? 'Initialize workspace' : '初始化工作区',
      } as const,
      reasonForAction: (actionLabel: string) => (
        en
          ? `“${actionLabel}” persists files under .phytory/ in this local directory, which has not been initialized yet.`
          : `「${actionLabel}」需要向当前本地目录写入 .phytory/ 数据，该目录尚未初始化。`
      ),
    },
  };
}
