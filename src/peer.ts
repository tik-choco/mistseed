import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, verifyDelegation, type DidIdentity, type DidSigner, type DelegationV1 } from "./identity/index.js";

export const PEER_DID_CONTEXT = "mistseed/peer-did/v1";
export const DEFAULT_PROOF_MAX_BYTES = 7800;
export interface PeerDidProof { did: string; didSig: string; delegation?: DelegationV1 }
export interface PeerIdentity { did: string; leaf: string }
export interface SignPeerProofOptions { room: string; peerId: string; context?: string; delegation?: DelegationV1 }
export interface VerifyPeerProofOptions { room: string; peerId: string; contexts?: readonly string[] }

export function peerDidPayload(room: string, peerId: string, context = PEER_DID_CONTEXT): string {
  return `${context}\n${room}\n${peerId}`;
}

export async function signPeerProof(identity: DidIdentity | DidSigner, { room, peerId, context = PEER_DID_CONTEXT, delegation }: SignPeerProofOptions): Promise<PeerDidProof> {
  const didSig = await signStringWithDidIdentity(identity, peerDidPayload(room, peerId, context));
  return delegation?.leaf === identity.did ? { did: identity.did, didSig, delegation } : { did: identity.did, didSig };
}

/** Copies only the bounded fields of a wire delegation, without verifying its signature. */
export function parseWireDelegation(value: unknown): DelegationV1 | undefined {
  try {
    if (!value || typeof value !== "object") return undefined;
    const { v, root, leaf, iat, exp, sig } = value as Record<string, unknown>;
    const str = (field: unknown, max: number): field is string => typeof field === "string" && field.length <= max;
    return v === 1 && str(root, 128) && str(leaf, 128) && str(iat, 40) && str(exp, 40) && str(sig, 128)
      ? { v: 1, root, leaf, iat, exp, sig } : undefined;
  } catch { return undefined; }
}

/** Only for locally produced proofs whose delegation was already verified. */
export const proofDid = (proof: PeerDidProof | undefined): string | undefined => proof && (proof.delegation?.root ?? proof.did);

const validPart = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128 && !value.includes("\n");

/** Verifies a leaf proof and optionally resolves it to a delegated root. Never throws. */
export async function verifyPeerProof(proof: unknown, options: VerifyPeerProofOptions): Promise<PeerIdentity | null> {
  try {
    const { room, peerId, contexts = [PEER_DID_CONTEXT] } = options;
    if (!validPart(room) || !validPart(peerId) || !proof || typeof proof !== "object" || !Array.isArray(contexts)) return null;
    const proto = Object.getPrototypeOf(proof);
    if (proto !== Object.prototype && proto !== null) return null;
    if (!Object.hasOwn(proof, "did") || !Object.hasOwn(proof, "didSig")) return null;
    const { did, didSig } = proof as Partial<PeerDidProof>;
    if (typeof did !== "string" || did.length > 128 || typeof didSig !== "string" || didSig.length !== 86 ||
      !/^[A-Za-z0-9_-]{86}$/.test(didSig) || !isEd25519DidKey(did)) return null;
    let verified = false;
    for (const context of contexts) {
      if (validPart(context) && await verifyStringWithDid(did, peerDidPayload(room, peerId, context), didSig)) { verified = true; break; }
    }
    if (!verified) return null;
    try {
      const delegation = Object.hasOwn(proof, "delegation") ? parseWireDelegation((proof as { delegation?: unknown }).delegation) : undefined;
      if (delegation && await verifyDelegation(delegation, { leaf: did })) return { did: delegation.root, leaf: did };
    } catch { /* a broken delegation does not invalidate the leaf proof */ }
    return { did, leaf: did };
  } catch { return null; }
}

/** Drops only delegation if the combined UTF-8 JSON exceeds the caller's budget. */
export function attachProof<T extends object>(profile: T, proof: PeerDidProof | undefined, { maxBytes = DEFAULT_PROOF_MAX_BYTES }: { maxBytes?: number } = {}): T & Partial<PeerDidProof> {
  const out: T & Partial<PeerDidProof> = { ...profile, ...proof };
  if (out.delegation && new TextEncoder().encode(JSON.stringify(out)).length > maxBytes) delete out.delegation;
  return out;
}
