import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeRelativeWorkspacePath,
  resolveSafeWorkspaceFile,
  safeService,
  sendJson as send,
} from './host-utils.mjs';

const execFileAsync = promisify(execFile);

const MAX_BODY = 12 * 1024 * 1024;
const MAX_WORKSPACE_READ_BYTES = 512 * 1024;
const EXCERPT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ALLOWED_FIELDS = ['workspaceId', 'id', 'kind', 'content', 'pngDataUrl', 'pngBase64', 'provenance'];
const ALLOWED_OPEN_PATH_FIELDS = ['workspaceId', 'path'];
const ALLOWED_READ_QUERY_KEYS = new Set(['workspaceId', 'path']);
const ALLOWED_WORKSPACE_READ_EXTS = new Set([
  '.md', '.txt', '.bib', '.json', '.csv', '.tsv', '.py', '.r', '.svg', '.yaml', '.yml', '.tex', '.html', '.htm',
]);

async function readJsonBody(req, allowedFields = ALLOWED_FIELDS) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY) fail(413, 'request body too large');
    chunks.push(bytes);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'JSON object required');
  if (Object.keys(body).some(key => !allowedFields.includes(key))) fail(400, 'unknown field');
  return body;
}

function validateWorkspaceId(value) {
  if (typeof value !== 'string' || !value.trim() || /[\0/\\]/.test(value)) {
    fail(400, 'invalid workspaceId');
  }
  return value.trim();
}

function validateExcerptId(value) {
  if (typeof value !== 'string' || !EXCERPT_ID.test(value) || value.includes('..')) {
    fail(400, 'invalid excerpt id');
  }
  return value.startsWith('excerpt-') ? value : `excerpt-${value}`;
}

function decodePngPayload(body) {
  let base64 = '';
  if (typeof body.pngDataUrl === 'string') {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(body.pngDataUrl);
    if (!match) fail(400, 'invalid pngDataUrl');
    base64 = match[1].replace(/\s+/g, '');
  } else if (typeof body.pngBase64 === 'string') {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(body.pngBase64)) fail(400, 'invalid pngBase64');
    base64 = body.pngBase64.replace(/\s+/g, '');
  } else {
    fail(400, 'PNG payload required');
  }
  if (!base64) fail(400, 'empty PNG payload');
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    fail(400, 'invalid PNG signature');
  }
  return buf;
}

function yamlScalar(value) {
  return JSON.stringify(String(value).replace(/[\r\n\0]+/g, ' '));
}

