// Same-origin TCAV library (vrm-avatar-v1.md). This is encrypted storage, not
// DRM: any script on the same origin can use the persisted CryptoKeys.
import { formatAvatarRef, parseAvatarRef } from "./index.js";
import { hexLower } from "../identity/bytes.js";
import { isEd25519DidKey } from "../identity/didKey.js";
import { projectVrmCredit, projectVrmFallbackAvatar, projectVrmMeta, projectVrmSource, projectVrmTerms } from "./vrm-meta.js";
import type { VrmCatalogModelV1, VrmModelV1, VrmMetaV1 } from "./vrm-meta.js";

export { normalizeVrmMeta } from "./vrm-meta.js";
export type { VrmModelV1, VrmCatalogModelV1, VrmMetaV1, VrmSourceV1, VrmTermsV1, VrmCreditV1, VrmFallbackAvatarV1 } from "./vrm-meta.js";

export const VRM_LIBRARY_DB_NAME = "tc-vrm-library";
export const VRM_LIBRARY_DB_VERSION = 1;
export const VRM_LIBRARY_MAX_BYTES = 200 * 1024 * 1024;
export const VRM_MODEL_MAX_BYTES = 50 * 1024 * 1024;
const STORES = ["models", "metadata", "keys", "aliases"];
const HEADER = Uint8Array.of(0x54, 0x43, 0x41, 0x56, 1);
const IV_BYTES = 12, CIPHER_OFFSET = HEADER.length + IV_BYTES, OVERHEAD = CIPHER_OFFSET + 16;

export interface LibraryMetadataV1 {
  model: VrmModelV1 | VrmCatalogModelV1;
  origin: "local" | "foreign";
  lastUsedAt: number;
  /** Upload pin preference; not an exemption from foreign-cache eviction. */
  pin?: boolean;
  pending?: boolean;
}

/** Opaque received TCAV may arrive before any verified model metadata. Never
 * invent a checksum or VRM version for it. All other fields follow v1. */
export type IncompleteCatalogModel = Omit<VrmCatalogModelV1, "vrmChecksum" | "meta"> &
  Partial<Pick<VrmCatalogModelV1, "vrmChecksum" | "meta">>;
export interface ForeignCacheMetadataV1 extends Omit<LibraryMetadataV1, "model" | "origin"> {
  model: IncompleteCatalogModel;
  origin: "foreign";
}
export type VrmLibraryMetadata = LibraryMetadataV1 | ForeignCacheMetadataV1;
export type VrmLibraryEntry = VrmLibraryMetadata & { storageId: string };

export type LocalVrmModelInput = Partial<Omit<VrmModelV1, "v" | "size" | "vrmChecksum" | "meta">> &
  { meta: VrmMetaV1; pin?: boolean; pending?: boolean };
/** Received metadata is only a hint; size is derived from the TCAV length,
 * and vrmRef (if supplied as part of a model) is never persisted for foreign entries. */
export type ForeignVrmModelInput = Partial<VrmModelV1>;

export interface VrmLibraryOptions {
  /** Omitted uses the browser API; null explicitly disables it. */
  indexedDB?: IDBFactory | null;
  crypto?: Crypto | null;
  /** Total foreign TCAV bytes, not including locally owned models. */
  budgetBytes?: number;
  dbName?: string;
}

export type VrmAliasKind = "checksum" | "cid" | "record";
/** Record aliases are [source app name, old record ID]. */
export type VrmAliasValue = string | readonly [string, string];
export interface VrmLibraryUsage {
  localBytes: number;
  foreignBytes: number;
  totalBytes: number;
  budgetBytes: number;
  localCount: number;
  foreignCount: number;
}

