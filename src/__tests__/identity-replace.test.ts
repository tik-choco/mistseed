import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issueGrant, issueState, loadGrantFor, saveGrants, StateStore } from "../auth/index.js";
import { createDidIdentity, DID_KEY_DB, ensureSharedDidIdentity, ensureSharedDidSigner, getStoredPublicDid, IdentityError, pairAsNewDevice, requestGrants,
  SHARED_IDENTITY_CID_KEY, type DidIdentity, type PairAsNewDeviceOptions } from "../identity.js";
import { memoryStorage } from "./fixtures.js";

vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));
vi.mock("../identity/pairing.js", async importOriginal => ({ ...await importOriginal<typeof import("../identity/pairing.js")>(), requestGrants: vi.fn() }));

let storage: Storage, indexedDB: IDBFactory, store: StateStore, root: DidIdentity;
const open = (app: string, more = {}) => ensureSharedDidSigner({ app, shareWithLegacyApps: false, storage, indexedDB, ...more });
const didOf = async (app: string) => (await open(app)).identity.did;
const replace = (leaf: string, more: Partial<PairAsNewDeviceOptions> = {}) =>
  pairAsNewDevice({ code: "x", app: "tc-chat", leaf, store, agreed: true, shareWithLegacyApps: false, storage, indexedDB, ...more });
const grant = (aud: string) => issueGrant(root, { aud, rel: "device", use: "chat", res: "*" });

/** Pairs `leaf` and lets the root remove it. */
async function remove(leaf: string): Promise<void> {
  saveGrants([await grant(leaf)]);
  store.addKnownRoot(root.did);
  await store.add(await issueState(root, undefined, { revokeDevices: [{ did: leaf }] }));
}
function storedKeys(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DID_KEY_DB, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const keys = request.result.transaction("keys").objectStore("keys").getAllKeys();
      keys.onsuccess = () => { request.result.close(); resolve(keys.result as string[]); };
    };
  });
}

