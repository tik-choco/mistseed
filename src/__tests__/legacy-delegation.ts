import { delegationSigningPayload, type DelegationV1 } from "../identity/delegation.js";
import { signStringWithDidIdentity, type DidIdentity, type DidSigner } from "../identity/didKey.js";

/** Makes what older versions issued. The library no longer can. */
export async function signDelegation(root: DidIdentity | DidSigner, leaf: string, { now = Date.now(), ttlMs = 60 * 86_400_000 }: { now?: Date | number; ttlMs?: number } = {}): Promise<DelegationV1> {
  const at = Number(now);
  const unsigned = { v: 1 as const, root: root.did, leaf, iat: new Date(at).toISOString(), exp: new Date(at + ttlMs).toISOString() };
  return { ...unsigned, sig: await signStringWithDidIdentity(root, delegationSigningPayload(unsigned)) };
}
