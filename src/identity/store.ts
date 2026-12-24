import { parseDelegation, type DelegationV1 } from "./delegation.js";

export const SHARED_DELEGATION_KEY = "tc-shared-did-delegation-v1";

/** A delegation that an older version saved. It is no longer accepted: ask the person to pair again. */
export function loadDelegation(): DelegationV1 | undefined {
  try {
    const storage = globalThis.localStorage;
    if (storage) return parseDelegation(storage.getItem(SHARED_DELEGATION_KEY));
  } catch { /* storage unavailable */ }
  return undefined;
}

export function clearDelegation(): void {
  try { globalThis.localStorage?.removeItem(SHARED_DELEGATION_KEY); } catch { /* ignore */ }
}
