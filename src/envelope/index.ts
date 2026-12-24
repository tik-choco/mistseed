// TC Signed Envelope v2 (protocol docs/data-contracts/docs/signed-envelope-v2.md).
// Mistlib-free: depends only on Web Crypto and the identity core helpers.
import { base64ToBytes, fromBase64Url, hexLower, toArrayBuffer, toBase64Url, bytesToBase64 } from "../identity/bytes.js";
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type DidSigner } from "../identity/didKey.js";
import { verifyDelegation, type DelegationV1 } from "../identity/delegation.js";
import { checkGrant, evaluateGrant, type GrantPurpose, type GrantV1 } from "../auth/grant.js";
import { AuthError } from "../auth/common.js";
import type { StateStore } from "../auth/state.js";
import { canonicalJson, parseStrictJson, StrictJsonError, type JsonObject, type StrictJsonReason } from "./json.js";

export * from "./json.js";
export type { DidIdentity, DidSigner } from "../identity/didKey.js";
export type { DelegationV1 } from "../identity/delegation.js";
export type { GrantV1 } from "../auth/grant.js";

export const ENVELOPE_V2_DOMAIN = "tc-signed-envelope/v2\n";
/** Whole peer envelope, as received (whitespace included). */
export const PEER_ENVELOPE_MAX_BYTES = 7_800;
/** Whole record envelope, as received (whitespace included). */
export const RECORD_ENVELOPE_MAX_BYTES = 56 * 1024;
/** roomId / peerId / toPeerId / recordId / collection / type, in UTF-8 bytes. */
export const ENVELOPE_ID_MAX_BYTES = 128;
/** Canonical JSON of the embedded grant. */
export const ENVELOPE_GRANT_MAX_BYTES = 2_048;
/** Canonical JSON of an old embedded delegation. */
export const ENVELOPE_DELEGATION_MAX_BYTES = 1_024;
/** Records may be at most this far ahead of the receiver's clock. */
export const RECORD_FUTURE_SKEW_MS = 300_000;
/** Peer messages must satisfy |now - ts| <= this (inclusive). */
export const PEER_FRESHNESS_MS = 120_000;

type EnvelopeCommonV2 = {
  v: 2;
  /** Namespaced, e.g. "tc:profile". */
  type: string;
  /** Ed25519 did:key of the signing (leaf) key. */
  fromId: string;
  /** The person the signer claims to act for; equals fromId without a grant. Use `person` of the result, not this. */
  personId: string;
  /** Unix epoch milliseconds. */
  ts: number;
  body: JsonObject;
  /** The person's `device` grant for fromId. */
  grant?: GrantV1;
  /** Old format, read only: it no longer makes the signer act for personId. */
  delegation?: DelegationV1;
  /** 64-byte Ed25519 signature, unpadded base64url. */
  signature: string;
};
export type RecordEnvelopeV2 = EnvelopeCommonV2 & { kind: "record"; collection: string; recordId: string; rev: number; op: "put" | "delete" };
export type PeerEnvelopeV2 = EnvelopeCommonV2 & { kind: "peer"; roomId: string; peerId: string; toPeerId: string | null; nonce: string };
/** Received envelopes may also carry signed unknown extension fields; they are kept as-is. */
export type SignedEnvelopeV2 = RecordEnvelopeV2 | PeerEnvelopeV2;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type UnsignedEnvelopeV2 = DistributiveOmit<SignedEnvelopeV2, "signature">;

/** Fixture reason codes (signed-envelope-v2.json), in spec check order. */
export type EnvelopeRejectReason = "size" | StrictJsonReason | "schema" | "future-ts" | "room" | "sender" | "recipient" |
  "freshness" | "signature" | "delegation" | "grant" | "person" | "nonce" | "duplicate-digest";

export class EnvelopeError extends Error {
  readonly reason: EnvelopeRejectReason;
  constructor(reason: EnvelopeRejectReason, message = `Invalid envelope: ${reason}`) {
    super(message);
    this.name = "EnvelopeError";
    this.reason = reason;
  }
}

