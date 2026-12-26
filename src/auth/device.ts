// Whether this device still counts as its root's, for telling the person. Never a permission.
import { readSavedGrants } from "./grant-store.js";
import { GRANT_PURPOSES, GRANT_RESTORE_MS, grantNeedsRenewal, type GrantPurpose, type GrantRestore, type GrantV1 } from "./grant.js";
import type { ReopenState } from "./message.js";
import type { StateStore } from "./state.js";

/**
 * - `none`: never paired for these purposes
 * - `active`: nothing to show
 * - `expiring`: less than half of the time is left and the root is not reachable to renew it
 * - `expired`: others no longer see this device as the person
 * - `revoked`: the root removed this device, for good
 * - `replaced`: the root key itself was replaced by another
 */
export type DeviceState = "none" | "active" | "expiring" | "expired" | "revoked" | "replaced";

export interface DeviceStatus {
  readonly state: DeviceState;
  /** The DID that this device acts for, or did. */
  readonly root?: string;
  /** When the first of the purposes in this state ends, or ended. */
  readonly exp?: number;
  /** For `expired`: what brings every expired purpose back. A root may still refuse, e.g. a deliberately short grant. */
  readonly restore?: GrantRestore;
  /** The root's reply to a tunnel request in this room. Only a new grant restores access. */
  readonly reopen?: ReopenState;
  /** The purposes in this state. */
  readonly uses: readonly GrantPurpose[];
}

export interface DeviceStatusOptions {
  /** The purposes that the app needs. Those never granted are left out. Defaults to `chat` and `profile`. */
  uses?: readonly GrantPurpose[];
  /** Without it a revocation is not noticed. */
  store?: StateStore;
  /** Whether an authenticated session with the root is open. */
  rootReachable?: boolean;
  now?: number;
}

const RESTORES: readonly GrantRestore[] = ["auto", "confirm", "pair"];

function restoreOf(grant: GrantV1, revoked: boolean, now: number): GrantRestore {
  return revoked || now - grant.exp > GRANT_RESTORE_MS ? "pair" : GRANT_PURPOSES[grant.use].restore;
}

/** The root that most recently gave `leaf` a device grant. */
export function rootOfDevice(leaf: string): string | undefined {
  const own = readSavedGrants().filter(g => g.aud === leaf && g.rel === "device");
  return own.reduce<GrantV1 | undefined>((a, b) => !a || b.nbf >= a.nbf ? b : a, undefined)?.iss;
}

/** The state of the grants saved for `leaf`. Ask again after a change and about once a minute. */
export function deviceStatus(leaf: string, options: DeviceStatusOptions = {}): DeviceStatus {
  const { uses = ["chat", "profile"], store, rootReachable = false, now = Date.now() } = options;
  const root = rootOfDevice(leaf);
  if (!root) return { state: "none", uses: [] };
  const state = store?.get(root);
  if (state?.revokedDevices.has(leaf)) return { state: "revoked", root, uses };
  if (store && store.succession(root).retiredAt !== null) return { state: "replaced", root, uses };

  const own = readSavedGrants().filter(g => g.aud === leaf && g.rel === "device" && g.iss === root);
  const isRevoked = (g: GrantV1) => !!state && (state.overflow || state.revokedGrants.has(g.id));
  const found: { use: GrantPurpose; grant: GrantV1; state: "active" | "expiring" | "expired" }[] = [];
  for (const use of uses) {
    const grants = own.filter(g => g.use === use).sort((a, b) => Number(isRevoked(a)) - Number(isRevoked(b)) || b.exp - a.exp);
    const grant = grants[0];
    if (!grant) continue;
    const over = isRevoked(grant) || grant.exp <= now;
    found.push({ use, grant, state: over ? "expired" : grantNeedsRenewal(grant, now) && !rootReachable ? "expiring" : "active" });
  }
  const worst = (["expired", "expiring", "active"] as const).find(s => found.some(f => f.state === s));
  if (!worst) return { state: "none", root, uses: [] };
  const affected = found.filter(f => f.state === worst);
  return {
    state: worst, root, exp: Math.min(...affected.map(f => f.grant.exp)), uses: affected.map(f => f.use),
    ...(worst === "expired" ? { restore: RESTORES[Math.max(...affected.map(f => RESTORES.indexOf(restoreOf(f.grant, isRevoked(f.grant), now))))]! } : {}),
  };
}
