import {
  signEnvelope, verifyEnvelope,
  type DelegationV1, type DidIdentity, type DidSigner, type EnvelopeRejectReason, type JsonObject,
  type RecordEnvelopeV2, type RecordVerifyContext, type VerifiedEnvelope,
} from "../envelope/index.js";
import { parseAchievementRecord, type AchievementRecordV1 } from "./record.js";

/** Envelope `type` and `collection` of a signed achievement record. */
export const ACHIEVEMENTS_TYPE = "mistseed:achievements";

export type AchievementsRejectReason = EnvelopeRejectReason | "type" | "achievements-authorisation" | "achievements-body";
export type VerifiedAchievements = VerifiedEnvelope<RecordEnvelopeV2> & { record: AchievementRecordV1 };
export type AchievementsRejection = { ok: false; reason: AchievementsRejectReason };

export interface SignAchievementsOptions {
  /** Signs on behalf of the delegation's root DID; the signer must be its leaf. */
  delegation?: DelegationV1;
  /** Epoch ms used as the envelope ts. Defaults to Date.now(). */
  now?: number;
}

// Includes the person, so that two people's records for one app are never taken for versions of the same record.
const recordIdOf = (personId: string, app: string) => `${personId}:${app}`;

/**
 * Signs a snapshot of a record with the person's DID. Send it as `JSON.stringify(envelope)`.
 * The signature shows who states the numbers, not that they are true.
 * Throws TypeError for an invalid record, or EnvelopeError.
 */
export async function signAchievements(signer: DidIdentity | DidSigner, record: AchievementRecordV1, { delegation, now }: SignAchievementsOptions = {}): Promise<RecordEnvelopeV2> {
  const body = parseAchievementRecord(record);
  if (!body) throw new TypeError("Invalid achievement record");
  const personId = delegation?.root ?? signer.did;
  return signEnvelope(signer, {
    kind: "record", type: ACHIEVEMENTS_TYPE, collection: ACHIEVEMENTS_TYPE, recordId: recordIdOf(personId, body.app),
    // Always 1: snapshots have no local revision, so compareRecords picks the latest ts.
    rev: 1, op: "put", personId, body: body as unknown as JsonObject, ts: now, delegation,
  });
}

/**
 * Verifies a signed record as received (the original JSON text or bytes). Never throws for bad input.
 * Compare `person` with the DID you expect. Success does not mean the numbers are true.
 */
export async function verifyAchievements(raw: string | Uint8Array, context: Omit<RecordVerifyContext, "channel"> = {}): Promise<VerifiedAchievements | AchievementsRejection> {
  const verified = await verifyEnvelope(raw, { ...context, channel: "record" });
  if (!verified.ok) return verified;
  const e = verified.envelope;
  if (e.type !== ACHIEVEMENTS_TYPE) return { ok: false, reason: "type" };
  const record = parseAchievementRecord(e.body);
  if (!record) return { ok: false, reason: "achievements-body" };
  if (e.collection !== ACHIEVEMENTS_TYPE || e.op !== "put" || e.recordId !== recordIdOf(e.personId, record.app)) {
    return { ok: false, reason: "achievements-authorisation" };
  }
  return { ...verified, record };
}