beforeEach(async () => {
  storage = memoryStorage(); indexedDB = new IDBFactory(); store = new StateStore(); root = await createDidIdentity();
  vi.stubGlobal("localStorage", storage);
  vi.mocked(requestGrants).mockReset().mockImplementation(async ({ leaf }) => [await grant(leaf)]);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("replaces the DID in every app that used it and keeps the old key", async () => {
  const old = await didOf("tc-chat"), other = await createDidIdentity();
  expect(await didOf("tc-news")).toBe(old);
  storage.setItem("tc-own-did-identity-v1", JSON.stringify(other));
  expect(await didOf("tc-own")).toBe(other.did);
  await remove(old);
  const { identity: { did } } = await replace(old);
  expect(did).not.toBe(old);
  expect([await didOf("tc-chat"), await didOf("tc-news"), await didOf("tc-new"), await didOf("tc-own")]).toEqual([did, did, did, other.did]);
  expect(getStoredPublicDid({ app: "tc-news", storage })?.did).toBe(did);
  expect((await loadGrantFor(did, "chat"))?.iss).toBe(root.did);
  expect(await storedKeys()).toContain(old);
  // Pressed again in a tab that still holds the old DID.
  expect((await replace(old)).identity.did).toBe(did);
  expect(requestGrants).toHaveBeenCalledOnce();
});

it("follows the replacement from a plaintext mirror that is opened later", async () => {
  const old = await createDidIdentity();
  for (const app of ["tc-chat", "tc-late"]) storage.setItem(`${app}-did-identity-v1`, JSON.stringify(old));
  await didOf("tc-chat");
  await remove(old.did);
  const { identity } = await replace(old.did);
  expect(await didOf("tc-late")).toBe(identity.did);
  expect(await didOf("tc-late")).toBe(identity.did);
});

it.each([true, false])("changes apps that read only plaintext, with a backend: %s", async withBackend => {
  const old = await createDidIdentity(), records = new Map([["cid-old", new TextEncoder().encode(JSON.stringify(old))]]);
  const backend = { store: async (bytes: Uint8Array) => { records.set("cid-new", new Uint8Array(bytes)); return "cid-new"; }, retrieve: async (cid: string) => records.get(cid) };
  for (const app of ["tc-chat", "tc-storage"]) storage.setItem(`${app}-did-identity-v1`, JSON.stringify(old));
  storage.setItem(SHARED_IDENTITY_CID_KEY, "cid-old");
  await didOf("tc-chat");
  await remove(old.did);
  const { identity } = await replace(old.did, { shareWithLegacyApps: true, backend: withBackend ? backend : undefined });
  expect(storage.getItem(SHARED_IDENTITY_CID_KEY)).toBe(withBackend ? "cid-new" : "");
  // Without a backend nothing else would name the blocks of the old record any more.
  if (!withBackend) expect(storage.getItem("tc-shared-did-identity-old-cids-v1")).toBe("cid-old");
  for (const app of ["tc-storage", "tc-unseen"]) expect((await ensureSharedDidIdentity({ app, backend, storage })).did).toBe(identity.did);
});

it("changes nothing when pairing fails or is withdrawn", async () => {
  const old = await didOf("tc-chat"), abort = new AbortController();
  await remove(old);
  vi.mocked(requestGrants).mockRejectedValueOnce(new IdentityError("PAIRING_REJECTED", "x"));
  await expect(replace(old)).rejects.toMatchObject({ code: "PAIRING_REJECTED" });
  let leaf = "", answer = () => {};
  vi.mocked(requestGrants).mockImplementationOnce(async options => { leaf = options.leaf; await new Promise<void>(resolve => { answer = resolve; }); return [await grant(leaf)]; });
  const withdrawn = expect(replace(old, { signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(leaf).not.toBe(""));
  abort.abort();
  await withdrawn;
  answer();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await loadGrantFor(leaf, "chat")).toBeUndefined();
  expect([await didOf("tc-chat"), await storedKeys()]).toEqual([old, [old]]);
});

it("uses no pairing code when the shared record cannot be written, and keeps the DID when that fails after pairing", async () => {
  const old = await createDidIdentity(), KV = "kv:tc-shared-did-identity-v1", encoder = new TextEncoder();
  let entry = encoder.encode(JSON.stringify(old)), full = true;
  const backend = { store: async (bytes: Uint8Array) => { if (full) throw new Error("full"); entry = new Uint8Array(bytes); return KV; }, retrieve: async () => entry };
  vi.stubGlobal("indexedDB", indexedDB);
  storage.setItem(SHARED_IDENTITY_CID_KEY, KV);
  for (const app of ["tc-chat", "tc-storage"]) storage.setItem(`${app}-did-identity-v1`, JSON.stringify(old));
  const share = { shareWithLegacyApps: true, backend };
  const dids = async () => [...new Set([(await open("tc-chat", share)).identity.did, (await ensureSharedDidIdentity({ app: "tc-storage", backend, storage })).did,
    JSON.parse(new TextDecoder().decode(entry)).did, ...["tc-chat", "tc-storage"].map(app => JSON.parse(storage.getItem(`${app}-did-identity-v1`)!).did)])];
  await open("tc-chat", share);
  await remove(old.did);
  await expect(replace(old.did, share)).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  expect(requestGrants).not.toHaveBeenCalled();
  full = false;
  vi.mocked(requestGrants).mockImplementationOnce(async ({ leaf }) => { full = true; return [await grant(leaf)]; });
  await expect(replace(old.did, share)).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  expect([await dids(), await storedKeys()]).toEqual([[old.did], [old.did]]);
  full = false;
  const { identity: { did } } = await replace(old.did, share);
  expect(did).not.toBe(old.did);
  expect(await dids()).toEqual([did]);
});

it("settles on one DID when two tabs replace it at once", async () => {
  const old = await didOf("tc-chat");
  await remove(old);
  const [a, b] = await Promise.all([replace(old), replace(old, { app: "tc-news" })]);
  expect(a.identity.did).toBe(b.identity.did);
  expect((await storedKeys()).sort()).toEqual([old, a.identity.did].sort());
});

it("needs consent and a removed device", async () => {
  const old = await didOf("tc-chat");
  await expect(replace(old)).rejects.toThrow(TypeError);
  await remove(old);
  await expect(replace(old, { agreed: false as never })).rejects.toThrow(TypeError);
  await expect(replace(old, { indexedDB: null })).rejects.toMatchObject({ code: "KEY_STORE_UNAVAILABLE" });
  expect(requestGrants).not.toHaveBeenCalled();
  expect(await didOf("tc-chat")).toBe(old);
});
