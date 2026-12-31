// Storage keys and types shared by the plaintext identity record and the key store.
export type JsonStorage = Pick<Storage, "getItem" | "setItem">;
export interface SharedStorageBackend {
  store(bytes: Uint8Array): Promise<string>;
  retrieve(cid: string): Promise<Uint8Array | undefined>;
}

/** Points to the plaintext shared record: SHARED_IDENTITY_KV_POINTER, or the CID that earlier versions stored. */
export const SHARED_IDENTITY_CID_KEY = "tc-shared-did-identity-cid-v1";
/** mistlib key-value entry with the shared record. It stays on this device. */
export const SHARED_IDENTITY_KV_KEY = "tc-shared-did-identity-v1";
export const SHARED_IDENTITY_KV_POINTER = `kv:${SHARED_IDENTITY_KV_KEY}`;
/** CIDs of earlier shared records, separated by spaces, whose blocks still have to be deleted from this device. */
export const OLD_CIDS_KEY = "tc-shared-did-identity-old-cids-v1";
export const DEFAULT_LEGACY_KEYS = Object.freeze([
  "tc-linkai-did-identity-v1", "tc-storage-did-identity-v1", "tc-chat-did-identity-v1",
  "tc-vrm-viewer-did-identity-v1", "tc-news-did-identity-v1", "tc-vrsns2-did-identity-v1",
  "tc-town-did-identity-v1", "tc-lingo-did-identity-v1",
]);

export const MIRROR_SUFFIX = "-did-identity-v1";
export const PUBLIC_SUFFIX = "-did-public-v1";
export const mirrorKey = (app: string) => `${app}${MIRROR_SUFFIX}`;
/**
 * tc-livetail's mirror, which has a colon. Not in DEFAULT_LEGACY_KEYS: Livetail may have a DID of its own, which other apps must not adopt.
 */
export const LIVETAIL_MIRROR_KEY = "tc-livetail:did-identity-v1";
/** Whether `key` may hold an app's plaintext copy of the key. */
export const isMirrorKey = (key: string) => key.endsWith(MIRROR_SUFFIX) || key === LIVETAIL_MIRROR_KEY;

export const oldSharedCids = (storage: JsonStorage): string[] => storage.getItem(OLD_CIDS_KEY)?.split(" ").filter(Boolean) ?? [];
/** Call this before the pointer changes: nothing else names the blocks of an earlier record, which hold a private key. */
export function rememberSharedCid(storage: JsonStorage): void {
  const pointer = storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim();
  if (pointer && pointer !== SHARED_IDENTITY_KV_POINTER) storage.setItem(OLD_CIDS_KEY, [...new Set([...oldSharedCids(storage), pointer])].join(" "));
}
export function forgetSharedCid(storage: JsonStorage, cid: string): void {
  const cids = oldSharedCids(storage);
  if (cids.includes(cid)) storage.setItem(OLD_CIDS_KEY, cids.filter(old => old !== cid).join(" "));
}

/** Held, in this order, by apps while they resolve the shared DID and write their mirrors. Not reentrant. */
const LOCKS = [SHARED_IDENTITY_KV_KEY, SHARED_IDENTITY_CID_KEY];

/**
 * Runs `work` while no other tab resolves or replaces the shared DID. `held` is false when the locks could not be had: the browser has
 * none or, with `ifAvailable`, somebody holds them, possibly the caller itself.
 */
export function withIdentityLocks<T>(work: (held: boolean) => Promise<T>, { ifAvailable = false, signal }: { ifAvailable?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return work(false);
  const take = async ([name, ...rest]: string[]): Promise<T> => name === undefined ? work(true)
    : await locks.request(name, ifAvailable ? { ifAvailable } : { signal }, async lock => lock ? take(rest) : work(false));
  return take(LOCKS);
}

/** Every key of the origin, or none for a storage that cannot list them. */
export function storageKeys(storage: JsonStorage | undefined): string[] {
  const { length, key } = (storage ?? {}) as Partial<Storage>;
  return length && key ? Array.from({ length }, (_, i) => key.call(storage, i) ?? "") : [];
}

/**
 * Reads localStorage for one call and remembers every key whose read failed, even when a later read of it works. A decision made
 * without that key must not create, publish or overwrite a DID.
 */
export class LocalRecords {
  readonly storage: JsonStorage | undefined;
  readonly failed = new Set<string>();
  /** The browser refuses localStorage, so nobody can tell what it holds. False where there is none. */
  readonly #blocked: boolean = false;
  constructor(storage?: JsonStorage) {
    try { this.storage = storage ?? globalThis.localStorage; } catch { this.#blocked = true; }
  }
  get(key: string): string | undefined {
    try {
      if (this.#blocked) throw new Error("localStorage is blocked");
      return this.storage?.getItem(key)?.trim() || undefined;
    } catch { this.failed.add(key); return undefined; }
  }
}

/** Whether `key` is known to be empty. False when it cannot be read. */
export function isEmpty(storage: JsonStorage | undefined, key: string): boolean {
  try { return !!storage && !storage.getItem(key)?.trim(); } catch { return false; }
}

export function safeLocalStorage(): JsonStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}
