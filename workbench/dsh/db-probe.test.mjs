import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createDbProbeHandler, MAX_COLUMNS_PER_TABLE, MAX_TABLES, registerDbProbe } from './db-probe.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const venvPython = join(projectRoot, '.venv', 'bin', 'python');
const pythonBin = process.env.PHYTORY_PYTHON_BIN || (existsSync(venvPython) ? venvPython : 'python3');

function makeReq({ method = 'GET', url = '/thoughtdag/api/materials/db-probe', headers = {}, body } = {}) {
  const chunks = body !== undefined
    ? [typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body))]
    : [];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3080', ...headers };
  return req;
}

async function invoke(handler, opts) {
  const req = makeReq(opts);
  const res = {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, hdrs) {
      this.status = status;
      this.headers = hdrs;
    },
    end(raw) {
      this.body = JSON.parse(raw);
    },
  };
  await handler(req, res);
  return res;
}

test('registerDbProbe registers exact route and respects mountPrefix', () => {
  const registered = [];
  const cleanups = [];
  const ctx = {
    webServer: {
      register(entry) {
        registered.push(entry);
        return () => {};
      },
    },
    effect(fn) {
      cleanups.push(fn());
    },
  };
  registerDbProbe(ctx);
  registerDbProbe(ctx, { mountPrefix: '/custom/' });
  assert.equal(registered.length, 2);
  assert.equal(registered[0].kind, 'exact');
  assert.equal(registered[0].path, '/thoughtdag/api/materials/db-probe');
  assert.equal(registered[1].kind, 'exact');
  assert.equal(registered[1].path, '/custom/api/materials/db-probe');
  for (const cleanup of cleanups) cleanup?.();
});

test('SQLite / DB probe supports GET & POST, views, quoted table names, 0-byte DB, and WAL in 0555 dir with zero sidecars or mtime mutation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-sqlite-'));
  const wsDir = join(root, 'workspace');
  const roDir = join(wsDir, 'readonly_wal');
  await mkdir(join(wsDir, 'data'), { recursive: true });
  await mkdir(roDir, { recursive: true });
  t.after(async () => {
    await chmod(roDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  // 1. Standard .sqlite with multiple tables, special table name, and view
  const studyPath = join(wsDir, 'data', 'study.sqlite');
  const db1 = new DatabaseSync(studyPath);
  db1.exec('CREATE TABLE samples (id INTEGER PRIMARY KEY, gene TEXT, expr REAL);');
  db1.exec("INSERT INTO samples (gene, expr) VALUES ('ZmDREB1', 4.2), ('ZmNAC7', 7.1);");
  db1.exec('CREATE TABLE "my ""table" (k TEXT, v INT);');
  db1.exec("INSERT INTO \"my \"\"table\" VALUES ('a', 1);");
  db1.exec('CREATE VIEW high_expr AS SELECT id, gene FROM samples WHERE expr > 5;');
  db1.close();

  // 2. Empty 0-byte .sqlite
  const emptyPath = join(wsDir, 'data', 'empty.sqlite');
  await writeFile(emptyPath, Buffer.alloc(0));

  // 3. WAL-mode .db inside a 0555 directory (0444 file)
  const walDbPath = join(roDir, 'locked.db');
  const db2 = new DatabaseSync(walDbPath);
  db2.exec('PRAGMA journal_mode = WAL;');
  db2.exec('CREATE TABLE metrics (id INTEGER PRIMARY KEY, score REAL);');
  db2.exec('INSERT INTO metrics (score) VALUES (0.91), (0.85), (0.77);');
  db2.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db2.close();
  await chmod(walDbPath, 0o444);
  await chmod(roDir, 0o555);

  const studyBefore = await stat(studyPath, { bigint: true });
  const walBefore = await stat(walDbPath, { bigint: true });
  const roFilesBefore = (await readdir(roDir)).sort();

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const getRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=data%2Fstudy.sqlite',
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers['cache-control'], 'no-store');
  assert.equal(getRes.body.engine, 'sqlite');
  assert.equal(getRes.body.truncated, false);
  const samples = getRes.body.tables.find(item => item.name === 'samples');
  assert.equal(samples.rowCount, 2);
  assert.deepEqual(samples.columns, [
    { name: 'id', type: 'INTEGER' },
    { name: 'gene', type: 'TEXT' },
    { name: 'expr', type: 'REAL' },
  ]);
  const quotedTbl = getRes.body.tables.find(item => item.name === 'my "table');
  assert.equal(quotedTbl.rowCount, 1);
  const viewTbl = getRes.body.tables.find(item => item.name === 'high_expr');
  assert.equal(viewTbl.kind, 'view');
  assert.equal(viewTbl.rowCount, null);
  assert.equal(viewTbl.columns.length, 2);
  assert.ok(getRes.body.warnings.some(w => w.includes('high_expr')));

  const emptyRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=data%2Fempty.sqlite',
  });
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.body.engine, 'sqlite');
  assert.deepEqual(emptyRes.body.tables, []);
  assert.ok(emptyRes.body.warnings.length > 0);

  const postWalRes = await invoke(handler, {
    method: 'POST',
    headers: { origin: 'http://localhost:3080' },
    body: { workspaceId: 'ws-1', path: 'readonly_wal/locked.db' },
  });
  assert.equal(postWalRes.status, 200);
  assert.equal(postWalRes.body.engine, 'sqlite');
  assert.equal(postWalRes.body.tables[0].name, 'metrics');
  assert.equal(postWalRes.body.tables[0].rowCount, 3);

  const studyAfter = await stat(studyPath, { bigint: true });
  const walAfter = await stat(walDbPath, { bigint: true });
  const roFilesAfter = (await readdir(roDir)).sort();
  assert.equal(studyAfter.mtimeNs, studyBefore.mtimeNs);
  assert.equal(studyAfter.ctimeNs, studyBefore.ctimeNs);
  assert.equal(walAfter.mtimeNs, walBefore.mtimeNs);
  assert.equal(walAfter.ctimeNs, walBefore.ctimeNs);
  assert.deepEqual(roFilesAfter, roFilesBefore);
});