const encoder = new TextEncoder();
const reject = (reason: EnvelopeRejectReason): never => { throw new EnvelopeError(reason); };
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const uint = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const utf8Length = (s: string) => encoder.encode(s).length;
const idField = (v: unknown): v is string => typeof v === "string" && v.length > 0 && utf8Length(v) <= ENVELOPE_ID_MAX_BYTES;
const isDid = (v: unknown): v is string => typeof v === "string" && v.length === 56 && v.startsWith("did:key:z") && isEd25519DidKey(v);
const RECORD_FIELDS = ["collection", "recordId", "rev", "op"];
const PEER_FIELDS = ["roomId", "peerId", "toPeerId", "nonce"];

function base64UrlBytes(value: unknown, length: number): Uint8Array | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const bytes = base64ToBytes(fromBase64Url(value));
    return bytes.length === length && toBase64Url(bytesToBase64(bytes)) === value ? bytes : undefined;
  } catch { return undefined; }
}

/** Lowercase namespace segments joined by single colons, e.g. `tc:profile`. */
const TYPE_PATTERN = /^[a-z0-9][a-z0-9.-]*(:[a-z0-9][a-z0-9.-]*)+$/;

function validType(v: unknown): v is string {
  if (!idField(v)) return false;
  return TYPE_PATTERN.test(v);
}

/** Step 3 (schema/version/kind-specific fields), shared by signing and verification. */
function checkSchema(e: unknown, channel: "record" | "peer", signed: boolean): asserts e is SignedEnvelopeV2 {
  if (!isObject(e) || e.v !== 2 || e.kind !== channel || !validType(e.type) || !uint(e.ts) || !isObject(e.body)) reject("schema");
  const env = e as Record<string, unknown>;
  if (!isDid(env.fromId) || !isDid(env.personId)) reject("schema");
  if (signed && !base64UrlBytes(env.signature, 64)) reject("schema");
  if (own(env, "delegation") && own(env, "grant")) reject("schema");
  for (const [key, max] of [["delegation", ENVELOPE_DELEGATION_MAX_BYTES], ["grant", ENVELOPE_GRANT_MAX_BYTES]] as const) {
    if (!own(env, key)) continue;
    if (!isObject(env[key])) reject("schema");
    let size = Infinity;
    try { size = utf8Length(canonicalJson(env[key])); } catch { /* unrepresentable */ }
    if (size > max) reject("schema");
  }
  if (channel === "record") {
    if (PEER_FIELDS.some(k => own(env, k)) || !idField(env.collection) || !idField(env.recordId) ||
      !uint(env.rev) || env.rev < 1 || (env.op !== "put" && env.op !== "delete")) reject("schema");
  } else {
    if (RECORD_FIELDS.some(k => own(env, k)) || !idField(env.roomId) || !idField(env.peerId) ||
      !(env.toPeerId === null || idField(env.toPeerId)) || !base64UrlBytes(env.nonce, 16)) reject("schema");
  }
}

function withoutSignature(envelope: object): Record<string, unknown> {
  const unsigned: Record<string, unknown> = {};
  for (const key of Object.keys(envelope)) {
    if (key !== "signature") Object.defineProperty(unsigned, key, { value: (envelope as Record<string, unknown>)[key], enumerable: true, writable: true, configurable: true });
  }
  return unsigned;
}

/** `tc-signed-envelope/v2\n` + canonical JSON of everything except the top-level `signature`. */
export function envelopeSigningString(envelope: UnsignedEnvelopeV2 | SignedEnvelopeV2 | object): string {
  return ENVELOPE_V2_DOMAIN + canonicalJson(withoutSignature(envelope));
}

/** UTF-8 bytes that Ed25519 signs. */
export function envelopeSigningBytes(envelope: UnsignedEnvelopeV2 | SignedEnvelopeV2 | object): Uint8Array {
  return encoder.encode(envelopeSigningString(envelope));
}

/** hexLower(SHA-256(canonical JSON of the whole envelope, signature included)). */
export async function recordDigest(envelope: SignedEnvelopeV2 | object): Promise<string> {
  const bytes = encoder.encode(canonicalJson(envelope));
  return hexLower(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(bytes))));
}

