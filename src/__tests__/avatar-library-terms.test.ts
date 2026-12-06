import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { formatAvatarRef, sealAvatar } from "../avatar/index.js";
import { openVrmLibrary, VRM_LIBRARY_DB_NAME, type VrmLibrary, type VrmMetaV1 } from "../avatar/library.js";

const meta: VrmMetaV1 = { vrmVersion: "1.0", title: "Bought", authors: ["A"], avatarPermission: "licensed", allowRedistribution: false };
const plain = new TextEncoder().encode("example VRM bytes");
let factory: IDBFactory;
let lib: VrmLibrary;

beforeEach(() => {
  factory = new IDBFactory();
  lib = openVrmLibrary({ indexedDB: factory, crypto });
});

async function rawPut(store: string, key: IDBValidKey, value: unknown): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(VRM_LIBRARY_DB_NAME, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

describe("optional source, terms, credit and fallback avatar", () => {
  it("round-trips the optional fields on a local record and keeps them when later writes omit them", async () => {
    const fallbackRef = formatAvatarRef("fallback", (await sealAvatar(plain)).key);
    const id = (await lib.putLocal(plain, {
      meta,
      source: { name: "Shop", url: "https://example.org/item/1" },
      terms: { selfUse: true, redistribution: false, note: "Personal licence" },
      credit: { text: "Model by A", url: "https://example.org/a" },
      fallbackAvatar: { ref: fallbackRef, name: "Free avatar", licenseName: "CC0" },
    }))!;
    const expected = {
      source: { name: "Shop", url: "https://example.org/item/1" },
      terms: { selfUse: true, redistribution: false, note: "Personal licence" },
      credit: { text: "Model by A", url: "https://example.org/a" },
      fallbackAvatar: { ref: fallbackRef, name: "Free avatar", licenseName: "CC0" },
    };
    expect(await lib.getMeta(id)).toMatchObject({ model: expected });
    expect(await lib.putLocal(plain, { meta, name: "renamed" })).toBe(id);
    expect(await lib.getMeta(id)).toMatchObject({ model: { name: "renamed", ...expected } });
  });

  it("drops malformed optional fields instead of storing them", async () => {
    const id = (await lib.putLocal(plain, {
      meta,
      source: { name: "  ", url: "javascript:alert(1)" },
      terms: { selfUse: "yes", redistribution: 1, url: "ftp://x" } as never,
      credit: { text: "" },
      fallbackAvatar: { ref: "not a ref!" },
    } as never))!;
    const model = (await lib.getMeta(id))!.model;
    for (const key of ["source", "terms", "credit", "fallbackAvatar"]) expect(model).not.toHaveProperty(key);
  });

  it("stores the fields on a foreign record and still does not store a foreign vrmRef", async () => {
    const sealed = await sealAvatar(plain);
    const id = await lib.putForeign("remote", sealed.bytes, {
      meta, vrmRef: formatAvatarRef("remote", sealed.key), credit: { text: "By A" }, fallbackAvatar: { ref: "free" },
    });
    const model = (await lib.getMeta(id!))!.model;
    expect(model).toMatchObject({ credit: { text: "By A" }, fallbackAvatar: { ref: "free" } });
    expect(model).not.toHaveProperty("vrmRef");
  });

  it("reads and rewrites a record stored before these fields existed", async () => {
    const id = (await lib.putLocal(plain, { meta }))!;
    const old = (await lib.getMeta(id))!;
    for (const key of ["source", "terms", "credit", "fallbackAvatar"]) expect(old.model).not.toHaveProperty(key);
    // A record exactly as an earlier version wrote it.
    await rawPut("metadata", id, { model: { v: 1, name: "old", vrmChecksum: old.model.vrmChecksum, size: plain.byteLength, createdAt: 1, updatedAt: 2, meta }, origin: "local", lastUsedAt: 3 });
    expect(await lib.getMeta(id)).toEqual({ model: { v: 1, name: "old", vrmChecksum: old.model.vrmChecksum, size: plain.byteLength, createdAt: 1, updatedAt: 2, meta }, origin: "local", lastUsedAt: 3 });
    expect((await lib.list()).map(e => e.storageId)).toEqual([id]);
    expect(await lib.get(id)).toEqual(plain);
    expect(await lib.putLocal(plain, { meta, terms: { selfUse: true } })).toBe(id);
    expect(await lib.getMeta(id)).toMatchObject({ model: { name: "old", terms: { selfUse: true } } });
  });
});
