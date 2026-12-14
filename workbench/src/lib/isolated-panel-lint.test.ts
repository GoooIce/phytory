import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const WORKBENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ESLINT_BIN = join(
  WORKBENCH_DIR,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'eslint.cmd' : 'eslint',
);

interface EslintMessage {
  ruleId?: string | null;
  message: string;
}

interface EslintFileResult {
  messages: EslintMessage[];
}

function lintTsxSnippet(code: string): { exitCode: number; results: EslintFileResult[] } {
  try {
    const stdout = execFileSync(
      ESLINT_BIN,
      ['--stdin', '--stdin-filename', 'src/evidence/__lint-check__.tsx', '--format', 'json'],
      {
        cwd: WORKBENCH_DIR,
        input: code,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    return { exitCode: 0, results: JSON.parse(stdout) as EslintFileResult[] };
  } catch (err: unknown) {
    const execErr = err as { status?: number; stdout?: string | Buffer };
    return {
      exitCode: typeof execErr?.status === 'number' ? execErr.status : 1,
      results: JSON.parse(String(execErr?.stdout || '[]')) as EslintFileResult[],
    };
  }
}

test('workbench ESLint rejects unmemoized inline payload expressions on <IsolatedDomainPanel> and allows memoized refs', () => {
  const inlineCall = lintTsxSnippet(
    `import React from 'react';
declare function IsolatedDomainPanel(props: { panelId: string; title: string; url: string; payload?: unknown }): React.ReactElement;
declare function buildPayload(): Record<string, unknown>;
export function BadCall() {
  return <IsolatedDomainPanel panelId="p" title="t" url="/workspace-assets/ws-1/panel.html" payload={buildPayload()} />;
}
`,
  );
  assert.equal(inlineCall.exitCode, 1);
  assert.ok(
    inlineCall.results[0]?.messages.some((m) => m.ruleId === 'no-restricted-syntax' && /useMemo/i.test(m.message)),
    'inline CallExpression payload must trigger no-restricted-syntax',
  );

  const inlineObject = lintTsxSnippet(
    `import React from 'react';
declare function IsolatedDomainPanel(props: { panelId: string; title: string; url: string; payload?: unknown }): React.ReactElement;
export function BadObject() {
  return <IsolatedDomainPanel panelId="p" title="t" url="/workspace-assets/ws-1/panel.html" payload={{ workspaceId: 'ws-1' }} />;
}
`,
  );
  assert.equal(inlineObject.exitCode, 1);
  assert.ok(
    inlineObject.results[0]?.messages.some((m) => m.ruleId === 'no-restricted-syntax' && /useMemo/i.test(m.message)),
    'inline ObjectExpression payload must trigger no-restricted-syntax',
  );

  const memoized = lintTsxSnippet(
    `import React, { useMemo } from 'react';
declare function IsolatedDomainPanel(props: { panelId: string; title: string; url: string; payload?: unknown }): React.ReactElement;
export function GoodMemo() {
  const payload = useMemo(() => ({ workspaceId: 'ws-1' }), []);
  return <IsolatedDomainPanel panelId="p" title="t" url="/workspace-assets/ws-1/panel.html" payload={payload} />;
}
`,
  );
  assert.equal(memoized.exitCode, 0);
  assert.equal(memoized.results[0]?.messages.length, 0);
});