test('DuckDB and Parquet probes return schemas and exact counts with unchanged mtimeNs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-py-'));
  const wsDir = join(root, 'workspace');
  await mkdir(join(wsDir, 'data'), { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const duckdbPath = join(wsDir, 'data', 'cohort.duckdb');
  const parquetPath = join(wsDir, 'data', 'gwas.parquet');
  execFileSync(pythonBin, [
    '-E',
    '-s',
    '-c',
    [
      'import duckdb, sys',
      'con = duckdb.connect(sys.argv[1])',
      'con.execute("CREATE TABLE phenotypes (sample_id VARCHAR, height DOUBLE)")',
      'con.execute("INSERT INTO phenotypes VALUES (\'s1\', 120.5), (\'s2\', 131.0)")',
      'con.execute("CREATE SCHEMA extra")',
      'con.execute("CREATE TABLE extra.metrics (id INT, score DOUBLE)")',
      'con.execute("INSERT INTO extra.metrics VALUES (1, 0.99)")',
      'con.execute("CREATE VIEW v_pheno AS SELECT sample_id FROM phenotypes")',
      'con.close()',
      'pq_con = duckdb.connect(":memory:")',
      'pq_con.execute("COPY (SELECT * FROM (VALUES (\'rs1\', 1e-8::DOUBLE), (\'rs2\', 0.02::DOUBLE), (\'rs3\', 0.5::DOUBLE)) AS t(snp, pval)) TO ? (FORMAT PARQUET)", [sys.argv[2]])',
      'pq_con.close()',
    ].join('; '),
    duckdbPath,
    parquetPath,
  ]);

  const duckBefore = await stat(duckdbPath, { bigint: true });
  const pqBefore = await stat(parquetPath, { bigint: true });

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const duckRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=data%2Fcohort.duckdb',
  });
  assert.equal(duckRes.status, 200);
  assert.equal(duckRes.body.engine, 'duckdb');
  const pheno = duckRes.body.tables.find(item => item.name === 'phenotypes');
  assert.equal(pheno.rowCount, 2);
  assert.deepEqual(pheno.columns.map(c => c.name), ['sample_id', 'height']);
  const extraMetrics = duckRes.body.tables.find(item => item.name === 'extra.metrics');
  assert.equal(extraMetrics.rowCount, 1);
  const view = duckRes.body.tables.find(item => item.name === 'v_pheno');
  assert.equal(view.kind, 'view');
  assert.equal(view.rowCount, null);

  const pqRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=data%2Fgwas.parquet',
  });
  assert.equal(pqRes.status, 200);
  assert.equal(pqRes.body.engine, 'parquet');
  assert.equal(pqRes.body.tables.length, 1);
  assert.equal(pqRes.body.tables[0].name, 'gwas');
  assert.equal(pqRes.body.tables[0].kind, 'file');
  assert.equal(pqRes.body.tables[0].rowCount, 3);
  assert.deepEqual(pqRes.body.tables[0].columns, [
    { name: 'snp', type: 'VARCHAR' },
    { name: 'pval', type: 'DOUBLE' },
  ]);

  const duckAfter = await stat(duckdbPath, { bigint: true });
  const pqAfter = await stat(parquetPath, { bigint: true });
  assert.equal(duckAfter.mtimeNs, duckBefore.mtimeNs);
  assert.equal(pqAfter.mtimeNs, pqBefore.mtimeNs);
});

