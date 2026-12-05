/**
 * Host runtime registry & read-only sandbox executor for Domain Pack `workflowHooks`
 * (`triageMatchers`, `brake1Validators`, `diagnosticProbes`)
 * (Spec #33, Ticket #44, ADR-0002 / ADR-0004).
 *
 * Guarantees:
 *   - `triageMatchers` ONLY emit category hints and never override 5-state roles or out-of-scope memory.
 *   - `brake1Validators` run read-only in sandbox or managed sidecar, return `pass | fail | not_run` +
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
import { buildSanitizedPythonEnv, getSharedSidecarEndpoints } from './active-tasks-registry.mjs'

const execFileAsync = promisify(execFile)
const MAX_OUTPUT_BYTES = 512 * 1024
const SHARED_HOOKS_SYMBOL = Symbol.for('phytory.domainWorkflowHooks')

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

  // Also capture any root-level ledger sqlite files if present in workspace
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

  // Detect modified or deleted files from beforeSnap
  for (const [rel, prev] of beforeSnap.entries()) {
    const next = afterSnap.get(rel)
    if (!next || next.sha256 !== prev.sha256) {
      modifiedPaths.push(rel)
      if (prev.content !== null) {
        await writeFile(prev.absPath, prev.content).catch(() => {})
      }
    }
  }

  // Detect newly created files inside protected areas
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
  const meta = {
    id: `${validator.packId}:${validator.id}`,
    name: validator.name,
    source: `pack:${validator.packId}`,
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
  const meta = {
    id: `${validator.packId}:${validator.id}`,
    name: validator.name,
    source: `pack:${validator.packId}`,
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
        PHYTORY_WORKFLOW_HOOK_PACK: validator.packId,
      }),
    })
    const combined = redactSensitiveText([stdout, stderr].filter(Boolean).join('\n'), {
      workspacePath: ctx.workspaceRoot,
    }).text.trim()

    // Allow command validators to emit structured JSON `{ status, summary, evidence }`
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

async function executeSidecarValidator(validator, ctx, { sidecarEndpoints, fetchFn }) {
  const meta = {
    id: `${validator.packId}:${validator.id}`,
    name: validator.name,
    source: `pack:${validator.packId}:sidecar`,
  }
  const endpoints = sidecarEndpoints ?? getSharedSidecarEndpoints()
  const ep = endpoints?.get?.(validator.packId)
  const baseUrl = typeof ep === 'string' ? ep : ep?.baseUrl
  const epStatus = typeof ep === 'object' && ep ? ep.status : (baseUrl ? 'ready' : 'stopped')
  if (!baseUrl || epStatus !== 'ready') {
    const summaryByStatus = {
      starting: `受管 sidecar（${validator.packId}）正在启动中，本次跳过只读校验`,
      restarting: `受管 sidecar（${validator.packId}）正在退避重启中，本次跳过只读校验`,
      degraded: `受管 sidecar（${validator.packId}）已降级/熔断，本次跳过只读校验`,
      circuit_open: `受管 sidecar（${validator.packId}）已降级/熔断，本次跳过只读校验`,
      stopped: `受管 sidecar（${validator.packId}）未启动或已停止，本次跳过只读校验`,
    }
    const evidenceByStatus = {
      starting: 'sidecar_starting',
      restarting: 'sidecar_restarting',
      degraded: 'sidecar_degraded',
      circuit_open: 'sidecar_degraded',
      stopped: 'sidecar_not_ready',
    }
    return normalizeBrake1ValidatorOutput(
      {
        status: 'not_run',
        summary: summaryByStatus[epStatus] || `受管 sidecar（${validator.packId}）未就绪，本次跳过只读校验`,
        evidence: evidenceByStatus[epStatus] || 'sidecar_not_ready',
      },
      meta,
    )
  }

  const targetUrl = `${baseUrl.replace(/\/+$/, '')}${validator.endpoint}`
  const method = validator.method === 'GET' ? 'GET' : 'POST'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), validator.timeoutMs ?? 15_000)

  try {
    const res = await fetchFn(targetUrl, {
      method,
      signal: controller.signal,
      headers: {
        'x-phytory-brake1-readonly': '1',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method === 'POST'
        ? {
            body: JSON.stringify({
              readOnly: true,
              sliceCwd: ctx.sliceCwd,
              workspaceRoot: ctx.workspaceRoot,
              outputs: ctx.outputs ?? [],
              slice: ctx.slice ? { id: ctx.slice.id, title: ctx.slice.title } : null,
            }),
          }
        : {}),
    })
    const payload = await res.json().catch(() => null)
    if (!res.ok) {
      return normalizeBrake1ValidatorOutput(
        {
          status: 'fail',
          summary: `${validator.name} sidecar 返回 HTTP ${res.status}`,
          logs: payload?.error ? String(payload.error) : `HTTP ${res.status}`,
        },
        meta,
      )
    }
    return normalizeBrake1ValidatorOutput(payload, meta)
  } catch (error) {
    const msg = redactSensitiveText(error instanceof Error ? error.message : String(error), {
      workspacePath: ctx.workspaceRoot,
    }).text
    return normalizeBrake1ValidatorOutput(
      {
        status: 'fail',
        summary: `${validator.name} sidecar 只读校验失败：${msg}`,
        logs: msg,
      },
      meta,
    )
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Create an isolated runtime registry for domain pack `workflowHooks`.
 */
