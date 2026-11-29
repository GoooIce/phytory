/**
 * Host-side Human Wizard (`/wizard`) dual-mode engine & host-only secret direct-write routes
 * (`/thoughtdag/api/phytory/wizards/*`, Spec #33, Ticket #47, ADR-0005).
 *
 * Security Redlines (ADR-0005):
 * 1. Host-Only Secret Handling: plaintext secret values are accepted ONLY on host direct-write
 *    endpoints and written straight to `.env` (0o600), Desktop `CredentialVault`, or `gh secret`
 *    (stdin only). Plaintext NEVER enters LLM context, `dsh` session logs, HTTP responses, or
 *    `.phytory/runtime/wizards/` resume state files.
 * 2. Git `.env` `.gitignore` Hard Gate: before writing `.env` inside a Git repository, verifies
 *    `.gitignore` ignores the target file; blocks with `409 ENV_NOT_GITIGNORED` until patched.
 * 3. Zero-Secret Resume & Live Key Probing: resume state stores only completed step IDs,
 *    non-sensitive params, and key names; reopening probes `.env` & `CredentialVault` live to
 *    auto-skip already-configured steps.
 * 4. Dual-Mode Single-Source Export: generates `template.sh` from the exact same definition and
 *    validates it with `bash -n`. Default staging is ephemeral `.phytory/runtime/wizards/<slug>/`;
 *    explicit archive writes `scripts/<slug>.sh` + `.phytory/artifacts/wizards/<slug>.md`.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { serializeMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs';
import {
  WIZARD_ENV_KEY_RE,
  WIZARD_SCHEMA_VERSION,
  buildRedactedWizardReceipt,
  isSafeEnvFilePath,
  phytoryWizardBasePath,
  renderWizardTemplateSh,
  sanitizeWizardResumeState,
  validateWizardDefinition,
} from '../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import { SLUG_RE } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs';

const execFileAsync = promisify(execFile);
const MAX_JSON_BODY = 1024 * 1024;
const RUNTIME_WIZARDS_DIR = ['.phytory', 'runtime', 'wizards'];
const ARTIFACT_WIZARDS_DIR = ['.phytory', 'artifacts', 'wizards'];

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY) fail(413, '请求体过大');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId');
  }
  return raw.trim();
}

function validateSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!slug || !SLUG_RE.test(slug)) {
    fail(400, '无效的人工向导标识');
  }
  return slug;
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry');
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用');
  }
  const workspace = registry.get(workspaceId);
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`);
  }
  return workspace;
}

async function atomicWriteSecretFile0600(workspaceReal, relParts, content) {
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts);
  const parent = dirname(targetPath);
  await mkdir(parent, { recursive: true, mode: 0o755 });
  const tempPath = join(parent, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(tempPath, 'wx', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, targetPath);
    if (process.platform !== 'win32') {
      await chmod(targetPath, 0o600).catch(() => {});
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(tempPath).catch(() => {});
  }
  return targetPath;
}

/**
 * Validate a generated Bash script with real `bash -n`.
 */
export async function validateBashScriptSyntax(scriptPath) {
  try {
    await execFileAsync('bash', ['-n', scriptPath], { timeout: 5000 });
    return { ok: true, checker: 'bash -n' };
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
    const message = stderr || (error instanceof Error ? error.message : String(error));
    return { ok: false, checker: 'bash -n', error: message };
  }
}

/**
 * Check whether `envFile` (default `.env`) is ignored by Git in a Git workspace.
 * Non-Git workspaces return `{ isGitRepo: false, ignored: true }`.
 */
