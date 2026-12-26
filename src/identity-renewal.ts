// Offers a new shared DID to browsers whose DID is older than RENEW_DIDS_CREATED_BEFORE (docs/identity-key-store.md).
import { assertAppName } from "./app-name.js";
import { parseStoredDidIdentity } from "./identity/didKey.js";
import { RENEW_DIDS_CREATED_BEFORE } from "./identity-renewal-date.js";
import { DidKeyStoreError, ensureSharedDidSigner, replacementOf, replaceSharedDid, type SharedDidSigner } from "./identity-signer.js";
import { MIRROR_SUFFIX, PUBLIC_SUFFIX, SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_POINTER, mirrorKey, safeLocalStorage, storageKeys, withIdentityLocks, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";

/** `{ [did]: time in ms before which nobody asks again, or null for never }`, shared by the apps of the origin. */
const STATE_KEY = "tc-shared-did-renewal-v1";
const POSTPONE_MS = 7 * 24 * 60 * 60 * 1000;

export interface SharedDidRenewalOptions {
  /** The DID that the app uses now. */
  did: string;
  /** Also looks at the shared record, which may lack a date that a mirror has. */
  backend?: SharedStorageBackend;
  storage?: Storage;
}
export interface SharedDidRenewal {
  /** The DID was created before the date set in mistseed, or its record has no date. */
  affected: boolean;
  /** Affected, and the person did not postpone it in any app of the origin during the last 7 days. */
  ask: boolean;
}

function readState(storage: JsonStorage | undefined): Record<string, number | null> {
  try {
    const state: unknown = JSON.parse(storage?.getItem(STATE_KEY) ?? "");
    return typeof state === "object" && state && !Array.isArray(state) ? state as Record<string, number | null> : {};
  } catch { return {}; }
}
function writeState(storage: JsonStorage | undefined, did: string, after: number | null): void {
  try { storage?.setItem(STATE_KEY, JSON.stringify({ ...readState(storage), [did]: after })); } catch { /* it asks again */ }
}

/** Whether to offer the person a new shared DID. Changes nothing. */
export async function sharedDidRenewal({ did, backend, storage = safeLocalStorage() as Storage | undefined }: SharedDidRenewalOptions): Promise<SharedDidRenewal> {
  const before = Date.parse(RENEW_DIDS_CREATED_BEFORE ?? ""), after = readState(storage)[did];
  if (Number.isNaN(before) || after === null) return { affected: false, ask: false };
  const records: string[] = [];
  try {
    for (const key of storageKeys(storage)) if (key.endsWith(MIRROR_SUFFIX) || key.endsWith(PUBLIC_SUFFIX)) records.push(storage!.getItem(key) ?? "");
  } catch { /* storage is blocked */ }
  try {
    const bytes = await backend?.retrieve(storage?.getItem(SHARED_IDENTITY_CID_KEY)?.trim() || SHARED_IDENTITY_KV_POINTER);
    if (bytes) records.push(new TextDecoder().decode(bytes));
  } catch { /* the mirrors remain */ }
  // Another app may have filled in a missing date in its copy, so the oldest one counts.
  const affected = records.some(raw => {
    try {
      const record = JSON.parse(raw) as { did?: unknown; createdAt?: unknown } | null;
      return record?.did === did && !(typeof record.createdAt === "string" && Date.parse(record.createdAt) >= before);
    } catch { return false; }
  });
  const wait = typeof after === "number" ? after - Date.now() : 0;
  return { affected, ask: affected && !(wait > 0 && wait <= POSTPONE_MS) };
}

/** The person chose "later": no app of the origin asks for 7 days. */
export function postponeSharedDidRenewal({ did, storage = safeLocalStorage() }: { did: string; storage?: JsonStorage }): void {
  writeState(storage, did, Date.now() + POSTPONE_MS);
}

export interface RenewSharedDidOptions {
  app: string;
  /** The DID that the person was told about, i.e. the one the app uses now. */
  did: string;
  /**
   * The person read what changes and agreed: the DID changes in every app of this origin for good, others see somebody else, the
   * old key keeps working for whoever has it, and data tied to it may become unavailable.
   */
  agreed: true;
  /** `await nodeStorageBackend()`. Without it, this throws `KEY_STORE_UNAVAILABLE`. */
  backend: SharedStorageBackend | undefined;
  storage?: Storage;
  legacyKeys?: readonly string[];
  indexedDB?: IDBFactory | null;
  /** Leaves everything as it was unless the switch was already made. */
  signal?: AbortSignal;
}

/**
 * Replaces an affected DID by a new one in every app of the origin that uses it, including the plaintext copies. No pairing is needed;
 * a paired device has to pair again under the new DID. If it throws, `did` stays in use. When another tab was faster, returns the DID made
 * there. Waits for the locks `tc-shared-did-identity-v1` and `tc-shared-did-identity-cid-v1`, so never call it while holding one. Reload the page afterwards, since its rooms still use `did`.
 */
export async function renewSharedDid({ agreed, did, ...options }: RenewSharedDidOptions): Promise<SharedDidSigner> {
  const { app, backend, signal, storage = safeLocalStorage() as Storage | undefined, legacyKeys, indexedDB } = options;
  assertAppName(app);
  if (agreed !== true) throw new TypeError("The person must agree to a new DID first");
  const unavailable = (cause?: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The shared DID record is unavailable", { cause });
  if (!backend || !storage) throw unavailable();
  const keys = { app, storage, legacyKeys, indexedDB, shareWithLegacyApps: true };

  const renew = async (): Promise<SharedDidSigner> => {
    signal?.throwIfAborted();
    const replaced = await replacementOf(did, indexedDB).catch(error => { throw unavailable(error); });
    if (replaced) return ensureSharedDidSigner({ ...keys, backend });
    if (!(await sharedDidRenewal({ did, backend, storage })).affected) throw new TypeError("This DID does not need to be renewed");
    // An app may prefer its own mirror to the shared record. The key store then has to learn the DID of the mirror.
    const own = parseStoredDidIdentity(storage.getItem(mirrorKey(app)))?.did === did;
    const current = await ensureSharedDidSigner({ ...keys, backend: own ? undefined : backend });
    if (current.identity.did !== did) throw new TypeError("This app uses another DID");
    try {
      // Write the present record once more: if that fails, so would the new one, after the switch.
      const pointer = storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim() || SHARED_IDENTITY_KV_POINTER;
      const bytes = await backend.retrieve(pointer);
      if (bytes) storage.setItem(SHARED_IDENTITY_CID_KEY, await backend.store(bytes));
    } catch (error) { throw unavailable(error); }
    const next = await replaceSharedDid(did, async () => undefined, { ...keys, backend, signal, locked: true });
    writeState(storage, next.identity.did, null); // even if this device's clock is behind the date
    return next;
  };
  // One tab at a time, so that the record written once more above is never older than another tab's new one.
  return withIdentityLocks(renew, { signal });
}