function formatTextExcerptMarkdown(stem, content, provenance) {
  const meta = provenance && typeof provenance === 'object' && !Array.isArray(provenance) ? provenance : {};
  const lines = [
    '---',
    `excerptId: ${yamlScalar(stem)}`,
  ];
  if (typeof meta.kind === 'string') lines.push(`sourceKind: ${yamlScalar(meta.kind)}`);
  if (typeof meta.sourceNodeId === 'string') lines.push(`sourceNodeId: ${yamlScalar(meta.sourceNodeId)}`);
  if (typeof meta.filename === 'string') lines.push(`filename: ${yamlScalar(meta.filename)}`);
  if (typeof meta.page === 'number' && Number.isFinite(meta.page)) lines.push(`page: ${meta.page}`);
  if (typeof meta.fileVersion === 'string') lines.push(`fileVersion: ${yamlScalar(meta.fileVersion)}`);
  if (meta.rect && typeof meta.rect === 'object' && !Array.isArray(meta.rect)) {
    const { x, y, width, height } = meta.rect;
    if ([x, y, width, height].every(v => typeof v === 'number' && Number.isFinite(v))) {
      lines.push(`rect: [${x}, ${y}, ${width}, ${height}]`);
    }
  }
  lines.push(`createdAt: ${yamlScalar(typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString())}`);
  lines.push('---', '', content);
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function ensureSafeSubdir(parentReal, childName) {
  const dirPath = resolve(parentReal, childName);
  if (dirPath !== parentReal + sep + childName) {
    fail(403, 'invalid directory path');
  }
  let existing = null;
  try {
    existing = await lstat(dirPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      fail(403, 'unsafe workspace directory');
    }
  } else {
    await mkdir(dirPath, { mode: 0o755 });
  }
  const dirReal = await realpath(dirPath);
  if (!dirReal.startsWith(parentReal + sep)) {
    fail(403, 'directory escapes workspace');
  }
  return dirReal;
}

async function atomicWriteBytes(materialsReal, filename, bytes) {
  const target = resolve(materialsReal, filename);
  if (!target.startsWith(materialsReal + sep)) {
    fail(403, 'target escapes .phytory/materials');
  }
  let existing = null;
  try {
    existing = await lstat(target);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    fail(403, 'unsafe target file');
  }
  const temp = resolve(materialsReal, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temp, 'wx', 0o644);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, target);
    const dirHandle = await open(materialsReal, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
  const writtenReal = await realpath(target);
  if (!writtenReal.startsWith(materialsReal + sep)) {
    fail(403, 'written file escapes .phytory/materials');
  }
}

function validateWorkspaceReadPath(rawPath) {
  return normalizeRelativeWorkspacePath(rawPath, {
    fieldName: 'path',
    allowedExtensions: ALLOWED_WORKSPACE_READ_EXTS,
  });
}

async function readBoundedWorkspaceFile(workspacePath, segments) {
  const { targetReal, fileStat } = await resolveSafeWorkspaceFile(workspacePath, segments, {
    fieldName: 'path',
  });

  const limit = Math.min(fileStat.size, MAX_WORKSPACE_READ_BYTES);
  const buffer = Buffer.alloc(limit);
  let totalRead = 0;
  let handle;
  try {
    handle = await open(targetReal, 'r');
    while (totalRead < limit) {
      const { bytesRead } = await handle.read(buffer, totalRead, limit - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  const content = buffer.subarray(0, totalRead).toString('utf8');
  return {
    size: fileStat.size,
    truncated: fileStat.size > MAX_WORKSPACE_READ_BYTES,
    content,
  };
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry');
  if (!registry || typeof registry.get !== 'function') {
    fail(503, 'workspace registry unavailable');
  }
  const workspace = registry.get(workspaceId);
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path) {
    fail(404, 'workspace not found');
  }
  return workspace;
}

export function createMaterialsHandler(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/materials';
  const trusted = new Set(['localhost', '127.0.0.1', '[::1]', ...(config.trustedHosts ?? []).map(item => String(item).toLowerCase())]);

  return async function handleMaterials(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: true });
      const url = new URL(req.url, 'http://localhost');
      const subpath = url.pathname.slice(prefix.length) || '/';

      if (req.method === 'GET' && subpath === '/workspace-read') {
        for (const key of url.searchParams.keys()) {
          if (!ALLOWED_READ_QUERY_KEYS.has(key)) fail(400, 'unknown query parameter');
        }
        if (url.searchParams.getAll('workspaceId').length > 1 || url.searchParams.getAll('path').length > 1) {
          fail(400, 'duplicate query parameter');
        }
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const { normalizedPath, segments } = validateWorkspaceReadPath(url.searchParams.get('path'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const { size, truncated, content } = await readBoundedWorkspaceFile(workspace.path, segments);
        return send(res, 200, {
          path: normalizedPath,
          name: basename(normalizedPath),
          size,
          truncated,
          content,
        });
      }

      if (req.method === 'POST' && subpath === '/open-path') {
        const body = await readJsonBody(req, ALLOWED_OPEN_PATH_FIELDS);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const workspaceStat = await stat(workspace.path).catch(() => null);
        if (!workspaceStat?.isDirectory()) {
          fail(404, 'workspace directory unavailable');
        }
        const workspaceReal = await realpath(workspace.path);
        let targetReal = workspaceReal;
        let normalizedPath = '.';
        if (typeof body.path === 'string' && body.path.trim() && body.path.trim() !== '.') {
          const parsed = normalizeRelativeWorkspacePath(body.path, { fieldName: 'path' });
          normalizedPath = parsed.normalizedPath;
          const candidate = resolve(workspaceReal, ...parsed.segments);
          if (candidate !== workspaceReal && !candidate.startsWith(workspaceReal + sep)) {
            fail(403, 'target escapes workspace');
          }
          const st = await lstat(candidate).catch(() => null);
          if (!st) fail(404, 'target path not found');
          if (st.isSymbolicLink()) fail(403, 'symbolic links cannot be opened directly');
          targetReal = await realpath(candidate);
          if (targetReal !== workspaceReal && !targetReal.startsWith(workspaceReal + sep)) {
            fail(403, 'target escapes workspace');
          }
        }
        if (typeof config.openPath === 'function') {
          await config.openPath(targetReal);
        } else {
          const cmd = process.platform === 'darwin'
            ? ['open', [targetReal]]
            : process.platform === 'win32'
              ? ['explorer.exe', [targetReal]]
              : ['xdg-open', [targetReal]];
          await execFileAsync(cmd[0], cmd[1]);
        }
        return send(res, 200, {
          ok: true,
          workspaceId,
          path: normalizedPath,
          resolvedPath: targetReal,
        });
      }

      if (req.method !== 'POST' || subpath !== '/excerpts') {
        fail(404, 'not found');
      }
      const body = await readJsonBody(req);
      const workspaceId = validateWorkspaceId(body.workspaceId);
      const stem = validateExcerptId(body.id);
      const workspace = resolveWorkspace(ctx, workspaceId);

      let filename;
      let bytes;
      if (body.kind === 'text') {
        if (typeof body.content !== 'string' || !body.content.trim()) {
          fail(400, 'non-empty content required');
        }
        filename = `${stem}.md`;
        bytes = formatTextExcerptMarkdown(stem, body.content, body.provenance);
      } else if (body.kind === 'image') {
        filename = `${stem}.png`;
        bytes = decodePngPayload(body);
      } else {
        fail(400, 'invalid excerpt kind');
      }

      const workspaceStat = await stat(workspace.path).catch(() => null);
      if (!workspaceStat?.isDirectory()) {
        fail(404, 'workspace directory unavailable');
      }
      const workspaceReal = await realpath(workspace.path);
      const phytoryReal = await ensureSafeSubdir(workspaceReal, '.phytory');
      const materialsReal = await ensureSafeSubdir(phytoryReal, 'materials');
      await atomicWriteBytes(materialsReal, filename, bytes);

      return send(res, 200, {
        relativePath: `.phytory/materials/${filename}`,
        filename,
        workspaceId,
      });
    } catch (error) {
      send(res, error instanceof HostRouteError ? error.status : 500, {
        error: error instanceof HostRouteError ? error.message : 'material excerpt persistence failed',
      }, error instanceof HostRouteError ? error.headers : {});
    }
  };
}

export function registerMaterials(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/materials';
  const handler = createMaterialsHandler(ctx, config);
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: prefix, handler }), 'research material persistence');
}
