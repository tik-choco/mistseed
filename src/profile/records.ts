// Signed tc:profile records and tc:avatar peer messages
// (protocol docs/data-contracts/docs/user-profile-v2.md on top of signed-envelope-v2.md).
// Mistlib-free: envelope + body validation only.
import {
  canonicalJson, PEER_ENVELOPE_MAX_BYTES, signEnvelope, verifyEnvelope,
  type DidIdentity, type DidSigner, type EnvelopeGrantContext, type EnvelopeRejectReason, type GrantV1, type JsonObject, type PeerEnvelopeV2,
  type PeerVerifyContext, type RecordEnvelopeV2, type RecordVerifyContext, type SignedEnvelopeV2, type VerifiedEnvelope,
} from "../envelope/index.js";
import {
  validateAvatarBody, validateProfileBody,
  type AvatarBody, type AvatarValidationReason, type ProfileBody, type ProfileValidationReason,
} from "./body.js";
import { encodeResourceSegment } from "../auth/grant.js";
import { nextProfileRevision, type ProfileContent, type ProfileRevision } from "./revision.js";

export const PROFILE_TYPE = "tc:profile";
export const AVATAR_TYPE = "tc:avatar";
/** A signed tc:profile envelope, as received, may be at most this many UTF-8 bytes (= the peer limit). */
export const PROFILE_ENVELOPE_MAX_BYTES = PEER_ENVELOPE_MAX_BYTES;

/** Application-level reason codes (user-profile-v2 fixtures), on top of the envelope ones. */
export type ProfileRuleReason = "profile-authorisation" | "profile-size" | "avatar-authorisation" | "type" |
  ProfileValidationReason | AvatarValidationReason;
export type ProfileRejectReason = EnvelopeRejectReason | ProfileRuleReason;
export type ProfileRejection = { ok: false; reason: ProfileRejectReason };

/** Thrown by the builders for a body or size a receiver would reject. Envelope problems throw EnvelopeError. */
export class ProfileError extends Error {
  readonly reason: ProfileRuleReason;
  constructor(reason: ProfileRuleReason, message = `Invalid profile message: ${reason}`) {
    super(message);
    this.name = "ProfileError";
    this.reason = reason;
  }
}

export type AcceptedProfileRecord = VerifiedEnvelope<RecordEnvelopeV2> & { body: ProfileBody };
export type AcceptedAvatarMessage = VerifiedEnvelope<PeerEnvelopeV2> & { body: AvatarBody };
export type AcceptedProfileEnvelope = VerifiedEnvelope & { body: ProfileBody | AvatarBody };

const encoder = new TextEncoder();
const utf8Length = (s: string) => encoder.encode(s).length;

export type BuildProfileEnvelopeOptions = {
  /** Defaults to the grant's issuer, or the signer's DID. Becomes the envelope's personId and recordId. */
  personId?: string;
  /** The person's `profile` device grant for the signer, with `res: "*"` because a profile belongs to no room. */
  grant?: GrantV1;
  /** The current winning revision (e.g. `{ rev: envelope.rev, body: envelope.body }`); omit for the first one. */
  previous?: ProfileRevision;
  /** Complete content snapshot; omitted optional fields clear. `updatedAt` is derived, not taken from here. */
  body: ProfileContent & { updatedAt?: number };
  /** Epoch ms; used as the envelope ts and, when the content changed, as the new updatedAt. */
  now: number;
};

/**
 * Signs the next tc:profile record: rev/updatedAt from nextProfileRevision, recordId = personId, op put.
 * Throws ProfileError (invalid body, or over 7,800 UTF-8 bytes once signed) or EnvelopeError.
 */
export async function buildProfileEnvelope(signer: DidIdentity | DidSigner, options: BuildProfileEnvelopeOptions): Promise<RecordEnvelopeV2> {
  const { grant, previous, now } = options;
  const checked = validateProfileBody({ ...options.body, updatedAt: options.body.updatedAt ?? 0 });
  if (!checked.ok) throw new ProfileError(checked.reason);
  const next = nextProfileRevision(previous, checked.body, now);
  const valid = validateProfileBody(next.body);
  if (!valid.ok) throw new ProfileError(valid.reason);
  const personId = options.personId ?? grant?.iss ?? signer.did;
  const envelope = await signEnvelope(signer, {
    kind: "record", type: PROFILE_TYPE, collection: PROFILE_TYPE, recordId: personId, rev: next.rev, op: "put",
    ts: now, body: valid.body as unknown as JsonObject, personId, ...(grant ? { grant } : {}),
  });
  if (utf8Length(canonicalJson(envelope)) > PROFILE_ENVELOPE_MAX_BYTES) {
    throw new ProfileError("profile-size", `A signed tc:profile may be at most ${PROFILE_ENVELOPE_MAX_BYTES} UTF-8 bytes`);
  }
  return envelope;
}

