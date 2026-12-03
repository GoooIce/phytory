export function ensureTsxLoaderRegistered(): void;
export function enterSsrPortalInline(): () => void;
export function registerVirtualTsxModule(
  resolveDir: string,
  sourcefile: string,
  contents: string,
): { url: string; release: () => void };
