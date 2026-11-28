import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createMethodEvaluationsClient, methodDecisionBinding, buildMethodDecisionRequest, type MethodEvaluation } from './method-evaluations.ts'

const request = { action: 'evaluate' as const, requestId: 'controlled-request', candidateId: 'controlled-candidate', bindingHash: 'a'.repeat(64) };
const hash = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(request).sort(([a],[b])=>a.localeCompare(b))))).digest('hex');
const storage = () => { const values = new Map<string,string>(); return { getItem: (key:string)=>values.get(key)??null, setItem:(key:string,value:string)=>{values.set(key,value);}, removeItem:(key:string)=>{values.delete(key);} }; };

test('lost response preserves one explicit evaluation and reload only reads its exact request', async () => {
  const retained=storage();let posts=0;let saved=false;
  const operation={id:'controlled-op',evaluationId:'controlled-eval',action:'evaluate',payload:request,state:'unknown',result:null,executor:null};
  const item={id:'controlled-eval',candidateId:request.candidateId,bindingHash:request.bindingHash,plan:{},state:'unknown',result:null,head:'b'.repeat(64),history:[],operations:[operation]};
  const fetcher=async (_url:RequestInfo|URL,init?:RequestInit)=>{
    if(init?.method==='POST'){posts++;saved=true;throw Error('controlled lost response');}
    return new Response(JSON.stringify({candidateId:request.candidateId,preview:null,sourceGap:null,items:saved?[item]:[],request:saved?{requestId:request.requestId,requestHash:hash,operation,item}:null}));
  };
  const first=createMethodEvaluationsClient(retained,fetcher);
  await assert.rejects(first.send(request.candidateId,request),/lost response/);
  assert.equal(first.pending(request.candidateId)?.request.requestId,request.requestId);
  const restored=createMethodEvaluationsClient(retained,fetcher);
  const read=await restored.read(request.candidateId);
  assert.equal(read.request?.operation.id,'controlled-op');
  assert.equal(posts,1);
  await assert.rejects(restored.retry(request.candidateId),/OPERATION_UNRESOLVED/);
  await assert.rejects(restored.prepareNew(request.candidateId),/OPERATION_UNRESOLVED/);
  assert.equal(posts,1);
});

test('an original evaluation waiting for admission survives empty GET, retry and re-edit until its exact receipt arrives', async () => {
  const retained = storage();
  let posts = 0, admitted = false, release!: () => void;
  const admission = new Promise<void>(resolve => { release = resolve; });
  const operation = { id: 'late-op', evaluationId: 'late-eval', action: 'evaluate', payload: request, state: 'complete', result: null, executor: null };
  const item = { id: 'late-eval', candidateId: request.candidateId, bindingHash: request.bindingHash, plan: {}, state: 'rejected', result: null, head: null, history: [], operations: [operation] };
  const fetcher: typeof fetch = async (_url, init) => {
    if (init?.method === 'POST') {
      posts++;
      if (posts > 1) throw Error('unexpected replay');
      await admission; admitted = true;
      throw Error('original response lost after late admission');
    }
    return new Response(JSON.stringify({ candidateId: request.candidateId, preview: null, sourceGap: null, items: admitted ? [item] : [],
      request: admitted ? { requestId: request.requestId, requestHash: hash, operation, item } : null }));
  };
  const original = createMethodEvaluationsClient(retained, fetcher).send(request.candidateId, request).catch(error => error.message);
  const restored = createMethodEvaluationsClient(retained, fetcher);
  try {
    assert.equal((await restored.read(request.candidateId)).request, null);
    await assert.rejects(restored.retry(request.candidateId), /OPERATION_UNRESOLVED/);
    await assert.rejects(restored.prepareNew(request.candidateId), /OPERATION_UNRESOLVED/);
    assert.deepEqual(restored.pending(request.candidateId)?.request, request);
    await assert.rejects(restored.send(request.candidateId, { ...request, requestId: 'replacement' }), /PENDING_METHOD_EVALUATION/);
    assert.equal(posts, 1);
  } finally { release(); await original; }
  assert.equal((await restored.read(request.candidateId)).request?.operation.id, 'late-op');
  assert.equal(restored.pending(request.candidateId), null, 'only the exact completed receipt resolves the retained request');
});

test('browser storage failure prevents even an authorized request from being dispatched',async()=>{
  let calls=0;
  const client=createMethodEvaluationsClient(null,async()=>{calls++;return new Response('{}');});
  await assert.rejects(client.send(request.candidateId,request),/METHOD_EVALUATION_STORAGE_UNAVAILABLE/);
  assert.equal(calls,0);
});

test('confirmation for displayed target A cannot authorize refreshed target, head or version B',()=>{
  const a={id:'evaluation-a',bindingHash:'a'.repeat(64),head:'head-a',state:'accepted',plan:{scope:{condition:'ln'}},result:{acceptance:{version:'skill-v5',policyHash:'policy-a',artifact:{id:'artifact-a'}}},applicationPreview:{targetHash:'target-a',target:{edgeId:1,skillVersion:'skill-v5',policyHash:'policy-a'}}} as unknown as MethodEvaluation;
  const consent={binding:methodDecisionBinding(a,'apply'),confirmed:true,scopeConfirmed:true};
  const input={action:'apply' as const,operator:'QA unverified',reason:'Explicit finite task only.',requestId:'controlled-form',consent};
  assert.equal(buildMethodDecisionRequest(a,input).target?.edgeId,1);
  const variants:MethodEvaluation[]=[{...a,head:'head-b'}, {...a,result:{...a.result!,acceptance:{...a.result!.acceptance!,version:'skill-v6'}}},
    {...a,applicationPreview:{...a.applicationPreview!,targetHash:'target-b',target:{...a.applicationPreview!.target,edgeId:2}}}];
  for(const b of variants){
    assert.throws(()=>buildMethodDecisionRequest(b,input),/DECISION_BINDING_CHANGED/);
    assert.throws(()=>buildMethodDecisionRequest(b,{...input,consent:{binding:methodDecisionBinding(b,'apply'),confirmed:false,scopeConfirmed:false}}),/EXPLICIT_CONFIRMATION_REQUIRED/);
  }
  const b=variants[2];
  const request=buildMethodDecisionRequest(b,{...input,consent:{binding:methodDecisionBinding(b,'apply'),confirmed:true,scopeConfirmed:true}});
  assert.equal(request.target?.edgeId,2);
  assert.equal(request.targetHash,'target-b');
});