test('Security fencing, path traversal, symlinks, and corrupt DBs fail closed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-sec-'));
  const wsDir = join(root, 'workspace');
  const outsideDir = join(root, 'outside');
  await mkdir(join(wsDir, 'sub'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const validSqlite = join(wsDir, 'sub', 'ok.sqlite');
  const db = new DatabaseSync(validSqlite);
  db.exec('CREATE TABLE t (x INT);');
  db.close();

  const outsideSqlite = join(outsideDir, 'secret.sqlite');
  const outDb = new DatabaseSync(outsideSqlite);
  outDb.exec('CREATE TABLE secret (k TEXT);');
  outDb.close();

  await symlink(outsideSqlite, join(wsDir, 'sym-file.sqlite'));
  await symlink(outsideDir, join(wsDir, 'sym-dir'));

  await writeFile(join(wsDir, 'corrupt.sqlite'), 'not a sqlite file');
  await writeFile(join(wsDir, 'corrupt.duckdb'), 'not a duckdb file');
  await writeFile(join(wsDir, 'corrupt.parquet'), 'not a parquet file');
  await writeFile(join(wsDir, 'plain.csv'), 'a,b\n1,2\n');

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  // 405 on unsupported HTTP methods
  for (const method of ['PUT', 'DELETE', 'PATCH', 'HEAD']) {
    const res = await invoke(handler, {
      method,
      url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    });
    assert.equal(res.status, 405);
    assert.equal(res.headers.allow, 'GET, POST');
  }

  // 403 Host / Origin / Sec-Fetch-Site
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    headers: { host: 'evil.example.com' },
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    headers: { host: 'localhost:3080?evil=1' },
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    headers: { host: 'localhost:3080#evil' },
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    headers: { origin: 'https://evil.example.com' },
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite',
    headers: { 'sec-fetch-site': 'cross-site' },
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'POST',
    body: { workspaceId: 'ws-1', path: 'sub/ok.sqlite' },
  })).status, 403);

  // 400 unknown fields (e.g. sql/query/exec/write)
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fok.sqlite&sql=DROP+TABLE+t',
  })).status, 400);
  assert.equal((await invoke(handler, {
    method: 'POST',
    headers: { origin: 'http://localhost:3080' },
    body: { workspaceId: 'ws-1', path: 'sub/ok.sqlite', sql: 'DROP TABLE t' },
  })).status, 400);

  // 400 invalid paths / extensions
  for (const badPath of ['../outside/secret.sqlite', 'sub\\ok.sqlite', '/etc/passwd.sqlite', 'C:/data.sqlite', 'a\0b.sqlite', 'plain.csv']) {
    const res = await invoke(handler, {
      method: 'GET',
      url: `/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=${encodeURIComponent(badPath)}`,
    });
    assert.equal(res.status, 400, `expected 400 for ${badPath}`);
  }

  // 403 symlinks
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sym-file.sqlite',
  })).status, 403);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sym-dir%2Fsecret.sqlite',
  })).status, 403);

  // 404 missing workspace / missing file
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=missing&path=sub%2Fok.sqlite',
  })).status, 404);
  assert.equal((await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sub%2Fnope.sqlite',
  })).status, 404);

  // 422 corrupt DBs
  for (const corrupt of ['corrupt.sqlite', 'corrupt.duckdb', 'corrupt.parquet']) {
    const res = await invoke(handler, {
      method: 'GET',
      url: `/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=${corrupt}`,
    });
    assert.equal(res.status, 422, `expected 422 for ${corrupt}`);
  }
});

