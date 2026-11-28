// Ported from vendor/thoughtdag/src/lib/evidence/specimen.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

/** The two presentations of the one evidence anatomy. Phase 2's comparison
 *  view uses `compact`; it is a layout of the existing `EvidenceSpecimen`,
 *  not a second renderer. */
export type EvidenceSpecimenVariant = 'full' | 'compact';

export interface SpecimenLayout {
  /** Collections: full selectable table, a one-line default-relation summary,
   *  or no table at all. */
  relationTable: 'full' | 'summary' | 'none';
  /** Full specimen rows expand; compact rows stay static so two cards keep
   *  the same height and the comparison remains a scan. */
  statusRows: 'interactive' | 'static';
  /** Kind-specific detail (module pair table, bundle detail panels, ...). */
  kindDetail: boolean;
  /** Copy/export/follow-up/replay/locate. Never offered inside a comparison. */
  actions: boolean;
  provenance: 'full' | 'compact';
}

const LAYOUTS: Record<EvidenceSpecimenVariant, SpecimenLayout> = {
  full: {
    relationTable: 'full',
    statusRows: 'interactive',
    kindDetail: true,
    actions: true,
    provenance: 'full',
  },
  compact: {
    relationTable: 'summary',
    statusRows: 'static',
    kindDetail: false,
    actions: false,
    provenance: 'compact',
  },
};

export function specimenLayout(variant: EvidenceSpecimenVariant = 'full'): SpecimenLayout {
  return LAYOUTS[variant];
}
