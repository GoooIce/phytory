/**
 * Brake 1 (Deterministic Guardrail) read-only runner (Spec #33, Ticket #41, ADR-0004).
 *
 * Covers both execution tracks & profiles before any slice merges:
 *   1. Code / pipeline profile: executes agreed `/tdd` Verification Seam tests and lint/typecheck
 *      commands inside the isolated slice `cwd` with strict timeout & redacted failure logs.
 *   2. Research analysis / plotting profile: deterministic checks without replacing frozen
 *      `EvidenceRecord`:
 *        - `data_sha256` integrity check against expected raw input checksums
 *        - Declared output artifact existence & non-empty verification
 *        - Zero `MOCK_PLACEHOLDER` residue scan across text/SVG/CSV/JSON outputs
 *        - Scientific Prediction (`canvas-prediction.v1`) pre-registration verification
 *   3. Pluggable hook point for Ticket #44 (`/retro` `.phytory/checks/`) and Ticket #51
 *      (domain-pack declarative read-only `brake1Validators`).
 *
 * Hard boundaries:
 *   - Runs read-only checks only; never modifies `.git/hooks/`, global config, or frozen `EvidenceRecord`.
 *   - Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  BRAKE1_MAX_REPAIR_ROUNDS,
  evaluateBrake1Decision,
  normalizeSandboxRelativePath,
  validateBrake1ValidatorResult,
} from '../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import { redactSensitiveText } from '../../packages/workbench-protocols/src/redaction.mjs';
import { getSharedWorkflowHooksRegistry } from './workflow-hooks.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MOCK_PLACEHOLDER_TOKEN = 'MOCK_PLACEHOLDER';

const TEXT_SCAN_EXTENSIONS = new Set([
  '.md', '.txt', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml',
  '.svg', '.html', '.htm', '.xml', '.js', '.mjs', '.cjs', '.ts', '.tsx',
  '.py', '.r', '.R', '.sh', '.sql', '.tex', '.log',
]);

const REGISTERED_BRAKE1_VALIDATORS = new Map();

/**
 * Register a read-only Brake 1 validator plugin (for domain packs or host extensions).
 * Returns an unregister disposer.
 */
export function registerBrake1Validator(validator) {
  if (!validator || typeof validator !== 'object' || typeof validator.id !== 'string' || !validator.id.trim()) {
    throw new Error('注册刹车 1 校验器需要提供有效的 id');
  }
  if (typeof validator.run !== 'function') {
    throw new Error(`刹车 1 校验器 ${validator.id} 缺少 run(ctx) 函数`);
  }
  const id = validator.id.trim();
  REGISTERED_BRAKE1_VALIDATORS.set(id, {
    id,
    name: typeof validator.name === 'string' && validator.name.trim() ? validator.name.trim() : id,
    source: typeof validator.source === 'string' && validator.source.trim() ? validator.source.trim() : 'registered',
    run: validator.run,
  });
  return () => {
    REGISTERED_BRAKE1_VALIDATORS.delete(id);
  };
}

export function listRegisteredBrake1Validators() {
  return [...REGISTERED_BRAKE1_VALIDATORS.values()];
}

function safeJoinInside(baseDir, rawRelPath) {
  const rel = normalizeSandboxRelativePath(rawRelPath);
  const absBase = resolve(baseDir);
  const absTarget = resolve(absBase, rel);
  if (absTarget !== absBase && !absTarget.startsWith(`${absBase}/`) && !absTarget.startsWith(`${absBase}\\`)) {
    throw new Error(`路径越界：${rawRelPath}`);
  }
  return { rel, absTarget };
}

