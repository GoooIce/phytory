import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBoundedJsonString,
  choicesToCriteriaMap,
  escapeXmlAttr,
  escapeXmlText,
  extractAnswersMap,
  extractChoice,
  extractChoiceValue,
  extractProbability,
  sanitizeDecisionReasonCode,
  sanitizeDecisionText,
  utf8ByteLength,
} from '../src/decision-codec.mjs';

test('decision-codec primitives sanitize untrusted text, reason codes, XML markup, bounded JSON, and dual-driver answers', () => {
  assert.equal(sanitizeDecisionText('  alpha\u0000\u202E  beta\n\tgamma  '), 'alpha beta gamma');
  assert.equal(sanitizeDecisionText('abcdef', 3), 'abc');

  assert.equal(sanitizeDecisionReasonCode('Incremental Edit!', { fallback: 'ok' }), 'incremental_edit_');
  assert.equal(sanitizeDecisionReasonCode('OK! secret=sk-123', { fallback: 'unknown', coerce: false }), 'unknown');
  assert.equal(sanitizeDecisionReasonCode('stage1_no_match', { fallback: 'unknown', coerce: false }), 'stage1_no_match');

  assert.equal(escapeXmlAttr('a"b&c<d>e'), 'a&quot;b&amp;c&lt;d&gt;e');
  assert.equal(escapeXmlText('a&b<c>d'), 'a&amp;b&lt;c&gt;d');

  const bounded = buildBoundedJsonString(
    (limit) => JSON.stringify({ prompt: '汉'.repeat(limit), fixed: 'ok' }),
    600,
    { initialPromptLimit: 1400, minPromptLimit: 120 },
  );
  assert.ok(utf8ByteLength(bounded) <= 600);

  assert.deepEqual(
    choicesToCriteriaMap([
      { value: 'prose', description: 'Direct prose' },
      { value: 'stage', description: 'Stage view' },
    ]),
    { prose: 'Direct prose', stage: 'Stage view' },
  );

  const fromArray = extractAnswersMap({
    answers: [
      { name: 'modality', choice: 'artifact', probability: 0.88 },
      { id: 'empty_slot', choice: '   ' },
    ],
  });
  assert.ok(fromArray);
  assert.deepEqual(extractChoice(fromArray.get('modality')), { choice: 'artifact', score: 0.88 });
  assert.equal(extractChoiceValue(fromArray.get('modality')), 'artifact');
  assert.deepEqual(extractChoice(fromArray.get('empty_slot')), { choice: 'none', score: null });
  assert.equal(extractChoiceValue(fromArray.get('empty_slot')), null);

  const fromObject = extractAnswersMap({
    decisions: {
      should_mount: { noul: 0.91 },
      flag_true: true,
    },
  });
  assert.ok(fromObject);
  assert.equal(extractProbability(fromObject.get('should_mount')), 0.91);
  assert.equal(extractProbability(fromObject.get('flag_true')), 1);
});
