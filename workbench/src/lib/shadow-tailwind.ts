/**
 * Tailwind v4 Shadow DOM compatibility helper.
 *
 * Chromium ignores CSS `@property` declarations defined inside a ShadowRoot
 * `<style>` element, causing Tailwind v4 utilities that depend on registered
 * custom properties (shadows, rings, transforms, gradients) to fall back to
 * `initial`. Hoisting `@property` blocks once into `document.head` preserves
 * full Shadow DOM selector isolation while keeping Tailwind v4 utilities intact.
 */

const HOISTED_STYLE_ATTR = 'data-phytory-tailwind-properties';

export interface SplitPropertyResult {
  hoistedProperties: string;
  scopedCss: string;
}

/**
 * Combines vendor CSS (e.g. `@xyflow/react/dist/style.css`) with the Tailwind v4
 * workbench stylesheet while keeping vendor defaults in an explicit `xyflow`
 * layer ordered after Tailwind's `base` Preflight and before `components` /
 * `utilities`. Without this, unlayered vendor selectors outrank every
 * `@layer components` rule in `workbench.css`.
 */
export function composeShadowStylesheet(vendorCss: string, workbenchCss: string): string {
  return [
    '@layer properties, theme, base, xyflow, components, utilities;',
    '@layer xyflow {',
    vendorCss,
    '}',
    workbenchCss,
  ].join('\n');
}

/**
 * Splits top-level `@property --name { ... }` blocks out of a CSS string so
 * they can be mounted in the host document while the remaining stylesheet stays
 * encapsulated inside the workbench ShadowRoot.
 */
export function splitAtPropertyRules(css: string): SplitPropertyResult {
  const hoisted: string[] = [];
  let scoped = '';
  let i = 0;

  while (i < css.length) {
    const start = css.indexOf('@property', i);
    if (start === -1) {
      scoped += css.slice(i);
      break;
    }

    const prev = start > 0 ? css[start - 1] : '';
    const next = css[start + '@property'.length] ?? '';
    const isKeywordBoundary =
      (prev === '' || /[\s{};*/]/.test(prev)) && /\s/.test(next);

    if (!isKeywordBoundary) {
      scoped += css.slice(i, start + '@property'.length);
      i = start + '@property'.length;
      continue;
    }

    const openBrace = css.indexOf('{', start);
    if (openBrace === -1) {
      scoped += css.slice(i);
      break;
    }

    let depth = 0;
    let end = openBrace;
    for (; end < css.length; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}') {
        depth--;
        if (depth === 0) {
          end++;
          break;
        }
      }
    }

    if (depth !== 0) {
      scoped += css.slice(i);
      break;
    }

    scoped += css.slice(i, start);
    hoisted.push(css.slice(start, end).trim());
    i = end;
  }

  return {
    hoistedProperties: hoisted.join('\n'),
    scopedCss: scoped,
  };
}

/**
 * Ensures any `@property` declarations from a ShadowRoot stylesheet are hoisted
 * once into `doc.head`, returning the remaining CSS for the shadow `<style>`.
 */
export function hoistShadowProperties(css: string, doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): string {
  const { hoistedProperties, scopedCss } = splitAtPropertyRules(css);
  if (!hoistedProperties || !doc?.head) return scopedCss;

  let hostStyle = doc.head.querySelector(`style[${HOISTED_STYLE_ATTR}]`) as HTMLStyleElement | null;
  if (!hostStyle) {
    hostStyle = doc.createElement('style');
    hostStyle.setAttribute(HOISTED_STYLE_ATTR, '');
    doc.head.appendChild(hostStyle);
  }
  if (hostStyle.textContent !== hoistedProperties) {
    hostStyle.textContent = hoistedProperties;
  }
  return scopedCss;
}
