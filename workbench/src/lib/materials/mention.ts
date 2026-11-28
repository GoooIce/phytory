// dsh @file mention formatter aligned with @deepseek-ai/dsh-file-reference grammar
// and ui-conversation completed-mention closing quotes for directories with spaces.

const UNSAFE_MENTION_CHARS = /[\u0000-\u001f\u007f-\u009f"]/u;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/gu;

export function isSafeDshMentionPath(path: string): boolean {
  return path.length > 0 && !UNSAFE_MENTION_CHARS.test(path);
}

export function tryFormatDshFileMention(rawPath: string, isDirectory = false): string | null {
  if (!rawPath.trim()) return null;
  let normalized = rawPath.replaceAll('\\', '/');
  if (isDirectory) {
    if (normalized !== '/' && normalized.replace(/\/+$/, '').trim() === '') return null;
    normalized = normalized === '/' ? '/' : `${normalized.replace(/\/+$/, '')}/`;
  }
  if (!isSafeDshMentionPath(normalized)) return null;
  if (/\s/u.test(normalized)) {
    return `@"${normalized}"`;
  }
  return `@${normalized}`;
}

export function formatDshFileMention(rawPath: string, isDirectory = false): string {
  const sanitized = rawPath
    .replace(CONTROL_CHARS, '')
    .replaceAll('"', '_');
  const formatted = tryFormatDshFileMention(sanitized, isDirectory);
  if (!formatted) {
    throw new Error('无效的文件引用路径');
  }
  return formatted;
}
