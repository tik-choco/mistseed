import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueGrant } from "../auth/index.js";
import { createDidIdentity, DEFAULT_LEGACY_KEYS, ensureSharedDidIdentity, ensureSharedDidSigner, getStoredDidIdentity, nodeStorageBackend, pairWithDevice, pairWithMistl, pairingError, requestGrants, SHARED_IDENTITY_CID_KEY, signStringWithDidIdentity, verifyStringWithDid } from "../identity.js";
import { ensureNode, networkEnabled } from "../node.js";
import { localFileCid } from "../local-blocks.js";
import { createSharedMistaiNode } from "../mistai-node.js";
import { storage_add, storage_get, storage_kv_get, storage_kv_set } from "@tik-choco/mistlib-web";
import { memoryStorage } from "./fixtures.js";

vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: vi.fn(), storage_get: vi.fn(), storage_kv_get: vi.fn(), storage_kv_set: vi.fn() }));
vi.mock("../identity/pairing.js", async importOriginal => ({
  ...await importOriginal<typeof import("../identity/pairing.js")>(), requestGrants: vi.fn(),
}));

const app = "example", mirrorKey = "example-did-identity-v1", cidKey = "tc-shared-did-identity-cid-v1";
const encoder = new TextEncoder(), decoder = new TextDecoder();
function memoryBackend() {
  const records = new Map<string, Uint8Array>();
  return {
    records,
    store: vi.fn(async (bytes: Uint8Array) => {
      const cid = `cid-${records.size}`;
      records.set(cid, bytes.slice()); return cid;
    }),
    retrieve: vi.fn(async (cid: string) => records.get(cid)?.slice()),
  };
}

