import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveManagedPythonBin } from '../../packages/workbench-protocols/src/host-runtime-env.mjs';
import {
  buildSanitizedPythonEnv,
  getSharedActiveTasksRegistry,
  isSecretEnvKey,
} from './active-tasks-registry.mjs';
import { HostRouteError } from './host-utils.mjs';
import {
  DB_PROBE_EXTENSIONS,
  REPORT_DATA_EXTENSIONS,
  computeDataFileFingerprint,
  openReadOnlySqlite,
  probeLocalDataFile,
  probeSqliteFile,
  queryLocalDataFile,
  resolvePythonBin,
  resolveStrictWorkspaceFile,
  withReadOnlySqlite,
} from './readonly-data-engine.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const realPythonBin = resolveManagedPythonBin({ repoRoot: projectRoot });

test('resolveStrictWorkspaceFile enforces parameterized extension allowlists and rejects traversal & all symlinks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ro-engine-path-'));
  const wsDir = join(root, 'workspace');
  const outsideDir = join(root, 'outside');
  await mkdir(join(wsDir, 'sub'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(join(wsDir, 'sub', 'ok.sqlite'), Buffer.alloc(0));
  await writeFile(join(wsDir, 'sub', 'data.csv'), 'a,b\n1,2\n', 'utf8');
  await writeFile(join(wsDir, 'sub', 'meta.json'), '{}', 'utf8');
  await writeFile(join(outsideDir, 'secret.sqlite'), Buffer.alloc(0));
  await symlink(join(outsideDir, 'secret.sqlite'), join(wsDir, 'ext-link.sqlite'));
  await symlink(join(wsDir, 'sub', 'ok.sqlite'), join(wsDir, 'internal-link.sqlite'));
  await symlink(outsideDir, join(wsDir, 'sym-dir'));

  // Parameterized extension sets
  const probed = await resolveStrictWorkspaceFile(wsDir, 'sub/ok.sqlite', {
    allowedExtensions: DB_PROBE_EXTENSIONS,
  });
  assert.equal(probed.engine, 'sqlite');
  assert.equal(probed.extension, '.sqlite');

  await assert.rejects(
    resolveStrictWorkspaceFile(wsDir, 'sub/data.csv', { allowedExtensions: DB_PROBE_EXTENSIONS }),
    (err) => err instanceof HostRouteError && err.status === 400,
  );

  const csvResolved = await resolveStrictWorkspaceFile(wsDir, 'sub/data.csv', {
    allowedExtensions: REPORT_DATA_EXTENSIONS,
  });
  assert.equal(csvResolved.engine, 'csv');

  const jsonResolved = await resolveStrictWorkspaceFile(wsDir, 'sub/meta.json');
  assert.equal(jsonResolved.normalizedPath, 'sub/meta.json');

  // Traversal / invalid path syntax -> 400
  for (const badPath of ['', '../outside/secret.sqlite', 'sub\\ok.sqlite', '/etc/passwd', 'C:/a.sqlite', 'a\0b.sqlite', 'sub/./ok.sqlite']) {
    await assert.rejects(
      resolveStrictWorkspaceFile(wsDir, badPath),
      (err) => err instanceof HostRouteError && err.status === 400,
      `expected 400 for ${JSON.stringify(badPath)}`,
    );
  }

  // All symlinks (external file, internal workspace file, symlinked dir) -> 403
  for (const symPath of ['ext-link.sqlite', 'internal-link.sqlite', 'sym-dir/secret.sqlite']) {
    await assert.rejects(
      resolveStrictWorkspaceFile(wsDir, symPath),
      (err) => err instanceof HostRouteError && err.status === 403,
      `expected 403 for symlink ${symPath}`,
    );
  }

  // Missing workspace / missing file -> 404; directory target -> 400
  await assert.rejects(
    resolveStrictWorkspaceFile(join(root, 'missing-ws'), 'sub/ok.sqlite'),
    (err) => err instanceof HostRouteError && err.status === 404,
  );
  await assert.rejects(
    resolveStrictWorkspaceFile(wsDir, 'sub/nope.sqlite'),
    (err) => err instanceof HostRouteError && err.status === 404,
  );
  await assert.rejects(
    resolveStrictWorkspaceFile(wsDir, 'sub'),
    (err) => err instanceof HostRouteError && err.status === 400,
  );
});

