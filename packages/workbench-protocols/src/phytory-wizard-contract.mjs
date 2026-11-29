/**
 * Human Wizard (`/wizard`) dual-mode protocol contract (Spec #33, Ticket #47, ADR-0005).
 *
 * Enforces three unbypassable security redlines:
 * 1. Host-Only Secret Handling: agent-authored step definitions may ONLY specify key names
 *    and targets (`env` | `credential-vault` | `gh-secret`), never plaintext secret values.
 * 2. Single-source dual-mode rendering: drives both the interactive desktop drawer and a
 *    `bash -n` verifiable `template.sh` script (default ephemeral `.phytory/runtime/wizards/`,
 *    explicitly archived to `scripts/` when marked reusable).
 * 3. Zero-secret resume state: resume state records completed step IDs, non-sensitive params,
 *    and key name lists only — zero plaintext secrets.
 *
 * Also exports `buildExternalExecutorWizardPreset` for Ticket #51 (`/software-factory`).
 */
import {
  SLUG_RE,
  WORK_ITEM_ID_RE,
  phytoryWorkBasePath,
  slugifyWorkItemTitle,
} from './phytory-work-contract.mjs';

export const WIZARD_SCHEMA_VERSION = 'phytory-wizard/1';
export const WIZARD_API_BASE = `${phytoryWorkBasePath()}/wizards`;
export const WIZARD_STEP_KINDS = Object.freeze([
  'manual',
  'secret',
  'param',
  'command',
  'irreversible',
]);
export const WIZARD_SECRET_TARGETS = Object.freeze([
  'env',
  'credential-vault',
  'gh-secret',
]);
export const WIZARD_EXTERNAL_EXECUTORS = Object.freeze([
  'docker',
  'snakemake',
  'nextflow',
  'slurm',
  'github-actions',
]);

export const WIZARD_ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{1,63}$/;
export const WIZARD_STEP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SAFE_ENV_FILE_RE = /^\.env(?:\.[A-Za-z0-9_-]{1,32})?$/;
const FORBIDDEN_SECRET_FIELD_RE = /(?:^|_)(?:value|secret|secrets|plaintext|password|passwd|token|api_?key|credential_?value)$/i;
const SENSITIVE_PARAM_KEY_RE = /(?:secret|token|password|passwd|api_?key|private_?key|credential)/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function phytoryWizardBasePath(mountPrefix = '/thoughtdag') {
  return `${phytoryWorkBasePath(mountPrefix)}/wizards`;
}

export function isValidWizardExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeEnvFilePath(rawEnvFile) {
  if (typeof rawEnvFile !== 'string') return false;
  const trimmed = rawEnvFile.trim();
  return SAFE_ENV_FILE_RE.test(trimmed);
}

function hasForbiddenSecretValueField(obj) {
  if (!isPlainObject(obj)) return null;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_SECRET_FIELD_RE.test(key)) {
      return key;
    }
  }
  return null;
}