export function createWorkflowHooksRegistry(domainExtensions = [], options = {}) {
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : globalThis.fetch
  const execFileFn = typeof options.execFileFn === 'function' ? options.execFileFn : execFileAsync
  const sidecarEndpoints = options.sidecarEndpoints ?? null
  const byPack = new Map()

  const ingestExtension = (ext) => {
    if (!ext || typeof ext !== 'object' || typeof ext.id !== 'string' || !ext.id.trim()) return
    const rawHooks = ext.workflowHooks ?? ext.descriptor?.workflowHooks
    if (!rawHooks) return
    const validated = validateWorkflowHooks(rawHooks, {
      packId: ext.id.trim(),
      hasSidecar: true,
      requireDeclaredSidecar: false,
    })
    if (!validated.ok) return
    byPack.set(ext.id.trim(), {
      packId: ext.id.trim(),
      packName: typeof ext.name === 'string' && ext.name.trim() ? ext.name.trim() : ext.id.trim(),
      hooks: validated.hooks,
    })
  }

  for (const ext of Array.isArray(domainExtensions) ? domainExtensions : []) {
    ingestExtension(ext)
  }

  return {
    registerExtensions(extensions = []) {
      for (const ext of Array.isArray(extensions) ? extensions : []) {
        ingestExtension(ext)
      }
    },

    clear() {
      byPack.clear()
    },

    summary() {
      const packs = []
      for (const entry of byPack.values()) {
        packs.push({
          packId: entry.packId,
          packName: entry.packName,
          triageMatchers: entry.hooks.triageMatchers.length,
          brake1Validators: entry.hooks.brake1Validators.length,
          diagnosticProbes: entry.hooks.diagnosticProbes.length,
        })
      }
      return packs
    },

    /**
     * Collect all declarative `triageMatchers` (category hints ONLY; never overrides 5-state or out-of-scope).
     */
    getTriageMatchers(extraMatchers = []) {
      const out = []
      for (const entry of byPack.values()) {
        for (const matcher of entry.hooks.triageMatchers) {
          out.push({
            id: matcher.id,
            packId: entry.packId,
            packName: entry.packName,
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

    /**
     * Compile all declarative `brake1Validators` into read-only sandbox runners compatible with `#41`.
     * Enforces pre/post filesystem snapshot guards blocking & rolling back any truth/ledger/hook writes.
     */
    buildBrake1Validators() {
      const runners = []
      for (const entry of byPack.values()) {
        for (const validator of entry.hooks.brake1Validators) {
          const fullId = `${entry.packId}:${validator.id}`
          runners.push({
            id: fullId,
            name: validator.name,
            source: `pack:${entry.packId}`,
            async run(ctx) {
              const beforeSnap = await snapshotProtectedAreas(ctx.workspaceRoot)
              let result
              if (validator.mode === 'declarative-check') {
                result = await executeDeclarativeCheck(validator, ctx)
              } else if (validator.mode === 'command') {
                result = await executeCommandValidator(validator, ctx, { execFileFn })
              } else if (validator.mode === 'sidecar') {
                result = await executeSidecarValidator(validator, ctx, { sidecarEndpoints, fetchFn })
              } else {
                result = normalizeBrake1ValidatorOutput(
                  { status: 'not_run', summary: `未识别的校验模式：${validator.mode}` },
                  { id: fullId, name: validator.name, source: `pack:${entry.packId}` },
                )
              }

              // Post-execution write guard: intercept & roll back any mutation to truth store, .git/hooks, or ledgers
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
                  { id: fullId, name: validator.name, source: `pack:${entry.packId}` },
                )
              }

              return result
            },
          })
        }
      }
      return runners
    },

    /**
     * Collect declarative `diagnosticProbes` for Diagnostic Loop Phase 1 (repro templates) and Phase 4 (`[DEBUG-<tag>]`).
     */
    getDiagnosticProbes({ phase = null } = {}) {
      const out = []
      for (const entry of byPack.values()) {
        for (const probe of entry.hooks.diagnosticProbes) {
          if (phase !== null && phase !== undefined && probe.phase !== Number(phase)) continue
          out.push({
            ...probe,
            packId: entry.packId,
            packName: entry.packName,
          })
        }
      }
      return out
    },
  }
}

export function getSharedWorkflowHooksRegistry() {
  if (!globalThis[SHARED_HOOKS_SYMBOL]) {
    globalThis[SHARED_HOOKS_SYMBOL] = createWorkflowHooksRegistry([])
  }
  return globalThis[SHARED_HOOKS_SYMBOL]
}

export function registerDomainPackWorkflowHooks(domainExtensions = []) {
  const registry = getSharedWorkflowHooksRegistry()
  registry.registerExtensions(domainExtensions)
  return registry
}

export function clearSharedWorkflowHooks() {
  const registry = getSharedWorkflowHooksRegistry()
  registry.clear()
}
