import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGING_MATERIAL_HOST_KINDS,
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_RESOURCES,
  WORKBENCH_STATE_SCHEMA_VERSION,
  normalizeWorkbenchMountPrefix,
  workbenchStateBasePath,
  workbenchStatePath,
} from '../src/workbench-state-contract.mjs';

test('workbench state contract exports stable schema version and resource paths', () => {
  assert.equal(WORKBENCH_STATE_SCHEMA_VERSION, 1);
  assert.deepEqual(STAGING_MATERIAL_HOST_KINDS, { markdown: 'markdown', png: 'png' });
  assert.equal(
    WORKBENCH_STATE_PATHS.sessionAssociations,
    `/thoughtdag/api/workbench/state${WORKBENCH_STATE_RESOURCES.sessionAssociations}`,
  );
  assert.equal(
    WORKBENCH_STATE_PATHS.workspaceBindings,
    `/thoughtdag/api/workbench/state${WORKBENCH_STATE_RESOURCES.workspaceBindings}`,
  );
  assert.equal(
    'workspaceOnboarding' in WORKBENCH_STATE_RESOURCES,
    false,
  );
  assert.equal(
    'roleLibrary' in WORKBENCH_STATE_RESOURCES,
    false,
  );
  assert.equal(
    'workspaceOnboarding' in WORKBENCH_STATE_PATHS,
    false,
  );
  assert.equal(
    'roleLibrary' in WORKBENCH_STATE_PATHS,
    false,
  );
  assert.equal(
    WORKBENCH_STATE_PATHS.stagingMaterials,
    `/thoughtdag/api/workbench/state${WORKBENCH_STATE_RESOURCES.stagingMaterials}`,
  );
});

test('normalizeWorkbenchMountPrefix trims trailing slashes and defaults invalid prefixes', () => {
  assert.equal(normalizeWorkbenchMountPrefix(), '/thoughtdag');
  assert.equal(normalizeWorkbenchMountPrefix('/'), '/thoughtdag');
  assert.equal(normalizeWorkbenchMountPrefix('custom'), '/thoughtdag');
  assert.equal(normalizeWorkbenchMountPrefix('/custom///'), '/custom');
  assert.equal(workbenchStateBasePath('/custom/'), '/custom/api/workbench/state');
  assert.equal(workbenchStatePath('workspace-bindings', '/custom/'), '/custom/api/workbench/state/workspace-bindings');
});
