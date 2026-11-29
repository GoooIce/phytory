import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import { attachCanvasConsultation } from './canvas-consultation.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { savedCanvasPredictions, type CanvasPredictionReceipt } from './canvas-view-prediction.ts';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { consultationCaptureId, consultationContext, decodeConsultationCapture } from './research-consultation-record.ts';
import { parseUiSlice } from './ui-slice.ts';
import { computeNextZoomTier, normalizeLegacyZoomTier } from './zoom.ts';
import { useWorkbench } from '../store.ts';

test('opening a legacy canvas with persisted map/glyph zoom state keeps research-consultation.v1 and canvas-prediction.v1 nodes intact', () => {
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

    const consultationReceipt: ConsultationReceipt = {
      ok: true,
      protocol: 'research-consultation.v1',
      kind: 'research-consultation-receipt.v1',
      binding: {
        taskId: 'consult-attempt-1',
        sessionId: 'sess-legacy',
        requestId: 'rpc-consult-1',
        userMessageId: 'msg-consult-1',
        turn: 1,
        turnSeq: 1,
        publicationCallId: 'pub-consult-1',
      },
      result: {
        summary: '历史研究咨询总结。',
        limitations: ['仅依据历史对话整理。'],
        nextSteps: [{ kind: 'consultation', label: '继续收敛问题', goal: '补齐对照组约束。' }],
      },
      validation: { schema: 'consultation-control-validation.v1', ok: true },
    };
    const consultationExecution: CanvasExecution = {
      version: 1,
      projectId: 'legacy-proj',
      nodeId: 'consult-req',
      attemptId: 'consult-attempt-1',
      startedAt: '2026-01-01T00:00:00Z',
      delivery: 'accepted',
      observation: 'completed',
      sessionId: 'sess-legacy',
      requestId: 'rpc-consult-1',
      userMessageId: 'msg-consult-1',
      turn: 1,
      turnSeq: 1,
      task: { taskId: 'consult-attempt-1', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 },
    };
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
            id: 'consult-req',
            position: { x: 0, y: 0 },
            data: {
              question: '历史咨询问题',
              questionDraft: {
                version: 1,
                projectId: 'legacy-proj',
                requestId: 'consult-req',
                intent: 'root',
                sourceNodeIds: [],
                sourceSnapshots: [],
                question: '历史咨询问题',
                contextText: '历史咨询问题',
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
                composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                researchGoal: { text: '历史咨询问题', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 },
              },
              canvasExecution: consultationExecution,
            },
          },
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
    const withConsultation = attachCanvasConsultation(graph, consultationExecution, {
      state: 'completed',
      issues: [],
      promptText: '历史咨询问题',
      receipt: consultationReceipt,
    })!;
    assert.ok(withConsultation);

    const encoded = encodeGraph(withConsultation, decoded);
    const reloaded = decodeGraph(encoded)!;
    assert.ok(reloaded);

    const consultId = consultationCaptureId(consultationReceipt);
    const consultNode = reloaded.nodes.find(node => node.id === consultId);
    assert.ok(consultNode);
    assert.equal(consultNode.data.response, consultationContext(consultationReceipt));
    assert.equal(decodeConsultationCapture(consultNode.data.researchConsultation)?.receipt.protocol, 'research-consultation.v1');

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