export interface VrmLibrary {
  /** Returns the committed storage ID or null. */
  putLocal(bytes: Uint8Array, meta: LocalVrmModelInput): Promise<string | null>;
  /** Stores an opaque TCAV v1 envelope without decrypting it. */
  putForeign(cid: string, envelopeBytes: Uint8Array, meta?: ForeignVrmModelInput): Promise<string | null>;
  /** Local plaintext or foreign TCAV bytes, never foreign plaintext. */
  get(id: string): Promise<Uint8Array | null>;
  getMeta(id: string): Promise<VrmLibraryMetadata | null>;
  list(options?: { origin?: LibraryMetadataV1["origin"] }): Promise<VrmLibraryEntry[]>;
  remove(id: string): Promise<boolean>;
  touch(id: string): Promise<boolean>;
  setPinned(id: string, pinned: boolean): Promise<boolean>;
  addAlias(kind: VrmAliasKind, value: VrmAliasValue, id: string): Promise<boolean>;
  resolveAlias(kind: VrmAliasKind, value: VrmAliasValue): Promise<string | null>;
  usage(): Promise<VrmLibraryUsage>;
}

const isUint = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isChecksum = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isCid = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(value);

function aliasKey(kind: VrmAliasKind, value: VrmAliasValue): IDBValidKey | null {
  if (kind === "checksum" && isChecksum(value)) return [kind, value];
  if (kind === "cid" && isCid(value)) return [kind, value];
  if (kind === "record" && Array.isArray(value) && value.length === 2 && value.every(v => typeof v === "string" && v.length > 0)) {
    return [kind, value[0], value[1]];
  }
  return null;
}

function isTcav(bytes: Uint8Array): boolean {
  return bytes.byteLength >= OVERHEAD && bytes.byteLength <= VRM_MODEL_MAX_BYTES + OVERHEAD && HEADER.every((b, i) => bytes[i] === b);
}

function isLocalKey(key: CryptoKey | undefined): key is CryptoKey {
  return !!key && key.type === "secret" && key.extractable === false && key.algorithm.name === "AES-GCM" &&
    (key.algorithm as AesKeyAlgorithm).length === 256 && key.usages.includes("decrypt");
}

function openDb(factory: IDBFactory, name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, VRM_LIBRARY_DB_VERSION);
    request.onupgradeneeded = () => {
      // All four out-of-line stores are created in a single upgrade.
      try {
        for (const store of STORES) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      } catch (error) { request.transaction?.abort(); reject(error); }
    };
    let blocked = false;
    request.onblocked = () => { blocked = true; resolve(null); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

interface Transaction<T> {
  tx: IDBTransaction;
  success<R>(request: IDBRequest<R>, callback: (value: R) => void): void;
  result(value: T): void;
}

/** Run only IDB requests within the transaction, not Web Crypto or other
 * asynchronous work. Report success only on commit, including late aborts. */
function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, work: (op: Transaction<T>) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let value: T, resultSet = false, error: unknown;
    tx.oncomplete = () => resultSet ? resolve(value) : reject(new Error("Incomplete VRM library transaction"));
    tx.onabort = () => reject(error ?? tx.error ?? new Error("VRM library transaction aborted"));
    const fail = (cause: unknown) => {
      error = cause;
      try { tx.abort(); } catch { reject(cause); }
    };
    const op: Transaction<T> = {
      tx,
      success(request, callback) {
        request.onsuccess = () => {
          try { callback(request.result); } catch (cause) { fail(cause); }
        };
        // Request errors are not cancelled; IDB aborts the whole transaction.
      },
      result(v) { value = v; resultSet = true; },
    };
    try { work(op); } catch (cause) { fail(cause); }
  });
}

type Row = { storageId: string; metadata: VrmLibraryMetadata };

function scanMetadata<T>(op: Transaction<T>, callback: (rows: Row[]) => void): void {
  const rows: Row[] = [];
  op.success(op.tx.objectStore("metadata").openCursor(), cursor => {
    if (!cursor) { callback(rows); return; }
    if (typeof cursor.key !== "string") throw new Error("Invalid model storage ID");
    rows.push({ storageId: cursor.key, metadata: cursor.value as VrmLibraryMetadata });
    cursor.continue();
  });
}

/** The spec records plaintext size; a TCAV payload always adds 33 bytes.
 * Capacity checks can scan only metadata, without cloning model buffers. */
function storedBytes(metadata: VrmLibraryMetadata): number {
  const size = metadata.model.size;
  if (!isUint(size) || size > VRM_MODEL_MAX_BYTES) throw new Error("Invalid model size in metadata");
  return size + OVERHEAD;
}

