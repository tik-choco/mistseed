import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { formatAvatarRef, sealAvatar, unsealAvatar } from "../avatar/index.js";
import {
  openVrmLibrary, VRM_LIBRARY_DB_NAME, VRM_LIBRARY_DB_VERSION, VRM_LIBRARY_MAX_BYTES, VRM_MODEL_MAX_BYTES,
  type VrmLibrary, type VrmMetaV1,
} from "../avatar/library.js";

const meta: VrmMetaV1 = { vrmVersion: "1.0", title: "Avatar", authors: ["A"], avatarPermission: "licensed", allowRedistribution: false };
const plain = new TextEncoder().encode("example VRM bytes");
const checksumFor = async (bytes: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
let factory: IDBFactory;
let lib: VrmLibrary;

beforeEach(() => {
  factory = new IDBFactory();
  lib = openVrmLibrary({ indexedDB: factory, crypto });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function rawDb(name = VRM_LIBRARY_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, VRM_LIBRARY_DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function rawGet<T>(store: string, key: IDBValidKey, name?: string): Promise<T | undefined> {
  const db = await rawDb(name);
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(store);
      const request = tx.objectStore(store).get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function rawWrite(stores: string[], write: (tx: IDBTransaction) => void): Promise<void> {
  const db = await rawDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      write(tx);
    });
  } finally { db.close(); }
}

describe("shared VRM library storage", () => {
  it("creates exactly four out-of-line stores and supports a test database name", async () => {
    const named = openVrmLibrary({ indexedDB: factory, crypto, dbName: "test-vrm-library" });
    expect(await named.list()).toEqual([]);
    const db = await rawDb("test-vrm-library");
    try {
      expect(db.version).toBe(1);
      expect([...db.objectStoreNames]).toEqual(["aliases", "keys", "metadata", "models"]);
      const tx = db.transaction([...db.objectStoreNames]);
      for (const name of db.objectStoreNames) {
        expect(tx.objectStore(name).keyPath).toBeNull();
        expect(tx.objectStore(name).autoIncrement).toBe(false);
      }
    } finally { db.close(); }
    expect(await named.putLocal(plain, { meta })).not.toBeNull();
    expect(await lib.list()).toEqual([]);
  });

  it("stores local TCAV bytes, checksum alias and non-extractable key; reads after reopening", async () => {
    const checksum = await checksumFor(plain);
    const source = new Uint8Array(plain.length + 8);
    source.set(plain, 4);
    const id = await lib.putLocal(source.subarray(4, 4 + plain.length), { name: "file.vrm", meta, createdAt: 100, updatedAt: 200, pin: true, pending: true });
    expect(id).toBe(`local:${checksum}`);
    const stored = await rawGet<ArrayBuffer>("models", id!);
    expect(stored).toBeInstanceOf(ArrayBuffer);
    const envelope = new Uint8Array(stored!);
    expect(envelope.slice(0, 5)).toEqual(Uint8Array.of(84, 67, 65, 86, 1));
    expect(envelope.byteLength).toBe(plain.byteLength + 33);
    expect(envelope).not.toEqual(plain);
    expect(new TextDecoder().decode(envelope)).not.toContain(new TextDecoder().decode(plain));
    const key = await rawGet<CryptoKey>("keys", id!);
    expect(key?.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
    expect(key?.extractable).toBe(false);
    expect(key?.usages).toEqual(["encrypt", "decrypt"]);
    await expect(crypto.subtle.exportKey("raw", key!)).rejects.toThrow();
    // An independent consumer can read precisely the spec's format.
    expect(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: envelope.slice(5, 17), additionalData: envelope.slice(0, 5) }, key!, envelope.slice(17)))).toEqual(plain);
    expect(await rawGet("aliases", ["checksum", checksum])).toBe(id);
    expect(await rawGet("metadata", id!)).toEqual({
      model: { v: 1, name: "file.vrm", vrmChecksum: checksum, size: plain.byteLength, createdAt: 100, updatedAt: 200, meta },
      origin: "local", lastUsedAt: expect.any(Number), pin: true, pending: true,
    });
    const reopened = openVrmLibrary({ indexedDB: factory, crypto });
    expect(await reopened.get(id!)).toEqual(plain);
    expect(await reopened.resolveAlias("checksum", checksum)).toBe(id);
    expect(await reopened.usage()).toEqual({ localBytes: envelope.byteLength, foreignBytes: 0, totalBytes: envelope.byteLength, localCount: 1, foreignCount: 0, budgetBytes: VRM_LIBRARY_MAX_BYTES });
  });

  it("deduplicates local checksums, reencrypts with a fresh IV, and preserves flags unless changed", async () => {
    const id = (await lib.putLocal(plain, { meta, pin: true, pending: true, createdAt: 10 }))!;
    const first = new Uint8Array((await rawGet<ArrayBuffer>("models", id))!);
    expect(await lib.setPinned(id, false)).toBe(true);
    expect(await lib.putLocal(plain, { meta, name: "renamed" })).toBe(id);
    const second = new Uint8Array((await rawGet<ArrayBuffer>("models", id))!);
    expect(first.slice(5, 17)).not.toEqual(second.slice(5, 17));
    expect(await lib.get(id)).toEqual(plain);
    expect(await lib.getMeta(id)).toMatchObject({ pin: false, pending: true, model: { name: "renamed", createdAt: 10 } });
    expect(await lib.putLocal(plain, { meta, pending: false })).toBe(id);
    expect(await lib.getMeta(id)).toMatchObject({ pin: false, pending: false });
    expect(await lib.list({ origin: "local" })).toHaveLength(1);
  });

  it("keeps a locally supplied publication ref only in local metadata", async () => {
    const sealed = await sealAvatar(plain);
    const ref = formatAvatarRef("published", sealed.key);
    const id = (await lib.putLocal(plain, { meta, vrmRef: ref, pending: false }))!;
    expect(await lib.getMeta(id)).toMatchObject({ model: { vrmRef: ref }, origin: "local", pending: false });
    expect(await lib.get(id)).toEqual(plain);
  });

  it("stores a foreign TCAV byte-identically with no decrypt key or foreign vrmRef", async () => {
    const sealed = await sealAvatar(plain);
    const checksum = await checksumFor(plain);
    const id = await lib.putForeign(formatAvatarRef("remote", sealed.key), sealed.bytes, {
      v: 1, name: "Remote", size: plain.length, meta, vrmChecksum: checksum, vrmRef: formatAvatarRef("remote", sealed.key), createdAt: 50, updatedAt: 80,
    });
    expect(id).toBe("cid:remote");
    expect(await rawGet<ArrayBuffer>("models", id!)).toEqual(new Uint8Array(sealed.bytes).buffer);
    expect(await rawGet("keys", id!)).toBeUndefined();
    expect(await rawGet("metadata", id!)).toEqual({
      model: { v: 1, name: "Remote", size: plain.length, vrmChecksum: checksum, meta, createdAt: 50, updatedAt: 80 },
      origin: "foreign", lastUsedAt: expect.any(Number),
    });
    expect(await lib.get(id!)).toEqual(sealed.bytes);
    expect(await unsealAvatar((await lib.get(id!))!, sealed.key)).toEqual(plain);
    expect(await lib.resolveAlias("checksum", checksum)).toBe(id);
    expect(await lib.list({ origin: "foreign" })).toEqual([{ ...(await lib.getMeta(id!)), storageId: id }]);
    expect(await lib.list({ origin: "local" })).toEqual([]);
  });

  it("allows an opaque envelope without metadata and enriches it later without inventing fields", async () => {
    const sealed = await sealAvatar(plain);
    const id = (await lib.putForeign("opaque", sealed.bytes))!;
    expect(id).toBe("cid:opaque");
    expect(await lib.get(id)).toEqual(sealed.bytes);
    const first = (await lib.getMeta(id))!;
    expect(first.model).toEqual({ v: 1, name: "opaque", size: plain.length, createdAt: expect.any(Number), updatedAt: expect.any(Number) });
    const checksum = await checksumFor(plain);
    expect(await lib.putForeign("opaque", sealed.bytes, { meta, vrmChecksum: checksum, name: "identified", updatedAt: 123 })).toBe(id);
    expect(await lib.getMeta(id)).toMatchObject({ model: { name: "identified", meta, vrmChecksum: checksum, createdAt: first.model.createdAt, updatedAt: 123 } });
    expect(await lib.putForeign("opaque", sealed.bytes)).toBe(id);
    expect(await lib.getMeta(id)).toMatchObject({ model: { name: "identified", meta, vrmChecksum: checksum, updatedAt: 123 } });
    expect(await lib.resolveAlias("checksum", checksum)).toBe(id);
  });

  it("rejects plaintext, malformed TCAV and oversized input rather than storing it", async () => {
    const sealed = await sealAvatar(plain), wrongVersion = sealed.bytes.slice();
    wrongVersion[4] = 2;
    for (const bytes of [plain, wrongVersion, sealed.bytes.slice(0, 32), new Uint8Array(VRM_MODEL_MAX_BYTES + 34)]) {
      expect(await lib.putForeign("bad", bytes)).toBeNull();
    }
    expect(await lib.putLocal(new Uint8Array(VRM_MODEL_MAX_BYTES + 1), { meta })).toBeNull();
    expect(await lib.list()).toEqual([]);
    expect(await rawGet("models", "cid:bad")).toBeUndefined();
  });

  it("retains but cannot read corrupted local ciphertext or lost keys, without refreshing LRU", async () => {
    const id = (await lib.putLocal(plain, { meta }))!;
    const original = (await lib.getMeta(id))!.lastUsedAt;
    const stored = (await rawGet<ArrayBuffer>("models", id))!;
    new Uint8Array(stored)[stored.byteLength - 1] ^= 1;
    await rawWrite(["models"], tx => { tx.objectStore("models").put(stored, id); });
    vi.spyOn(Date, "now").mockReturnValue(original + 100);
    expect(await lib.get(id)).toBeNull();
    expect((await lib.getMeta(id))?.lastUsedAt).toBe(original);
    expect(await rawGet("models", id)).toEqual(stored);
    await lib.putLocal(plain, { meta });
    await rawWrite(["keys"], tx => { tx.objectStore("keys").delete(id); });
    expect(await lib.get(id)).toBeNull();
  });

  it("lists, reports usage and updates metadata without cloning model payloads", async () => {
    const id = (await lib.putLocal(plain, { meta }))!;
    const sealed = await sealAvatar(plain);
    expect(await lib.putForeign("a", sealed.bytes)).toBe("cid:a");
    const reads = [vi.spyOn(IDBObjectStore.prototype, "get"), vi.spyOn(IDBObjectStore.prototype, "getAll"), vi.spyOn(IDBObjectStore.prototype, "openCursor")];
    expect(await lib.getMeta(id)).toMatchObject({ origin: "local" });
    expect(await lib.list()).toHaveLength(2);
    expect(await lib.usage()).toMatchObject({ localCount: 1, foreignCount: 1 });
    expect(await lib.touch(id)).toBe(true);
    expect(await lib.setPinned(id, true)).toBe(true);
    expect(await lib.putForeign("a", sealed.bytes)).toBe("cid:a");
    for (const read of reads) expect(read.mock.contexts.map(store => (store as IDBObjectStore).name)).not.toContain("models");
  });
});

