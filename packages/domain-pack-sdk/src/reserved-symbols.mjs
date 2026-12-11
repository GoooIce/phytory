/**
 * Live MIT Base reserved-symbol registry for Domain Pack SDK (ADR-0008 / ADR-0024).
 *
 * Imports directly from MIT Base's authoritative `manifest-validator.mjs`,
 * `phytory-skills-catalog.mjs`, and `domain-mode-contract.mjs` so Base has zero
 * duplicated lists and zero companion-skill overrides; `sync-sdk.mjs` materializes
 * a frozen zero-external-import copy of these exact values into external packs'
 * `vendor/phytory-pack-sdk/reserved-symbols.mjs`.
 */
import {
  BASE_RESERVED_SYMBOLS,
  extractDeclaredSymbols,
} from '../../../apps/desktop/src/domain-packs/manifest-validator.mjs';
import {
  BASE_PHYTORY_SLASH_COMMANDS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
} from '../../workbench-protocols/src/phytory-skills-catalog.mjs';
import { getReservedSkillNameReason } from './domain-mode-contract.mjs';

export {
  BASE_PHYTORY_SLASH_COMMANDS,
  BASE_RESERVED_SYMBOLS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
  getReservedSkillNameReason,
};

export const RESERVED_BASE_SKILL_NAMES = Object.freeze(
  [...new Set([
    ...BASE_RESERVED_SYMBOLS.slashCommands,
    ...RETIRED_SKILL_NAMES,
    ...EXCLUDED_UPSTREAM_MISC_SKILLS,
  ])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
);

export const RESERVED_BASE_SKILLS = Object.freeze(new Set(RESERVED_BASE_SKILL_NAMES));

export function isReservedBaseSkillName(rawName) {
  return getReservedSkillNameReason(rawName) !== null;
}

export function detectBaseSymbolCollisions({
  manifest,
  skills = null,
  baseSymbols = BASE_RESERVED_SYMBOLS,
} = {}) {
  const candidate = extractDeclaredSymbols(manifest || {}, { skills });
  const collisions = [];
  const categories = [
    ['tools', 'dsh_tool'],
    ['presets', 'preset'],
    ['slashCommands', 'slash_command'],
    ['navSlots', 'nav_slot'],
    ['reportPresets', 'report_preset'],
    ['stageActions', 'stage_action'],
    ['stageViews', 'stage_view'],
    ['mcpServers', 'mcp_server'],
  ];

  for (const [field, kind] of categories) {
    const baseSet = new Set(baseSymbols[field] || []);
    for (const sym of candidate[field]) {
      if (baseSet.has(sym)) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      } else if (field === 'slashCommands' && getReservedSkillNameReason(sym) !== null) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      }
    }
  }

  return {
    ok: collisions.length === 0,
    collisions,
  };
}
