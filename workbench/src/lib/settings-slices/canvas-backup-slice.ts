/**
 * Settings Domain Slice 6: Canvas Backup, Export & Read-Only Share Controller.
 *
 * Isolates IndexedDB snapshot reading, JSON/HTML export generation, XSS escaping,
 * Blob download handoff, and clipboard sharing behind `HostEnvironmentPort`.
 */
import { BRAND } from '../brand.ts';
import {
  scanSensitivePaths,
  type SensitivePathFinding,
} from '../evidence/audit.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import { PROJECT_KEY_PREFIX, nodeLabel, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { buildReadOnlyLink } from '../readonly-link.ts';
import type { WorkbenchLocale } from '../settings.ts';

export interface CanvasBackupContext {
  readonly source: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly tutorialActive: boolean;
  readonly nodes: readonly WorkbenchNode[];
  readonly edges: readonly WorkbenchEdge[];
}

export function countEvidenceNodes(nodes: readonly WorkbenchNode[]): number {
  return nodes.filter((node) => node.data.record !== null && node.data.record !== undefined).length;
}

export function resolveCanvasBackupLabel(
  input: Pick<CanvasBackupContext, 'projectName' | 'tutorialActive' | 'source'>,
  fallbackUntitled = '当前画布',
): string {
  return input.projectName ?? (input.tutorialActive ? '教程导览' : input.source === 'corpus' ? '默认画布' : fallbackUntitled);
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

export type CanvasExportFormat = 'json' | 'html';

export interface CanvasExportConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  defaultFocus?: 'cancel' | 'confirm';
  tone?: 'default' | 'danger';
  details?: string[];
}

export interface GuardedCanvasExportOptions {
  readonly format: CanvasExportFormat;
  readonly context: CanvasBackupContext;
  readonly locale?: WorkbenchLocale;
  readonly env?: HostEnvironmentPort;
  readonly requestConfirm?: (options: CanvasExportConfirmOptions) => Promise<boolean>;
}

export interface GuardedCanvasExportResult {
  readonly ok: boolean;
  readonly canceled: boolean;
  readonly filename: string;
  readonly findings: readonly SensitivePathFinding[];
  readonly statusMessage: string;
  readonly toast: { readonly kind: 'success' | 'info' | 'error'; readonly message: string };
}

function formatSensitivePathDetails(
  findings: readonly SensitivePathFinding[],
  locale: WorkbenchLocale,
  limit = 5,
): string[] {
  const isEn = locale === 'en';
  const shown = findings.slice(0, limit).map((item) => (
    isEn ? `${item.path} (${item.pattern})` : `${item.path}（${item.pattern}）`
  ));
  if (findings.length > shown.length) {
    const remaining = findings.length - shown.length;
    shown.push(isEn ? `…and ${remaining} more` : `…另有 ${remaining} 处`);
  }
  return shown;
}

