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
export const mirrorKey = (app: string) => `${app}${MIRROR_SUFFIX}`;

export function safeLocalStorage(): JsonStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}
