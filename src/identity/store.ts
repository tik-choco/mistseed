import { parseDelegation, verifyDelegation, type DelegationV1 } from "./delegation.js";

export const SHARED_DELEGATION_KEY = "tc-shared-did-delegation-v1";

export function loadDelegation(): DelegationV1 | undefined {
  try {
    const storage = globalThis.localStorage;
    if (storage) return parseDelegation(storage.getItem(SHARED_DELEGATION_KEY));
  } catch { /* storage unavailable */ }
  return undefined;
}

export function saveDelegation(delegation: DelegationV1): void {
  try { globalThis.localStorage?.setItem(SHARED_DELEGATION_KEY, JSON.stringify(delegation)); } catch { /* not persisted */ }
}

export function clearDelegation(): void {
  try { globalThis.localStorage?.removeItem(SHARED_DELEGATION_KEY); } catch { /* ignore */ }
}

/** Returns the stored delegation only if it verifies for `leaf`; never clears another leaf's value. */
export async function loadDelegationFor(leaf: string): Promise<DelegationV1 | undefined> {
  const stored = loadDelegation();
  if (!stored) return undefined;
  return (await verifyDelegation(stored, { leaf })) ? stored : undefined;
}

/** Cross-tab `storage` events for the shared key; delivers the parsed, unverified value. */
export function subscribeDelegation(cb: (delegation: DelegationV1 | undefined) => void): () => void {
  function onStorageEvent(event: StorageEvent): void {
    if (event.key !== SHARED_DELEGATION_KEY) return;
    cb(loadDelegation());
  }
  window.addEventListener("storage", onStorageEvent);
  return () => window.removeEventListener("storage", onStorageEvent);
}
