import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { getSharedActiveTasksRegistry } from './active-tasks-registry.mjs'
import {
  FORMA_SUBCOMMANDS,
  FORMA_TOOL_NAME,
  assertDirectChildSegment,
  buildFormaTool,
  buildSanitizedFormaEnv,
  execFormaSubprocess,
  isPathInsideRoot,
  registerFormaTool,
  resolveFormaBinary,
} from './forma-tool.mjs'

function makeTempDir(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

function makeFakeExecFile({
  exitCode = 0,
  stdout = null,
  stderr = '',
  writeOutputs = true,
  onCall = null,
  error = null,
} = {}) {
  const calls = []
  const fn = async (bin, argv, execOpts) => {
    calls.push({ bin, argv: [...argv], execOpts })
    if (onCall) await onCall({ bin, argv, execOpts })
    if (error) throw error
    if (writeOutputs && exitCode === 0) {
      for (let i = 0; i < argv.length - 1; i += 1) {
        const flag = argv[i]
        if (flag === '--out' || flag === '--render' || flag === '--draw') {
          writeFileSync(argv[i + 1], `fake-output:${flag}`, 'utf8')
        }
      }
    }
    const resolvedStdout = stdout !== null
      ? stdout
      : JSON.stringify({ ok: exitCode === 0, subcommand: argv[0], triangles: 12 })
    return { exitCode, stdout: resolvedStdout, stderr, timedOut: false, signal: null }
  }
  return { fn, calls }
}

function writeExecutableStub(filePath, content = '#!/bin/sh\necho stub\n') {
  writeFileSync(filePath, content, 'utf8')
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
}

test('resolveFormaBinary follows ADR-0021 priority (configured -> .build/runtime/forma -> PHYTORY_FORMA_BIN -> PATH -> unavailable) and rejects forma-mcp, symlinks, non-files, non-exec, and Windows .cmd/.bat', () => {
  const root = makeTempDir('forma-resolve-')
  try {
    const devRuntimeDir = join(root, '.build', 'runtime', 'forma')
    const devRuntimeBin = join(devRuntimeDir, process.platform === 'win32' ? 'forma.exe' : 'forma')
    const envDir = join(root, 'env-bin')
    const envBin = join(envDir, process.platform === 'win32' ? 'forma.exe' : 'forma')
    const pathDir = join(root, 'fake-bin')
    const pathBin = join(pathDir, process.platform === 'win32' ? 'forma.exe' : 'forma')
    mkdirSync(devRuntimeDir, { recursive: true })
    mkdirSync(envDir, { recursive: true })
    mkdirSync(pathDir, { recursive: true })
    writeExecutableStub(devRuntimeBin)
    writeExecutableStub(envBin)
    writeExecutableStub(pathBin)

    // 1. options.formaBin wins over everything
    const r1 = resolveFormaBinary({
      formaBin: '/configured/forma',
      repoRoot: root,
      env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
    })
    assert.deepEqual(r1, { executable: '/configured/forma', binaryMode: 'configured' })

    // 1b. options.formaBin pointing to forma-mcp / forma-mcp.exe is rejected fail-closed
    assert.deepEqual(
      resolveFormaBinary({
        formaBin: '/configured/forma-mcp',
        repoRoot: root,
        env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
      }),
      { executable: null, binaryMode: 'unavailable' },
    )
    assert.deepEqual(
      resolveFormaBinary({
        formaBin: 'C:\\tools\\forma-mcp.exe',
        platform: 'win32',
        repoRoot: root,
        env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
      }),
      { executable: null, binaryMode: 'unavailable' },
    )

    // 2. .build/runtime/forma/<exe> wins over PHYTORY_FORMA_BIN and PATH (ADR-0021 §4)
    const r2 = resolveFormaBinary({
      repoRoot: root,
      env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
    })
    assert.deepEqual(r2, { executable: devRuntimeBin, binaryMode: 'dev-runtime' })

    // 2b. .build/runtime/forma/ rejects stray forma-mcp and symlinked executable
    const strayMcp = join(devRuntimeDir, 'forma-mcp')
    writeExecutableStub(strayMcp)
    assert.deepEqual(
      resolveFormaBinary({
        repoRoot: root,
        env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
      }),
      { executable: envBin, binaryMode: 'env' },
    )
    rmSync(strayMcp, { force: true })

    rmSync(devRuntimeBin, { force: true })
    symlinkSync(envBin, devRuntimeBin)
    assert.deepEqual(
      resolveFormaBinary({
        repoRoot: root,
        env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
      }),
      { executable: envBin, binaryMode: 'env' },
    )
    rmSync(devRuntimeBin, { force: true })

    // 3. PHYTORY_FORMA_BIN wins over PATH when .build/runtime/forma is absent
    const r3 = resolveFormaBinary({
      repoRoot: root,
      env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
    })
    assert.deepEqual(r3, { executable: envBin, binaryMode: 'env' })

    // 3b. PHYTORY_FORMA_BIN rejects forma-mcp, missing paths, and directories (falls through to PATH)
    const mcpEnvBin = join(envDir, 'forma-mcp')
    writeExecutableStub(mcpEnvBin)
    for (const badEnvBin of [mcpEnvBin, join(root, 'missing', 'forma'), envDir]) {
      assert.deepEqual(
        resolveFormaBinary({
          repoRoot: root,
          env: { PHYTORY_FORMA_BIN: badEnvBin, PATH: pathDir },
        }),
        { executable: pathBin, binaryMode: 'system-path' },
      )
    }

    // 4. system PATH fallback rejects directories and non-executable POSIX files named `forma`
    const dirNamedFormaRoot = join(root, 'dir-named-forma')
    mkdirSync(join(dirNamedFormaRoot, process.platform === 'win32' ? 'forma.exe' : 'forma'), { recursive: true })
    const nonExecDir = join(root, 'non-exec-bin')
    mkdirSync(nonExecDir, { recursive: true })
    if (process.platform !== 'win32') {
      const nonExecForma = join(nonExecDir, 'forma')
      writeFileSync(nonExecForma, '#!/bin/sh\necho noexec\n', 'utf8')
      chmodSync(nonExecForma, 0o644)
    }
    const pathSep = process.platform === 'win32' ? ';' : ':'
    assert.deepEqual(
      resolveFormaBinary({
        repoRoot: root,
        env: { PATH: [dirNamedFormaRoot, nonExecDir, pathDir].join(pathSep) },
      }),
      { executable: pathBin, binaryMode: 'system-path' },
    )
    assert.deepEqual(
      resolveFormaBinary({
        repoRoot: root,
        env: { PATH: [dirNamedFormaRoot, nonExecDir].join(pathSep) },
      }),
      { executable: null, binaryMode: 'unavailable' },
    )

    // 4b. Windows PATH searches strictly `forma.exe` (never `.cmd`/`.bat`) and rejects `forma-mcp.exe`
    const winBadDir = join(root, 'win-bad')
    const winGoodDir = join(root, 'win-good')
    mkdirSync(winBadDir, { recursive: true })
    mkdirSync(winGoodDir, { recursive: true })
    writeFileSync(join(winBadDir, 'forma.cmd'), '@echo off\r\n', 'utf8')
    writeFileSync(join(winBadDir, 'forma.bat'), '@echo off\r\n', 'utf8')
    writeFileSync(join(winBadDir, 'forma-mcp.exe'), 'MZ-mcp', 'utf8')
    assert.deepEqual(
      resolveFormaBinary({
        platform: 'win32',
        repoRoot: root,
        env: { PATH: winBadDir },
      }),
      { executable: null, binaryMode: 'unavailable' },
    )
    const winExe = join(winGoodDir, 'forma.exe')
    writeFileSync(winExe, 'MZ-forma', 'utf8')
    assert.deepEqual(
      resolveFormaBinary({
        platform: 'win32',
        repoRoot: root,
        env: { PATH: `${winBadDir};${winGoodDir}` },
      }),
      { executable: winExe, binaryMode: 'system-path' },
    )

    // 4c. whichFn returning forma-mcp or Windows .cmd/.bat is rejected
    assert.deepEqual(
      resolveFormaBinary({
        repoRoot: root,
        env: {},
        whichFn: () => '/usr/local/bin/forma-mcp',
      }),
      { executable: null, binaryMode: 'unavailable' },
    )
    assert.deepEqual(
      resolveFormaBinary({
        platform: 'win32',
        repoRoot: root,
        env: {},
        whichFn: () => 'C:\\tools\\forma.cmd',
      }),
      { executable: null, binaryMode: 'unavailable' },
    )

    // 5. unavailable when nothing exists
    const r5 = resolveFormaBinary({
      repoRoot: root,
      env: { PATH: join(root, 'empty-dir') },
    })
    assert.deepEqual(r5, { executable: null, binaryMode: 'unavailable' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('run_forma exposes canonical subcommand schema (without action or workspace_id) and returns actionable unavailable payload', async () => {
  const root = makeTempDir('forma-unavail-')
  try {
    const tool = buildFormaTool({
      repoRoot: root,
      env: { PATH: join(root, 'nonexistent') },
    })
    assert.equal(tool.name, FORMA_TOOL_NAME)
    assert.deepEqual(FORMA_SUBCOMMANDS, ['eval', 'render', 'draw', 'inspect', 'lint', 'spec'])
    assert.deepEqual(tool.parameters.required, ['subcommand'])
    assert.deepEqual(tool.parameters.properties.subcommand.enum, ['eval', 'render', 'draw', 'inspect', 'lint', 'spec'])
    assert.equal(Object.hasOwn(tool.parameters.properties, 'action'), false)
    assert.equal(Object.hasOwn(tool.parameters.properties, 'workspace_id'), false)

    // Missing subcommand or legacy action-only args fail closed
    await assert.rejects(() => tool.execute({}), /subcommand/i)
    await assert.rejects(() => tool.execute({ action: 'spec' }), /subcommand/i)

    const res = await tool.execute({ subcommand: 'spec', dialect: 'pipe' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.equal(res.subcommand, 'spec')
    assert.equal(res.exitCode, null)
    assert.match(res.error, /node scripts\/build_forma_runtime\.mjs/)
    assert.match(res.error, /PHYTORY_FORMA_BIN/)
    assert.deepEqual(res.exportedPaths, [])
    assert.deepEqual(res.artifacts, [])
    assert.deepEqual(res.readFiles, [])
    assert.equal(res.provenance.engine, 'forma')
    assert.equal(res.provenance.binaryMode, 'unavailable')

    // ENOENT from execFileFn also degrades to actionable unavailable payload (no raw ENOENT stack)
    const enoentErr = Object.assign(new Error('spawn /missing/forma ENOENT'), { code: 'ENOENT' })
    const enoentTool = buildFormaTool({
      formaBin: '/missing/forma',
      execFileFn: async () => { throw enoentErr },
    })
    const res2 = await enoentTool.execute({ subcommand: 'spec' })
    assert.equal(res2.ok, false)
    assert.equal(res2.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.match(res2.error, /node scripts\/build_forma_runtime\.mjs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('run_forma builds exact v0.4.6 argv for eval, lint, render, draw (with unit/strict/dialect), inspect, and spec, and preserves eval --no-strict exports', async () => {
  const ws = makeTempDir('forma-ws-actions-')
  try {
    const scriptRel = 'models/支架 1.forma'
    const meshRel = 'models/existing.glb'
    mkdirSync(join(ws, 'models'), { recursive: true })
    writeFileSync(join(ws, scriptRel), 'box(10, 20, 30)\n', 'utf8')
    writeFileSync(join(ws, meshRel), 'glTF-stub', 'utf8')

    // 1. eval with inline code + out + render + draw + flags
    const evalExec = makeFakeExecFile()
    const tool = buildFormaTool({
      formaBin: '/virtual/forma',
      workspaceDir: ws,
      execFileFn: evalExec.fn,
    })
    const inlineCode = '// 中文注释 "quotes" & $(shell)\ncube = box(10, 10, 10)\n'
    const evalRes = await tool.execute({
      subcommand: 'eval',
      code: inlineCode,
      scene: true,
      out: 'outputs/bracket.glb',
      render: 'outputs/bracket_iso.png',
      view: 'iso',
      size: 512,
      draw: 'outputs/bracket_blueprint.svg',
      unit: 'mm',
      strict: false,
      critique: true,
      raw_box: true,
      dialect: 'pipe',
    })
    assert.equal(evalRes.ok, true)
    assert.equal(evalRes.subcommand, 'eval')
    assert.equal(evalRes.manifoldOk, true)
    assert.equal(evalRes.workspaceBound, true)
    assert.equal(evalRes.noFs, false)
    assert.equal(evalRes.exitCode, 0)
    assert.deepEqual(evalRes.exportedPaths, [
      'outputs/bracket.glb',
      'outputs/bracket_iso.png',
      'outputs/bracket_blueprint.svg',
    ])
    assert.deepEqual(evalRes.artifacts, [
      { path: 'outputs/bracket.glb', kind: 'mesh', format: 'glb' },
      { path: 'outputs/bracket_iso.png', kind: 'render', format: 'png' },
      { path: 'outputs/bracket_blueprint.svg', kind: 'drawing', format: 'svg' },
    ])
    assert.deepEqual(evalRes.readFiles, [])
    assert.equal(evalRes.provenance.engine, 'forma')
    assert.equal(evalRes.provenance.binaryMode, 'configured')
    assert.equal(existsSync(join(ws, 'outputs', 'bracket.glb')), true)

    const call0 = evalExec.calls[0]
    assert.equal(call0.bin, '/virtual/forma')
    assert.equal(call0.execOpts.shell, false)
    assert.equal(call0.execOpts.input, inlineCode)
    assert.equal(call0.execOpts.cwd, ws)
    assert.deepEqual(call0.argv, [
      'eval',
      '--scene',
      '--out', join(ws, 'outputs', 'bracket.glb'),
      '--render', join(ws, 'outputs', 'bracket_iso.png'),
      '--view', 'iso',
      '--size', '512',
      '--draw', join(ws, 'outputs', 'bracket_blueprint.svg'),
      '--unit', 'mm',
      '--no-strict',
      '--allow-import-dir', ws,
      '--critique',
      '--raw-box',
      '--json',
      '--dialect', 'pipe',
      '-',
    ])

    // 1b. eval --no-strict with exitCode === 0 and report.ok === false keeps ok:true & exports intact
    const nonStrictExec = makeFakeExecFile({
      exitCode: 0,
      stdout: JSON.stringify({ ok: false, non_manifold_edges: 4, triangles: 24 }),
    })
    const nonStrictTool = buildFormaTool({
      formaBin: '/virtual/forma',
      workspaceDir: ws,
      execFileFn: nonStrictExec.fn,
    })
    const nonStrictRes = await nonStrictTool.execute({
      subcommand: 'eval',
      file: scriptRel,
      strict: false,
      out: 'outputs/nonstrict.glb',
      render: 'outputs/nonstrict.png',
    })
    assert.equal(nonStrictRes.ok, true)
    assert.equal(nonStrictRes.manifoldOk, false)
    assert.equal(nonStrictRes.exitCode, 0)
    assert.equal(nonStrictRes.error, undefined)
    assert.deepEqual(nonStrictRes.report, { ok: false, non_manifold_edges: 4, triangles: 24 })
    assert.deepEqual(nonStrictRes.exportedPaths, ['outputs/nonstrict.glb', 'outputs/nonstrict.png'])
    assert.deepEqual(nonStrictRes.artifacts, [
      { path: 'outputs/nonstrict.glb', kind: 'mesh', format: 'glb' },
      { path: 'outputs/nonstrict.png', kind: 'render', format: 'png' },
    ])
    assert.deepEqual(nonStrictRes.readFiles, [scriptRel])

    // 2. lint reading workspace file with CJK + space
    const lintRes = await tool.execute({
      subcommand: 'lint',
      file: scriptRel,
      unit: 'mm',
      strict: true,
      dialect: 'compact',
    })
    assert.equal(lintRes.ok, true)
    assert.deepEqual(lintRes.readFiles, [scriptRel])
    assert.deepEqual(lintRes.exportedPaths, [])
    assert.deepEqual(evalExec.calls[1].argv, [
      'lint',
      '--unit', 'mm',
      '--strict',
      '--allow-import-dir', ws,
      '--json',
      '--dialect', 'compact',
      join(ws, scriptRel),
    ])

    // 3. render subcommand forwards unit, strict (--no-strict), and dialect on v0.4.6
    const renderRes = await tool.execute({
      subcommand: 'render',
      code: 'box(1,1,1)',
      scene: true,
      unit: 'mm',
      strict: false,
      dialect: 'compact',
      view: 'quad',
      size: 256,
      out: 'previews/quad.png',
    })
    assert.equal(renderRes.ok, true)
    assert.deepEqual(renderRes.exportedPaths, ['previews/quad.png'])
    assert.deepEqual(evalExec.calls[2].argv, [
      'render',
      '--scene',
      '--unit', 'mm',
      '--no-strict',
      '--allow-import-dir', ws,
      '--size', '256',
      '--view', 'quad',
      '--out', join(ws, 'previews', 'quad.png'),
      '--dialect', 'compact',
      '-',
    ])

    // 4. draw subcommand forwards unit, strict (--strict), and dialect on v0.4.6
    const drawRes = await tool.execute({
      subcommand: 'draw',
      file: scriptRel,
      unit: 'cm',
      strict: true,
      dialect: 'pipe',
      out: 'previews/sheet.svg',
    })
    assert.equal(drawRes.ok, true)
    assert.deepEqual(drawRes.exportedPaths, ['previews/sheet.svg'])
    assert.deepEqual(drawRes.readFiles, [scriptRel])
    assert.deepEqual(evalExec.calls[3].argv, [
      'draw',
      '--unit', 'cm',
      '--strict',
      '--allow-import-dir', ws,
      '--out', join(ws, 'previews', 'sheet.svg'),
      '--dialect', 'pipe',
      join(ws, scriptRel),
    ])

    // 5. inspect subcommand
    const inspectRes = await tool.execute({
      subcommand: 'inspect',
      file: meshRel,
      unit: 'mm',
      yup: false,
    })
    assert.equal(inspectRes.ok, true)
    assert.equal(inspectRes.inspectedPath, meshRel)
    assert.deepEqual(inspectRes.readFiles, [meshRel])
    assert.deepEqual(inspectRes.exportedPaths, [])
    assert.deepEqual(evalExec.calls[4].argv, [
      'inspect',
      '--unit', 'mm',
      '--no-yup',
      '--json',
      join(ws, meshRel),
    ])

    // 6. spec subcommand
    const specExec = makeFakeExecFile({ stdout: 'Forma-Pipe grammar reference', writeOutputs: false })
    const specTool = buildFormaTool({
      formaBin: '/virtual/forma',
      execFileFn: specExec.fn,
    })
    const specRes = await specTool.execute({
      subcommand: 'spec',
      dialect: 'pipe',
      topic: 'deform',
      gbnf: true,
    })
    assert.equal(specRes.ok, true)
    assert.equal(specRes.stdout, 'Forma-Pipe grammar reference')
    assert.equal(specRes.report, null)
    assert.deepEqual(specExec.calls[0].argv, ['spec', '--dialect', 'pipe', '--topic', 'deform', '--gbnf'])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('run_forma strips model API secrets, sets PHYTORY_FORMA_BIN without mutating PATH, and manages active task lifecycle', async () => {
  const prevEnv = {
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    MAGPIE_API_KEY: process.env.MAGPIE_API_KEY,
    MAGPIE_GATEWAY_KEY: process.env.MAGPIE_GATEWAY_KEY,
    CUSTOM_ACCESS_TOKEN: process.env.CUSTOM_ACCESS_TOKEN,
    SESSION_SECRET: process.env.SESSION_SECRET,
    PATH: process.env.PATH,
  }
  try {
    process.env.DEEPSEEK_API_KEY = 'sk-deepseek-leak'
    process.env.OPENAI_API_KEY = 'sk-openai-leak'
    process.env.ANTHROPIC_API_KEY = 'sk-anthropic-leak'
    process.env.MAGPIE_API_KEY = 'sk-magpie-leak'
    process.env.MAGPIE_GATEWAY_KEY = 'gw-magpie-leak'
    process.env.CUSTOM_ACCESS_TOKEN = 'tok-leak'
    process.env.SESSION_SECRET = 'sec-leak'

    const sanitized = buildSanitizedFormaEnv(
      { OPENAI_API_KEY: 'override-leak', CUSTOM_SAFE_FLAG: 'yes' },
      { formaBin: '/opt/forma/forma' },
    )
    assert.equal(sanitized.PATH, process.env.PATH ?? '')
    assert.equal(sanitized.PHYTORY_FORMA_BIN, '/opt/forma/forma')
    assert.equal(sanitized.CUSTOM_SAFE_FLAG, 'yes')
    for (const secretKey of [
      'DEEPSEEK_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'MAGPIE_API_KEY',
      'MAGPIE_GATEWAY_KEY',
      'CUSTOM_ACCESS_TOKEN',
      'SESSION_SECRET',
    ]) {
      assert.equal(Object.hasOwn(sanitized, secretKey), false, `${secretKey} must be stripped`)
    }

    const registry = getSharedActiveTasksRegistry()
    const observedDuringRun = []
    const tool = buildFormaTool({
      formaBin: '/opt/forma/forma',
      execFileFn: async (_bin, _argv, execOpts) => {
        observedDuringRun.push({
          tasks: registry.list().filter(t => t.kind === 'forma_tool'),
          env: execOpts.env,
        })
        return { exitCode: 0, stdout: '{"ok":true}', stderr: '', timedOut: false, signal: null }
      },
    })

    const res = await tool.execute({ subcommand: 'lint', code: 'box(1,1,1)' })
    assert.equal(res.ok, true)
    assert.equal(observedDuringRun.length, 1)
    assert.equal(observedDuringRun[0].tasks.length, 1)
    assert.equal(observedDuringRun[0].tasks[0].kind, 'forma_tool')
    assert.equal(observedDuringRun[0].tasks[0].label, 'forma:lint')
    assert.equal(observedDuringRun[0].env.PHYTORY_FORMA_BIN, '/opt/forma/forma')
    assert.equal(observedDuringRun[0].env.PATH, process.env.PATH ?? '')
    assert.equal(observedDuringRun[0].env.DEEPSEEK_API_KEY, undefined)
    assert.equal(observedDuringRun[0].env.MAGPIE_GATEWAY_KEY, undefined)
    assert.equal(registry.list().filter(t => t.kind === 'forma_tool').length, 0)

    // Failure also cleans up active task registry and emits zero artifacts/readFiles
    const failTool = buildFormaTool({
      formaBin: '/opt/forma/forma',
      execFileFn: async () => ({
        exitCode: 1,
        stdout: JSON.stringify({ ok: false, diagnostics: [{ message: 'syntax error' }] }),
        stderr: 'parse error at line 1',
        timedOut: false,
        signal: null,
      }),
    })
    const failRes = await failTool.execute({ subcommand: 'eval', code: 'broken(' })
    assert.equal(failRes.ok, false)
    assert.equal(failRes.exitCode, 1)
    assert.deepEqual(failRes.exportedPaths, [])
    assert.deepEqual(failRes.artifacts, [])
    assert.deepEqual(failRes.readFiles, [])
    assert.equal(registry.list().filter(t => t.kind === 'forma_tool').length, 0)
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

test('run_forma enforces strict bound workspace path confinement and blocks traversal, external absolute paths, control chars, and symlink escapes before spawn', async () => {
  const ws = makeTempDir('forma-ws-confined-')
  const outside = makeTempDir('forma-outside-')
  try {
    mkdirSync(join(ws, 'models'), { recursive: true })
    writeFileSync(join(outside, 'secret.forma'), 'box(1,1,1)\n', 'utf8')
    writeFileSync(join(outside, 'secret.glb'), 'glTF-secret', 'utf8')

    // Symlinks inside workspace pointing outside
    symlinkSync(outside, join(ws, 'models', 'escape-dir'))
    symlinkSync(join(outside, 'secret.forma'), join(ws, 'models', 'escape-script.forma'))
    symlinkSync(join(outside, 'secret.glb'), join(ws, 'models', 'escape-mesh.glb'))
    symlinkSync(join(outside, 'dangling-target.glb'), join(ws, 'models', 'dangling-out.glb'))

    const execTracker = makeFakeExecFile()
    const tool = buildFormaTool({
      formaBin: '/virtual/forma',
      workspaceDir: ws,
      execFileFn: execTracker.fn,
    })

    const badCalls = [
      { subcommand: 'eval', code: 'box(1,1,1)', out: '../escape.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/../../escape.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: join(outside, 'abs.glb') },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'C:\\outside\\part.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models\\part.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/bad\nname.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/escape-dir/out.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/escape-dir/nested/new/out.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/dangling-out.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/bad.sh' },
      { subcommand: 'eval', code: 'box(1,1,1)', render: '../escape.png' },
      { subcommand: 'eval', code: 'box(1,1,1)', render: 'models/bad.glb' },
      { subcommand: 'eval', code: 'box(1,1,1)', draw: 'models/bad.png' },
      { subcommand: 'eval', code: 'box(1,1,1)', allow_import_dir: '../outside' },
      { subcommand: 'eval', code: 'box(1,1,1)', allow_import_dir: 'models/escape-dir' },
      { subcommand: 'eval', code: 'box(1,1,1)', no_fs: true, allow_import_dir: 'models' },
      { subcommand: 'eval', file: 'models/escape-script.forma' },
      { subcommand: 'inspect', file: 'models/escape-mesh.glb' },
      { subcommand: 'inspect', file: 'models/not-a-mesh.txt' },
    ]

    for (const payload of badCalls) {
      await assert.rejects(
        () => tool.execute(payload),
        /workspace|path|symlink|extension|no_fs|allow_import_dir|traversal|escape|relative|control/i,
        `expected rejection for ${JSON.stringify(payload)}`,
      )
    }

    assert.equal(execTracker.calls.length, 0, 'subprocess must never be spawned for rejected paths')

    // Valid bound call with no_fs: true passes --no-fs and omits --allow-import-dir
    const noFsRes = await tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', no_fs: true })
    assert.equal(noFsRes.ok, true)
    assert.equal(noFsRes.noFs, true)
    assert.equal(execTracker.calls[0].argv.includes('--no-fs'), true)
    assert.equal(execTracker.calls[0].argv.includes('--allow-import-dir'), false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('run_forma distinguishes truly bound workspaces from unbound/host-default directories, forces --no-fs when unbound, and rejects LLM workspace_id override', async () => {
  const ws = makeTempDir('forma-ws-bound-')
  const wsOther = makeTempDir('forma-ws-other-')
  const stateDir = makeTempDir('forma-state-dir-')
  const dshHome = makeTempDir('forma-dsh-home-')
  const profileDir = join(dshHome, 'desktop-profile')
  mkdirSync(profileDir, { recursive: true })
  try {
    const execTracker = makeFakeExecFile()
    const wsEntries = [
      { id: 'ws-1', path: ws, sessionIds: ['sess-bound'] },
      { id: 'ws-2', path: wsOther, sessionIds: ['sess-other'] },
    ]
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return {
            get: id => wsEntries.find(entry => entry.id === id),
            list: () => wsEntries,
          }
        }
        if (name === 'workingDirectory') {
          return { defaultDirectory: profileDir }
        }
        return undefined
      },
    }
    const tool = buildFormaTool({
      ctx,
      formaBin: '/virtual/forma',
      stateDir,
      dshHomeDir: dshHome,
      execFileFn: execTracker.fn,
    })

    // Unbound turn cases: no exec, process.cwd(), stateDir, dshHome/desktop-profile, or unregistered cwd
    const unboundContexts = [
      undefined,
      { cwd: process.cwd() },
      { cwd: stateDir },
      { cwd: profileDir },
      { agent: { id: 'sess-unbound', session: { header: { cwd: profileDir } } } },
    ]
    for (const execCtx of unboundContexts) {
      const memEval = await tool.execute({ subcommand: 'eval', code: 'box(1,1,1)' }, execCtx)
      assert.equal(memEval.ok, true)
      assert.equal(memEval.workspaceBound, false)
      assert.equal(memEval.noFs, true)
      const lastArgv = execTracker.calls.at(-1).argv
      assert.equal(lastArgv.includes('--no-fs'), true)
      assert.equal(lastArgv.includes('--allow-import-dir'), false)

      // Disk export / read / inspect / import dir MUST be rejected fail-closed
      const callCountBefore = execTracker.calls.length
      await assert.rejects(() => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', out: 'part.glb' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', render: 'p.png' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', draw: 'b.svg' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'eval', file: 'part.forma' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', allow_import_dir: '.' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'render', code: 'box(1,1,1)', out: 'p.png' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'draw', code: 'box(1,1,1)', out: 'b.svg' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ subcommand: 'inspect', file: 'part.glb' }, execCtx), /workspace/i)

      // LLM passing `workspace_id` in tool args MUST be rejected and NEVER escape unbound mode
      await assert.rejects(
        () => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', workspace_id: 'ws-1', out: 'escape.glb' }, execCtx),
        /workspace_id/i,
      )
      await assert.rejects(
        () => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)', workspace_id: 'ws-1' }, execCtx),
        /workspace_id/i,
      )
      assert.equal(execTracker.calls.length, callCountBefore, 'unbound fs or workspace_id attempts must never spawn forma')
    }

    // Bound session via dsh ToolRunContext (`exec.agent`) resolves registered workspace
    const boundRes = await tool.execute(
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/from-agent.glb' },
      { agent: { id: 'sess-bound', session: { header: { cwd: ws } } } },
    )
    assert.equal(boundRes.ok, true)
    assert.equal(boundRes.workspaceBound, true)
    assert.deepEqual(boundRes.exportedPaths, ['models/from-agent.glb'])

    // Bound session on ws-1 passing workspace_id: 'ws-2' MUST be rejected and NEVER switch workspaces
    const beforeSwitch = execTracker.calls.length
    await assert.rejects(
      () => tool.execute(
        { subcommand: 'eval', code: 'box(1,1,1)', workspace_id: 'ws-2', out: 'models/stolen.glb' },
        { agent: { id: 'sess-bound', session: { header: { cwd: ws } } } },
      ),
      /workspace_id/i,
    )
    assert.equal(execTracker.calls.length, beforeSwitch)
    assert.equal(existsSync(join(wsOther, 'models', 'stolen.glb')), false)

    // Trusted host context `exec.workspaceId` still resolves registered workspace, and unknown fails closed
    const trustedWsRes = await tool.execute(
      { subcommand: 'eval', code: 'box(1,1,1)', out: 'models/from-exec-id.glb' },
      { workspaceId: 'ws-1' },
    )
    assert.equal(trustedWsRes.ok, true)
    assert.equal(trustedWsRes.workspaceBound, true)
    assert.deepEqual(trustedWsRes.exportedPaths, ['models/from-exec-id.glb'])

    await assert.rejects(
      () => tool.execute({ subcommand: 'eval', code: 'box(1,1,1)' }, { workspaceId: 'ws-unknown' }),
      /workspace/i,
    )
  } finally {
    rmSync(ws, { recursive: true, force: true })
    rmSync(wsOther, { recursive: true, force: true })
    rmSync(stateDir, { recursive: true, force: true })
    rmSync(dshHome, { recursive: true, force: true })
  }
})

test('run_forma executes real subprocess with shell:false stdin piping, secret stripping, timeout cleanup, and MAXBUFFER classification (cross-platform offline stub)', async () => {
  const ws = makeTempDir('forma-real-proc-')
  const binDir = makeTempDir('forma-stub-bin-')
  const prevSecret = process.env.DEEPSEEK_API_KEY
  try {
    process.env.DEEPSEEK_API_KEY = 'sk-must-not-reach-child'

    // Node stub simulating forma CLI reading stdin, checking env, writing --out, sleeping, or flooding stdout
    const stubScript = join(binDir, 'fake-forma.mjs')
    writeFileSync(
      stubScript,
      [
        ...(process.platform === 'win32' ? [] : [`#!${process.execPath}`]),
        'import { readFileSync, writeFileSync } from "node:fs";',
        'const argv = process.argv.slice(2);',
        'const stdin = argv.at(-1) === "-" ? readFileSync(0, "utf8") : "";',
        'if (stdin.includes("__SLEEP__")) { setTimeout(() => process.exit(0), 5000); }',
        'else if (stdin.includes("__FLOOD__")) { process.stdout.write("A".repeat(2048)); }',
        'else {',
        '  const outIdx = argv.indexOf("--out");',
        '  if (outIdx >= 0 && argv[outIdx + 1]) writeFileSync(argv[outIdx + 1], "glTF-real-stub", "utf8");',
        '  process.stdout.write(JSON.stringify({',
        '    ok: true,',
        '    stdinLen: stdin.length,',
        '    hasShellChars: stdin.includes("$(echo pwned)"),',
        '    leakedSecret: Boolean(process.env.DEEPSEEK_API_KEY),',
        '    formaBinEnv: process.env.PHYTORY_FORMA_BIN || null,',
        '  }));',
        '}',
      ].join('\n'),
      'utf8',
    )
    if (process.platform !== 'win32') chmodSync(stubScript, 0o755)

    // On POSIX, execute stubScript directly via default execFormaSubprocess; on Windows (where Node 22
    // rejects .cmd and POSIX shebangs under shell:false), invoke process.execPath directly via execFormaSubprocess.
    const formaBin = process.platform === 'win32' ? join(binDir, 'forma.exe') : stubScript
    const tool = buildFormaTool({
      formaBin,
      workspaceDir: ws,
      ...(process.platform === 'win32'
        ? { execFileFn: (_bin, argv, opts) => execFormaSubprocess(process.execPath, [stubScript, ...argv], opts) }
        : {}),
    })

    const code = '/* $(echo pwned) `id` "quoted" 中文 */\ncube = box(2, 2, 2)\n'
    const res = await tool.execute({
      subcommand: 'eval',
      code,
      out: 'real/cube.glb',
    })
    assert.equal(res.ok, true)
    assert.equal(res.exitCode, 0)
    assert.equal(res.timedOut, false)
    assert.equal(res.report.hasShellChars, true)
    assert.equal(res.report.leakedSecret, false)
    assert.equal(res.report.formaBinEnv, formaBin)
    assert.deepEqual(res.exportedPaths, ['real/cube.glb'])
    assert.equal(readFileSync(join(ws, 'real', 'cube.glb'), 'utf8'), 'glTF-real-stub')

    // Timeout cleans up active tasks registry cleanly
    const timeoutRes = await tool.execute({
      subcommand: 'eval',
      code: '__SLEEP__',
      timeout_ms: 1000,
    })
    assert.equal(timeoutRes.ok, false)
    assert.equal(timeoutRes.code, 'FORMA_TIMEOUT')
    assert.equal(timeoutRes.timedOut, true)
    assert.deepEqual(timeoutRes.exportedPaths, [])
    assert.equal(getSharedActiveTasksRegistry().list().filter(t => t.kind === 'forma_tool').length, 0)

    // ERR_CHILD_PROCESS_STDIO_MAXBUFFER MUST be classified as FORMA_OUTPUT_TOO_LARGE with timedOut: false
    const overflowProc = await execFormaSubprocess(process.execPath, [stubScript, 'eval', '-'], {
      cwd: ws,
      env: buildSanitizedFormaEnv(null, { formaBin }),
      timeout: 5000,
      maxBuffer: 64,
      input: '__FLOOD__',
    })
    assert.equal(overflowProc.timedOut, false)
    assert.equal(overflowProc.maxBufferExceeded, true)
    assert.equal(overflowProc.exitCode, null)

    const overflowTool = buildFormaTool({
      formaBin,
      workspaceDir: ws,
      execFileFn: (_bin, argv, opts) => execFormaSubprocess(
        process.execPath,
        [stubScript, ...argv],
        { ...opts, maxBuffer: 64 },
      ),
    })
    const overflowRes = await overflowTool.execute({
      subcommand: 'eval',
      code: '__FLOOD__',
    })
    assert.equal(overflowRes.ok, false)
    assert.equal(overflowRes.code, 'FORMA_OUTPUT_TOO_LARGE')
    assert.equal(overflowRes.timedOut, false)
    assert.deepEqual(overflowRes.exportedPaths, [])
    assert.deepEqual(overflowRes.artifacts, [])
    assert.equal(getSharedActiveTasksRegistry().list().filter(t => t.kind === 'forma_tool').length, 0)
  } finally {
    if (prevSecret === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = prevSecret
    rmSync(ws, { recursive: true, force: true })
    rmSync(binDir, { recursive: true, force: true })
  }
})

test('Windows path confinement handles drive-root trailing separator (C:\\) and drive-letter case normalization', () => {
  assert.equal(isPathInsideRoot('C:\\models\\part.glb', 'C:\\', { allowSame: false, platform: 'win32' }), true)
  assert.equal(isPathInsideRoot('C:\\', 'C:\\', { allowSame: true, platform: 'win32' }), true)
  assert.equal(isPathInsideRoot('C:\\', 'C:\\', { allowSame: false, platform: 'win32' }), false)
  assert.equal(isPathInsideRoot('c:\\Work\\models\\part.glb', 'C:\\Work', { allowSame: false, platform: 'win32' }), true)
  assert.equal(isPathInsideRoot('C:\\Work\\models\\part.glb', 'c:\\Work', { allowSame: false, platform: 'win32' }), true)
  assert.equal(isPathInsideRoot('C:\\Work-Other\\part.glb', 'C:\\Work', { allowSame: true, platform: 'win32' }), false)
  assert.equal(isPathInsideRoot('D:\\models\\part.glb', 'C:\\', { allowSame: true, platform: 'win32' }), false)

  // Direct child segment resolution works from Windows drive root C:\ and drive-case variations without double backslash
  assert.equal(assertDirectChildSegment('C:\\', 'models', { fieldName: 'out', normalizedPath: 'models/part.glb', platform: 'win32' }), 'C:\\models')
  assert.equal(assertDirectChildSegment('C:\\models', 'part.glb', { fieldName: 'out', normalizedPath: 'models/part.glb', platform: 'win32' }), 'C:\\models\\part.glb')
  assert.equal(assertDirectChildSegment('c:\\work', 'models', { fieldName: 'out', normalizedPath: 'models/part.glb', platform: 'win32' }), 'c:\\work\\models')
  assert.throws(
    () => assertDirectChildSegment('C:\\work', '../escape', { fieldName: 'out', normalizedPath: '../escape', platform: 'win32' }),
    /escapes workspace root/i,
  )
  // POSIX root / also works cleanly without double slash
  assert.equal(isPathInsideRoot('/models/part.glb', '/', { allowSame: false, platform: 'darwin' }), true)
  assert.equal(assertDirectChildSegment('/', 'models', { fieldName: 'out', normalizedPath: 'models/part.glb', platform: 'darwin' }), '/models')
})

test('registerFormaTool works safely under strict Cordis inject-enforcing Proxy and disposes cleanly', () => {
  const registered = []
  let disposed = false
  const strictCtx = new Proxy({
    get(name) {
      if (name === 'tools') {
        return {
          register(def) {
            registered.push(def)
            return () => { disposed = true }
          },
        }
      }
      return undefined
    },
    effect(fn) { return fn() },
  }, {
    get(target, prop) {
      if (prop === 'get' || prop === 'effect') return target[prop]
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })

  const dispose = registerFormaTool(strictCtx, { formaBin: '/configured/forma' })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'run_forma')
  dispose()
  assert.equal(disposed, true)
})

test('buildSanitizedFormaEnv preserves minimal Windows runtime vars while stripping secrets and leaving PATH intact', () => {
  const winEnv = buildSanitizedFormaEnv(
    { ANTHROPIC_API_KEY: 'sk-win-leak', MAGPIE_GATEWAY_KEY: 'gw-win-leak' },
    {
      platform: 'win32',
      formaBin: 'C:\\Program Files\\Phytory\\resources\\runtime\\forma\\forma.exe',
      baseEnv: {
        SYSTEMROOT: 'C:\\Windows',
        COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
        PATH: 'C:\\Windows\\System32;C:\\Windows',
        PATHEXT: '.COM;.EXE;.BAT',
        USERPROFILE: 'C:\\Users\\researcher',
        TEMP: 'C:\\Users\\researcher\\AppData\\Local\\Temp',
        TMP: 'C:\\Users\\researcher\\AppData\\Local\\Temp',
        OPENAI_API_KEY: 'sk-base-leak',
      },
    },
  )
  assert.equal(winEnv.PATH, 'C:\\Windows\\System32;C:\\Windows')
  assert.equal(winEnv.PHYTORY_FORMA_BIN, 'C:\\Program Files\\Phytory\\resources\\runtime\\forma\\forma.exe')
  assert.equal(winEnv.SYSTEMROOT, 'C:\\Windows')
  assert.equal(winEnv.PATHEXT, '.COM;.EXE;.BAT')
  assert.equal(Object.hasOwn(winEnv, 'OPENAI_API_KEY'), false)
  assert.equal(Object.hasOwn(winEnv, 'ANTHROPIC_API_KEY'), false)
  assert.equal(Object.hasOwn(winEnv, 'MAGPIE_GATEWAY_KEY'), false)
})

test('workbench/dsh/index.mjs apply registers run_forma consuming config.formaBin without crashing when unavailable', async () => {
  const { apply } = await import('./index.mjs')
  const registeredTools = []
  const fakeCtx = {
    get(name) {
      if (name === 'tools') {
        return {
          register(def) {
            registeredTools.push(def)
            return () => {}
          },
        }
      }
      if (name === 'webServer') return { register() { return () => {} } }
      if (name === 'sessions') return { list: () => [] }
      return undefined
    },
    webServer: { register() { return () => {} } },
    sessions: { list: () => [] },
    effect(fn) { return fn() },
    on() {},
    inject() {},
    logger: { info() {}, warn() {}, error() {} },
  }

  await apply(fakeCtx, { formaBin: '/custom/forma-from-overlay' })
  const formaDef = registeredTools.find(t => t.name === 'run_forma')
  assert.ok(formaDef, 'expected apply() to register run_forma')
})

test('run_forma lazily verifies sibling runtime.json SHA-256 asynchronously on first call and degrades safely on tamper/corruption', async () => {
  const root = makeTempDir('forma-lazy-verify-')
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  try {
    const exeName = process.platform === 'win32' ? 'forma.exe' : 'forma'
    const makeBundle = (sub, { binContent = '#!/bin/sh\necho ok\n', manifest = undefined, tamper = false } = {}) => {
      const dir = join(root, sub)
      mkdirSync(dir, { recursive: true })
      const exePath = join(dir, exeName)
      const licenseText = 'Forma fixture license\n'
      writeExecutableStub(exePath, binContent)
      writeFileSync(join(dir, 'LICENSE'), licenseText, 'utf8')
      const resolvedManifest = manifest ?? {
        schemaVersion: 1,
        distributionBoundary: 'aggregate-standalone-binary',
        executable: exeName,
        symlinks: [],
        files: {
          [exeName]: sha(binContent),
          LICENSE: sha(licenseText),
        },
      }
      writeFileSync(
        join(dir, 'runtime.json'),
        typeof resolvedManifest === 'string' ? resolvedManifest : JSON.stringify(resolvedManifest),
        'utf8',
      )
      if (tamper) {
        writeExecutableStub(exePath, '#!/bin/sh\necho tampered\n')
      }
      return { dir, exePath }
    }

    // 1. Valid bundle passes async verification and runs execFileFn
    const valid = makeBundle('valid')
    const validExec = makeFakeExecFile()
    const validTool = buildFormaTool({ formaBin: valid.exePath, execFileFn: validExec.fn })
    const res1 = await validTool.execute({ subcommand: 'spec' })
    assert.equal(res1.ok, true)
    assert.equal(validExec.calls.length, 1)
    // Cached on subsequent call
    const res2 = await validTool.execute({ subcommand: 'spec' })
    assert.equal(res2.ok, true)
    assert.equal(validExec.calls.length, 2)

    // 2. Tampered binary degrades safely without invoking execFileFn
    const tampered = makeBundle('tampered', { tamper: true })
    const tamperedExec = makeFakeExecFile()
    const tamperedTool = buildFormaTool({ formaBin: tampered.exePath, execFileFn: tamperedExec.fn })
    const badRes = await tamperedTool.execute({ subcommand: 'spec' })
    assert.equal(badRes.ok, false)
    assert.equal(badRes.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.match(badRes.error, /integrity mismatch/i)
    assert.equal(tamperedExec.calls.length, 0)

    // 3. Corrupt manifest degrades safely without invoking execFileFn
    const corrupt = makeBundle('corrupt', { manifest: '{not-json' })
    const corruptExec = makeFakeExecFile()
    const corruptTool = buildFormaTool({ formaBin: corrupt.exePath, execFileFn: corruptExec.fn })
    const corruptRes = await corruptTool.execute({ subcommand: 'spec' })
    assert.equal(corruptRes.ok, false)
    assert.equal(corruptRes.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.match(corruptRes.error, /Invalid JSON/i)
    assert.equal(corruptExec.calls.length, 0)

    // 4. Symlink inside bundled directory degrades safely without invoking execFileFn
    const symBundle = makeBundle('symlinked')
    symlinkSync(join(root, 'valid', 'LICENSE'), join(symBundle.dir, 'sneaky-link'))
    const symExec = makeFakeExecFile()
    const symTool = buildFormaTool({ formaBin: symBundle.exePath, execFileFn: symExec.fn })
    const symRes = await symTool.execute({ subcommand: 'spec' })
    assert.equal(symRes.ok, false)
    assert.equal(symRes.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.match(symRes.error, /symlink|symbolic link/i)
    assert.equal(symExec.calls.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