export function validateWizardDefinition(input) {
  if (!isPlainObject(input)) {
    return { ok: false, error: '人工向导定义必须是对象' };
  }
  const topForbidden = hasForbiddenSecretValueField(input);
  if (topForbidden) {
    return { ok: false, error: `向导定义严禁包含明文字段 "${topForbidden}"，密钥只能由宿主掩码输入框直写` };
  }

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    return { ok: false, error: '请填写人工向导标题' };
  }
  let slug = typeof input.slug === 'string' && input.slug.trim()
    ? input.slug.trim().toLowerCase()
    : slugifyWorkItemTitle(title, 'wizard');
  if (!SLUG_RE.test(slug)) {
    slug = slugifyWorkItemTitle(slug, 'wizard');
  }

  const workItemId = typeof input.workItemId === 'string' && input.workItemId.trim()
    ? input.workItemId.trim()
    : null;
  if (workItemId && !WORK_ITEM_ID_RE.test(workItemId)) {
    return { ok: false, error: '关联工作项 ID 格式不合法' };
  }

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const reusable = Boolean(input.reusable);
  const rawSteps = Array.isArray(input.steps) ? input.steps : [];
  if (rawSteps.length === 0) {
    return { ok: false, error: '人工向导至少需要 1 个步骤' };
  }

  const steps = [];
  const seenStepIds = new Set();
  for (let i = 0; i < rawSteps.length; i += 1) {
    const raw = rawSteps[i];
    if (!isPlainObject(raw)) {
      return { ok: false, error: `第 ${i + 1} 个向导步骤必须是对象` };
    }
    const stepForbidden = hasForbiddenSecretValueField(raw);
    if (stepForbidden) {
      return { ok: false, error: `步骤 ${i + 1} 严禁携带明文字段 "${stepForbidden}"` };
    }
    const id = typeof raw.id === 'string' && WIZARD_STEP_ID_RE.test(raw.id.trim())
      ? raw.id.trim()
      : `step-${i + 1}`;
    if (seenStepIds.has(id)) {
      return { ok: false, error: `向导步骤 ID "${id}" 重复` };
    }
    seenStepIds.add(id);

    const stepTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!stepTitle) {
      return { ok: false, error: `步骤 ${id} 缺少标题` };
    }

    const kind = typeof raw.kind === 'string' && WIZARD_STEP_KINDS.includes(raw.kind)
      ? raw.kind
      : 'manual';

    const stepDescription = typeof raw.description === 'string' ? raw.description.trim() : '';
    const externalUrl = typeof raw.externalUrl === 'string' && raw.externalUrl.trim()
      ? raw.externalUrl.trim()
      : undefined;
    if (externalUrl && !isValidWizardExternalUrl(externalUrl)) {
      return { ok: false, error: `步骤 ${id} 的外链仅允许 http:// 或 https:// 协议` };
    }

    const irreversible = Boolean(raw.irreversible) || kind === 'irreversible';
    const boundaryConfirmNote = typeof raw.boundaryConfirmNote === 'string' && raw.boundaryConfirmNote.trim()
      ? raw.boundaryConfirmNote.trim()
      : (irreversible ? '此步骤涉及不可逆变更，执行前请确认目标环境与权限范围无误。' : undefined);

    let secretTarget;
    if (kind === 'secret' || raw.secretTarget !== undefined) {
      if (!isPlainObject(raw.secretTarget)) {
        return { ok: false, error: `密钥步骤 ${id} 必须声明 secretTarget` };
      }
      const forbiddenInTarget = hasForbiddenSecretValueField(raw.secretTarget);
      if (forbiddenInTarget) {
        return {
          ok: false,
          error: `步骤 ${id} 的 secretTarget 严禁包含明文字段 "${forbiddenInTarget}"（密钥零经手红线）`,
        };
      }
      const target = raw.secretTarget.target;
      if (!WIZARD_SECRET_TARGETS.includes(target)) {
        return { ok: false, error: `步骤 ${id} 的写入目标 "${String(target)}" 不受支持` };
      }
      const key = typeof raw.secretTarget.key === 'string' ? raw.secretTarget.key.trim() : '';
      if (!WIZARD_ENV_KEY_RE.test(key)) {
        return { ok: false, error: `步骤 ${id} 的密钥键名 "${key}" 必须符合大写环境变量格式（如 API_TOKEN）` };
      }
      const envFile = target === 'env'
        ? (typeof raw.secretTarget.envFile === 'string' && raw.secretTarget.envFile.trim()
            ? raw.secretTarget.envFile.trim()
            : '.env')
        : undefined;
      if (envFile && !isSafeEnvFilePath(envFile)) {
        return { ok: false, error: `步骤 ${id} 的 .env 路径 "${envFile}" 不合法，仅允许工作区根下 .env 或 .env.<name>` };
      }
      const repo = target === 'gh-secret' && typeof raw.secretTarget.repo === 'string' && raw.secretTarget.repo.trim()
        ? raw.secretTarget.repo.trim()
        : undefined;
      const hint = typeof raw.secretTarget.hint === 'string' && raw.secretTarget.hint.trim()
        ? raw.secretTarget.hint.trim()
        : undefined;
      secretTarget = {
        target,
        key,
        ...(envFile ? { envFile } : {}),
        ...(repo ? { repo } : {}),
        ...(hint ? { hint } : {}),
      };
    }

    let paramField;
    if (kind === 'param' || raw.paramField !== undefined) {
      if (!isPlainObject(raw.paramField)) {
        return { ok: false, error: `参数步骤 ${id} 必须声明 paramField` };
      }
      const key = typeof raw.paramField.key === 'string' ? raw.paramField.key.trim() : '';
      if (!WIZARD_ENV_KEY_RE.test(key)) {
        return { ok: false, error: `步骤 ${id} 的参数键名 "${key}" 不合法` };
      }
      if (SENSITIVE_PARAM_KEY_RE.test(key)) {
        return { ok: false, error: `参数键名 "${key}" 疑似敏感凭证，请改用 secret 步骤走宿主直写` };
      }
      const label = typeof raw.paramField.label === 'string' && raw.paramField.label.trim()
        ? raw.paramField.label.trim()
        : key;
      const defaultValue = typeof raw.paramField.defaultValue === 'string' ? raw.paramField.defaultValue : '';
      paramField = {
        key,
        label,
        defaultValue,
        required: raw.paramField.required !== false,
      };
    }

    const commandPreview = typeof raw.commandPreview === 'string' && raw.commandPreview.trim()
      ? raw.commandPreview.trim()
      : undefined;

    steps.push({
      id,
      title: stepTitle,
      kind,
      description: stepDescription,
      irreversible,
      ...(externalUrl ? { externalUrl } : {}),
      ...(boundaryConfirmNote ? { boundaryConfirmNote } : {}),
      ...(secretTarget ? { secretTarget } : {}),
      ...(paramField ? { paramField } : {}),
      ...(commandPreview ? { commandPreview } : {}),
    });
  }

  return {
    ok: true,
    value: {
      schemaVersion: WIZARD_SCHEMA_VERSION,
      slug,
      title,
      description,
      workItemId,
      reusable,
      steps,
    },
  };
}

