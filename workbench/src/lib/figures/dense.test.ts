import assert from 'node:assert/strict'
import test from 'node:test'

import { projectManhattan, type ManhattanBin } from './manhattan.ts'

/** A dense scan the size of a real retention layer. */
function denseBins(count: number): ManhattanBin[] {
  const bins: ManhattanBin[] = new Array(count)
  for (let index = 0; index < count; index += 1) {
    bins[index] = {
      chr: 1 + (index % 10),
      start: index * 50_000,
      end: index * 50_000 + 50_000,
      bin_id: `b${index}`,
      min_p: index % 9973 === 0 ? 1e-9 : 1e-3 + (index % 1000) / 1e6,
      lead_snp: `s${index}`,
      n_bin: 500,
      n_tested_bin: 500,
    }
  }
  return bins
}

// A spread `Math.max(...points)` used to overflow the stack here; 250k is past
// the argument limit on V8 and still fast enough to keep in the unit suite.
test('projects a 250k-bin scan without blowing the stack', () => {
  const projection = projectManhattan(denseBins(250_000), { thresholdP: 5e-8 })
  assert.equal(projection.points.length, 250_000)
  assert.equal(projection.chromosomes.length, 10)
  assert.equal(projection.lead.length, 5)
  // The spikes at 1e-9 set the y domain; the threshold cannot exceed it.
  assert.ok(projection.yDomain[1] >= 9)
  for (let index = 1; index < projection.lead.length; index += 1) {
    assert.ok(projection.lead[index - 1].y >= projection.lead[index].y)
  }
})

test('the lead list keeps the first of equal-p bins, like the sort it replaced', () => {
  const flat = Array.from({ length: 20 }, (_, index) => ({
    chr: 1,
    start: index,
    end: index + 1,
    bin_id: `f${index}`,
    min_p: 1e-4,
    lead_snp: `f${index}`,
    n_bin: 1,
    n_tested_bin: 1,
  }))
  const projection = projectManhattan(flat)
  assert.deepEqual(projection.lead.map((point) => point.bin.bin_id), ['f0', 'f1', 'f2', 'f3', 'f4'])
})
