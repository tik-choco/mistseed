import { createDidIdentity, parseStoredDidIdentity, requestGrants, type DidIdentity, type RequestGrantsOptions } from "./identity/index.js";
import { assertAppName } from "./app-name.js";
import { DEFAULT_LEGACY_KEYS, SHARED_IDENTITY_CID_KEY, mirrorKey, safeLocalStorage, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
import type { GrantV1 } from "./auth/grant.js";
import { saveGrants } from "./auth/grant-store.js";
import { createSharedMistaiNode } from "./mistai-node.js";
import { ensureNode, networkEnabled } from "./node.js";

export * from "./identity/index.js";

export { DEFAULT_LEGACY_KEYS, SHARED_IDENTITY_CID_KEY, type JsonStorage, type SharedStorageBackend } from "./identity-storage.js";
export * from "./identity-signer.js";

export interface StoredIdentityOptions { app: string; storage?: JsonStorage }
export interface SharedIdentityOptions extends StoredIdentityOptions {
  backend?: SharedStorageBackend;
  /** Replaces the default migration list; the app's own mirror is always checked first. */
  legacyKeys?: readonly string[];
}

const encoder = new TextEncoder(), decoder = new TextDecoder();

function readIdentity(storage: JsonStorage | undefined, key: string): DidIdentity | undefined {
  try { return parseStoredDidIdentity(storage?.getItem(key)); } catch { return undefined; }
}

function writeMirror(storage: JsonStorage | undefined, key: string, identity: DidIdentity): void {
  try { storage?.setItem(key, JSON.stringify(identity)); } catch { /* best effort */ }
}

export function getStoredDidIdentity({ app, storage = safeLocalStorage() }: StoredIdentityOptions): DidIdentity | undefined {
  assertAppName(app);
  return readIdentity(storage, mirrorKey(app));
}

/** Shared CID first, then the app mirror and legacy keys, then a fresh DID. */
export async function ensureSharedDidIdentity({ app, backend, storage = safeLocalStorage(), legacyKeys = DEFAULT_LEGACY_KEYS }: SharedIdentityOptions): Promise<DidIdentity> {
  assertAppName(app);
  const mirror = mirrorKey(app);
  if (backend && storage) {
    try {
      const cid = storage.getItem(SHARED_IDENTITY_CID_KEY)?.trim();
      const bytes = cid ? await backend.retrieve(cid) : undefined;
      const existing = bytes && parseStoredDidIdentity(decoder.decode(bytes));
      if (existing) { writeMirror(storage, mirror, existing); return existing; }
    } catch { /* try local migration instead */ }
  }
  let identity: DidIdentity | undefined;
  for (const key of new Set([mirror, ...legacyKeys])) {
    identity = readIdentity(storage, key);
    if (identity) break;
  }
  identity ??= await createDidIdentity();
  if (backend && storage) {
    try {
      const cid = await backend.store(encoder.encode(JSON.stringify(identity)));
      storage.setItem(SHARED_IDENTITY_CID_KEY, cid);
    } catch { /* the mirror remains available */ }
  }
  writeMirror(storage, mirror, identity);
  return identity;
}

export interface NodeStorageOptions { retrieve?: SharedStorageBackend["retrieve"] }

/** Undefined if the node cannot start or networking is disabled. */
export async function nodeStorageBackend({ retrieve }: NodeStorageOptions = {}): Promise<SharedStorageBackend | undefined> {
  if (!networkEnabled()) return undefined;
  try {
    await ensureNode();
    const { storage_add, storage_get } = await import("@tik-choco/mistlib-web");
    return {
      store: async bytes => { await ensureNode(); return storage_add("tc-shared", bytes); },
      retrieve: async cid => {
        try { await ensureNode(); return await (retrieve ?? storage_get)(cid); }
        catch { return undefined; }
      },
    };
  } catch { return undefined; }
}

export interface PairingOptions {
  code: string; leaf: string; app: string; timeoutMs?: number;
  /** Defaults to chat, profile, ai and escrow. Add another purpose only when the person chose it. */
  use?: RequestGrantsOptions["use"];
  /** Defaults to a shared-node handle (`createSharedMistaiNode`). */
  createNode?: RequestGrantsOptions["createNode"];
}

/** Pairs with a device holding the root key (e.g. `mistl key pair`) and saves the grants it gave this device. */
export async function pairWithDevice({ code, leaf, app, timeoutMs, use, createNode = createSharedMistaiNode }: PairingOptions): Promise<GrantV1[]> {
  assertAppName(app);
  const grants = await requestGrants({ code, leaf, app, use, timeoutMs, createNode });
  saveGrants(grants);
  return grants;
}
export const pairWithMistl = pairWithDevice;

export type PairingError = "code" | "timeout" | "rejected" | "network" | "failed";
export function pairingError(error: unknown): PairingError {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "INVALID_PAIRING_CODE" ? "code" : code === "PAIRING_TIMEOUT" ? "timeout"
    : code === "PAIRING_REJECTED" || code === "PAIRING_INVALID_GRANT" ? "rejected"
    : code === "JOIN_FAILED" || /network/i.test(String((error as Error | null)?.message ?? "")) ? "network" : "failed";
}
