import assert from 'node:assert/strict'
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
  FORMA_ACTIONS,
  FORMA_TOOL_NAME,
  buildFormaTool,
  buildSanitizedFormaEnv,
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
      : JSON.stringify({ ok: exitCode === 0, action: argv[0], triangles: 12 })
    return { exitCode, stdout: resolvedStdout, stderr, timedOut: false, signal: null }
  }
  return { fn, calls }
}

test('resolveFormaBinary follows configured -> PHYTORY_FORMA_BIN -> .build/runtime/forma -> PATH -> unavailable priority', () => {
  const root = makeTempDir('forma-resolve-')
  try {
    const devRuntimeBin = join(root, '.build', 'runtime', 'forma', process.platform === 'win32' ? 'forma.exe' : 'forma')
    const pathDir = join(root, 'fake-bin')
    const pathBin = join(pathDir, process.platform === 'win32' ? 'forma.exe' : 'forma')
    mkdirSync(join(root, '.build', 'runtime', 'forma'), { recursive: true })
    mkdirSync(pathDir, { recursive: true })
    writeFileSync(devRuntimeBin, 'stub', 'utf8')
    writeFileSync(pathBin, 'stub', 'utf8')

    // 1. options.formaBin wins over everything
    const r1 = resolveFormaBinary({
      formaBin: '/configured/forma',
      repoRoot: root,
      env: { PHYTORY_FORMA_BIN: '/env/forma', PATH: pathDir },
    })
    assert.deepEqual(r1, { executable: '/configured/forma', binaryMode: 'configured' })

    // 2. PHYTORY_FORMA_BIN wins over .build/runtime/forma and PATH
    const r2 = resolveFormaBinary({
      repoRoot: root,
      env: { PHYTORY_FORMA_BIN: '/env/forma', PATH: pathDir },
    })
    assert.deepEqual(r2, { executable: '/env/forma', binaryMode: 'env' })

    // 3. .build/runtime/forma/<exe> wins over PATH
    const r3 = resolveFormaBinary({
      repoRoot: root,
      env: { PATH: pathDir },
    })
    assert.deepEqual(r3, { executable: devRuntimeBin, binaryMode: 'dev-runtime' })

    // 4. system PATH fallback when .build/runtime/forma is absent
    rmSync(devRuntimeBin, { force: true })
    const r4 = resolveFormaBinary({
      repoRoot: root,
      env: { PATH: pathDir },
    })
    assert.deepEqual(r4, { executable: pathBin, binaryMode: 'system-path' })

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

test('run_forma returns actionable remediation payload when binary is unavailable or ENOENT without crashing', async () => {
  const root = makeTempDir('forma-unavail-')
  try {
    const tool = buildFormaTool({
      repoRoot: root,
      env: { PATH: join(root, 'nonexistent') },
    })
    assert.equal(tool.name, FORMA_TOOL_NAME)
    assert.deepEqual(FORMA_ACTIONS, ['eval', 'render', 'draw', 'inspect', 'lint', 'spec'])

    const res = await tool.execute({ action: 'spec', dialect: 'pipe' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'FORMA_BINARY_UNAVAILABLE')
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
    const res2 = await enoentTool.execute({ action: 'spec' })
    assert.equal(res2.ok, false)
    assert.equal(res2.code, 'FORMA_BINARY_UNAVAILABLE')
    assert.match(res2.error, /node scripts\/build_forma_runtime\.mjs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('run_forma builds exact v0.4.6 argv for eval, lint, render, draw, inspect, and spec with stdin piping and structured artifacts', async () => {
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
      action: 'eval',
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
    assert.equal(evalRes.action, 'eval')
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

    // 2. lint reading workspace file with CJK + space
    const lintRes = await tool.execute({
      action: 'lint',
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

    // 3. render action
    const renderRes = await tool.execute({
      action: 'render',
      code: 'box(1,1,1)',
      scene: true,
      view: 'quad',
      size: 256,
      out: 'previews/quad.png',
    })
    assert.equal(renderRes.ok, true)
    assert.deepEqual(renderRes.exportedPaths, ['previews/quad.png'])
    assert.deepEqual(evalExec.calls[2].argv, [
      'render',
      '--scene',
      '--allow-import-dir', ws,
      '--size', '256',
      '--view', 'quad',
      '--out', join(ws, 'previews', 'quad.png'),
      '-',
    ])

    // 4. draw action
    const drawRes = await tool.execute({
      action: 'draw',
      file: scriptRel,
      out: 'previews/sheet.svg',
    })
    assert.equal(drawRes.ok, true)
    assert.deepEqual(drawRes.exportedPaths, ['previews/sheet.svg'])
    assert.deepEqual(drawRes.readFiles, [scriptRel])
    assert.deepEqual(evalExec.calls[3].argv, [
      'draw',
      '--allow-import-dir', ws,
      '--out', join(ws, 'previews', 'sheet.svg'),
      join(ws, scriptRel),
    ])

    // 5. inspect action
    const inspectRes = await tool.execute({
      action: 'inspect',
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

    // 6. spec action
    const specExec = makeFakeExecFile({ stdout: 'Forma-Pipe grammar reference', writeOutputs: false })
    const specTool = buildFormaTool({
      formaBin: '/virtual/forma',
      execFileFn: specExec.fn,
    })
    const specRes = await specTool.execute({
      action: 'spec',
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

    const res = await tool.execute({ action: 'lint', code: 'box(1,1,1)' })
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
    const failRes = await failTool.execute({ action: 'eval', code: 'broken(' })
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
      { action: 'eval', code: 'box(1,1,1)', out: '../escape.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/../../escape.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: join(outside, 'abs.glb') },
      { action: 'eval', code: 'box(1,1,1)', out: 'C:\\outside\\part.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models\\part.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/bad\nname.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/escape-dir/out.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/escape-dir/nested/new/out.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/dangling-out.glb' },
      { action: 'eval', code: 'box(1,1,1)', out: 'models/bad.sh' },
      { action: 'eval', code: 'box(1,1,1)', render: '../escape.png' },
      { action: 'eval', code: 'box(1,1,1)', render: 'models/bad.glb' },
      { action: 'eval', code: 'box(1,1,1)', draw: 'models/bad.png' },
      { action: 'eval', code: 'box(1,1,1)', allow_import_dir: '../outside' },
      { action: 'eval', code: 'box(1,1,1)', allow_import_dir: 'models/escape-dir' },
      { action: 'eval', code: 'box(1,1,1)', no_fs: true, allow_import_dir: 'models' },
      { action: 'eval', file: 'models/escape-script.forma' },
      { action: 'inspect', file: 'models/escape-mesh.glb' },
      { action: 'inspect', file: 'models/not-a-mesh.txt' },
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
    const noFsRes = await tool.execute({ action: 'eval', code: 'box(1,1,1)', no_fs: true })
    assert.equal(noFsRes.ok, true)
    assert.equal(noFsRes.noFs, true)
    assert.equal(execTracker.calls[0].argv.includes('--no-fs'), true)
    assert.equal(execTracker.calls[0].argv.includes('--allow-import-dir'), false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('run_forma distinguishes truly bound workspaces from unbound/host-default directories and forces --no-fs when unbound', async () => {
  const ws = makeTempDir('forma-ws-bound-')
  const stateDir = makeTempDir('forma-state-dir-')
  const dshHome = makeTempDir('forma-dsh-home-')
  const profileDir = join(dshHome, 'desktop-profile')
  mkdirSync(profileDir, { recursive: true })
  try {
    const execTracker = makeFakeExecFile()
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return {
            get: id => (id === 'ws-1' ? { id: 'ws-1', path: ws, sessionIds: ['sess-bound'] } : undefined),
            list: () => [{ id: 'ws-1', path: ws, sessionIds: ['sess-bound'] }],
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
      const memEval = await tool.execute({ action: 'eval', code: 'box(1,1,1)' }, execCtx)
      assert.equal(memEval.ok, true)
      assert.equal(memEval.workspaceBound, false)
      assert.equal(memEval.noFs, true)
      const lastArgv = execTracker.calls.at(-1).argv
      assert.equal(lastArgv.includes('--no-fs'), true)
      assert.equal(lastArgv.includes('--allow-import-dir'), false)

      // Disk export / read / inspect / import dir MUST be rejected fail-closed
      const callCountBefore = execTracker.calls.length
      await assert.rejects(() => tool.execute({ action: 'eval', code: 'box(1,1,1)', out: 'part.glb' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'eval', code: 'box(1,1,1)', render: 'p.png' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'eval', code: 'box(1,1,1)', draw: 'b.svg' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'eval', file: 'part.forma' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'eval', code: 'box(1,1,1)', allow_import_dir: '.' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'render', code: 'box(1,1,1)', out: 'p.png' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'draw', code: 'box(1,1,1)', out: 'b.svg' }, execCtx), /workspace/i)
      await assert.rejects(() => tool.execute({ action: 'inspect', file: 'part.glb' }, execCtx), /workspace/i)
      assert.equal(execTracker.calls.length, callCountBefore, 'unbound fs attempts must never spawn forma')
    }

    // Bound session via dsh ToolRunContext (`exec.agent`) resolves registered workspace
    const boundRes = await tool.execute(
      { action: 'eval', code: 'box(1,1,1)', out: 'models/from-agent.glb' },
      { agent: { id: 'sess-bound', session: { header: { cwd: ws } } } },
    )
    assert.equal(boundRes.ok, true)
    assert.equal(boundRes.workspaceBound, true)
    assert.deepEqual(boundRes.exportedPaths, ['models/from-agent.glb'])

    // Explicit unknown workspace_id rejects fail-closed
    await assert.rejects(
      () => tool.execute({ action: 'eval', code: 'box(1,1,1)', workspace_id: 'ws-unknown' }),
      /workspace/i,
    )
  } finally {
    rmSync(ws, { recursive: true, force: true })
    rmSync(stateDir, { recursive: true, force: true })
    rmSync(dshHome, { recursive: true, force: true })
  }
})

test('run_forma executes real subprocess with shell:false stdin piping, secret stripping, and timeout cleanup (offline stub)', async () => {
  const ws = makeTempDir('forma-real-proc-')
  const binDir = makeTempDir('forma-stub-bin-')
  const prevSecret = process.env.DEEPSEEK_API_KEY
  try {
    process.env.DEEPSEEK_API_KEY = 'sk-must-not-reach-child'

    // Executable Node stub simulating forma CLI reading stdin, checking env, and writing --out
    const stubScript = join(binDir, 'fake-forma.mjs')
    writeFileSync(
      stubScript,
      [
        '#!/usr/bin/env node',
        'import { readFileSync, writeFileSync } from "node:fs";',
        'const argv = process.argv.slice(2);',
        'const stdin = argv.at(-1) === "-" ? readFileSync(0, "utf8") : "";',
        'if (stdin.includes("__SLEEP__")) { setTimeout(() => process.exit(0), 5000); }',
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
    chmodSync(stubScript, 0o755)

    const tool = buildFormaTool({
      formaBin: stubScript,
      workspaceDir: ws,
    })

    const code = '/* $(echo pwned) `id` "quoted" 中文 */\ncube = box(2, 2, 2)\n'
    const res = await tool.execute({
      action: 'eval',
      code,
      out: 'real/cube.glb',
    })
    assert.equal(res.ok, true)
    assert.equal(res.exitCode, 0)
    assert.equal(res.report.hasShellChars, true)
    assert.equal(res.report.leakedSecret, false)
    assert.equal(res.report.formaBinEnv, stubScript)
    assert.deepEqual(res.exportedPaths, ['real/cube.glb'])
    assert.equal(readFileSync(join(ws, 'real', 'cube.glb'), 'utf8'), 'glTF-real-stub')

    // Timeout cleans up active tasks registry cleanly
    const timeoutRes = await tool.execute({
      action: 'eval',
      code: '__SLEEP__',
      timeout_ms: 1000,
    })
    assert.equal(timeoutRes.ok, false)
    assert.equal(timeoutRes.code, 'FORMA_TIMEOUT')
    assert.deepEqual(timeoutRes.exportedPaths, [])
    assert.equal(getSharedActiveTasksRegistry().list().filter(t => t.kind === 'forma_tool').length, 0)
  } finally {
    if (prevSecret === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = prevSecret
    rmSync(ws, { recursive: true, force: true })
    rmSync(binDir, { recursive: true, force: true })
  }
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
