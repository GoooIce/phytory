import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDED_TUTORIAL_STEPS, buildGuidedTutorialGraph } from './guided-tutorial.ts';
import { savedCanvasView } from './canvas-composed-view.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

type TutorialHarness = Record<string, unknown> & {
  runTutorialLifecycle: () => {
    openedActive: boolean;
    openedReadOnly: boolean;
    openedRoute: string;
    openedProjectsCount: number;
    stepLandmarks: Array<string | undefined>;
    exitedActive: boolean;
    exitedReadOnly: boolean;
    exitedRoute: string;
    exitedProjectsCount: number;
  };
  renderStepper: (step: number) => string;
};

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<TutorialHarness>({
  resolveDir,
  prefix: 'phytory-tutorial-test-',
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { GuidedTutorialStepper } from '../canvas/GuidedTutorialStepper.tsx';
    import { useWorkbench } from '../store.ts';
    import { emptyHistory } from './history.ts';

    export function runTutorialLifecycle() {
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: null,
        projectName: null,
        readOnly: false,
        route: 'aux',
        projects: [],
        nodes: [],
        edges: [],
        history: emptyHistory(),
        tutorialActive: false,
        tutorialStep: 0,
        tutorialReturnSnapshot: null,
      });

      useWorkbench.getState().openGuidedTutorial();
      const opened = useWorkbench.getState();
      const stepLandmarks = [opened.focusRequest?.id];
      for (const idx of [1, 2, 3]) {
        useWorkbench.getState().setTutorialStep(idx);
        stepLandmarks.push(useWorkbench.getState().focusRequest?.id);
      }

      useWorkbench.getState().exitGuidedTutorial();
      const exited = useWorkbench.getState();

      return {
        openedActive: opened.tutorialActive,
        openedReadOnly: opened.readOnly,
        openedRoute: opened.route,
        openedProjectsCount: opened.projects.length,
        stepLandmarks,
        exitedActive: exited.tutorialActive,
        exitedReadOnly: exited.readOnly,
        exitedRoute: exited.route,
        exitedProjectsCount: exited.projects.length,
      };
    }

    export function renderStepper(step) {
      return renderToStaticMarkup(
        React.createElement(GuidedTutorialStepper, {
          tutorialActive: true,
          tutorialStep: step,
          onSetStep: () => {},
          onExit: () => {},
        }),
      );
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('guided tutorial steps have 4 valid items and Step 1 copy avoids pointing at hidden read-only tutorial toolbar controls', () => {
  assert.equal(GUIDED_TUTORIAL_STEPS.length, 4);
  for (const step of GUIDED_TUTORIAL_STEPS) {
    assert.ok(step.id);
    assert.ok(step.title);
    assert.ok(step.landmarkNodeId);
    assert.ok(step.description);
  }
  const step1 = GUIDED_TUTORIAL_STEPS[0];
  assert.doesNotMatch(
    step1.description,
    /顶栏切换全局默认模型/,
    'Step 1 copy must not claim hidden read-only tutorial top-bar controls are currently visible',
  );
  assert.match(step1.description, /退出教程/);
  assert.match(step1.description, /执行通道/);
});

test('buildGuidedTutorialGraph produces valid wiring, valid static Composed View, and zero banned domain words', () => {
  const graph = buildGuidedTutorialGraph();
  assert.ok(graph.nodes.length >= 8);
  assert.ok(graph.edges.length >= 3);

  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  for (const step of GUIDED_TUTORIAL_STEPS) {
    assert.ok(nodeIds.has(step.landmarkNodeId), `Landmark node ${step.landmarkNodeId} must exist in graph`);
  }

  for (const edge of graph.edges) {
    assert.ok(nodeIds.has(edge.source), `Edge source ${edge.source} must exist`);
    assert.ok(nodeIds.has(edge.target), `Edge target ${edge.target} must exist`);
    assert.notEqual(edge.source, edge.target, 'No self edges');
  }

  assert.equal(nodeIds.size, graph.nodes.length, 'Node IDs must be unique');
  const edgeIds = new Set(graph.edges.map((e) => e.id));
  assert.equal(edgeIds.size, graph.edges.length, 'Edge IDs must be unique');

  const step4Node = graph.nodes.find((n) => n.id === 'tut-node-4-composed');
  assert.ok(step4Node);
  const parsedView = savedCanvasView(step4Node.data.canvasResearchView);
  assert.ok(parsedView, 'Step 4 composed view must pass savedCanvasView validation');
  assert.equal(parsedView.mode, 'static');
  assert.ok(parsedView.declarations[0].declaration.components.length >= 2);

  const serialized = JSON.stringify(graph).toLowerCase();
  assert.equal(serialized.includes('maize'), false);
  assert.equal(serialized.includes('/ask-hl'), false);
  assert.equal(serialized.includes('copilotkit'), false);
});

test('tutorial store lifecycle is read-only, steps across all 4 landmarks, and never persists a project', async () => {
  const harness = await harnessPromise;
  const res = harness.runTutorialLifecycle();
  assert.equal(res.openedActive, true);
  assert.equal(res.openedReadOnly, true);
  assert.equal(res.openedRoute, 'canvas');
  assert.equal(res.openedProjectsCount, 0);
  assert.deepEqual(res.stepLandmarks, GUIDED_TUTORIAL_STEPS.map((s) => s.landmarkNodeId));
  assert.equal(res.exitedActive, false);
  assert.equal(res.exitedReadOnly, false);
  assert.equal(res.exitedRoute, 'aux');
  assert.equal(res.exitedProjectsCount, 0);
});

test('GuidedTutorialStepper renders step controls and exit action', async () => {
  const harness = await harnessPromise;
  const html = harness.renderStepper(0);
  assert.match(html, /data-guided-tutorial-stepper=""/);
  assert.match(html, /data-tutorial-prev=""/);
  assert.match(html, /data-tutorial-next=""/);
  assert.match(html, /data-tutorial-exit=""/);
  assert.match(html, /退出并开始使用/);
});
