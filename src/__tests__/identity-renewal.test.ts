import { IDBDatabase as FDBDatabase, IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity, ensureSharedDidIdentity, ensureSharedDidSigner, getStoredPublicDid, postponeSharedDidRenewal, renewSharedDid, sharedDidRenewal,
  SHARED_IDENTITY_CID_KEY, type DidIdentity, type RenewSharedDidOptions } from "../identity.js";
import { replaceSharedDid } from "../identity-signer.js";
import { memoryStorage } from "./fixtures.js";

const date = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("../identity-renewal-date.js", () => ({ get RENEW_DIDS_CREATED_BEFORE() { return date.value; } }));
vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));

const LIVETAIL = "tc-livetail:did-identity-v1";
const KV = "kv:tc-shared-did-identity-v1", OLD = "2026-01-01T00:00:00.000Z", encoder = new TextEncoder(), decoder = new TextDecoder();
let storage: Storage, indexedDB: IDBFactory, entry: Uint8Array | undefined, old: DidIdentity;
const save = async (bytes: Uint8Array) => { entry = bytes.slice(); return KV; };
const load = async (pointer: string) => pointer === KV ? entry : undefined;
const backend = { store: vi.fn(save), retrieve: vi.fn(load) };
const record = () => entry && JSON.parse(decoder.decode(entry)) as DidIdentity;
const didIn = (bytes: Uint8Array) => (JSON.parse(decoder.decode(bytes)) as DidIdentity).did;
const full = async () => { throw new Error("full"); };
const never = () => new Promise<never>(() => undefined);
/** Everything the origin says about its DID, asked twice because a call may write what the next one reads. */
const answers = async () => {
  const dids: string[] = [];
  for (let i = 0; i < 2; i++) for (const app of ["tc-chat", "tc-storage", "tc-new"]) dids.push(await signer(app), await plain(app));
  return [...new Set(dids)];
};
/** The page is gone, and its locks with it. */
const nextPage = () => {
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  backend.store.mockReset().mockImplementation(save); backend.retrieve.mockReset().mockImplementation(load);
};
const mirror = (app: string) => JSON.parse(storage.getItem(`${app}-did-identity-v1`)!) as DidIdentity;
const livetail = () => JSON.parse(storage.getItem(LIVETAIL)!) as DidIdentity;
const renew = (more: Partial<RenewSharedDidOptions> = {}) => renewSharedDid({ app: "tc-chat", did: old.did, agreed: true, backend, storage, indexedDB, ...more });
const status = (did = old.did) => sharedDidRenewal({ did, backend, storage });
const signer = async (app: string) => (await ensureSharedDidSigner({ app, backend, storage, indexedDB, shareWithLegacyApps: true })).identity.did;
const plain = async (app: string) => (await ensureSharedDidIdentity({ app, backend, storage })).did;
/** Nothing of the old private key is left in plaintext. */
const everythingHas = (did: string) => {
  expect(storage.getItem(SHARED_IDENTITY_CID_KEY)).toBe(KV);
  for (const identity of [record(), mirror("tc-chat"), mirror("tc-storage"), livetail()]) expect(identity?.did).toBe(did);
  const text = Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)).join() + decoder.decode(entry);
  expect(text).not.toContain(old.privateKeyPkcs8);
};

/** Exclusive Web Locks, which Node 22 lacks. */
function fakeLocks() {
  const queues = new Map<string, Promise<unknown>>(), held = new Set<string>();
  return {
    async request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, work: (lock: object | null) => Promise<unknown>) {
      options.signal?.throwIfAborted();
      if (options.ifAvailable && held.has(name)) return work(null);
      const before = queues.get(name);
      const run = (async () => { await before; held.add(name); try { return await work({}); } finally { held.delete(name); } })();
      queues.set(name, run.catch(() => undefined));
      return run;
    },
  };
}