export type BuildAvatarMessageOptions = {
  roomId: string;
  /** The sender's transport peer ID in that room. */
  peerId: string;
  /** Omit (null) to address the whole room. */
  toPeerId?: string | null;
  body: AvatarBody;
  /** The person's `profile` device grant for the signer, covering this room. */
  grant?: GrantV1;
  /** Epoch ms used as the envelope ts. */
  now: number;
};

/** Signs a room-bound tc:avatar peer message after validating its body. Throws ProfileError or EnvelopeError. */
export async function buildAvatarMessage(signer: DidIdentity | DidSigner, options: BuildAvatarMessageOptions): Promise<PeerEnvelopeV2> {
  const checked = validateAvatarBody(options.body);
  if (!checked.ok) throw new ProfileError(checked.reason);
  const { grant } = options;
  return signEnvelope(signer, {
    kind: "peer", type: AVATAR_TYPE, roomId: options.roomId, peerId: options.peerId, toPeerId: options.toPeerId ?? null,
    ts: options.now, body: checked.body as unknown as JsonObject, ...(grant ? { grant } : {}),
  });
}

type RuleResult = { ok: true; body: ProfileBody | AvatarBody } | ProfileRejection;
const rejected = (reason: ProfileRuleReason): ProfileRejection => ({ ok: false, reason });

/** Step 8 (application rules) for an already verified envelope; `receivedBytes` is the size as received. */
function applyRules(verified: VerifiedEnvelope, receivedBytes: number): RuleResult {
  const e = verified.envelope;
  if (e.type === PROFILE_TYPE) {
    if (!(e.kind === "record" && e.collection === PROFILE_TYPE && e.recordId === verified.person && e.op === "put")) return rejected("profile-authorisation");
    if (receivedBytes > PROFILE_ENVELOPE_MAX_BYTES) return rejected("profile-size");
    return validateProfileBody(e.body);
  }
  if (e.type === AVATAR_TYPE) {
    if (e.kind !== "peer") return rejected("avatar-authorisation");
    return validateAvatarBody(e.body);
  }
  return rejected("type");
}

type NoRequest<T> = Omit<T, "grants"> & {
  /** Where to check grants. Without it, envelopes with a grant are refused. */
  grants?: EnvelopeGrantContext;
};
export type ProfileRecordContext = NoRequest<RecordVerifyContext>;
export type AvatarMessageContext = NoRequest<PeerVerifyContext>;

// A profile record belongs to no room, so only a grant for every room covers it.
const profileRequest = (e: SignedEnvelopeV2) =>
  ({ use: "profile" as const, act: "publish", res: e.kind === "peer" ? encodeResourceSegment(e.roomId) : "*" });

async function accept(raw: string | Uint8Array, { grants, ...context }: ProfileRecordContext | AvatarMessageContext): Promise<AcceptedProfileEnvelope | ProfileRejection> {
  const verified = await verifyEnvelope(raw, { ...context, grants: grants && { ...grants, request: profileRequest } });
  if (!verified.ok) return verified;
  const result = applyRules(verified, typeof raw === "string" ? utf8Length(raw) : raw.length);
  return result.ok ? { ...verified, body: result.body } : result;
}

/**
 * Verifies a received envelope of either channel and applies the tc:profile / tc:avatar rules by `type`
 * (unknown types reject as "type"). Use acceptProfileRecord / acceptAvatarMessage when the channel is known.
 * Peer messages: call `nonces.admit(envelope)` yourself after this succeeded.
 */
export function acceptProfileEnvelope(raw: string | Uint8Array, context: ProfileRecordContext | AvatarMessageContext): Promise<AcceptedProfileEnvelope | ProfileRejection> {
  return accept(raw, context);
}

/**
 * verifyEnvelope on the record channel, then: type tc:profile, collection tc:profile, recordId === person,
 * op put, at most 7,800 bytes as received, valid body. Register the digest only after you applied the record.
 */
export async function acceptProfileRecord(raw: string | Uint8Array, context: Omit<ProfileRecordContext, "channel"> = {}): Promise<AcceptedProfileRecord | ProfileRejection> {
  const result = await accept(raw, { ...context, channel: "record" });
  return result.ok ? result as AcceptedProfileRecord : result;
}

/**
 * verifyEnvelope on the peer channel (room, sender, recipient, freshness, replay), then: type tc:avatar,
 * kind peer, valid body. The nonce is only checked, not registered: call `nonces.admit(envelope)` afterwards.
 */
export async function acceptAvatarMessage(raw: string | Uint8Array, context: Omit<AvatarMessageContext, "channel">): Promise<AcceptedAvatarMessage | ProfileRejection> {
  const result = await accept(raw, { ...context, channel: "peer" });
  return result.ok ? result as AcceptedAvatarMessage : result;
}