type SignCommon = {
  type: string;
  body: JsonObject;
  /** Defaults to Date.now(). */
  ts?: number;
  /** Defaults to the grant's issuer, or the signer's DID without a grant. */
  personId?: string;
  /** A `device` grant issued directly by the personId to the signer. */
  grant?: GrantV1;
};
export type SignRecordFields = SignCommon & { kind: "record"; collection: string; recordId: string; rev: number; op: "put" | "delete" };
export type SignPeerFields = SignCommon & {
  kind: "peer"; roomId: string; peerId: string; toPeerId: string | null;
  /** 16 bytes, unpadded base64url. Generated with crypto.getRandomValues when omitted. */
  nonce?: string;
};

export function createEnvelopeNonce(): string {
  return toBase64Url(bytesToBase64(globalThis.crypto.getRandomValues(new Uint8Array(16))));
}

/**
 * Builds and signs a v2 envelope. Throws EnvelopeError ("schema", "person",
 * "grant", "size") instead of signing anything a receiver would reject
 * for structure or size. The grant's signature, time and purpose are not checked here.
 */
export async function signEnvelope(signer: DidIdentity | DidSigner, fields: SignRecordFields): Promise<RecordEnvelopeV2>;
export async function signEnvelope(signer: DidIdentity | DidSigner, fields: SignPeerFields): Promise<PeerEnvelopeV2>;
export async function signEnvelope(signer: DidIdentity | DidSigner, fields: SignRecordFields | SignPeerFields): Promise<SignedEnvelopeV2>;
export async function signEnvelope(signer: DidIdentity | DidSigner, fields: SignRecordFields | SignPeerFields): Promise<SignedEnvelopeV2> {
  const fromId = signer.did;
  // A caller written for the old format would otherwise sign as the device without noticing.
  if ("delegation" in fields && fields.delegation !== undefined) reject("delegation");
  const { grant } = fields;
  const personId = fields.personId ?? grant?.iss ?? fromId;
  const common = { v: 2 as const, type: fields.type, fromId, personId, ts: fields.ts ?? Date.now(), body: fields.body, ...(grant ? { grant } : {}) };
  const unsigned: UnsignedEnvelopeV2 = fields.kind === "record"
    ? { ...common, kind: "record", collection: fields.collection, recordId: fields.recordId, rev: fields.rev, op: fields.op }
    : { ...common, kind: "peer", roomId: fields.roomId, peerId: fields.peerId, toPeerId: fields.toPeerId, nonce: fields.nonce ?? createEnvelopeNonce() };
  checkSchema(unsigned, fields.kind, false);
  if (grant) {
    if (!isPersonGrant(grant, fromId, personId)) reject("grant");
  } else if (personId !== fromId) reject("person");
  // The signature is always 86 characters, so the final size is known up front.
  const max = fields.kind === "peer" ? PEER_ENVELOPE_MAX_BYTES : RECORD_ENVELOPE_MAX_BYTES;
  if (utf8Length(canonicalJson({ ...unsigned, signature: "A".repeat(86) })) > max) reject("size");
  const signature = await signStringWithDidIdentity(signer, envelopeSigningString(unsigned));
  return { ...unsigned, signature } as SignedEnvelopeV2;
}

/**
 * Longer chains would only add ways to act for someone else: a device cannot appoint devices. No `lim` either:
 * anyone may verify a relayed signature, so nobody can count the usage, and ignoring it would allow more than was granted.
 */
const isPersonGrant = (grant: GrantV1, fromId: string, personId: string) =>
  grant.rel === "device" && grant.par === null && grant.aud === fromId && grant.iss === personId && !Object.hasOwn(grant, "lim");

/** Key of the replay cache: (roomId, peerId, fromId) scope plus the nonce. */
export type NonceKey = { roomId: string; peerId: string; fromId: string; nonce: string };
export type NonceAdmitResult = "admitted" | "nonce" | "capacity";

export interface NonceCache {
  readonly capacity: number;
  /** Entries currently held (expired ones are dropped lazily). */
  readonly size: number;
  /** True if the nonce is still retained at `now`. Read-only; used by verifyEnvelope. */
  has(key: NonceKey, now?: number): boolean;
  /**
   * Atomic check-and-register, to call only after verifyEnvelope succeeded and the
   * application authorised the message. Retains the nonce until
   * max(acceptedAt, ts) + PEER_FRESHNESS_MS inclusive. "nonce" = replay (drop it);
   * "capacity" = cache full of live entries, so the message must not be accepted.
   */
  admit(entry: NonceKey & { ts: number }, acceptedAt?: number): NonceAdmitResult;
  /** Drops entries whose retention ended before `now`. */
  prune(now?: number): void;
}

