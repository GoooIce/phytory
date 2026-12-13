/**
 * Host `systemPrompt` registrar for `phytory-ui` Generative Exploration Blocks
 * and upper-layer project visualization alignment & `@PrefillFollowup` guidance.
 *
 * Mounted on the root host context so both standard presets and every isolated
 * Domain Mode `agentPreset` scope inherit the section cleanly:
 *   - `PHYTORY_UI_PROMPT_ORDER = 9100` orders strictly after ADR-0002 base
 *     redlines (`3200`) and deliverable file references (`9000`), and strictly
 *     before Domain Mode `environmentNote` (`9500`).
 *   - Uses `interpolate: false` so literal `{{...}}` never triggers template
 *     interpolation errors in `@deepseek-ai/dsh-system-prompt`.
 *   - Defers via `ctx.inject(['systemPrompt'], ...)` (with direct `safeService`
 *     fallback) so minimal mocked hosts without `systemPrompt` fail open.
 */
import { compilePhytoryUiPromptSlice } from '../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import { safeService } from './host-utils.mjs';

export const PHYTORY_UI_PROMPT_SECTION_NAME = 'phytory:generative-ui-guidance';

/**
 * Strictly after `DOMAIN_MODE_BASE_REDLINES_ORDER` (3200) and
 * `DELIVERABLE_FILE_REFERENCES` (9000), strictly before
 * `DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER` (9500).
 */
export const PHYTORY_UI_PROMPT_ORDER = 9100;

export function registerPhytoryUiPrompt(ctx, options = {}) {
  const mountSection = (sCtx) => {
    const systemPrompt = safeService(sCtx, 'systemPrompt');
    if (!systemPrompt || typeof systemPrompt.section !== 'function') return () => {};
    const dispose = systemPrompt.section({
      name: PHYTORY_UI_PROMPT_SECTION_NAME,
      order: PHYTORY_UI_PROMPT_ORDER,
      interpolate: false,
      text: compilePhytoryUiPromptSlice(options?.blockSpecs),
    });
    return typeof dispose === 'function' ? dispose : () => {};
  };

  // Mount synchronously when `systemPrompt` is already active on `ctx` so
  // immediate `systemPrompt.assemble()` calls observe the section without an
  // extra Cordis fiber tick; otherwise defer via `ctx.inject(['systemPrompt'])`.
  const existing = safeService(ctx, 'systemPrompt');
  if (existing && typeof existing.section === 'function') {
    return mountSection(ctx);
  }

  if (typeof ctx?.inject === 'function') {
    let sectionDispose = () => {};
    const fork = ctx.inject(['systemPrompt'], (sCtx) => {
      sectionDispose = mountSection(sCtx);
    });
    return () => {
      try {
        sectionDispose?.();
      } finally {
        sectionDispose = () => {};
        if (typeof fork?.dispose === 'function') fork.dispose();
      }
    };
  }

  return () => {};
}