describe("aliases and LRU", () => {
  it("uses exact checksum, record and CID alias keys and removes dangling aliases", async () => {
    const id = (await lib.putLocal(plain, { meta }))!, sum = await checksumFor(plain);
    expect(await lib.addAlias("record", ["tc-vrm-viewer", "old-id"], id)).toBe(true);
    expect(await lib.addAlias("record", ["other-app", "old-id"], id)).toBe(true);
    expect(await lib.addAlias("cid", "old-cid", id)).toBe(true);
    expect(await rawGet("aliases", ["record", "tc-vrm-viewer", "old-id"])).toBe(id);
    expect(await rawGet("aliases", ["cid", "old-cid"])).toBe(id);
    expect(await lib.resolveAlias("record", ["tc-vrm-viewer", "old-id"])).toBe(id);
    expect(await lib.resolveAlias("cid", "old-cid")).toBe(id);
    expect(await lib.addAlias("checksum", "a".repeat(64), id)).toBe(false);
    expect(await lib.addAlias("record", "old-id", id)).toBe(false);
    expect(await lib.addAlias("cid", "missing", "cid:missing")).toBe(false);
    expect(await lib.remove(id)).toBe(true);
    expect(await lib.remove(id)).toBe(false);
    expect(await lib.resolveAlias("checksum", sum)).toBeNull();
    expect(await lib.resolveAlias("record", ["tc-vrm-viewer", "old-id"])).toBeNull();
    expect(await lib.resolveAlias("record", ["other-app", "old-id"])).toBeNull();
    expect(await lib.resolveAlias("cid", "old-cid")).toBeNull();
    for (const store of ["models", "keys", "metadata"]) expect(await rawGet(store, id)).toBeUndefined();
    expect(await rawGet("aliases", ["checksum", sum])).toBeUndefined();
  });

  it("keeps distinct foreign CIDs for a checksum, preferring a local import for its alias", async () => {
    const a = await sealAvatar(plain), b = await sealAvatar(plain), checksum = await checksumFor(plain);
    await lib.putForeign("a", a.bytes, { vrmChecksum: checksum, meta });
    await lib.putForeign("b", b.bytes, { vrmChecksum: checksum, meta });
    const local = (await lib.putLocal(plain, { meta }))!;
    expect(await lib.resolveAlias("checksum", checksum)).toBe(local);
    expect(await lib.get("cid:a")).toEqual(a.bytes);
    expect(await lib.get("cid:b")).toEqual(b.bytes);
    expect(await lib.remove(local)).toBe(true);
    const other = (await lib.resolveAlias("checksum", checksum))!;
    expect(["cid:a", "cid:b"]).toContain(other);
    expect(await lib.remove(other)).toBe(true);
    expect(await lib.resolveAlias("checksum", checksum)).toBe(other === "cid:a" ? "cid:b" : "cid:a");
  });

  it("evicts least-recently-used foreign entries only, even if foreign pin preference is set", async () => {
    const sealed = await sealAvatar(plain);
    const budgetBytes = 2 * sealed.bytes.length;
    lib = openVrmLibrary({ indexedDB: factory, crypto, budgetBytes });
    const now = vi.spyOn(Date, "now").mockReturnValue(1);
    const local = (await lib.putLocal(new Uint8Array(500), { meta, pin: false, pending: false }))!;
    expect(await lib.putForeign("a", sealed.bytes)).toBe("cid:a");
    now.mockReturnValue(2);
    await lib.putForeign("b", sealed.bytes);
    await lib.addAlias("cid", "old-b", "cid:b");
    await lib.setPinned("cid:b", true);
    now.mockReturnValue(3);
    expect(await lib.get("cid:a")).toEqual(sealed.bytes);
    expect(await lib.getMeta("cid:a")).toMatchObject({ lastUsedAt: 3 });
    now.mockReturnValue(4);
    await lib.putForeign("c", sealed.bytes);
    expect(await lib.getMeta("cid:b")).toBeNull();
    expect(await lib.resolveAlias("cid", "old-b")).toBeNull();
    expect(await rawGet("models", "cid:b")).toBeUndefined();
    expect(await lib.get(local)).toEqual(new Uint8Array(500));
    expect(await lib.usage()).toEqual({ budgetBytes, localBytes: 533, foreignBytes: budgetBytes, totalBytes: 533 + budgetBytes, localCount: 1, foreignCount: 2 });
    now.mockReturnValue(5);
    expect(await lib.touch("cid:a")).toBe(true);
    now.mockReturnValue(6);
    await lib.putForeign("d", sealed.bytes);
    expect((await lib.list({ origin: "foreign" })).map(row => row.storageId)).toEqual(["cid:a", "cid:d"]);
  });

  it("does not evict existing models for an oversized foreign entry and accounts replacements once", async () => {
    const sealed = await sealAvatar(plain), large = await sealAvatar(new Uint8Array(200));
    lib = openVrmLibrary({ indexedDB: factory, crypto, budgetBytes: sealed.bytes.length });
    expect(await lib.putForeign("existing", sealed.bytes)).toBe("cid:existing");
    expect(await lib.putForeign("large", large.bytes)).toBeNull();
    expect(await lib.putForeign("existing", large.bytes)).toBeNull();
    expect(await lib.putForeign("existing", sealed.bytes)).toBe("cid:existing");
    expect(await lib.get("cid:existing")).toEqual(sealed.bytes);
    expect(await lib.usage()).toMatchObject({ foreignBytes: sealed.bytes.length, foreignCount: 1 });
  });

  it("serializes writes and eviction across independent library handles", async () => {
    const a = await sealAvatar(plain), b = await sealAvatar(plain);
    const options = { indexedDB: factory, crypto, budgetBytes: a.bytes.length };
    const first = openVrmLibrary(options), second = openVrmLibrary(options);
    expect(await Promise.all([first.putForeign("a", a.bytes), second.putForeign("b", b.bytes)])).toEqual(["cid:a", "cid:b"]);
    const entries = await first.list();
    expect(entries).toHaveLength(1);
    expect(await second.usage()).toMatchObject({ foreignBytes: a.bytes.length, foreignCount: 1 });
    const survivor = entries[0].storageId;
    expect(await second.get(survivor)).toEqual(survivor === "cid:a" ? a.bytes : b.bytes);
    const ids = await Promise.all([first.putLocal(plain, { meta }), second.putLocal(plain, { meta })]);
    expect(ids[0]).not.toBeNull();
    expect(ids[0]).toBe(ids[1]);
    expect(await first.get(ids[0]!)).toEqual(plain);
    expect(await second.usage()).toMatchObject({ localCount: 1, foreignCount: 1 });
  });

  it("never replaces locally owned CID-addressed entries from another app with foreign ones", async () => {
    const id = (await lib.putLocal(plain, { meta, pending: false, pin: true }))!;
    const metadata = (await lib.getMeta(id))!, stored = (await rawGet<ArrayBuffer>("models", id))!, key = (await rawGet<CryptoKey>("keys", id))!;
    const owned = "cid:owned";
    await rawWrite(["models", "metadata", "keys"], tx => {
      tx.objectStore("models").put(stored, owned);
      tx.objectStore("metadata").put(metadata, owned);
      tx.objectStore("keys").put(key, owned);
    });
    expect(await lib.putForeign("owned", (await sealAvatar(plain)).bytes)).toBe(owned);
    expect(await lib.getMeta(owned)).toMatchObject({ origin: "local", pin: true, pending: false });
    expect(await lib.get(owned)).toEqual(plain);
    expect(await rawGet("models", owned)).toEqual(stored);
  });
});

