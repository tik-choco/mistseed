// Shared DID whose private key lives in IndexedDB as a non-extractable CryptoKey (docs/identity-key-store.md).
import { assertAppName } from "./app-name.js";
import { base64ToBytes } from "./identity/bytes.js";
import { createDidIdentity, didKeyFromPublicKeyMultibase, didSignerFromCryptoKey,
  parseStoredDidIdentity, publicDidIdentity, publicKeyMultibaseFromEd25519, signStringWithDidIdentity, verifyStringWithDid,
  type DidIdentity, type DidSigner, type PublicDidIdentity } from "./identity/didKey.js";
import { DEFAULT_LEGACY_KEYS, LIVETAIL_MIRROR_KEY, PUBLIC_SUFFIX, SHARED_IDENTITY_CID_KEY, SHARED_IDENTITY_KV_POINTER, LocalRecords, isEmpty, isMirrorKey, mirrorKey, rememberSharedCid, safeLocalStorage, storageKeys, withIdentityLocks, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";

export const SHARED_PUBLIC_DID_KEY = "tc-shared-did-public-v1";
export const DID_KEY_DB = "tc-shared-did-keys";
const KEYS = "keys", BINDINGS = "bindings", SHARED = "shared";
/** `replaced:<old DID>` holds the DID that took its place, for apps that find the old one later. */
const replacedBy = (did: string) => `replaced:${did}`;
/** Binding entry with the plaintext copies that a replacement still has to rewrite. */
const UNFINISHED = "unfinished";
interface Unfinished { from: string[]; plaintext: DidIdentity; shared: boolean }
/** Binding entry of a replacement that is about to write the shared record. `from` stays in use until that record holds the new key. */
const PREPARED = "prepared";
interface Prepared { from: string; plaintext: DidIdentity; shared: boolean }
/** Set in localStorage while UNFINISHED or PREPARED may exist, so that apps without the key store need not open it otherwise. */
const UNFINISHED_MARK = "tc-shared-did-unfinished-v1";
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
   * `true` while any app on this origin still reads the plaintext record: a key that is created, or taken over from another
   * plaintext copy, is then also written to the app's mirror if it has none, and the shared record is published if the browser has none.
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

/** The shared record's bytes. Without a pointer the entry may still be there. A failed read rejects. */
async function readShared(storage: JsonStorage | undefined, backend: SharedStorageBackend | undefined): Promise<Uint8Array | undefined> {
  return storage && backend?.retrieve(storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim() || SHARED_IDENTITY_KV_POINTER);
}
const parseBytes = (bytes: Uint8Array | undefined) => bytes && parseStoredDidIdentity(decoder.decode(bytes));
/** Rejects unless the shared record then reads back as `bytes`. */
async function publish(storage: JsonStorage | undefined, backend: SharedStorageBackend, bytes: Uint8Array): Promise<void> {
  write(storage, SHARED_IDENTITY_CID_KEY, await backend.store(bytes));
  if (parseBytes(await readShared(storage, backend))?.did !== parseBytes(bytes)?.did) throw new Error("The shared DID record was not written");
}

export function parsePublic(raw: string | undefined): PublicDidIdentity | undefined {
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

/** The DIDs that apps on this origin are bound to in the key store. Rejects when it cannot be read; without IndexedDB there is none. */
export async function boundDids(): Promise<Set<string>> {
  const factory = globalThis.indexedDB as IDBFactory | undefined; // throws where storage is blocked
  if (!factory) return new Set();
  const db = await openDb(factory);
  try {
    const entries = await transact<Map<string, unknown>>(db, "readonly", (tx, attempt, done) => {
      const found = new Map<string, unknown>(), cursors = tx.objectStore(BINDINGS).openCursor();
      done(found);
      cursors.onsuccess = () => attempt(() => {
        const cursor = cursors.result;
        if (!cursor) return;
        found.set(String(cursor.key), cursor.value);
        cursor.continue();
      });
    });
    const dids = new Set<string>();
    for (const [key, value] of entries) {
      if ((key !== SHARED && !key.startsWith(appBinding(""))) || typeof value !== "string") continue;
      // An app that was bound during a replacement follows it on its next call.
      let did = value;
      for (const seen = new Set<string>(); !seen.has(did);) {
        seen.add(did);
        const next = entries.get(replacedBy(did));
        if (typeof next === "string") did = next;
      }
      dids.add(did);
    }
    return dids;
  } finally { db.close(); }
}

/**
 * What localStorage says when neither a mirror nor the shared record gave a DID: `recorded` when any app has a public record, even a
 * damaged one, `unknown` when there is none but any read of this call failed, and `none` only when all worked. The caller has read
 * the pointer and the mirrors through `local`.
 */
function publicRecords(app: string, local: LocalRecords): "recorded" | "unknown" | "none" {
  let listed: string[] = [];
  try { listed = storageKeys(local.storage).filter(key => key.endsWith(PUBLIC_SUFFIX)); } catch { local.failed.add(PUBLIC_SUFFIX); }
  if ([publicKey(app), SHARED_PUBLIC_DID_KEY, ...listed].some(key => local.get(key))) return "recorded";
  return local.failed.size ? "unknown" : "none";
}

/** Whether a public record or the key store names a DID of this origin. Throws `KEY_STORE_UNAVAILABLE` when that cannot be told. */
export async function signerRecordsDid(app: string, records: LocalRecords): Promise<boolean> {
  const unavailable = (cause?: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The records of the shared DID could not be read", { cause });
  const local = publicRecords(app, records);
  if (local === "recorded") return true;
  const bound = await boundDids().catch(error => { throw unavailable(error); });
  if (!bound.size && local === "unknown") throw unavailable();
  return bound.size > 0;
}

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
 * under the same DID and left in place; with `shareWithLegacyApps` the app also gets a mirror of it. A new DID is created only when nothing records an earlier one.
 */
export async function ensureSharedDidSigner(options: SharedDidSignerOptions): Promise<SharedDidSigner> {
  assertAppName(options.app);
  const factory = options.indexedDB === undefined ? safeIndexedDb() : options.indexedDB;
  let db: IDBDatabase | undefined, cause: unknown;
  try { if (factory) db = await openDb(factory); } catch (error) { cause = error; }
  try {
    if (db) await resumeIn(db, options).catch(() => undefined); // tried again on the next call
    return await resolveSigner(options, db, cause);
  } finally { db?.close(); }
}

async function resolveSigner(options: SharedDidSignerOptions, db: IDBDatabase | undefined, cause: unknown): Promise<SharedDidSigner> {
  const { app, backend, shareWithLegacyApps, legacyKeys = DEFAULT_LEGACY_KEYS, allowReplacement = false } = options;
  const local = new LocalRecords(options.storage), { storage } = local;
  const unavailable = (error: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The DID key store is unavailable", { cause: error });
  const missing = () => new DidKeyStoreError("KEY_MISSING", "The private key of the recorded DID was not found");

  const pointer = local.get(SHARED_IDENTITY_CID_KEY), mirror = parseStoredDidIdentity(local.get(mirrorKey(app)));
  const legacy = legacyKeys.flatMap(key => parseStoredDidIdentity(local.get(key)) ?? []);
  let sharedRecord: Promise<DidIdentity | undefined> | undefined, unreadable = false, damaged = false;
  const readSharedRecord = () => sharedRecord ??= (async () => {
    try {
      const now = local.get(SHARED_IDENTITY_CID_KEY); // another tab may have moved the record
      if (local.failed.has(SHARED_IDENTITY_CID_KEY)) throw new Error("The pointer to the shared DID record could not be read");
      const bytes = await (storage && backend?.retrieve(now ?? SHARED_IDENTITY_KV_POINTER)), record = parseBytes(bytes);
      damaged = !!bytes && !record;
      return record;
    } catch { unreadable = true; return undefined; }
  })();

  let bound: string | undefined, shared: string | undefined;
  if (db) {
    try { bound = await getDid(db, appBinding(app)); shared = await getDid(db, SHARED); }
    catch (error) { db = undefined; cause = error; }
  }
  // An app keeps the DID it already uses. The order after the first line matches ensureSharedDidIdentity.
  // A record that could not be read may name another DID than the ones after it, and the app would be bound to those for good.
  const mustHaveRead = (...keys: string[]) => { if (!allowReplacement && keys.some(key => local.failed.has(key))) throw unavailable(undefined); };
  let target = bound ?? parsePublic(local.get(publicKey(app)))?.did;
  if (!target) { mustHaveRead(publicKey(app)); target = (await readSharedRecord())?.did; }
  if (!target) { mustHaveRead(mirrorKey(app)); target = mirror?.did ?? shared ?? parsePublic(local.get(SHARED_PUBLIC_DID_KEY))?.did; }
  if (!target) { mustHaveRead(SHARED_PUBLIC_DID_KEY, ...legacyKeys); target = legacy[0]?.did; }

  const finish = async (store: IDBDatabase, record: KeyRecord, plaintext = mirror): Promise<SharedDidSigner> => {
    const { identity, privateKey } = record, { did } = identity;
    write(storage, publicKey(app), JSON.stringify(identity));
    const isShared = await getDid(store, SHARED).catch(() => undefined) === did;
    if (isShared) write(storage, SHARED_PUBLIC_DID_KEY, JSON.stringify(identity));
    if (shareWithLegacyApps && isShared && backend && storage && plaintext?.did === did && !local.failed.size && isEmpty(storage, SHARED_IDENTITY_CID_KEY) &&
      !await readSharedRecord() && !unreadable) {
      try {
        const cid = await backend.store(encoder.encode(JSON.stringify(plaintext)));
        if (isEmpty(storage, SHARED_IDENTITY_CID_KEY)) storage.setItem(SHARED_IDENTITY_CID_KEY, cid);
      } catch { /* the mirror remains available */ }
    }
    return { identity, signer: didSignerFromCryptoKey(did, privateKey), persisted: true };
  };

  /** Writes the app's mirror unless it holds a key, perhaps the only copy of another DID's, or cannot be read. */
  const addMirror = (plaintext: DidIdentity): boolean => {
    try {
      if (!storage || parseStoredDidIdentity(storage.getItem(mirrorKey(app)))) return false;
      storage.setItem(mirrorKey(app), JSON.stringify(plaintext));
      return true;
    } catch { return false; }
  };
  /**
   * Keeps the plaintext key that this app takes over in its own mirror, so that neither a lost shared record nor one with another DID
   * takes it away from older versions. False when the DID was replaced meanwhile.
   */
  const keepMirror = async (plaintext: DidIdentity, store?: IDBDatabase): Promise<boolean> => {
    if (!shareWithLegacyApps || !addMirror(plaintext) || !store || !await getDid(store, replacedBy(plaintext.did))) return true;
    // The replacement may have looked at the mirrors before that write.
    if (parseStoredDidIdentity(read(storage, mirrorKey(app)))?.did === plaintext.did) write(storage, mirrorKey(app), "");
    return false;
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
          if (shareWithLegacyApps && !bound && !mirror && winner === target) {
            // Another app imported the key before, but this one takes it over only now.
            const plaintext = [...legacy, await sharedRecord].find(identity => identity?.did === target);
            if (plaintext && await importRecord(plaintext) && !await keepMirror(plaintext, db)) return await resolveSigner(options, db, cause);
          }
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
          if (winner === target && !await keepMirror(plaintext, db)) return await resolveSigner(options, db, cause);
          return await finish(db, chosen, plaintext);
        } catch (error) { if (error instanceof DidKeyStoreError) throw error; }
      }
      await keepMirror(plaintext);
      return { identity: record.identity, signer: didSignerFromCryptoKey(target, record.privateKey), persisted: false };
    }
    if (!db) throw unavailable(cause);
    if (!allowReplacement) throw local.failed.size ? unavailable(undefined) : missing(); // the key may be in a record that could not be read
    unusable.add(target);
  }
  if (!db) throw unavailable(cause);
  if (!target && !allowReplacement) {
    mustHaveRead(SHARED_IDENTITY_CID_KEY);
    const recorded = publicRecords(app, local);
    if (pointer || damaged || recorded === "recorded") throw missing();
    if (unreadable || recorded === "unknown") throw unavailable(undefined);
  }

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
  if (plaintext) addMirror(plaintext);
  return finish(db, record, plaintext);
}

type FinishOptions = Pick<SharedDidSignerOptions, "backend" | "storage" | "legacyKeys">;
/** Whether nobody else can be in the middle of a replacement. Without Web Locks there is no way to tell. */
const alone = (held: boolean) => held || !globalThis.navigator?.locks;

/**
 * Switches every binding from `from` to the new DID, unless `from` was replaced before. Returns the DID that took its place.
 * In the same transaction it notes the plaintext copies, so that they follow even when the page closes right after it.
 */
async function switchDid(db: IDBDatabase, storage: JsonStorage | undefined, from: string, record: KeyRecord, plaintext?: DidIdentity, shared = false): Promise<string> {
  const { identity } = record, { did } = identity;
  if (plaintext) write(storage, UNFINISHED_MARK, "1");
  const winner = await transact<string>(db, "readwrite", (tx, attempt, done) => {
    const bindings = tx.objectStore(BINDINGS);
    const earlier = bindings.get(replacedBy(from)), pending = bindings.get(UNFINISHED), prepared = bindings.get(PREPARED);
    prepared.onsuccess = () => attempt(() => {
      const attempted = prepared.result as Prepared | undefined, same = attempted?.from === from;
      if (same) bindings.delete(PREPARED);
      if (typeof earlier.result === "string") { done(earlier.result); return; }
      const cursors = bindings.openCursor();
      cursors.onsuccess = () => attempt(() => {
        const cursor = cursors.result;
        if (!cursor) return;
        if (cursor.value === from) cursor.update(did);
        cursor.continue();
      });
      bindings.put(did, replacedBy(from));
      tx.objectStore(KEYS).put(record, did);
      if (plaintext) {
        // The shared record may hold the key of an attempt that nobody could finish.
        const abandoned = same && attempted.plaintext.did !== did ? [attempted.plaintext.did] : [];
        bindings.put({ from: [...(pending.result as Unfinished | undefined)?.from ?? [], from, ...abandoned], plaintext, shared } satisfies Unfinished, UNFINISHED);
      }
      done(did);
    });
  });
  if (winner === did) for (const key of storageKeys(storage)) {
    if (key.endsWith(PUBLIC_SUFFIX) && parsePublic(read(storage, key))?.did === from) write(storage, key, JSON.stringify(identity));
  }
  return winner;
}

/** Deletes a new key that did not take the place of `from`. A PREPARED entry with it stays, unless `prepared` is set. */
const discardKey = (db: IDBDatabase, from: string, did: string, prepared = false): Promise<void> => transact<void>(db, "readwrite", (tx, attempt) => {
  const bindings = tx.objectStore(BINDINGS), next = bindings.get(replacedBy(from)), entry = bindings.get(PREPARED);
  entry.onsuccess = () => attempt(() => {
    const own = (entry.result as Prepared | undefined)?.plaintext.did === did;
    if (next.result === did || (own && !prepared)) return;
    if (own) bindings.delete(PREPARED);
    tx.objectStore(KEYS).delete(did);
  });
});

/**
 * Decides a replacement that was cut off around the write of the shared record: that record says which DID the origin uses.
 * Rejects and leaves it when the record cannot be read.
 */
async function settlePrepared(db: IDBDatabase, { backend, storage = safeLocalStorage() }: FinishOptions, held: boolean): Promise<void> {
  const job = await getValue(db, BINDINGS, PREPARED) as Prepared | undefined;
  if (!job || !backend || !storage) return;
  const { from, plaintext, shared } = job;
  if (parseBytes(await readShared(storage, backend))?.did === plaintext.did) {
    const record = await importRecord(plaintext);
    if (!record) throw new Error("The new DID key could not be imported");
    await switchDid(db, storage, from, record, plaintext, shared);
  } else if (alone(held)) await discardKey(db, from, plaintext.did, true); // otherwise its page may be about to write the record
}

/**
 * Rewrites the plaintext copies of a replaced DID. The job stays until the shared record and every mirror were seen to hold
 * the new key, so a call that has no backend, fails or is cut off leaves the rest to a later one. So does one that is not `held`,
 * because an app that read the old record before may still write it to its mirror.
 */
async function finishReplacement(db: IDBDatabase, { backend, storage = safeLocalStorage(), legacyKeys = DEFAULT_LEGACY_KEYS }: FinishOptions, held: boolean): Promise<void> {
  const job = await getValue(db, BINDINGS, UNFINISHED) as Unfinished | undefined;
  if (job && storage) {
    const { from, plaintext, shared } = job, json = JSON.stringify(plaintext);
    const isOld = (identity: DidIdentity | undefined) => !!identity && from.includes(identity.did);
    // First, because apps copy the shared record to their mirrors. If this fails, the mirrors stay as well.
    if (backend) {
      const record = parseBytes(await readShared(storage, backend));
      if (record ? isOld(record) : shared) await publish(storage, backend, encoder.encode(json));
    }
    // Livetail's copy is named as well, for a storage that cannot list its keys.
    const old = () => [...new Set([...storageKeys(storage).filter(isMirrorKey), LIVETAIL_MIRROR_KEY, ...legacyKeys])]
      .filter(key => isOld(parseStoredDidIdentity(read(storage, key))));
    for (const key of old()) write(storage, key, json);
    if (!backend || old().length || !alone(held)) return;
    await transact<void>(db, "readwrite", tx => {
      const bindings = tx.objectStore(BINDINGS), now = bindings.get(UNFINISHED);
      now.onsuccess = () => { if ((now.result as Unfinished | undefined)?.plaintext.did === plaintext.did) bindings.delete(UNFINISHED); };
    });
  }
  if (!await getValue(db, BINDINGS, PREPARED)) unmark(storage);
}
function unmark(storage: JsonStorage | undefined = safeLocalStorage()): void {
  if (read(storage, UNFINISHED_MARK)) write(storage, UNFINISHED_MARK, "");
}

/** Does not wait for the locks, since an app may hold them around this call. */
const resumeIn = async (db: IDBDatabase, options: FinishOptions): Promise<void> => {
  if (await getValue(db, BINDINGS, UNFINISHED) || await getValue(db, BINDINGS, PREPARED)) {
    await withIdentityLocks(async held => { await settlePrepared(db, options, held); await finishReplacement(db, options, held); }, { ifAvailable: true });
  } else unmark(options.storage);
};

/**
 * For apps that use only the plaintext records: `finishReplacement` when another page left one. Returns what is still unfinished:
 * a record that holds a DID in `from` is out of date, and `plaintext` took its place.
 */
export async function resumeReplacement(options: FinishOptions): Promise<Pick<Unfinished, "from" | "plaintext"> | undefined> {
  const factory = safeIndexedDb();
  if (!factory || !read(options.storage ?? safeLocalStorage(), UNFINISHED_MARK)) return undefined;
  try {
    const db = await openDb(factory);
    try {
      await resumeIn(db, options).catch(() => undefined); // tried again on the next call
      return await getValue(db, BINDINGS, UNFINISHED) as Unfinished | undefined;
    } finally { db.close(); }
  } catch { return undefined; }
}

/** The DID that took the place of `did` on this origin. */
export async function replacementOf(did: string, factory: IDBFactory | null | undefined = safeIndexedDb()): Promise<string | undefined> {
  if (!factory) return undefined;
  const db = await openDb(factory);
  try { return await getDid(db, replacedBy(did)); } finally { db.close(); }
}

export interface ReplaceSharedDidOptions extends Omit<SharedDidSignerOptions, "allowReplacement" | "storage"> {
  storage?: Storage;
  /** Leaves everything as it was unless the switch was already made. */
  signal?: AbortSignal;
  /** The caller holds the identity locks. */
  locked?: boolean;
}

/**
 * Replaces the DID `from` for every app of the origin that uses it, once `pair` succeeded for the new one. Until then, and after
 * any failure, `from` stays in use. With `shareWithLegacyApps` and a `backend`, the shared record is written before the switch, so a
 * failed write is such a failure. Only if it cannot even be read afterwards does a later call decide. The old key is kept in the key store. Internal: `pairAsNewDevice` and `renewSharedDid` check when this is allowed.
 */
export async function replaceSharedDid(from: string, pair: (leaf: string) => Promise<unknown>, options: ReplaceSharedDidOptions): Promise<SharedDidSigner> {
  const { signal, locked = false, ...rest } = options, { app, backend, shareWithLegacyApps } = options;
  const storage = options.storage ?? safeLocalStorage() as Storage | undefined;
  const unavailable = (cause?: unknown) => new DidKeyStoreError("KEY_STORE_UNAVAILABLE", "The DID key store is unavailable", { cause });
  signal?.throwIfAborted();
  // Also brings the old key into the key store, so that overwriting its plaintext copies loses nothing.
  const current = await ensureSharedDidSigner(rest);
  if (current.identity.did !== from) return current; // another tab or app was faster
  const factory = options.indexedDB === undefined ? safeIndexedDb() : options.indexedDB;
  if (!current.persisted || !factory) throw unavailable();

  const db = await openDb(factory).catch(error => { throw unavailable(error); });
  const locking = <T>(work: (held: boolean) => Promise<T>) => locked ? work(true) : withIdentityLocks(work, { signal });
  try {
    // Write the present record once more, before a pairing code is used up: if that fails, so would the new one.
    const checkShared = async () => {
      const bytes = await readShared(storage, backend), record = parseBytes(bytes);
      if (bytes && record) await publish(storage, backend!, bytes);
      return record?.did;
    };
    const sharedDid = (shareWithLegacyApps && backend ? await locking(checkShared).catch(error => { signal?.throwIfAborted(); throw unavailable(error); }) : undefined)
      ?? await getDid(db, SHARED).catch(() => undefined);
    let created: Awaited<ReturnType<typeof createRecord>>;
    try {
      created = await createRecord(shareWithLegacyApps);
      // Before pairing, because a browser that cannot store the key must not use up the code.
      await transact<void>(db, "readwrite", tx => { tx.objectStore(KEYS).put(created.record, created.record.identity.did); });
    } catch (error) { throw unavailable(error); }
    const { record: { identity }, plaintext } = created, { did } = identity;
    const discard = () => discardKey(db, from, did).catch(() => undefined);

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

    const replaced = () => getDid(db, replacedBy(from));
    /** Writes the shared record first, and switches once it holds the new key. */
    const switchWithRecord = async (plaintext: DidIdentity, backend: SharedStorageBackend, held: boolean): Promise<string> => {
      await settlePrepared(db, options, held);
      const earlier = await replaced();
      if (earlier) return earlier;
      const bytes = await readShared(storage, backend), before = parseBytes(bytes);
      const outdated = [from, ...(await getValue(db, BINDINGS, UNFINISHED) as Unfinished | undefined)?.from ?? []];
      const shared = before ? outdated.includes(before.did) : sharedDid === from;
      if (!shared) return switchDid(db, storage, from, created.record, plaintext);
      try {
        write(storage, UNFINISHED_MARK, "1");
        await transact<void>(db, "readwrite", tx => { tx.objectStore(BINDINGS).put({ from, plaintext, shared } satisfies Prepared, PREPARED); });
        await publish(storage, backend, encoder.encode(JSON.stringify(plaintext)));
        return await switchDid(db, storage, from, created.record, plaintext, shared);
      } catch (error) {
        // Back to the old record. If that fails as well, the record decides, now or on a later call.
        if (bytes && before && !await replaced().catch(() => undefined)) await publish(storage, backend, bytes).catch(() => undefined);
        await settlePrepared(db, options, held).catch(() => undefined);
        const next = await replaced();
        if (!next) throw error;
        return next;
      }
    };
    let winner = "";
    const change = async (held: boolean) => {
      winner = await (plaintext && backend && storage ? switchWithRecord(plaintext, backend, held)
        : switchDid(db, storage, from, created.record, plaintext, sharedDid === from));
      if (winner !== did || !plaintext) return;
      // Without the backend, older apps read the mirrors until the record is published again.
      if (!backend && sharedDid === from && read(storage, SHARED_IDENTITY_CID_KEY)) {
        try { if (storage) rememberSharedCid(storage); } catch { /* best effort */ }
        write(storage, SHARED_IDENTITY_CID_KEY, "");
      }
      await finishReplacement(db, options, held).catch(() => undefined); // tried again on the next call
      if (isEmpty(storage, mirrorKey(app))) write(storage, mirrorKey(app), JSON.stringify(plaintext));
    };
    try { await (locked ? change(true) : withIdentityLocks(change)); } catch (error) { await discard(); throw unavailable(error); }
    if (winner !== did) await discard();
    return await ensureSharedDidSigner(rest);
  } finally { db.close(); }
}