export async function checkGitEnvIgnore(workspaceRoot, envFile = '.env') {
  if (!isSafeEnvFilePath(envFile)) {
    fail(400, `不合法的环境文件路径：${String(envFile)}`);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const gitInfo = await getWorkspaceGitInfo(workspaceReal);
  if (!gitInfo.isGitRepo) {
    return { isGitRepo: false, envFile, ignored: true };
  }
  try {
    await execFileAsync('git', ['check-ignore', '-q', envFile], {
      cwd: workspaceReal,
      timeout: 3000,
    });
    return { isGitRepo: true, envFile, ignored: true };
  } catch {
    return { isGitRepo: true, envFile, ignored: false };
  }
}

/**
 * Atomically append `envFile` (e.g. `.env`) to root `.gitignore` and re-verify via `git check-ignore`.
 */
export async function patchGitignoreForEnv(workspaceRoot, envFile = '.env') {
  if (!isSafeEnvFilePath(envFile)) {
    fail(400, `不合法的环境文件路径：${String(envFile)}`);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `gitignore:${workspaceReal}`;
  return withSerialLock(lockKey, async () => {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, ['.gitignore']);
    const existing = existsSync(targetPath) ? await readFile(targetPath, 'utf8') : '';
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(envFile)) {
      const prefix = existing.length > 0 && !existing.endsWith('\n') ? `${existing}\n` : existing;
      const next = `${prefix}${envFile}\n`;
      await atomicWriteText(workspaceReal, ['.gitignore'], next);
    }
    const status = await checkGitEnvIgnore(workspaceReal, envFile);
    return {
      ok: status.ignored,
      ...status,
      gitignorePath: '.gitignore',
    };
  });
}

function escapeEnvValue(rawValue) {
  const value = String(rawValue);
  if (/[\r\n\0]/.test(value)) {
    fail(400, '密钥值不能包含换行符或空字符');
  }
  if (/^[A-Za-z0-9_.:/@+-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`')}"`;
}

async function readEnvFileKeyNames(workspaceReal, envFile) {
  if (!isSafeEnvFilePath(envFile)) return new Set();
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, [envFile]);
  if (!existsSync(targetPath)) return new Set();
  const raw = await readFile(targetPath, 'utf8').catch(() => '');
  const keys = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=(.*)$/);
    if (match && match[2].trim().length > 0) {
      keys.add(match[1]);
    }
  }
  return keys;
}

async function writeKeyToEnvFile(workspaceReal, envFile, key, secretValue) {
  const lockKey = `env:${workspaceReal}:${envFile}`;
  return withSerialLock(lockKey, async () => {
    const ignoreStatus = await checkGitEnvIgnore(workspaceReal, envFile);
    if (ignoreStatus.isGitRepo && !ignoreStatus.ignored) {
      const err = new HostRouteError(
        409,
        `当前 Git 仓库的 .gitignore 尚未忽略 ${envFile}，已阻断写入以防密钥误入库。请先一键补全 .gitignore 后继续。`,
      );
      err.code = 'ENV_NOT_GITIGNORED';
      err.details = {
        code: 'ENV_NOT_GITIGNORED',
        envFile,
        isGitRepo: true,
        ignored: false,
      };
      throw err;
    }

    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, [envFile]);
    const existing = existsSync(targetPath) ? await readFile(targetPath, 'utf8') : '';
    const lineRe = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
    const kept = existing
      ? existing.split(/\r?\n/).filter((line, idx, arr) => {
          if (idx === arr.length - 1 && line === '') return false;
          return !lineRe.test(line);
        })
      : [];
    kept.push(`${key}=${escapeEnvValue(secretValue)}`);
    await atomicWriteSecretFile0600(workspaceReal, [envFile], `${kept.join('\n')}\n`);
  });
}

function defaultGhSecretWriter({ key, value, repo, cwd }) {
  return new Promise((resolveWrite, rejectWrite) => {
    const args = ['secret', 'set', key];
    if (repo) args.push('--repo', repo);
    const child = spawn('gh', args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (err) => {
      rejectWrite(new HostRouteError(503, `无法调用 gh CLI：${err.message}`));
    });
    child.once('close', (code) => {
      if (code === 0) {
        resolveWrite({ ok: true });
      } else {
        rejectWrite(new HostRouteError(502, `gh secret set 执行失败：${stderr.trim() || `退出码 ${code}`}`));
      }
    });
    // Pass secret strictly through stdin — NEVER command-line args!
    child.stdin.end(String(value));
  });
}

