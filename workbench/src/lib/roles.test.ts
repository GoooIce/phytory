import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_ROLE_LIB, ROLE_TEMPLATES, effectiveRoles, parseRoleLib, removeCustomRole, rolePromptFor, setRoleHidden, upsertCustomRole } from './roles.ts';

test('the built-in role library is bilingual and keeps its prompts', () => {
  const zh = effectiveRoles('zh', EMPTY_ROLE_LIB);
  const en = effectiveRoles('en', EMPTY_ROLE_LIB);
  assert.equal(zh.length, ROLE_TEMPLATES.length);
  assert.equal(en.length, ROLE_TEMPLATES.length);
  assert.equal(zh[0].name, ROLE_TEMPLATES[0].nameZh);
  assert.equal(en[0].name, ROLE_TEMPLATES[0].nameEn);
  assert.equal(zh[0].prompt, ROLE_TEMPLATES[0].promptZh);
  assert.equal(en[0].prompt, ROLE_TEMPLATES[0].prompt);
  assert.equal(rolePromptFor(ROLE_TEMPLATES[0], 'zh'), ROLE_TEMPLATES[0].promptZh);
});

test('hidden built-ins disappear and custom roles follow them', () => {
  const roles = effectiveRoles('zh', {
    custom: [{ id: 'lab-lead', name: '实验室负责人', prompt: '以实验室负责人身份审查。' }],
    hidden: ['skeptic', 'tutor'],
  });
  assert.equal(roles.some((role) => role.id === 'skeptic'), false);
  assert.equal(roles.some((role) => role.id === 'tutor'), false);
  const custom = roles.at(-1);
  assert.deepEqual(custom, {
    id: 'lab-lead',
    name: '实验室负责人',
    prompt: '以实验室负责人身份审查。',
    builtin: false,
  });
});

test('an empty or missing library leaves the built-ins usable', () => {
  assert.equal(effectiveRoles('zh', null).length, ROLE_TEMPLATES.length);
  assert.equal(effectiveRoles('zh', { custom: [], hidden: [] }).every((role) => role.builtin), true);
});

test('a stored role library is parsed and invalid rows are dropped', () => {
  assert.deepEqual(parseRoleLib(null), EMPTY_ROLE_LIB);
  assert.deepEqual(parseRoleLib({ custom: [{ id: 'a', name: 'A', prompt: 'P' }, { id: '', name: 'B', prompt: 'P' }], hidden: ['skeptic', 'skeptic', 3] }), {
    custom: [{ id: 'a', name: 'A', prompt: 'P' }],
    hidden: ['skeptic'],
  });
});

test('custom roles upsert by id and can be removed', () => {
  const added = upsertCustomRole(EMPTY_ROLE_LIB, { id: 'lab', name: 'Lab lead', prompt: 'Review as PI.' });
  assert.deepEqual(added, { custom: [{ id: 'lab', name: 'Lab lead', prompt: 'Review as PI.' }], hidden: [] });
  const updated = upsertCustomRole(added, { id: 'lab', name: 'Lab PI', prompt: 'Review as PI.' });
  assert.deepEqual(updated.custom, [{ id: 'lab', name: 'Lab PI', prompt: 'Review as PI.' }]);
  assert.deepEqual(removeCustomRole(updated, 'lab'), EMPTY_ROLE_LIB);
});

test('hiding a built-in is reversible and preserves custom roles', () => {
  const lib = setRoleHidden({ custom: [{ id: 'lab', name: 'Lab', prompt: 'P' }], hidden: [] }, 'skeptic', true);
  assert.deepEqual(lib.hidden, ['skeptic']);
  assert.deepEqual(setRoleHidden(lib, 'skeptic', false).hidden, []);
  assert.equal(effectiveRoles('zh', lib).some((role) => role.id === 'skeptic'), false);
});
