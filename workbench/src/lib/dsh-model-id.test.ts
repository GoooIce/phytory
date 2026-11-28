import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDshModelSpec, toCanvasModelId, toSettingsModelId } from './dsh-model-id.ts';

test('toCanvasModelId converts Settings harness/agent/<provider>/<model> into canvas provider::model', () => {
  assert.equal(
    toCanvasModelId('harness/agent/deepseek-account/deepseek-flash'),
    'deepseek-account::deepseek-flash',
  );
  assert.equal(
    toCanvasModelId('harness/agent/magpie/auto/deepseek-v4.1-flash'),
    'magpie::auto/deepseek-v4.1-flash',
  );
  assert.equal(
    toCanvasModelId('deepseek-account::deepseek-flash'),
    'deepseek-account::deepseek-flash',
  );
  assert.equal(toCanvasModelId('harness/agent'), 'harness/agent');
  assert.equal(toCanvasModelId(undefined), 'harness/agent');
});

test('parseDshModelSpec handles both provider::model and nested harness/agent/provider/model', () => {
  assert.deepEqual(
    parseDshModelSpec('deepseek-account::deepseek-flash'),
    { provider: 'deepseek-account', model: 'deepseek-flash' },
  );
  assert.deepEqual(
    parseDshModelSpec('harness/agent/magpie/auto/deepseek-v4.1-flash'),
    { provider: 'magpie', model: 'auto/deepseek-v4.1-flash' },
  );
  assert.equal(parseDshModelSpec('harness/agent'), null);
  assert.equal(parseDshModelSpec(''), null);
});

test('toSettingsModelId converts provider::model back to Settings harness format', () => {
  assert.equal(
    toSettingsModelId('deepseek-account::deepseek-flash'),
    'harness/agent/deepseek-account/deepseek-flash',
  );
  assert.equal(
    toSettingsModelId('harness/agent/deepseek-account/deepseek-flash'),
    'harness/agent/deepseek-account/deepseek-flash',
  );
  assert.equal(toSettingsModelId('harness/agent'), 'harness/agent');
});