function resolveCredentialVault(ctx, config) {
  if (config?.credentialVault) return config.credentialVault;
  const svc = safeService(ctx, 'credentials');
  if (svc && typeof svc.set === 'function' && typeof svc.describe === 'function') {
    return svc;
  }
  return null;
}

/**
 * Probe key existence live across `.env` and `CredentialVault` without ever reading or returning plaintext.
 */
export async function probeWizardKeys(workspaceRoot, definition, { credentialVault = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const envCache = new Map();
  const probes = [];

  for (const step of definition.steps) {
    if (step.kind !== 'secret' || !step.secretTarget) continue;
    const { target, key, envFile = '.env' } = step.secretTarget;
    if (target === 'env') {
      let keySet = envCache.get(envFile);
      if (!keySet) {
        keySet = await readEnvFileKeyNames(workspaceReal, envFile);
        envCache.set(envFile, keySet);
      }
      const configured = keySet.has(key);
      probes.push({
        stepId: step.id,
        key,
        target,
        envFile,
        configured,
        autoSkipped: configured,
        source: configured ? envFile : undefined,
      });
    } else if (target === 'credential-vault') {
      let configured = false;
      let source;
      if (credentialVault && typeof credentialVault.describe === 'function') {
        try {
          const info = await credentialVault.describe(key);
          configured = Boolean(info?.configured);
          source = info?.source;
        } catch {
          configured = false;
        }
      }
      probes.push({
        stepId: step.id,
        key,
        target,
        configured,
        autoSkipped: configured,
        ...(source ? { source } : {}),
      });
    } else {
      probes.push({
        stepId: step.id,
        key,
        target,
        configured: false,
        autoSkipped: false,
      });
    }
  }

  return probes;
}

function wizardRuntimeRelDir(slug) {
  return [...RUNTIME_WIZARDS_DIR, slug];
}

async function readWizardBundle(workspaceReal, slug) {
  const dirParts = wizardRuntimeRelDir(slug);
  const defParts = [...dirParts, 'wizard.json'];
  const stateParts = [...dirParts, 'state.json'];
  const scriptParts = [...dirParts, 'template.sh'];

  const { targetPath: defPath } = await assertSafeWorkspacePath(workspaceReal, defParts);
  const st = await stat(defPath).catch(() => null);
  if (!st?.isFile()) {
    fail(404, `未找到人工向导：${slug}`);
  }

  const rawDef = JSON.parse(await readFile(defPath, 'utf8'));
  const checked = validateWizardDefinition(rawDef);
  if (!checked.ok) {
    fail(409, `向导定义异常：${checked.error}`);
  }
  const definition = checked.value;

  const { targetPath: statePath } = await assertSafeWorkspacePath(workspaceReal, stateParts);
  const rawState = existsSync(statePath)
    ? JSON.parse(await readFile(statePath, 'utf8'))
    : { slug, completedStepIds: [], nonSensitiveParams: {}, secretKeyNames: [], reusable: definition.reusable };
  const state = sanitizeWizardResumeState({
    ...rawState,
    slug,
    secretKeyNames: definition.steps
      .filter((s) => s.kind === 'secret' && s.secretTarget?.key)
      .map((s) => s.secretTarget.key),
  });

  const { targetPath: scriptPath } = await assertSafeWorkspacePath(workspaceReal, scriptParts);
  const templateSh = existsSync(scriptPath)
    ? await readFile(scriptPath, 'utf8')
    : renderWizardTemplateSh(definition);

  return { definition, state, templateSh, scriptRelPath: scriptParts.join('/') };
}

export async function listWizards(workspaceRoot, { credentialVault = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const rootDir = join(workspaceReal, ...RUNTIME_WIZARDS_DIR);
  if (!existsSync(rootDir)) return [];
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const wizards = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !SLUG_RE.test(entry.name)) continue;
    try {
      const bundle = await readWizardBundle(workspaceReal, entry.name);
      const keyProbes = await probeWizardKeys(workspaceReal, bundle.definition, { credentialVault });
      wizards.push({
        definition: bundle.definition,
        state: bundle.state,
        keyProbes,
        storageScope: bundle.state.archivedScriptPath ? 'archived' : 'runtime',
        scriptRelPath: bundle.scriptRelPath,
      });
    } catch {
      /* ignore incomplete staging dirs */
    }
  }
  wizards.sort((a, b) => (b.state.updatedAt ?? '').localeCompare(a.state.updatedAt ?? ''));
  return wizards;
}

