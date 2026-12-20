import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const LOADING_HTML_PATH = new URL('../shell/loading.html', import.meta.url);

function runLoadingInlineScript(html, { search = '', language = 'zh-CN' } = {}) {
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(scriptMatch, 'expected inline bootstrap script in loading.html for locale and theme');

  const elements = new Map();
  const makeEl = (id) => {
    const el = {
      id,
      textContent: '',
      attributes: new Map(),
      setAttribute(name, value) {
        this.attributes.set(name, String(value));
      },
      getAttribute(name) {
        return this.attributes.get(name) ?? null;
      },
    };
    elements.set(id, el);
    return el;
  };

  for (const id of [
    'loading-badge',
    'loading-title',
    'loading-detail',
    'loading-progress',
    'loading-footer',
    'loading-workbench-label',
    'loading-shell-tag',
  ]) {
    makeEl(id);
  }

  const rootAttrs = new Map();
  const documentElement = {
    lang: 'zh-CN',
    setAttribute(name, value) {
      rootAttrs.set(name, String(value));
    },
    getAttribute(name) {
      return rootAttrs.get(name) ?? null;
    },
  };

  const doc = {
    title: '',
    documentElement,
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };

  const sandbox = {
    URLSearchParams,
    document: doc,
    window: { location: { search } },
    navigator: { language },
  };
  vm.runInNewContext(scriptMatch[1], sandbox);
  return { doc, documentElement, elements };
}

test('loading.html removes static decorative subsystem rows and retired Credential Vault copy', async () => {
  const html = await readFile(LOADING_HTML_PATH, 'utf8');

  assert.doesNotMatch(html, /本机凭证保险库/);
  assert.doesNotMatch(html, /Credential Vault/i);
  assert.doesNotMatch(html, /本地隔离工作台宿主/);
  assert.doesNotMatch(html, /Isolated Host/i);
  assert.doesNotMatch(html, /只读科学计算环境/);
  assert.doesNotMatch(html, /Python Runtime/i);
  assert.doesNotMatch(html, /Structured Initialization Subsystems/i);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /shell\.css/);
  // Must not hardcode data-theme="archival-light" on <html> so OS dark mode CSS rule applies before JS.
  assert.doesNotMatch(html, /<html\b[^>]*data-theme=/i);
});

test('loading.html supports Chinese and English loading copy and explicit workbench themes', async () => {
  const html = await readFile(LOADING_HTML_PATH, 'utf8');

  const zh = runLoadingInlineScript(html, { language: 'zh-CN' });
  assert.equal(zh.documentElement.lang, 'zh-CN');
  assert.match(zh.doc.title, /禾络|Phytory/);
  assert.match(zh.elements.get('loading-title').textContent, /正在启动/);
  assert.doesNotMatch(zh.elements.get('loading-detail').textContent, /凭证保险库/);
  assert.equal(zh.documentElement.getAttribute('data-theme'), null);

  const en = runLoadingInlineScript(html, { language: 'en-US' });
  assert.equal(en.documentElement.lang, 'en');
  assert.match(en.doc.title, /Starting Phytory/i);
  assert.match(en.elements.get('loading-title').textContent, /Starting Phytory/i);
  assert.match(en.elements.get('loading-detail').textContent, /workbench/i);
  assert.match(en.elements.get('loading-progress').getAttribute('aria-label') ?? '', /Starting/i);
  assert.match(en.elements.get('loading-footer').textContent, /Local-first/i);

  const forcedEnDark = runLoadingInlineScript(html, {
    search: '?locale=en&theme=precision-dark',
    language: 'zh-CN',
  });
  assert.equal(forcedEnDark.documentElement.lang, 'en');
  assert.equal(forcedEnDark.documentElement.getAttribute('data-theme'), 'precision-dark');

  const forcedZhCommand = runLoadingInlineScript(html, {
    search: '?lang=zh&theme=command-dark',
    language: 'en-US',
  });
  assert.equal(forcedZhCommand.documentElement.lang, 'zh-CN');
  assert.equal(forcedZhCommand.documentElement.getAttribute('data-theme'), 'command-dark');

  const forcedLight = runLoadingInlineScript(html, {
    search: '?theme=archival-light',
    language: 'zh-CN',
  });
  assert.equal(forcedLight.documentElement.getAttribute('data-theme'), 'archival-light');

  const invalidTheme = runLoadingInlineScript(html, {
    search: '?theme=bogus-theme',
    language: 'zh-CN',
  });
  assert.equal(invalidTheme.documentElement.getAttribute('data-theme'), null);
});
