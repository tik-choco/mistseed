// Signed wire messages carrying an optional delegation inside the signed payload (did-delegation.md).
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type DidSigner } from "./didKey.js";
import { verifyDelegation, type DelegationV1 } from "./delegation.js";
import { stableStringify } from "./stableStringify.js";

export type ResolvedSender = {
  /** `root` when delegated, else `leaf`. */
  id: string;
  /** Always `wire.fromId`. */
  leaf: string;
  /** Present only when the attached delegation verified. */
  root?: string;
  delegated: boolean;
};

function signingPayload(wire: Record<string, unknown>): string {
  const { signature: _signature, ...unsigned } = wire;
  return stableStringify(unsigned);
}

/** Signs every field, including `delegation` when given, so it cannot be stripped or swapped. */
export async function signWireWithDelegation(fields: Record<string, unknown> & { fromId: string }, identity: DidIdentity | DidSigner, delegation?: DelegationV1): Promise<Record<string, unknown>> {
  if (identity.did !== fields.fromId) throw new Error("wire fromId does not match the local DID identity");
  const wire: Record<string, unknown> = { ...fields };
  delete wire.signature;
  if (delegation) wire.delegation = delegation;
  const signature = await signStringWithDidIdentity(identity, signingPayload(wire));
  return { ...wire, signature };
}

export async function verifyWire(wire: Record<string, unknown> & { fromId?: unknown; signature?: unknown }): Promise<boolean> {
  if (typeof wire.fromId !== "string" || typeof wire.signature !== "string") return false;
  if (!isEd25519DidKey(wire.fromId)) return false;
  try { return await verifyStringWithDid(wire.fromId, signingPayload(wire), wire.signature); } catch { return false; }
}

/** Null only when the wire signature fails; a bad delegation degrades to the leaf. */
export async function resolveWireSender(wire: Record<string, unknown>, opts?: { now?: Date | number }): Promise<ResolvedSender | null> {
  if (!(await verifyWire(wire))) return null;
  const fromId = wire.fromId as string;
  if (wire.delegation === undefined) return { id: fromId, leaf: fromId, delegated: false };
  if (!(await verifyDelegation(wire.delegation, { now: opts?.now, leaf: fromId }))) return { id: fromId, leaf: fromId, delegated: false };
  const root = (wire.delegation as DelegationV1).root;
  return { id: root, leaf: fromId, root, delegated: true };
}