beforeEach(() => { vi.resetAllMocks(); vi.mocked(networkEnabled).mockReturnValue(true); vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("shared DID identity", () => {
  it("creates a shared record and mirror, reads the same key on later loads", async () => {
    const storage = memoryStorage(), backend = memoryBackend();
    expect(SHARED_IDENTITY_CID_KEY).toBe(cidKey);
    const identity = await ensureSharedDidIdentity({ app, backend, storage });
    expect(getStoredDidIdentity({ app, storage })).toEqual(identity);
    expect(JSON.parse(storage.getItem(mirrorKey)!)).toEqual(identity);
    expect(JSON.parse(decoder.decode(backend.records.get(storage.getItem(cidKey)!)!))).toEqual(identity);
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    expect(await ensureSharedDidIdentity({ app: "another-app", backend, storage })).toEqual(identity);
    expect(getStoredDidIdentity({ app: "another-app", storage })).toEqual(identity);
    expect(backend.store).toHaveBeenCalledOnce();
    const sig = await signStringWithDidIdentity(identity, "stable identity");
    expect(await verifyStringWithDid(identity.did, "stable identity", sig)).toBe(true);
  });

  it("prefers the shared CID over a conflicting local mirror", async () => {
    const storage = memoryStorage(), backend = memoryBackend();
    const identity = await createDidIdentity(), local = await createDidIdentity();
    const cid = await backend.store(encoder.encode(JSON.stringify(identity))); backend.store.mockClear();
    storage.setItem(cidKey, ` ${cid} `); storage.setItem(mirrorKey, JSON.stringify(local));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    expect(backend.retrieve).toHaveBeenCalledWith(cid);
    expect(getStoredDidIdentity({ app, storage })).toEqual(identity); expect(backend.store).not.toHaveBeenCalled();
  });

  it("migrates the exact legacy keys, checking the calling app's mirror first", async () => {
    expect(DEFAULT_LEGACY_KEYS).toEqual(["tc-linkai-did-identity-v1", "tc-storage-did-identity-v1", "tc-chat-did-identity-v1", "tc-vrm-viewer-did-identity-v1", "tc-news-did-identity-v1", "tc-vrsns2-did-identity-v1", "tc-town-did-identity-v1", "tc-lingo-did-identity-v1"]);
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity();
    storage.setItem("tc-chat-did-identity-v1", JSON.stringify(identity));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    expect(getStoredDidIdentity({ app, storage })).toEqual(identity);
    expect(storage.getItem(cidKey)).toBe("cid-0");
    expect(JSON.parse(decoder.decode(backend.records.get("cid-0")!))).toEqual(identity);
    const own = await createDidIdentity(); storage.setItem(mirrorKey, JSON.stringify(own));
    expect(await ensureSharedDidIdentity({ app, storage })).toEqual(own);
    expect(storage.getItem("tc-chat-did-identity-v1")).toBe(JSON.stringify(identity));
  });

  it("migrates town and lingo mirrors without changing existing key precedence", async () => {
    const existing = await createDidIdentity(), town = await createDidIdentity(), lingo = await createDidIdentity();
    for (const [key, identity] of [["tc-town-did-identity-v1", town], ["tc-lingo-did-identity-v1", lingo]] as const) {
      const storage = memoryStorage();
      storage.setItem(key, JSON.stringify(identity));
      expect(await ensureSharedDidIdentity({ app, storage })).toEqual(identity);
    }
    const storage = memoryStorage();
    storage.setItem("tc-town-did-identity-v1", JSON.stringify(town));
    storage.setItem("tc-lingo-did-identity-v1", JSON.stringify(lingo));
    storage.setItem("tc-vrsns2-did-identity-v1", JSON.stringify(existing));
    expect(await ensureSharedDidIdentity({ app, storage })).toEqual(existing);
    expect(await ensureSharedDidIdentity({ app: "another-app", storage })).toEqual(existing);
    storage.removeItem("tc-vrsns2-did-identity-v1");
    expect(await ensureSharedDidIdentity({ app: "third-app", storage })).toEqual(town);
  });

  it("honors custom legacy keys and keeps a stable mirror without a backend", async () => {
    const storage = memoryStorage(); const identity = await createDidIdentity(), other = await createDidIdentity();
    storage.setItem("tc-linkai-did-identity-v1", JSON.stringify(other)); storage.setItem("custom-legacy", JSON.stringify(identity));
    expect(await ensureSharedDidIdentity({ app, storage, legacyKeys: ["custom-legacy"] })).toEqual(identity);
    expect(await ensureSharedDidIdentity({ app, storage, legacyKeys: [] })).toEqual(identity);
    expect(storage.getItem(cidKey)).toBeNull();
  });

  it("falls back to the mirror when the shared record is missing, invalid or unreachable", async () => {
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity();
    storage.setItem(mirrorKey, JSON.stringify(identity)); storage.setItem(cidKey, "missing");
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    backend.records.set("malformed", encoder.encode("{")); storage.setItem(cidKey, "malformed");
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    backend.retrieve.mockRejectedValue(new Error("blocked"));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
  });

  it("never overwrites a record that it cannot read, nor makes a new DID for it", async () => {
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity(), records = JSON.stringify(identity);
    const cid = await backend.store(encoder.encode(records)); backend.store.mockClear();
    storage.setItem(cidKey, cid);
    backend.retrieve.mockRejectedValueOnce(new Error("blocked"));
    await expect(ensureSharedDidIdentity({ app, backend, storage })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    await expect(ensureSharedDidIdentity({ app, storage })).rejects.toMatchObject({ code: "KEY_MISSING" });
    const own = await createDidIdentity(); storage.setItem(mirrorKey, JSON.stringify(own));
    backend.retrieve.mockRejectedValueOnce(new Error("blocked"));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(own);
    expect(backend.store).not.toHaveBeenCalled(); expect(storage.getItem(cidKey)).toBe(cid);
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
  });

  it("makes a new DID for a lost record only when that is allowed", async () => {
    const storage = memoryStorage(), backend = memoryBackend(); storage.setItem(cidKey, "lost");
    await expect(ensureSharedDidIdentity({ app, backend, storage })).rejects.toMatchObject({ code: "KEY_MISSING" });
    expect(storage.getItem(mirrorKey)).toBeNull();
    const { did } = await ensureSharedDidIdentity({ app, backend, storage, allowReplacement: true });
    expect((await ensureSharedDidIdentity({ app: "another-app", backend, storage })).did).toBe(did);
  });

  it("keeps a missing date recognizable, and a present date, DID and key unchanged, in every copy", async () => {
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity(), { createdAt: _, ...noDate } = identity;
    storage.setItem("tc-chat-did-identity-v1", JSON.stringify(noDate));
    await ensureSharedDidIdentity({ app, backend, storage });
    await ensureSharedDidIdentity({ app: "another-app", backend, storage });
    const copies = [mirrorKey, "another-app-did-identity-v1"].map(key => JSON.parse(storage.getItem(key)!));
    copies.push(JSON.parse(decoder.decode(backend.records.get(storage.getItem(cidKey)!)!)));
    for (const copy of copies) expect(copy).toEqual({ ...identity, createdAt: "1970-01-01T00:00:00.000Z" });
  });

  it("preserves a migrated identity when backend writes fail", async () => {
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity();
    storage.setItem("tc-news-did-identity-v1", JSON.stringify(identity)); backend.store.mockRejectedValue(new Error("blocked"));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    expect(getStoredDidIdentity({ app, storage })).toEqual(identity); expect(storage.getItem(cidKey)).toBeNull();
  });

  it("makes no new DID on throwing storage reads and writes, unless that is allowed", async () => {
    const storage = { getItem: vi.fn(() => { throw new Error("blocked"); }), setItem: vi.fn(() => { throw new Error("blocked"); }) };
    const backend = memoryBackend();
    expect(getStoredDidIdentity({ app, storage })).toBeUndefined();
    await expect(ensureSharedDidIdentity({ app, backend, storage })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(backend.store).not.toHaveBeenCalled();
    expect((await ensureSharedDidIdentity({ app, backend, storage, allowReplacement: true })).did).toMatch(/^did:key:z/);
  });
});

function deleteBinding(factory: IDBFactory, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open("tc-shared-did-keys", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction("bindings", "readwrite");
      tx.objectStore("bindings").delete(key);
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  });
}

describe("node storage backend", () => {
  const kvPointer = "kv:tc-shared-did-identity-v1";
  function memoryKv() {
    const kv = new Map<string, Uint8Array>();
    vi.mocked(storage_kv_set).mockImplementation(async (key, bytes) => { kv.set(key, bytes); });
    vi.mocked(storage_kv_get).mockImplementation(async key => kv.get(key));
    return kv;
  }
  /** The manifest that mistlib writes for a file of one chunk. */
  function manifest(name: string, size: number, chunk: string) {
    const length = size < 24 ? [size] : size < 256 ? [0x18, size] : [0x19, size >> 8, size & 255];
    return new Uint8Array([0xa3, ...encoder.encode(`dname${String.fromCharCode(0x60 + name.length)}${name}dsize`), ...length,
      ...encoder.encode("fchunks"), 0x81, 0x78, chunk.length, ...encoder.encode(chunk)]);
  }
  /** The blocks mistlib wrote for `bytes`, as files of the origin, and its key-value entries. `fresh` names the files stored just now, `absent` the folders that are not there. */
  function memoryBlocks(bytes: Uint8Array, root = `bafyrei${"b".repeat(52)}`) {
    const chunk = `bafkrei${"a".repeat(52)}`, fresh = new Set<string>(), absent = new Set<string>();
    const files = new Map([[chunk, bytes], [root, manifest("tc-shared", bytes.length, chunk)]]), meta = new Map<string, Uint8Array>();
    const missing = () => new DOMException("missing", "NotFoundError");
    const directory = (files: Map<string, Uint8Array>) => ({
      keys: async function* () { yield* [...files.keys()]; },
      getFileHandle: async (name: string) => {
        const content = files.get(name);
        if (!content) throw missing();
        return { getFile: async () => new File([content as Uint8Array<ArrayBuffer>], name, { lastModified: fresh.has(name) ? Date.now() : 1 }) };
      },
      removeEntry: vi.fn(async (name: string) => { if (!files.delete(name)) throw missing(); }),
    });
    const blocks = directory(files), entries = directory(meta);
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => ({
      getDirectoryHandle: async (name: string) => { if (absent.has(name)) throw missing(); return name === "mistlib-meta" ? entries : blocks; },
    }) } });
    return { files, meta, fresh, absent, root, chunk, removeEntry: blocks.removeEntry };
  }
  const neverShared = () => { expect(storage_add).not.toHaveBeenCalled(); expect(storage_get).not.toHaveBeenCalled(); };

  it("keeps the record in the key-value store", async () => {
    const kv = memoryKv(), identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(identity);
    expect(await ensureSharedDidIdentity({ app: "another-app", backend: await nodeStorageBackend() })).toEqual(identity);
    neverShared();
  });

  it("moves a record that an earlier version stored as blocks, and deletes them", async () => {
    const kv = memoryKv(), old = await createDidIdentity(), { files, root } = memoryBlocks(encoder.encode(JSON.stringify(old)));
    localStorage.setItem(cidKey, root);
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
    expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(kv.size).toBe(1); expect(files.size).toBe(0);
    expect(await ensureSharedDidIdentity({ app: "another-app", backend: await nodeStorageBackend() })).toEqual(old);
    neverShared();
  });

  it("keeps the blocks when the copy cannot be read back", async () => {
    const old = await createDidIdentity(), { files, root } = memoryBlocks(encoder.encode(JSON.stringify(old)));
    localStorage.setItem(cidKey, root);
    vi.mocked(storage_kv_set).mockResolvedValue(undefined); vi.mocked(storage_kv_get).mockResolvedValue(undefined);
    expect(decoder.decode(await (await nodeStorageBackend())!.retrieve(root))).toBe(JSON.stringify(old));
    expect(files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(root);
  });

  const oldCids = () => localStorage.getItem("tc-shared-did-identity-old-cids-v1");
  const locked = async () => { throw new DOMException("locked", "NoModificationAllowedError"); };

  it.each(["chunk", "manifest"])("deletes the blocks on a later start when deleting the %s failed", async part => {
    const kv = memoryKv(), old = await createDidIdentity(), { files, root, chunk, removeEntry } = memoryBlocks(encoder.encode(JSON.stringify(old)));
    const remove = removeEntry.getMockImplementation()!;
    localStorage.setItem(cidKey, root);
    removeEntry.mockImplementation(async name => name === (part === "chunk" ? chunk : root) ? locked() : remove(name));
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
    expect(files.size).toBe(part === "chunk" ? 2 : 1); expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(oldCids()).toBe(root);
    // Not while the record cannot be read.
    removeEntry.mockImplementation(remove); vi.mocked(storage_kv_get).mockRejectedValue(new Error("get blocked"));
    await nodeStorageBackend();
    expect(files.has(root)).toBe(true); expect(oldCids()).toBe(root);
    vi.mocked(storage_kv_get).mockImplementation(async key => kv.get(key));
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
    expect(files.size).toBe(0); expect(oldCids()).toBe(""); expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    neverShared();
  });

  it.each(["before the pointer", "after the chunk", "after both blocks", "after the pointer"])("finishes a move that was cut off %s", async at => {
    const kv = memoryKv(), old = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(old)), { files, root, chunk } = memoryBlocks(bytes);
    kv.set("tc-shared-did-identity-v1", bytes); localStorage.setItem(cidKey, root);
    if (at.startsWith("after the chunk") || at === "after both blocks") files.delete(chunk);
    if (at === "after both blocks") files.delete(root);
    if (at === "after the pointer") { localStorage.setItem("tc-shared-did-identity-old-cids-v1", root); localStorage.setItem(cidKey, kvPointer); }
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
    expect(files.size).toBe(0); expect(oldCids()).toBe(""); expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    neverShared();
  });

  it.each(["missing", "damaged", "unreadable"])("keeps the pointer and the rest of the blocks when the chunk is gone and the entry is %s", async entry => {
    const kv = memoryKv(), { files, root, chunk } = memoryBlocks(new Uint8Array());
    files.delete(chunk); localStorage.setItem(cidKey, root);
    if (entry === "damaged") kv.set("tc-shared-did-identity-v1", encoder.encode("{"));
    if (entry === "unreadable") vi.mocked(storage_kv_get).mockRejectedValue(new Error("get blocked"));
    await expect(ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).rejects.toMatchObject({ code: entry === "unreadable" ? "KEY_STORE_UNAVAILABLE" : "KEY_MISSING" });
    expect(files.size).toBe(1); expect(localStorage.getItem(cidKey)).toBe(root); expect(storage_kv_set).not.toHaveBeenCalled();
  });

  it("deletes the blocks later when the copy could not be read back but another write replaced the pointer", async () => {
    const kv = memoryKv(), old = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(old)), { files, root } = memoryBlocks(bytes);
    localStorage.setItem(cidKey, root); vi.mocked(storage_kv_get).mockResolvedValue(undefined);
    const backend = await nodeStorageBackend();
    expect(files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(root);
    localStorage.setItem(cidKey, await backend!.store(bytes)); // as renewSharedDid does
    expect(files.size).toBe(2);
    vi.mocked(storage_kv_get).mockImplementation(async key => kv.get(key));
    await nodeStorageBackend();
    expect(files.size).toBe(0); expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(old);
  });

  it("does not delete a block that is published again or holds something else", async () => {
    memoryKv();
    const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    const { files, root } = memoryBlocks(encoder.encode('{"name":"a profile"}'));
    localStorage.setItem("tc-shared-did-identity-old-cids-v1", root); localStorage.setItem(cidKey, root);
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(identity);
    expect(files.size).toBe(2); expect(oldCids()).toBe(root);
    localStorage.setItem(cidKey, kvPointer);
    await nodeStorageBackend();
    expect(files.size).toBe(2); expect(oldCids()).toBe("");
  });

  it("deletes blocks that 0.4.3 or 0.4.4 left behind, and no others", async () => {
    const kv = memoryKv(), identity = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(identity));
    kv.set("tc-shared-did-identity-v1", bytes); localStorage.setItem(cidKey, kvPointer);
    const { files } = memoryBlocks(bytes, await localFileCid("tc-shared", bytes));
    files.set("bafyother", encoder.encode("another file"));
    await nodeStorageBackend();
    expect([...files.keys()]).toEqual(["bafyother"]);
    const kept = memoryBlocks(bytes, await localFileCid("a backup", bytes)); // the same content under another name
    await nodeStorageBackend();
    expect(kept.files.size).toBe(2);
    neverShared();
  });

  describe("with other data of the origin", () => {
    beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); });
    const hex = (text: string) => [...encoder.encode(text)].map(byte => byte.toString(16).padStart(2, "0")).join(""), other = `bafyrei${"c".repeat(52)}`, text = `bafkrei${"d".repeat(52)}`;
    const pins = (roots: Record<string, string[]>) => encoder.encode(JSON.stringify({ v: 1, roots }));
    const put = (name: string, key: IDBValidKey, value: unknown) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => { request.result.createObjectStore("entries").put(value, key); };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    type Origin = ReturnType<typeof memoryBlocks> & { size: number };
    const kept: Record<string, (origin: Origin) => unknown> = {
      "a file with the same content": ({ files, chunk, size }) => files.set(other, manifest("my-backup.json", size, chunk)),
      "a larger file with the same chunk": ({ files, chunk }) => files.set(other, new Uint8Array([...manifest("large", 1, text), ...encoder.encode(chunk)])),
      "the pin of another copy": ({ files, meta, chunk, size }) => {
        files.set(other, manifest("did-identity.json", size, chunk)); meta.set("m_70696e73", pins({ [other]: [chunk, other] }));
      },
      "the pin of a file whose manifest is gone": ({ meta, chunk }) => meta.set("m_70696e73", pins({ [other]: [chunk, other] })),
      "a key-value entry": ({ meta, root }) => meta.set(`m_${hex("files")}`, encoder.encode(`["${root}"]`)),
      "the name of a key-value entry": ({ meta, chunk }) => meta.set(`m_${hex(`note:${chunk}`)}`, encoder.encode("1")),
      "localStorage": ({ root }) => localStorage.setItem("fake-app-files", JSON.stringify([{ cid: root }])),
      "a localStorage key": ({ chunk }) => localStorage.setItem(`fake-app:${chunk}`, "1"),
      "the content of a file": ({ files, root }) => files.set(text, encoder.encode(`see ${root}.`)),
      "content that is cut within the CID": ({ files, root }) => files.set(text, encoder.encode(`see ${root.slice(0, 35)}`)),
      "IndexedDB": ({ root }) => put("fake-app", 1, { list: [new Map([["cid", root]])] }),
      "an IndexedDB key": ({ chunk }) => put("fake-app", chunk, 1),
      "an IndexedDB database with an empty name": ({ chunk }) => put("", 1, chunk),
      "bytes in IndexedDB": ({ root }) => put("fake-app", 1, encoder.encode(root)),
    };
    /** What keeps the check from finding out whether something refers to the blocks. Each returns how to end that. */
    const unknown: Record<string, (origin: Origin) => () => unknown> = {
      "a database has no name": () => { const list = vi.spyOn(indexedDB, "databases").mockResolvedValue([{ version: 1 }]); return () => list.mockRestore(); },
      "the databases cannot be listed": () => { const list = vi.spyOn(indexedDB, "databases").mockRejectedValue(new Error("blocked")); return () => list.mockRestore(); },
      "the pins have an unknown format": ({ meta }) => { meta.set("m_70696e73", encoder.encode('{"v":2}')); return () => meta.set("m_70696e73", pins({})); },
      "the key-value store is not found": ({ absent }) => { absent.add("mistlib-meta"); return () => absent.clear(); },
      "a copy of the record is only just stored": ({ files, fresh, chunk, size }) => {
        files.set(other, manifest("did-identity.json", size, chunk)); fresh.add(other); return () => fresh.clear();
      },
    };
    const start = async (name = "tc-shared") => {
      const kv = memoryKv(), old = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(old)), origin = { ...memoryBlocks(bytes), size: bytes.length };
      origin.files.set(origin.root, manifest(name, bytes.length, origin.chunk));
      localStorage.setItem(cidKey, origin.root);
      return { kv, old, origin };
    };

    it.each(Object.keys(kept))("moves the record but keeps every block for %s", async reference => {
      const { kv, old, origin } = await start(), { files, root } = origin;
      await kept[reference]!(origin);
      const before = new Map(files);
      for (let i = 0; i < 2; i++) expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
      expect(files).toEqual(before); expect(origin.removeEntry).not.toHaveBeenCalled();
      expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(oldCids()).toBe(root); expect(kv.size).toBe(1);
      neverShared();
    });

    it.each(Object.keys(unknown))("changes neither the blocks nor the pointer while %s, and finishes on a later start", async problem => {
      const { kv, old, origin } = await start(), { files, root } = origin, recover = unknown[problem]!(origin), before = new Map(files);
      for (let i = 0; i < 2; i++) {
        expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
        expect(files).toEqual(before); expect(origin.removeEntry).not.toHaveBeenCalled(); expect(localStorage.getItem(cidKey)).toBe(root);
      }
      expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(old);
      recover();
      expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
      expect(files.size).toBe(0); expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(oldCids()).toBe("");
      neverShared();
    });

    it("keeps the blocks and moves the pointer when a later start finds a reference", async () => {
      const { origin } = await start(), recover = unknown["a database has no name"]!(origin);
      await nodeStorageBackend();
      expect(localStorage.getItem(cidKey)).toBe(origin.root);
      recover(); await kept["IndexedDB"]!(origin);
      await nodeStorageBackend();
      expect(origin.files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(oldCids()).toBe(origin.root);
    });

    it("does not repeat a check that failed for every read of one backend", async () => {
      await start();
      const list = vi.spyOn(indexedDB, "databases").mockResolvedValue([{ version: 1 }]), backend = await nodeStorageBackend();
      for (let i = 0; i < 2; i++) await ensureSharedDidIdentity({ app, backend });
      expect(list).toHaveBeenCalledOnce();
    });

    it("leaves a pointer alone that changes during the check, and the blocks it names", async () => {
      const { origin } = await start(), databases = indexedDB.databases.bind(indexedDB), { files, chunk, size, root } = origin;
      files.set(other, manifest("did-identity.json", size, chunk));
      const list = vi.spyOn(indexedDB, "databases").mockImplementation(() => { localStorage.setItem(cidKey, other); return databases(); });
      await nodeStorageBackend();
      expect(files.size).toBe(3); expect(localStorage.getItem(cidKey)).toBe(other); expect(oldCids()).toBe(root);
      list.mockRestore();
      await nodeStorageBackend();
      expect(files.size).toBe(0); expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    });

    it("deletes the blocks once nothing needs them any more", async () => {
      const { origin } = await start();
      kept["a file with the same content"]!(origin);
      await nodeStorageBackend();
      expect(origin.files.size).toBe(3);
      origin.files.delete(other);
      await nodeStorageBackend();
      expect(origin.files.size).toBe(0); expect(oldCids()).toBe("");
    });

    it("deletes a record that tc-storage pinned, with a second copy of it, and nothing else", async () => {
      const { old, origin } = await start("did-identity.json"), { files, meta, chunk, root, size } = origin;
      files.set(other, manifest("tc-shared", size, chunk)); files.set(text, encoder.encode("notes"));
      meta.set("m_70696e73", pins({ [root]: [chunk, root], [`bafyrei${"e".repeat(52)}`]: [text] }));
      meta.set(`m_${hex("files")}`, encoder.encode(text)); await put("fake-app", 1, { cid: text });
      await put("", 1, { cid: text });
      expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(old);
      expect([...files.keys()]).toEqual([text]); expect(meta.size).toBe(2);
      expect(origin.removeEntry.mock.calls.map(([name]) => name)).toEqual([chunk, other, root]);
    });

    it("keeps the blocks when something refers to them during the check", async () => {
      const { origin } = await start(), databases = indexedDB.databases.bind(indexedDB);
      vi.spyOn(indexedDB, "databases").mockImplementation(() => { kept["a file with the same content"]!(origin); return databases(); });
      await nodeStorageBackend();
      expect(origin.files.size).toBe(3); expect(origin.removeEntry).not.toHaveBeenCalled();
    });

    it("keeps a record under a name that no app used", async () => {
      const { origin } = await start("notes.json");
      await nodeStorageBackend();
      expect(origin.files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    });
  });

  it.each(["own", "legacy", "none"])("does not take a damaged entry for a missing one (mirror: %s)", async mirror => {
    const kv = memoryKv(), identity = await createDidIdentity(), damaged = encoder.encode('{"did":');
    kv.set("tc-shared-did-identity-v1", damaged);
    if (mirror !== "none") localStorage.setItem(mirror === "own" ? mirrorKey : DEFAULT_LEGACY_KEYS[0]!, JSON.stringify(identity));
    const reading = ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    if (mirror === "none") {
      await expect(reading).rejects.toMatchObject({ code: "KEY_MISSING" });
      expect(kv.get("tc-shared-did-identity-v1")).toEqual(damaged); expect(localStorage.length).toBe(0);
      const { did } = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend(), allowReplacement: true });
      expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1"))).did).toBe(did);
    } else {
      expect(await reading).toEqual(identity);
      expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(identity);
    }
  });

  it.each(["damaged", "unreadable"])("makes no new DID for a %s entry without a pointer in the key store either", async state => {
    const kv = memoryKv(), damaged = encoder.encode("{"), indexedDB = new IDBFactory();
    kv.set("tc-shared-did-identity-v1", damaged);
    if (state === "unreadable") vi.mocked(storage_kv_get).mockRejectedValue(new Error("get blocked"));
    const options = { app, shareWithLegacyApps: true, indexedDB, backend: await nodeStorageBackend() };
    const code = state === "damaged" ? "KEY_MISSING" : "KEY_STORE_UNAVAILABLE";
    await expect(ensureSharedDidSigner(options)).rejects.toMatchObject({ code });
    if (state === "unreadable") await expect(ensureSharedDidIdentity(options)).rejects.toMatchObject({ code });
    expect(storage_kv_set).not.toHaveBeenCalled(); expect(localStorage.length).toBe(0);
    const identity = await createDidIdentity(); localStorage.setItem(mirrorKey, JSON.stringify(identity));
    expect((await ensureSharedDidSigner(options)).identity.did).toBe(identity.did);
    // The mirror repairs a damaged entry, but nothing replaces one that could not be read.
    if (state === "damaged") expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1"))).did).toBe(identity.did);
    else expect(storage_kv_set).not.toHaveBeenCalled();
  });

  it("neither overwrites the record with other data nor returns it for another CID", async () => {
    const kv = memoryKv(), identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    const backend = await nodeStorageBackend(), { root } = memoryBlocks(encoder.encode('{"name":"a profile"}'));
    await expect(backend!.store(encoder.encode('{"name":"a profile"}'))).rejects.toThrow(TypeError);
    expect(await backend!.retrieve(root)).toBeUndefined();
    expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(identity);
  });

  it("reads only this device when the blocks are gone, and keeps the DID of the mirror", async () => {
    memoryKv();
    const old = await createDidIdentity(), { files, root } = memoryBlocks(new Uint8Array());
    files.clear(); localStorage.setItem(cidKey, root); localStorage.setItem(mirrorKey, JSON.stringify(old));
    const retrieve = vi.fn();
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend({ retrieve }) })).toEqual(old);
    expect(localStorage.getItem(cidKey)).toBe(kvPointer);
    expect(retrieve).not.toHaveBeenCalled(); neverShared();
  });

  it("moves the record even for an app that never reads it", async () => {
    const kv = memoryKv(), old = await createDidIdentity(), { files, root } = memoryBlocks(encoder.encode(JSON.stringify(old)));
    localStorage.setItem(cidKey, root);
    await nodeStorageBackend();
    expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(kv.size).toBe(1); expect(files.size).toBe(0); neverShared();
  });

  it("reads the moved record when another tab moves it during the call", async () => {
    const kv = memoryKv(), old = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(old)), { files, root } = memoryBlocks(bytes);
    const backend = await nodeStorageBackend();
    localStorage.setItem(cidKey, root);
    const reading = backend!.retrieve(root);
    kv.set("tc-shared-did-identity-v1", bytes); localStorage.setItem(cidKey, kvPointer); files.clear();
    expect(await reading).toEqual(bytes);
  });

  it("keeps the earlier DID when an app that cannot read the entry published another one", async () => {
    memoryKv();
    const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    const { files, root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(identity);
    expect(localStorage.getItem(cidKey)).toBe(kvPointer); expect(files.size).toBe(0);
  });

  it("keeps the earlier DID when only apps without a mirror use it", async () => {
    const kv = memoryKv(), { identity, signer } = await ensureSharedDidSigner({ app, backend: await nodeStorageBackend(), shareWithLegacyApps: true, indexedDB: new IDBFactory() });
    expect(signer.did).toBe(identity.did);
    localStorage.removeItem(mirrorKey);
    const { root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    await nodeStorageBackend();
    expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1"))).did).toBe(identity.did);
  });

  it("does not keep the earlier DID for Livetail's copy, which may hold one that was replaced", async () => {
    const kv = memoryKv(), earlier = JSON.stringify(await createDidIdentity()), next = encoder.encode(JSON.stringify(await createDidIdentity()));
    kv.set("tc-shared-did-identity-v1", encoder.encode(earlier));
    localStorage.setItem("tc-livetail:did-identity-v1", earlier);
    localStorage.setItem(cidKey, memoryBlocks(next).root);
    await nodeStorageBackend();
    expect(kv.get("tc-shared-did-identity-v1")).toEqual(next);
    expect(localStorage.getItem("tc-livetail:did-identity-v1")).toBe(earlier);
  });

  const clearPublic = () => { for (const name of ["tc-shared", app]) localStorage.removeItem(`${name}-did-public-v1`); };

  it.each(["app", "shared"])("keeps the earlier DID when only the %s binding of the key store holds it", async binding => {
    const kv = memoryKv(), indexedDB = new IDBFactory(), earlier = encoder.encode(JSON.stringify(await createDidIdentity()));
    vi.stubGlobal("indexedDB", indexedDB);
    if (binding === "app") await ensureSharedDidSigner({ app: "first", shareWithLegacyApps: false }); // has the shared binding, with another DID
    localStorage.clear();
    kv.set("tc-shared-did-identity-v1", earlier); localStorage.setItem(cidKey, kvPointer);
    const { identity } = await ensureSharedDidSigner({ app, backend: await nodeStorageBackend(), shareWithLegacyApps: false });
    expect(identity.did).toBe(JSON.parse(decoder.decode(earlier)).did);
    if (binding === "shared") await deleteBinding(indexedDB, `app:${app}`);
    clearPublic();
    const { files, root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    expect((await ensureSharedDidIdentity({ app: "older", backend: await nodeStorageBackend() })).did).toBe(identity.did);
    expect(kv.get("tc-shared-did-identity-v1")).toEqual(earlier); expect(files.size).toBe(0);
  });

  it("changes neither record while the key store cannot say whether the earlier DID is in use", async () => {
    const kv = memoryKv(), earlier = encoder.encode(JSON.stringify(await createDidIdentity()));
    kv.set("tc-shared-did-identity-v1", earlier);
    const { files, root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("x", "InvalidStateError"); } });
    await expect(ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(kv.get("tc-shared-did-identity-v1")).toEqual(earlier); expect(files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(root);
  });

  it.each(["public record", "key store"])("makes no new DID when only the %s of ensureSharedDidSigner names one", async place => {
    const kv = memoryKv();
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { identity } = await ensureSharedDidSigner({ app, shareWithLegacyApps: false });
    if (place === "key store") clearPublic(); else vi.stubGlobal("indexedDB", undefined);
    const before = localStorage.length;
    for (const name of [app, "older"]) await expect(ensureSharedDidIdentity({ app: name, backend: await nodeStorageBackend() })).rejects.toMatchObject({ code: "KEY_MISSING" });
    expect(kv.size).toBe(0); expect(localStorage.length).toBe(before);
    expect((await ensureSharedDidIdentity({ app: "older", backend: await nodeStorageBackend(), allowReplacement: true })).did).not.toBe(identity.did);
  });

  it("makes no new DID while the key store cannot be asked, but does when it is empty", async () => {
    const kv = memoryKv(), backend = await nodeStorageBackend();
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("x", "InvalidStateError"); } });
    await expect(ensureSharedDidIdentity({ app, backend })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(kv.size).toBe(0); expect(localStorage.length).toBe(0);
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = await ensureSharedDidIdentity({ app, backend });
    expect(await ensureSharedDidIdentity({ app: "older", backend })).toEqual(identity);
  });

  /** localStorage whose reads of `keys` fail, or all of it when the browser refuses it. */
  function failReads(keys: string[] | "all") {
    const storage = localStorage, getItem = storage.getItem;
    if (keys === "all") Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("x", "SecurityError"); } });
    else storage.getItem = key => { if (keys.includes(key)) throw new DOMException("x", "UnknownError"); return getItem(key); };
    return () => { if (keys === "all") Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage }); else storage.getItem = getItem; };
  }

  it.each([["the app's public record", [`${app}-did-public-v1`]], ["the shared public record", ["tc-shared-did-public-v1"]],
    ["the mirror", [mirrorKey]], ["a legacy mirror", [DEFAULT_LEGACY_KEYS[0]!]], ["the pointer", [cidKey]], ["localStorage", "all"]] as [string, string[] | "all"][],
  )("does not take %s for missing when reading it fails", async (_name, keys) => {
    const kv = memoryKv(), backend = await nodeStorageBackend(), indexedDB = new IDBFactory(), signer = { app, backend, shareWithLegacyApps: true };
    vi.stubGlobal("indexedDB", indexedDB);
    const restore = failReads(keys);
    try {
      await expect(ensureSharedDidIdentity({ app, backend })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
      await expect(ensureSharedDidSigner(signer)).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    } finally { restore(); }
    expect(kv.size).toBe(0); expect(localStorage.length).toBe(0);
    // Once everything can be read, nothing is recorded.
    const { identity } = await ensureSharedDidSigner({ ...signer, shareWithLegacyApps: false });
    // Another record that names a DID decides, although this one still fails.
    clearPublic();
    const again = failReads(keys);
    try {
      await expect(ensureSharedDidIdentity({ app, backend })).rejects.toMatchObject({ code: "KEY_MISSING" });
      expect((await ensureSharedDidSigner(signer)).identity.did).toBe(identity.did);
    } finally { again(); }
  });

  /** Fails the `n`th read of localStorage, or of `key` in it, and no other. Returns whether that read happened. */
  function failOnce(n: number, key?: string) {
    const storage = localStorage, getItem = storage.getItem;
    let reads = 0;
    storage.getItem = name => {
      if ((key === undefined || name === key) && ++reads === n) throw new DOMException("x", "UnknownError");
      return getItem(name);
    };
    return () => { storage.getItem = getItem; return reads >= n; };
  }
  type Call = (more?: { allowReplacement?: boolean }) => Promise<{ did: string }>;
  const functions: [string, (backend: Awaited<ReturnType<typeof nodeStorageBackend>>) => Call][] = [
    ["ensureSharedDidIdentity", backend => more => ensureSharedDidIdentity({ app, backend, ...more })],
    ["ensureSharedDidSigner", backend => async more => (await ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true, ...more })).identity],
  ];
  const places = ["the mirror", "the mirror, with the shared record lost", "the mirror, before a legacy one of another DID", "a legacy mirror", "the shared record", "the shared record of an earlier version"];

  it.each(functions.flatMap(([name, bind]) => places.map(place => [name, place, bind] as const)))("%s never replaces the DID of %s when any single read fails", async (_name, place, bind) => {
    const old = await createDidIdentity(), other = await createDidIdentity(), json = JSON.stringify(old), entry = "tc-shared-did-identity-v1";
    let failures = 0;
    for (let n = 1, reached = true; reached; n++) {
      vi.stubGlobal("localStorage", memoryStorage()); vi.stubGlobal("indexedDB", new IDBFactory());
      const kv = memoryKv(), holder = place === "a legacy mirror" ? DEFAULT_LEGACY_KEYS[0]! : mirrorKey, shared = place.startsWith("the shared record");
      const { root } = memoryBlocks(encoder.encode(json));
      if (!shared) localStorage.setItem(holder, json);
      if (place.includes("another DID")) localStorage.setItem(DEFAULT_LEGACY_KEYS[0]!, JSON.stringify(other));
      const backend = await nodeStorageBackend(), call = bind(backend);
      if (place.endsWith("record lost")) localStorage.setItem(cidKey, kvPointer);
      if (place === "the shared record") { kv.set(entry, encoder.encode(json)); localStorage.setItem(cidKey, kvPointer); }
      if (place.endsWith("earlier version")) localStorage.setItem(cidKey, root);
      const restore = failOnce(n);
      const result = await call().catch((error: { code?: string }) => error);
      reached = restore();
      if ("did" in result) expect(result.did).toBe(old.did);
      else { expect(result.code).toBe("KEY_STORE_UNAVAILABLE"); failures++; }
      if (!shared) expect(localStorage.getItem(holder)).toBe(json);
      const record = kv.get(entry);
      if (record) expect(JSON.parse(decoder.decode(record)).did).toBe(old.did);
      expect((await call()).did).toBe(old.did); // the next call finds everything as it was
    }
    if (place.startsWith("the mirror")) expect(failures).toBeGreaterThan(0);
  });

  it.each(functions)("%s creates no DID when the browser refuses localStorage once", async (_name, bind) => {
    const kv = memoryKv(), call = bind(await nodeStorageBackend()), storage = localStorage, json = JSON.stringify(await createDidIdentity());
    let failures = 0;
    for (let n = 1, accesses = n; accesses >= n; n++) {
      storage.clear(); kv.clear(); storage.setItem(mirrorKey, json);
      vi.stubGlobal("indexedDB", new IDBFactory());
      accesses = 0;
      Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { if (++accesses === n) throw new DOMException("x", "SecurityError"); return storage; } });
      const result = await call().catch((error: { code?: string }) => error);
      Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
      if ("did" in result) expect(result.did).toBe(JSON.parse(json).did);
      else { expect(result.code).toBe("KEY_STORE_UNAVAILABLE"); expect(kv.size).toBe(0); failures++; }
      expect(storage.getItem(mirrorKey)).toBe(json);
      expect((await call()).did).toBe(JSON.parse(json).did);
    }
    expect(failures).toBeGreaterThan(0);
  });

  it.each(functions)("%s with allowReplacement leaves a mirror that it could not read", async (_name, bind) => {
    const kv = memoryKv(), call = bind(await nodeStorageBackend()), json = JSON.stringify(await createDidIdentity());
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.setItem(mirrorKey, json);
    const restore = failOnce(1, mirrorKey);
    await call({ allowReplacement: true });
    expect(restore()).toBe(true);
    expect(localStorage.getItem(mirrorKey)).toBe(json); expect(kv.size).toBe(0);
  });

  it("does not bind an app to another DID when only its public record failed to read, nor call a key lost that the mirror may hold", async () => {
    memoryKv();
    const backend = await nodeStorageBackend(), own = await createDidIdentity(), other = await createDidIdentity(), { privateKeyPkcs8: _key, ...publicPart } = own;
    localStorage.setItem(mirrorKey, JSON.stringify(own)); localStorage.setItem(`${app}-did-public-v1`, JSON.stringify(publicPart));
    await backend!.store(encoder.encode(JSON.stringify(other))); localStorage.setItem(cidKey, kvPointer);
    vi.stubGlobal("indexedDB", new IDBFactory()); // the browser evicted the key store
    for (const key of [`${app}-did-public-v1`, mirrorKey]) {
      const restore = failOnce(1, key);
      await expect(ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
      expect(restore()).toBe(true);
    }
    expect((await ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true })).identity.did).toBe(own.did);
  });

  it("takes a damaged public record for a recorded DID", async () => {
    const kv = memoryKv(), backend = await nodeStorageBackend();
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.setItem(`${app}-did-public-v1`, "{");
    await expect(ensureSharedDidIdentity({ app, backend })).rejects.toMatchObject({ code: "KEY_MISSING" });
    await expect(ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true })).rejects.toMatchObject({ code: "KEY_MISSING" });
    expect(kv.size).toBe(0); expect(localStorage.length).toBe(1);
  });

  it("changes neither record when the public record that names the earlier DID fails to read once", async () => {
    for (let n = 1, reached = true; reached; n++) {
      vi.stubGlobal("localStorage", memoryStorage());
      const kv = memoryKv(), earlier = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(earlier)), { privateKeyPkcs8: _key, ...publicPart } = earlier;
      kv.set("tc-shared-did-identity-v1", bytes); localStorage.setItem("signer-did-public-v1", JSON.stringify(publicPart));
      const { root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
      localStorage.setItem(cidKey, root);
      const restore = failOnce(n, "signer-did-public-v1");
      await nodeStorageBackend();
      reached = restore();
      expect(kv.get("tc-shared-did-identity-v1")).toEqual(bytes);
    }
  });

  it("changes neither record while a public record that may name the earlier DID cannot be read", async () => {
    const kv = memoryKv(), earlier = await createDidIdentity(), bytes = encoder.encode(JSON.stringify(earlier));
    kv.set("tc-shared-did-identity-v1", bytes);
    const { privateKeyPkcs8: _key, ...publicPart } = earlier;
    localStorage.setItem("signer-did-public-v1", JSON.stringify(publicPart));
    const { files, root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    const restore = failReads(["signer-did-public-v1"]);
    await expect(ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(kv.get("tc-shared-did-identity-v1")).toEqual(bytes); expect(files.size).toBe(2); expect(localStorage.getItem(cidKey)).toBe(root);
    restore();
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(earlier);
    expect(files.size).toBe(0);
  });

  it.each([true, false])("keeps the earlier DID when the entry cannot be read while another CID is published (own mirror: %s)", async own => {
    const kv = memoryKv(), other = own ? app : "another-app";
    const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() }), entry = kv.get("tc-shared-did-identity-v1");
    const { files, root } = memoryBlocks(encoder.encode(JSON.stringify(await createDidIdentity())));
    localStorage.setItem(cidKey, root);
    vi.mocked(storage_kv_set).mockClear(); vi.mocked(storage_kv_get).mockRejectedValue(new Error("get blocked"));
    const reading = ensureSharedDidIdentity({ app: other, backend: await nodeStorageBackend(), legacyKeys: [] });
    if (own) expect(await reading).toEqual(identity);
    else await expect(reading).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(storage_kv_set).not.toHaveBeenCalled(); expect(kv.get("tc-shared-did-identity-v1")).toEqual(entry);
    expect(localStorage.getItem(cidKey)).toBe(root); expect(files.size).toBe(2);
    vi.mocked(storage_kv_get).mockImplementation(async key => kv.get(key));
    expect(await ensureSharedDidIdentity({ app: other, backend: await nodeStorageBackend(), legacyKeys: [] })).toEqual(identity);
    expect(kv.get("tc-shared-did-identity-v1")).toEqual(entry); expect(localStorage.getItem(cidKey)).toBe(kvPointer);
  });

  it("finds the entry when the pointer is lost", async () => {
    memoryKv();
    const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    localStorage.clear();
    expect(await ensureSharedDidIdentity({ app: "another-app", backend: await nodeStorageBackend() })).toEqual(identity);
    expect(localStorage.getItem(cidKey)).toBe(kvPointer);
  });

  it("does not take unreadable blocks for missing ones", async () => {
    const { root } = memoryBlocks(new Uint8Array()); localStorage.setItem(cidKey, root); memoryKv();
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => { throw new DOMException("x", "InvalidStateError"); } } });
    await expect(ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(storage_kv_set).not.toHaveBeenCalled(); expect(localStorage.getItem(cidKey)).toBe(root);
  });

  it("follows an earlier version that replaced the DID in the record and every mirror", async () => {
    memoryKv();
    await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    const next = await createDidIdentity(), { root } = memoryBlocks(encoder.encode(JSON.stringify(next)));
    localStorage.setItem(cidKey, root); localStorage.setItem(mirrorKey, JSON.stringify(next));
    expect(await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).toEqual(next);
    expect(localStorage.getItem(cidKey)).toBe(kvPointer);
  });

  it("does not replace the record when it reads another record by its CID", async () => {
    const kv = memoryKv(), identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
    const backend = await nodeStorageBackend(), other = encoder.encode(JSON.stringify(await createDidIdentity())), { files, root } = memoryBlocks(other);
    expect(await backend!.retrieve(root)).toEqual(other); expect(files.size).toBe(2);
    expect(JSON.parse(decoder.decode(kv.get("tc-shared-did-identity-v1")))).toEqual(identity);
  });

  it("returns undefined when offline or when the node cannot start", async () => {
    vi.mocked(networkEnabled).mockReturnValue(false);
    expect(await nodeStorageBackend()).toBeUndefined(); expect(ensureNode).not.toHaveBeenCalled();
    vi.mocked(networkEnabled).mockReturnValue(true); vi.mocked(ensureNode).mockRejectedValue(new Error("failed"));
    expect(await nodeStorageBackend()).toBeUndefined();
  });

  it("reports read and write failures, and rechecks the node on each operation", async () => {
    const backend = await nodeStorageBackend();
    vi.mocked(storage_kv_get).mockRejectedValue(new Error("get blocked"));
    await expect(backend!.retrieve(kvPointer)).rejects.toThrow("get blocked");
    vi.mocked(storage_kv_set).mockRejectedValue(new Error("add blocked"));
    await expect(backend!.store(encoder.encode(JSON.stringify(await createDidIdentity())))).rejects.toThrow("add blocked");
    vi.mocked(storage_kv_get).mockClear(); vi.mocked(ensureNode).mockRejectedValue(new Error("offline"));
    await expect(backend!.retrieve(kvPointer)).rejects.toThrow("offline"); expect(storage_kv_get).not.toHaveBeenCalled();
  });
});

