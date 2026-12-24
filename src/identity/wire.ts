// Signed wire messages (wireSign v1).
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type DidSigner } from "./didKey.js";
import { stableStringify } from "./stableStringify.js";

export type ResolvedSender = {
  /** The signer: always `wire.fromId`. */
  id: string;
  leaf: string;
  /**
   * True when the message carries a delegation in the old format. It does not make the sender anyone else:
   * show the message under the signer, marked as the old format.
   */
  legacyDelegation: boolean;
};

function signingPayload(wire: Record<string, unknown>): string {
  const { signature: _signature, ...unsigned } = wire;
  return stableStringify(unsigned);
}

/** Signs every field. */
export async function signWire(fields: Record<string, unknown> & { fromId: string }, identity: DidIdentity | DidSigner): Promise<Record<string, unknown>> {
  if (identity.did !== fields.fromId) throw new Error("wire fromId does not match the local DID identity");
  const wire: Record<string, unknown> = { ...fields };
  delete wire.signature;
  const signature = await signStringWithDidIdentity(identity, signingPayload(wire));
  return { ...wire, signature };
}

export async function verifyWire(wire: Record<string, unknown> & { fromId?: unknown; signature?: unknown }): Promise<boolean> {
  if (typeof wire.fromId !== "string" || typeof wire.signature !== "string") return false;
  if (!isEd25519DidKey(wire.fromId)) return false;
  try { return await verifyStringWithDid(wire.fromId, signingPayload(wire), wire.signature); } catch { return false; }
}

/** Null only when the signature fails. */
export async function resolveWireSender(wire: Record<string, unknown>): Promise<ResolvedSender | null> {
  if (!(await verifyWire(wire))) return null;
  const fromId = wire.fromId as string;
  return { id: fromId, leaf: fromId, legacyDelegation: wire.delegation !== undefined };
}
