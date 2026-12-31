import { createDidIdentity, parseStoredDidIdentity, requestGrants, type DidIdentity, type RequestGrantsOptions } from "./identity/index.js";
import { assertAppName } from "./app-name.js";
import { DEFAULT_LEGACY_KEYS, MIRROR_SUFFIX, PUBLIC_SUFFIX, SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_KEY, SHARED_IDENTITY_KV_POINTER, LocalRecords, forgetSharedCid, mirrorKey, oldSharedCids, rememberSharedCid, safeLocalStorage, storageKeys, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
import { deleteRecordBlocks, localFileCid, readLocalFile } from "./local-blocks.js";
import type { GrantV1 } from "./auth/grant.js";
import { saveGrants } from "./auth/grant-store.js";
import { deviceStatus } from "./auth/device.js";
import type { StateStore } from "./auth/state.js";
import { boundDids, DidKeyStoreError, parsePublic, replaceSharedDid, resumeReplacement, signerRecordsDid, type ReplaceSharedDidOptions, type SharedDidSigner } from "./identity-signer.js";
import { createSharedMistaiNode } from "./mistai-node.js";
import { ensureNode, networkEnabled } from "./node.js";

export * from "./identity/index.js";

export { DEFAULT_LEGACY_KEYS, SHARED_IDENTITY_CID_KEY, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
export { DID_KEY_DB, DidKeyStoreError, ensureSharedDidSigner, getStoredPublicDid, SHARED_PUBLIC_DID_KEY,
  type DidKeyStoreErrorCode, type SharedDidSigner, type SharedDidSignerOptions } from "./identity-signer.js";

export { postponeSharedDidRenewal, renewSharedDid, sharedDidRenewal,
  type RenewSharedDidOptions, type SharedDidRenewal, type SharedDidRenewalOptions } from "./identity-renewal.js";

export interface StoredIdentityOptions { app: string; storage?: JsonStorage }
export interface SharedIdentityOptions extends StoredIdentityOptions {
  backend?: SharedStorageBackend;
  /** Replaces the default migration list; the app's own mirror is always checked first. */
  legacyKeys?: readonly string[];
  /** Creates a new DID instead of throwing `KEY_MISSING`. Pass it only after the user accepts losing the old DID. */
  allowReplacement?: boolean;
}

const encoder = new TextEncoder(), decoder = new TextDecoder();

function readIdentity(storage: JsonStorage | undefined, key: string): DidIdentity | undefined {
  try { return parseStoredDidIdentity(storage?.getItem(key)); } catch { return undefined; }
}

function writeMirror(storage: JsonStorage | undefined, key: string, identity: DidIdentity): void {
  try { storage?.setItem(key, JSON.stringify(identity)); } catch { /* best effort */ }
}

function writePointer(storage: JsonStorage, pointer: string): void {
  try { storage.setItem(SHARED_IDENTITY_CID_KEY, pointer); } catch { /* best effort */ }
}

export function getStoredDidIdentity({ app, storage = safeLocalStorage() }: StoredIdentityOptions): DidIdentity | undefined {
  assertAppName(app);
  return readIdentity(storage, mirrorKey(app));
}

/**
 * Shared record first, then the app mirror and legacy keys. A fresh DID only when nothing records an earlier one: throws
 * `DidKeyStoreError` when no mirror stands in and a record exists but cannot be read, or `ensureSharedDidSigner` recorded a DID here
 * (`KEY_MISSING`), or localStorage or the key store cannot be asked for one (`KEY_STORE_UNAVAILABLE`).
 */
export async function ensureSharedDidIdentity({ app, backend, storage: given, legacyKeys = DEFAULT_LEGACY_KEYS, allowReplacement = false }: SharedIdentityOptions): Promise<DidIdentity> {
  assertAppName(app);
  const mirror = mirrorKey(app), local = new LocalRecords(given), { storage } = local;
  const unfinished = await resumeReplacement({ backend, storage, legacyKeys });
  /** The key that replaced the one in `record`, when the shared record could not follow yet. */
  const latestOf = (record: DidIdentity) => unfinished?.from.includes(record.did) ? unfinished.plaintext : record;
  let unreadable = false, damaged = false;
  const pointer = local.get(SHARED_IDENTITY_CID_KEY), blocked = local.failed.has(SHARED_IDENTITY_CID_KEY);
  if (backend && storage && !blocked) {
    try {
      // Without a pointer the entry may still be there, and storing another key would overwrite it.
      const bytes = await backend.retrieve(pointer || SHARED_IDENTITY_KV_POINTER);
      const existing = bytes && parseStoredDidIdentity(decoder.decode(bytes));
      damaged = !!bytes && !existing;
      if (existing && latestOf(existing) !== existing) {
        // The pointer stays as well: when it is empty, apps prefer the mirrors to this record.
        writeMirror(storage, mirror, latestOf(existing));
        return latestOf(existing);
      }
      if (existing) {
        const json = JSON.stringify(existing);
        // A mirror that cannot be read is left alone; this record comes first anyway.
        if (local.get(mirror) !== json && !local.failed.has(mirror)) {
          writeMirror(storage, mirror, existing);
          // The DID may have been replaced since the read. A replacement changes this record before it looks at the mirrors.
          const now = await backend.retrieve(storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim() || SHARED_IDENTITY_KV_POINTER).catch(() => undefined);
          const latest = now && parseStoredDidIdentity(decoder.decode(now));
          if (latest && latest.did !== existing.did) { writeMirror(storage, mirror, latest); return latest; }
        }
        if (!pointer) writePointer(storage, SHARED_IDENTITY_KV_POINTER);
        return existing;
      }
    } catch { unreadable = true; }
  }
  let identity: DidIdentity | undefined;
  for (const key of new Set([mirror, ...legacyKeys])) {
    identity = parseStoredDidIdentity(local.get(key));
    if (identity) { identity = latestOf(identity); break; }
    // This key may hold another DID than the ones after it, which would then be published and written over it.
    if (local.failed.has(key) && !allowReplacement) break;
  }
  if (!identity && !allowReplacement) {
    // The key of a lost shared record may be in a mirror that could not be read.
    if (unreadable || ((pointer || damaged) && local.failed.size)) throw new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The shared DID record could not be read");
    if (pointer || damaged || await signerRecordsDid(app, local)) throw new DidKeyStoreError("KEY_MISSING", "The private key of the recorded DID was not found");
  }
  identity ??= await createDidIdentity();
  // With `allowReplacement`, the mirror may still hold a key that could not be read. A shared record with another DID would overwrite it later.
  const mirrorUnread = local.failed.has(mirror);
  if (backend && storage && !blocked && !mirrorUnread && (!unreadable || allowReplacement)) {
    try {
      const cid = await backend.store(encoder.encode(JSON.stringify(identity)));
      storage.setItem(SHARED_IDENTITY_CID_KEY, cid);
    } catch { /* the mirror remains available */ }
  }
  if (!mirrorUnread) writeMirror(storage, mirror, identity);
  return identity;
}

export interface NodeStorageOptions {
  /** @deprecated Ignored. The record holds the private key and is read from this device only. */
  retrieve?: SharedStorageBackend["retrieve"];
}

/**
 * Whether an app on this origin still uses `did`: its mirror, its public record or the key store holds it.
 * Rejects when none of those that can be read holds it, but another one cannot be read.
 * Livetail's mirror (LIVETAIL_MIRROR_KEY) does not count: Livetail never reads the shared record, and mistseed up to 0.4.4 left replaced
 * DIDs in that mirror, which must not bring them back.
 */
async function inUse(storage: Storage, did: string): Promise<boolean> {
  let failure: { error: unknown } | undefined;
  const recorded = storageKeys(storage).some(key => {
    if (!key.endsWith(MIRROR_SUFFIX) && !key.endsWith(PUBLIC_SUFFIX)) return false;
    try {
      const raw = storage.getItem(key) ?? undefined;
      return (key.endsWith(MIRROR_SUFFIX) ? parseStoredDidIdentity(raw) : parsePublic(raw))?.did === did;
    } catch (error) { failure ??= { error }; return false; }
  });
  if (recorded || (await boundDids()).has(did)) return true;
  if (failure) throw failure.error;
  return false;
}

/**
 * For the shared identity record only: keeps it in mistlib's key-value store on this device. Undefined if the node cannot start
 * or networking is disabled.
 *
 * Earlier versions, and apps that still use them, keep the record in content-addressed storage. Such a record is read from this
 * device, moved, and its blocks are deleted: on this call, or when `retrieve` gets its CID. Blocks that other data of the origin may
 * need are kept (docs/shared-blocks.md). While that cannot be checked, neither the blocks nor the pointer to them change.
 * A deletion that was not possible, failed or was cut off is tried again on the next call.
 *
 * `retrieve` resolves to undefined only when there is no record. A failed read rejects.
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
      // The caller changes the pointer next.
      try { rememberSharedCid(safeLocalStorage() as Storage); } catch { /* best effort */ }
      return SHARED_IDENTITY_KV_POINTER;
    };
    const saved = async () => await storage_kv_get(SHARED_IDENTITY_KV_KEY) ?? undefined;
    const pointerNow = () => {
      try { return safeLocalStorage()?.getItem(SHARED_IDENTITY_CID_KEY)?.trim(); } catch { return undefined; }
    };
    /** Deletes what is left of earlier records, once the present one can be read. */
    const sweep = async () => {
      const storage = safeLocalStorage() as Storage, record = await saved();
      if (!record || !parse(record)) return;
      // Up to 0.4.4 the CID was lost when the deletion failed. The entry is an exact copy of that file, which gives its CID again.
      for (const cid of new Set([...oldSharedCids(storage), await localFileCid("tc-shared", record)])) {
        if (storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim() === cid) continue; // published again, so it has to be moved first
        try {
          const bytes = await readLocalFile(cid);
          // Blocks that something else needs are kept, and looked at again on the next call.
          if ((bytes && !parse(bytes)) || await deleteRecordBlocks(cid)) forgetSharedCid(storage, cid);
        } catch { /* tried again on the next call */ }
      }
    };
    /** Records whose check failed. It reads the whole origin, so it is not repeated for every read. */
    const unchecked = new Set<string>();
    /**
     * Points to the entry instead of `cid` and deletes the blocks of `cid`, or changes neither while it cannot be checked whether
     * something needs them. Only when the entry was read back. Never fails, because the record itself is at hand.
     */
    const retire = async (cid: string) => {
      if (unchecked.has(cid)) return;
      try {
        if (pointerNow() !== cid) return;
        const storage = safeLocalStorage() as Storage;
        rememberSharedCid(storage);
        const release = () => {
          if (pointerNow() !== cid) return false; // another tab or app was faster
          storage.setItem(SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_POINTER);
          return true;
        };
        if (await deleteRecordBlocks(cid, release)) forgetSharedCid(storage, cid);
      } catch { unchecked.add(cid); /* tried again on the next call */ }
    };
    const move = async (cid: string, current: boolean) => {
      const bytes = await readLocalFile(cid), old = parse(bytes);
      // Only the CID that the pointer names stands for the shared record. Another tab may have moved it since the call.
      if (!bytes || !old) {
        const kept = current ? await saved() : undefined;
        // The blocks are gone, perhaps only one of them because a deletion was cut off.
        if (!bytes && parse(kept)) await retire(cid);
        return kept;
      }
      if (pointerNow() !== cid) return bytes;
      const storage = safeLocalStorage() as Storage, kept = await saved(), before = parse(kept);
      // An app that could not read the entry may have published a DID of its own. The earlier DID stays while an app here uses it;
      // after `pairAsNewDevice` or `renewSharedDid` no app holds it any more.
      const keep = before && before.did !== old.did && await inUse(storage, before.did);
      // The pointer may stay for many calls. Writing the same record each time could undo a replacement in another tab.
      if (!keep && (!kept || decoder.decode(kept) !== decoder.decode(bytes))) await store(bytes);
      const chosen = keep ? before : old, result = keep ? kept : bytes;
      // Delete the blocks only when the copy can be read back.
      if (parse(await saved())?.privateKeyPkcs8 === chosen.privateKeyPkcs8) await retire(cid);
      return result;
    };
    const retrieve = async (pointer: string) => {
      const current = pointerNow() === pointer;
      await ensureNode();
      return pointer === SHARED_IDENTITY_KV_POINTER ? saved() : move(pointer, current);
    };
    // ensureSharedDidSigner does not read the shared record once its key is in IndexedDB.
    const pointer = pointerNow();
    if (pointer && pointer !== SHARED_IDENTITY_KV_POINTER) await retrieve(pointer).catch(() => undefined); // tried again on the next read
    await sweep().catch(() => undefined);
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
