import { useState } from 'react';
import { Icon } from '../../canvas/icons.tsx';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../../lib/model.ts';
import { ROLE_TEMPLATES } from '../../lib/roles.ts';
import type { AgentRoleChoice, WorkbenchLocale } from '../../lib/settings.ts';
import {
  copyCanvasReadOnlyLink,
  copyCanvasShareSummary,
  countEvidenceNodes,
  exportCanvasWithSensitivePathGuard,
  resolveCanvasBackupLabel,
  type CanvasExportConfirmOptions,
} from '../../lib/settings-slices/canvas-backup-slice.ts';
import { useRoleLibraryController } from '../../lib/settings-slices/role-library-slice.ts';

export function RolesSettingsSection({
  agentRole,
  onSetAgentRole,
  focused,
  env,
}: {
  agentRole: AgentRoleChoice | null;
  onSetAgentRole: (role: AgentRoleChoice | null) => void;
  focused: boolean;
  env?: HostEnvironmentPort;
}) {
  const { snapshot, controller } = useRoleLibraryController(env);
  const [newRole, setNewRole] = useState({ id: '', name: '', prompt: '' });

  const handleAddCustomRole = () => {
    const res = controller.addCustomRole(newRole);
    if (!res.ok || !res.role) return;
    onSetAgentRole(res.role);
    setNewRole({ id: '', name: '', prompt: '' });
  };

  return (
    <section
      className="wb-settings-card"
      data-settings-section="roles"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <h2>角色</h2>
      <label className="wb-settings-field">
        <span>下一次对话的角色</span>
        <select
          value={agentRole?.id ?? ''}
          onChange={(event) => {
            const role = snapshot.roles.find((entry) => entry.id === event.target.value);
            onSetAgentRole(role === undefined ? null : { id: role.id, name: role.name, prompt: role.prompt });
          }}
          data-role-select=""
        >
          <option value="">无角色</option>
          {snapshot.roles.map((role) => (
            <option key={role.id} value={role.id}>{role.name}{role.builtin ? '' : '（自定义）'}</option>
          ))}
        </select>
      </label>
      <p className="wb-settings-note">{snapshot.roles.length} 个可选角色；选择后将作为附加视角提示应用于下一次对话，不写入研究存证。</p>
      {agentRole ? <pre className="wb-settings-prompt" data-role-prompt="" tabIndex={0}>{agentRole.prompt}</pre> : null}
      <details className="wb-role-editor" data-role-editor="">
        <summary>管理角色库</summary>
        <div className="wb-role-form">
          <label className="wb-settings-field">
            <span>角色 ID</span>
            <input value={newRole.id} onChange={(event) => setNewRole({ ...newRole, id: event.target.value })} placeholder="lab-pi" data-role-new-id="" />
          </label>
          <label className="wb-settings-field">
            <span>名称</span>
            <input value={newRole.name} onChange={(event) => setNewRole({ ...newRole, name: event.target.value })} placeholder="实验室 PI" data-role-new-name="" />
          </label>
          <label className="wb-settings-field">
            <span>Prompt</span>
            <textarea value={newRole.prompt} onChange={(event) => setNewRole({ ...newRole, prompt: event.target.value })} rows={3} data-role-new-prompt="" />
          </label>
          <button type="button" className="wb-toolbar-btn" onClick={handleAddCustomRole} data-role-add="">添加并选用</button>
        </div>
        <div className="wb-role-lib">
          <span className="wb-settings-note">内置角色</span>
          {ROLE_TEMPLATES.map((role) => (
            <label key={role.id} className="wb-role-check">
              <input
                type="checkbox"
                checked={!snapshot.roleLib.hidden.includes(role.id)}
                onChange={(event) => {
                  const res = controller.toggleBuiltin(role.id, event.target.checked, agentRole?.id);
                  if (res.clearActiveRole) onSetAgentRole(null);
                }}
                data-role-toggle={role.id}
              />
              {role.nameZh}
            </label>
          ))}
          <span className="wb-settings-note">自定义角色</span>
          {snapshot.roleLib.custom.length === 0 ? <span className="wb-settings-note">还没有自定义角色。</span> : snapshot.roleLib.custom.map((role) => (
            <span key={role.id} className="wb-role-custom">
              {role.name}
              <button
                type="button"
                className="wb-link-btn"
                onClick={() => {
                  const res = controller.deleteCustom(role.id, agentRole?.id);
                  if (res.clearActiveRole) onSetAgentRole(null);
                }}
                data-role-delete={role.id}
              >
                删除
              </button>
            </span>
          ))}
        </div>
        {snapshot.status ? <div className="wb-index-note" data-role-status="">{snapshot.status}</div> : null}
      </details>
    </section>
  );
}

export function CanvasBackupSettingsSection({
  source,
  projectId,
  projectName,
  tutorialActive,
  nodes,
  edges,
  locale = 'zh',
  focused,
  onNotify,
  onRequestConfirm,
  env,
}: {
  source: string | null;
  projectId: string | null;
  projectName: string | null;
  tutorialActive: boolean;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  locale?: WorkbenchLocale;
  focused: boolean;
  onNotify: (kind: 'success' | 'error' | 'info', message: string) => void;
  onRequestConfirm?: (options: CanvasExportConfirmOptions) => Promise<boolean>;
  env?: HostEnvironmentPort;
}) {
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const evidence = countEvidenceNodes(nodes);
  const backupContext = { source, projectId, projectName, tutorialActive, nodes, edges };

  return (
    <section
      className="wb-settings-card"
      data-settings-section="data"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <h2>备份与分享</h2>
      <p className="wb-settings-note">
        当前：{resolveCanvasBackupLabel(backupContext, '未命名画布')} · {nodes.length} 节点 · {edges.length} 边 · {evidence} 条主证据
      </p>
      <div className="wb-settings-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void exportCanvasWithSensitivePathGuard({
              format: 'json',
              context: backupContext,
              locale,
              env,
              requestConfirm: onRequestConfirm,
            }).then((res) => {
              setShareStatus(res.statusMessage);
              onNotify(res.toast.kind, res.toast.message);
            });
          }}
          data-export-snapshot=""
        >
          <Icon name="file" />导出画布 JSON
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void exportCanvasWithSensitivePathGuard({
              format: 'html',
              context: backupContext,
              locale,
              env,
              requestConfirm: onRequestConfirm,
            }).then((res) => {
              setShareStatus(res.statusMessage);
              onNotify(res.toast.kind, res.toast.message);
            });
          }}
          data-export-html=""
        >
          <Icon name="book" />导出画布 HTML
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void copyCanvasShareSummary(backupContext, env).then((res) => setShareStatus(res.statusMessage));
          }}
          data-share-summary=""
        >
          <Icon name="copy-clipboard" />复制分享摘要
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void copyCanvasReadOnlyLink({ nodes, edges }, env).then((res) => {
              setShareStatus(res.statusMessage);
              onNotify(res.toast.kind, res.toast.message);
            });
          }}
          data-share-link=""
        >
          <Icon name="link" />复制只读链接
        </button>
      </div>
      {shareStatus ? <div className="wb-index-note" data-share-status="">{shareStatus}</div> : null}
      <p className="wb-settings-note">示例记录随画布导出但保持只读示例标记，不能作为正式论文证据引用。</p>
    </section>
  );
}