async function computeFileSha256(filePath) {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

function redactLog(text, workspaceRoot) {
  if (!text) return '';
  return redactSensitiveText(String(text), workspaceRoot ? { workspacePath: workspaceRoot } : {}).text.trim();
}

async function runSingleCommandCheck(check, { sliceCwd, workspaceRoot, timeoutMs }) {
  const startedAt = Date.now();
  const id = typeof check.id === 'string' && check.id.trim() ? check.id.trim() : 'code-check';
  const name = typeof check.name === 'string' && check.name.trim() ? check.name.trim() : id;
  const source = typeof check.source === 'string' && check.source.trim() ? check.source.trim() : 'brake1:code';

  if (typeof check.run === 'function') {
    try {
      const raw = await check.run(Object.freeze({ sliceCwd, workspaceRoot, readOnly: true }));
      const validated = validateBrake1ValidatorResult({ id, name, source, ...raw });
      if (!validated.ok) {
        return {
          check: { id, name, source, status: 'fail', summary: validated.error, durationMs: Date.now() - startedAt, readOnly: true },
          timedOut: false,
          log: validated.error,
        };
      }
      return {
        check: { ...validated.result, durationMs: Date.now() - startedAt },
        timedOut: Boolean(raw?.timedOut),
        log: validated.result.status === 'fail' ? redactLog(raw?.logs ?? validated.result.summary, workspaceRoot) : '',
      };
    } catch (error) {
      const msg = redactLog(error instanceof Error ? error.message : String(error), workspaceRoot);
      return {
        check: { id, name, source, status: 'fail', summary: `${name} 执行异常`, logs: msg, durationMs: Date.now() - startedAt, readOnly: true },
        timedOut: false,
        log: `[${id}] ${msg}`,
      };
    }
  }

  const command = typeof check.command === 'string' ? check.command.trim() : '';
  const args = Array.isArray(check.args) ? check.args.map((a) => String(a)) : [];
  if (!command) {
    return {
      check: { id, name, source, status: 'fail', summary: '缺少可执行的命令定义', durationMs: 0, readOnly: true },
      timedOut: false,
      log: `[${id}] 缺少 command 字段`,
    };
  }

  const effectiveTimeout = Number.isFinite(check.timeoutMs) && check.timeoutMs > 0
    ? Math.floor(check.timeoutMs)
    : timeoutMs;

  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd: sliceCwd,
      timeout: effectiveTimeout,
      maxBuffer: MAX_OUTPUT_BYTES,
      env: {
        ...process.env,
        PHYTORY_BRAKE1_READONLY: '1',
      },
    });
    const combined = redactLog([stdout, stderr].filter(Boolean).join('\n'), workspaceRoot);
    return {
      check: {
        id,
        name,
        source,
        status: 'pass',
        summary: `${name} 通过`,
        ...(combined ? { evidence: combined.slice(0, 400) } : {}),
        durationMs: Date.now() - startedAt,
        readOnly: true,
      },
      timedOut: false,
      log: '',
    };
  } catch (error) {
    const killed = Boolean(error?.killed) || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT';
    const rawLogs = [error?.stdout, error?.stderr, error?.message].filter(Boolean).join('\n');
    const cleanLogs = redactLog(rawLogs, workspaceRoot).slice(0, 2000);
    return {
      check: {
        id,
        name,
        source,
        status: 'fail',
        summary: killed ? `${name} 执行超时（>${effectiveTimeout}ms）` : `${name} 失败（退出码 ${error?.code ?? 'error'}）`,
        logs: cleanLogs,
        durationMs: Date.now() - startedAt,
        readOnly: true,
      },
      timedOut: killed,
      log: `[${id}] ${cleanLogs || '命令退出非零状态'}`,
    };
  }
}

/**
 * Verify declared input data files match their expected `data_sha256` digests.
 */
