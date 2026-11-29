/**
 * Dedicated ephemeral UI store for `/to-questionnaire` panel and `/wizard` drawer (Ticket #47).
 *
 * Kept separate from `workbench/src/store.ts` to minimize cross-ticket contention and keep
 * transient drawer/panel state strictly in memory (zero browser-persisted secrets).
 */
import { create } from 'zustand';
import type { QuestionnaireRecord } from '../../../packages/workbench-protocols/src/phytory-questionnaire-contract.mjs';
import type { WizardDefinitionInput } from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import type { WorkItemKind } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export interface QuestionnaireModalTarget {
  workItemId: string | null;
  workItemKind: WorkItemKind | null;
  workItemTitle: string;
  sourceNodeId?: string | null;
  existingSlug?: string | null;
}

export interface WizardDrawerTarget {
  slug?: string | null;
  workItemId?: string | null;
  workItemTitle?: string | null;
  presetDefinition?: WizardDefinitionInput | null;
}

interface PhytoryCollabUiState {
  questionnaireTarget: QuestionnaireModalTarget | null;
  wizardTarget: WizardDrawerTarget | null;
  questionnairesByWorkItem: Record<string, QuestionnaireRecord[]>;
  openQuestionnaire: (target: QuestionnaireModalTarget) => void;
  closeQuestionnaire: () => void;
  openWizardDrawer: (target: WizardDrawerTarget) => void;
  closeWizardDrawer: () => void;
  setQuestionnairesForWorkItem: (workItemId: string, list: QuestionnaireRecord[]) => void;
  upsertQuestionnaireCache: (record: QuestionnaireRecord) => void;
}

export const usePhytoryCollabUi = create<PhytoryCollabUiState>((set) => ({
  questionnaireTarget: null,
  wizardTarget: null,
  questionnairesByWorkItem: {},

  openQuestionnaire: (target) => set({ questionnaireTarget: target }),
  closeQuestionnaire: () => set({ questionnaireTarget: null }),

  openWizardDrawer: (target) => set({ wizardTarget: target }),
  closeWizardDrawer: () => set({ wizardTarget: null }),

  setQuestionnairesForWorkItem: (workItemId, list) =>
    set((state) => ({
      questionnairesByWorkItem: {
        ...state.questionnairesByWorkItem,
        [workItemId]: list,
      },
    })),

  upsertQuestionnaireCache: (record) =>
    set((state) => {
      if (!record.workItemId) return state;
      const existing = state.questionnairesByWorkItem[record.workItemId] ?? [];
      const next = [record, ...existing.filter((item) => item.slug !== record.slug)];
      return {
        questionnairesByWorkItem: {
          ...state.questionnairesByWorkItem,
          [record.workItemId]: next,
        },
      };
    }),
}));

/** Convenience helper exported for Ticket #51 (`/software-factory`) and toolbar/card actions. */
export function openPhytoryWizardDrawer(target: WizardDrawerTarget): void {
  usePhytoryCollabUi.getState().openWizardDrawer(target);
}
