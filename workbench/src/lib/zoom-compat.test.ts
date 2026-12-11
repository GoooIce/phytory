import assert from 'node:assert/strict';
import test from 'node:test';
import { savedCanvasPredictions, type CanvasPredictionReceipt } from './structured-research/index.ts';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { parseUiSlice } from './ui-slice.ts';
import { computeNextZoomTier, normalizeLegacyZoomTier } from './zoom.ts';
import { useWorkbench } from '../store.ts';

test('opening a canvas with persisted map/glyph zoom state normalizes zoom tier and keeps canvas-prediction.v1 nodes intact', () => {
  registerDomainExtension({
    id: 'test-zoom-compat',
    predictionPolicy: {
      conditions: ['cond_a', 'cond_b'],
      readTools: ['read_observations'],
      pairedTools: [],
      conditionLabels: { cond_a: '条件 A', cond_b: '条件 B' },
    },
  });
  try {
    const legacyUiMap = parseUiSlice(JSON.stringify({
      route: 'canvas',
      viewport: { x: -80, y: 40, zoom: 0.8 },
      zoomTier: 'map',
    }));
    assert.equal(legacyUiMap.slice.zoomTier, 'overview');
    assert.equal(computeNextZoomTier(legacyUiMap.slice.zoomTier, legacyUiMap.slice.viewport.zoom), 'overview');

    const legacyUiGlyph = parseUiSlice(JSON.stringify({
      route: 'canvas',
      viewport: { x: 0, y: 0, zoom: 0.2 },
      zoomTier: 'glyph',
    }));
    assert.equal(legacyUiGlyph.slice.zoomTier, 'overview');
    assert.equal(legacyUiGlyph.slice.viewport.zoom, 0.25);
    assert.equal(computeNextZoomTier(legacyUiGlyph.slice.zoomTier, legacyUiGlyph.slice.viewport.zoom), 'overview');
    assert.equal(normalizeLegacyZoomTier('corrupt'), 'work');

    const predictionReceipt: CanvasPredictionReceipt = {
      nodeId: 'pred-req',
      attemptId: 'pred-attempt-1',
      sessionId: 'sess-legacy',
      requestId: 'rpc-pred-1',
      userMessageId: 'msg-pred-1',
      callId: 'call-pred-1',
      turn: 2,
      turnSeq: 10,
      callSeq: 12,
      resultSeq: 15,
      firstReadSeq: 20,
      prediction: {
        prediction_id: 'pred-001',
        text: '在 cond_a 下目标信号应当保持正向趋势。',
        target_condition: 'cond_a',
      },
    };

    const rawCanvas = {
      version: 2,
      zoomTier: 'glyph',
      state: {
        nodes: [
          {
            id: 'pred-req',
            position: { x: 480, y: 0 },
            data: {
              question: '历史科学预测节点',
              response: '已记录预注册预测。',
              canvasPublicPredictions: [predictionReceipt],
            },
          },
        ],
        edges: [],
      },
    };

    const decoded = decodeGraph(rawCanvas)!;
    assert.ok(decoded);
    const graph: WorkbenchGraph = { ...decoded, source: 'project', projectId: 'legacy-proj' };
    const encoded = encodeGraph(graph, decoded);
    const reloaded = decodeGraph(encoded)!;
    assert.ok(reloaded);

    const predNode = reloaded.nodes.find(node => node.id === 'pred-req');
    assert.ok(predNode);
    const savedPredictions = savedCanvasPredictions(predNode);
    assert.equal(savedPredictions.length, 1);
    assert.equal(savedPredictions[0].prediction.prediction_id, 'pred-001');
    assert.equal(savedPredictions[0].callId, 'call-pred-1');
  } finally {
    clearDomainExtensions();
  }
});

test('useWorkbench setViewport clamps zoom to 0.25-2.0 and tracks two-tier hysteresis without flapping', () => {
  const prevViewport = useWorkbench.getState().viewport;
  const prevTier = useWorkbench.getState().zoomTier;
  const prevRestored = useWorkbench.getState().restoredViewport;
  try {
    useWorkbench.setState({ viewport: { x: 0, y: 0, zoom: 1.0 }, zoomTier: 'work', restoredViewport: false });

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 0.80 });
    assert.equal(useWorkbench.getState().viewport.zoom, 0.80);
    assert.equal(useWorkbench.getState().zoomTier, 'work');

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 0.75 });
    assert.equal(useWorkbench.getState().zoomTier, 'overview');

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 0.1 });
    assert.equal(useWorkbench.getState().viewport.zoom, 0.25);
    assert.equal(useWorkbench.getState().zoomTier, 'overview');

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 0.80 });
    assert.equal(useWorkbench.getState().zoomTier, 'overview');

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 0.85 });
    assert.equal(useWorkbench.getState().zoomTier, 'work');

    useWorkbench.getState().setViewport({ x: 0, y: 0, zoom: 4.0 });
    assert.equal(useWorkbench.getState().viewport.zoom, 2.0);
    assert.equal(useWorkbench.getState().zoomTier, 'work');
  } finally {
    useWorkbench.setState({ viewport: prevViewport, zoomTier: prevTier, restoredViewport: prevRestored });
  }
});
