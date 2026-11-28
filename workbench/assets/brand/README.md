# Phytory 禾络 brand assets

Generated on 2026-11-03 with the built-in `image_gen.imagegen` tool, at the
maintainer's request. The full generation and logo refinement prompts are in
[prompts.json](prompts.json). Files retain the generated PNG alpha channel;
no script-based redrawing, background removal or raster alteration was used.

| File | Use |
| --- | --- |
| [phytory-mark-v1.png](phytory-mark-v1.png) | Botanical P symbol: native sidebar, workbench header and favicon |
| [research-branch-v1.png](research-branch-v1.png) | Botanical connection illustration in the workbench introduction |
| [seed-connections-v1.png](seed-connections-v1.png) | Seed-to-shoot decoration on an empty canvas |

The illustrations are decorative brand metaphors, never scientific figures or
evidence. Decorative images have empty alternative text and do not intercept
pointer input; the standalone collapsed logo retains the product name.
The wordmark uses real UI text so both Phytory and 禾络 stay selectable and sharp.
In a short canvas viewport the seed illustration is hidden and the empty-state
card can scroll, keeping the first-question action reachable at 200% zoom.

`brand.json` owns display names and the three filenames. The first-party dsh
adapter serves only their exact read-only `/thoughtdag/brand/...` routes;
images are not inlined into the single workbench JavaScript bundle. Future
asset revisions should use a new filename to avoid stale browser image caches.

The original ThoughtDAG/dsh code and its licensing attribution are separate
from these newly generated assets. This delivery does not assert trademark
registration or exclusive rights in the generated shapes.

[Acceptance and file hashes](../../../.scratch/project-roadmap/assets/phytory-brand/verification.json)
record the original RGBA dimensions, SHA-256 values and actual browser checks.