function deleteRecords(tx: IDBTransaction, ids: Set<string>): void {
  for (const id of ids) for (const store of ["models", "metadata", "keys"]) tx.objectStore(store).delete(id);
}

function bestChecksum(rows: Row[], checksum: string): string | undefined {
  // Prefer a local import over a cache entry; otherwise use the newest hit.
  const candidates = rows.filter(r => r.metadata.model.vrmChecksum === checksum);
  candidates.sort((a, b) => Number(b.metadata.origin === "local") - Number(a.metadata.origin === "local") || b.metadata.lastUsedAt - a.metadata.lastUsedAt);
  return candidates[0]?.storageId;
}

/** Remove dangling aliases atomically, or redirect a checksum alias to
 * another extant copy of the same model. Old record/CID aliases are explicit. */
function cleanAliases<T>(op: Transaction<T>, deleted: Set<string>, survivors: Row[], done: () => void): void {
  if (!deleted.size) { done(); return; }
  op.success(op.tx.objectStore("aliases").openCursor(), cursor => {
    if (!cursor) { done(); return; }
    if (deleted.has(cursor.value as string)) {
      const key = cursor.key;
      const replacement = Array.isArray(key) && key[0] === "checksum" && isChecksum(key[1]) ? bestChecksum(survivors, key[1]) : undefined;
      if (replacement) cursor.update(replacement);
      else cursor.delete();
    }
    cursor.continue();
  });
}

function projectFields(input: ForeignVrmModelInput | LocalVrmModelInput, previous: IncompleteCatalogModel | undefined,
  size: number, fallbackName: string, defaultUpdatedAt?: number): IncompleteCatalogModel {
  const now = Date.now();
  const model: IncompleteCatalogModel = {
    v: 1, size,
    name: typeof input.name === "string" && input.name.trim() ? input.name : previous?.name ?? fallbackName,
    createdAt: isUint(input.createdAt) ? input.createdAt : isUint(previous?.createdAt) ? previous.createdAt : now,
    updatedAt: isUint(input.updatedAt) ? input.updatedAt : defaultUpdatedAt ?? now,
  };
  const thumbCid = input.thumbCid ?? previous?.thumbCid, ownerDid = input.ownerDid ?? previous?.ownerDid;
  const meta = projectVrmMeta(input.meta) ?? projectVrmMeta(previous?.meta);
  if (isCid(thumbCid)) model.thumbCid = thumbCid;
  if (typeof ownerDid === "string" && isEd25519DidKey(ownerDid)) model.ownerDid = ownerDid;
  if (meta) model.meta = meta;
  // Optional fields: absent in older records, and kept from the previous record when the input omits them.
  const source = projectVrmSource(input.source) ?? projectVrmSource(previous?.source);
  const terms = projectVrmTerms(input.terms) ?? projectVrmTerms(previous?.terms);
  const credit = projectVrmCredit(input.credit) ?? projectVrmCredit(previous?.credit);
  const fallbackAvatar = projectVrmFallbackAvatar(input.fallbackAvatar) ?? projectVrmFallbackAvatar(previous?.fallbackAvatar);
  if (source) model.source = source;
  if (terms) model.terms = terms;
  if (credit) model.credit = credit;
  if (fallbackAvatar) model.fallbackAvatar = fallbackAvatar;
  return model;
}

function preserveFlags(previous: VrmLibraryMetadata | undefined, input?: { pin?: boolean; pending?: boolean }): Pick<LibraryMetadataV1, "pin" | "pending"> {
  const pin = input?.pin ?? previous?.pin, pending = input?.pending ?? previous?.pending;
  return { ...(typeof pin === "boolean" && { pin }), ...(typeof pending === "boolean" && { pending }) };
}

/** Returns a lazy library handle. Every operation fails closed on missing
 * platform APIs, blocked storage, quota errors, corruption, or failed crypto.
 * Connections are closed after each operation (no tab needs to hold an open DB). */
