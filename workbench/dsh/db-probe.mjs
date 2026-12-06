/**
 * Thin HTTP route adapter for `/thoughtdag/api/materials/db-probe`.
 * Delegates fencing to `host-utils.mjs` and read-only local inspection to
 * `readonly-data-engine.mjs`.
 */
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  readJsonBody as readHostJsonBody,
  resolveWorkspace as resolveHostWorkspace,
  sendJson as send,
  trustedHostSet,
  validateWorkspaceId as validateHostWorkspaceId,
} from './host-utils.mjs';
import {
  DB_PROBE_EXTENSIONS,
  MAX_COLUMNS_PER_TABLE,
  MAX_TABLES,
  probeLocalDataFile,
  probePythonEngine,
  probeSqliteFile,
  resolveStrictWorkspaceFile,
  validateStrictWorkspaceRelativePath,
} from './readonly-data-engine.mjs';

export { MAX_COLUMNS_PER_TABLE, MAX_TABLES, probePythonEngine, probeSqliteFile };

const MAX_BODY = 64 * 1024;
const ALLOWED_FIELDS = ['workspaceId', 'path'];

function readJsonBody(req) {
  return readHostJsonBody(req, {
    maxBytes: MAX_BODY,
    allowEmpty: false,
    allowedFields: ALLOWED_FIELDS,
    messages: {
      tooLarge: 'request body too large',
      invalidJson: 'invalid JSON',
      objectRequired: 'JSON object required',
      unknownField: 'unknown field',
    },
  });
}

function readQueryInput(req) {
  let url;
  try {
    url = new URL(req.url ?? '', 'http://localhost');
  } catch {
    fail(400, 'invalid request URL');
  }
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_FIELDS.includes(key)) {
      fail(400, 'unknown field');
    }
  }
  if (url.searchParams.getAll('workspaceId').length > 1 || url.searchParams.getAll('path').length > 1) {
    fail(400, 'duplicate query parameter');
  }
  return {
    workspaceId: url.searchParams.get('workspaceId'),
    path: url.searchParams.get('path'),
  };
}

export function createDbProbeHandler(ctx, config = {}) {
  const trusted = trustedHostSet(config.trustedHosts);

  return async function handleDbProbe(req, res) {
    try {
      fence(req, trusted, {
        allowedMethods: ['GET', 'POST'],
        requireOriginForNonGet: true,
      });
      const rawInput = req.method === 'GET' ? readQueryInput(req) : await readJsonBody(req);
      const workspaceId = validateHostWorkspaceId(rawInput.workspaceId, { message: 'invalid workspaceId' });
      const pathOptions = {
        allowedExtensions: DB_PROBE_EXTENSIONS,
        invalidPathMessage: 'invalid database path',
        unsupportedExtensionMessage: 'unsupported database file extension',
        notFoundMessage: 'database file not found',
      };
      validateStrictWorkspaceRelativePath(rawInput.path, pathOptions);

      const workspace = resolveHostWorkspace(ctx, workspaceId, {
        registryUnavailableMessage: 'workspace registry unavailable',
        notFoundMessage: 'workspace not found',
      });

      const { targetReal, engine } = await resolveStrictWorkspaceFile(
        workspace.path,
        rawInput.path,
        pathOptions,
      );
      const result = await probeLocalDataFile(engine, targetReal, config);
      return send(res, 200, result);
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers);
      }
      return send(res, 500, { error: 'database probe failed' });
    }
  };
}

export function registerDbProbe(ctx, config = {}) {
  const prefix = normalizeMountPrefix(config.mountPrefix);
  const path = `${prefix}/api/materials/db-probe`;
  const handler = createDbProbeHandler(ctx, config);
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), 'research material db probe');
}
