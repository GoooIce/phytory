// One tolerant JSON store for every local record surface.
//
// The package record, the governance proposal log and the export audit all
// persist one documented localStorage key each. They share this reader/writer
// so the tolerance is identical everywhere: an absent, denied, corrupt or
// foreign value reads as `null` (never an exception on a render path), and a
// write that the browser refuses (private mode, full quota) is swallowed
// because no local record may break the page that shows it. Nothing in this
// module touches the registry, the server or a policy file.

export type LocalRecordStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** The parsed JSON of one key, or `null` when it cannot be read or parsed. */
export function readJson(storage: LocalRecordStorage | null | undefined, key: string): unknown {
  if (storage === null || storage === undefined) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Write one key; a denied or full storage is a no-op, never a thrown error. */
export function writeJson(
  storage: LocalRecordStorage | null | undefined,
  key: string,
  value: unknown,
): void {
  if (storage === null || storage === undefined) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // A denied or full storage must not break a render path.
  }
}
