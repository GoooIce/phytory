import { WorkspaceBindingChip } from './WorkspaceBindingChip.tsx';

export { WorkspaceBindingChip } from './WorkspaceBindingChip.tsx';
export { WorkspaceConventionDialog } from './WorkspaceConventionDialog.tsx';

/**
 * Backward-compatible wrapper preserving legacy `ResearchWorkspaceConvention` imports
 * after ADR-0010 separated Canvas Workspace Binding from Workspace Conventions.
 */
export function ResearchWorkspaceConvention() {
  return <WorkspaceBindingChip />;
}
