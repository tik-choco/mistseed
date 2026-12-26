import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity, ensureSharedDidIdentity, ensureSharedDidSigner, postponeSharedDidRenewal, renewSharedDid, sharedDidRenewal,
  SHARED_IDENTITY_CID_KEY, type DidIdentity, type RenewSharedDidOptions } from "../identity.js";
import { memoryStorage } from "./fixtures.js";

const date = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("../identity-renewal-date.js", () => ({ get RENEW_DIDS_CREATED_BEFORE() { return date.value; } }));
vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));

const KV = "kv:tc-shared-did-identity-v1", OLD = "2026-01-01T00:00:00.000Z", encoder = new TextEncoder(), decoder = new TextDecoder();
let storage: Storage, indexedDB: IDBFactory, entry: Uint8Array | undefined, old: DidIdentity;
const backend = {
  store: vi.fn(async (bytes: Uint8Array) => { entry = bytes.slice(); return KV; }),
  retrieve: vi.fn(async (pointer: string) => pointer === KV ? entry : undefined),
};
const record = () => entry && JSON.parse(decoder.decode(entry)) as DidIdentity;
const mirror = (app: string) => JSON.parse(storage.getItem(`${app}-did-identity-v1`)!) as DidIdentity;
const renew = (more: Partial<RenewSharedDidOptions> = {}) => renewSharedDid({ app: "tc-chat", did: old.did, agreed: true, backend, storage, indexedDB, ...more });
const status = (did = old.did) => sharedDidRenewal({ did, backend, storage });
const signer = async (app: string) => (await ensureSharedDidSigner({ app, backend, storage, indexedDB, shareWithLegacyApps: true })).identity.did;
const plain = async (app: string) => (await ensureSharedDidIdentity({ app, backend, storage })).did;
/** Nothing of the old private key is left in plaintext. */
const everythingHas = (did: string) => {
  expect(storage.getItem(SHARED_IDENTITY_CID_KEY)).toBe(KV);
  for (const identity of [record(), mirror("tc-chat"), mirror("tc-storage")]) expect(identity?.did).toBe(did);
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
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  vi.stubGlobal("localStorage", storage); vi.stubGlobal("indexedDB", indexedDB);
  entry = encoder.encode(JSON.stringify(old)); storage.setItem(SHARED_IDENTITY_CID_KEY, KV);
  for (const app of ["tc-chat", "tc-storage"]) storage.setItem(`${app}-did-identity-v1`, JSON.stringify(old));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("asks only for a DID that is older than the date or has none", async () => {
  expect(await status()).toEqual({ affected: true, ask: true });
  expect(await status("did:key:other")).toEqual({ affected: false, ask: false });
  const { createdAt: _, ...noDate } = old, fresh = { ...old, createdAt: "2026-06-01T00:00:00.000Z" };
  const set = (shared: object, copies: object) => {
    entry = encoder.encode(JSON.stringify(shared));
    for (const app of ["tc-chat", "tc-storage"]) storage.setItem(`${app}-did-identity-v1`, JSON.stringify(copies));
  };
  set(fresh, fresh);
  expect(await status()).toEqual({ affected: false, ask: false });
  // Another app filled in the date of its copies.
  for (const shared of [noDate, { ...old, createdAt: "1970-01-01T00:00:00.000Z" }, { ...old, createdAt: "?" }]) { set(shared, fresh); expect((await status()).affected).toBe(true); }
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
  for (const identity of [record(), mirror("tc-chat"), mirror("tc-storage")]) expect(identity).toEqual(old);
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

it("finishes under the locks of an app that holds them, without waiting", async () => {
  let writes = 0;
  backend.store.mockImplementation(async bytes => { if (++writes > 1) throw new Error("closed"); entry = bytes.slice(); return KV; });
  await renew();
  expect(record()?.did).toBe(old.did);
  backend.store.mockImplementation(async bytes => { entry = bytes.slice(); return KV; });
  const did = await navigator.locks.request("tc-shared-did-identity-cid-v1", {}, () => plain("tc-storage"));
  expect(did).not.toBe(old.did);
  everythingHas(did);
  expect(await signer("tc-chat")).toBe(did);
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

it.each(["signer", "plaintext"])("lets the next page finish when this one closed right after the switch, with a %s app", async kind => {
  let writes = 0;
  // The first write checks that the store works. Then the page is gone.
  backend.store.mockImplementation(async bytes => { if (++writes > 1) throw new Error("closed"); entry = bytes.slice(); return KV; });
  await renew();
  expect(record()?.did).toBe(old.did);
  expect(mirror("tc-storage").did).toBe(old.did);
  backend.store.mockImplementation(async bytes => { entry = bytes.slice(); return KV; });
  const did = await (kind === "signer" ? signer : plain)("tc-storage");
  expect(did).not.toBe(old.did);
  everythingHas(did);
  expect(await signer("tc-chat")).toBe(did);
  expect(storage.getItem("tc-shared-did-unfinished-v1")).toBe("");
});

it("renews the DID of an app that prefers its own mirror, and leaves another shared DID", async () => {
  const own = { ...await createDidIdentity(), createdAt: OLD };
  storage.setItem("tc-storage-did-identity-v1", JSON.stringify(own));
  const { identity: { did } } = await renew({ app: "tc-storage", did: own.did });
  expect([mirror("tc-storage").did, record()?.did, mirror("tc-chat").did]).toEqual([did, old.did, old.did]);
  await expect(renew({ app: "tc-storage" })).rejects.toThrow(/another DID/);
});