/** Bounded nonce replay cache per the spec's retention rule. Never evicts live entries. */
export function createNonceCache({ capacity = 4096 }: { capacity?: number } = {}): NonceCache {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive integer");
  const entries = new Map<string, number>();
  const keyOf = (k: NonceKey) => JSON.stringify([k.roomId, k.peerId, k.fromId, k.nonce]);
  const prune = (now: number) => { for (const [key, expiresAt] of entries) if (now > expiresAt) entries.delete(key); };
  const has = (key: NonceKey, now = Date.now()) => {
    const expiresAt = entries.get(keyOf(key));
    return expiresAt !== undefined && now <= expiresAt;
  };
  return {
    capacity,
    get size() { return entries.size; },
    has,
    admit(entry, acceptedAt = Date.now()) {
      if (has(entry, acceptedAt)) return "nonce";
      const key = keyOf(entry);
      entries.delete(key); // expired leftover of the same key
      if (entries.size >= capacity) prune(acceptedAt);
      if (entries.size >= capacity) return "capacity";
      entries.set(key, Math.max(acceptedAt, entry.ts) + PEER_FRESHNESS_MS);
      return "admitted";
    },
    prune: (now = Date.now()) => prune(now),
  };
}

/** What an envelope's grant must permit. Without it, envelopes with a grant are refused. */
export type EnvelopeGrantContext = {
  store: StateStore;
  /** This device's own DID, for grants that name their verifiers. */
  verifier?: string;
};
type WithGrants = {
  /** `request` names the operation that this envelope stands for; undefined refuses it. */
  grants?: EnvelopeGrantContext & { request(envelope: SignedEnvelopeV2): { use: GrantPurpose; act: string; res: string } | undefined };
};
export type RecordVerifyContext = WithGrants & {
  channel: "record";
  /** Receiver clock, epoch ms. Defaults to Date.now(). */
  now?: number;
  /** Digest de-duplication (step 7); register digests only after the record was applied. */
  isKnownDigest?: (digest: string) => boolean;
};
export type PeerVerifyContext = WithGrants & {
  channel: "peer";
  /** The room the message actually arrived in. */
  roomId: string;
  /** Transport-verified sender ID (never taken from the message). */
  senderPeerId: string;
  /** This node's transport ID. */
  selfPeerId: string;
  now?: number;
  /** Replay check (step 7). Call `admit` after application authorisation. */
  nonces?: Pick<NonceCache, "has">;
};
export type VerifyEnvelopeContext = RecordVerifyContext | PeerVerifyContext;

export type VerifiedEnvelope<E extends SignedEnvelopeV2 = SignedEnvelopeV2> = {
  ok: true;
  leaf: string;
  /** Who acts: the grant's issuer, or the signer itself. */
  person: string;
  /** True only when a valid grant was attached. */
  delegated: boolean;
  /**
   * True when it carries a delegation in the old format. That proves nothing about the person, so `person`
   * is the device; show the message under the device's name, marked as the old format.
   */
  legacyDelegation: boolean;
  envelope: E;
  /** Record digest (for peers, informational only; peers de-duplicate by nonce). */
  digest: string;
};
export type EnvelopeRejection = { ok: false; reason: EnvelopeRejectReason };

/**
 * Verifies a raw received envelope in the spec's order (size, strict parse,
 * schema, context/time, signature, grant/person, replay/duplicate).
 * Never throws for bad input. Identity is not authorisation: apply the
 * type's rules next, then register the nonce/digest.
 */
export async function verifyEnvelope(input: string | Uint8Array, context: RecordVerifyContext): Promise<VerifiedEnvelope<RecordEnvelopeV2> | EnvelopeRejection>;
export async function verifyEnvelope(input: string | Uint8Array, context: PeerVerifyContext): Promise<VerifiedEnvelope<PeerEnvelopeV2> | EnvelopeRejection>;
export async function verifyEnvelope(input: string | Uint8Array, context: VerifyEnvelopeContext): Promise<VerifiedEnvelope | EnvelopeRejection>;
export async function verifyEnvelope(input: string | Uint8Array, context: VerifyEnvelopeContext): Promise<VerifiedEnvelope | EnvelopeRejection> {
  try {
    return await verifyOrThrow(input, context);
  } catch (error) {
    if (error instanceof EnvelopeError || error instanceof StrictJsonError) return { ok: false, reason: error.reason };
    throw error;
  }
}