describe("failure degradation", () => {
  async function expectUnavailable(library: VrmLibrary) {
    expect(await library.putLocal(plain, { meta })).toBeNull();
    expect(await library.putForeign("a", (await sealAvatar(plain)).bytes)).toBeNull();
    expect(await library.get("local:missing")).toBeNull();
    expect(await library.getMeta("cid:a")).toBeNull();
    expect(await library.list()).toEqual([]);
    expect(await library.remove("cid:a")).toBe(false);
    expect(await library.touch("cid:a")).toBe(false);
    expect(await library.setPinned("cid:a", true)).toBe(false);
    expect(await library.addAlias("cid", "a", "cid:a")).toBe(false);
    expect(await library.resolveAlias("cid", "a")).toBeNull();
    expect(await library.usage()).toMatchObject({ localBytes: 0, foreignBytes: 0, totalBytes: 0, localCount: 0, foreignCount: 0 });
  }

  it("all methods degrade when indexedDB is missing or disabled", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expectUnavailable(openVrmLibrary());
    await expectUnavailable(openVrmLibrary({ indexedDB: null, crypto }));
  });

  it("all methods degrade when crypto.subtle is missing", async () => {
    await expectUnavailable(openVrmLibrary({ indexedDB: factory, crypto: null }));
    await expectUnavailable(openVrmLibrary({ indexedDB: factory, crypto: {} as Crypto }));
    expect(await factory.databases()).toEqual([]);
  });

  it("all methods degrade when IndexedDB.open throws", async () => {
    vi.spyOn(factory, "open").mockImplementation(() => { throw new Error("storage blocked"); });
    await expectUnavailable(lib);
  });

  it("does not write anything if key generation fails", async () => {
    vi.spyOn(crypto.subtle, "generateKey").mockRejectedValue(new Error("unavailable"));
    expect(await lib.putLocal(plain, { meta })).toBeNull();
    expect(await lib.list()).toEqual([]);
    const id = `local:${await checksumFor(plain)}`;
    for (const store of ["metadata", "models", "keys"]) expect(await rawGet(store, id)).toBeUndefined();
  });

  it("rolls local payload, metadata, key and alias back on a late transaction abort", async () => {
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key);
      if (this.name === "aliases") request.onsuccess = () => this.transaction.abort();
      return request;
    });
    expect(await lib.putLocal(plain, { meta })).toBeNull();
    const sum = await checksumFor(plain), id = `local:${sum}`;
    for (const store of ["models", "metadata", "keys"]) expect(await rawGet(store, id)).toBeUndefined();
    expect(await rawGet("aliases", ["checksum", sum])).toBeUndefined();
  });

  it("rolls eviction and alias deletion back if the replacement aborts", async () => {
    const sealed = await sealAvatar(plain);
    lib = openVrmLibrary({ indexedDB: factory, crypto, budgetBytes: sealed.bytes.length });
    expect(await lib.putForeign("old", sealed.bytes)).toBe("cid:old");
    expect(await lib.addAlias("cid", "legacy", "cid:old")).toBe(true);
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key);
      if (this.name === "metadata" && key === "cid:new") request.onsuccess = () => this.transaction.abort();
      return request;
    });
    expect(await lib.putForeign("new", sealed.bytes)).toBeNull();
    spy.mockRestore();
    expect(await lib.get("cid:old")).toEqual(sealed.bytes);
    expect(await lib.get("cid:new")).toBeNull();
    expect(await lib.resolveAlias("cid", "legacy")).toBe("cid:old");
    expect(await lib.usage()).toMatchObject({ foreignBytes: sealed.bytes.length, foreignCount: 1 });
  });
});
