export const OPPORTUNITY_PRODUCT_SCHEMA: Readonly<Record<string, unknown>>;
export const OPPORTUNITY_PROTOCOL: 'research-opportunity.v1';
export const OPPORTUNITY_DIMENSIONS: readonly ['goal', 'species', 'modality', 'identifiers', 'sample_unit', 'evaluation_evidence', 'resources'];
export type DecodeResult<T> = {ok: true; value: T} | {ok: false; errors: {path: string; code: string}[]};
export interface OpportunityAdmission { protocol: 'research-opportunity.v1'; taskId: string; sessionId: string; requestId: string; maxCalls: number; deadlineMs: number; promptText: string; goal: string; sourceUrl: string }
export type Citation = {kind:'source-text';callId:string;textSha256:string;start:number;end:number;quote:string} | {kind:'dataset-profile';callId:string;datasetVersion:string;pointer:string};
export interface Statement {text:string;citations:Citation[]}
export interface ApplicabilityCheck {dimension: typeof OPPORTUNITY_DIMENSIONS[number]; status:'supported'|'conditional'|'incompatible'|'unknown'|'conflict';reasoning:Statement;missing:string[]}
export interface TestableProposal {question:string;rationale:Statement;tradeoff:string;prerequisites:string[];baselineOrControl:string;independentUnit:string;failureOrStopCondition:string;unknowns:string[]}
export interface OpportunityProduct {kind:'research-opportunity-product.v1';sourceKind:'agronomic_finding'|'computational_method'|'mixed'|'unknown';disposition:'investigate'|'conditional'|'not_applicable'|'unknown';goalRelevance:Statement;applicability:ApplicabilityCheck[];gaps:string[];sourceClaims:{text:string;citation:Extract<Citation,{kind:'source-text'}>;attribution:'source_claim_unverified'}[];proposal:TestableProposal;sourceCallIds:string[];profileCallIds:string[]}
export interface SourceSnapshot {kind:'source-snapshot.v1';requestedUrl:string;resolvedUrl:string;fetchedAt:string;httpStatus:number;contentType:string|null;charset:string|null;title:string|null;sourceVersion:{kind:string;value:string}|null;redirects:{from:string;to:string;status:number}[];capture:{bodyComplete:boolean;bytesRetained:number;rawBodySha256:string|null;extractionComplete:boolean;textSha256:string;extractor:string;limitations:string[]};text:string}
export type SourceToolResult = {ok:true;protocol:'research-opportunity.v1';callId:string;snapshot:SourceSnapshot;citationSpans:Extract<Citation,{kind:'source-text'}>[]} |{ok:false;protocol:'research-opportunity.v1';callId:string;failure:{code:string;message:string;httpStatus:number|null;retryable:boolean}};
export interface ProfileSnapshot {kind:'dataset-profile.v1';datasetVersion:string;observedAt:string;fields:Record<string,unknown>;limitations:string[]}
export type ProfileToolResult = {ok:true;protocol:'research-opportunity.v1';callId:string;profile:ProfileSnapshot}|{ok:false;protocol:'research-opportunity.v1';callId:string;failure:{code:string;message:string}};
export interface NativeBinding {taskId:string;sessionId:string;requestId:string;userMessageId:string;turn:number;turnSeq:number;publicationCallId:string}
export interface OpportunityReceipt {ok:true;protocol:'research-opportunity.v1';kind:'opportunity-control-receipt.v1';binding:NativeBinding;product:OpportunityProduct;sourceSnapshots:Extract<SourceToolResult,{ok:true}>[];profileSnapshots:Extract<ProfileToolResult,{ok:true}>[];validation:{schema:'opportunity-control-validation.v1';ok:true}}
export type OpportunityCitationResolution =
  | {ok:true;kind:'source-text';snapshot:SourceSnapshot}
  | {ok:true;kind:'dataset-profile';profile:ProfileSnapshot;value:unknown}
  | {ok:false;reason:'invalid_reference'|'missing_target'|'version_mismatch'|'hash_mismatch'|'range_mismatch'|'quote_mismatch'};
export type OpportunityOutcome = 'completed'|'partial'|'no_result'|'unsupported'|'stopped';
export interface OpportunityEnd {ok:true;protocol:'research-opportunity.v1';taskId:string;requestId:string;outcome:OpportunityOutcome;publicationCallIds:string[];gaps:string[]}
export function buildOpportunityPrompt(input:{goal:string;sourceUrl:string}):string;
export function decodeOpportunityAdmission(value:unknown):DecodeResult<OpportunityAdmission>;
export function decodeSourceToolResult(value:unknown):DecodeResult<SourceToolResult>;
export function decodeProfileToolResult(value:unknown):DecodeResult<ProfileToolResult>;
export function decodeOpportunityProduct(value:unknown):DecodeResult<OpportunityProduct>;
export function decodeOpportunityReceipt(value:unknown):DecodeResult<OpportunityReceipt>;
export function resolveOpportunityCitation(ref:Citation, receipt:Pick<OpportunityReceipt,'sourceSnapshots'|'profileSnapshots'>):OpportunityCitationResolution;
export function opportunityCitations(product:OpportunityProduct):Citation[];
export function decodeOpportunityEnd(value:unknown):DecodeResult<OpportunityEnd>;
