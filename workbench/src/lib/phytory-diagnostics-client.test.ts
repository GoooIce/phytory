import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildArchitectureAuditJumpPrompt,
  buildDiagnosticSideThoughtPrompt,
  sanitizeDiagnosticDisplayText,
} from './phytory-diagnostics-client.ts';

test('buildArchitectureAuditJumpPrompt produces a redacted /improve-codebase-architecture draft with diagnostic context pointer', () => {
  const prompt = buildArchitectureAuditJumpPrompt({
    workItemId: 'dia-12345678',
    relativePath: '.phytory/work/diagnostics/01-log2fc-nan.md',
    title: '排查 log2FC NaN 漂移（密钥 sk-proj-1234567890abcdefghij）',
    summary: 'pipeline/norm.py 把文件读取与归一化计算耦合在一起，缺少验证接缝（参考 /Users/alice/lab/data.tsv）',
    targetPath: 'pipeline/norm.py',
  });

  assert.match(prompt, /^\/improve-codebase-architecture\s/);
  assert.match(prompt, /dia-12345678/);
  assert.match(prompt, /pipeline\/norm\.py/);
  assert.doesNotMatch(prompt, /sk-proj-1234567890/);
  assert.doesNotMatch(prompt, /\/Users\/alice/);
  assert.match(prompt, /<REDACTED>/);
});

test('buildDiagnosticSideThoughtPrompt builds a side experiment thought prompt without leaking secrets', () => {
  const prompt = buildDiagnosticSideThoughtPrompt({
    workItemId: 'dia-87654321',
    title: '排查接口超时（192.168.12.34）',
    phase: 3,
  });

  assert.match(prompt, /dia-87654321/);
  assert.match(prompt, /Phase 3/);
  assert.doesNotMatch(prompt, /192\.168\.12\.34/);
  assert.match(prompt, /<REDACTED>/);
});

test('sanitizeDiagnosticDisplayText defensively masks secrets and paths before UI render', () => {
  const raw = 'Authorization: Bearer tok_ui_leak_9999 at /home/bob/work/app.py';
  const clean = sanitizeDiagnosticDisplayText(raw);
  assert.doesNotMatch(clean, /tok_ui_leak_9999|\/home\/bob/);
  assert.match(clean, /<REDACTED>/);
});
