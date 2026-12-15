/**
 * Host runtime registry & read-only sandbox executor for workspace/extension `workflowHooks`
 * (`triageMatchers`, `brake1Validators`, `diagnosticProbes`)
 * (Spec #33, Ticket #44, ADR-0002 / ADR-0004 / ADR-0034).
 *
 * Guarantees:
 *   - `triageMatchers` ONLY emit category hints and never override 5-state roles or out-of-scope memory.
 *   - `brake1Validators` run read-only (`declarative-check` or `command`), return `pass | fail | not_run` +
 *     evidence summary, and snapshot-guard `.phytory/work/`, `.phytory/out-of-scope/`, `.git/hooks/`,
 *     and ledger files before & after execution (blocking + rolling back any unauthorized write).
 *   - `diagnosticProbes` supply read-only Phase 1 repro templates and Phase 4 `[DEBUG-<tag>]` probes.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { normalizeSandboxRelativePath } from '../../packages/workbench-protocols/src/phytory-execution-contract.mjs'
import { redactSensitiveText } from '../../packages/workbench-protocols/src/redaction.mjs'
import {
  detectForbiddenLedgerOrTruthWriteAttempt,
  normalizeBrake1ValidatorOutput,
  validateWorkflowHooks,
} from '../../packages/workbench-protocols/src/workflow-hooks-contract.mjs'
import { buildSanitizedPythonEnv } from './active-tasks-registry.mjs'

const execFileAsync = promisify(execFile)
const MAX_OUTPUT_BYTES = 512 * 1024

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function safeJoinInside(baseDir, rawRelPath) {
  const rel = normalizeSandboxRelativePath(rawRelPath)
  const absBase = resolve(baseDir)
  const absTarget = resolve(absBase, rel)
  if (absTarget !== absBase && !absTarget.startsWith(`${absBase}/`) && !absTarget.startsWith(`${absBase}\\`)) {
    throw new Error(`路径越界：${rawRelPath}`)
  }
  return { rel, absTarget }
}

/**
 * Snapshot protected directories (`.phytory/work`, `.phytory/out-of-scope`, `.git/hooks`,
 * and any SQLite ledger files under workspace root) so any unauthorized mutation by a
 * read-only `brake1Validator` is deterministically detected and rolled back.
 */
async function snapshotProtectedAreas(workspaceRoot) {
  const files = new Map()
  if (!workspaceRoot || !existsSync(workspaceRoot)) return files

  const walk = async (dirPath, depth) => {
    if (depth > 6 || !existsSync(dirPath)) return
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = join(dirPath, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile()) {
        const rel = toPosix(relative(workspaceRoot, full))
        const buf = await readFile(full).catch(() => null)
        if (buf === null) continue
        files.set(rel, {
          absPath: full,
          sha256: createHash('sha256').update(buf).digest('hex'),
          content: buf.length <= 2 * 1024 * 1024 ? buf : null,
        })
      }
    }
  }

  await walk(join(workspaceRoot, '.phytory', 'work'), 0)
  await walk(join(workspaceRoot, '.phytory', 'out-of-scope'), 0)
  await walk(join(workspaceRoot, '.git', 'hooks'), 0)

  const topEntries = await readdir(workspaceRoot, { withFileTypes: true }).catch(() => [])
  for (const entry of topEntries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!/\.sqlite(?:3|-wal)?$/i.test(entry.name)) continue
    const full = join(workspaceRoot, entry.name)
    const buf = await readFile(full).catch(() => null)
    if (buf === null) continue
    const rel = toPosix(relative(workspaceRoot, full))
    files.set(rel, {
      absPath: full,
      sha256: createHash('sha256').update(buf).digest('hex'),
      content: buf.length <= 2 * 1024 * 1024 ? buf : null,
    })
  }

  return files
}

async function detectAndRollbackProtectedMutations(workspaceRoot, beforeSnap) {
  const afterSnap = await snapshotProtectedAreas(workspaceRoot)
  const modifiedPaths = []

  for (const [rel, prev] of beforeSnap.entries()) {
    const next = afterSnap.get(rel)
    if (!next || next.sha256 !== prev.sha256) {
      modifiedPaths.push(rel)
      if (prev.content !== null) {
        await writeFile(prev.absPath, prev.content).catch(() => {})
      }
    }
  }

  for (const [rel, next] of afterSnap.entries()) {
    if (!beforeSnap.has(rel)) {
      modifiedPaths.push(rel)
      await unlink(next.absPath).catch(() => {})
    }
  }

  return modifiedPaths
}

