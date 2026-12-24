import { canonicalJson } from "../envelope/json.js";
import { signStringWithDidIdentity, type DidIdentity, type DidSigner } from "../identity/didKey.js";
import { AuthError, check, signRecord, verifyRecord } from "./common.js";
import { parseState, stateDigest, STATE_DOMAIN, type StateDevice, type StateV1 } from "./state.js";

export interface StateChanges {
  /** Adds devices; an existing one keeps its `added`. No device names: everyone who gets the record sees this list. */
  addDevices?: readonly { did: string; kind: "browser" | "native" }[];
  /** Removes devices without revoking them, e.g. one whose grants simply ran out. */
  removeDevices?: readonly string[];
  /** Cannot be undone. `at` (default now) is the time from which the device is not trusted. */
  revokeDevices?: readonly { did: string; at?: number }[];
  /** Cannot be undone. */
  revokeGrants?: readonly { id: string; at?: number }[];
  /** nextRootCommitment of a prepared key. Once set it cannot be changed. */
  next?: string;
  /** Grant IDs that have expired, whose revocation need not be repeated. Never those of file-sign or agreement. */
  dropExpiredGrants?: readonly string[];
}

const sorted = <T extends object, K extends keyof T>(items: Iterable<T>, key: K) => [...items].sort((a, b) => a[key] < b[key] ? -1 : 1);

async function sign(signer: DidIdentity | DidSigner, body: Omit<StateV1, "sig">): Promise<StateV1> {
  const draft = parseState({ ...body, sig: "A".repeat(86) }); // refuse what receivers would refuse
  return { ...draft, sig: await signRecord(signer, STATE_DOMAIN, body) };
}

/**
 * Signs the record after `previous` (omit it only for a root that has never issued one). Two records with
 * the same number look like a stolen key, so issue from one place and save the result before sending it.
 */
export async function issueState(signer: DidIdentity | DidSigner, previous: StateV1 | undefined, changes: StateChanges = {}, now = Date.now()): Promise<StateV1> {
  check(!previous || previous.root === signer.did, "root");
  const ts = Math.max(now, previous?.ts ?? 0);
  const next = changes.next ?? previous?.next ?? null;
  if (previous?.next && next !== previous.next) throw new AuthError("next", "The next root key is already fixed");

  const goneDevices = new Map(previous?.revoked.devices.map(d => [d.did, d.at]));
  const goneGrants = new Map(previous?.revoked.grants.map(g => [g.id, g.at]));
  for (const id of changes.dropExpiredGrants ?? []) goneGrants.delete(id);
  for (const { did, at = ts } of changes.revokeDevices ?? []) goneDevices.set(did, Math.min(at, goneDevices.get(did) ?? Infinity));
  for (const { id, at = ts } of changes.revokeGrants ?? []) goneGrants.set(id, Math.min(at, goneGrants.get(id) ?? Infinity));

  const devices = new Map<string, StateDevice>(previous?.devices.map(d => [d.did, d]));
  for (const { did, kind } of changes.addDevices ?? []) {
    if (goneDevices.has(did)) throw new AuthError("revoked", "A revoked device cannot be added again; it needs a new key");
    devices.set(did, { did, kind, added: devices.get(did)?.added ?? ts });
  }
  for (const did of [...changes.removeDevices ?? [], ...goneDevices.keys()]) devices.delete(did);

  return sign(signer, {
    t: "mist-state", v: 1, root: signer.did, seq: (previous?.seq ?? 0) + 1, ts, prev: previous ? await stateDigest(previous) : null,
    next, pred: previous?.pred ?? null, devices: sorted(devices.values(), "did"),
    revoked: {
      devices: sorted([...goneDevices].map(([did, at]) => ({ did, at })), "did"),
      grants: sorted([...goneGrants].map(([id, at]) => ({ id, at })), "id"),
    },
  });
}

/**
 * The first record of a prepared next root key, taking over from `predecessor` as of `at`. It stops the
 * old root everywhere the old `next` was seen. Permissions do not move: issue new grants.
 */
export async function issueSuccession(newRoot: DidIdentity | DidSigner, options: { predecessor: string; at: number; next?: string }, now = Date.now()): Promise<StateV1> {
  return sign(newRoot, {
    t: "mist-state", v: 1, root: newRoot.did, seq: 1, ts: now, prev: null, next: options.next ?? null,
    pred: { root: options.predecessor, at: options.at }, devices: [], revoked: { devices: [], grants: [] },
  });
}

export type MistsignRevocationV1 = {
  type: "tc-sign:revocation"; v: 1; fromId: string; issuedAt: string; revoked: { leaf: string; revokedAt: string }[]; signature: string;
};

/** The mistsign revocation document with the same revoked devices. AuthError("empty") without any. */
export async function mistsignRevocation(signer: DidIdentity | DidSigner, input: string | Uint8Array | StateV1): Promise<MistsignRevocationV1> {
  const record = parseState(input);
  check(await verifyRecord(record.root, STATE_DOMAIN, record), "signature");
  check(signer.did === record.root, "root");
  check(record.revoked.devices.length > 0, "empty");
  const time = (at: number) => { check(at < 253_402_300_800_000, "schema"); return new Date(at).toISOString(); }; // RFC 3339 years have 4 digits
  const body = {
    type: "tc-sign:revocation" as const, v: 1 as const, fromId: record.root, issuedAt: time(record.ts),
    revoked: record.revoked.devices.map(({ did, at }) => ({ leaf: did, revokedAt: time(at) })),
  };
  return { ...body, signature: await signStringWithDidIdentity(signer, canonicalJson(body)) };
}