function shellSingleQuote(text) {
  return `'${String(text).replace(/'/g, `'\"'\"'`)}'`;
}

/**
 * Render a single-source Bash `template.sh` script from a validated wizard definition.
 * Includes `.env` `.gitignore` hard gate, masked `read -r -s`, `gh secret set` via stdin,
 * and idempotent skip when keys are already configured.
 */
export function renderWizardTemplateSh(definition) {
  const checked = validateWizardDefinition(definition);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const def = checked.value;
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `# Phytory Human Wizard: ${def.title.replace(/\r?\n/g, ' ')}`,
    `# Slug: ${def.slug}`,
    '# Security: Secrets are read via masked prompt and never written to logs or resume state.',
    '',
    'ensure_env_gitignored() {',
    '  local env_file="$1"',
    '  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
    '    if ! git check-ignore -q "$env_file"; then',
    '      echo "[BLOCKED] $env_file 未被 .gitignore 忽略。请先执行以下命令后再重跑：" >&2',
    '      echo "  printf \'\\n%s\\n\' \'$env_file\' >> .gitignore" >&2',
    '      exit 2',
    '    fi',
    '  fi',
    '}',
    '',
    'env_has_key() {',
    '  local env_file="$1"',
    '  local key="$2"',
    '  [[ -f "$env_file" ]] && grep -Eq "^[[:space:]]*${key}=" "$env_file"',
    '}',
    '',
    'write_env_key() {',
    '  local env_file="$1"',
    '  local key="$2"',
    '  local val="$3"',
    '  ensure_env_gitignored "$env_file"',
    '  touch "$env_file"',
    '  chmod 600 "$env_file"',
    '  local tmp_file',
    '  tmp_file="$(mktemp "${env_file}.XXXXXX")"',
    '  chmod 600 "$tmp_file"',
    '  if grep -Eq "^[[:space:]]*${key}=" "$env_file"; then',
    '    grep -Ev "^[[:space:]]*${key}=" "$env_file" > "$tmp_file" || true',
    '  else',
    '    cat "$env_file" > "$tmp_file"',
    '  fi',
    '  printf \'%s=%s\\n\' "$key" "$val" >> "$tmp_file"',
    '  mv "$tmp_file" "$env_file"',
    '}',
    '',
    'confirm_irreversible() {',
    '  local prompt="$1"',
    '  printf \'\\n[边界确认] %s\\n\' "$prompt"',
    '  printf \'输入 YES 确认继续: \'',
    '  local reply=""',
    '  read -r reply',
    '  if [[ "$reply" != "YES" ]]; then',
    '    echo "已取消不可逆步骤。"',
    '    exit 1',
    '  fi',
    '}',
    '',
    `echo ${shellSingleQuote(`=== 人工向导：${def.title} ===`)}`,
    '',
  ];

  def.steps.forEach((step, idx) => {
    const stepNo = idx + 1;
    lines.push(`echo ""`);
    lines.push(`echo ${shellSingleQuote(`[步骤 ${stepNo}/${def.steps.length}] ${step.title}`)}`);
    if (step.description) {
      lines.push(`echo ${shellSingleQuote(`说明：${step.description}`)}`);
    }
    if (step.externalUrl) {
      lines.push(`echo ${shellSingleQuote(`参考链接：${step.externalUrl}`)}`);
    }
    if (step.irreversible) {
      lines.push(`confirm_irreversible ${shellSingleQuote(step.boundaryConfirmNote || step.title)}`);
    }

    if (step.kind === 'secret' && step.secretTarget) {
      const { target, key, envFile = '.env', repo } = step.secretTarget;
      if (target === 'env') {
        lines.push(`if env_has_key ${shellSingleQuote(envFile)} ${shellSingleQuote(key)}; then`);
        lines.push(`  echo ${shellSingleQuote(`已检测到 ${envFile} 中存在 ${key}，自动跳过。`)}`);
        lines.push('else');
        lines.push(`  ensure_env_gitignored ${shellSingleQuote(envFile)}`);
        lines.push(`  printf '%s' ${shellSingleQuote(`请输入 ${key}（输入将隐藏）: `)}`);
        lines.push('  read -r -s SECRET_INPUT');
        lines.push('  echo ""');
        lines.push('  if [[ -z "$SECRET_INPUT" ]]; then');
        lines.push(`    echo ${shellSingleQuote(`${key} 不能为空。`)} >&2`);
        lines.push('    exit 1');
        lines.push('  fi');
        lines.push(`  write_env_key ${shellSingleQuote(envFile)} ${shellSingleQuote(key)} "$SECRET_INPUT"`);
        lines.push('  unset SECRET_INPUT');
        lines.push(`  echo ${shellSingleQuote(`已写入 ${key} 到 ${envFile}（权限 600）。`)}`);
        lines.push('fi');
      } else if (target === 'gh-secret') {
        const repoArgs = repo ? ` --repo ${shellSingleQuote(repo)}` : '';
        lines.push(`printf '%s' ${shellSingleQuote(`请输入 GitHub Secret ${key}（输入将隐藏）: `)}`);
        lines.push('read -r -s SECRET_INPUT');
        lines.push('echo ""');
        lines.push('if [[ -z "$SECRET_INPUT" ]]; then');
        lines.push(`  echo ${shellSingleQuote(`${key} 不能为空。`)} >&2`);
        lines.push('  exit 1');
        lines.push('fi');
        lines.push(`printf '%s' "$SECRET_INPUT" | gh secret set ${shellSingleQuote(key)}${repoArgs}`);
        lines.push('unset SECRET_INPUT');
        lines.push(`echo ${shellSingleQuote(`已通过 gh secret set 写入 ${key}。`)}`);
      } else {
        lines.push(`echo ${shellSingleQuote(`请在 Phytory 桌面端向导抽屉中通过宿主保险库写入 ${key}（本脚本不落盘明文）。`)}`);
      }
    } else if (step.kind === 'param' && step.paramField) {
      const { key, label, defaultValue = '' } = step.paramField;
      lines.push(`printf '%s' ${shellSingleQuote(`请输入参数 ${label} (${key})${defaultValue ? ` [默认: ${defaultValue}]` : ''}: `)}`);
      lines.push('read -r PARAM_INPUT');
      lines.push(`PARAM_VALUE="\${PARAM_INPUT:-${defaultValue.replace(/["$`\\]/g, '')}}"`);
      lines.push(`export ${key}="$PARAM_VALUE"`);
      lines.push(`echo ${shellSingleQuote(`已记录非敏感参数 ${key}。`)}`);
    } else if (step.commandPreview) {
      lines.push(`echo ${shellSingleQuote(`建议命令：${step.commandPreview}`)}`);
      lines.push('printf \'完成后按回车继续... \'');
      lines.push('read -r _');
    } else {
      lines.push('printf \'完成上述人工操作后按回车继续... \'');
      lines.push('read -r _');
    }
    lines.push('');
  });

  lines.push('echo "全部向导步骤已完成。"');
  return `${lines.join('\n')}\n`;
}

