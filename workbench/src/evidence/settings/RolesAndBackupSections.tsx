import { useState } from 'react';
import { Icon } from '../../canvas/icons.tsx';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../../lib/model.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import {
  copyCanvasReadOnlyLink,
  copyCanvasShareSummary,
  countEvidenceNodes,
  exportCanvasWithSensitivePathGuard,
  resolveCanvasBackupLabel,
} from '../../lib/settings-slices/canvas-backup-slice.ts';

export function CanvasBackupSettingsSection({
  source,
  projectId,
  projectName,
  nodes,
  edges,
  locale = 'zh',
  focused,
  onNotify,
  env,
}: {
  source: string | null;
  projectId: string | null;
  projectName: string | null;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  locale?: WorkbenchLocale;
  focused: boolean;
  onNotify: (kind: 'success' | 'error' | 'info', message: string) => void;
  env?: HostEnvironmentPort;
}) {
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const isEn = locale === 'en';
  const evidence = countEvidenceNodes(nodes);
  const backupContext = { source, projectId, projectName, nodes, edges };
  const handleExport = (format: 'json' | 'html') => {
    void exportCanvasWithSensitivePathGuard({
      format,
      context: backupContext,
      locale,
      env,
    }).then((res) => {
      setShareStatus(res.statusMessage);
      onNotify(res.toast.kind, res.toast.message);
    });
  };

  return (
    <section
      className="wb-settings-card"
      data-settings-section="data"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <h2>{isEn ? 'Backup & Share' : '备份与分享'}</h2>
      <p className="wb-settings-note">
        {isEn
          ? `Current: ${resolveCanvasBackupLabel(backupContext, 'Untitled canvas', locale)} · ${nodes.length} nodes · ${edges.length} edges · ${evidence} primary evidence`
          : `当前：${resolveCanvasBackupLabel(backupContext, '未命名画布', locale)} · ${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据`}
      </p>
      <div className="wb-settings-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => handleExport('json')}
          data-export-snapshot=""
        >
          <Icon name="file" />{isEn ? 'Export canvas JSON' : '导出画布 JSON'}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => handleExport('html')}
          data-export-html=""
        >
          <Icon name="book" />{isEn ? 'Export canvas HTML' : '导出画布 HTML'}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void copyCanvasShareSummary(backupContext, env, locale).then((res) => setShareStatus(res.statusMessage));
          }}
          data-share-summary=""
        >
          <Icon name="copy-clipboard" />{isEn ? 'Copy share summary' : '复制分享摘要'}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => {
            void copyCanvasReadOnlyLink({ nodes, edges }, env, locale).then((res) => {
              setShareStatus(res.statusMessage);
              onNotify(res.toast.kind, res.toast.message);
            });
          }}
          data-share-link=""
        >
          <Icon name="link" />{isEn ? 'Copy read-only link' : '复制只读链接'}
        </button>
      </div>
      {shareStatus ? <div className="wb-index-note" data-share-status="">{shareStatus}</div> : null}
      <p className="wb-settings-note">
        {isEn
          ? 'Fixture records stay marked as read-only samples in exports and cannot be cited as formal paper evidence.'
          : '示例记录随画布导出但保持只读示例标记，不能作为正式论文证据引用。'}
      </p>
    </section>
  );
}
