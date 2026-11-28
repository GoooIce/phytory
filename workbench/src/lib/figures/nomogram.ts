/**
 * Pure risk/survival evaluation & SVG diagram builder for `InteractiveNomogram` (ADR 0036).
 *
 * All model fitting (Logistic MLE / Cox PH partial likelihood) occurs in dsh
 * Python/R runtimes (`pipeline/stat_charts.py`). This module evaluates strictly
 * from fitted coefficients and predictor bounds.
 */
import type { NomogramPayload, NomogramPredictor } from './analysis-chart.ts';

export type NomogramValues = Record<string, number | string>;

export interface NomogramContribution {
  name: string;
  label: string;
  value: number | string;
  displayValue: string;
  betaDelta: number;
  points: number;
  maxPoints: number;
}

export interface NomogramSurvivalReadout {
  label: string;
  time: number;
  probability: number;
}

export interface NomogramEvaluation {
  contributions: NomogramContribution[];
  totalPoints: number;
  maxTotalPoints: number;
  linearPredictor: number;
  eventProbability: number | null;
  survivals: NomogramSurvivalReadout[];
  pointsPerUnitBeta: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function predictorBetaBounds(predictor: NomogramPredictor): { minBeta: number; maxBeta: number } {
  if (predictor.kind === 'continuous') {
    const a = predictor.coefficient * (predictor.min - predictor.reference);
    const b = predictor.coefficient * (predictor.max - predictor.reference);
    return { minBeta: Math.min(a, b), maxBeta: Math.max(a, b) };
  }
  const coeffs = predictor.levels.map(level => level.coefficient);
  return { minBeta: Math.min(...coeffs), maxBeta: Math.max(...coeffs) };
}

export function defaultNomogramValues(payload: NomogramPayload): NomogramValues {
  const values: NomogramValues = {};
  for (const pred of payload.predictors) {
    if (pred.kind === 'continuous') {
      const raw = pred.defaultValue ?? (pred.min + pred.max) / 2;
      values[pred.name] = clamp(raw, pred.min, pred.max);
    } else {
      const exists = pred.defaultValue && pred.levels.some(level => level.value === pred.defaultValue);
      values[pred.name] = exists ? pred.defaultValue! : pred.levels[0].value;
    }
  }
  return values;
}

export function evaluateNomogram(
  payload: NomogramPayload,
  inputValues: NomogramValues,
): NomogramEvaluation {
  const bounds = payload.predictors.map(predictorBetaBounds);
  const maxSpan = Math.max(
    1e-9,
    ...bounds.map(item => Math.abs(item.maxBeta - item.minBeta)),
  );
  const pointsPerUnitBeta = payload.maxAxisPoints / maxSpan;

  let linearPredictor = payload.intercept;
  let totalPoints = 0;
  let maxTotalPoints = 0;
  const contributions: NomogramContribution[] = [];

  payload.predictors.forEach((pred, index) => {
    const bound = bounds[index];
    const span = bound.maxBeta - bound.minBeta;
    const maxPoints = span * pointsPerUnitBeta;
    maxTotalPoints += maxPoints;

    if (pred.kind === 'continuous') {
      const raw = inputValues[pred.name];
      const numeric = typeof raw === 'number' && Number.isFinite(raw)
        ? raw
        : typeof raw === 'string' && Number.isFinite(Number(raw))
          ? Number(raw)
          : (pred.defaultValue ?? (pred.min + pred.max) / 2);
      const clamped = clamp(numeric, pred.min, pred.max);
      const beta = pred.coefficient * (clamped - pred.reference);
      const points = (beta - bound.minBeta) * pointsPerUnitBeta;
      linearPredictor += beta;
      totalPoints += points;
      contributions.push({
        name: pred.name,
        label: pred.label,
        value: clamped,
        displayValue: pred.unit ? `${clamped} ${pred.unit}` : String(clamped),
        betaDelta: beta,
        points,
        maxPoints,
      });
    } else {
      const raw = String(inputValues[pred.name] ?? pred.defaultValue ?? pred.levels[0].value);
      const chosen = pred.levels.find(level => level.value === raw) ?? pred.levels[0];
      const beta = chosen.coefficient;
      const points = (beta - bound.minBeta) * pointsPerUnitBeta;
      linearPredictor += beta;
      totalPoints += points;
      contributions.push({
        name: pred.name,
        label: pred.label,
        value: chosen.value,
        displayValue: chosen.label,
        betaDelta: beta,
        points,
        maxPoints,
      });
    }
  });

  if (payload.modelType === 'logistic') {
    const prob = 1 / (1 + Math.exp(-clamp(linearPredictor, -35, 35)));
    return {
      contributions,
      totalPoints,
      maxTotalPoints,
      linearPredictor,
      eventProbability: prob,
      survivals: [],
      pointsPerUnitBeta,
    };
  }

  const hazardRatio = Math.exp(clamp(linearPredictor, -20, 20));
  const survivals: NomogramSurvivalReadout[] = (payload.baselineSurvivals ?? []).map(horizon => ({
    label: horizon.label,
    time: horizon.time,
    probability: clamp(Math.pow(horizon.baselineSurvival, hazardRatio), 0, 1),
  }));

  return {
    contributions,
    totalPoints,
    maxTotalPoints,
    linearPredictor,
    eventProbability: null,
    survivals,
    pointsPerUnitBeta,
  };
}