export async function checkDataSha256Integrity({ workspaceRoot, sliceCwd, dataChecksums = [] }) {
  if (!Array.isArray(dataChecksums) || dataChecksums.length === 0) {
    return {
      id: 'research:data_sha256',
      name: '原始数据 SHA-256 完整性校验',
      source: 'brake1:research',
      status: 'not_run',
      summary: '未声明待核验的数据哈希清单',
      readOnly: true,
    };
  }

  const failures = [];
  for (const item of dataChecksums) {
    if (!item || typeof item.path !== 'string' || typeof item.expectedSha256 !== 'string') {
      failures.push('存在格式不合法的数据哈希条目');
      continue;
    }
    const baseDir = item.base === 'slice' ? sliceCwd : workspaceRoot;
    try {
      const { rel, absTarget } = safeJoinInside(baseDir, item.path);
      if (!existsSync(absTarget)) {
        failures.push(`输入数据缺失：${rel}`);
        continue;
      }
      const actual = await computeFileSha256(absTarget);
      const expected = item.expectedSha256.trim().toLowerCase();
      if (actual !== expected) {
        failures.push(`输入数据 ${rel} 的 data_sha256 不一致（预期 ${expected.slice(0, 12)}，实测 ${actual.slice(0, 12)}）`);
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (failures.length > 0) {
    return {
      id: 'research:data_sha256',
      name: '原始数据 SHA-256 完整性校验',
      source: 'brake1:research',
      status: 'fail',
      summary: `检测到 ${failures.length} 处数据哈希不一致或缺失`,
      logs: failures.join('\n'),
      readOnly: true,
    };
  }

  return {
    id: 'research:data_sha256',
    name: '原始数据 SHA-256 完整性校验',
    source: 'brake1:research',
    status: 'pass',
    summary: `全部 ${dataChecksums.length} 份输入数据的 data_sha256 校验一致，未被篡改`,
    readOnly: true,
  };
}

/**
 * Verify declared output artifacts exist, are non-empty, and contain zero `MOCK_PLACEHOLDER` residue.
 */
export async function checkArtifactsNonEmptyAndClean({ sliceCwd, outputPaths = [] }) {
  if (!Array.isArray(outputPaths) || outputPaths.length === 0) {
    return [
      {
        id: 'research:artifact_non_empty',
        name: '产物存在且非空校验',
        source: 'brake1:research',
        status: 'not_run',
        summary: '未声明待核验的产物路径',
        readOnly: true,
      },
      {
        id: 'research:no_mock_placeholder',
        name: '零 MOCK_PLACEHOLDER 残留校验',
        source: 'brake1:research',
        status: 'not_run',
        summary: '未声明待扫描的产物路径',
        readOnly: true,
      },
    ];
  }

  const missingOrEmpty = [];
  const placeholderHits = [];

  for (const rawPath of outputPaths) {
    try {
      const { rel, absTarget } = safeJoinInside(sliceCwd, rawPath);
      const st = await stat(absTarget).catch(() => null);
      if (!st || !st.isFile()) {
        missingOrEmpty.push(`产物缺失：${rel}`);
        continue;
      }
      if (st.size === 0) {
        missingOrEmpty.push(`产物为空文件（0 字节）：${rel}`);
        continue;
      }
      const ext = extname(rel).toLowerCase();
      if (TEXT_SCAN_EXTENSIONS.has(ext) || st.size <= 512 * 1024) {
        const text = await readFile(absTarget, 'utf8');
        if (text.includes(MOCK_PLACEHOLDER_TOKEN)) {
          placeholderHits.push(`产物 ${rel} 检测到 ${MOCK_PLACEHOLDER_TOKEN} 占位符残留`);
        }
      }
    } catch (error) {
      missingOrEmpty.push(error instanceof Error ? error.message : String(error));
    }
  }

  return [
    missingOrEmpty.length > 0
      ? {
          id: 'research:artifact_non_empty',
          name: '产物存在且非空校验',
          source: 'brake1:research',
          status: 'fail',
          summary: `${missingOrEmpty.length} 项产物缺失或为空`,
          logs: missingOrEmpty.join('\n'),
          readOnly: true,
        }
      : {
          id: 'research:artifact_non_empty',
          name: '产物存在且非空校验',
          source: 'brake1:research',
          status: 'pass',
          summary: `全部 ${outputPaths.length} 项声明产物存在且非空`,
          readOnly: true,
        },
    placeholderHits.length > 0
      ? {
          id: 'research:no_mock_placeholder',
          name: '零 MOCK_PLACEHOLDER 残留校验',
          source: 'brake1:research',
          status: 'fail',
          summary: `${placeholderHits.length} 项产物存在 MOCK_PLACEHOLDER 残留`,
          logs: placeholderHits.join('\n'),
          readOnly: true,
        }
      : {
          id: 'research:no_mock_placeholder',
          name: '零 MOCK_PLACEHOLDER 残留校验',
          source: 'brake1:research',
          status: 'pass',
          summary: `已扫描 ${outputPaths.length} 项产物，未发现 MOCK_PLACEHOLDER 残留`,
          readOnly: true,
        },
  ];
}

/**
 * Deterministic check for Scientific Prediction (`canvas-prediction.v1`) pre-registration.
 * Never fabricates or mutates frozen `EvidenceRecord`.
 */
export function checkScientificPredictionPreregistration(scientificPrediction) {
  if (!scientificPrediction || (!scientificPrediction.required && !scientificPrediction.record)) {
    return {
      id: 'research:scientific_prediction',
      name: '科学预测预注册校验',
      source: 'brake1:research',
      status: 'not_run',
      summary: '当前切片未启用科学预测预注册门禁',
      readOnly: true,
    };
  }

  const record = scientificPrediction.record;
  if (!record || typeof record !== 'object') {
    return {
      id: 'research:scientific_prediction',
      name: '科学预测预注册校验',
      source: 'brake1:research',
      status: 'fail',
      summary: '缺少科学预测预注册记录（canvas-prediction.v1）',
      logs: '启用科学预测预注册门禁的科研切片必须在读取数据前记录假说，不得事后补造。',
      readOnly: true,
    };
  }

  const hypothesis = typeof record.hypothesis === 'string' ? record.hypothesis.trim() : '';
  const registeredMs = Date.parse(record.registeredAt ?? '');
  if (!hypothesis || !Number.isFinite(registeredMs)) {
    return {
      id: 'research:scientific_prediction',
      name: '科学预测预注册校验',
      source: 'brake1:research',
      status: 'fail',
      summary: '科学预测记录缺少有效假说内容或预注册时间戳',
      logs: '科学预测必须包含非空 hypothesis 与合法 ISO 时间戳 registeredAt。',
      readOnly: true,
    };
  }

  if (scientificPrediction.analysisExecutedAt) {
    const analysisMs = Date.parse(scientificPrediction.analysisExecutedAt);
    if (Number.isFinite(analysisMs) && registeredMs > analysisMs) {
      return {
        id: 'research:scientific_prediction',
        name: '科学预测预注册校验',
        source: 'brake1:research',
        status: 'fail',
        summary: '科学预测时间晚于数据分析执行时间，未满足先预测后读数约束',
        logs: `registeredAt (${record.registeredAt}) > analysisExecutedAt (${scientificPrediction.analysisExecutedAt})`,
        readOnly: true,
      };
    }
  }

  return {
    id: 'research:scientific_prediction',
    name: '科学预测预注册校验',
    source: 'brake1:research',
    status: 'pass',
    summary: '科学预测已在数据分析前完成预注册（保留冻结 EvidenceRecord 独立性）',
    readOnly: true,
  };
}

/**
 * Discover declarative read-only checks stored under `.phytory/checks/*.check.json` or `*.json`
 * (created by Ticket #44 `/retro`). Never writes `.git/hooks/`.
 */
export async function discoverWorkspaceChecks(workspaceRoot) {
  const checksDir = join(workspaceRoot, '.phytory', 'checks');
  if (!existsSync(checksDir)) return [];
  const entries = await readdir(checksDir, { withFileTypes: true }).catch(() => []);
  const discovered = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
    const fullPath = join(checksDir, entry.name);
    try {
      const raw = JSON.parse(await readFile(fullPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (raw.enabled === false) continue;
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : entry.name.replace(/\.json$/i, '');
      discovered.push({
        id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
        kind: typeof raw.kind === 'string' ? raw.kind.trim() : 'file-no-pattern',
        pattern: typeof raw.pattern === 'string' ? raw.pattern : '',
        targets: Array.isArray(raw.targets) ? raw.targets.filter((t) => typeof t === 'string' && t.trim()) : [],
        command: typeof raw.command === 'string' ? raw.command.trim() : undefined,
        args: Array.isArray(raw.args) ? raw.args.map((a) => String(a)) : undefined,
        source: `.phytory/checks/${entry.name}`,
      });
    } catch {
      // Ignore malformed JSON check files cleanly without crashing unrelated checks
    }
  }

  discovered.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return discovered;
}

async function runWorkspaceDeclarativeCheck(checkDef, { sliceCwd, workspaceRoot, timeoutMs }) {
  if (checkDef.kind === 'command' && checkDef.command) {
    return runSingleCommandCheck(
      {
        id: checkDef.id,
        name: checkDef.name,
        source: checkDef.source,
        command: checkDef.command,
        args: checkDef.args ?? [],
      },
      { sliceCwd, workspaceRoot, timeoutMs },
    );
  }

  if (checkDef.kind === 'file-no-pattern') {
    const pattern = checkDef.pattern;
    if (!pattern || checkDef.targets.length === 0) {
      return {
        check: {
          id: checkDef.id,
          name: checkDef.name,
          source: checkDef.source,
          status: 'not_run',
          summary: '未配置待扫描文件或禁用模式',
          readOnly: true,
        },
        timedOut: false,
        log: '',
      };
    }
    const hits = [];
    for (const rel of checkDef.targets) {
      try {
        const { absTarget } = safeJoinInside(sliceCwd, rel);
        if (!existsSync(absTarget)) continue;
        const text = await readFile(absTarget, 'utf8');
        if (text.includes(pattern)) {
          hits.push(`${rel} 命中禁用模式 "${pattern}"`);
        }
      } catch (error) {
        hits.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (hits.length > 0) {
      return {
        check: {
          id: checkDef.id,
          name: checkDef.name,
          source: checkDef.source,
          status: 'fail',
          summary: `${checkDef.name} 未通过（命中 ${hits.length} 处）`,
          logs: hits.join('\n'),
          readOnly: true,
        },
        timedOut: false,
        log: `[${checkDef.id}] ${hits.join('; ')}`,
      };
    }
    return {
      check: {
        id: checkDef.id,
        name: checkDef.name,
        source: checkDef.source,
        status: 'pass',
        summary: `${checkDef.name} 通过`,
        readOnly: true,
      },
      timedOut: false,
      log: '',
    };
  }

  if (checkDef.kind === 'file-non-empty') {
    const missing = [];
    for (const rel of checkDef.targets) {
      try {
        const { absTarget } = safeJoinInside(sliceCwd, rel);
        const st = await stat(absTarget).catch(() => null);
        if (!st || !st.isFile() || st.size === 0) {
          missing.push(`${rel} 缺失或为空`);
        }
      } catch (error) {
        missing.push(error instanceof Error ? error.message : String(error));
      }
    }
    return {
      check: {
        id: checkDef.id,
        name: checkDef.name,
        source: checkDef.source,
        status: missing.length > 0 ? 'fail' : 'pass',
        summary: missing.length > 0 ? `${checkDef.name} 未通过` : `${checkDef.name} 通过`,
        ...(missing.length > 0 ? { logs: missing.join('\n') } : {}),
        readOnly: true,
      },
      timedOut: false,
      log: missing.length > 0 ? `[${checkDef.id}] ${missing.join('; ')}` : '',
    };
  }

  return {
    check: {
      id: checkDef.id,
      name: checkDef.name,
      source: checkDef.source,
      status: 'not_run',
      summary: `未识别的声明式校验类型：${checkDef.kind}`,
      readOnly: true,
    },
    timedOut: false,
    log: '',
  };
}

/**
 * Execute pluggable read-only validators (registered validators + domain-pack `brake1Validators`).
 * Fail-closed: exceptions or invalid status payloads become `fail`.
 */
export async function runPluggableBrake1Validators(context, validators = []) {
  const frozenContext = Object.freeze({
    workspaceRoot: context.workspaceRoot,
    sliceCwd: context.sliceCwd,
    slice: context.slice ? Object.freeze({ ...context.slice }) : null,
    outputs: Object.freeze([...(context.outputs ?? [])]),
    readOnly: true,
  });

  const results = [];
  const failureLogs = [];

  for (const validator of validators) {
    if (!validator || typeof validator.run !== 'function') continue;
    const startedAt = Date.now();
    try {
      const raw = await validator.run(frozenContext);
      const validated = validateBrake1ValidatorResult({
        id: validator.id,
        name: validator.name,
        source: validator.source,
        ...(raw && typeof raw === 'object' ? raw : {}),
      });
      if (!validated.ok) {
        results.push({
          id: validator.id || 'plugin-invalid',
          name: validator.name || validator.id || '插件校验器',
          source: validator.source || 'plugin',
          status: 'fail',
          summary: validated.error,
          durationMs: Date.now() - startedAt,
          readOnly: true,
        });
        failureLogs.push(`[${validator.id || 'plugin'}] ${validated.error}`);
      } else {
        const res = { ...validated.result, durationMs: Date.now() - startedAt };
        results.push(res);
        if (res.status === 'fail') {
          failureLogs.push(`[${res.id}] ${res.summary}`);
        }
      }
    } catch (error) {
      const msg = redactLog(error instanceof Error ? error.message : String(error), context.workspaceRoot);
      results.push({
        id: validator.id || 'plugin-error',
        name: validator.name || validator.id || '插件校验器',
        source: validator.source || 'plugin',
        status: 'fail',
        summary: `只读插件校验器执行异常：${msg}`,
        logs: msg,
        durationMs: Date.now() - startedAt,
        readOnly: true,
      });
      failureLogs.push(`[${validator.id || 'plugin'}] ${msg}`);
    }
  }

  return { checks: results, failureLogs };
}

/**
 * Run Brake 1 deterministic guardrails for a slice prior to merge.
 */
export async function runBrake1Guardrails({
  workspaceRoot,
  sliceCwd,
  slice = null,
  profile = 'code',
  round = 1,
  maxRounds = BRAKE1_MAX_REPAIR_ROUNDS,
  codeChecks = [],
  researchChecks = null,
  workspaceChecksEnabled = true,
  domainValidators = [],
  extraValidators = [],
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
} = {}) {
  const effectiveProfile = profile === 'research' || profile === 'hybrid' ? profile : 'code';
  const checks = [];
  const failureLogs = [];
  let timedOut = false;

  // 1. Code / pipeline deterministic checks (TDD Verification Seam + lint/typecheck)
  if (effectiveProfile === 'code' || effectiveProfile === 'hybrid') {
    const list = Array.isArray(codeChecks) ? codeChecks : [];
    for (const cmdCheck of list) {
      const res = await runSingleCommandCheck(cmdCheck, {
        sliceCwd,
        workspaceRoot,
        timeoutMs: commandTimeoutMs,
      });
      checks.push(res.check);
      if (res.timedOut) timedOut = true;
      if (res.log) failureLogs.push(res.log);
    }
  }

  // 2. Research deterministic checks (data_sha256, non-empty, zero MOCK_PLACEHOLDER, scientific prediction)
  if (effectiveProfile === 'research' || effectiveProfile === 'hybrid') {
    const r = researchChecks && typeof researchChecks === 'object' ? researchChecks : {};
    const shaCheck = await checkDataSha256Integrity({
      workspaceRoot,
      sliceCwd,
      dataChecksums: r.dataChecksums ?? [],
    });
    checks.push(shaCheck);
    if (shaCheck.status === 'fail' && shaCheck.logs) failureLogs.push(`[${shaCheck.id}] ${shaCheck.logs}`);

    const [nonEmptyCheck, noMockCheck] = await checkArtifactsNonEmptyAndClean({
      sliceCwd,
      outputPaths: r.outputPaths ?? [],
    });
    checks.push(nonEmptyCheck, noMockCheck);
    if (nonEmptyCheck.status === 'fail' && nonEmptyCheck.logs) failureLogs.push(`[${nonEmptyCheck.id}] ${nonEmptyCheck.logs}`);
    if (noMockCheck.status === 'fail' && noMockCheck.logs) failureLogs.push(`[${noMockCheck.id}] ${noMockCheck.logs}`);

    const predCheck = checkScientificPredictionPreregistration(r.scientificPrediction);
    checks.push(predCheck);
    if (predCheck.status === 'fail' && predCheck.logs) failureLogs.push(`[${predCheck.id}] ${predCheck.logs}`);
  }

  // 3. Pluggable workspace checks under `.phytory/checks/` (#44 seam)
  if (workspaceChecksEnabled && workspaceRoot) {
    const discovered = await discoverWorkspaceChecks(workspaceRoot);
    for (const checkDef of discovered) {
      const res = await runWorkspaceDeclarativeCheck(checkDef, {
        sliceCwd,
        workspaceRoot,
        timeoutMs: commandTimeoutMs,
      });
      checks.push(res.check);
      if (res.timedOut) timedOut = true;
      if (res.log) failureLogs.push(res.log);
    }
  }

  // 4. Pluggable read-only validators (registered + domain-pack `brake1Validators` #44/#51 seam)
  const explicitIds = new Set(
    [
      ...(Array.isArray(domainValidators) ? domainValidators : []),
      ...(Array.isArray(extraValidators) ? extraValidators : []),
    ].map((v) => v?.id).filter(Boolean),
  );
  const sharedDomainValidators = getSharedWorkflowHooksRegistry()
    .buildBrake1Validators()
    .filter((v) => !explicitIds.has(v.id));

  const allValidators = [
    ...listRegisteredBrake1Validators(),
    ...sharedDomainValidators,
    ...(Array.isArray(domainValidators) ? domainValidators : []),
    ...(Array.isArray(extraValidators) ? extraValidators : []),
  ];
  if (allValidators.length > 0) {
    const pluginRes = await runPluggableBrake1Validators(
      {
        workspaceRoot,
        sliceCwd,
        slice,
        outputs: researchChecks?.outputPaths ?? [],
      },
      allValidators,
    );
    checks.push(...pluginRes.checks);
    failureLogs.push(...pluginRes.failureLogs);
  }

  const decision = evaluateBrake1Decision({
    round,
    maxRounds,
    checks,
    timedOut,
  });

  return {
    profile: effectiveProfile,
    round: decision.round,
    maxRounds: decision.maxRounds,
    passed: decision.passed,
    fused: decision.fused,
    timedOut,
    status: decision.status,
    pauseReason: decision.pauseReason,
    nextRound: decision.nextRound,
    summary: decision.summary,
    checks,
    failureLogs,
    finishedAt: new Date().toISOString(),
  };
}