/**
 * Strip all plaintext values and return a redacted host receipt safe for LLM context & session logs.
 */
export function buildRedactedWizardReceipt(input) {
  return {
    ok: input?.ok !== false,
    stepId: String(input?.stepId ?? ''),
    key: String(input?.key ?? ''),
    target: String(input?.target ?? ''),
    ...(typeof input?.envFile === 'string' && input.envFile ? { envFile: input.envFile } : {}),
    configured: Boolean(input?.configured ?? true),
    redactedPreview: '••••••••',
    configuredAt: typeof input?.configuredAt === 'string' ? input.configuredAt : new Date().toISOString(),
  };
}

/**
 * Sanitize resume state before writing to `.phytory/runtime/wizards/<slug>/state.json`.
 * Guarantees zero plaintext secrets ever reach disk.
 */
export function sanitizeWizardResumeState(raw) {
  const completedStepIds = Array.isArray(raw?.completedStepIds)
    ? [...new Set(raw.completedStepIds.filter((id) => typeof id === 'string' && WIZARD_STEP_ID_RE.test(id)))]
    : [];
  const secretKeyNames = Array.isArray(raw?.secretKeyNames)
    ? [...new Set(raw.secretKeyNames.filter((k) => typeof k === 'string' && WIZARD_ENV_KEY_RE.test(k)))]
    : [];
  const nonSensitiveParams = {};
  if (isPlainObject(raw?.nonSensitiveParams)) {
    for (const [key, val] of Object.entries(raw.nonSensitiveParams)) {
      if (!WIZARD_ENV_KEY_RE.test(key)) continue;
      if (SENSITIVE_PARAM_KEY_RE.test(key) || FORBIDDEN_SECRET_FIELD_RE.test(key)) continue;
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        nonSensitiveParams[key] = String(val);
      }
    }
  }
  return {
    schemaVersion: WIZARD_SCHEMA_VERSION,
    slug: typeof raw?.slug === 'string' ? raw.slug : 'wizard',
    completedStepIds,
    nonSensitiveParams,
    secretKeyNames,
    reusable: Boolean(raw?.reusable),
    archivedScriptPath: typeof raw?.archivedScriptPath === 'string' ? raw.archivedScriptPath : null,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

/**
 * Reusable preset generator for Ticket #51 (`/software-factory`) external executor onboarding.
 */
export function buildExternalExecutorWizardPreset(executorKind, options = {}) {
  const factorySlug = typeof options.factorySlug === 'string' && options.factorySlug.trim()
    ? slugifyWorkItemTitle(options.factorySlug, 'factory')
    : 'factory';
  const idempotencyKey = typeof options.idempotencyKey === 'string' && options.idempotencyKey.trim()
    ? options.idempotencyKey.trim()
    : 'run_id+input_sha256';
  const workItemId = typeof options.workItemId === 'string' ? options.workItemId : null;

  const executorMeta = {
    docker: {
      title: `接入 Docker 外部执行器（${factorySlug}）`,
      paramKey: 'DOCKER_IMAGE_TAG',
      paramLabel: '容器镜像标签',
      paramDefault: 'ghcr.io/example/pipeline:latest',
      secretKey: 'REGISTRY_PULL_TOKEN',
      secretTarget: 'env',
      url: 'https://docs.docker.com/reference/cli/docker/login/',
      cmd: 'docker pull "$DOCKER_IMAGE_TAG"',
    },
    snakemake: {
      title: `接入 Snakemake 外部管线（${factorySlug}）`,
      paramKey: 'SNAKEMAKE_PROFILE',
      paramLabel: 'Snakemake Profile 名称',
      paramDefault: 'local-readonly',
      secretKey: 'SNAKEMAKE_REMOTE_TOKEN',
      secretTarget: 'env',
      url: 'https://snakemake.readthedocs.io/en/stable/executing/cli.html',
      cmd: 'snakemake --dry-run --profile "$SNAKEMAKE_PROFILE"',
    },
    nextflow: {
      title: `接入 Nextflow 外部管线（${factorySlug}）`,
      paramKey: 'NXF_PROFILE',
      paramLabel: 'Nextflow Profile',
      paramDefault: 'standard',
      secretKey: 'TOWER_ACCESS_TOKEN',
      secretTarget: 'credential-vault',
      url: 'https://www.nextflow.io/docs/latest/config.html',
      cmd: 'nextflow run main.nf -profile "$NXF_PROFILE" -preview',
    },
    slurm: {
      title: `接入 HPC Slurm 集群执行器（${factorySlug}）`,
      paramKey: 'SLURM_PARTITION',
      paramLabel: 'Slurm 计算队列',
      paramDefault: 'cpu-normal',
      secretKey: 'SLURM_API_TOKEN',
      secretTarget: 'env',
      url: 'https://slurm.schedmd.com/sbatch.html',
      cmd: 'sinfo -p "$SLURM_PARTITION"',
    },
    'github-actions': {
      title: `接入 GitHub Actions 流水线（${factorySlug}）`,
      paramKey: 'GH_WORKFLOW_FILE',
      paramLabel: 'Workflow 文件路径',
      paramDefault: '.github/workflows/factory.yml',
      secretKey: 'FACTORY_DISPATCH_TOKEN',
      secretTarget: 'gh-secret',
      url: 'https://docs.github.com/en/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions',
      cmd: 'gh workflow view "$GH_WORKFLOW_FILE"',
    },
  };

  const spec = executorMeta[executorKind] ?? executorMeta.docker;
  return {
    slug: `factory-${executorKind}-${factorySlug}`.slice(0, 56),
    title: spec.title,
    description: `声明式接入 ${executorKind} 执行槽位（幂等键：${idempotencyKey}）。所有密钥经宿主直写，不进入模型上下文。`,
    workItemId,
    reusable: true,
    steps: [
      {
        id: 'review-docs',
        title: `核对 ${executorKind} 权限与只读试跑要求`,
        kind: 'manual',
        description: `按 Start slow 原则先配置只读试跑权限，并确认防重入幂等键 ${idempotencyKey}。`,
        externalUrl: spec.url,
      },
      {
        id: 'set-runtime-param',
        title: `填写 ${spec.paramLabel}`,
        kind: 'param',
        description: '非敏感执行参数可记录到向导续跑状态中。',
        paramField: {
          key: spec.paramKey,
          label: spec.paramLabel,
          defaultValue: spec.paramDefault,
          required: true,
        },
      },
      {
        id: 'configure-secret',
        title: `写入 ${spec.secretKey}`,
        kind: 'secret',
        description: '通过宿主掩码输入框直写凭证，明文不落入会话或断点状态。',
        secretTarget: {
          target: spec.secretTarget,
          key: spec.secretKey,
          ...(spec.secretTarget === 'env' ? { envFile: '.env' } : {}),
        },
      },
      {
        id: 'dry-run-verify',
        title: '执行只读连通性检查',
        kind: 'command',
        description: '确认目标执行器可读且未触发任何写主干或改数据操作。',
        commandPreview: spec.cmd,
      },
    ],
  };
}
