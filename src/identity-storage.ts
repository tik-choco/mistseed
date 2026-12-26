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
export const DEFAULT_LEGACY_KEYS = Object.freeze([
  "tc-linkai-did-identity-v1", "tc-storage-did-identity-v1", "tc-chat-did-identity-v1",
  "tc-vrm-viewer-did-identity-v1", "tc-news-did-identity-v1", "tc-vrsns2-did-identity-v1",
  "tc-town-did-identity-v1", "tc-lingo-did-identity-v1",
]);

export const MIRROR_SUFFIX = "-did-identity-v1";
export const PUBLIC_SUFFIX = "-did-public-v1";
export const mirrorKey = (app: string) => `${app}${MIRROR_SUFFIX}`;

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

export function safeLocalStorage(): JsonStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}
