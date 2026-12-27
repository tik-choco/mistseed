// Page for identity.test.ts.
import "./main.js";
import { storage_add, storage_get, storage_kv_set, setLogLevel } from "@tik-choco/mistlib-web";
import { createDidIdentity, ensureSharedDidIdentity, nodeStorageBackend, renewSharedDid, sharedDidRenewal, SHARED_IDENTITY_CID_KEY } from "../../src/identity.js";
import { localFileCid } from "../../src/local-blocks.js";
import { ensureNode } from "../../src/node.js";

const identityPage = {
  /** Stores the record as mistseed 0.4 did. */
  async legacy() {
    await ensureNode();
    const identity = { ...await createDidIdentity(), createdAt: "2026-01-01T00:00:00.000Z" }, json = JSON.stringify(identity);
    const cid = await storage_add("tc-shared", new TextEncoder().encode(json));
    localStorage.setItem(SHARED_IDENTITY_CID_KEY, cid);
    localStorage.setItem("identity-check-did-identity-v1", json);
    return { cid, did: identity.did };
  },
  /** What 0.4.4 left when it could not delete the blocks. */
  async leftover() {
    const { did } = await this.legacy();
    await storage_kv_set("tc-shared-did-identity-v1", new TextEncoder().encode(localStorage.getItem("identity-check-did-identity-v1")!));
    localStorage.setItem(SHARED_IDENTITY_CID_KEY, "kv:tc-shared-did-identity-v1");
    return did;
  },
  /** The CIDs of files of these sizes: from mistlib, and as mistseed computes them. */
  async cids(sizes: number[]) {
    await ensureNode();
    return Promise.all(sizes.map(async size => {
      const bytes = new Uint8Array(size).fill(97);
      return [await storage_add("tc-shared", bytes), await localFileCid("tc-shared", bytes)];
    }));
  },
  /** Stores data that peers may read. */
  async share(text: string) { return storage_add("check", new TextEncoder().encode(text)); },
  async dropBlocks() { await (await navigator.storage.getDirectory()).removeEntry("mistlib-blocks", { recursive: true }); },
  /** The names of stored blocks that contain a private key. */
  async keyBlocks() {
    const names: string[] = [];
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("mistlib-blocks", { create: true });
    for await (const [name, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries()) {
      if ((await (await handle.getFile()).text()).includes("privateKeyPkcs8")) names.push(name);
    }
    return names;
  },
  /** Whether a plaintext copy of the private key of `did` is in localStorage or the shared record. */
  async holds(did: string) {
    const record = await (await nodeStorageBackend())!.retrieve(localStorage.getItem(SHARED_IDENTITY_CID_KEY)!);
    return [...Object.values(localStorage) as string[], new TextDecoder().decode(record)].some(text => text.includes(did) && text.includes("privateKeyPkcs8"));
  },
  async renewal(did: string) { return sharedDidRenewal({ did, backend: await nodeStorageBackend() }); },
  async renew(did: string) { return (await renewSharedDid({ app: "identity-check", did, agreed: true, backend: await nodeStorageBackend() })).identity.did; },
  async resolve(app = "identity-check") { return (await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })).did; },
  pointer: () => localStorage.getItem(SHARED_IDENTITY_CID_KEY),
  setPointer: (value: string) => localStorage.setItem(SHARED_IDENTITY_CID_KEY, value),
  /** Logs every QUERY that a peer sends. Before the node starts. */
  watch: () => setLogLevel("debug"),
  /** Reads a file by its CID. */
  async fetch(cid: string) {
    try {
      const bytes = await Promise.race([storage_get(cid), new Promise<undefined>(resolve => setTimeout(resolve, 20_000))]);
      return bytes ? new TextDecoder().decode(bytes) : null;
    } catch { return null; }
  },
};
declare global { interface Window { identityPage: typeof identityPage } }
window.identityPage = identityPage;
