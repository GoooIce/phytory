import { Icon } from '../../canvas/icons.tsx';
import { isImeComposing } from '../../lib/a11y.ts';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import { useWorkspaceConventionsController } from '../../lib/settings-slices/workspace-conventions-slice.ts';
import { canWriteGraph, useWorkbench } from '../../store.ts';

export function WorkspaceConventionsSettingsCard({
  locale = 'zh',
  env,
}: {
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
}) {
  const isEn = locale === 'en';
  const projectId = useWorkbench((state) => state.projectId);
  const canvasBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const { snapshot, controller } = useWorkspaceConventionsController({ projectId, locale, env });

  return (
    <section className="wb-settings-card" data-settings-section="workspace-conventions">
      <div className="wb-settings-card-head">
        <h2>{isEn ? 'Workspace Conventions' : '工作区约定'}</h2>
        <button
          type="button"
          className="wb-toolbar-btn wb-settings-convention-refresh"
          data-settings-convention-refresh=""
          onClick={() => controller.refreshWorkspaces()}
        >
          <Icon name="refresh" />{isEn ? 'Refresh' : '刷新'}
        </button>
      </div>
      <p className="wb-settings-note">
        {isEn
          ? 'Shared criteria and output guidelines across canvases in the same local workspace. Injected as a snapshot on send and isolated from research evidence records.'
          : '按本地工作区跨画布共享的口径与输出规范；提交对话时快照注入上下文，与科研存证记录隔离。'}
      </p>

      {snapshot.workspaces.length === 0 ? (
        <div className="wb-settings-convention-empty" data-settings-convention-empty="">
          <p className="wb-settings-note">
            {isEn
              ? 'No local workspaces are registered yet. Create or select a local workspace to manage shared conventions here.'
              : '当前还没有已注册的本地工作区。建立或选择本地工作区后，可在此统一查看和修改跨画布共享的工作区约定。'}
          </p>
          <div className="wb-settings-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-settings-convention-create=""
              disabled={canvasBlocked}
              onClick={() => {
                const live = useWorkbench.getState();
                if (!canWriteGraph(live, 'graph-edit').ok) return;
                live.openWorkspaceInitPrompt({
                  mode: 'onboarding',
                  command: 'workspace-onboarding',
                  reason: isEn
                    ? 'Create a new local workspace folder or select an existing one, and optionally set it as default.'
                    : '新建一个本地工作区目录或选择已有本地目录，并可将其设为默认工作区。',
                });
              }}
            >
              {isEn ? '+ Create or select local workspace' : '+ 建立或选择本地工作区'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <label className="wb-settings-field">
            <span>{isEn ? 'Target workspace' : '目标工作区'}</span>
            <select
              value={snapshot.activeWorkspaceId}
              disabled={snapshot.busy}
              onChange={(event) => controller.selectWorkspace(event.currentTarget.value)}
              data-settings-convention-workspace-select=""
            >
              {snapshot.workspaces.map((ws) => (
                <option key={ws.workspaceId} value={ws.workspaceId}>
                  {ws.title || ws.workspaceId}
                  {ws.workspaceId === snapshot.boundWorkspaceId
                    ? (isEn ? ' (current canvas)' : '（当前画布已绑定）')
                    : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="wb-settings-field">
            <span>{isEn ? 'Shared criteria & output guidelines' : '共享口径与输出规范'}</span>
            <textarea
              className="wb-settings-convention-textarea"
              rows={5}
              value={snapshot.text}
              disabled={!snapshot.ready || snapshot.busy}
              placeholder={isEn
                ? 'Record shared data definitions, terminology, and output requirements for this workspace… (Enter to save, Shift+Enter for newline)'
                : '记录该工作区跨画布共享的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）'}
              data-settings-convention-textarea=""
              onChange={(event) => controller.updateText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter'
                  && !event.shiftKey
                  && !isImeComposing(event)
                ) {
                  event.preventDefault();
                  void controller.save();
                }
              }}
            />
          </label>
          <div className="wb-settings-convention-foot">
            <span className="wb-settings-convention-status" role="status" data-settings-convention-status="">
              {snapshot.version
                ? (isEn ? `Saved · v${snapshot.version}` : `已保存 · 第 ${snapshot.version} 版`)
                : (isEn ? 'Not saved yet' : '尚未保存约定')}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-settings-convention-save=""
              disabled={!snapshot.ready || snapshot.busy}
              onClick={() => { void controller.save(); }}
            >
              {snapshot.busy
                ? (isEn ? 'Saving…' : '保存中…')
                : (isEn ? 'Save conventions' : '保存约定')}
            </button>
          </div>
        </>
      )}

      {snapshot.error ? (
        <div className="wb-index-warning" role="alert" data-settings-convention-error="">
          {snapshot.error}
        </div>
      ) : null}
    </section>
  );
}
