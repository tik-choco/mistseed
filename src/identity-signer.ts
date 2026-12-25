// Shared DID whose private key lives in IndexedDB as a non-extractable CryptoKey (docs/identity-key-store.md).
import { assertAppName } from "./app-name.js";
import { base64ToBytes } from "./identity/bytes.js";
import { createDidIdentity, didKeyFromPublicKeyMultibase, didSignerFromCryptoKey,
  parseStoredDidIdentity, publicDidIdentity, publicKeyMultibaseFromEd25519, signStringWithDidIdentity, verifyStringWithDid,
  type DidIdentity, type DidSigner, type PublicDidIdentity } from "./identity/didKey.js";
import { DEFAULT_LEGACY_KEYS, SHARED_IDENTITY_CID_KEY, mirrorKey, safeLocalStorage, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";

export const SHARED_PUBLIC_DID_KEY = "tc-shared-did-public-v1";
export const DID_KEY_DB = "tc-shared-did-keys";
const KEYS = "keys", BINDINGS = "bindings", SHARED = "shared";
/** `replaced:<old DID>` holds the DID that took its place, for apps that find the old one later. */
const replacedBy = (did: string) => `replaced:${did}`;
const PUBLIC_SUFFIX = "-did-public-v1", MIRROR_SUFFIX = "-did-identity-v1";
const publicKey = (app: string) => `${app}${PUBLIC_SUFFIX}`;
const appBinding = (app: string) => `app:${app}`;
const encoder = new TextEncoder(), decoder = new TextDecoder();

export type DidKeyStoreErrorCode =
  /** IndexedDB failed and no legacy key can stand in. Retry later; no key was created. */
  | "KEY_STORE_UNAVAILABLE"
  /** A DID is recorded for this browser, but its private key was not found. */
  | "KEY_MISSING";

export class DidKeyStoreError extends Error {
  readonly code: DidKeyStoreErrorCode;
  constructor(code: DidKeyStoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DidKeyStoreError";
    this.code = code;
  }
}

export interface SharedDidSignerOptions {
  app: string;
  /**
   * `true` while any app on this origin still reads the plaintext record: a newly created key is then also
   * written to the app's mirror, and the shared record is published if the browser has none.
   * `false` never writes a private key outside IndexedDB.
   */
  shareWithLegacyApps: boolean;
  /** Reads the existing shared record; also written to only with `shareWithLegacyApps`. */
  backend?: SharedStorageBackend;
  storage?: JsonStorage;
  legacyKeys?: readonly string[];
  indexedDB?: IDBFactory | null;
  /** Creates a new DID instead of throwing `KEY_MISSING`. Pass it only after the user accepts losing the old DID. */
  allowReplacement?: boolean;
}

export interface SharedDidSigner {
  identity: PublicDidIdentity;
  signer: DidSigner;
  /** False when IndexedDB failed and a legacy plaintext key is in use. */
  persisted: boolean;
}

type KeyRecord = { v: 1; identity: PublicDidIdentity; privateKey: CryptoKey };

function safeIndexedDb(): IDBFactory | undefined {
  try { return globalThis.indexedDB; } catch { return undefined; }
}
function read(storage: JsonStorage | undefined, key: string): string | undefined {
  try { return storage?.getItem(key)?.trim() || undefined; } catch { return undefined; }
}
function write(storage: JsonStorage | undefined, key: string, value: string): void {
  try { if (storage && storage.getItem(key) !== value) storage.setItem(key, value); } catch { /* best effort */ }
}

function parsePublic(raw: string | undefined): PublicDidIdentity | undefined {
  try {
    const value = JSON.parse(raw ?? "") as PublicDidIdentity;
    if (value.method === "did:key" && value.keyType === "Ed25519" && typeof value.createdAt === "string" &&
      value.did === didKeyFromPublicKeyMultibase(value.publicKeyMultibase)) {
      return { did: value.did, method: value.method, keyType: value.keyType, publicKeyMultibase: value.publicKeyMultibase, createdAt: value.createdAt };
    }
  } catch { /* invalid payload */ }
  return undefined;
}

/** Synchronous read of this app's public identity, without any private key material. */
export function getStoredPublicDid({ app, storage = safeLocalStorage() }: { app: string; storage?: JsonStorage }): PublicDidIdentity | undefined {
  assertAppName(app);
  const stored = parsePublic(read(storage, publicKey(app)));
  if (stored) return stored;
  const legacy = parseStoredDidIdentity(read(storage, mirrorKey(app)));
  return legacy && publicDidIdentity(legacy);
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DID_KEY_DB, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(KEYS);
      request.result.createObjectStore(BINDINGS);
    };
    request.onblocked = () => { blocked = true; reject(new Error("IndexedDB open was blocked")); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

/** Runs `work` in one transaction and resolves with its result once the transaction has committed. */
function transact<T>(db: IDBDatabase, mode: IDBTransactionMode,
  work: (tx: IDBTransaction, attempt: (step: () => void) => void, done: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([KEYS, BINDINGS], mode, { durability: "strict" });
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction was aborted"));
    // Browsers that cannot clone an Ed25519 CryptoKey throw from put(), possibly inside an event handler.
    const attempt = (step: () => void) => {
      try { step(); } catch (error) { reject(error); try { tx.abort(); } catch { /* already finished */ } }
    };
    attempt(() => work(tx, attempt, value => { result = value; }));
  });
}

const getValue = (db: IDBDatabase, store: string, key: string): Promise<unknown> =>
  transact<unknown>(db, "readonly", (tx, _attempt, done) => {
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => done(request.result);
  });

async function getDid(db: IDBDatabase, binding: string): Promise<string | undefined> {
  const value = await getValue(db, BINDINGS, binding);
  return typeof value === "string" ? value : undefined;
}

/** Signs and verifies a probe, so a key that does not belong to `did` is never stored or used. */
async function keyMatches(did: string, privateKey: CryptoKey): Promise<boolean> {
  try {
    const probe = `tc-did-key-store-check-v1\n${did}`;
    return await verifyStringWithDid(did, probe, await signStringWithDidIdentity(didSignerFromCryptoKey(did, privateKey), probe));
  } catch { return false; }
}

async function loadRecord(db: IDBDatabase, did: string): Promise<KeyRecord | undefined> {
  const record = await getValue(db, KEYS, did) as Partial<KeyRecord> | undefined;
  const identity = parsePublic(JSON.stringify(record?.identity));
  if (record?.v !== 1 || !record.privateKey || record.privateKey.extractable || identity?.did !== did) return undefined;
  return await keyMatches(did, record.privateKey) ? { v: 1, identity, privateKey: record.privateKey } : undefined;
}

/**
 * Stores the key and binds the app to it atomically, returning the DID the app is bound to.
 * With `claim` (a new key), a DID that another tab or app stored meanwhile wins and nothing is written.
 * `unusable` lists recorded DIDs whose key is gone; those may be replaced.
 */
function saveRecord(db: IDBDatabase, app: string, record: KeyRecord, claim: boolean, unusable: ReadonlySet<string>): Promise<string> {
  const did = record.identity.did;
  const keeps = (value: unknown): value is string => typeof value === "string" && !unusable.has(value);
  return transact<string>(db, "readwrite", (tx, attempt, done) => {
    const bindings = tx.objectStore(BINDINGS);
    const own = bindings.get(appBinding(app)), shared = bindings.get(SHARED);
    shared.onsuccess = () => attempt(() => {
      const winner = keeps(own.result) ? own.result : claim && keeps(shared.result) ? shared.result : did;
      done(winner);
      if (winner !== did) return;
      tx.objectStore(KEYS).put(record, did);
      bindings.put(did, appBinding(app));
      if (!keeps(shared.result)) bindings.put(did, SHARED);
    });
  });
}

async function importRecord(identity: DidIdentity): Promise<KeyRecord | undefined> {
  try {
    const pkcs8 = base64ToBytes(identity.privateKeyPkcs8);
    const privateKey = await globalThis.crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
    return await keyMatches(identity.did, privateKey) ? { v: 1, identity: publicDidIdentity(identity), privateKey } : undefined;
  } catch { return undefined; }
}

async function createRecord(extractable: boolean): Promise<{ record: KeyRecord; plaintext?: DidIdentity }> {
  if (extractable) {
    const plaintext = await createDidIdentity(), record = await importRecord(plaintext);
    if (!record) throw new Error("The new DID key failed its self-check");
    return { record, plaintext };
  }
  const { subtle } = globalThis.crypto;
  const pair = await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const publicKeyMultibase = publicKeyMultibaseFromEd25519(new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
  return { record: {
    v: 1, privateKey: pair.privateKey,
    identity: { did: didKeyFromPublicKeyMultibase(publicKeyMultibase), method: "did:key", keyType: "Ed25519", publicKeyMultibase, createdAt: new Date().toISOString() },
  } };
}

/**
 * Resolves the shared DID and signs with a non-extractable key. An existing plaintext key is imported
 * under the same DID and left in place; a new DID is created only when nothing records an earlier one.
 */
export async function ensureSharedDidSigner(options: SharedDidSignerOptions): Promise<SharedDidSigner> {
  assertAppName(options.app);
  const factory = options.indexedDB === undefined ? safeIndexedDb() : options.indexedDB;
  let db: IDBDatabase | undefined, cause: unknown;
  try { if (factory) db = await openDb(factory); } catch (error) { cause = error; }
  try { return await resolveSigner(options, db, cause); } finally { db?.close(); }
}

async function resolveSigner(options: SharedDidSignerOptions, db: IDBDatabase | undefined, cause: unknown): Promise<SharedDidSigner> {
  const { app, backend, shareWithLegacyApps, storage = safeLocalStorage(), legacyKeys = DEFAULT_LEGACY_KEYS, allowReplacement = false } = options;
  const unavailable = (error: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The DID key store is unavailable", { cause: error });
  const missing = () => new DidKeyStoreError("KEY_MISSING", "The private key of the recorded DID was not found");

  const mirror = parseStoredDidIdentity(read(storage, mirrorKey(app)));
  const legacy = legacyKeys.flatMap(key => parseStoredDidIdentity(read(storage, key)) ?? []);
  let sharedRecord: Promise<DidIdentity | undefined> | undefined;
  const readSharedRecord = () => sharedRecord ??= (async () => {
    try {
      const cid = read(storage, SHARED_IDENTITY_CID_KEY);
      const bytes = cid && backend ? await backend.retrieve(cid) : undefined;
      return bytes && parseStoredDidIdentity(decoder.decode(bytes));
    } catch { return undefined; }
  })();

  let bound: string | undefined, shared: string | undefined;
  if (db) {
    try { bound = await getDid(db, appBinding(app)); shared = await getDid(db, SHARED); }
    catch (error) { db = undefined; cause = error; }
  }
  // An app keeps the DID it already uses. The order after the first line matches ensureSharedDidIdentity.
  let target = bound ?? parsePublic(read(storage, publicKey(app)))?.did
    ?? (await readSharedRecord())?.did ?? mirror?.did
    ?? shared ?? parsePublic(read(storage, SHARED_PUBLIC_DID_KEY))?.did
    ?? legacy[0]?.did;

  const finish = async (store: IDBDatabase, record: KeyRecord, plaintext = mirror): Promise<SharedDidSigner> => {
    const { identity, privateKey } = record, { did } = identity;
    write(storage, publicKey(app), JSON.stringify(identity));
    const isShared = await getDid(store, SHARED).catch(() => undefined) === did;
    if (isShared) write(storage, SHARED_PUBLIC_DID_KEY, JSON.stringify(identity));
    if (shareWithLegacyApps && isShared && backend && storage && plaintext?.did === did && !read(storage, SHARED_IDENTITY_CID_KEY)) {
      try {
        const cid = await backend.store(encoder.encode(JSON.stringify(plaintext)));
        if (!read(storage, SHARED_IDENTITY_CID_KEY)) storage.setItem(SHARED_IDENTITY_CID_KEY, cid);
      } catch { /* the mirror remains available */ }
    }
    return { identity, signer: didSignerFromCryptoKey(did, privateKey), persisted: true };
  };

  const unusable = new Set<string>();
  if (db && target) {
    try {
      // The person agreed to a new DID, perhaps in another app.
      for (let next; !unusable.has(target) && (next = await getDid(db, replacedBy(target))); target = next) unusable.add(target);
    } catch (error) { db = undefined; cause = error; }
  }
  if (target) {
    if (db) {
      try {
        const record = await loadRecord(db, target);
        if (record) {
          const winner = bound === target ? target : await saveRecord(db, app, record, false, unusable);
          const chosen = winner === target ? record : await loadRecord(db, winner);
          if (!chosen) throw missing();
          return await finish(db, chosen);
        }
      } catch (error) {
        if (error instanceof DidKeyStoreError) throw error;
        db = undefined; cause = error;
      }
    }
    const plaintexts = [mirror, ...legacy].filter(identity => identity?.did === target);
    if (!plaintexts.length) plaintexts.push(await readSharedRecord());
    for (const plaintext of plaintexts) {
      if (plaintext?.did !== target) continue;
      const record = await importRecord(plaintext);
      if (!record) continue;
      if (db) {
        try {
          const winner = await saveRecord(db, app, record, false, unusable);
          const chosen = winner === target ? record : await loadRecord(db, winner);
          if (!chosen) throw missing();
          return await finish(db, chosen, plaintext);
        } catch (error) { if (error instanceof DidKeyStoreError) throw error; }
      }
      return { identity: record.identity, signer: didSignerFromCryptoKey(target, record.privateKey), persisted: false };
    }
    if (!db) throw unavailable(cause);
    if (!allowReplacement) throw missing();
    unusable.add(target);
  }
  if (!db) throw unavailable(cause);
  if (!target && !allowReplacement && read(storage, SHARED_IDENTITY_CID_KEY)) throw missing();

  let record: KeyRecord | undefined, plaintext: DidIdentity | undefined;
  try {
    if (shared && !await loadRecord(db, shared)) unusable.add(shared);
    const created = await createRecord(shareWithLegacyApps);
    const winner = await saveRecord(db, app, created.record, true, unusable);
    if (winner === created.record.identity.did) ({ record, plaintext } = created);
    else {
      record = await loadRecord(db, winner);
      if (record) await saveRecord(db, app, record, false, unusable);
    }
  } catch (error) { throw unavailable(error); }
  if (!record) throw missing();
  // Never overwrite a different DID's key: it may be the only copy.
  if (plaintext && !mirror) write(storage, mirrorKey(app), JSON.stringify(plaintext));
  return finish(db, record, plaintext);
}

export interface ReplaceSharedDidOptions extends Omit<SharedDidSignerOptions, "allowReplacement" | "storage"> {
  storage?: Storage;
  /** Leaves everything as it was unless the switch was already made. */
  signal?: AbortSignal;
}

/**
 * Replaces the DID `from` for every app of the origin that uses it, once `pair` succeeded for the new one. Until then, and after
 * any failure, `from` stays in use. Its key is kept in the key store. Internal: `pairAsNewDevice` checks when this is allowed.
 */
export async function replaceSharedDid(from: string, pair: (leaf: string) => Promise<unknown>, options: ReplaceSharedDidOptions): Promise<SharedDidSigner> {
  const { signal, ...rest } = options, { app, backend, shareWithLegacyApps } = options;
  const storage = options.storage ?? safeLocalStorage() as Storage | undefined;
  const unavailable = (cause?: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The DID key store is unavailable", { cause });
  signal?.throwIfAborted();
  // Also brings the old key into the key store, so that overwriting its plaintext copies loses nothing.
  const current = await ensureSharedDidSigner(rest);
  if (current.identity.did !== from) return current; // another tab or app was faster
  const factory = options.indexedDB === undefined ? safeIndexedDb() : options.indexedDB;
  if (!current.persisted || !factory) throw unavailable();

  const readShared = async () => {
    try {
      const cid = read(storage, SHARED_IDENTITY_CID_KEY), bytes = cid && backend ? await backend.retrieve(cid) : undefined;
      return bytes && parseStoredDidIdentity(decoder.decode(bytes));
    } catch { return undefined; }
  };
  const db = await openDb(factory).catch(error => { throw unavailable(error); });
  try {
    const sharedDid = (shareWithLegacyApps ? await readShared() : undefined)?.did ?? await getDid(db, SHARED).catch(() => undefined);
    let created: Awaited<ReturnType<typeof createRecord>>;
    try {
      created = await createRecord(shareWithLegacyApps);
      // Before pairing, because a browser that cannot store the key must not use up the code.
      await transact<void>(db, "readwrite", tx => { tx.objectStore(KEYS).put(created.record, created.record.identity.did); });
    } catch (error) { throw unavailable(error); }
    const { record: { identity }, plaintext } = created, { did } = identity;
    const discard = () => transact<void>(db, "readwrite", tx => { tx.objectStore(KEYS).delete(did); }).catch(() => undefined);

    let stop = () => {};
    try {
      const aborted = new Promise<never>((_, reject) => {
        const onAbort = () => reject(signal!.reason);
        signal?.addEventListener("abort", onAbort);
        stop = () => signal?.removeEventListener("abort", onAbort);
      });
      signal?.throwIfAborted();
      await Promise.race([pair(did), aborted]);
      signal?.throwIfAborted();
    } catch (error) { await discard(); throw error; } finally { stop(); }

    let winner: string;
    try {
      winner = await transact<string>(db, "readwrite", (tx, attempt, done) => {
        const bindings = tx.objectStore(BINDINGS), earlier = bindings.get(replacedBy(from));
        earlier.onsuccess = () => attempt(() => {
          if (typeof earlier.result === "string") { done(earlier.result); return; }
          const cursors = bindings.openCursor();
          cursors.onsuccess = () => attempt(() => {
            const cursor = cursors.result;
            if (!cursor) return;
            if (cursor.value === from) cursor.update(did);
            cursor.continue();
          });
          bindings.put(did, replacedBy(from));
          done(did);
        });
      });
    } catch (error) { throw unavailable(error); }
    if (winner !== did) { await discard(); return await ensureSharedDidSigner(rest); }

    if (storage) {
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "");
      for (const key of keys) {
        if (key.endsWith(PUBLIC_SUFFIX) && parsePublic(read(storage, key))?.did === from) write(storage, key, JSON.stringify(identity));
        if (plaintext && key.endsWith(MIRROR_SUFFIX) && parseStoredDidIdentity(read(storage, key))?.did === from) write(storage, key, JSON.stringify(plaintext));
      }
      if (plaintext) {
        if (!read(storage, mirrorKey(app))) write(storage, mirrorKey(app), JSON.stringify(plaintext));
        // Older apps prefer the shared record to their mirrors. Without it they read the mirrors, until it is published again.
        if (sharedDid === from && read(storage, SHARED_IDENTITY_CID_KEY)) write(storage, SHARED_IDENTITY_CID_KEY, "");
        if (sharedDid === from && backend) {
          try { write(storage, SHARED_IDENTITY_CID_KEY, await backend.store(encoder.encode(JSON.stringify(plaintext)))); } catch { /* the mirrors remain */ }
        }
      }
    }
    return await ensureSharedDidSigner(rest);
  } finally { db.close(); }
}