async function executeDeclarativeCheck(validator, ctx) {
  const baseDir = ctx.sliceCwd || ctx.workspaceRoot
  const sourceId = validator.sourceId || 'workspace'
  const meta = {
    id: `${sourceId}:${validator.id}`,
    name: validator.name,
    source: `hook:${sourceId}`,
  }

  if (validator.kind === 'file-no-pattern') {
    const hits = []
    let scanned = 0
    for (const rel of validator.targets ?? []) {
      const { absTarget } = safeJoinInside(baseDir, rel)
      if (!existsSync(absTarget)) continue
      scanned += 1
      const text = await readFile(absTarget, 'utf8')
      if (text.includes(validator.pattern)) {
        hits.push(`${rel} 命中禁用模式 "${validator.pattern}"`)
      }
    }
    if (scanned === 0) {
      return normalizeBrake1ValidatorOutput(
        {
          status: 'not_run',
          summary: `${validator.name} 未找到待扫描目标文件`,
          evidence: `targets=${(validator.targets ?? []).join(', ')}`,
        },
        meta,
      )
    }
    if (hits.length > 0) {
      return normalizeBrake1ValidatorOutput(
        {
          status: 'fail',
          summary: `${validator.name} 未通过（命中 ${hits.length} 处）`,
          evidence: hits.join('；'),
          logs: hits.join('\n'),
        },
        meta,
      )
    }
    return normalizeBrake1ValidatorOutput(
      {
        status: 'pass',
        summary: `${validator.name} 通过`,
        evidence: `已只读扫描 ${scanned} 份文件，未命中 "${validator.pattern}"`,
      },
      meta,
    )
  }

  // file-non-empty
  const missing = []
  for (const rel of validator.targets ?? []) {
    const { absTarget } = safeJoinInside(baseDir, rel)
    const st = await stat(absTarget).catch(() => null)
    if (!st || !st.isFile() || st.size === 0) {
      missing.push(`${rel} 缺失或为空`)
    }
  }
  return normalizeBrake1ValidatorOutput(
    missing.length > 0
      ? {
          status: 'fail',
          summary: `${validator.name} 未通过（${missing.length} 项缺失或为空）`,
          evidence: missing.join('；'),
          logs: missing.join('\n'),
        }
      : {
          status: 'pass',
          summary: `${validator.name} 通过`,
          evidence: `全部 ${(validator.targets ?? []).length} 项声明文件存在且非空`,
        },
    meta,
  )
}

async function executeCommandValidator(validator, ctx, { execFileFn = execFileAsync } = {}) {
  const sourceId = validator.sourceId || 'workspace'
  const meta = {
    id: `${sourceId}:${validator.id}`,
    name: validator.name,
    source: `hook:${sourceId}`,
  }
  const cwd = ctx.sliceCwd || ctx.workspaceRoot
  const timeoutMs = Number.isFinite(validator.timeoutMs) ? validator.timeoutMs : 15_000

  try {
    const { stdout, stderr } = await execFileFn(validator.command, validator.args ?? [], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES,
      env: buildSanitizedPythonEnv({
        PHYTORY_BRAKE1_READONLY: '1',
        PHYTORY_WORKFLOW_HOOK_SOURCE: sourceId,
      }),
    })
    const combined = redactSensitiveText([stdout, stderr].filter(Boolean).join('\n'), {
      workspacePath: ctx.workspaceRoot,
    }).text.trim()

    if (combined.startsWith('{') && combined.endsWith('}')) {
      try {
        const parsed = JSON.parse(combined)
        return normalizeBrake1ValidatorOutput(parsed, meta)
      } catch {
        // Treat plain text stdout as evidence summary
      }
    }

    return normalizeBrake1ValidatorOutput(
      {
        status: 'pass',
        summary: `${validator.name} 通过`,
        ...(combined ? { evidence: combined.slice(0, 400) } : {}),
      },
      meta,
    )
  } catch (error) {
    const rawLogs = [error?.stdout, error?.stderr, error?.message].filter(Boolean).join('\n')
    const cleanLogs = redactSensitiveText(rawLogs, { workspacePath: ctx.workspaceRoot }).text.trim()
    return normalizeBrake1ValidatorOutput(
      {
        status: 'fail',
        summary: `${validator.name} 未通过（退出码 ${error?.code ?? 'error'}）`,
        evidence: cleanLogs.slice(0, 240) || '命令退出非零状态',
        logs: cleanLogs.slice(0, 1500),
      },
      meta,
    )
  }
}

/**
 * Create an isolated runtime registry for declarative `workflowHooks`.
 */
