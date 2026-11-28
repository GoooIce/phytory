import { getDomainResearchExample } from './domain-extensions.ts';
import { searchEntities } from './host-bridge.ts';
import type { ResearchEntity } from './research.ts';

export function getResearchExampleLabel(): string | null {
  return getDomainResearchExample()?.label ?? null;
}

/** Read identities only. The example neither fetches scientific evidence nor
 * promises a positive relation; the normal dsh path still owns any answer. */
export async function resolveResearchExample(version: string | null): Promise<{ src: ResearchEntity; dst: ResearchEntity }> {
  const example = getDomainResearchExample();
  if (!example || example.endpoints.length < 2) {
    throw new Error('当前未配置领域示例实体，请手动搜索选择。');
  }
  if (!version) throw new Error('尚未读到数据集版本；请稍后重试或手动搜索实体。');
  const [src, dst] = await Promise.all(example.endpoints.slice(0, 2).map(async (endpoint) => {
    const matches = (await searchEntities(endpoint.type, endpoint.id, 8, version))
      .filter((item) => item.type === endpoint.type && item.id === endpoint.id);
    if (matches.length !== 1) throw new Error(`示例实体 ${endpoint.type}:${endpoint.id} 没有唯一精确匹配；请重新搜索选择。`);
    return matches[0];
  }));
  return { src, dst };
}
