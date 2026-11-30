// DelegationV1 per did-delegation.md; must stay byte-compatible with mistl's delegation.rs.
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type DidSigner } from "./didKey.js";
import { stableStringify } from "./stableStringify.js";

export type DelegationV1 = {
  v: 1;
  /** did:key of the root identity (the permanent, cross-origin person id). */
  root: string;
  /** did:key of the delegate (typically an origin-local browser identity). */
  leaf: string;
  /** RFC 3339 UTC, millisecond precision, `Z` suffix — Date#toISOString() verbatim. */
  iat: string;
  exp: string;
  /** Ed25519 signature by `root` over delegationSigningPayload(this), base64url (no padding). */
  sig: string;
};

const DEFAULT_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_TTL_MS = 400 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

function toEpochMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

const resolveNow = (now?: Date | number): number => now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.now();

/** `sig` excluded, key-sorted: always `{"exp":...,"iat":...,"leaf":...,"root":...,"v":1}`. */
export function delegationSigningPayload(d: Omit<DelegationV1, "sig"> & { sig?: string }): string {
  const { sig: _sig, ...unsigned } = d;
  return stableStringify(unsigned);
}

/** Default TTL is 60 days. */
export async function signDelegation(rootIdentity: DidIdentity | DidSigner, leaf: string, opts?: { ttlMs?: number; now?: Date | number }): Promise<DelegationV1> {
  const nowMs = resolveNow(opts?.now);
  const ttlMs = opts?.ttlMs ?? DEFAULT_TTL_MS;
  const unsigned: Omit<DelegationV1, "sig"> = { v: 1, root: rootIdentity.did, leaf, iat: new Date(nowMs).toISOString(), exp: new Date(nowMs + ttlMs).toISOString() };
  const sig = await signStringWithDidIdentity(rootIdentity, delegationSigningPayload(unsigned));
  return { ...unsigned, sig };
}

/** Applies the spec's 8 verification rules; the signature (rule 7) is checked last. */
export async function verifyDelegation(delegation: unknown, opts?: { now?: Date | number; leaf?: string }): Promise<boolean> {
  if (delegation === null || typeof delegation !== "object") return false;
  const d = delegation as Record<string, unknown>;
  if (d.v !== 1) return false;
  if (typeof d.root !== "string" || typeof d.leaf !== "string") return false;
  if (typeof d.iat !== "string" || typeof d.exp !== "string" || typeof d.sig !== "string") return false;
  if (!isEd25519DidKey(d.root) || !isEd25519DidKey(d.leaf)) return false;
  if (d.root === d.leaf) return false;
  const iatMs = toEpochMs(d.iat), expMs = toEpochMs(d.exp);
  if (iatMs === undefined || expMs === undefined) return false;
  if (!(iatMs < expMs)) return false;
  if (expMs - iatMs > MAX_TTL_MS) return false;
  const nowMs = resolveNow(opts?.now);
  if (nowMs < iatMs - CLOCK_SKEW_MS || nowMs > expMs + CLOCK_SKEW_MS) return false;
  if (opts?.leaf !== undefined && d.leaf !== opts.leaf) return false;
  const payload = delegationSigningPayload({ v: 1, root: d.root, leaf: d.leaf, iat: d.iat, exp: d.exp });
  try { return await verifyStringWithDid(d.root, payload, d.sig); } catch { return false; }
}

/** Defensive, signature-free parse of a stored/pasted delegation. Never throws. */
export function parseDelegation(raw: string | null | undefined): DelegationV1 | undefined {
  try {
    const parsed = JSON.parse(raw ?? "") as Record<string, unknown>;
    if (parsed.v === 1 && typeof parsed.root === "string" && typeof parsed.leaf === "string" &&
      typeof parsed.iat === "string" && typeof parsed.exp === "string" && typeof parsed.sig === "string") {
      return { v: 1, root: parsed.root, leaf: parsed.leaf, iat: parsed.iat, exp: parsed.exp, sig: parsed.sig };
    }
  } catch { /* readers never throw */ }
  return undefined;
}