export function createWorkflowHooksRegistry(entries = [], options = {}) {
  const execFileFn = typeof options.execFileFn === 'function' ? options.execFileFn : execFileAsync
  const bySource = new Map()

  const registerValidatedHooks = (sourceId, sourceName, hooks) => {
    if (typeof sourceId !== 'string' || !sourceId.trim() || !hooks) return
    const cleanId = sourceId.trim()
    bySource.set(cleanId, {
      sourceId: cleanId,
      sourceName: typeof sourceName === 'string' && sourceName.trim() ? sourceName.trim() : cleanId,
      hooks,
    })
  }

  const ingestEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return
    const rawId = typeof entry.sourceId === 'string' && entry.sourceId.trim()
      ? entry.sourceId.trim()
      : (typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : '')
    if (!rawId) return
    const rawHooks = entry.workflowHooks ?? (
      (entry.triageMatchers || entry.brake1Validators || entry.diagnosticProbes) ? entry : null
    )
    if (!rawHooks) return
    const validated = validateWorkflowHooks(rawHooks, { sourceId: rawId })
    if (!validated.ok) return
    registerValidatedHooks(rawId, entry.sourceName ?? entry.name, validated.hooks)
  }

  for (const entry of Array.isArray(entries) ? entries : []) {
    ingestEntry(entry)
  }

  return {
    registerValidatedHooks,

    registerExtensions(extensions = []) {
      for (const ext of Array.isArray(extensions) ? extensions : []) {
        ingestEntry(ext)
      }
    },

    clear() {
      bySource.clear()
    },

    summary() {
      const sources = []
      for (const entry of bySource.values()) {
        sources.push({
          sourceId: entry.sourceId,
          sourceName: entry.sourceName,
          triageMatchers: entry.hooks.triageMatchers.length,
          brake1Validators: entry.hooks.brake1Validators.length,
          diagnosticProbes: entry.hooks.diagnosticProbes.length,
        })
      }
      return sources
    },

    getTriageMatchers(extraMatchers = []) {
      const out = []
      for (const entry of bySource.values()) {
        for (const matcher of entry.hooks.triageMatchers) {
          out.push({
            id: matcher.id,
            sourceId: entry.sourceId,
            sourceName: entry.sourceName,
            category: matcher.category,
            keywords: [...matcher.keywords],
            ...(matcher.hint ? { hint: matcher.hint } : {}),
            ...(matcher.label ? { label: matcher.label } : {}),
          })
        }
      }
      if (Array.isArray(extraMatchers)) {
        for (const extra of extraMatchers) {
          if (extra && typeof extra === 'object') out.push(extra)
        }
      }
      return out
    },

    buildBrake1Validators() {
      const runners = []
      for (const entry of bySource.values()) {
        for (const validator of entry.hooks.brake1Validators) {
          const fullId = `${entry.sourceId}:${validator.id}`
          const sourceTag = `hook:${entry.sourceId}`
          runners.push({
            id: fullId,
            name: validator.name,
            source: sourceTag,
            async run(ctx) {
              const beforeSnap = await snapshotProtectedAreas(ctx.workspaceRoot)
              let result
              if (validator.mode === 'declarative-check') {
                result = await executeDeclarativeCheck(validator, ctx)
              } else if (validator.mode === 'command') {
                result = await executeCommandValidator(validator, ctx, { execFileFn })
              } else {
                result = normalizeBrake1ValidatorOutput(
                  { status: 'not_run', summary: `未识别的校验模式：${validator.mode}` },
                  { id: fullId, name: validator.name, source: sourceTag },
                )
              }

              const modifiedPaths = await detectAndRollbackProtectedMutations(ctx.workspaceRoot, beforeSnap)
              if (modifiedPaths.length > 0) {
                const check = detectForbiddenLedgerOrTruthWriteAttempt({ modifiedPaths })
                return normalizeBrake1ValidatorOutput(
                  {
                    status: 'fail',
                    summary: check.reason || `拦截到只读校验器 ${fullId} 修改受保护路径并已回滚`,
                    evidence: `已拦截并恢复：${modifiedPaths.join(', ')}`,
                    logs: `Blocked unauthorized write to: ${modifiedPaths.join(', ')}`,
                  },
                  { id: fullId, name: validator.name, source: sourceTag },
                )
              }

              return result
            },
          })
        }
      }
      return runners
    },

    getDiagnosticProbes({ phase = null } = {}) {
      const out = []
      for (const entry of bySource.values()) {
        for (const probe of entry.hooks.diagnosticProbes) {
          if (phase !== null && phase !== undefined && probe.phase !== Number(phase)) continue
          out.push({
            ...probe,
            sourceId: entry.sourceId,
            sourceName: entry.sourceName,
          })
        }
      }
      return out
    },
  }
}
