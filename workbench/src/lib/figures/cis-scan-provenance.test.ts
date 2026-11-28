import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { clearDomainExtensions, registerDomainExtension } from '../domain-extensions.ts';
import {
  CIS_OUTPUT_HASH,
  CIS_RUN_ID,
  cisProvenanceMatchesResult,
  decodeCisScanProvenance,
} from './cis-scan-provenance.ts';

const validBaseProvenance = {
  run_id: 'cis-0123456789abcdef0123456789abcdef',
  analysis_source: 'cis_eqtl',
  gene_id: 'GENE_001',
  condition: 'cond_a',
  dataset_version: 'ds20261017.0',
  reference_assembly: 'RefGen_v1',
  method: 'gcta_fastgwa',
  chr: 1,
  tss: 1500,
  window: { start: 1000, end: 2000 },
  tested_range: { start: 1100, end: 1900, count: 42 },
  n_eff: 120,
  output_sha256: 'a'.repeat(64),
};

beforeEach(() => {
  clearDomainExtensions();
});

afterEach(() => {
  clearDomainExtensions();
});

test('decodeCisScanProvenance validates structural cis-scan invariants in domain-free base mode', () => {
  assert.equal(CIS_RUN_ID.test(validBaseProvenance.run_id), true);
  assert.equal(CIS_OUTPUT_HASH.test(validBaseProvenance.output_sha256), true);

  const decoded = decodeCisScanProvenance(validBaseProvenance);
  assert.deepEqual(decoded, validBaseProvenance);

  assert.equal(decodeCisScanProvenance({ ...validBaseProvenance, run_id: 'bad' }), null);
  assert.equal(decodeCisScanProvenance({ ...validBaseProvenance, tss: 500 }), null);
  assert.equal(decodeCisScanProvenance({ ...validBaseProvenance, tested_range: { start: 900, end: 1900, count: 42 } }), null);
  assert.equal(decodeCisScanProvenance({ ...validBaseProvenance, output_sha256: 'short' }), null);
});

test('decodeCisScanProvenance enforces domain cisProvenanceValidator when registered', () => {
  registerDomainExtension({
    id: 'strict-species',
    cisProvenanceValidator: (value) => value.reference_assembly === 'StrictAssembly' && Number(value.n_eff) <= 100,
  });

  assert.equal(decodeCisScanProvenance(validBaseProvenance), null);
  const passing = { ...validBaseProvenance, reference_assembly: 'StrictAssembly', n_eff: 80 };
  assert.deepEqual(decodeCisScanProvenance(passing), passing);
});

test('cisProvenanceMatchesResult binds envelope fields and fixture rules', () => {
  const result = {
    phenotype: { type: 'gene', id: 'GENE_001' },
    condition: 'cond_a',
    dataset_version: 'ds20261017.0',
    n_eff: 120,
    source_sha256: validBaseProvenance.output_sha256,
    analysis_id: validBaseProvenance.run_id,
    mode: 'summary',
    n_tested: 42,
    provenance: validBaseProvenance,
  };
  assert.equal(cisProvenanceMatchesResult(result), true);
  assert.equal(cisProvenanceMatchesResult({ ...result, n_tested: 10 }), false);
  assert.equal(
    cisProvenanceMatchesResult({ ...result, provenance: { ...validBaseProvenance, fixture: true } }),
    false,
  );
  assert.equal(
    cisProvenanceMatchesResult(
      { ...result, provenance: { ...validBaseProvenance, fixture: true } },
      { allowFixture: true },
    ),
    true,
  );
});
