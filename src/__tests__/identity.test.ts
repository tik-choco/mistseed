import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDidIdentity, DEFAULT_LEGACY_KEYS, ensureSharedDidIdentity, getStoredDidIdentity, nodeStorageBackend, pairWithDevice, pairWithMistl, pairingError, requestDelegation, SHARED_DELEGATION_KEY, SHARED_IDENTITY_CID_KEY, signDelegation, signStringWithDidIdentity, verifyStringWithDid } from "../identity.js";
import { ensureNode, networkEnabled } from "../node.js";
import { createSharedMistaiNode } from "../mistai-node.js";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { memoryStorage } from "./fixtures.js";

vi.mock("../node.js", () => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(() => true) }));
vi.mock("../mistai-node.js", () => ({ createSharedMistaiNode: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: vi.fn(), storage_get: vi.fn() }));
vi.mock("../identity/pairing.js", async importOriginal => ({
  ...await importOriginal<typeof import("../identity/pairing.js")>(), requestDelegation: vi.fn(),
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
    expect(backend.retrieve).toHaveBeenCalledExactlyOnceWith(cid);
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

  it("preserves a migrated identity when backend writes fail", async () => {
    const storage = memoryStorage(), backend = memoryBackend(), identity = await createDidIdentity();
    storage.setItem("tc-news-did-identity-v1", JSON.stringify(identity)); backend.store.mockRejectedValue(new Error("blocked"));
    expect(await ensureSharedDidIdentity({ app, backend, storage })).toEqual(identity);
    expect(getStoredDidIdentity({ app, storage })).toEqual(identity); expect(storage.getItem(cidKey)).toBeNull();
  });

  it("survives throwing storage reads and writes", async () => {
    const storage = { getItem: vi.fn(() => { throw new Error("blocked"); }), setItem: vi.fn(() => { throw new Error("blocked"); }) };
    const backend = memoryBackend();
    expect(getStoredDidIdentity({ app, storage })).toBeUndefined();
    expect((await ensureSharedDidIdentity({ app, backend, storage })).did).toMatch(/^did:key:z/);
  });
});

describe("node storage backend", () => {
  it("uses the shared node and storage namespace for both operations", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    vi.mocked(storage_add).mockResolvedValue("cid"); vi.mocked(storage_get).mockResolvedValue(bytes);
    const backend = await nodeStorageBackend(); expect(backend).toBeDefined();
    expect(await backend!.store(bytes)).toBe("cid"); expect(storage_add).toHaveBeenCalledExactlyOnceWith("tc-shared", bytes);
    expect(await backend!.retrieve("cid")).toEqual(bytes); expect(storage_get).toHaveBeenCalledExactlyOnceWith("cid");
    expect(ensureNode).toHaveBeenCalledTimes(3);
  });

  it("routes retrieval through an injected queue instead of storage_get", async () => {
    const bytes = Uint8Array.of(4), retrieve = vi.fn(async () => bytes);
    const backend = await nodeStorageBackend({ retrieve });
    expect(await backend!.retrieve("cid")).toEqual(bytes); expect(retrieve).toHaveBeenCalledExactlyOnceWith("cid");
    expect(storage_get).not.toHaveBeenCalled(); expect(ensureNode).toHaveBeenCalledTimes(2);
  });

  it("returns undefined when offline or when the node cannot start", async () => {
    vi.mocked(networkEnabled).mockReturnValue(false);
    expect(await nodeStorageBackend()).toBeUndefined(); expect(ensureNode).not.toHaveBeenCalled();
    vi.mocked(networkEnabled).mockReturnValue(true); vi.mocked(ensureNode).mockRejectedValue(new Error("failed"));
    expect(await nodeStorageBackend()).toBeUndefined();
  });

  it("absorbs read failures, rejects writes, and rechecks the node on each operation", async () => {
    const backend = await nodeStorageBackend();
    vi.mocked(storage_get).mockRejectedValue(new Error("get blocked"));
    expect(await backend!.retrieve("cid")).toBeUndefined();
    vi.mocked(storage_add).mockRejectedValue(new Error("add blocked"));
    await expect(backend!.store(new Uint8Array())).rejects.toThrow("add blocked");
    vi.mocked(storage_get).mockClear(); vi.mocked(ensureNode).mockRejectedValue(new Error("offline"));
    expect(await backend!.retrieve("cid")).toBeUndefined(); expect(storage_get).not.toHaveBeenCalled();
  });
});

describe("device pairing", () => {
  it("uses a caller-supplied node factory and keeps pairWithMistl as an alias", async () => {
    const root = await createDidIdentity(), leaf = await createDidIdentity(), delegation = await signDelegation(root, leaf.did);
    vi.mocked(requestDelegation).mockResolvedValue(delegation);
    const createNode = vi.fn(), options = { code: "1234-5678-9ABC-DEFG", leaf: leaf.did, app, createNode };
    expect(pairWithMistl).toBe(pairWithDevice);
    expect(await pairWithDevice(options)).toEqual(delegation);
    expect(requestDelegation).toHaveBeenCalledExactlyOnceWith({ ...options, timeoutMs: undefined });
    await expect(pairWithDevice({ ...options, app: "" })).rejects.toThrow();
  });

  it("pairs through the shared-node factory by default and saves the result", async () => {
    const root = await createDidIdentity(), leaf = await createDidIdentity(), delegation = await signDelegation(root, leaf.did);
    vi.mocked(requestDelegation).mockResolvedValue(delegation);
    const options = { code: "1234-5678-9ABC-DEFG", leaf: leaf.did, app, timeoutMs: 5000 };
    expect(await pairWithMistl(options)).toEqual(delegation);
    expect(requestDelegation).toHaveBeenCalledExactlyOnceWith({ ...options, createNode: createSharedMistaiNode });
    expect(SHARED_DELEGATION_KEY).toBe("tc-shared-did-delegation-v1");
    expect(JSON.parse(localStorage.getItem(SHARED_DELEGATION_KEY)!)).toEqual(delegation);
  });

  it("maps pairing errors to stable categories", () => {
    for (const [code, expected] of [["INVALID_PAIRING_CODE", "code"], ["PAIRING_TIMEOUT", "timeout"], ["PAIRING_REJECTED", "rejected"], ["PAIRING_INVALID_DELEGATION", "rejected"], ["JOIN_FAILED", "network"], ["other", "failed"]]) {
      expect(pairingError({ code })).toBe(expected);
    }
    expect(pairingError(new Error("Networking is disabled"))).toBe("network"); expect(pairingError(null)).toBe("failed");
  });
});
