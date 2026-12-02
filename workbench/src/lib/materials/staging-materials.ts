import { WORKBENCH_STATE_PATHS } from '../../../../packages/workbench-protocols/src/workbench-state-contract.mjs';
import { defaultMaterialsHost } from '../host-bridge.ts';
import type {
  HostStagingMaterialKind,
  MaterialsHost,
  StagingMaterialInput,
  StagingMaterialRecord,
} from './host.ts';

export const STAGING_MATERIALS_API = WORKBENCH_STATE_PATHS.stagingMaterials;
export type { HostStagingMaterialKind, StagingMaterialInput, StagingMaterialRecord };

export function saveStagingMaterial(
  input: StagingMaterialInput,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<StagingMaterialRecord> {
  return host.saveStagingMaterial(input);
}

export function listStagingMaterials(
  projectId?: string,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<StagingMaterialRecord[]> {
  return host.listStagingMaterials(projectId);
}

export function readStagingMaterial(
  id: string,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<StagingMaterialRecord | null> {
  return host.readStagingMaterial(id);
}

export function deleteStagingMaterial(
  id: string,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<boolean> {
  return host.deleteStagingMaterial(id);
}
