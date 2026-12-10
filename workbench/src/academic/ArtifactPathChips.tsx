import { useState } from 'react';
import { useWorkbench } from '../store.ts';
import { getAcademicSpecialtyCopy } from '../lib/canvas-specialty-i18n.ts';
import {
  findMountedWorkspaceArtifactNode,
  mountWorkspaceArtifactCard,
  type WorkspaceArtifactRef,
} from '../lib/materials/mount-workspace-artifact.ts';

function basenameOf(path: string): string {
  const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function ArtifactPathChips({
  sourceNodeId,
  artifacts,
  variant = 'compact',
  readOnly: readOnlyProp,
}: {
  sourceNodeId: string;
  artifacts?: ReadonlyArray<WorkspaceArtifactRef>;
  variant?: 'compact' | 'drawer';
  readOnly?: boolean;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).artifacts;
  const nodes = useWorkbench(state => state.nodes);
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const sourceArchived = useWorkbench(state => Boolean(state.nodes.find(n => n.id === sourceNodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || sourceArchived);
  const notify = useWorkbench(state => state.notify);
  const [mountingPath, setMountingPath] = useState<string | null>(null);

  if (!Array.isArray(artifacts) || artifacts.length === 0) return null;
  const validArtifacts = artifacts.filter(
    item => item && typeof item.workspace_path === 'string' && item.workspace_path.trim() !== '',
  );
  if (validArtifacts.length === 0) return null;

  const handleMount = async (artifact: WorkspaceArtifactRef) => {
    const path = artifact.workspace_path.trim();
    if (readOnly || !path || mountingPath === path) return;
    setMountingPath(path);
    try {
      const result = await mountWorkspaceArtifactCard(sourceNodeId, artifact);
      notify(
        'success',
        result.alreadyMounted
          ? copy.notifyLocated(path)
          : copy.notifyMounted(path),
      );
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      setMountingPath(current => (current === path ? null : current));
    }
  };

  return (
    <div
      className={`wb-artifact-chips wb-artifact-chips--${variant} nodrag nopan`}
      data-artifact-chips={sourceNodeId}
      onClick={event => event.stopPropagation()}
    >
      {validArtifacts.map(artifact => {
        const path = artifact.workspace_path.trim();
        const mounted = Boolean(findMountedWorkspaceArtifactNode(nodes, path));
        const busy = mountingPath === path;
        const displayName = artifact.label?.trim() || basenameOf(path);
        return (
          <div
            key={`${artifact.kind}:${path}`}
            className={`wb-artifact-chip${mounted ? ' is-mounted' : ''}`}
            data-artifact-chip={path}
          >
            <span className="wb-artifact-chip-path" title={path}>
              <code>@{path}</code>
              {displayName && displayName !== basenameOf(path) ? (
                <span className="wb-artifact-chip-label">{displayName}</span>
              ) : null}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn wb-artifact-mount-btn"
              data-mount-artifact-btn={path}
              data-artifact-mounted={mounted ? 'true' : 'false'}
              disabled={readOnly || busy}
              onClick={event => {
                event.stopPropagation();
                void handleMount(artifact);
              }}
            >
              {busy ? copy.mounting : mounted ? copy.mountedLocate : copy.mountBtn}
            </button>
          </div>
        );
      })}
    </div>
  );
}
