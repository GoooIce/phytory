import { resolveDomainLegacyEntityAlias } from './domain-extensions.ts';
import { composeQuestion, type ResearchCondition, type ResearchEntity, type ResearchMode } from './research.ts';

/** Legacy domain alias guard delegated to registered domain extensions. */
export function researchIdentityIssues(composition: { mode: ResearchMode; src?: ResearchEntity; dst?: ResearchEntity }): string[] {
  const entities = composition.mode === 'pair' ? [composition.src, composition.dst] : [composition.src];
  return entities.flatMap((entity) => {
    const issue = resolveDomainLegacyEntityAlias(entity);
    return issue ? [issue] : [];
  });
}

function entityFromToken(token: string): ResearchEntity | undefined {
  const match = /^(.*?)（([^:（）]+):([^（）]+)）$/.exec(token);
  if (match) return { label: match[1], type: match[2], id: match[3] };
  const bare = /^([^:（）]+):([^（）]+)$/.exec(token);
  return bare ? { type: bare[1], id: bare[2] } : undefined;
}

/** Recognize only a complete app-generated question. History and free text
 * mentioning a retired example are readable and do not become dispatch rules. */
export function researchQuestionIdentityIssues(question: string): string[] {
  const text = question.trim();
  const pair = /^请给出 (.+) 与 (.+) 在 ([A-Za-z0-9_]+)（/.exec(text);
  const single = /^(?:查询 |使用 query_neighborhood 查询 )(.+) 在 ([A-Za-z0-9_]+)（/.exec(text);
  const src = entityFromToken(pair?.[1] ?? single?.[1] ?? '');
  if (!src) return [];
  const dst = pair ? entityFromToken(pair[2]) : undefined;
  const mode = pair ? 'pair' : 'entity';
  const condition = (pair?.[3] ?? single?.[2]) as ResearchCondition;
  if (!(['both', 'out', 'in'] as const).some((direction) => composeQuestion({ mode, src, dst, condition, direction }) === text)) {
    return [];
  }
  return researchIdentityIssues({ mode, src, dst });
}