describe("device pairing", () => {
  it("uses a caller-supplied node factory and keeps pairWithMistl as an alias", async () => {
    const root = await createDidIdentity(), leaf = await createDidIdentity(), grants = [await issueGrant(root, { aud: leaf.did, rel: "device", use: "chat", res: "*" })];
    vi.mocked(requestGrants).mockResolvedValue(grants);
    const createNode = vi.fn(), options = { code: "1234-5678-9ABC-DEFG", leaf: leaf.did, app, createNode };
    expect(pairWithMistl).toBe(pairWithDevice);
    expect(await pairWithDevice(options)).toEqual(grants);
    expect(requestGrants).toHaveBeenCalledExactlyOnceWith({ ...options, timeoutMs: undefined });
    await expect(pairWithDevice({ ...options, app: "" })).rejects.toThrow();
  });

  it("pairs through the shared-node factory by default and saves the result", async () => {
    const root = await createDidIdentity(), leaf = await createDidIdentity(), grants = [await issueGrant(root, { aud: leaf.did, rel: "device", use: "chat", res: "*" })];
    vi.mocked(requestGrants).mockResolvedValue(grants);
    const options = { code: "1234-5678-9ABC-DEFG", leaf: leaf.did, app, timeoutMs: 5000 };
    expect(await pairWithMistl(options)).toEqual(grants);
    expect(requestGrants).toHaveBeenCalledExactlyOnceWith({ ...options, createNode: createSharedMistaiNode });
    expect(JSON.parse(localStorage.getItem("tc-shared-did-grants-v1")!)).toEqual(grants);
  });

  it("maps pairing errors to stable categories", () => {
    for (const [code, expected] of [["INVALID_PAIRING_CODE", "code"], ["PAIRING_TIMEOUT", "timeout"], ["PAIRING_REJECTED", "rejected"], ["PAIRING_INVALID_GRANT", "rejected"], ["JOIN_FAILED", "network"], ["other", "failed"]]) {
      expect(pairingError({ code })).toBe(expected);
    }
    expect(pairingError(new Error("Networking is disabled"))).toBe("network"); expect(pairingError(null)).toBe("failed");
  });
});
