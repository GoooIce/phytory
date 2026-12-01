import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CredentialVault } from '../../apps/desktop/src/credential-vault.mjs';
import { initPhytoryWorkspace } from './phytory-store.mjs';
import { createPhytoryWizardHandler } from './phytory-wizard.mjs';

function makeAesCryptoAdapter() {
  const key = scryptSync('wizard-test-passphrase', 'phytory-wizard-salt', 32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

function initGitWorkspace(dir) {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Phytory Wizard Test'], { cwd: dir, stdio: 'ignore' });
}

async function collectAllFilesText(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await collectAllFilesText(full, out);
    } else if (entry.isFile()) {
      out.push({ path: full, text: await readFile(full, 'utf8') });
    }
  }
  return out;
}

async function startWizardServer(wsDir, { vault, ghExec, sessionLog = [] } = {}) {
  const workspaceId = 'ws-wiz-test';
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'Wizard Test WS' } : undefined),
        };
      }
      if (name === 'credentials' && vault) {
        return vault;
      }
      return undefined;
    },
  };

  const { handler, buildWizardTool } = createPhytoryWizardHandler(ctx, {
    mountPrefix: '/thoughtdag',
    credentialVault: vault,
    ghSecretWriter: ghExec,
    onAgentReceipt: (receipt) => {
      sessionLog.push(JSON.stringify(receipt));
    },
  });

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory/wizards`;

  const request = async (path, options = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        origin: `http://127.0.0.1:${port}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };

  return {
    workspaceId,
    request,
    buildWizardTool,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('wizard enforces .env .gitignore hard gate, host-only direct writes, zero plaintext in runtime/logs/responses, bash -n script export, archive, boundary confirm, and live key-probe skip', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-wiz-git-'));
  const vaultDir = await mkdtemp(join(tmpdir(), 'phytory-wiz-vault-'));
  initGitWorkspace(wsDir);
  await writeFile(join(wsDir, 'README.md'), '# git repo\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, stdio: 'ignore' });
  await initPhytoryWorkspace(wsDir);

  const vault = new CredentialVault({
    filePath: join(vaultDir, 'secrets.enc'),
    cryptoAdapter: makeAesCryptoAdapter(),
  });
  const ghCalls = [];
  const sessionLog = [];
  const ghExec = async ({ key, value, repo }) => {
    ghCalls.push({ key, repo, receivedStdinLength: value.length, hadPlaintextInArgv: false });
    return { ok: true };
  };

  const ENV_SECRET = 'sk-env-ultra-secret-998877';
  const VAULT_SECRET = 'sk-vault-ultra-secret-665544';
  const GH_SECRET = 'ghp_ultra_secret_token_332211';

  const srv = await startWizardServer(wsDir, { vault, ghExec, sessionLog });
  try {
    // 1. Create wizard -> ephemeral staging in .phytory/runtime/wizards/<slug>/ + bash -n validated template.sh
    const created = await srv.request('', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        slug: 'external-lab-creds',
        title: '配置外部科研平台密钥',
        description: '所有敏感凭证由宿主直写，不进入模型上下文。',
        reusable: false,
        steps: [
          {
            id: 'step-env',
            title: '写入平台 API 密钥到 .env',
            kind: 'secret',
            secretTarget: { target: 'env', key: 'LAB_PLATFORM_KEY', envFile: '.env' },
          },
          {
            id: 'step-vault',
            title: '写入桌面保险库备份令牌',
            kind: 'secret',
            secretTarget: { target: 'credential-vault', key: 'LAB_BACKUP_TOKEN' },
          },
          {
            id: 'step-gh',
            title: '写入 GitHub Actions 触发密钥',
            kind: 'secret',
            secretTarget: { target: 'gh-secret', key: 'LAB_CI_TOKEN', repo: 'example/repo' },
          },
          {
            id: 'step-param',
            title: '填写默认区域',
            kind: 'param',
            paramField: { key: 'LAB_REGION', label: '数据中心区域', defaultValue: 'cn-east', required: true },
          },
          {
            id: 'step-cutover',
            title: '切换到正式生产队列',
            kind: 'irreversible',
            irreversible: true,
            boundaryConfirmNote: '切换后无法自动回退队列绑定。',
          },
        ],
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.storageScope, 'runtime');
    assert.equal(created.json.scriptValidation.ok, true);
    assert.equal(existsSync(join(wsDir, '.phytory/runtime/wizards/external-lab-creds/template.sh')), true);
    assert.equal(existsSync(join(wsDir, 'scripts/external-lab-creds.sh')), false);

    // 2. Git .env .gitignore hard gate MUST BLOCK before .gitignore contains .env
    const blocked = await srv.request('/external-lab-creds/secret', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-env',
        value: ENV_SECRET,
      }),
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.code, 'ENV_NOT_GITIGNORED');
    assert.equal(existsSync(join(wsDir, '.env')), false);
    assert.ok(!blocked.text.includes(ENV_SECRET));

    // 3. One-click patch .gitignore -> then retry .env write succeeds
    const patched = await srv.request('/gitignore-patch', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        envFile: '.env',
      }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.ignored, true);
    const gitignoreContent = await readFile(join(wsDir, '.gitignore'), 'utf8');
    assert.match(gitignoreContent, /^\.env$/m);

    const envWrite = await srv.request('/external-lab-creds/secret', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-env',
        value: ENV_SECRET,
      }),
    });
    assert.equal(envWrite.status, 200);
    assert.equal(envWrite.json.receipt.configured, true);
    assert.equal(envWrite.json.receipt.key, 'LAB_PLATFORM_KEY');
    assert.ok(!envWrite.text.includes(ENV_SECRET));
    const envRaw = await readFile(join(wsDir, '.env'), 'utf8');
    assert.match(envRaw, /LAB_PLATFORM_KEY=/);
    assert.ok(envRaw.includes(ENV_SECRET));
    if (process.platform !== 'win32') {
      const envStat = await stat(join(wsDir, '.env'));
      assert.equal(envStat.mode & 0o777, 0o600);
    }

    // 4. Write directly to desktop CredentialVault
    const vaultWrite = await srv.request('/external-lab-creds/secret', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-vault',
        value: VAULT_SECRET,
      }),
    });
    assert.equal(vaultWrite.status, 200);
    assert.equal(vaultWrite.json.receipt.configured, true);
    assert.ok(!vaultWrite.text.includes(VAULT_SECRET));
    assert.equal((await vault.resolve('LAB_BACKUP_TOKEN'))?.value, VAULT_SECRET);

    // 5. Write directly to gh secret via stdin
    const ghWrite = await srv.request('/external-lab-creds/secret', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-gh',
        value: GH_SECRET,
      }),
    });
    assert.equal(ghWrite.status, 200);
    assert.equal(ghCalls.length, 1);
    assert.equal(ghCalls[0].key, 'LAB_CI_TOKEN');
    assert.equal(ghCalls[0].receivedStdinLength, GH_SECRET.length);
    assert.ok(!ghWrite.text.includes(GH_SECRET));

    // 6. Save non-sensitive param step
    const paramComplete = await srv.request('/external-lab-creds/step', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-param',
        paramValue: 'cn-north',
      }),
    });
    assert.equal(paramComplete.status, 200);
    assert.equal(paramComplete.json.state.nonSensitiveParams.LAB_REGION, 'cn-north');

    // 7. Irreversible step requires boundary confirmation
    const unconfirmed = await srv.request('/external-lab-creds/step', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-cutover',
        boundaryConfirmed: false,
      }),
    });
    assert.equal(unconfirmed.status, 409);
    assert.equal(unconfirmed.json.code, 'BOUNDARY_CONFIRMATION_REQUIRED');

    const confirmed = await srv.request('/external-lab-creds/step', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-cutover',
        boundaryConfirmed: true,
      }),
    });
    assert.equal(confirmed.status, 200);

    // 8. One-click archive reusable wizard to scripts/<slug>.sh + .phytory/artifacts/wizards/<slug>.md
    const archived = await srv.request('/external-lab-creds/archive', {
      method: 'POST',
      body: JSON.stringify({ workspaceId: srv.workspaceId }),
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.json.archivedScriptPath, 'scripts/external-lab-creds.sh');
    assert.equal(existsSync(join(wsDir, 'scripts/external-lab-creds.sh')), true);
    assert.equal(existsSync(join(wsDir, '.phytory/artifacts/wizards/external-lab-creds.md')), true);

    // 9. Zero-secret resume & live key probing on reopen:
    // Simulate a fresh resume state with empty completedStepIds and verify host probes .env & CredentialVault live!
    const stateFile = join(wsDir, '.phytory/runtime/wizards/external-lab-creds/state.json');
    const stateBeforeReset = JSON.parse(await readFile(stateFile, 'utf8'));
    stateBeforeReset.completedStepIds = [];
    await writeFile(stateFile, JSON.stringify(stateBeforeReset, null, 2), 'utf8');

    const resumed = await srv.request(`/external-lab-creds?workspaceId=${srv.workspaceId}`);
    assert.equal(resumed.status, 200);
    const probesByStep = Object.fromEntries(resumed.json.keyProbes.map((p) => [p.stepId, p]));
    assert.equal(probesByStep['step-env'].configured, true);
    assert.equal(probesByStep['step-env'].autoSkipped, true);
    assert.equal(probesByStep['step-vault'].configured, true);
    assert.equal(probesByStep['step-vault'].autoSkipped, true);
    assert.ok(!resumed.text.includes(ENV_SECRET));
    assert.ok(!resumed.text.includes(VAULT_SECRET));
    assert.ok(!resumed.text.includes(GH_SECRET));

    // 10. STRICT ZERO-PLAINTEXT AUDIT across runtime wizards, archived artifacts, scripts, and session log!
    const auditFiles = [
      ...(await collectAllFilesText(join(wsDir, '.phytory/runtime/wizards'))),
      ...(await collectAllFilesText(join(wsDir, '.phytory/artifacts/wizards'))),
      ...(await collectAllFilesText(join(wsDir, 'scripts'))),
    ];
    for (const secret of [ENV_SECRET, VAULT_SECRET, GH_SECRET]) {
      for (const file of auditFiles) {
        assert.ok(
          !file.text.includes(secret),
          `SECURITY VIOLATION: plaintext secret leaked into ${file.path}`,
        );
      }
      for (const entry of sessionLog) {
        assert.ok(
          !entry.includes(secret),
          'SECURITY VIOLATION: plaintext secret leaked into agent/dsh session receipt log',
        );
      }
    }
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test('wizard allows direct .env write in non-Git workspace without requiring .gitignore', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-wiz-nogit-'));
  await initPhytoryWorkspace(wsDir);
  const srv = await startWizardServer(wsDir);
  try {
    const created = await srv.request('', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        slug: 'local-data-key',
        title: '配置本地科研目录密钥',
        steps: [
          {
            id: 'step-1',
            title: '写入数据接口密钥',
            kind: 'secret',
            secretTarget: { target: 'env', key: 'DATASET_TOKEN', envFile: '.env' },
          },
        ],
      }),
    });
    assert.equal(created.status, 201);
    const writeRes = await srv.request('/local-data-key/secret', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: srv.workspaceId,
        stepId: 'step-1',
        value: 'tok-nongit-secret-42',
      }),
    });
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.json.receipt.configured, true);
    assert.ok(!writeRes.text.includes('tok-nongit-secret-42'));
    assert.match(await readFile(join(wsDir, '.env'), 'utf8'), /DATASET_TOKEN=.*tok-nongit-secret-42/);
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});
