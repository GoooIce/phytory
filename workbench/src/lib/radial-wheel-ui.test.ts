import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RadialWheelSession } from './radial-wheel.ts';

const directory = await mkdtemp(join(tmpdir(), 'radial-wheel-ui-'));
after(() => rm(directory, { recursive: true, force: true }));

const compiled = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { RadialWheel } from '../canvas/RadialWheel.tsx';

      export function renderWheel(session) {
        return renderToStaticMarkup(
          <RadialWheel session={session} onSelect={() => {}} onCancel={() => {}} />,
        );
      }

      export function renderTwoWheels(a, b) {
        return renderToStaticMarkup(
          <div>
            <RadialWheel session={a} onSelect={() => {}} onCancel={() => {}} />
            <RadialWheel session={b} onSelect={() => {}} onCancel={() => {}} />
          </div>,
        );
      }
    `,
    resolveDir: import.meta.dirname,
    loader: 'tsx',
    sourcefile: 'radial-wheel-ui-harness.tsx',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
  define: { 'import.meta.env': '{}' },
});

const entry = join(directory, 'render.cjs');
await writeFile(entry, compiled.outputFiles[0].text);
const { renderWheel, renderTwoWheels } = createRequire(import.meta.url)(entry) as {
  renderWheel: (session: RadialWheelSession) => string;
  renderTwoWheels: (a: RadialWheelSession, b: RadialWheelSession) => string;
};

function makeSession(overrides: Partial<RadialWheelSession> = {}): RadialWheelSession {
  return {
    x: 420,
    y: 310,
    centerX: 520,
    centerY: 390,
    startX: 520,
    startY: 390,
    flowX: 200,
    flowY: 140,
    pointerId: 1,
    active: null,
    phase: 'dragging',
    openedBy: 'pointer',
    ...overrides,
  };
}

test('RadialWheel renders 3 V2 detached petals, unified Chinese labels, hollow center cancel ring, and a11y menu roles', () => {
  const html = renderWheel(makeSession());

  assert.match(html, /role="menu"/);
  assert.match(html, /aria-label="[^"]+"/);
  assert.match(html, /data-radial-wheel-phase="dragging"/);
  assert.match(html, /left:420px;top:310px/);

  // 3 menuitem petals with exact Chinese labels (root unified as 对话节点)
  const menuItems = html.match(/role="menuitem"/g) ?? [];
  assert.equal(menuItems.length, 3);
  assert.match(html, /对话节点/);
  assert.match(html, /便签/);
  assert.match(html, /文件或文件夹/);
  assert.doesNotMatch(html, /会话节点/);

  // Center hollow ring (r=27) and subtle cancel affordance
  assert.match(html, /<circle[^>]*r="27"/);
  assert.match(html, /data-radial-wheel-cancel=""/);
  assert.match(html, /ESC/);

  // Idle petals use #FFFFFF fill and #E4E2DA stroke
  const idleFills = html.match(/fill="#FFFFFF"/g) ?? [];
  const idleStrokes = html.match(/stroke="#E4E2DA"/g) ?? [];
  assert.equal(idleFills.length, 3);
  assert.equal(idleStrokes.length, 3);

  // Idle state has no active cue and zero fake English subtitles or fake shortcuts
  assert.doesNotMatch(html, /松手创建|点击确认/);
  assert.doesNotMatch(html, /AGENT CHAT|MARKDOWN NOTE|FILE ENCLAVE|Prompt &amp; AI|\bTab\b|\bDrop\b/);
});

test('RadialWheel applies dual-tone active inverted fills, outward radial nudge, and phase-specific minimal cue', () => {
  // Active research sector in dragging phase -> #1F5E4B + 松手创建 + upward nudge
  const draggingRoot = renderWheel(makeSession({ phase: 'dragging', active: 'root' }));
  assert.match(draggingRoot, /data-radial-petal="root"[^>]*data-radial-active="true"/);
  assert.match(draggingRoot, /fill="#1F5E4B"/);
  assert.match(draggingRoot, /translate\(0px, -6px\)|translate\(0px,-6px\)/);
  assert.match(draggingRoot, /松手创建/);
  assert.doesNotMatch(draggingRoot, /点击确认/);
  assert.equal((draggingRoot.match(/data-radial-cue=""/g) ?? []).length, 1);

  // Active note sector in pinned phase -> #9A5B13 + 点击确认 + clickable cancel center
  const pinnedNote = renderWheel(makeSession({ phase: 'pinned', active: 'note' }));
  assert.match(pinnedNote, /data-radial-wheel-phase="pinned"/);
  assert.match(pinnedNote, /data-radial-petal="note"[^>]*data-radial-active="true"/);
  assert.match(pinnedNote, /fill="#9A5B13"/);
  assert.match(pinnedNote, /点击确认/);
  assert.doesNotMatch(pinnedNote, /松手创建/);
  assert.equal((pinnedNote.match(/data-radial-cue=""/g) ?? []).length, 1);
  // Cancel button is enabled in pinned mode
  assert.doesNotMatch(pinnedNote, /data-radial-wheel-cancel=""[^>]*disabled/);

  // Active import sector (research tone) -> #1F5E4B
  const pinnedImport = renderWheel(makeSession({ phase: 'pinned', active: 'import' }));
  assert.match(pinnedImport, /data-radial-petal="import"[^>]*data-radial-active="true"/);
  assert.match(pinnedImport, /fill="#1F5E4B"/);
});

test('RadialWheel generates distinct SVG filter IDs via React useId across instances', () => {
  const html = renderTwoWheels(makeSession({ active: 'root' }), makeSession({ active: 'note' }));
  const filterIds = [...html.matchAll(/<filter id="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(filterIds.length >= 6);
  assert.equal(new Set(filterIds).size, filterIds.length, 'SVG filter IDs must not collide across instances');
  assert.doesNotMatch(html, /id="v2Idle"|id="v2Active"/);
});
