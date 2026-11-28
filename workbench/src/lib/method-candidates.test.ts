import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMethodCandidatesClient, type MethodSourceBinding } from './method-candidates.ts';
const binding: MethodSourceBinding = { taskId: 't', sessionId: 's', requestId: 'r', turn: 1, datasetVersion: 'ds20261017.0' };
const memory = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } }; };
test('an interrupted extraction retains exact intent and reload only reads, never resubmits', async () => {
  let posts = 0;
  const storage = memory();
  const transport = (async (_url: unknown, options?: RequestInit) => {
    if (options?.method === 'POST') { posts++; throw new Error('lost response'); }
    return new Response(JSON.stringify({ binding, items: [], requestItem: null }));
  }) as typeof fetch;
  const client = createMethodCandidatesClient(storage, transport);
  await assert.rejects(client.extract(binding, 'extract-original'), /lost response/);
  assert.equal(client.pending(binding)?.requestId, 'extract-original');
  const reloaded = createMethodCandidatesClient(storage, transport);
  await reloaded.read(binding);
  assert.equal(posts, 1);
  await assert.rejects(reloaded.extract(binding, 'extract-new'), /PENDING/);
  assert.equal(posts, 1);
});
test('storage denial stops extraction before dispatch', async () => {
  let dispatched = false;
  const client = createMethodCandidatesClient({ getItem: () => null, setItem: () => { throw Error('quota'); }, removeItem: () => {} }, (async () => { dispatched = true; throw Error('unexpected'); }) as typeof fetch);
  await assert.rejects(client.extract(binding, 'extract-1'), /quota/);
  assert.equal(dispatched, false);
});
test('request recovery belongs to semantic source identity regardless of property insertion order', async () => {
  const storage=memory();
  const client=createMethodCandidatesClient(storage,(async()=>{throw Error('lost response')}) as typeof fetch);
  await assert.rejects(client.extract(binding,'retained-request'));
  const reordered={datasetVersion:binding.datasetVersion,turn:binding.turn,requestId:binding.requestId,sessionId:binding.sessionId,taskId:binding.taskId};
  assert.equal(client.pending(reordered)?.requestId,'retained-request');
});
test('an error without request-bound non-admission proof cannot release identity on empty readback', async () => {
  const storage=memory();let posts=0;
  const client=createMethodCandidatesClient(storage,(async(_url:unknown,options?:RequestInit)=>{
    if(options?.method==='POST'){posts++;return new Response(JSON.stringify({error:'HEAD_CONFLICT'}),{status:409});}
    return new Response(JSON.stringify({binding,items:[],requestItem:null}));
  }) as typeof fetch);
  await assert.rejects(client.extract(binding,'old-request'),/HEAD_CONFLICT/);
  await assert.rejects(client.prepareNew(binding), /METHOD_REQUEST_STILL_UNRESOLVED/);
  assert.equal(client.pending(binding)?.requestId,'old-request');
  assert.equal(posts,1);
});
for (const action of ['extract', 'review'] as const) test(`a delayed original ${action} remains GET-only through empty readback and re-edit`, async () => {
  const storage = memory();
  let posts = 0, admitted = false, release!: () => void;
  const admission = new Promise<void>(resolve => { release = resolve; });
  const review = { requestId: 'original-request', candidateId: 'candidate-1', expectedHead: null, action: 'keep' as const,
    operator: 'Test operator', comment: 'Retain the exact original review.', correction: null };
  const reviews = action === 'review' ? [{ ...review, receipt: 'review-receipt' }] : [];
  const item = { id: 'candidate-1', state: 'complete', sourceState: 'verified', head: reviews.at(-1)?.receipt ?? null, reviews,
    trace: { source: binding, sourceHash: 'source-hash', calls: [], diagnostics: [] },
    machine: { proposal: { outcome: 'no_candidate', sourceHash: 'source-hash' }, reviewer: { generatedBy: 'dsh' } } };
  const transport: typeof fetch = async (_url, options) => {
    if (options?.method === 'POST') {
      posts++;
      if (posts > 1) throw Error('unexpected replay');
      await admission; admitted = true;
      throw Error('original response lost after late admission');
    }
    return new Response(JSON.stringify({ binding, items: admitted ? [item] : [], requestItem: admitted ? item : null }));
  };
  const client = createMethodCandidatesClient(storage, transport);
  const original = (action === 'extract' ? client.extract(binding, 'original-request') : client.review(binding, review)).catch(error => error.message);
  const restored = createMethodCandidatesClient(storage, transport);
  try {
    assert.equal((await restored.read(binding)).requestItem, null);
    await assert.rejects(restored.retry(binding), /METHOD_REQUEST_STILL_UNRESOLVED/);
    await assert.rejects(restored.prepareNew(binding), /METHOD_REQUEST_STILL_UNRESOLVED/);
    assert.equal(restored.pending(binding)?.requestId, 'original-request');
    if (action === 'review') assert.deepEqual(restored.pending(binding), { action, binding, requestId: 'original-request', review });
    await assert.rejects(restored.extract(binding, 'replacement'), /PENDING_REQUEST/);
    assert.equal(posts, 1);
  } finally { release(); await original; }
  assert.equal((await restored.read(binding)).requestItem?.id, 'candidate-1');
  assert.equal(restored.pending(binding), null, 'a completed exact receipt still allows a new explicit action');
});
test('a new eligibility version enables explicit extraction without hiding or reinterpreting earlier records',async()=>{
 const {methodExtractionAvailable}=await import('./method-candidates.ts');
 const previous={id:'old',trace:{eligibilityVersion:'confounder_selection-v1'}} as import('./method-candidates.ts').MethodCandidate;
 const current={binding,eligibilityVersion:'confounder-selection-attenuation-v2',items:[previous],requestItem:null};
 assert.equal(methodExtractionAvailable(current),true);
 assert.equal(current.items[0].id,'old');
 assert.equal(methodExtractionAvailable({...current,items:[{...previous,trace:{...previous.trace,eligibilityVersion:current.eligibilityVersion}}]}),false);
});
