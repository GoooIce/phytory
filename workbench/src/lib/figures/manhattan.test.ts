import assert from 'node:assert/strict'
import test from 'node:test'

import { projectManhattan, toNdc } from './manhattan.ts'

function bin(chr: number, start: number, end: number, minP: number, lead = 's'): any {
  return {
    chr, start, end, bin_id: `chr${chr}:${start}-${end}`, min_p: minP,
    lead_snp: `${lead}${start}`, n_bin: 10, n_tested_bin: 10,
  }
}

test('projects chromosomes with a gap and -log10 p', () => {
  const projection = projectManhattan([
    bin(1, 1, 1_000, 0.01, 'a'),
    bin(1, 1_001, 2_000, 1e-8, 'b'),
    bin(2, 1, 1_000, 0.5, 'c'),
  ], { gapFraction: 0.1 })
  assert.equal(projection.points.length, 3)
  assert.equal(projection.chromosomes.length, 2)
  assert.equal(projection.chromosomes[0].offset, 0)
  // chr1 length 1999; chr2 length 999; gap = 2998 * 0.1 = 299.8
  assert.equal(projection.chromosomes[1].offset, 1999 + 299.8)
  assert.equal(projection.points[1].y, 8)
  assert.equal(projection.lead[0].bin.lead_snp, 'b1001')
})

test('keeps the threshold line and clamps zero p', () => {
  const projection = projectManhattan([
    bin(1, 1, 100, 0),
    bin(1, 101, 200, 0.05),
  ], { thresholdP: 0.05 })
  assert.equal(projection.points[0].y, 300)
  assert.equal(projection.thresholdY, 1.3010299956639813)
  assert.equal(projection.yDomain[1], 300 * 1.04)
})

test('returns an empty projection for no bins', () => {
  const projection = projectManhattan([])
  assert.deepEqual(projection.points, [])
  assert.deepEqual(projection.lead, [])
  assert.deepEqual(projection.xDomain, [0, 1])
})

test('ndc maps the domain endpoints', () => {
  const projection = projectManhattan([bin(1, 1, 100, 0.01)])
  const low = toNdc(projection, { x: projection.xDomain[0], y: projection.yDomain[0] })
  const high = toNdc(projection, { x: projection.xDomain[1], y: projection.yDomain[1] })
  assert.equal(low.x, -1)
  assert.equal(low.y, -1)
  assert.equal(high.x, 1)
  assert.equal(high.y, 1)
})
