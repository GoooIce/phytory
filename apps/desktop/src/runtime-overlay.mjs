/**
 * ADR 0040 / ADR-0014 first-party desktop profile + dynamic runtime overlay adapter.
 * Delegates overlay assembly and hardened `0o600` / `0o700` atomic persistence to
 * `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`.
 */
import { writeDesktopRuntimeConfig } from '../../../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';

export async function generateDesktopRuntimeConfig(options) {
  return writeDesktopRuntimeConfig(options);
}