export async function saveWizardDefinition(workspaceRoot, input, { credentialVault = null } = {}) {
  const validated = validateWizardDefinition(input);
  if (!validated.ok) fail(400, validated.error);

  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const def = validated.value;
  const lockKey = `wizard:${workspaceReal}:${def.slug}`;

  return withSerialLock(lockKey, async () => {
    const dirParts = wizardRuntimeRelDir(def.slug);
    const scriptParts = [...dirParts, 'template.sh'];
    const templateSh = renderWizardTemplateSh(def);
    const scriptAbs = await atomicWriteText(workspaceReal, scriptParts, templateSh);
    if (process.platform !== 'win32') {
      await chmod(scriptAbs, 0o755).catch(() => {});
    }
    const scriptValidation = await validateBashScriptSyntax(scriptAbs);
    if (!scriptValidation.ok) {
      fail(500, `向导脚本语法校验失败（bash -n）：${scriptValidation.error}`);
    }

    await atomicWriteText(workspaceReal, [...dirParts, 'wizard.json'], `${JSON.stringify(def, null, 2)}\n`);

    const stateParts = [...dirParts, 'state.json'];
    const stateAbs = join(workspaceReal, ...stateParts);
    const prevState = existsSync(stateAbs) ? JSON.parse(await readFile(stateAbs, 'utf8')) : {};
    const state = sanitizeWizardResumeState({
      ...prevState,
      slug: def.slug,
      reusable: def.reusable,
      secretKeyNames: def.steps
        .filter((s) => s.kind === 'secret' && s.secretTarget?.key)
        .map((s) => s.secretTarget.key),
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteText(workspaceReal, stateParts, `${JSON.stringify(state, null, 2)}\n`);

    let archivedScriptPath = state.archivedScriptPath;
    if (def.reusable && !archivedScriptPath) {
      const archived = await archiveWizardScriptUnlocked(workspaceReal, def, state, templateSh);
      archivedScriptPath = archived.archivedScriptPath;
      state.archivedScriptPath = archivedScriptPath;
    }

    const keyProbes = await probeWizardKeys(workspaceReal, def, { credentialVault });
    const envFiles = [...new Set(
      def.steps
        .filter((s) => s.kind === 'secret' && s.secretTarget?.target === 'env')
        .map((s) => s.secretTarget.envFile || '.env'),
    )];
    const gitEnvChecks = [];
    for (const envFile of envFiles) {
      gitEnvChecks.push(await checkGitEnvIgnore(workspaceReal, envFile));
    }

    return {
      definition: def,
      state,
      keyProbes,
      gitEnvChecks,
      templateSh,
      scriptRelPath: scriptParts.join('/'),
      scriptValidation,
      storageScope: archivedScriptPath ? 'archived' : 'runtime',
      archivedScriptPath,
    };
  });
}

async function archiveWizardScriptUnlocked(workspaceReal, def, state, templateSh) {
  const scriptParts = ['scripts', `${def.slug}.sh`];
  const scriptAbs = await atomicWriteText(workspaceReal, scriptParts, templateSh);
  if (process.platform !== 'win32') {
    await chmod(scriptAbs, 0o755).catch(() => {});
  }
  const scriptValidation = await validateBashScriptSyntax(scriptAbs);
  if (!scriptValidation.ok) {
    fail(500, `归档脚本语法校验失败（bash -n）：${scriptValidation.error}`);
  }

  const archivedScriptPath = scriptParts.join('/');
  const artifactParts = [...ARTIFACT_WIZARDS_DIR, `${def.slug}.md`];
  const secretKeys = def.steps
    .filter((s) => s.kind === 'secret' && s.secretTarget?.key)
    .map((s) => s.secretTarget.key);

  const md = serializeMarkdownFrontmatter(
    {
      schema_version: WIZARD_SCHEMA_VERSION,
      slug: def.slug,
      title: def.title,
      reusable: true,
      archived_script: archivedScriptPath,
      secret_key_names: secretKeys,
      ...(def.workItemId ? { work_item_id: def.workItemId, work_item_ids: [def.workItemId] } : {}),
      updated_at: new Date().toISOString(),
    },
    [
      `# ${def.title}`,
      '',
      def.description || '已归档为可长期复用的人工向导。',
      '',
      `- 导出脚本：\`${archivedScriptPath}\`（已通过 \`bash -n\` 校验）`,
      `- 涉及密钥键名（仅键名，零明文）：${secretKeys.length > 0 ? secretKeys.map((k) => `\`${k}\``).join('、') : '无'}`,
      '',
      '## 步骤清单',
      '',
      ...def.steps.map((s, idx) => `${idx + 1}. **${s.title}**（\`${s.kind}\`${s.irreversible ? '，需边界确认' : ''}）`),
      '',
    ].join('\n'),
  );
  await atomicWriteText(workspaceReal, artifactParts, md);

  const nextState = sanitizeWizardResumeState({
    ...state,
    reusable: true,
    archivedScriptPath,
    updatedAt: new Date().toISOString(),
  });
  await atomicWriteText(
    workspaceReal,
    [...wizardRuntimeRelDir(def.slug), 'state.json'],
    `${JSON.stringify(nextState, null, 2)}\n`,
  );

  return {
    archivedScriptPath,
    artifactPath: artifactParts.join('/'),
    scriptValidation,
    state: nextState,
  };
}