test('Truncation caps enforce MAX_TABLES (50) and MAX_COLUMNS_PER_TABLE (200)', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-cap-'));
  const wsDir = join(root, 'workspace');
  await mkdir(wsDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const manyTablesPath = join(wsDir, 'many-tables.sqlite');
  const db1 = new DatabaseSync(manyTablesPath);
  for (let i = 0; i < MAX_TABLES + 5; i += 1) {
    db1.exec(`CREATE TABLE t_${String(i).padStart(3, '0')} (id INT);`);
  }
  db1.close();

  const manyColsPath = join(wsDir, 'many-cols.sqlite');
  const db2 = new DatabaseSync(manyColsPath);
  const colsDef = Array.from({ length: MAX_COLUMNS_PER_TABLE + 5 }, (_, i) => `c_${i} INT`).join(', ');
  db2.exec(`CREATE TABLE wide (${colsDef});`);
  db2.close();

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const resTables = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=many-tables.sqlite',
  });
  assert.equal(resTables.status, 200);
  assert.equal(resTables.body.tables.length, MAX_TABLES);
  assert.equal(resTables.body.truncated, true);
  assert.ok(resTables.body.warnings.length > 0);

  const resCols = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=many-cols.sqlite',
  });
  assert.equal(resCols.status, 200);
  assert.equal(resCols.body.tables.length, 1);
  assert.equal(resCols.body.tables[0].columns.length, MAX_COLUMNS_PER_TABLE);
  assert.equal(resCols.body.truncated, true);
  assert.ok(resCols.body.warnings.length > 0);
});

test('Active uncheckpointed WAL SQLite (non-empty -wal, no -shm) in 0555 read-only dir falls back to ?immutable=1 snapshot without sidecars or mtime mutation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-active-wal-'));
  const stagingDir = join(root, 'staging');
  const wsDir = join(root, 'workspace');
  const roDir = join(wsDir, 'wal_ro_dir');
  await mkdir(stagingDir, { recursive: true });
  await mkdir(roDir, { recursive: true });
  t.after(async () => {
    await chmod(roDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  const stagingDbPath = join(stagingDir, 'active_wal.sqlite');
  const db = new DatabaseSync(stagingDbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('CREATE TABLE main_tbl (id INTEGER PRIMARY KEY, label TEXT);');
    db.exec("INSERT INTO main_tbl (label) VALUES ('committed');");
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('PRAGMA wal_autocheckpoint = 0;');
    db.exec('CREATE TABLE wal_uncheckpointed (id INTEGER PRIMARY KEY, note TEXT);');
    db.exec("INSERT INTO wal_uncheckpointed (note) VALUES ('pending');");

    const roDbPath = join(roDir, 'active_wal.sqlite');
    const roWalPath = `${roDbPath}-wal`;
    await copyFile(stagingDbPath, roDbPath);
    await copyFile(`${stagingDbPath}-wal`, roWalPath);
  } finally {
    db.close();
  }

  const roDbPath = join(roDir, 'active_wal.sqlite');
  const roWalPath = `${roDbPath}-wal`;
  const walStat = await stat(roWalPath);
  assert.ok(walStat.size > 0, 'expected non-empty -wal sidecar');

  await chmod(roDbPath, 0o444);
  await chmod(roWalPath, 0o444);
  await chmod(roDir, 0o555);

  const dbBefore = await stat(roDbPath, { bigint: true });
  const walBefore = await stat(roWalPath, { bigint: true });
  const filesBefore = (await readdir(roDir)).sort();
  assert.deepEqual(filesBefore, ['active_wal.sqlite', 'active_wal.sqlite-wal']);

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const res = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=wal_ro_dir%2Factive_wal.sqlite',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.engine, 'sqlite');
  assert.ok(res.body.warnings.includes('检测到未合并 WAL 且目录不可写，仅读取主库快照'));
  assert.ok(res.body.tables.some(item => item.name === 'main_tbl' && item.rowCount === 1));

  const dbAfter = await stat(roDbPath, { bigint: true });
  const walAfter = await stat(roWalPath, { bigint: true });
  const filesAfter = (await readdir(roDir)).sort();
  assert.deepEqual(filesAfter, filesBefore);
  assert.equal(dbAfter.mtimeNs, dbBefore.mtimeNs);
  assert.equal(dbAfter.ctimeNs, dbBefore.ctimeNs);
  assert.equal(walAfter.mtimeNs, walBefore.mtimeNs);
  assert.equal(walAfter.ctimeNs, walBefore.ctimeNs);
});

test('db-probe works safely through Cordis inject-enforcing Proxy via ctx.get("workspaceRegistry") and returns 503 when unavailable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-proxy-'));
  const wsDir = join(root, 'workspace');
  await mkdir(wsDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const dbPath = join(wsDir, 'sample.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE genes (id INT, symbol TEXT);');
  db.exec("INSERT INTO genes VALUES (1, 'ZmHSP40');");
  db.close();

  const createCordisProxy = registry => new Proxy({
    get(name) {
      return name === 'workspaceRegistry' ? registry : undefined;
    },
  }, {
    get(target, prop) {
      if (prop === 'get') return target.get;
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  });

  const okHandler = createDbProbeHandler(createCordisProxy({
    get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
  }));
  const okRes = await invoke(okHandler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sample.sqlite',
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.engine, 'sqlite');
  assert.equal(okRes.body.tables[0].name, 'genes');
  assert.equal(okRes.body.tables[0].rowCount, 1);

  const missingHandler = createDbProbeHandler(createCordisProxy(undefined));
  const missingRes = await invoke(missingHandler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=sample.sqlite',
  });
  assert.equal(missingRes.status, 503);
  assert.equal(missingRes.body.error, 'workspace registry unavailable');
});

