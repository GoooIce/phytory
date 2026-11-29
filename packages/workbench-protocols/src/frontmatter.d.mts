export interface FrontmatterParseSuccess {
  ok: true;
  frontmatter: Record<string, unknown>;
  body: string;
}

export interface FrontmatterParseFailure {
  ok: false;
  error: {
    line: number;
    message: string;
  };
}

export type FrontmatterParseResult = FrontmatterParseSuccess | FrontmatterParseFailure;

export function parseMarkdownFrontmatter(rawText: string): FrontmatterParseResult;
export function serializeMarkdownFrontmatter(frontmatter: Record<string, unknown>, body?: string): string;
