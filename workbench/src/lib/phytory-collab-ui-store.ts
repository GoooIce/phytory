/**
 * Ephemeral UI state for the human wizard drawer.
 *
 * Kept separate from `workbench/src/store.ts` to minimize cross-ticket contention and keep
 * transient drawer state strictly in memory (zero browser-persisted secrets).
 */
import { create } from 'zustand';
import type { WizardDefinitionInput } from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';

export interface WizardDrawerTarget {
  slug?: string | null;
  workItemId?: string | null;
  workItemTitle?: string | null;
  presetDefinition?: WizardDefinitionInput | null;
}

interface PhytoryCollabUiState {
  wizardTarget: WizardDrawerTarget | null;
  openWizardDrawer: (target: WizardDrawerTarget) => void;
  closeWizardDrawer: () => void;
}

export const usePhytoryCollabUi = create<PhytoryCollabUiState>((set) => ({
  wizardTarget: null,

  openWizardDrawer: (target) => set({ wizardTarget: target }),
  closeWizardDrawer: () => set({ wizardTarget: null }),
}));

/** Convenience helper for toolbar and card actions opening the human wizard. */
export function openPhytoryWizardDrawer(target: WizardDrawerTarget): void {
  usePhytoryCollabUi.getState().openWizardDrawer(target);
}
