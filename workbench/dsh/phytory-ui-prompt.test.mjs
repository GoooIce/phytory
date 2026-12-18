import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs';
import { DEFAULT_PHYTORY_UI_BLOCK_SPECS } from '../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  PHYTORY_UI_PROMPT_ORDER,
  PHYTORY_UI_PROMPT_SECTION_NAME,
  registerPhytoryUiPrompt,
} from './phytory-ui-prompt.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT });

test('phytory-ui host prompt constants and safe registration lifecycle', () => {
  assert.equal(PHYTORY_UI_PROMPT_SECTION_NAME, 'phytory:generative-ui-guidance');
  assert.equal(PHYTORY_UI_PROMPT_ORDER, 9100);
  assert.ok(
    PHYTORY_UI_PROMPT_ORDER > 3200,
    'phytory-ui section must order strictly after base redlines (3200)',
  );
  assert.ok(
    PHYTORY_UI_PROMPT_ORDER < 9500,
    'phytory-ui section must order strictly before trailing scope notes (9500)',
  );

  // Missing systemPrompt service fails open with no-op disposer
  const noopDispose = registerPhytoryUiPrompt({});
  assert.equal(typeof noopDispose, 'function');
  noopDispose();

  // Direct service fallback when ctx.inject is absent
  const recorded = [];
  let disposed = false;
  const directDispose = registerPhytoryUiPrompt({
    systemPrompt: {
      section(def) {
        recorded.push(def);
        return () => {
          disposed = true;
        };
      },
    },
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, PHYTORY_UI_PROMPT_SECTION_NAME);
  assert.equal(recorded[0].order, PHYTORY_UI_PROMPT_ORDER);
  assert.equal(recorded[0].interpolate, false);
  assert.match(recorded[0].text, /```phytory-ui/);
  assert.match(recorded[0].text, /Slider\(/);
  assert.match(recorded[0].text, /SearchInput\(/);
  assert.match(recorded[0].text, /Switch\(/);
  assert.match(recorded[0].text, /sortable/);
  assert.match(recorded[0].text, /@PrefillFollowup/);
  assert.match(recorded[0].text, /PhytoryArtifactBridge\.readWorkspaceAsset/);
  assert.match(recorded[0].text, /\/workspace-assets\/__runtime__\/phytory-offline-viz\.js/);
  assert.doesNotMatch(recorded[0].text, /CopilotKit|OpenUI|A2UI/i);

  directDispose();
  assert.equal(disposed, true);
});

test(
  'real @deepseek-ai/dsh-system-prompt mounts phytory-ui guidance globally across standard and isolated Cordis scopes in strict order with interpolate:false',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg);
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
    const { createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'));
    const { default: SystemPrompt, renderPrompt } = await import(
      require.resolve('@deepseek-ai/dsh-system-prompt')
    );

    const ctx = new Context();
    t.after(async () => {
      await ctx.fiber.dispose();
    });

    // Register BEFORE SystemPrompt plugin mounts to prove ctx.inject(['systemPrompt'], ...) defers cleanly
    const disposePrompt = registerPhytoryUiPrompt(ctx);
    ctx.provide('sessionProjections');
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} };
      },
    });
    await ctx.plugin(SystemPrompt);

    const standardKey = {};
    const scopeAKey = {};
    const scopeBKey = {};
    createScope(ctx, standardKey);
    const scopeA = createScope(ctx, scopeAKey);
    const scopeB = createScope(ctx, scopeBKey);

    await scopeA.ctx.plugin({
      name: 'test-scope-a',
      inject: ['systemPrompt'],
      apply(scopedCtx) {
        scopedCtx.systemPrompt.section({
          name: 'test:base-redlines-a',
          order: 3200,
          interpolate: false,
          text: 'Phytory Base Hard Constraints',
        });
        scopedCtx.systemPrompt.section({
          name: 'test:scope-note-a',
          order: 9500,
          interpolate: false,
          text: '[Scope Note A] literal {{alpha_token}} preserved.',
        });
      },
    });
    await scopeB.ctx.plugin({
      name: 'test-scope-b',
      inject: ['systemPrompt'],
      apply(scopedCtx) {
        scopedCtx.systemPrompt.section({
          name: 'test:base-redlines-b',
          order: 3200,
          interpolate: false,
          text: 'Phytory Base Hard Constraints',
        });
        scopedCtx.systemPrompt.section({
          name: 'test:scope-note-b',
          order: 9500,
          interpolate: false,
          text: '[Scope Note B] literal {{beta_token}} preserved.',
        });
      },
    });

    // 1. Standard scope receives phytory-ui guidance with zero isolated scope leakage
    const stdPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: standardKey }));
    assert.match(stdPrompt, /## Generative Exploration Blocks \(```phytory-ui\)/);
    assert.match(stdPrompt, /@PrefillFollowup\(prompt, label\?\)/);
    assert.match(stdPrompt, /\/grill-me\b/);
    assert.match(stdPrompt, /\/wayfinder\b/);
    assert.match(stdPrompt, /\/to-spec\b/);
    assert.match(stdPrompt, /never auto-send/i);
    assert.match(stdPrompt, /Strictly forbidden: `Query\(\.\.\.\)`, `Mutation\(\.\.\.\)`/);
    assert.doesNotMatch(stdPrompt, /Scope Note A|Scope Note B|alpha_token|beta_token/);
    assert.doesNotMatch(stdPrompt, /CopilotKit|OpenUI|A2UI/i);

    // 2. Scope A receives strict order: 3200 < phytory-ui (9100) < 9500, zero Scope B leakage
    const promptA = renderPrompt(await ctx.systemPrompt.assemble({ scope: scopeAKey }));
    const redlinesIdxA = promptA.indexOf('Phytory Base Hard Constraints');
    const phytoryUiIdxA = promptA.indexOf('## Generative Exploration Blocks (```phytory-ui)');
    const envNoteIdxA = promptA.indexOf('[Scope Note A]');
    assert.ok(redlinesIdxA >= 0);
    assert.ok(phytoryUiIdxA > redlinesIdxA);
    assert.ok(envNoteIdxA > phytoryUiIdxA);
    assert.ok(promptA.includes('{{alpha_token}}'));
    assert.doesNotMatch(promptA, /Scope Note B|beta_token/);

    // 3. Scope B receives strict order and zero Scope A leakage
    const promptB = renderPrompt(await ctx.systemPrompt.assemble({ scope: scopeBKey }));
    assert.ok(promptB.includes('{{beta_token}}'));
    assert.doesNotMatch(promptB, /Scope Note A|alpha_token/);

    // 4. Disposing removes section cleanly and re-registering with literal {{braces}} keeps interpolate:false intact
    disposePrompt();
    const afterDispose = renderPrompt(await ctx.systemPrompt.assemble({ scope: standardKey }));
    assert.doesNotMatch(afterDispose, /## Generative Exploration Blocks/);

    registerPhytoryUiPrompt(ctx, {
      blockSpecs: [
        ...DEFAULT_PHYTORY_UI_BLOCK_SPECS,
        {
          name: 'SampleTemplateNote',
          positionalArgs: ['text'],
          minArgs: 1,
          maxArgs: 1,
          promptDescription: 'SampleTemplateNote(text: "{{literal_not_interpolated}}")',
        },
      ],
    });
    const literalPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: standardKey }));
    assert.ok(literalPrompt.includes('{{literal_not_interpolated}}'));
  },
);

test(
  'workbench/dsh/index.mjs apply() mounts phytory:generative-ui-guidance into host systemPrompt',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg);
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
    const { default: SystemPrompt, renderPrompt } = await import(
      require.resolve('@deepseek-ai/dsh-system-prompt')
    );
    const { apply: applyWorkbenchDsh } = await import('./index.mjs');

    const ctx = new Context();
    t.after(async () => {
      await ctx.fiber.dispose();
    });

    ctx.provide('sessionProjections');
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} };
      },
    });
    await ctx.plugin(SystemPrompt);
    ctx.webServer = { register: () => () => {} };
    ctx.sessions = { list: () => [] };
    ctx.logger = { info() {}, warn() {}, error() {} };

    await applyWorkbenchDsh(ctx, {});

    const rendered = renderPrompt(await ctx.systemPrompt.assemble());
    assert.match(rendered, /## Generative Exploration Blocks \(```phytory-ui\)/);
    assert.match(rendered, /@PrefillFollowup\(prompt, label\?\)/);
    assert.doesNotMatch(rendered, /CopilotKit|OpenUI|A2UI/i);
  },
);