test('SQLite WAL-safe lifecycle handles 0555 dir fallback, writable temp snapshot without -shm, symlink -wal/-shm rejection, 0-byte DB, sqliteXtest, and query_only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ro-engine-wal-'));
  const stagingDir = join(root, 'staging');
  const roDir = join(root, 'wal_ro_0555');
  const rwDir = join(root, 'wal_rw');
  const outsideDir = join(root, 'outside');
  await mkdir(stagingDir, { recursive: true });
  await mkdir(roDir, { recursive: true });
  await mkdir(rwDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  t.after(async () => {
    await chmod(roDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  // Create uncheckpointed WAL database in staging
  const stgDb = join(stagingDir, 'active.sqlite');
  const db = new DatabaseSync(stgDb);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('CREATE TABLE base_t (id INTEGER PRIMARY KEY, val TEXT);');
    db.exec("INSERT INTO base_t (val) VALUES ('base');");
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('PRAGMA wal_autocheckpoint = 0;');
    db.exec('CREATE TABLE wal_t (id INTEGER PRIMARY KEY, note TEXT);');
    db.exec("INSERT INTO wal_t (note) VALUES ('from-wal');");

    await copyFile(stgDb, join(roDir, 'active.sqlite'));
    await copyFile(`${stgDb}-wal`, join(roDir, 'active.sqlite-wal'));
    await copyFile(stgDb, join(rwDir, 'active.sqlite'));
    await copyFile(`${stgDb}-wal`, join(rwDir, 'active.sqlite-wal'));
  } finally {
    db.close();
  }

  // 1. WAL in 0555 read-only dir: falls back to ?immutable=1 with zero sidecars or mtime mutation
  const roDbPath = join(roDir, 'active.sqlite');
  const roWalPath = `${roDbPath}-wal`;
  await chmod(roDbPath, 0o444);
  await chmod(roWalPath, 0o444);
  await chmod(roDir, 0o555);
  const roDbBefore = await stat(roDbPath, { bigint: true });
  const roWalBefore = await stat(roWalPath, { bigint: true });

  const roProbe = await probeSqliteFile(roDbPath);
  assert.ok(roProbe.warnings.includes('检测到未合并 WAL 且目录不可写，仅读取主库快照'));
  assert.ok(roProbe.tables.some((item) => item.name === 'base_t' && item.rowCount === 1));
  assert.deepEqual((await readdir(roDir)).sort(), ['active.sqlite', 'active.sqlite-wal']);
  assert.equal((await stat(roDbPath, { bigint: true })).mtimeNs, roDbBefore.mtimeNs);
  assert.equal((await stat(roWalPath, { bigint: true })).mtimeNs, roWalBefore.mtimeNs);

  // 2. Writable dir with uncheckpointed WAL: copies to temp snapshot, reads wal_t, creates zero -shm
  const rwDbPath = join(rwDir, 'active.sqlite');
  const rwWalPath = `${rwDbPath}-wal`;
  const rwDbBefore = await stat(rwDbPath, { bigint: true });
  const rwWalBefore = await stat(rwWalPath, { bigint: true });

  const rwProbe = await probeSqliteFile(rwDbPath);
  const rwNames = rwProbe.tables.map((item) => item.name);
  assert.ok(rwNames.includes('base_t'));
  assert.ok(rwNames.includes('wal_t'));
  assert.equal((await readdir(rwDir)).includes('active.sqlite-shm'), false);
  assert.equal((await stat(rwDbPath, { bigint: true })).mtimeNs, rwDbBefore.mtimeNs);
  assert.equal((await stat(rwWalPath, { bigint: true })).mtimeNs, rwWalBefore.mtimeNs);

  const fp = await computeDataFileFingerprint(rwDbPath, 'sqlite');
  assert.ok(fp.includes('|wal:'), `expected WAL suffix in fingerprint: ${fp}`);

  // 3. query_only enforced by openReadOnlySqlite / withReadOnlySqlite
  await assert.rejects(
    withReadOnlySqlite(rwDbPath, (conn) => {
      conn.exec("INSERT INTO base_t (val) VALUES ('mutate')");
    }),
    (err) => err instanceof HostRouteError && err.status === 422,
  );

  // 4. 0-byte DB returns empty handle
  const emptyPath = join(rwDir, 'empty.sqlite');
  await writeFile(emptyPath, Buffer.alloc(0));
  const emptyHandle = await openReadOnlySqlite(emptyPath);
  assert.equal(emptyHandle.empty, true);
  await emptyHandle.close();

  // 5. sqliteXtest table stays visible (not swallowed by LIKE 'sqlite_%' wildcard)
  const spPath = join(rwDir, 'special.sqlite');
  const spDb = new DatabaseSync(spPath);
  spDb.exec('CREATE TABLE sqliteXtest (id INTEGER PRIMARY KEY AUTOINCREMENT, v INTEGER);');
  spDb.exec('INSERT INTO sqliteXtest (v) VALUES (10), (-4);');
  spDb.close();
  const spProbe = await probeSqliteFile(spPath);
  assert.deepEqual(spProbe.tables.map((item) => item.name), ['sqliteXtest']);

  // 6. Symlinked -wal and symlinked -shm rejected with 403
  const symWalBase = join(rwDir, 'symwal.sqlite');
  const symShmBase = join(rwDir, 'symshm.sqlite');
  for (const p of [symWalBase, symShmBase]) {
    const tmp = new DatabaseSync(p);
    tmp.exec('CREATE TABLE t (x INT);');
    tmp.close();
  }
  await writeFile(join(outsideDir, 'fake.sidecar'), 'x');
  await symlink(join(outsideDir, 'fake.sidecar'), `${symWalBase}-wal`);
  await symlink(join(outsideDir, 'fake.sidecar'), `${symShmBase}-shm`);

  await assert.rejects(
    probeSqliteFile(symWalBase),
    (err) => err instanceof HostRouteError && err.status === 403,
  );
  await assert.rejects(
    probeSqliteFile(symShmBase),
    (err) => err instanceof HostRouteError && err.status === 403,
  );
});

test('resolvePythonBin precedence and PHYTORY_PYTHON_BIN support in probeLocalDataFile (fixing db-probe 503 drift)', async (t) => {
  assert.equal(
    resolvePythonBin(
      { python: '/cfg/py', pythonBin: '/cfg/pyBin' },
      { env: { PHYTORY_PYTHON_BIN: '/env/py' }, existsSyncFn: () => true, baseDir: '/repo' },
    ),
    '/cfg/py',
  );
  assert.equal(
    resolvePythonBin(
      { pythonBin: '/cfg/pyBin' },
      { env: { PHYTORY_PYTHON_BIN: '/env/py' }, existsSyncFn: () => true, baseDir: '/repo' },
    ),
    '/cfg/pyBin',
  );
  assert.equal(
    resolvePythonBin(
      {},
      { env: { PHYTORY_PYTHON_BIN: '/env/py' }, existsSyncFn: () => true, baseDir: '/repo' },
    ),
    '/env/py',
  );
  assert.equal(
    resolvePythonBin(
      {},
      { env: {}, existsSyncFn: (p) => p.endsWith('.venv/bin/python'), baseDir: '/repo' },
    ),
    '/repo/.venv/bin/python',
  );
  assert.equal(
    resolvePythonBin(
      {},
      {
        env: {},
        existsSyncFn: (p) => p === '/main-repo/.venv/bin/python',
        baseDir: '/repo-wt',
        gitCommonDirResolver: () => '/main-repo/.git',
      },
    ),
    '/main-repo/.venv/bin/python',
  );
  assert.equal(
    resolvePythonBin({}, { env: {}, existsSyncFn: () => false, baseDir: '/repo', gitCommonDirResolver: () => null }),
    'python3',
  );

  // buildSanitizedPythonEnv closes MAGPIE_GATEWAY_KEY / GEMINI_API_KEY / *_PRIVATE_KEY leaks
  assert.equal(isSecretEnvKey('MAGPIE_GATEWAY_KEY'), true);
  assert.equal(isSecretEnvKey('GEMINI_API_KEY'), true);
  assert.equal(isSecretEnvKey('GOOGLE_API_KEY'), true);
  assert.equal(isSecretEnvKey('CUSTOM_PRIVATE_KEY'), true);
  const cleanPyEnv = buildSanitizedPythonEnv(
    {
      PHYTORY_RO_TAG: 'ok',
      MAGPIE_GATEWAY_KEY: 'must-not-leak',
      GEMINI_API_KEY: 'must-not-leak',
      CUSTOM_PRIVATE_KEY: 'must-not-leak',
    },
    {
      baseEnv: {
        PATH: '/usr/bin',
        HOME: '/home/example',
        HTTPS_PROXY: 'http://127.0.0.1:8899',
        SSL_CERT_FILE: '/etc/ssl/cert.pem',
        MAGPIE_GATEWAY_KEY: 'ambient-must-not-leak',
      },
    },
  );
  assert.equal(cleanPyEnv.PHYTORY_RO_TAG, 'ok');
  assert.equal(cleanPyEnv.HTTPS_PROXY, 'http://127.0.0.1:8899');
  assert.equal(cleanPyEnv.SSL_CERT_FILE, '/etc/ssl/cert.pem');
  assert.equal(cleanPyEnv.MAGPIE_GATEWAY_KEY, undefined);
  assert.equal(cleanPyEnv.GEMINI_API_KEY, undefined);
  assert.equal(cleanPyEnv.CUSTOM_PRIVATE_KEY, undefined);
  assert.equal(cleanPyEnv.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(cleanPyEnv.OMP_NUM_THREADS, '2');

  // Real DuckDB probe honors PHYTORY_PYTHON_BIN and fails 503 when pointing to a missing binary
  const root = await mkdtemp(join(tmpdir(), 'dsh-ro-engine-pybin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const duckPath = join(root, 'sample.duckdb');
  execFileSync(realPythonBin, [
    '-E', '-s', '-c',
    'import duckdb, sys; c = duckdb.connect(sys.argv[1]); c.execute("CREATE TABLE items (id INT)"); c.execute("INSERT INTO items VALUES (1), (2)"); c.close()',
    duckPath,
  ]);

  const prevEnv = process.env.PHYTORY_PYTHON_BIN;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.PHYTORY_PYTHON_BIN;
    else process.env.PHYTORY_PYTHON_BIN = prevEnv;
  });

  process.env.PHYTORY_PYTHON_BIN = realPythonBin;
  const probed = await probeLocalDataFile('duckdb', duckPath);
  assert.equal(probed.engine, 'duckdb');
  assert.equal(probed.tables[0].name, 'items');
  assert.equal(probed.tables[0].rowCount, 2);
  assert.equal(getSharedActiveTasksRegistry().list().some((task) => task.label === 'db-probe:duckdb'), false);

  process.env.PHYTORY_PYTHON_BIN = join(root, 'does-not-exist-python');
  await assert.rejects(
    probeLocalDataFile('duckdb', duckPath),
    (err) => err instanceof HostRouteError && err.status === 503,
  );
});

test('queryLocalDataFile enforces IN (:param) 100-item cap parity and Semantic Missing Code masking (including STRING/HUGEINT/sqliteXtest) across SQLite and DuckDB/CSV', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ro-engine-query-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // SQLite fixture with STRING, HUGEINT, REAL columns and a sqliteXtest table
  const sqlitePath = join(root, 'cohort.sqlite');
  const db = new DatabaseSync(sqlitePath);
  db.exec('CREATE TABLE obs (id INTEGER, code STRING, big_val HUGEINT, score REAL);');
  const ins = db.prepare('INSERT INTO obs VALUES (?, ?, ?, ?)');
  ins.run(1, 'OK', 10, 20.0);
  ins.run(2, 'NA_CODE', 9999, -4.0);
  ins.run(3, 'OK', 30, 40.0);
  db.exec('CREATE TABLE sqliteXtest (id INTEGER, metric INTEGER);');
  db.exec('INSERT INTO sqliteXtest VALUES (1, 10), (2, -4), (3, 30);');
  db.close();

  // DuckDB & CSV fixtures with matching data
  const csvPath = join(root, 'obs.csv');
  await writeFile(csvPath, 'id,code,big_val,score\n1,OK,10,20.0\n2,NA_CODE,9999,-4.0\n3,OK,30,40.0\n', 'utf8');
  const duckPath = join(root, 'cohort.duckdb');
  execFileSync(realPythonBin, [
    '-E', '-s', '-c',
    [
      'import duckdb, sys',
      'con = duckdb.connect(sys.argv[1])',
      'con.execute("CREATE TABLE obs (id INT, code STRING, big_val HUGEINT, score DOUBLE)")',
      'con.execute("INSERT INTO obs VALUES (1, \'OK\', 10, 20.0), (2, \'NA_CODE\', 9999, -4.0), (3, \'OK\', 30, 40.0)")',
      'con.close()',
    ].join('; '),
    duckPath,
  ]);

  // 1. IN (:ids) cap parity: 100 items passes, 101 items fails with 400 on BOTH SQLite and DuckDB/CSV
  const ids100 = Array.from({ length: 100 }, (_, i) => i + 1);
  const ids101 = Array.from({ length: 101 }, (_, i) => i + 1);

  for (const [engine, filePath, tbl] of [
    ['sqlite', sqlitePath, 'obs'],
    ['duckdb', duckPath, 'obs'],
    ['csv', csvPath, 'data'],
  ]) {
    const ok100 = await queryLocalDataFile(
      engine,
      filePath,
      `SELECT id FROM ${tbl} WHERE id IN (:ids) ORDER BY id`,
      { ids: ids100 },
      50,
    );
    assert.deepEqual(ok100.rows.map((r) => r.id), [1, 2, 3], `${engine} 100-item IN list should succeed`);

    await assert.rejects(
      queryLocalDataFile(engine, filePath, `SELECT id FROM ${tbl} WHERE id IN (:ids)`, { ids: ids101 }, 50),
      (err) => err instanceof HostRouteError && err.status === 400 && err.message.includes('100'),
      `${engine} 101-item IN list must fail closed with 400`,
    );

    await assert.rejects(
      queryLocalDataFile(engine, filePath, `SELECT id FROM ${tbl} WHERE id IN (:ids)`, { ids: [1, null] }, 50),
      (err) => err instanceof HostRouteError && err.status === 400,
      `${engine} invalid IN list element must fail closed with 400`,
    );
  }

  // 2. Semantic Missing Code masking parity for STRING + HUGEINT + REAL across SQLite and DuckDB
  const missingMap = {
    code: ['NA_CODE', -4],
    big_val: [9999, 'NA_CODE'],
    score: [-4, 'NA_CODE'],
  };
  for (const [engine, filePath] of [['sqlite', sqlitePath], ['duckdb', duckPath]]) {
    const masked = await queryLocalDataFile(
      engine,
      filePath,
      'SELECT COUNT(code) AS n_code, AVG(big_val) AS avg_big, AVG(score) AS avg_score FROM obs',
      {},
      50,
      {},
      missingMap,
    );
    assert.equal(masked.rows.length, 1);
    assert.equal(masked.rows[0].n_code, 2, `${engine} STRING missing code must be masked`);
    assert.equal(masked.rows[0].avg_big, 20, `${engine} HUGEINT missing code must be masked`);
    assert.equal(masked.rows[0].avg_score, 30, `${engine} numeric missing code must be masked`);
  }

  // 3. Semantic Missing Code CTE masking also covers user tables named sqliteXtest
  const spMasked = await queryLocalDataFile(
    'sqlite',
    sqlitePath,
    'SELECT COUNT(metric) AS n, AVG(metric) AS mean_val FROM sqliteXtest',
    {},
    50,
    {},
    { metric: [-4] },
  );
  assert.equal(spMasked.rows[0].n, 2);
  assert.equal(spMasked.rows[0].mean_val, 20);
});