export async function archiveWizardScript(workspaceRoot, rawSlug) {
  const slug = validateSlug(rawSlug);
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `wizard:${workspaceReal}:${slug}`;
  return withSerialLock(lockKey, async () => {
    const bundle = await readWizardBundle(workspaceReal, slug);
    const templateSh = renderWizardTemplateSh(bundle.definition);
    return archiveWizardScriptUnlocked(workspaceReal, bundle.definition, bundle.state, templateSh);
  });
}

export async function writeWizardSecretDirect(
  workspaceRoot,
  rawSlug,
  { stepId, value },
  { credentialVault = null, ghSecretWriter = defaultGhSecretWriter, onAgentReceipt = null } = {},
) {
  const slug = validateSlug(rawSlug);
  if (typeof value !== 'string' || value.length === 0) {
    fail(400, '敏感凭证不能为空');
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `wizard:${workspaceReal}:${slug}`;

  return withSerialLock(lockKey, async () => {
    const bundle = await readWizardBundle(workspaceReal, slug);
    const step = bundle.definition.steps.find((s) => s.id === stepId);
    if (!step || step.kind !== 'secret' || !step.secretTarget) {
      fail(404, `未找到密钥步骤：${String(stepId)}`);
    }
    const { target, key, envFile = '.env', repo } = step.secretTarget;
    if (!WIZARD_ENV_KEY_RE.test(key)) {
      fail(400, `密钥键名不合法：${key}`);
    }

    if (target === 'env') {
      await writeKeyToEnvFile(workspaceReal, envFile, key, value);
    } else if (target === 'credential-vault') {
      if (!credentialVault || typeof credentialVault.set !== 'function') {
        fail(503, '桌面端凭证保险库当前不可用，请确认在桌面应用内运行或改用 .env 目标');
      }
      await credentialVault.set(key, value);
    } else if (target === 'gh-secret') {
      await ghSecretWriter({ key, value, repo, cwd: workspaceReal });
    } else {
      fail(400, `不支持的密钥写入目标：${String(target)}`);
    }

    const nextState = sanitizeWizardResumeState({
      ...bundle.state,
      completedStepIds: [...bundle.state.completedStepIds, step.id],
      secretKeyNames: [...bundle.state.secretKeyNames, key],
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteText(
      workspaceReal,
      [...wizardRuntimeRelDir(slug), 'state.json'],
      `${JSON.stringify(nextState, null, 2)}\n`,
    );

    // Strictly build a redacted receipt — ZERO plaintext value!
    const receipt = buildRedactedWizardReceipt({
      ok: true,
      stepId: step.id,
      key,
      target,
      ...(target === 'env' ? { envFile } : {}),
      configured: true,
    });
    if (typeof onAgentReceipt === 'function') {
      onAgentReceipt(receipt);
    }
    const keyProbes = await probeWizardKeys(workspaceReal, bundle.definition, { credentialVault });
    return { receipt, state: nextState, keyProbes };
  });
}

export async function completeWizardStep(
  workspaceRoot,
  rawSlug,
  { stepId, paramValue, boundaryConfirmed = false },
  { credentialVault = null } = {},
) {
  const slug = validateSlug(rawSlug);
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `wizard:${workspaceReal}:${slug}`;

  return withSerialLock(lockKey, async () => {
    const bundle = await readWizardBundle(workspaceReal, slug);
    const step = bundle.definition.steps.find((s) => s.id === stepId);
    if (!step) {
      fail(404, `未找到向导步骤：${String(stepId)}`);
    }
    if (step.kind === 'secret') {
      fail(400, '密钥步骤必须通过宿主掩码直写接口提交，不能走普通步骤完成接口');
    }
    if (step.irreversible && boundaryConfirmed !== true) {
      const err = new HostRouteError(
        409,
        step.boundaryConfirmNote || '该步骤涉及不可逆操作，必须先完成边界确认才能继续。',
      );
      err.code = 'BOUNDARY_CONFIRMATION_REQUIRED';
      err.details = {
        code: 'BOUNDARY_CONFIRMATION_REQUIRED',
        stepId: step.id,
        boundaryConfirmNote: step.boundaryConfirmNote || step.title,
      };
      throw err;
    }

    const nextParams = { ...bundle.state.nonSensitiveParams };
    if (step.kind === 'param' && step.paramField) {
      const val = typeof paramValue === 'string' ? paramValue.trim() : '';
      if (step.paramField.required !== false && !val) {
        fail(400, `请填写必填参数：${step.paramField.label}`);
      }
      nextParams[step.paramField.key] = val;
    }

    const nextState = sanitizeWizardResumeState({
      ...bundle.state,
      completedStepIds: [...bundle.state.completedStepIds, step.id],
      nonSensitiveParams: nextParams,
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteText(
      workspaceReal,
      [...wizardRuntimeRelDir(slug), 'state.json'],
      `${JSON.stringify(nextState, null, 2)}\n`,
    );
    const keyProbes = await probeWizardKeys(workspaceReal, bundle.definition, { credentialVault });
    return { state: nextState, keyProbes };
  });
}

export function createPhytoryWizardHandler(ctx, config = {}) {
  const prefix = phytoryWizardBasePath(config.mountPrefix);
  const trusted = trustedHostSet(config.trustedHosts);
  const ghSecretWriter = typeof config.ghSecretWriter === 'function'
    ? config.ghSecretWriter
    : defaultGhSecretWriter;
  const onAgentReceipt = typeof config.onAgentReceipt === 'function' ? config.onAgentReceipt : null;

  const getVault = () => resolveCredentialVault(ctx, config);

  const handler = async function handlePhytoryWizard(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;

      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /?workspaceId=...
      if (req.method === 'GET' && (subpath === '/' || subpath === '')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const wizards = await listWizards(workspace.path, { credentialVault: getVault() });
        return send(res, 200, { wizards });
      }

      // POST / (create or update single-source wizard definition -> ephemeral runtime staging)
      if (req.method === 'POST' && (subpath === '/' || subpath === '')) {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await saveWizardDefinition(workspace.path, body, { credentialVault: getVault() });
        return send(res, 201, result);
      }

      // POST /gitignore-patch (one-click `.gitignore` patch for `.env`)
      if (req.method === 'POST' && subpath === '/gitignore-patch') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const envFile = typeof body.envFile === 'string' && body.envFile.trim() ? body.envFile.trim() : '.env';
        const result = await patchGitignoreForEnv(workspace.path, envFile);
        return send(res, 200, result);
      }

      // GET /gitignore-check?workspaceId=...&envFile=.env
      if (req.method === 'GET' && subpath === '/gitignore-check') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const envFile = url.searchParams.get('envFile') || '.env';
        const result = await checkGitEnvIgnore(workspace.path, envFile);
        return send(res, 200, result);
      }

      const segments = subpath.split('/').filter(Boolean);
      if (segments.length >= 1) {
        const slug = decodeURIComponent(segments[0]);
        const subAction = segments[1] ?? '';

        // GET /:slug?workspaceId=... (load definition + zero-secret state + live key probes)
        if (req.method === 'GET' && !subAction) {
          const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
          const workspace = resolveWorkspace(ctx, workspaceId);
          const { workspaceReal } = await assertSafeWorkspacePath(workspace.path);
          const bundle = await readWizardBundle(workspaceReal, validateSlug(slug));
          const keyProbes = await probeWizardKeys(workspaceReal, bundle.definition, {
            credentialVault: getVault(),
          });
          const envFiles = [...new Set(
            bundle.definition.steps
              .filter((s) => s.kind === 'secret' && s.secretTarget?.target === 'env')
              .map((s) => s.secretTarget.envFile || '.env'),
          )];
          const gitEnvChecks = [];
          for (const envFile of envFiles) {
            gitEnvChecks.push(await checkGitEnvIgnore(workspaceReal, envFile));
          }
          return send(res, 200, {
            definition: bundle.definition,
            state: bundle.state,
            keyProbes,
            gitEnvChecks,
            templateSh: bundle.templateSh,
            scriptRelPath: bundle.scriptRelPath,
            storageScope: bundle.state.archivedScriptPath ? 'archived' : 'runtime',
            archivedScriptPath: bundle.state.archivedScriptPath,
          });
        }

        // POST /:slug/secret (Host-Only Direct Secret Write — NEVER logged or echoed!)
        if (req.method === 'POST' && subAction === 'secret') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await writeWizardSecretDirect(
            workspace.path,
            slug,
            { stepId: body.stepId, value: body.value },
            {
              credentialVault: getVault(),
              ghSecretWriter,
              onAgentReceipt,
            },
          );
          return send(res, 200, result);
        }

        // POST /:slug/step (non-secret step completion / param / boundary-confirmed irreversible step)
        if (req.method === 'POST' && subAction === 'step') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await completeWizardStep(
            workspace.path,
            slug,
            {
              stepId: body.stepId,
              paramValue: body.paramValue,
              boundaryConfirmed: body.boundaryConfirmed === true,
            },
            { credentialVault: getVault() },
          );
          return send(res, 200, result);
        }

        // POST /:slug/archive (promote reusable wizard script to scripts/<slug>.sh)
        if (req.method === 'POST' && subAction === 'archive') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await archiveWizardScript(workspace.path, slug);
          return send(res, 200, result);
        }
      }

      fail(404, '未找到对应的人工向导接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        );
      }
      return send(res, 500, { error: '人工向导宿主服务处理失败' });
    }
  };

  return { handler };
}

export function registerPhytoryWizard(ctx, config = {}) {
  const prefix = phytoryWizardBasePath(config.mountPrefix);
  const { handler } = createPhytoryWizardHandler(ctx, config);
  const mount = () => {
    const unregister = ctx.webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory host-only human wizard');
  }
  return mount();
}
