import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs';
import { DEFAULT_PHYTORY_UI_BLOCK_SPECS } from '../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  DOMAIN_MODE_BASE_REDLINES_ORDER,
  DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER,
  apply as applyDomainModeScopePlugin,
} from './domain-mode-scope-plugin.mjs';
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
    PHYTORY_UI_PROMPT_ORDER > DOMAIN_MODE_BASE_REDLINES_ORDER,
    'phytory-ui section must order strictly after ADR-0002 base redlines (3200)',
  );
  assert.ok(
    PHYTORY_UI_PROMPT_ORDER < DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER,
    'phytory-ui section must order strictly before Domain Mode environmentNote (9500)',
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
  assert.match(recorded[0].text, /@PrefillFollowup/);
  assert.doesNotMatch(recorded[0].text, /CopilotKit|OpenUI|A2UI/i);

  directDispose();
  assert.equal(disposed, true);
});

test(
  'real @deepseek-ai/dsh-system-prompt mounts phytory-ui guidance globally across standard and isolated Domain Mode scopes in strict order with interpolate:false',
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
    await ctx.plugin(SystemPrompt);

    const standardKey = {};
    const domainAKey = {};
    const domainBKey = {};
    createScope(ctx, standardKey);
    const domainAScope = createScope(ctx, domainAKey);
    const domainBScope = createScope(ctx, domainBKey);

    applyDomainModeScopePlugin(domainAScope.ctx, {
      packId: 'alpha-pack',
      packName: 'Alpha Pack',
      presetId: 'alpha-mode',
      environmentNote: 'Alpha scope rule with literal {{alpha_token}} preserved.',
    });
    applyDomainModeScopePlugin(domainBScope.ctx, {
      packId: 'beta-pack',
      packName: 'Beta Pack',
      presetId: 'beta-mode',
      environmentNote: 'Beta scope rule with literal {{beta_token}} preserved.',
    });

    // 1. Standard scope receives phytory-ui guidance with zero Domain Mode leakage
    const stdPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: standardKey }));
    assert.match(stdPrompt, /## Generative Exploration Blocks \(```phytory-ui\)/);
    assert.match(stdPrompt, /@PrefillFollowup\(prompt, label\?\)/);
    assert.match(stdPrompt, /\/grill-me\b/);
    assert.match(stdPrompt, /\/wayfinder\b/);
    assert.match(stdPrompt, /\/to-spec\b/);
    assert.match(stdPrompt, /never auto-send/i);
    assert.match(stdPrompt, /Strictly forbidden: `Query\(\.\.\.\)`, `Mutation\(\.\.\.\)`/);
    assert.doesNotMatch(stdPrompt, /Alpha Pack|Beta Pack|alpha_token|beta_token/);
    assert.doesNotMatch(stdPrompt, /CopilotKit|OpenUI|A2UI/i);

    // 2. Domain Mode A receives strict order: Base Redlines (3200) < phytory-ui (9100) < Env Note A (9500), zero Pack B leakage
    const promptA = renderPrompt(await ctx.systemPrompt.assemble({ scope: domainAKey }));
    const redlinesIdxA = promptA.indexOf('Phytory Base Hard Constraints');
    const phytoryUiIdxA = promptA.indexOf('## Generative Exploration Blocks (```phytory-ui)');
    const envNoteIdxA = promptA.indexOf('[Domain Environment Note — Alpha Pack]');
    assert.ok(redlinesIdxA >= 0, 'Domain A missing base redlines');
    assert.ok(phytoryUiIdxA > redlinesIdxA, 'phytory-ui must follow base redlines in Domain A');
    assert.ok(envNoteIdxA > phytoryUiIdxA, 'Domain A environmentNote must follow phytory-ui');
    assert.ok(promptA.includes('{{alpha_token}}'));
    assert.doesNotMatch(promptA, /Beta Pack|beta_token/);
    assert.doesNotMatch(promptA, /CopilotKit|OpenUI|A2UI/i);

    // 3. Domain Mode B receives strict order and zero Pack A leakage
    const promptB = renderPrompt(await ctx.systemPrompt.assemble({ scope: domainBKey }));
    const redlinesIdxB = promptB.indexOf('Phytory Base Hard Constraints');
    const phytoryUiIdxB = promptB.indexOf('## Generative Exploration Blocks (```phytory-ui)');
    const envNoteIdxB = promptB.indexOf('[Domain Environment Note — Beta Pack]');
    assert.ok(redlinesIdxB >= 0, 'Domain B missing base redlines');
    assert.ok(phytoryUiIdxB > redlinesIdxB, 'phytory-ui must follow base redlines in Domain B');
    assert.ok(envNoteIdxB > phytoryUiIdxB, 'Domain B environmentNote must follow phytory-ui');
    assert.ok(promptB.includes('{{beta_token}}'));
    assert.doesNotMatch(promptB, /Alpha Pack|alpha_token/);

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

    await ctx.plugin(SystemPrompt);
    // Provide minimal required host stubs for applyWorkbenchDsh
    ctx.webServer = { register: () => () => {} };
    ctx.sessions = { list: () => [] };
    ctx.logger = { info() {}, warn() {}, error() {} };

    await applyWorkbenchDsh(ctx, { domainExtensions: [] });

    const rendered = renderPrompt(await ctx.systemPrompt.assemble());
    assert.match(rendered, /## Generative Exploration Blocks \(```phytory-ui\)/);
    assert.match(rendered, /@PrefillFollowup\(prompt, label\?\)/);
    assert.doesNotMatch(rendered, /CopilotKit|OpenUI|A2UI/i);
  },
);