beforeEach(async () => {
  date.value = "2026-06-01T00:00:00.000Z";
  storage = memoryStorage(); indexedDB = new IDBFactory(); old = { ...await createDidIdentity(), createdAt: OLD };
  nextPage();
  vi.stubGlobal("localStorage", storage); vi.stubGlobal("indexedDB", indexedDB);
  entry = encoder.encode(JSON.stringify(old)); storage.setItem(SHARED_IDENTITY_CID_KEY, KV);
  for (const key of ["tc-chat-did-identity-v1", "tc-storage-did-identity-v1", LIVETAIL]) storage.setItem(key, JSON.stringify(old));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("asks only for a DID that is older than the date or has none", async () => {
  expect(await status()).toEqual({ affected: true, ask: true });
  expect(await status("did:key:other")).toEqual({ affected: false, ask: false });
  const { createdAt: _, ...noDate } = old, fresh = { ...old, createdAt: "2026-06-01T00:00:00.000Z" };
  const set = (shared: object, copies: object) => {
    entry = encoder.encode(JSON.stringify(shared));
    for (const key of ["tc-chat-did-identity-v1", "tc-storage-did-identity-v1", LIVETAIL]) storage.setItem(key, JSON.stringify(copies));
  };
  set(fresh, fresh);
  expect(await status()).toEqual({ affected: false, ask: false });
  // Another app filled in the date of its copies.
  for (const shared of [noDate, { ...old, createdAt: "1970-01-01T00:00:00.000Z" }, { ...old, createdAt: "?" }]) { set(shared, fresh); expect((await status()).affected).toBe(true); }
  set(fresh, fresh);
  storage.setItem(LIVETAIL, JSON.stringify(old));
  expect((await status()).affected).toBe(true);
  set(noDate, noDate);
  for (const app of ["tc-chat", "tc-news"]) await plain(app);
  await signer("tc-town");
  expect((await status()).affected).toBe(true);
});

it("offers and changes nothing until the date is set", async () => {
  date.value = undefined;
  expect(await status()).toEqual({ affected: false, ask: false });
  await expect(renew()).rejects.toThrow(TypeError);
  everythingUnchanged();
});
function everythingUnchanged() {
  for (const identity of [record(), mirror("tc-chat"), mirror("tc-storage"), livetail()]) expect(identity).toEqual(old);
}

it("asks again 7 days after the person postponed it in any app", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  postponeSharedDidRenewal({ did: old.did, storage });
  expect(await status()).toEqual({ affected: true, ask: false });
  vi.setSystemTime(Date.now() + 7 * 86_400_000);
  expect(await status()).toEqual({ affected: true, ask: true });
  vi.setSystemTime(Date.now() - 30 * 86_400_000); // the clock was corrected
  expect((await status()).ask).toBe(true);
});

it("changes every app and every plaintext copy, and does not ask again", async () => {
  expect(await signer("tc-news")).toBe(old.did);
  const { identity: { did } } = await renew();
  expect(did).not.toBe(old.did);
  everythingHas(did);
  for (const app of ["tc-chat", "tc-news", "tc-new"]) expect(await signer(app)).toBe(did);
  for (const app of ["tc-storage", "tc-music"]) expect(await plain(app)).toBe(did);
  date.value = "2099-01-01T00:00:00.000Z"; // as if the clock of this device were behind
  expect(await status(did)).toEqual({ affected: false, ask: false });
  expect((await renew()).identity.did).toBe(did); // pressed again in a tab that still holds the old DID
});

it("settles on one DID when tabs renew it at once", async () => {
  const results = await Promise.all(["tc-chat", "tc-storage", "tc-news"].map(app => renew({ app })));
  expect(new Set(results.map(({ identity }) => identity.did)).size).toBe(1);
  everythingHas(results[0]!.identity.did);
});

it.each([true, false])("does not let an app that read the old record write it back, with locks in the app: %s", async locking => {
  // An app that resolves the DID by itself, as in tc-books: the record first, then its mirror.
  let started = () => {};
  const reading = new Promise<void>(resolve => { started = resolve; });
  const resolve = async () => {
    const bytes = await backend.retrieve(KV);
    started();
    await new Promise(done => setTimeout(done, 50));
    storage.setItem("tc-storage-did-identity-v1", decoder.decode(bytes));
  };
  const { locks } = navigator;
  const other = locking ? locks.request("tc-shared-did-identity-v1", {}, () => locks.request("tc-shared-did-identity-cid-v1", {}, resolve))
    : (backend.retrieve.mockImplementationOnce(async () => { const bytes = entry; started(); await new Promise(done => setTimeout(done, 50)); return bytes; }), plain("tc-storage"));
  if (!locking) storage.removeItem("tc-storage-did-identity-v1");
  await reading;
  const { identity: { did } } = await renew();
  await other;
  everythingHas(did);
});

/** Closes the page right after the switch, before any mirror was rewritten. */
async function closeAfterSwitch() {
  backend.retrieve.mockImplementation(async pointer => record()?.did !== old.did && storage.getItem("tc-chat-did-public-v1")?.includes(record()!.did) ? never() : load(pointer));
  void renew();
  await vi.waitFor(() => expect(getStoredPublicDid({ app: "tc-chat", storage })?.did).not.toBe(old.did));
  expect([mirror("tc-storage").did, livetail().did]).toEqual([old.did, old.did]);
  nextPage();
}

it("finishes under the locks of an app that holds them, without waiting", async () => {
  await signer("tc-chat");
  await closeAfterSwitch();
  const did = await navigator.locks.request("tc-shared-did-identity-cid-v1", {}, () => plain("tc-storage"));
  expect(did).not.toBe(old.did);
  everythingHas(did);
  expect(await signer("tc-chat")).toBe(did);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});

it("keeps the old DID everywhere while the shared record cannot be written, and changes everything on the next try", async () => {
  // Only the first write, which checks the store, succeeds.
  backend.store.mockImplementation(full).mockImplementationOnce(save);
  await expect(renew()).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  expect(backend.store.mock.calls.length).toBeGreaterThan(1);
  everythingUnchanged();
  expect(await answers()).toEqual([old.did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
  nextPage();
  expect(await answers()).toEqual([old.did]);
  const { identity: { did } } = await renew();
  expect(did).not.toBe(old.did);
  everythingHas(did);
  expect(await answers()).toEqual([did]);
});

it.each([true, false])("takes the new record back when it could not be confirmed, readable again at once: %s", async readable => {
  let failing = false;
  backend.store.mockImplementation(async bytes => {
    if (didIn(bytes) !== old.did) failing = true;
    else if (failing) { if (!readable) throw new Error("full"); failing = false; }
    return save(bytes);
  });
  backend.retrieve.mockImplementation(async pointer => { if (failing) throw new Error("blocked"); return load(pointer); });
  await expect(renew()).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  expect(await answers()).toEqual([old.did]);
  if (readable) { everythingUnchanged(); return; }
  // The new record was written after all, which nobody could see.
  nextPage();
  const { did } = record()!;
  expect(did).not.toBe(old.did);
  expect(await answers()).toEqual([did]);
  everythingHas(did);
  expect((await renew()).identity.did).toBe(did);
});

it("restores the shared record when the key store fails to switch", async () => {
  const real = FDBDatabase.prototype.transaction;
  vi.spyOn(FDBDatabase.prototype, "transaction").mockImplementation(function (this: InstanceType<typeof FDBDatabase>, ...args) {
    if (record()?.did !== old.did && args[1] === "readwrite") throw new Error("quota");
    return real.apply(this, args);
  });
  await expect(renew()).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  everythingUnchanged();
  expect(await answers()).toEqual([old.did]);
});

it.each(["signer", "plaintext"])("drops the attempt when the page closed before the shared record was written, with a %s app next", async kind => {
  const others = kind === "signer" ? signer : plain;
  backend.store.mockImplementation(async bytes => didIn(bytes) === old.did ? save(bytes) : never());
  void renew();
  await vi.waitFor(() => expect(backend.store).toHaveBeenCalledTimes(2));
  // Another tab meanwhile neither disturbs nor drops it.
  expect(await answers()).toEqual([old.did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("1");
  nextPage();
  expect(await others("tc-storage")).toBe(old.did);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
  everythingUnchanged();
  const { identity: { did } } = await renew();
  everythingHas(did);
  expect(await answers()).toEqual([did]);
});

it.each(["signer", "plaintext"])("switches when the page closed right after the shared record was written, with a %s app next", async kind => {
  backend.store.mockImplementation(async bytes => { await save(bytes); return didIn(bytes) === old.did ? KV : never(); });
  void renew();
  await vi.waitFor(() => expect(record()?.did).not.toBe(old.did));
  expect(mirror("tc-storage").did).toBe(old.did);
  nextPage();
  const { did } = record()!;
  expect(await (kind === "signer" ? signer : plain)("tc-storage")).toBe(did);
  everythingHas(did);
  expect(await answers()).toEqual([did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});

it.each(["signer", "plaintext"])("lets the next page finish when this one closed right after the switch, with a %s app", async kind => {
  await signer("tc-chat");
  await closeAfterSwitch();
  const did = await (kind === "signer" ? signer : plain)("tc-storage");
  expect(did).not.toBe(old.did);
  everythingHas(did);
  expect(await answers()).toEqual([did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});

it.each([["is out of date", load], ["cannot be read", full]])("keeps the new DID after a replacement without a backend while the shared record %s", async (_, retrieve) => {
  const { identity: { did } } = await replaceSharedDid(old.did, async () => undefined, { app: "tc-chat", shareWithLegacyApps: true, storage, indexedDB });
  expect(record()?.did).toBe(old.did);
  backend.store.mockImplementation(full); backend.retrieve.mockImplementation(retrieve);
  expect(await answers()).toEqual([did]);
  // Apps with code of their own prefer the mirrors as long as the pointer is empty.
  expect(storage.getItem(SHARED_IDENTITY_CID_KEY)).toBe("");
  for (const app of ["tc-chat", "tc-storage", "tc-new"]) expect(mirror(app).did).toBe(did);
  // An app that knows nothing of this wrote the old record back to its mirror.
  storage.setItem("tc-storage-did-identity-v1", JSON.stringify(old));
  expect(await plain("tc-storage")).toBe(did);
  nextPage();
  expect(await plain("tc-storage")).toBe(did);
  everythingHas(did);
  expect(await answers()).toEqual([did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});

it("keeps the DID without consent, when withdrawn, and when a store fails", async () => {
  await expect(renew({ agreed: false as never })).rejects.toThrow(TypeError);
  await expect(renew({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  await expect(renew({ backend: undefined })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  await expect(renew({ indexedDB: null })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  backend.store.mockRejectedValueOnce(new Error("full"));
  await expect(renew()).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  backend.retrieve.mockRejectedValue(new Error("blocked"));
  await expect(renew()).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  backend.retrieve.mockImplementation(async pointer => pointer === KV ? entry : undefined);
  everythingUnchanged();
  expect(await signer("tc-chat")).toBe(old.did);
});

it("renews the DID of an app that prefers its own mirror, and leaves another shared DID", async () => {
  const own = { ...await createDidIdentity(), createdAt: OLD };
  storage.setItem("tc-storage-did-identity-v1", JSON.stringify(own));
  const { identity: { did } } = await renew({ app: "tc-storage", did: own.did });
  expect([mirror("tc-storage").did, record()?.did, mirror("tc-chat").did]).toEqual([did, old.did, old.did]);
  await expect(renew({ app: "tc-storage" })).rejects.toThrow(/another DID/);
});

it("leaves Livetail's copy alone when it holds another DID or no key", async () => {
  for (const value of [JSON.stringify(await createDidIdentity()), "{broken", JSON.stringify({ did: old.did })]) {
    storage.setItem(LIVETAIL, value);
    const { did } = record()!;
    expect((await replaceSharedDid(did, async () => undefined, { app: "tc-chat", shareWithLegacyApps: true, backend, storage, indexedDB })).identity.did).not.toBe(did);
    expect(storage.getItem(LIVETAIL)).toBe(value);
    expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
  }
});

it("does not let another app adopt the DID of Livetail's copy", async () => {
  storage.clear(); entry = undefined;
  storage.setItem(LIVETAIL, JSON.stringify(old));
  expect(await plain("tc-chat")).not.toBe(old.did);
});

it.each([true, false])("is not finished before Livetail's copy was rewritten, in a storage that lists its keys: %s", async lists => {
  const { setItem } = storage;
  let failing = true;
  storage.setItem = (key, value) => { if (failing && key === LIVETAIL) throw new Error("quota"); setItem(key, value); };
  const { identity: { did } } = await renew();
  expect([mirror("tc-storage").did, livetail().did]).toEqual([did, old.did]);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("1");
  failing = false;
  nextPage();
  const bare = { getItem: storage.getItem, setItem: storage.setItem };
  expect((await ensureSharedDidIdentity({ app: "tc-storage", backend, storage: lists ? storage : bare })).did).toBe(did);
  everythingHas(did);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});
