import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultNomogramValues,
  evaluateNomogram,
} from './nomogram.ts';
import type { NomogramPayload } from './analysis-chart.ts';

const logisticNomogram: NomogramPayload = {
  kind: 'nomogram',
  modelType: 'logistic',
  outcomeLabel: '30天并发症发生概率',
  intercept: -4.0,
  maxAxisPoints: 100,
  predictors: [
    {
      name: 'age',
      label: '年龄',
      kind: 'continuous',
      min: 30,
      max: 80,
      step: 1,
      defaultValue: 55,
      unit: '岁',
      coefficient: 0.05,
      reference: 30,
    },
    {
      name: 'stage',
      label: '临床分期',
      kind: 'categorical',
      defaultValue: 'II',
      levels: [
        { value: 'I', label: 'I 期', coefficient: 0.0 },
        { value: 'II', label: 'II 期', coefficient: 0.8 },
        { value: 'III', label: 'III 期', coefficient: 2.0 },
      ],
    },
  ],
};

const coxNomogram: NomogramPayload = {
  kind: 'nomogram',
  modelType: 'cox',
  outcomeLabel: '总生存概率',
  intercept: 0,
  maxAxisPoints: 100,
  baselineSurvivals: [
    { label: '1 年生存率', time: 12, baselineSurvival: 0.90 },
    { label: '3 年生存率', time: 36, baselineSurvival: 0.72 },
  ],
  predictors: [
    {
      name: 'biomarker',
      label: '生物标志物',
      kind: 'continuous',
      min: 0,
      max: 10,
      step: 0.5,
      defaultValue: 2,
      coefficient: 0.2,
      reference: 0,
    },
    {
      name: 'treatment',
      label: '治疗分组',
      kind: 'categorical',
      defaultValue: 'control',
      levels: [
        { value: 'control', label: '对照组', coefficient: 0 },
        { value: 'targeted', label: '靶向治疗', coefficient: -0.6 },
      ],
    },
  ],
};

test('evaluateNomogram computes exact Logistic probability and 0-100 points across boundary inputs', () => {
  // Largest beta span: age has 0.05 * (80 - 30) = 2.5 -> 100 points; stage has 2.0 -> 80 points.
  const minEval = evaluateNomogram(logisticNomogram, { age: 30, stage: 'I' });
  // eta = -4.0 + 0.05*(30-30) + 0 = -4.0
  const expectedMinProb = 1 / (1 + Math.exp(4.0));
  assert.ok(Math.abs(minEval.linearPredictor - (-4.0)) < 1e-9);
  assert.ok(Math.abs((minEval.eventProbability ?? 0) - expectedMinProb) < 1e-9);
  assert.ok(Math.abs(minEval.totalPoints - 0) < 1e-9);

  const maxEval = evaluateNomogram(logisticNomogram, { age: 80, stage: 'III' });
  // eta = -4.0 + 2.5 + 2.0 = 0.5
  const expectedMaxProb = 1 / (1 + Math.exp(-0.5));
  assert.ok(Math.abs(maxEval.linearPredictor - 0.5) < 1e-9);
  assert.ok(Math.abs((maxEval.eventProbability ?? 0) - expectedMaxProb) < 1e-9);
  assert.ok(Math.abs(maxEval.totalPoints - 180) < 1e-9);
  assert.ok(Math.abs(maxEval.contributions[0].points - 100) < 1e-9);
  assert.ok(Math.abs(maxEval.contributions[1].points - 80) < 1e-9);

  // Out-of-range continuous inputs clamp to declared domain bounds.
  const clamped = evaluateNomogram(logisticNomogram, { age: 999, stage: 'III' });
  assert.equal(clamped.contributions[0].value, 80);
  assert.ok(Math.abs((clamped.eventProbability ?? 0) - expectedMaxProb) < 1e-9);
});

test('evaluateNomogram computes exact Cox PH survival S(t) = S0(t)^exp(eta)', () => {
  const defaults = defaultNomogramValues(coxNomogram);
  assert.deepEqual(defaults, { biomarker: 2, treatment: 'control' });

  const res = evaluateNomogram(coxNomogram, { biomarker: 5, treatment: 'targeted' });
  // eta = 0 + 0.2*(5 - 0) + (-0.6) = 0.4
  const expectedEta = 0.4;
  const expectedS1 = Math.pow(0.90, Math.exp(expectedEta));
  const expectedS3 = Math.pow(0.72, Math.exp(expectedEta));
  assert.ok(Math.abs(res.linearPredictor - expectedEta) < 1e-9);
  assert.equal(res.survivals.length, 2);
  assert.ok(Math.abs(res.survivals[0].probability - expectedS1) < 1e-9);
  assert.ok(Math.abs(res.survivals[1].probability - expectedS3) < 1e-9);
  // Higher risk (control, biomarker=10) yields strictly lower survival.
  const highRisk = evaluateNomogram(coxNomogram, { biomarker: 10, treatment: 'control' });
  assert.ok(highRisk.survivals[0].probability < res.survivals[0].probability);
  assert.ok(highRisk.survivals[1].probability < res.survivals[1].probability);
});
