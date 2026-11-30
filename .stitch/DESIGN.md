---
name: Phytory Botanical Workbench
colors:
  surface: '#faf9f6'
  surface-dim: '#eceae3'
  surface-bright: '#ffffff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f6f5f0'
  surface-container: '#f2f1ec'
  surface-container-high: '#e9e7e0'
  surface-container-highest: '#e1dfd7'
  on-surface: '#18181b'
  on-surface-variant: '#52525b'
  inverse-surface: '#18181b'
  inverse-on-surface: '#faf9f6'
  outline: '#8c8a80'
  outline-variant: '#e4e2da'
  surface-tint: '#1f5e4b'
  primary: '#1f5e4b'
  on-primary: '#ffffff'
  primary-container: '#eef5f2'
  on-primary-container: '#17493a'
  inverse-primary: '#7ec4ac'
  secondary: '#52525b'
  on-secondary: '#ffffff'
  secondary-container: '#f2f1ec'
  on-secondary-container: '#27272a'
  tertiary: '#9a5b13'
  on-tertiary: '#ffffff'
  tertiary-container: '#fdf6ec'
  on-tertiary-container: '#78440c'
  error: '#a62626'
  on-error: '#ffffff'
  error-container: '#fdf2f2'
  on-error-container: '#7f1d1d'
  background: '#faf9f6'
  on-background: '#18181b'
  surface-variant: '#f2f1ec'
typography:
  display-lg:
    fontFamily: Geist
    fontSize: 28px
    fontWeight: '600'
    lineHeight: 34px
    letterSpacing: -0.025em
  headline-md:
    fontFamily: Geist
    fontSize: 18px
    fontWeight: '600'
    lineHeight: 24px
    letterSpacing: -0.015em
  title-sm:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: '600'
    lineHeight: 20px
    letterSpacing: -0.01em
  body-base:
    fontFamily: Geist
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 20px
    letterSpacing: '0'
  body-bold:
    fontFamily: Geist
    fontSize: 13px
    fontWeight: '600'
    lineHeight: 20px
    letterSpacing: '0'
  label-caps:
    fontFamily: Geist Mono
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.06em
  stat-mono:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: '500'
    lineHeight: 18px
    letterSpacing: -0.01em
rounded:
  sm: 0.25rem
  DEFAULT: 0.375rem
  md: 0.5rem
  lg: 0.625rem
  xl: 0.75rem
  full: 9999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
---

# Design System: Phytory 禾络 — Botanical Research Workbench

## 1. Visual Theme & Atmosphere

Phytory (禾络) is a local-first desktop scientific research canvas and evidence ledger. Its visual atmosphere blends the calm clarity of an archival botanical herbarium with the crisp precision of a modern laboratory instrument. Surfaces rest on warm archival paper (`#FAF9F6`) paired with crisp white elevated work surfaces (`#FFFFFF`) and structural 1px hairline dividers (`#E4E2DA`), eliminating visual noise so researchers can focus on graphs, hypotheses, citations, and reproducible statistical outputs.

Calibrated for desktop scientific productivity (**Density 6.5/10**, **Variance 3.5/10**, **Motion 3/10**): layouts prioritize clear spatial zones, restrained hierarchy, and high information legibility over theatrical marketing flourishes. Color is strictly disciplined—neutral paper and charcoal ink carry 95% of the interface, while a single low-saturation botanical forest green (`#1F5E4B`) anchors primary actions, active states, and focus rings.

## 2. Color Palette & Roles

### Primary Foundation
- **Archival Paper** (`#FAF9F6`) — Primary application canvas and shell backdrop; warm neutral that reduces desktop glare during long reading sessions.
- **Laboratory White** (`#FFFFFF`) — Primary cards, dialogs, drawers, and elevated panels.
- **Linen Wash** (`#F2F1EC`) — Secondary recessed panels, table headers, subtle hover fills, and status wells.
- **Hairline Stone** (`#E4E2DA`) — Default 1px structural borders and dividers.
- **Graphite Border** (`#CBC8BC`) — Strong control borders, active input edges, and panel separators.

### Accent & Interactive (Single Accent Rule)
- **Botanical Forest Green** (`#1F5E4B`) — Single primary accent for primary CTA buttons, active focus rings, selected states, and brand identity.
- **Deep Canopy Green** (`#17493A`) — Primary button hover/pressed state and high-contrast text on botanical tint surfaces.
- **Botanical Mist** (`#EEF5F2`) — Subtle tinted fill for active tags, inline highlights, and selected rows.
- **Sage Hairline** (`#C6DDD4`) — Border pairing for botanical mist badges and callout containers.

### Typography & Text Hierarchy
- **Charcoal Ink** (`#18181B`) — Primary headings, body copy, and interactive control labels (never pure `#000000`).
- **Muted Slate** (`#52525B`) — Secondary descriptions, metadata labels, and inactive tabs.
- **Faint Graphite** (`#71717A`) — Timestamps, helper captions, and tertiary annotations.

### Functional States
- **Verified Moss** (`#1F6E50`) — Verified evidence, passing checks, healthy runtime status.
- **Amber Ochre** (`#9A5B13`) on **Warm Parchment** (`#FDF6EC`) — Warnings, degraded domain packs, recovery notices.
- **Crimson Rust** (`#A62626`) on **Rose Wash** (`#FDF2F2`) — Destructive actions, errors, failed startup diagnostics.

## 3. Typography Rules

