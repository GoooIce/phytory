export interface ReadConfinedRootAssetInput {
  rootDir: string;
  segments: readonly string[];
  mimeType?: string;
  maxBytes?: number;
  headOnly?: boolean;
}

export interface ReadConfinedRootAssetOk {
  ok: true;
  status: 200;
  body: Buffer | null;
  byteLength: number;
  mimeType: string;
  target: string;
}

export interface ReadConfinedRootAssetError {
  ok: false;
  status: 400 | 403 | 404 | 413;
  reason: string;
}

export type ReadConfinedRootAssetResult =
  | ReadConfinedRootAssetOk
  | ReadConfinedRootAssetError;

export function readConfinedRootAsset(
  input: ReadConfinedRootAssetInput,
): Promise<ReadConfinedRootAssetResult>;
