// The grants this browser received from its root, shared by the apps of the origin.
import { GRANT_RESTORE_MS, parseGrant, checkGrant, grantNeedsRenewal, resourceContains, type GrantPurpose, type GrantV1 } from "./grant.js";

const listeners = new Set<() => void>();
function changed(): void { for (const cb of [...listeners]) try { cb(); } catch (error) { console.error("mistseed: grant listener failed", error); } }

export const SHARED_GRANTS_KEY = "tc-shared-did-grants-v1";
const MAX_SAVED = 64;
const MAX_PER_ISSUER = 16;

/** Everything saved, expired grants included. Signatures are not checked. */
export function readSavedGrants(): GrantV1[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(SHARED_GRANTS_KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.flatMap(item => { try { return [parseGrant(item as GrantV1)[0]!]; } catch { return []; } });
  } catch { return []; }
}

/**
 * Adds grants, replacing the ones with the same issuer, receiver, purpose, actions and resource. Keeps the newest 16
 * of an issuer, so that one issuer cannot push out the others. Expired grants stay for 30 days, only to tell the
 * person that this device has to reconnect, and to whom. False when not saved.
 */
export function saveGrants(grants: readonly GrantV1[], now = Date.now()): boolean {
  const key = (g: GrantV1) => JSON.stringify([g.iss, g.aud, g.rel, g.use, g.act, g.res]);
  const added = new Set(grants.map(key));
  const newestFirst = [...readSavedGrants().filter(g => g.exp + GRANT_RESTORE_MS >= now && !added.has(key(g))), ...grants].reverse();
  const perIssuer = new Map<string, number>();
  const all = [...newestFirst.filter(g => g.exp > now), ...newestFirst.filter(g => g.exp <= now)].filter(({ iss }) => {
    const count = (perIssuer.get(iss) ?? 0) + 1;
    perIssuer.set(iss, count);
    return count <= MAX_PER_ISSUER;
  }).slice(0, MAX_SAVED).reverse();
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    storage.setItem(SHARED_GRANTS_KEY, JSON.stringify(all));
  } catch { return false; }
  changed();
  return true;
}

/** The grant for `leaf` that lasts longest, covers `res` and has valid signatures. `res` defaults to everything. */
export async function loadGrantFor(leaf: string, use: GrantPurpose, { res = "*", now = Date.now() }: { res?: string; now?: number } = {}): Promise<GrantV1 | undefined> {
  const usable = readSavedGrants().filter(g => g.aud === leaf && g.use === use && g.rel === "device" && g.exp > now && resourceContains(g.res, res));
  for (const grant of usable.sort((a, b) => b.exp - a.exp)) {
    if ((await checkGrant(grant)).signed.every(Boolean)) return grant;
  }
  return undefined;
}

/** Purposes of `leaf` whose grant has less than half its life left. */
export const grantsToRenew = (leaf: string, now = Date.now()): GrantV1[] =>
  readSavedGrants().filter(g => g.aud === leaf && g.exp > now && grantNeedsRenewal(g, now));

export function clearGrants(): void {
  try { globalThis.localStorage?.removeItem(SHARED_GRANTS_KEY); } catch { /* ignore */ }
  changed();
}

/** Calls back when this page or another tab changed the grants. */
export function subscribeGrants(cb: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === SHARED_GRANTS_KEY || event.key === null) cb(); };
  listeners.add(cb);
  globalThis.addEventListener?.("storage", onStorage);
  return () => { listeners.delete(cb); globalThis.removeEventListener?.("storage", onStorage); };
}