### Hierarchy & Weights
- **UI & Headings**: `Geist`, fallback `"SF Pro Text"`, `-apple-system`, `"PingFang SC"`, `"Hiragino Sans GB"`, `system-ui`, `sans-serif`. Tight tracking on headings (`-0.015em` to `-0.025em`); hierarchy comes from weight (`600` vs `400`) and ink contrast rather than oversized display text.
- **Monospace & Data**: `Geist Mono`, fallback `"SF Mono"`, `ui-monospace`, `Menlo`, `monospace`. Mandatory `font-variant-numeric: tabular-nums` for all IDs, ports, timestamps, counts, hashes, and scientific metrics.
- **Scale**:
  - Shell / View Title: `18px–20px`, weight `600`, line-height `1.35`, letter-spacing `-0.015em`.
  - Section / Card Title: `14px`, weight `600`, line-height `1.4`.
  - Primary Body & Controls: `13px`, weight `400/500`, line-height `1.55`.
  - Metadata / Badge / Monospace Tag: `11px–12px`, weight `500/600`, letter-spacing `+0.04em` for uppercase labels.
- **Strict Font Bans**: Never use `Inter` or generic serifs (`Times New Roman`, `Georgia`, `Garamond`) in workbench UI.

## 4. Component Stylings

- **Buttons**: Compact desktop ergonomics (`32px–36px` height, `6px` border-radius, `12px–14px` horizontal padding). Primary buttons use Botanical Forest Green (`#1F5E4B`) with crisp white text and tactile dark hover (`#17493A`). Secondary buttons use Laboratory White (`#FFFFFF`) with 1px Hairline Stone border (`#E4E2DA`) and Linen Wash hover (`#F2F1EC`). Focus-visible ring uses 2px Botanical Forest Green with 2px offset. Zero neon outer glows.
- **Cards & Shell Containers**: `10px–12px` border-radius on Laboratory White (`#FFFFFF`) with 1px Hairline Stone border (`#E4E2DA`) and ultra-subtle warm-tinted shadow (`0 1px 2px rgba(24, 24, 27, 0.04), 0 8px 24px rgba(24, 24, 27, 0.04)`). Inside dense ledgers and drawers, prefer hairline horizontal dividers over nested card boxes.
- **Status Wells & Diagnostics Boxes**: Recessed Linen Wash (`#F2F1EC`) or Amber Parchment (`#FDF6EC`) with 1px border (`6px` radius), monospace status labels, and clear left-aligned diagnostic rows.
- **Inputs & Controls**: Label above input, helper or error text below, `6px` radius, white background, `1px solid #CBC8BC`, Botanical Forest Green focus ring.
- **Loading & Progress Indicators**: Minimal linear progress bar or structured skeleton placeholders matching exact layout geometry—never generic bouncy spinners or marketing animations.
- **Brand Mark**: Flat, minimal botanical "P" mark in Botanical Forest Green (`#1F5E4B`) on warm archival off-white squircle (`#FAF9F6`), paired with real selectable UI wordmark text (`Phytory 禾络`).

## 5. Layout Principles

- **Grid & Structure**: CSS Grid and clean flex tracks; never flexbox percentage hacks. Desktop shell views (loading, recovery) center a disciplined single-column card (`460px–580px` max width) inside a full-height (`min-h-dvh`) archival paper viewport with generous surrounding calm space. Workbench views use full-bleed split-pane desktop architecture (left navigation rail, primary canvas/ledger pane, collapsible right inspector drawer).
- **Whitespace Strategy**: 4px base grid (`4 / 8 / 12 / 16 / 24 / 32px`). Dense inside tables and toolbars (`8px–12px` gaps); breathable around shell card containers (`28px–32px` padding).
- **Alignment & Balance**: Strict left-aligned editorial reading axis for titles, diagnostic text, and action rows. Clear visual separation between brand header, status body, and action footer.
- **Offline Desktop Resilience**: All Electron shell and workbench styles compile locally via Tailwind v4; zero runtime CDN dependencies.

## 6. Motion & Interaction

- **Restrained Laboratory Motion**: Short, crisp transitions (`140ms–180ms`, `cubic-bezier(0.2, 0, 0, 1)`) strictly on `transform`, `opacity`, `background-color`, and `border-color`.
- **Tactile Feedback**: Active buttons respond with subtle `active:translate-y-px`. Loading states use a smooth, subtle indeterminate botanical hairline bar (`transform: translateX`).
- **Reduced Motion**: Always honor `prefers-reduced-motion: reduce`.

## 7. Anti-Patterns (Banned)

- **No AI Purple / Neon Aesthetics**: Strictly banned `#6B5CE7`, violet gradients, glowing shadows, or glossy 3D glass icons.
- **No `Inter` Font**: Use `Geist` + `Geist Mono` + `PingFang SC`.
- **No Pure Black (`#000000`)**: Always use Charcoal Ink (`#18181B`).
- **No Marketing Clichés**: No 2.5rem pill-cards, no centered marketing heroes, no 3-column equal feature cards, no emojis in UI chrome, no fake uptime/SLA metrics, no `LABEL // 2026` decorative stamps, no filler copy ("Elevate", "Seamless", "Next-Gen").

## 8. Design System Notes for Stitch Generation

- **Atmosphere Language**: "Warm archival paper desktop research workbench (`#FAF9F6`) with crisp white hairline-bordered containers (`#FFFFFF`, `1px solid #E4E2DA`), charcoal typography (`#18181B`), tabular monospace metadata (`Geist Mono`), and a single muted botanical forest green accent (`#1F5E4B`). High-clarity desktop tool ergonomics, compact `6px–10px` corners, zero purple, zero neon, zero decorative emojis."
- **Incremental Iteration**: Keep Stitch generation prompts strictly focused on layout, spatial zones, copy, and interactive hierarchy—rely on the synced Stitch Design System for all colors, fonts, and roundness.
