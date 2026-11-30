// `user-profile` topic of the same-origin shared bus (user-profile-v2.md, "同一オリジンでの共有").
// SharedRecord.cid is the CID of the latest signed tc:profile envelope JSON; meta is always {}.
import { createSharedBus, type SharedBus, type SharedRecord } from "../bus.js";

export const USER_PROFILE_TOPIC = "user-profile";
/** localStorage key written by the bus for the topic (the legacy tc-shared-profile-v1 is not reused). */
export const USER_PROFILE_STORAGE_KEY = "tc-shared-user-profile-v1";
const DEFAULT_APP = "mistseed";

export type SharedProfileOptions = {
  /** Reuse an existing bus. Takes precedence over `app`. */
  bus?: SharedBus;
  /** App name recorded in SharedRecord.from (informational, not authentication). Default "mistseed". */
  app?: string;
};
const busOf = (options: SharedProfileOptions): SharedBus => options.bus ?? createSharedBus(options.app ?? DEFAULT_APP);
const usable = (record: SharedRecord | null): record is SharedRecord => record !== null && record.cid !== "";

/**
 * Announces the CID of the latest signed, size-checked tc:profile envelope (stored by the caller beforehand).
 * Throws on an empty CID.
 */
export function publishSharedProfile(cid: string, options: SharedProfileOptions = {}): void {
  if (typeof cid !== "string" || cid === "") throw new TypeError("publishSharedProfile: cid must be a non-empty string");
  busOf(options).publish(USER_PROFILE_TOPIC, cid, {});
}

/**
 * The current pointer, or null when absent, unreadable or empty. It is only a hint: resolve the CID,
 * verify the envelope and its personId yourself, and keep the previous verified state on any failure.
 */
export function readSharedProfile(options: SharedProfileOptions = {}): SharedRecord | null {
  const record = busOf(options).read(USER_PROFILE_TOPIC);
  return usable(record) ? record : null;
}

/** Calls back with each non-empty pointer update (may repeat, e.g. via local event and BroadcastChannel); returns unsubscribe. */
export function subscribeSharedProfile(callback: (record: SharedRecord) => void, options: SharedProfileOptions = {}): () => void {
  return busOf(options).subscribe(USER_PROFILE_TOPIC, record => { if (usable(record)) callback(record); });
}