test('Writable-dir uncheckpointed WAL creates zero -shm sidecars while preserving WAL tables, rejects symlinked -wal, and keeps sqliteXtest visible', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-wal-writable-'));
  const stagingDir = join(root, 'staging');
  const wsDir = join(root, 'workspace');
  const outsideDir = join(root, 'outside');
  await mkdir(stagingDir, { recursive: true });
  await mkdir(wsDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // 1. Writable dir with non-empty -wal and no -shm
  const stgPath = join(stagingDir, 'unckpt_writable.sqlite');
  const walDb = new DatabaseSync(stgPath);
  try {
    walDb.exec('PRAGMA journal_mode = WAL;');
    walDb.exec('CREATE TABLE base_t (id INTEGER PRIMARY KEY, val TEXT);');
    walDb.exec("INSERT INTO base_t (val) VALUES ('base');");
    walDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    walDb.exec('PRAGMA wal_autocheckpoint = 0;');
    walDb.exec('CREATE TABLE wal_t (id INTEGER PRIMARY KEY, note TEXT);');
    walDb.exec("INSERT INTO wal_t (note) VALUES ('from-wal');");

    await copyFile(stgPath, join(wsDir, 'unckpt_writable.sqlite'));
    await copyFile(`${stgPath}-wal`, join(wsDir, 'unckpt_writable.sqlite-wal'));
  } finally {
    walDb.close();
  }

  const wsDbPath = join(wsDir, 'unckpt_writable.sqlite');
  const wsWalPath = `${wsDbPath}-wal`;
  const dbBefore = await stat(wsDbPath, { bigint: true });
  const walBefore = await stat(wsWalPath, { bigint: true });
  const beforeFiles = (await readdir(wsDir)).sort();
  assert.deepEqual(beforeFiles, ['unckpt_writable.sqlite', 'unckpt_writable.sqlite-wal']);

  // 2. User table named sqliteXtest (must not be hidden by sqlite_% LIKE wildcard)
  const specialPath = join(wsDir, 'special.sqlite');
  const spDb = new DatabaseSync(specialPath);
  spDb.exec('CREATE TABLE sqliteXtest (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT);');
  spDb.exec("INSERT INTO sqliteXtest (v) VALUES ('ok');");
  spDb.close();

  // 3. Symlinked -wal sidecar
  const symWalBase = join(wsDir, 'symwal.sqlite');
  const swDb = new DatabaseSync(symWalBase);
  swDb.exec('CREATE TABLE t (id INT);');
  swDb.close();
  await writeFile(join(outsideDir, 'fake.wal'), 'non-empty');
  await symlink(join(outsideDir, 'fake.wal'), `${symWalBase}-wal`);

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const walRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=unckpt_writable.sqlite',
  });
  assert.equal(walRes.status, 200);
  const tableNames = walRes.body.tables.map(item => item.name);
  assert.ok(tableNames.includes('base_t'), 'base_t must be visible');
  assert.ok(tableNames.includes('wal_t'), 'wal_t from non-empty -wal must be visible');
  const afterFiles = (await readdir(wsDir)).sort();
  assert.equal(afterFiles.includes('unckpt_writable.sqlite-shm'), false, 'must NOT create -shm sidecar in writable workspace dir');
  const dbAfter = await stat(wsDbPath, { bigint: true });
  const walAfter = await stat(wsWalPath, { bigint: true });
  assert.equal(dbAfter.mtimeNs, dbBefore.mtimeNs);
  assert.equal(walAfter.mtimeNs, walBefore.mtimeNs);

  const spRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=special.sqlite',
  });
  assert.equal(spRes.status, 200);
  assert.deepEqual(spRes.body.tables.map(item => item.name), ['sqliteXtest']);

  const symRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=symwal.sqlite',
  });
  assert.equal(symRes.status, 403);
});

