/** Shared display projection for host SessionSummary and HostSession rows.
 * A displayTitle may just be a directory name; only title is a durable name.
 * This projection never sends a rename or mutates the host's session object.
 */
export interface SessionLabelSource {
  id: string;
  title?: string | null;
  cwd?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  mtime?: number | null;
}

export function sessionLabel(session: SessionLabelSource, locale: 'zh' | 'en' = 'zh'): string {
  if (session.title?.trim()) return session.title;
  const parts = [locale === 'zh' ? '未命名会话' : 'Untitled session', session.id];
  const validDate = (value: number | null | undefined): value is number => typeof value === 'number'
    && value > 0 && Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
  const created = validDate(session.createdAt);
  const timestamp = created ? session.createdAt : [session.updatedAt, session.mtime].find(validDate);
  if (timestamp != null) {
    const kind = locale === 'zh' ? (created ? '创建' : '更新') : (created ? 'Created' : 'Updated');
    parts.push(`${kind} ${new Date(timestamp).toISOString().slice(0, 10)} UTC`);
  }
  const context = session.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
  if (context) parts.push(context);
  return parts.join(' · ');
}