export async function buildCanvasSnapshotJsonExport(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  filename: string;
  payload: Record<string, unknown>;
  jsonText: string;
  counts: { nodes: number; edges: number; evidence: number };
  statusMessage: string;
}> {
  const { source, projectId, projectName, nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const raw = source === 'project' && projectId !== null
    ? await env.runtime.readCanvasSnapshot(PROJECT_KEY_PREFIX + projectId).catch(() => undefined)
    : undefined;
  const nowIso = env.runtime.now().toISOString();
  const payload = {
    schema_version: 1,
    exported_at: nowIso,
    project: { id: projectId, name: projectName, source },
    counts: { nodes: nodes.length, edges: edges.length, evidence },
    graph: raw === undefined
      ? { version: 1, state: { nodes, edges } }
      : raw,
  };
  const filename = `${BRAND.filePrefix}-canvas-${nowIso.slice(0, 10)}.json`;
  const jsonText = JSON.stringify(payload, null, 2);
  return {
    filename,
    payload,
    jsonText,
    counts: { nodes: nodes.length, edges: edges.length, evidence },
    statusMessage: `已导出 ${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`,
  };
}

export async function exportCanvasSnapshotJson(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  filename: string;
  payload: Record<string, unknown>;
  statusMessage: string;
}> {
  const built = await buildCanvasSnapshotJsonExport(input, env);
  env.runtime.downloadText(built.filename, built.jsonText, 'application/json');
  return {
    filename: built.filename,
    payload: built.payload,
    statusMessage: built.statusMessage,
  };
}

export function buildCanvasHtmlExport(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  filename: string;
  html: string;
  counts: { nodes: number; edges: number; evidence: number };
  statusMessage: string;
} {
  const { nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const label = resolveCanvasBackupLabel(input, '当前画布');
  const rows = nodes.map((node) => {
    const record = node.data.record;
    return `<tr><td>${escapeHtml(node.id)}</td><td>${escapeHtml(nodeLabel(node.data))}</td><td>${escapeHtml(record?.summary ?? node.data.evidenceSummary)}</td><td>${escapeHtml(record?.validation?.state ?? node.data.validation ?? '')}</td></tr>`;
  }).join('\n');
  const html = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>${BRAND.displayName} 画布备份</title>
<style>body{font:14px/1.6 system-ui,sans-serif;margin:24px;color:#1f2937}table{border-collapse:collapse;width:100%}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f9fafb}code{font:12px ui-monospace,monospace}</style></head>
<body><h1>${BRAND.displayName} 画布备份</h1>
<p>${escapeHtml(label)} · ${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据</p>
<p>fixture 记录保持离线样例标记，不能作为论文证据引用。此文件不含 API key 或 Judge 凭据。</p>
<table><thead><tr><th>节点</th><th>发现/标题</th><th>证据摘要</th><th>回答校验</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`;
  const filename = `${BRAND.filePrefix}-canvas-${env.runtime.now().toISOString().slice(0, 10)}.html`;
  return {
    filename,
    html,
    counts: { nodes: nodes.length, edges: edges.length, evidence },
    statusMessage: `已导出 HTML：${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`,
  };
}

export function exportCanvasHtml(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  filename: string;
  html: string;
  statusMessage: string;
} {
  const built = buildCanvasHtmlExport(input, env);
  env.runtime.downloadText(built.filename, built.html, 'text/html');
  return {
    filename: built.filename,
    html: built.html,
    statusMessage: built.statusMessage,
  };
}

/**
 * Serialize the active canvas as JSON or HTML, scan the serialized export
 * payload for suspected local absolute paths (`scanSensitivePaths`), and gate
 * download behind standard workbench boundary confirmation (`requestConfirm`)
 * when any finding is present (ADR-0031).
 */
export async function exportCanvasWithSensitivePathGuard(
  options: GuardedCanvasExportOptions,
): Promise<GuardedCanvasExportResult> {
  const locale: WorkbenchLocale = options.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const env = options.env ?? getDefaultHostEnvironmentPort();
  const formatLabel = options.format === 'json' ? 'JSON' : 'HTML';

  const serialized = options.format === 'json'
    ? await (async () => {
        const built = await buildCanvasSnapshotJsonExport(options.context, env);
        return {
          filename: built.filename,
          text: built.jsonText,
          mimeType: 'application/json',
          counts: built.counts,
          findings: scanSensitivePaths(built.payload),
        };
      })()
    : (() => {
        const built = buildCanvasHtmlExport(options.context, env);
        return {
          filename: built.filename,
          text: built.html,
          mimeType: 'text/html',
          counts: built.counts,
          findings: scanSensitivePaths(built.html),
        };
      })();

  const { filename, text, mimeType, counts, findings } = serialized;

  if (findings.length > 0) {
    const confirmFn = options.requestConfirm;
    const confirmed = confirmFn
      ? await confirmFn({
          title: isEn
            ? `Canvas ${formatLabel} Export Contains Suspected Local Paths`
            : `画布 ${formatLabel} 导出包含疑似本机路径`,
          message: isEn
            ? `${findings.length} field(s) contain suspected local absolute paths (source text will not be rewritten). Continuing will include these paths in the exported ${formatLabel} file. Continue anyway?`
            : `${findings.length} 处内容含疑似本机绝对路径（原文不会被改写）。继续导出会将这些路径写入 ${formatLabel} 文件，是否继续？`,
          details: formatSensitivePathDetails(findings, locale),
          confirmLabel: isEn ? 'Export Anyway' : '仍然导出',
          cancelLabel: isEn ? 'Cancel' : '取消',
          defaultFocus: 'cancel',
          tone: 'danger',
        })
      : false;

    if (!confirmed) {
      const canceledMsg = isEn
        ? `Export canceled: ${findings.length} suspected local absolute path(s) detected.`
        : `已取消导出：检测到 ${findings.length} 处疑似本机绝对路径。`;
      return {
        ok: false,
        canceled: true,
        filename,
        findings,
        statusMessage: canceledMsg,
        toast: { kind: 'info', message: canceledMsg },
      };
    }
  }

  env.runtime.downloadText(filename, text, mimeType);

  const acknowledged = findings.length > 0;
  const successMsg = isEn
    ? acknowledged
      ? `Exported canvas ${formatLabel} (local paths acknowledged): ${counts.nodes} nodes / ${counts.edges} edges / ${counts.evidence} evidence records.`
      : `Exported canvas ${formatLabel}: ${counts.nodes} nodes / ${counts.edges} edges / ${counts.evidence} evidence records.`
    : acknowledged
      ? `已导出画布 ${formatLabel}（已确认含本机路径）：${counts.nodes} 节点 / ${counts.edges} 边 / ${counts.evidence} 条证据。`
      : `已导出画布 ${formatLabel}：${counts.nodes} 节点 / ${counts.edges} 边 / ${counts.evidence} 条证据。`;

  return {
    ok: true,
    canceled: false,
    filename,
    findings,
    statusMessage: successMsg,
    toast: { kind: 'success', message: successMsg },
  };
}

export async function copyCanvasShareSummary(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  ok: boolean;
  text: string;
  statusMessage: string;
}> {
  const { nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const label = resolveCanvasBackupLabel(input, '当前画布');
  const findings = nodes
    .map((node) => node.data.record?.summary)
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .slice(0, 5);
  const text = [
    `${BRAND.displayName} 画布：${label}`,
    `${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据`,
    ...findings.map((finding) => `- ${finding}`),
    'fixture 示例不可引用/导出为论文证据。',
  ].join('\n');
  try {
    await env.runtime.writeClipboard(text);
    return { ok: true, text, statusMessage: '分享摘要已复制。' };
  } catch {
    return { ok: false, text, statusMessage: '复制失败；请手动选择摘要。' };
  }
}

export async function copyCanvasReadOnlyLink(
  input: Pick<CanvasBackupContext, 'nodes' | 'edges'>,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  ok: boolean;
  link?: string;
  statusMessage: string;
  toast: { kind: 'success' | 'error'; message: string };
}> {
  try {
    const link = buildReadOnlyLink([...input.nodes], [...input.edges]);
    await env.runtime.writeClipboard(link);
    return {
      ok: true,
      link,
      statusMessage: `只读链接已复制（${link.length} 字符）；打开后禁用编辑。`,
      toast: { kind: 'success', message: '只读链接已复制。' },
    };
  } catch (error) {
    return {
      ok: false,
      statusMessage: error instanceof Error ? error.message : String(error),
      toast: { kind: 'error', message: '只读链接生成失败。' },
    };
  }
}
