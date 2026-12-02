import { useState } from 'react';
import type { SourceLoadErrorCode } from '../../lib/materials/source-loader.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

export interface SourceDegradationCardProps {
  title: string;
  formatLabel?: string;
  size?: number;
  code: SourceLoadErrorCode;
  reason?: string;
  legacyFormat?: 'xls' | 'doc' | 'ppt';
  resolvedPath?: string;
  canOpenSystemApp?: boolean;
  handleId?: string;
  onOpenSystemApp?: () => Promise<void> | void;
  onRetry?: () => void;
  onRelocatePath?: () => void;
}

const DEFAULT_HEADING_BY_CODE: Record<SourceLoadErrorCode, string> = {
  missing: '原文件路径已失效',
  unreadable: '暂时无法读取该引用资料',
  truncated: '文件已按安全上限截断预览',
  encrypted: '文件已加密，无法在线解析',
  corrupted: '文件已损坏或结构异常，无法在线解析',
  'legacy-binary': '旧版二进制格式暂不支持在线预览',
  unbound: '画布尚未绑定工作区',
  oversized: '文件体积超出在线预览上限',
  unsupported: '当前格式暂不支持在线预览',
};

const DEFAULT_REASON_BY_CODE: Record<SourceLoadErrorCode, string> = {
  missing: '工作区原文件可能已移动、重命名或删除。请重新定位路径，或在外部检查文件位置。',
  unreadable: '读取文件内容失败，请检查文件访问权限或使用系统默认应用打开。',
  truncated: '为保护画布与浏览器性能，仅展示前段内容，完整内容可使用系统默认应用打开。',
  encrypted: '该文件需要密码或包含受保护的加密流，无法在本地直接解析，请使用系统默认应用打开。',
  corrupted: '解析器未能识别该文件结构，可能已损坏或扩展名与实际格式不符，可使用系统默认应用打开核对。',
  'legacy-binary': '旧版二进制 Office 文件（.xls / .doc / .ppt）不内置转换器，请使用系统默认应用查看，或另存为新版格式。',
  unbound: '请先为当前画布绑定本地工作区，绑定后即可直接读取工作区原件。',
  oversized: '该文件过大，建议直接使用系统默认应用打开查看。',
  unsupported: '已保留文件元信息与 @path 引用；查看完整内容请使用系统默认应用打开。',
};

export function SourceDegradationCard({
  title,
  formatLabel,
  size,
  code,
  reason,
  legacyFormat,
  resolvedPath,
  canOpenSystemApp = false,
  handleId,
  onOpenSystemApp,
  onRetry,
  onRelocatePath,
}: SourceDegradationCardProps) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const heading = legacyFormat
    ? `旧版二进制 .${legacyFormat} 暂不支持在线预览`
    : DEFAULT_HEADING_BY_CODE[code];
  const detail = reason?.trim() || DEFAULT_REASON_BY_CODE[code];

  const handleOpenSystem = async () => {
    if (!onOpenSystemApp || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      await onOpenSystemApp();
    } catch (caught) {
      setOpenError(caught instanceof Error ? caught.message : '打开系统默认应用失败');
    } finally {
      setOpening(false);
    }
  };

  return (
    <section
      className="wb-source-degradation"
      data-source-degradation={code}
      aria-label={`${title} 降级预览`}
    >
      <div className="wb-source-degradation-head">
        <strong className="wb-source-degradation-title">{heading}</strong>
        <div className="wb-source-degradation-meta">
          {formatLabel ? <span className="wb-source-chip">{formatLabel}</span> : null}
          {legacyFormat ? <span className="wb-source-chip">.{legacyFormat}</span> : null}
          {typeof size === 'number' ? <span className="wb-source-chip wb-tabular">{formatByteSize(size)}</span> : null}
        </div>
      </div>
      <div className="wb-source-degradation-filename">{title}</div>
      {resolvedPath ? (
        <div className="wb-source-degradation-path">@{resolvedPath}</div>
      ) : null}
      <p className="wb-source-degradation-reason">{detail}</p>
      <div className="wb-source-degradation-actions">
        {canOpenSystemApp && onOpenSystemApp ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-open-system-app=""
            disabled={opening}
            onClick={(event) => {
              event.stopPropagation();
              void handleOpenSystem();
            }}
          >
            {opening ? '正在打开…' : '用系统默认应用打开'}
          </button>
        ) : null}
        {code === 'missing' && onRelocatePath ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-degradation-relocate=""
            onClick={(event) => {
              event.stopPropagation();
              onRelocatePath();
            }}
          >
            重新定位路径
          </button>
        ) : null}
        {onRetry && code !== 'legacy-binary' && code !== 'unsupported' ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-degradation-retry=""
            onClick={(event) => {
              event.stopPropagation();
              onRetry();
            }}
          >
            重试读取
          </button>
        ) : null}
        {!canOpenSystemApp && handleId ? (
          <RetrieveOriginalButton handleId={handleId} filename={title} />
        ) : null}
      </div>
      {openError ? (
        <p role="alert" className="wb-retrieve-error">{openError}</p>
      ) : null}
    </section>
  );
}
