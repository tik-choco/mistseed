import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDidIdentity, DID_KEY_DB, ensureSharedDidIdentity, ensureSharedDidSigner, getStoredPublicDid, SHARED_IDENTITY_CID_KEY,
  SHARED_PUBLIC_DID_KEY, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type SharedDidSignerOptions } from "../identity.js";
import { memoryStorage } from "./fixtures.js";

vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));

const app = "tc-chat", mirrorKey = "tc-chat-did-identity-v1";
let storage: Storage, indexedDB: IDBFactory;
function memoryBackend() {
  const records = new Map<string, Uint8Array>();
  return {
    records,
    store: vi.fn(async (bytes: Uint8Array) => { const cid = `cid-${records.size}`; records.set(cid, bytes.slice()); return cid; }),
    retrieve: vi.fn(async (cid: string) => records.get(cid)?.slice()),
  };
}
const open = (options: Partial<SharedDidSignerOptions> = {}) => ensureSharedDidSigner({ app, shareWithLegacyApps: false, storage, indexedDB, ...options });
const dump = () => Array.from({ length: storage.length }, (_, i) => `${storage.key(i)}=${storage.getItem(storage.key(i)!)}`).join("\n");
const putMirror = (identity: DidIdentity, key = mirrorKey) => storage.setItem(key, JSON.stringify(identity));
async function share(identity: DidIdentity, backend: ReturnType<typeof memoryBackend>) {
  storage.setItem(SHARED_IDENTITY_CID_KEY, await backend.store(new TextEncoder().encode(JSON.stringify(identity))));
  backend.store.mockClear();
}
function rawGet(store: string, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DID_KEY_DB, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const get = request.result.transaction(store).objectStore(store).get(key);
      get.onsuccess = () => { request.result.close(); resolve(get.result); };
      get.onerror = () => reject(get.error);
    };
  });
}
function openRaw(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DID_KEY_DB, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

beforeEach(() => { storage = memoryStorage(); indexedDB = new IDBFactory(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("ensureSharedDidSigner", () => {
  it("imports an existing key under the same DID, non-extractable, with byte-identical signatures", async () => {
    const legacy = await createDidIdentity(); putMirror(legacy);
    // tc-chat derives its personal vault secret from a signature like this one.
    const payload = "personal vault signing context", before = await signStringWithDidIdentity(legacy, payload);
    for (let reload = 0; reload < 2; reload++) {
      const { identity, signer, persisted } = await open();
      expect([identity.did, signer.did, persisted]).toEqual([legacy.did, legacy.did, true]);
      expect(identity).not.toHaveProperty("privateKeyPkcs8");
      expect(await signStringWithDidIdentity(signer, payload)).toBe(before);
    }
    const { privateKey } = await rawGet("keys", legacy.did) as { privateKey: CryptoKey };
    expect(privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", privateKey)).rejects.toThrow();
    expect(JSON.parse(storage.getItem(mirrorKey)!)).toEqual(legacy); // plaintext removal is a separate, later step
    storage.removeItem(mirrorKey);
    expect((await open()).identity.did).toBe(legacy.did);
  });

  it("creates new keys without leaving a private key outside IndexedDB", async () => {
    const backend = memoryBackend(), { identity, signer } = await open({ backend });
    expect(await verifyStringWithDid(identity.did, "x", await signStringWithDidIdentity(signer, "x"))).toBe(true);
    expect(dump()).not.toContain("privateKey");
    expect(backend.store).not.toHaveBeenCalled();
    expect(getStoredPublicDid({ app, storage })).toEqual(identity);
    expect((await open({ app: "tc-other" })).identity).toEqual(identity);
  });

  it("lets plaintext-only apps find a new DID when shareWithLegacyApps is set", async () => {
    const backend = memoryBackend(), options = { backend, shareWithLegacyApps: true };
    const { identity } = await open(options);
    expect((await ensureSharedDidIdentity({ app: "tc-old", backend, storage })).did).toBe(identity.did);
    await open(options);
    expect(backend.store).toHaveBeenCalledOnce();
    // Rolling the app itself back keeps the DID too, even without the shared record.
    storage.removeItem(SHARED_IDENTITY_CID_KEY);
    expect((await ensureSharedDidIdentity({ app, storage })).did).toBe(identity.did);
  });

  it("publishes the shared record later if the first attempt could not", async () => {
    const { identity } = await open({ shareWithLegacyApps: true }), backend = memoryBackend();
    await open({ shareWithLegacyApps: true, backend });
    expect((await ensureSharedDidIdentity({ app: "tc-old", backend, storage })).did).toBe(identity.did);
  });

  it("picks the DID ensureSharedDidIdentity would, and never stores an existing record again", async () => {
    const [cid, mirror, other] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
    const backend = memoryBackend();
    putMirror(other, "tc-storage-did-identity-v1");
    expect((await open({ app: "a", indexedDB: new IDBFactory() })).identity.did).toBe(other.did);
    storage.removeItem(SHARED_PUBLIC_DID_KEY);
    putMirror(mirror);
    expect((await open({ indexedDB: new IDBFactory() })).identity.did).toBe(mirror.did);
    storage.removeItem("tc-chat-did-public-v1");
    await share(cid, backend);
    expect((await open({ backend, shareWithLegacyApps: true })).identity.did).toBe(cid.did);
    expect(backend.store).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps a copy of a key taken over from the shared record only with shareWithLegacyApps: %s", async shareWithLegacyApps => {
    const backend = memoryBackend(), identity = await createDidIdentity(), apps = [app, "tc-second"]; // the second finds the key imported
    await share(identity, backend);
    for (const name of apps) expect((await open({ app: name, backend, shareWithLegacyApps })).identity.did).toBe(identity.did);
    for (const name of apps) {
      const copy = storage.getItem(`${name}-did-identity-v1`);
      if (shareWithLegacyApps) expect(JSON.parse(copy!)).toEqual(identity); else expect(copy).toBeNull();
    }
    if (!shareWithLegacyApps) expect(dump()).not.toContain("privateKey");
    expect(backend.store).not.toHaveBeenCalled();
  });

  it("keeps the copy also while IndexedDB fails, and never over the key of another DID", async () => {
    const backend = memoryBackend(), identity = await createDidIdentity(), own = await createDidIdentity();
    await share(identity, backend);
    expect(await open({ backend, shareWithLegacyApps: true, indexedDB: null })).toMatchObject({ persisted: false, identity: { did: identity.did } });
    expect(JSON.parse(storage.getItem(mirrorKey)!)).toEqual(identity);
    putMirror(own, "tc-second-did-identity-v1");
    expect((await open({ app: "tc-second", backend, shareWithLegacyApps: true })).identity.did).toBe(identity.did);
    expect(JSON.parse(storage.getItem("tc-second-did-identity-v1")!)).toEqual(own);
  });

  it("does not leave a copy of a key that was replaced during the call", async () => {
    const backend = memoryBackend(), identity = await createDidIdentity();
    const next = (await open({ app: "tc-other" })).identity.did;
    await share(identity, backend);
    const setItem = storage.setItem;
    const db = await openRaw(); // open already, so that the replacement is committed before the call looks for one
    storage.setItem = (key, value) => {
      setItem(key, value);
      if (key === mirrorKey && value) db.transaction("bindings", "readwrite").objectStore("bindings").put(next, `replaced:${identity.did}`);
    };
    expect((await open({ backend, shareWithLegacyApps: true })).identity.did).toBe(next);
    db.close();
    expect(dump()).not.toContain("privateKey");
  });

  it("keeps each app's DID once bound, whatever other apps record later", async () => {
    const a = await createDidIdentity(), b = await createDidIdentity(), backend = memoryBackend();
    putMirror(a); putMirror(b, "tc-old-did-identity-v1");
    expect((await open()).identity.did).toBe(a.did);
    expect((await open({ app: "tc-old" })).identity.did).toBe(b.did);
    await share(b, backend);
    expect((await open({ backend })).identity.did).toBe(a.did);
    expect(backend.retrieve).not.toHaveBeenCalled();
  });

  it("converges when apps and tabs create a DID at the same time", async () => {
    const results = await Promise.all([open(), open(), open({ app: "tc-other" }), open({ shareWithLegacyApps: true })]);
    expect(new Set(results.map(result => result.identity.did)).size).toBe(1);
    expect(new Set(results.map(result => result.signer.did)).size).toBe(1);
    const mirror = storage.getItem(mirrorKey);
    if (mirror) expect(JSON.parse(mirror)).toMatchObject({ did: results[0].identity.did });
  });

  it("keeps using the plaintext key when IndexedDB is missing or cannot store the key", async () => {
    const legacy = await createDidIdentity(); putMirror(legacy);
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("no clone", "DataCloneError"); });
    for (const options of [{ indexedDB: null }, {}]) {
      const { identity, signer, persisted } = await open(options);
      expect([identity.did, persisted]).toEqual([legacy.did, false]);
      expect(await verifyStringWithDid(legacy.did, "x", await signStringWithDidIdentity(signer, "x"))).toBe(true);
    }
    put.mockRestore();
    expect(await open()).toMatchObject({ persisted: true, identity: { did: legacy.did } });
  });

  it("never creates a DID when IndexedDB fails", async () => {
    await expect(open({ indexedDB: null, shareWithLegacyApps: true, allowReplacement: true })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(storage.length).toBe(0);
    const { identity } = await open();
    await expect(open({ indexedDB: null })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    putMirror(await createDidIdentity(), "tc-storage-did-identity-v1"); // another DID must not stand in
    await expect(open({ indexedDB: null })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect((await open()).identity).toEqual(identity);

    storage = memoryStorage(); indexedDB = new IDBFactory();
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("no clone", "DataCloneError"); });
    await expect(open({ shareWithLegacyApps: true })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
    expect(storage.length).toBe(0);
  });

  it("reports a lost key and replaces it only on request", async () => {
    const { identity } = await open(), backend = memoryBackend();
    indexedDB = new IDBFactory();
    await expect(open()).rejects.toMatchObject({ code: "KEY_MISSING" });
    const kept = await createDidIdentity(); putMirror(kept);
    const replaced = await open({ allowReplacement: true, shareWithLegacyApps: true, backend });
    expect(replaced.identity.did).not.toBe(identity.did);
    expect(JSON.parse(storage.getItem(mirrorKey)!)).toEqual(kept); // never overwrites another DID's only key
    expect((await open()).identity).toEqual(replaced.identity);
  });

  it("reports an unreadable shared record instead of splitting the DID", async () => {
    storage.setItem(SHARED_IDENTITY_CID_KEY, "cid-gone");
    await expect(open({ backend: memoryBackend() })).rejects.toMatchObject({ code: "KEY_MISSING" });
    await expect(open()).rejects.toMatchObject({ code: "KEY_MISSING" });
    expect((await open({ allowReplacement: true })).persisted).toBe(true);
  });

  it("rejects a stored or plaintext key that does not belong to its DID", async () => {
    const legacy = await createDidIdentity(), other = await createDidIdentity();
    putMirror({ ...other, did: legacy.did, publicKeyMultibase: legacy.publicKeyMultibase });
    await expect(open()).rejects.toMatchObject({ code: "KEY_MISSING" });
    putMirror(legacy, "tc-storage-did-identity-v1");
    expect(await open()).toMatchObject({ identity: { did: legacy.did } });
  });

  it("reads the public DID synchronously, falling back to the plaintext mirror", async () => {
    expect(getStoredPublicDid({ app, storage })).toBeUndefined();
    const legacy = await createDidIdentity(); putMirror(legacy);
    const { privateKeyPkcs8: _key, ...publicPart } = legacy;
    expect(getStoredPublicDid({ app, storage })).toEqual(publicPart);
    await open(); storage.removeItem(mirrorKey);
    expect(getStoredPublicDid({ app, storage })).toEqual(publicPart);
  });
});
