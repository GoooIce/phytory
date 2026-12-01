import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { canonicalJson } from '../lib/evidence/audit.ts';
import { relationIndexForLocation } from '../lib/evidence/anatomy.ts';
import { normalizeEvidenceRecord } from '../lib/evidence/record.ts';
import type { EvidenceRecord } from '../lib/evidence/types.ts';

type Location = Parameters<typeof relationIndexForLocation>[1];
type Choice = { owner: string | null; index: number | undefined };

export interface AppliedRelationLocation<L = unknown> {
  owner: string;
  location: L;
}

export function isIncomingDirectedRelation<L>(
  directed: number | undefined,
  applied: AppliedRelationLocation<L> | null,
  readerOwner: string,
  locatedRow: L,
): boolean {
  return directed !== undefined && (applied?.owner !== readerOwner || applied?.location !== locatedRow);
}
const CurrentRelationReading = createContext<{
  owner: string | null; index: number | undefined; choose: (index: number) => void;
} | null>(null);

function recordIdentity(record: EvidenceRecord): string {
  const value = normalizeEvidenceRecord(record);
  return canonicalJson([value.id, value.kind, value.datasetVersion ?? null, value.condition ?? null,
    value.provenance, value.payload, value.raw ?? null, value.figureSpec ?? null, value.validation ?? null]);
}

export function canvasRelationReadingOwner(projectId: string | null, nodeId: string | undefined,
  record: EvidenceRecord | null | undefined): string | null {
  return projectId && nodeId && record?.kind === 'entity_relations'
    ? canonicalJson([projectId, nodeId, recordIdentity(record)]) : null;
}

/** Mounted around the canvas body only: cards and its native inspector share
 * one ephemeral current row. No storage, evidence write, or graph action. */
export function CanvasRelationReadingProvider({ owner, children }: { owner: string | null; children: ReactNode }) {
  const [choice, setChoice] = useState<Choice>({ owner, index: undefined });
  // Adjust only this provider's state, without remounting React Flow or moving
  // focus. Returning to a node/source starts with its original default again.
  if (choice.owner !== owner) setChoice({ owner, index: undefined });
  const choose = useCallback((index: number) => {
    setChoice(previous => previous.owner === owner && previous.index === index ? previous : { owner, index });
  }, [owner]);
  const value = useMemo(() => ({ owner, index: choice.owner === owner ? choice.index : undefined, choose }), [owner, choice, choose]);
  return <CurrentRelationReading.Provider value={value}>{children}</CurrentRelationReading.Provider>;
}

export function useCurrentRelationReading(record: EvidenceRecord, options: {
  projectId: string | null; nodeId?: string; source: string; switchingProject: boolean; locatedRow?: Location;
}) {
  const shared = useContext(CurrentRelationReading);
  const { projectId, nodeId, source, switchingProject, locatedRow } = options;
  const identity = useMemo(() => recordIdentity(record), [record]);
  const readerOwner = useMemo(() => canonicalJson([source, projectId, nodeId ?? null, switchingProject, identity]),
    [source, projectId, nodeId, switchingProject, identity]);
  const canvasOwner = useMemo(() => source === 'project' && !switchingProject && projectId && nodeId && record.kind === 'entity_relations'
    ? canonicalJson([projectId, nodeId, identity]) : null, [source, switchingProject, projectId, nodeId, record.kind, identity]);
  const sharesCanvas = canvasOwner !== null && shared?.owner === canvasOwner;
  const sharedChoose = shared?.choose;
  const [local, setLocal] = useState<Choice>({ owner: readerOwner, index: undefined });
  if (local.owner !== readerOwner) setLocal({ owner: readerOwner, index: undefined });
  const choose = useCallback((index: number) => {
    if (sharesCanvas && sharedChoose) sharedChoose(index);
    else setLocal({ owner: readerOwner, index });
  }, [sharesCanvas, sharedChoose, readerOwner]);
  const directed = record.kind === 'entity_relations' ? relationIndexForLocation(record, locatedRow) : undefined;
  const [applied, setApplied] = useState<AppliedRelationLocation<Location> | null>(null);
  const locationChanged = applied?.owner !== readerOwner || applied?.location !== locatedRow;
  const incoming = isIncomingDirectedRelation(directed, applied, readerOwner, locatedRow);
  // A newly directed row wins over a previous generic choice. Publish it to
  // the card in the same layout commit; subsequent native row clicks are new
  // reading intents, rather than being undone by an unchanged locator prop.
  useLayoutEffect(() => {
    if (!locationChanged) return;
    setApplied({ owner: readerOwner, location: locatedRow });
    if (directed !== undefined) choose(directed);
  }, [locationChanged, readerOwner, locatedRow, directed, choose]);
  const index = incoming ? directed : sharesCanvas ? shared!.index : local.owner === readerOwner ? local.index : undefined;
  return { index, choose, readerOwner, shared: sharesCanvas };
}
