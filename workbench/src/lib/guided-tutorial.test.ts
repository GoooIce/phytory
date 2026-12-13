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
  runTutorialAutoExitOptions: () => Promise<{
    skipRestoreActive: boolean;
    skipRestoreReadOnly: boolean;
    skipRestoreSwitching: boolean;
    skipRestoreProjectId: string | null;
    preserveRouteActive: boolean;
    preserveRouteFinal: string;
  }>;
  renderStepper: (step: number, locale?: 'zh' | 'en') => string;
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

    export async function runTutorialAutoExitOptions() {
      // 1. skipProjectRestore avoids kicking off async switchProject (prevents new-canvas switchingProject race)
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-prev',
        projectName: 'Previous Canvas',
        readOnly: false,
        route: 'canvas',
        switchingProject: false,
        projects: [{ id: 'proj-prev', name: 'Previous Canvas', archived: false, updatedAt: 1, titleLocked: false }],
        nodes: [],
        edges: [],
        history: emptyHistory(),
        tutorialActive: false,
        tutorialStep: 0,
        tutorialReturnSnapshot: null,
      });
      useWorkbench.getState().openGuidedTutorial();
      useWorkbench.getState().exitGuidedTutorial({ skipProjectRestore: true });
      const afterSkip = useWorkbench.getState();

      // 2. preserveRoute keeps newly chosen route even when return snapshot had another route
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: null,
        readOnly: false,
        route: 'aux',
        switchingProject: false,
        tutorialActive: false,
        tutorialStep: 0,
        tutorialReturnSnapshot: null,
      });
      useWorkbench.getState().openGuidedTutorial();
      useWorkbench.getState().exitGuidedTutorial({ preserveRoute: true });
      useWorkbench.getState().enterSessionMode();
      await Promise.resolve();
      const afterPreserve = useWorkbench.getState();

      return {
        skipRestoreActive: afterSkip.tutorialActive,
        skipRestoreReadOnly: afterSkip.readOnly,
        skipRestoreSwitching: afterSkip.switchingProject,
        skipRestoreProjectId: afterSkip.projectId,
        preserveRouteActive: afterPreserve.tutorialActive,
        preserveRouteFinal: afterPreserve.route,
      };
    }

    export function renderStepper(step, locale) {
      return renderToStaticMarkup(
        React.createElement(GuidedTutorialStepper, {
          tutorialActive: true,
          tutorialStep: step,
          locale,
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
  assert.equal(serialized.includes('显式升格'), false);
  assert.equal(serialized.includes('探索否定'), false);
  assert.equal(JSON.stringify(GUIDED_TUTORIAL_STEPS).includes('显式升格'), false);
  assert.equal(JSON.stringify(GUIDED_TUTORIAL_STEPS).includes('探索否定'), false);
  assert.match(GUIDED_TUTORIAL_STEPS[3].description, /转为工作项/);
  assert.match(GUIDED_TUTORIAL_STEPS[3].descriptionEn, /convert/i);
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

  const autoExit = await harness.runTutorialAutoExitOptions();
  assert.equal(autoExit.skipRestoreActive, false);
  assert.equal(autoExit.skipRestoreReadOnly, false);
  assert.equal(autoExit.skipRestoreSwitching, false);
  assert.equal(autoExit.skipRestoreProjectId, null);
  assert.equal(autoExit.preserveRouteActive, false);
  assert.equal(autoExit.preserveRouteFinal, 'session');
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

test('GuidedTutorialStepper and GUIDED_TUTORIAL_STEPS render 100% English in en locale with zero CJK leakage and unified data-tooltip', async () => {
  for (const step of GUIDED_TUTORIAL_STEPS) {
    assert.ok(step.titleEn && step.titleEn.trim().length > 0, `${step.id} must define titleEn`);
    assert.ok(step.descriptionEn && step.descriptionEn.trim().length > 0, `${step.id} must define descriptionEn`);
    assert.doesNotMatch(step.titleEn, /[\u4e00-\u9fff]/, `${step.id}.titleEn must not contain CJK`);
    assert.doesNotMatch(step.descriptionEn, /[\u4e00-\u9fff]/, `${step.id}.descriptionEn must not contain CJK`);
  }
  assert.match(GUIDED_TUTORIAL_STEPS[0].descriptionEn, /execution channel/i);

  const harness = await harnessPromise;
  for (let idx = 0; idx < GUIDED_TUTORIAL_STEPS.length; idx += 1) {
    const enHtml = harness.renderStepper(idx, 'en');
    assert.doesNotMatch(enHtml, /[\u4e00-\u9fff]/, `GuidedTutorialStepper step ${idx} in en locale must contain zero CJK`);
    assert.doesNotMatch(enHtml, /\stitle=/, `GuidedTutorialStepper step ${idx} must use data-tooltip instead of native title=`);
    assert.match(enHtml, /Guided Tutorial/);
    assert.match(enHtml, /data-tutorial-prev=""[^>]*>Previous</);
    if (idx < GUIDED_TUTORIAL_STEPS.length - 1) {
      assert.match(enHtml, /data-tutorial-next=""[^>]*>Next</);
      assert.match(enHtml, /data-tutorial-exit=""[^>]*>Exit &amp; start</);
    } else {
      assert.match(enHtml, /data-tutorial-exit=""[^>]*>Finish tutorial</);
    }
  }
});
