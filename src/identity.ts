import { createDidIdentity, parseStoredDidIdentity, requestGrants, type DidIdentity, type RequestGrantsOptions } from "./identity/index.js";
import { assertAppName } from "./app-name.js";
import { DEFAULT_LEGACY_KEYS, MIRROR_SUFFIX, SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_KEY, SHARED_IDENTITY_KV_POINTER, mirrorKey, safeLocalStorage, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
import { deleteLocalFile, readLocalFile } from "./local-blocks.js";
import type { GrantV1 } from "./auth/grant.js";
import { saveGrants } from "./auth/grant-store.js";
import { deviceStatus } from "./auth/device.js";
import type { StateStore } from "./auth/state.js";
import { replaceSharedDid, type ReplaceSharedDidOptions, type SharedDidSigner } from "./identity-signer.js";
import { createSharedMistaiNode } from "./mistai-node.js";
import { ensureNode, networkEnabled } from "./node.js";

export * from "./identity/index.js";

export { DEFAULT_LEGACY_KEYS, SHARED_IDENTITY_CID_KEY, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
export { DID_KEY_DB, DidKeyStoreError, ensureSharedDidSigner, getStoredPublicDid, SHARED_PUBLIC_DID_KEY,
  type DidKeyStoreErrorCode, type SharedDidSigner, type SharedDidSignerOptions } from "./identity-signer.js";

export interface StoredIdentityOptions { app: string; storage?: JsonStorage }
export interface SharedIdentityOptions extends StoredIdentityOptions {
  backend?: SharedStorageBackend;
  /** Replaces the default migration list; the app's own mirror is always checked first. */
  legacyKeys?: readonly string[];
}

const encoder = new TextEncoder(), decoder = new TextDecoder();

function readIdentity(storage: JsonStorage | undefined, key: string): DidIdentity | undefined {
  try { return parseStoredDidIdentity(storage?.getItem(key)); } catch { return undefined; }
}

function writeMirror(storage: JsonStorage | undefined, key: string, identity: DidIdentity): void {
  try { storage?.setItem(key, JSON.stringify(identity)); } catch { /* best effort */ }
}

export function getStoredDidIdentity({ app, storage = safeLocalStorage() }: StoredIdentityOptions): DidIdentity | undefined {
  assertAppName(app);
  return readIdentity(storage, mirrorKey(app));
}

/** Shared CID first, then the app mirror and legacy keys, then a fresh DID. */
export async function ensureSharedDidIdentity({ app, backend, storage = safeLocalStorage(), legacyKeys = DEFAULT_LEGACY_KEYS }: SharedIdentityOptions): Promise<DidIdentity> {
  assertAppName(app);
  const mirror = mirrorKey(app);
  if (backend && storage) {
    try {
      const cid = storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim();
      const bytes = cid ? await backend.retrieve(cid) : undefined;
      const existing = bytes && parseStoredDidIdentity(decoder.decode(bytes));
      if (existing) { writeMirror(storage, mirror, existing); return existing; }
    } catch { /* try local migration instead */ }
  }
  let identity: DidIdentity | undefined;
  for (const key of new Set([mirror, ...legacyKeys])) {
    identity = readIdentity(storage, key);
    if (identity) break;
  }
  identity ??= await createDidIdentity();
  if (backend && storage) {
    try {
      const cid = await backend.store(encoder.encode(JSON.stringify(identity)));
      storage.setItem(SHARED_IDENTITY_CID_KEY, cid);
    } catch { /* the mirror remains available */ }
  }
  writeMirror(storage, mirror, identity);
  return identity;
}

export interface NodeStorageOptions {
  /** @deprecated Ignored. The record holds the private key and is read from this device only. */
  retrieve?: SharedStorageBackend["retrieve"];
}

/** Whether an app's plaintext mirror on this origin still holds `did`. */
function mirrored(storage: Storage, did: string): boolean {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "")
    .some(key => key.endsWith(MIRROR_SUFFIX) && readIdentity(storage, key)?.did === did);
}

/**
 * For the shared identity record only: keeps it in mistlib's key-value store on this device. Undefined if the node cannot start
 * or networking is disabled.
 *
 * Earlier versions, and apps that still use them, keep the record in content-addressed storage. Such a record is read from this
 * device, moved, and its blocks are deleted: on this call, or when `retrieve` gets its CID.
 */
export async function nodeStorageBackend(_options: NodeStorageOptions = {}): Promise<SharedStorageBackend | undefined> {
  if (!networkEnabled()) return undefined;
  try {
    await ensureNode();
    const { storage_kv_get, storage_kv_set } = await import("@tik-choco/mistlib-web");
    const parse = (bytes: Uint8Array | undefined) => bytes && parseStoredDidIdentity(decoder.decode(bytes));
    const store = async (bytes: Uint8Array) => {
      // There is one entry, so anything else would overwrite the key.
      if (!parse(bytes)) throw new TypeError("nodeStorageBackend only stores the shared identity record");
      await ensureNode();
      await storage_kv_set(SHARED_IDENTITY_KV_KEY, bytes);
      return SHARED_IDENTITY_KV_POINTER;
    };
    const saved = async () => await storage_kv_get(SHARED_IDENTITY_KV_KEY) ?? undefined;
    const pointerNow = () => {
      try { return safeLocalStorage()?.getItem(SHARED_IDENTITY_CID_KEY)?.trim(); } catch { return undefined; }
    };
    const move = async (cid: string, current: boolean) => {
      const bytes = await readLocalFile(cid), old = parse(bytes);
      // Only the CID that the pointer names stands for the shared record. Another tab may have moved it since the call.
      if (!bytes || !old) return current ? saved() : undefined;
      if (pointerNow() !== cid) return bytes;
      const storage = safeLocalStorage() as Storage, kept = await saved(), before = parse(kept);
      // An app that could not read the entry may have published a DID of its own. The earlier DID stays while an app here uses it;
      // after `pairAsNewDevice` no mirror holds it any more.
      const keep = before && before.did !== old.did && mirrored(storage, before.did);
      if (!keep) await store(bytes);
      const chosen = keep ? before : old, result = keep ? kept : bytes;
      // Delete the blocks only when the copy can be read back and the pointer leads to it.
      if (parse(await saved())?.privateKeyPkcs8 === chosen.privateKeyPkcs8 && pointerNow() === cid) {
        storage.setItem(SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_POINTER);
        await deleteLocalFile(cid).catch(() => undefined);
      }
      return result;
    };
    const retrieve = async (pointer: string) => {
      const current = pointerNow() === pointer;
      try {
        await ensureNode();
        return await (pointer === SHARED_IDENTITY_KV_POINTER ? saved() : move(pointer, current));
      } catch { return undefined; }
    };
    // ensureSharedDidSigner does not read the shared record once its key is in IndexedDB.
    const pointer = pointerNow();
    if (pointer && pointer !== SHARED_IDENTITY_KV_POINTER) await retrieve(pointer);
    return { store, retrieve };
  } catch { return undefined; }
}

export interface PairingOptions {
  code: string; leaf: string; app: string; timeoutMs?: number;
  /** Defaults to chat, profile, ai and escrow. Add another purpose only when the person chose it. */
  use?: RequestGrantsOptions["use"];
  /** Defaults to a shared-node handle (`createSharedMistaiNode`). */
  createNode?: RequestGrantsOptions["createNode"];
}

/** Pairs with a device holding the root key (e.g. `mistl key pair`) and saves the grants it gave this device. */
export async function pairWithDevice({ code, leaf, app, timeoutMs, use, createNode = createSharedMistaiNode }: PairingOptions): Promise<GrantV1[]> {
  assertAppName(app);
  const grants = await requestGrants({ code, leaf, app, use, timeoutMs, createNode });
  saveGrants(grants);
  return grants;
}
export const pairWithMistl = pairWithDevice;

export interface PairAsNewDeviceOptions extends PairingOptions, ReplaceSharedDidOptions {
  /** The `store` of `openAuthState()`, which must know that the root removed `leaf`. */
  store: StateStore;
  /**
   * The person was told that the DID changes in every app of this origin, for good, and agreed to it.
   * `<mist-device-status>` asks this before it calls `pairAsNew`.
   */
  agreed: true;
}

/**
 * For a device that its root removed (`deviceStatus` says `revoked`): pairs under a new DID, which then replaces `leaf` in every app of this
 * origin. When pairing fails or `signal` aborts, `leaf` stays. Reload the page afterwards, since its rooms still use `leaf`.
 */
export async function pairAsNewDevice(options: PairAsNewDeviceOptions): Promise<SharedDidSigner> {
  const { code, leaf, app, timeoutMs, use, createNode = createSharedMistaiNode, store, agreed, ...keys } = options;
  assertAppName(app);
  if (agreed !== true) throw new TypeError("The person must agree to a new DID first");
  if (deviceStatus(leaf, { store }).state !== "revoked") throw new TypeError("Only a removed device needs a new DID");
  return replaceSharedDid(leaf, async did => {
    const grants = await requestGrants({ code, leaf: did, app, use, timeoutMs, createNode });
    keys.signal?.throwIfAborted();
    saveGrants(grants);
  }, { ...keys, app });
}

export { pairingError, type PairingError } from "./identity/pairing-error.js";
