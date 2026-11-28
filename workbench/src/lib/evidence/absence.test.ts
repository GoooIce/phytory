import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIXTURE_MACHINE, FIXTURE_PLAIN, absenceFor, readFailureCause, type AbsenceCause } from './absence.ts';

const CAUSES: AbsenceCause[] = ['no_record', 'not_generated', 'version_mismatch', 'excluded_fixture', 'api_error'];

test('every cause has its own machine word', () => {
  const words = CAUSES.map((cause) => absenceFor(cause).word);
  assert.equal(new Set(words).size, CAUSES.length, 'the five causes never share a word');
  assert.deepEqual(words, ['not_recorded', 'not_generated', 'version_mismatch', 'fixture_excluded', 'api_error']);
});

test('not_generated says it was never done, not that it was empty', () => {
  const view = absenceFor('not_generated', { subject: '这个表型的 scan summary' });
  assert.match(view.line, /没有生成|没做过/);
  assert.equal(view.retryable, false);
  assert.equal(view.canContinue, true);
  // The empty-result wording belongs to the route, and it must not read like this.
  assert.notEqual(view.line, absenceFor('no_record').line);
});

test('a failed read is an error with a retry, never a quiet absence', () => {
  const view = absenceFor('api_error');
  assert.equal(view.retryable, true);
  assert.equal(view.canContinue, false);
  assert.match(view.line, /读取失败/);
  assert.match(view.line, /不代表没有记录/);
});

test('every cause names who produces the missing thing', () => {
  for (const cause of CAUSES) {
    assert.notEqual(absenceFor(cause).owner.trim(), '', `${cause} names an owner`);
  }
  assert.match(absenceFor('not_generated', { owner: '离线流水线（make gwas-summary）' }).owner, /make gwas-summary/);
});

test('the fixture state keeps the machine word and one plain name', () => {
  assert.equal(FIXTURE_MACHINE, 'fixture');
  assert.equal(FIXTURE_PLAIN, '离线样例');
  assert.equal(absenceFor('excluded_fixture').word, 'fixture_excluded');
});

test('a disabled review capability and a missing snapshot retain different recovery actions', () => {
  assert.equal(readFailureCause({ status: 404, code: 'REVIEW_DISABLED' }, 'review'), 'disabled');
  assert.equal(readFailureCause({ status: 404, code: 'SNAPSHOT_NOT_FOUND' }, 'review'), 'missing_object');
  assert.equal(readFailureCause({ status: 404 }, 'review'), 'api_error');
  assert.equal(readFailureCause({ status: 404, code: 'REVIEW_DISABLED' }, 'runs'), 'api_error');
  const disabled = absenceFor('disabled', { subject: '审阅服务' });
  assert.equal(disabled.retryable, false);
  assert.match(disabled.owner, /运维/);
  assert.equal(absenceFor('api_error').retryable, true);
});

test('recorded emptiness, unrun work, unconfigured input and a truncated listing keep their causes', () => {
  assert.equal(absenceFor('recorded_empty').word, 'recorded_empty');
  assert.match(absenceFor('recorded_empty').line, /已读取|结果为空/);
  assert.equal(absenceFor('not_run').word, 'not_run');
  assert.match(absenceFor('not_run').line, /已确认|未运行/);
  assert.equal(absenceFor('unconfigured').retryable, false);
  assert.match(absenceFor('unconfigured').owner, /运维/);
  assert.equal(absenceFor('truncated').word, 'truncated');
  assert.match(absenceFor('truncated').line, /部分|全部/);
});
