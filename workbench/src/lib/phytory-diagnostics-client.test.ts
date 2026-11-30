import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiagnosticSideThoughtPrompt,
  sanitizeDiagnosticDisplayText,
} from './phytory-diagnostics-client.ts';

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
