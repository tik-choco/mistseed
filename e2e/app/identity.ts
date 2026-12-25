// Page for identity.test.ts.
import "./main.js";
import { storage_add, storage_get, setLogLevel } from "@tik-choco/mistlib-web";
import { createDidIdentity, ensureSharedDidIdentity, nodeStorageBackend, SHARED_IDENTITY_CID_KEY } from "../../src/identity.js";
import { ensureNode } from "../../src/node.js";

const identityPage = {
  /** Stores the record as mistseed 0.4 did. */
  async legacy() {
    await ensureNode();
    const identity = await createDidIdentity(), json = JSON.stringify(identity);
    const cid = await storage_add("tc-shared", new TextEncoder().encode(json));
    localStorage.setItem(SHARED_IDENTITY_CID_KEY, cid);
    localStorage.setItem("identity-check-did-identity-v1", json);
    return { cid, did: identity.did };
  },
  async resolve() { return (await ensureSharedDidIdentity({ app: "identity-check", backend: await nodeStorageBackend() })).did; },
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