async function verifyOrThrow(input: string | Uint8Array, context: VerifyEnvelopeContext): Promise<VerifiedEnvelope> {
  const now = context.now ?? Date.now();
  // 1. Size of the actual received bytes. UTF-8 length >= UTF-16 length, so skip encoding huge strings.
  const max = context.channel === "peer" ? PEER_ENVELOPE_MAX_BYTES : RECORD_ENVELOPE_MAX_BYTES;
  const size = typeof input === "string" ? (input.length > max ? Infinity : utf8Length(input)) : input.length;
  if (size > max) reject("size");
  // 2. Strict parse.
  const e = parseStrictJson(input);
  // 3. Schema; 4. context and time.
  checkSchema(e, context.channel, true);
  if (e.kind === "record") {
    if (e.ts - now > RECORD_FUTURE_SKEW_MS) reject("future-ts");
  } else {
    const peer = context as PeerVerifyContext;
    if (e.roomId !== peer.roomId) reject("room");
    if (e.peerId !== peer.senderPeerId) reject("sender");
    if (e.toPeerId !== null && e.toPeerId !== peer.selfPeerId) reject("recipient");
    if (Math.abs(now - e.ts) > PEER_FRESHNESS_MS) reject("freshness");
  }
  // 5. Signature by fromId.
  let signed = false;
  try { signed = await verifyStringWithDid(e.fromId, envelopeSigningString(e), e.signature); } catch { /* invalid */ }
  if (!signed) reject("signature");
  // 6. Grant (at the signed ts for records, at now for peers) or direct person.
  const at = e.kind === "record" ? e.ts : now;
  const delegated = own(e, "grant"), legacyDelegation = own(e, "delegation");
  if (delegated) {
    const { grants } = context, request = grants?.request(e);
    if (!grants || !request) return reject("grant");
    try {
      const grant = await checkGrant(e.grant!);
      if (!isPersonGrant(grant.chain[0]!, e.fromId, e.personId)) reject("grant");
      evaluateGrant(grant, { holder: e.fromId, verifier: grants.verifier, ...request, at }, grants.store);
    } catch (error) {
      if (error instanceof AuthError) reject("grant");
      throw error;
    }
  } else if (legacyDelegation) {
    const d = e.delegation as unknown as Record<string, unknown>;
    const valid = d.root === e.personId && await verifyDelegation(d, { now: at, leaf: e.fromId });
    if (!valid) reject("delegation");
  } else if (e.personId !== e.fromId) reject("person");
  // 7. Replay / duplicate (check only; the caller registers after authorisation).
  const digest = await recordDigest(e);
  if (e.kind === "peer") {
    if (context.channel === "peer" && context.nonces?.has(e, now)) reject("nonce");
  } else if (context.channel === "record" && context.isKnownDigest?.(digest)) reject("duplicate-digest");
  return { ok: true, leaf: e.fromId, person: legacyDelegation ? e.fromId : e.personId, delegated, legacyDelegation, envelope: e, digest };
}

export type RecordOrderInput = { envelope: Pick<RecordEnvelopeV2, "collection" | "type" | "recordId" | "rev" | "ts">; digest: string };

/**
 * Orders two authorised records with the same (collection, type, recordId) by
 * (rev, ts, digest); a positive result means `a` wins. Throws if they identify
 * different records.
 */
export function compareRecords(a: RecordOrderInput, b: RecordOrderInput): number {
  const x = a.envelope, y = b.envelope;
  if (x.collection !== y.collection || x.type !== y.type || x.recordId !== y.recordId) {
    throw new TypeError("compareRecords: records have different (collection, type, recordId)");
  }
  if (x.rev !== y.rev) return x.rev < y.rev ? -1 : 1;
  if (x.ts !== y.ts) return x.ts < y.ts ? -1 : 1;
  return a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0;
}
