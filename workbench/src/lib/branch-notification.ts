import type { CanvasExecution } from './canvas-execution-state.ts';
import type { WorkbenchGraph } from './model.ts';
import { useWorkbench } from '../store.ts';

export interface BranchAnswerNotice {
  projectId: string;
  requestNodeId: string;
  answerId: string;
  question: string;
}

export function completedBranchAnswer(graph: WorkbenchGraph, run: CanvasExecution): BranchAnswerNotice | null {
  const node = graph.nodes.find(item => item.id === run.nodeId);
  const draft = node?.data.questionDraft;
  if (!node || !draft || draft.intent === 'root' || graph.projectId !== run.projectId
    || draft.projectId !== run.projectId || node.data.canvasExecution?.attemptId !== run.attemptId
    || run.observation !== 'completed') return null;
  const projected = node.data.answeredByNodeId ?? node.data.consultationNodeId;
  const answerId = typeof projected === 'string' ? projected : node.id;
  const answer = graph.nodes.find(item => item.id === answerId);
  if (!answer) return null;
  if (node.data.answeredByNodeId) {
    const source = answer.data.canvasAnswer;
    if (!source || source.requestNodeId !== node.id || source.requestId !== run.requestId
      || source.sessionId !== run.sessionId || source.userMessageId !== run.userMessageId) return null;
  } else if (typeof node.data.consultationNodeId === 'string') {
    const owner = answer.data.researchConsultation?.identity;
    if (!owner || owner.projectId !== run.projectId || owner.requestNodeId !== node.id || owner.attemptId !== run.attemptId) return null;
  }
  return { projectId: run.projectId, requestNodeId: node.id, answerId, question: draft.question };
}

interface AnswerNotifications {
  visible: (target: BranchAnswerNotice) => boolean;
  show: (question: string, open: () => void) => void;
  open: (target: BranchAnswerNotice) => void;
}

export function notifyOffscreenAnswer(target: BranchAnswerNotice, notifications: AnswerNotifications) {
  if (!notifications.visible(target)) notifications.show(target.question, () => notifications.open(target));
}

function answerVisible(target: BranchAnswerNotice): boolean {
  const state = useWorkbench.getState();
  if (document.hidden || state.route !== 'canvas' || state.projectId !== target.projectId) return false;
  const root = document.querySelector('[data-native-workbench]')?.shadowRoot;
  const viewport = root?.querySelector('.wb-flowwrap')?.getBoundingClientRect();
  const card = root?.querySelector(`[data-workbench-node-id="${CSS.escape(target.answerId)}"]`)?.getBoundingClientRect();
  if (!card || !viewport) return false;
  return Math.max(0, card.left, viewport.left) < Math.min(window.innerWidth, card.right, viewport.right)
    && Math.max(0, card.top, viewport.top) < Math.min(window.innerHeight, card.bottom, viewport.bottom);
}

async function openBranchAnswer(target: BranchAnswerNotice) {
  window.focus();
  window.__dshThoughtDagHost?.openWorkbench?.();
  const state = useWorkbench.getState();
  if ((state.projectId !== target.projectId || state.source !== 'project') && !await state.switchProject(target.projectId)) return;
  const current = useWorkbench.getState();
  if (current.projectId !== target.projectId || !current.nodes.some(node => node.id === target.answerId)) return;
  current.setRoute('canvas');
  current.focusNode(target.answerId);
}

export function showBranchCompletion(target: BranchAnswerNotice) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const deliver = () => notifyOffscreenAnswer(target, {
    visible: answerVisible,
    show(question, open) {
      try {
        const notification = new Notification('禾络 · 分支回答已完成', {
          body: question, tag: JSON.stringify([target.projectId, target.requestNodeId, target.answerId]),
        });
        notification.onclick = () => { notification.close(); open(); };
      } catch { /* The browser or OS may disable notifications during a run. */ }
    },
    open: openBranchAnswer,
  });
  if (document.hidden) deliver();
  else window.requestAnimationFrame(deliver);
}