test('Parquet probe sums two equal-sized row groups accurately and truncates columns beyond MAX_COLUMNS_PER_TABLE (200)', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-db-probe-pq-rg-cap-'));
  const wsDir = join(root, 'workspace');
  await mkdir(wsDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const equalRgPath = join(wsDir, 'equal_rgs.parquet');
  const widePqPath = join(wsDir, 'wide.parquet');
  execFileSync(pythonBin, [
    '-E',
    '-s',
    '-c',
    [
      'import duckdb, sys',
      'con = duckdb.connect(":memory:")',
      'con.execute("COPY (SELECT i::BIGINT AS id, (\'s_\' || i::VARCHAR) AS label FROM range(4096) AS t(i)) TO ? (FORMAT PARQUET, ROW_GROUP_SIZE 2048)", [sys.argv[1]])',
      'rg_counts = con.execute("SELECT row_group_id, MAX(row_group_num_rows) FROM parquet_metadata(?) GROUP BY row_group_id ORDER BY row_group_id", [sys.argv[1]]).fetchall()',
      'assert rg_counts == [(0, 2048), (1, 2048)], rg_counts',
      'cols_sql = ", ".join(f"{i}::INTEGER AS c_{i}" for i in range(int(sys.argv[3])))',
      'con.execute(f"COPY (SELECT {cols_sql}) TO ? (FORMAT PARQUET)", [sys.argv[2]])',
      'con.close()',
    ].join('; '),
    equalRgPath,
    widePqPath,
    String(MAX_COLUMNS_PER_TABLE + 5),
  ]);

  const handler = createDbProbeHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  });

  const rgRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=equal_rgs.parquet',
  });
  assert.equal(rgRes.status, 200);
  assert.equal(rgRes.body.engine, 'parquet');
  assert.equal(rgRes.body.truncated, false);
  assert.equal(rgRes.body.tables[0].name, 'equal_rgs');
  assert.equal(rgRes.body.tables[0].kind, 'file');
  assert.equal(rgRes.body.tables[0].rowCount, 4096);
  assert.deepEqual(rgRes.body.tables[0].columns, [
    { name: 'id', type: 'BIGINT' },
    { name: 'label', type: 'VARCHAR' },
  ]);

  const wideRes = await invoke(handler, {
    method: 'GET',
    url: '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=wide.parquet',
  });
  assert.equal(wideRes.status, 200);
  assert.equal(wideRes.body.engine, 'parquet');
  assert.equal(wideRes.body.truncated, true);
  assert.equal(wideRes.body.tables[0].columns.length, MAX_COLUMNS_PER_TABLE);
  assert.equal(wideRes.body.tables[0].columns[0].type, 'INTEGER');
  assert.ok(wideRes.body.warnings.includes(`Parquet 字段数超过 ${MAX_COLUMNS_PER_TABLE} 列，已截断`));
});