export function openVrmLibrary(options: VrmLibraryOptions = {}): VrmLibrary {
  const budget = isUint(options.budgetBytes) ? options.budgetBytes : VRM_LIBRARY_MAX_BYTES;
  const dbName = options.dbName ?? VRM_LIBRARY_DB_NAME;

  async function withDb<T>(fallback: T, work: (db: IDBDatabase, webCrypto: Crypto) => Promise<T>): Promise<T> {
    try {
      const factory = options.indexedDB === undefined ? globalThis.indexedDB : options.indexedDB;
      const webCrypto = options.crypto === undefined ? globalThis.crypto : options.crypto;
      if (!factory || !webCrypto?.subtle) return fallback;
      const db = await openDb(factory, dbName);
      if (!db) return fallback;
      try { return await work(db, webCrypto); } finally { db.close(); }
    } catch { return fallback; }
  }

  function update(db: IDBDatabase, id: string, change: (meta: VrmLibraryMetadata) => void): Promise<boolean> {
    return transact(db, ["metadata"], "readwrite", op => {
      const store = op.tx.objectStore("metadata");
      op.success(store.get(id), (meta: VrmLibraryMetadata | undefined) => {
        if (!meta) { op.result(false); return; }
        change(meta); store.put(meta, id); op.result(true);
      });
    });
  }

  function putLocal(bytes: Uint8Array, input: LocalVrmModelInput): Promise<string | null> {
    return withDb<string | null>(null, async (db, webCrypto) => {
      if (bytes.byteLength > VRM_MODEL_MAX_BYTES) return null;
      const meta = projectVrmMeta(input.meta);
      if (!meta) return null;
      // Snapshot views, including views into larger or shared buffers. The
      // digest and encryption must see exactly the same plaintext.
      const plain = new Uint8Array(bytes);
      const checksum = hexLower(new Uint8Array(await webCrypto.subtle.digest("SHA-256", plain)));
      const id = `local:${checksum}`;
      const key = await webCrypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      if (!isLocalKey(key)) return null;
      const iv = webCrypto.getRandomValues(new Uint8Array(IV_BYTES));
      const cipher = new Uint8Array(await webCrypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: HEADER }, key, plain));
      const envelope = new Uint8Array(CIPHER_OFFSET + cipher.byteLength);
      envelope.set(HEADER); envelope.set(iv, HEADER.length); envelope.set(cipher, CIPHER_OFFSET);
      return transact(db, STORES, "readwrite", op => {
        const metadata = op.tx.objectStore("metadata");
        op.success(metadata.get(id), (previous: VrmLibraryMetadata | undefined) => {
          const prior = previous?.model;
          const fields = projectFields(input, prior, plain.byteLength, meta.title ?? "avatar.vrm");
          const model: VrmCatalogModelV1 = { ...fields, vrmChecksum: checksum, meta };
          const ref = parseAvatarRef(input.vrmRef ?? (prior && "vrmRef" in prior ? prior.vrmRef : undefined));
          const row: LibraryMetadataV1 = {
            model: ref ? { ...model, vrmRef: formatAvatarRef(ref.cid, ref.key) } : model,
            origin: "local", lastUsedAt: Date.now(), ...preserveFlags(previous, input),
          };
          op.tx.objectStore("models").put(envelope.buffer, id);
          metadata.put(row, id);
          op.tx.objectStore("keys").put(key, id);
          op.tx.objectStore("aliases").put(id, ["checksum", checksum]);
          op.result(id);
        });
      });
    });
  }

  function putForeign(cid: string, bytes: Uint8Array, input: ForeignVrmModelInput = {}): Promise<string | null> {
    return withDb<string | null>(null, async db => {
      const ref = parseAvatarRef(cid);
      if (!ref || bytes.byteLength > VRM_MODEL_MAX_BYTES + OVERHEAD || bytes.byteLength > budget) return null;
      const id = `cid:${ref.cid}`, envelope = new Uint8Array(bytes);
      if (!isTcav(envelope)) return null;
      return transact(db, STORES, "readwrite", op => {
        scanMetadata(op, rows => {
          const previous = rows.find(r => r.storageId === id)?.metadata;
          // Never downgrade a locally owned entry populated by another app.
          if (previous?.origin === "local") { op.result(id); return; }
          // A cache refresh is not a new catalog revision. Keep supplied
          // catalog timestamps unless the caller explicitly updates them.
          const updatedAt = isUint(previous?.model.updatedAt) ? previous.model.updatedAt : undefined;
          const fields = projectFields(input, previous?.model, envelope.byteLength - OVERHEAD, ref.cid, updatedAt);
          const checksum = isChecksum(input.vrmChecksum) ? input.vrmChecksum : previous?.model.vrmChecksum;
          if (isChecksum(checksum)) fields.vrmChecksum = checksum;
          const row: ForeignCacheMetadataV1 = { model: fields, origin: "foreign", lastUsedAt: Date.now(), ...preserveFlags(previous) };
          const rest = rows.filter(r => r.storageId !== id);
          const foreign = rest.filter(r => r.metadata.origin === "foreign").sort((a, b) => a.metadata.lastUsedAt - b.metadata.lastUsedAt);
          let total = envelope.byteLength + foreign.reduce((sum, r) => sum + storedBytes(r.metadata), 0);
          const deleted = new Set<string>();
          for (const victim of foreign) {
            if (total <= budget) break;
            deleted.add(victim.storageId); total -= storedBytes(victim.metadata);
          }
          const survivors = [...rest.filter(r => !deleted.has(r.storageId)), { storageId: id, metadata: row }];
          deleteRecords(op.tx, deleted);
          // If a replacement changes the claimed checksum, invalidate aliases
          // to the old identity as well (never redirect arbitrary old IDs).
          const aliases = op.tx.objectStore("aliases");
          const oldChecksum = previous?.model.vrmChecksum;
          cleanAliases(op, deleted, survivors, () => {
            const write = () => {
              op.tx.objectStore("models").put(envelope.buffer, id);
              op.tx.objectStore("metadata").put(row, id);
              op.tx.objectStore("keys").delete(id); // foreign envelopes never store raw/decryption keys
              if (fields.vrmChecksum) {
                const best = bestChecksum(survivors, fields.vrmChecksum);
                if (best) aliases.put(best, ["checksum", fields.vrmChecksum]);
              }
              op.result(id);
            };
            if (isChecksum(oldChecksum) && oldChecksum !== fields.vrmChecksum) {
              const oldKey = ["checksum", oldChecksum];
              op.success(aliases.get(oldKey), target => {
                if (target === id) {
                  const replacement = bestChecksum(survivors, oldChecksum);
                  if (replacement) aliases.put(replacement, oldKey); else aliases.delete(oldKey);
                }
                write();
              });
            } else write();
          });
        });
      });
    });
  }

  function get(id: string): Promise<Uint8Array | null> {
    return withDb<Uint8Array | null>(null, async (db, webCrypto) => {
      type Hit = { bytes: Uint8Array<ArrayBuffer>; metadata: VrmLibraryMetadata; key?: CryptoKey };
      const hit = await transact<Hit | null>(db, ["models", "metadata", "keys"], "readwrite", op => {
        const store = op.tx.objectStore("metadata");
        op.success(store.get(id), (metadata: VrmLibraryMetadata | undefined) => {
          if (!metadata) { op.result(null); return; }
          op.success(op.tx.objectStore("models").get(id), payload => {
            if (!(payload instanceof ArrayBuffer)) { op.result(null); return; }
            const bytes = new Uint8Array(payload);
            if (!isTcav(bytes) || storedBytes(metadata) !== bytes.byteLength) { op.result(null); return; }
            if (metadata.origin === "local") {
              op.success(op.tx.objectStore("keys").get(id), key => op.result(key ? { bytes, metadata, key } : null));
            } else if (metadata.origin === "foreign") {
              metadata.lastUsedAt = Date.now(); store.put(metadata, id);
              op.result({ bytes, metadata });
            } else op.result(null);
          });
        });
      });
      if (!hit) return null;
      if (hit.metadata.origin === "foreign") return hit.bytes;
      const key = hit.key;
      if (!isLocalKey(key)) return null;
      const plain = new Uint8Array(await webCrypto.subtle.decrypt({ name: "AES-GCM", iv: hit.bytes.subarray(HEADER.length, CIPHER_OFFSET), additionalData: HEADER }, key, hit.bytes.subarray(CIPHER_OFFSET)));
      const checksum = hexLower(new Uint8Array(await webCrypto.subtle.digest("SHA-256", plain)));
      if (checksum !== hit.metadata.model.vrmChecksum) return null;
      await update(db, id, metadata => { metadata.lastUsedAt = Date.now(); });
      return plain;
    });
  }

  const emptyUsage = (): VrmLibraryUsage => ({ localBytes: 0, foreignBytes: 0, totalBytes: 0, budgetBytes: budget, localCount: 0, foreignCount: 0 });

  return {
    putLocal, putForeign, get,
    getMeta(id) {
      return withDb<VrmLibraryMetadata | null>(null, db => transact(db, ["metadata"], "readonly", op => {
        op.success(op.tx.objectStore("metadata").get(id), metadata => op.result(metadata ?? null));
      }));
    },
    list({ origin } = {}) {
      return withDb<VrmLibraryEntry[]>([], db => transact(db, ["metadata"], "readonly", op => {
        scanMetadata(op, rows => op.result(rows.filter(r => !origin || r.metadata.origin === origin).map(r => ({ ...r.metadata, storageId: r.storageId }))));
      }));
    },
    remove(id) {
      return withDb(false, db => transact(db, STORES, "readwrite", op => {
        scanMetadata(op, rows => {
          const deleted = new Set([id]);
          deleteRecords(op.tx, deleted);
          cleanAliases(op, deleted, rows.filter(r => r.storageId !== id), () => op.result(rows.some(r => r.storageId === id)));
        });
      }));
    },
    touch(id) { return withDb(false, db => update(db, id, metadata => { metadata.lastUsedAt = Date.now(); })); },
    setPinned(id, pin) { return withDb(false, db => update(db, id, metadata => { metadata.pin = pin; })); },
    addAlias(kind, value, id) {
      return withDb(false, db => transact(db, ["metadata", "models", "aliases"], "readwrite", op => {
        const key = aliasKey(kind, value);
        if (!key) { op.result(false); return; }
        op.success(op.tx.objectStore("metadata").get(id), (metadata: VrmLibraryMetadata | undefined) => {
          if (!metadata || (kind === "checksum" && metadata.model.vrmChecksum !== value)) { op.result(false); return; }
          op.success(op.tx.objectStore("models").getKey(id), found => {
            if (found === undefined) { op.result(false); return; }
            op.tx.objectStore("aliases").put(id, key); op.result(true);
          });
        });
      }));
    },
    resolveAlias(kind, value) {
      return withDb<string | null>(null, db => transact(db, ["metadata", "models", "aliases"], "readonly", op => {
        const key = aliasKey(kind, value);
        if (!key) { op.result(null); return; }
        op.success(op.tx.objectStore("aliases").get(key), id => {
          if (typeof id !== "string") { op.result(null); return; }
          op.success(op.tx.objectStore("metadata").get(id), (metadata: VrmLibraryMetadata | undefined) => {
            if (!metadata || (kind === "checksum" && metadata.model.vrmChecksum !== value)) { op.result(null); return; }
            op.success(op.tx.objectStore("models").getKey(id), found => op.result(found === undefined ? null : id));
          });
        });
      }));
    },
    usage() {
      return withDb(emptyUsage(), db => transact(db, ["metadata"], "readonly", op => {
        scanMetadata(op, rows => {
          const usage = emptyUsage();
          for (const { metadata } of rows) {
            const bytes = storedBytes(metadata);
            if (metadata.origin === "local") { usage.localBytes += bytes; usage.localCount++; }
            else if (metadata.origin === "foreign") { usage.foreignBytes += bytes; usage.foreignCount++; }
          }
          usage.totalBytes = usage.localBytes + usage.foreignBytes;
          op.result(usage);
        });
      }));
    },
  };
}
