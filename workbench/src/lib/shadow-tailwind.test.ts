import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAtPropertyRules } from './shadow-tailwind.ts';

test('splitAtPropertyRules extracts @property blocks and keeps scoped CSS intact', () => {
  const input = [
    ':host { display: block; }',
    '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 0 #0000; }',
    '.btn { color: var(--color-botanical); }',
    '@property --tw-ring-color { syntax: "*"; inherits: false; }',
    '.card { border-radius: 10px; }',
  ].join('\n');

  const { hoistedProperties, scopedCss } = splitAtPropertyRules(input);
  assert.match(hoistedProperties, /@property --tw-shadow/);
  assert.match(hoistedProperties, /@property --tw-ring-color/);
  assert.doesNotMatch(scopedCss, /@property/);
  assert.match(scopedCss, /:host \{ display: block; \}/);
  assert.match(scopedCss, /\.btn \{ color: var\(--color-botanical\); \}/);
  assert.match(scopedCss, /\.card \{ border-radius: 10px; \}/);
});

test('splitAtPropertyRules returns original CSS untouched when no @property rules exist', () => {
  const input = '.wb-root { background: #faf9f6; }';
  const { hoistedProperties, scopedCss } = splitAtPropertyRules(input);
  assert.equal(hoistedProperties, '');
  assert.equal(scopedCss, input);
});
