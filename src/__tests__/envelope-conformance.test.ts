import { describe, expect, it } from "vitest";
import ts from "typescript";
import { acceptAvatarMessage, acceptProfileEnvelope, acceptProfileRecord } from "../profile/index.js";
import { createDidIdentity, didKeyFromEd25519PublicKey, didSignerFromCryptoKey, signStringWithDidIdentity, type DidSigner } from "../identity/didKey.js";
import { grantResource, issueGrant, issueState, StateStore, type IssueGrantOptions } from "../auth/index.js";
import { signDelegation } from "./legacy-delegation.js";
import {
  canonicalJson, compareRecords, createNonceCache, envelopeSigningBytes, envelopeSigningString, ENVELOPE_DELEGATION_MAX_BYTES, ENVELOPE_ID_MAX_BYTES,
  EnvelopeError, parseStrictJson, PEER_ENVELOPE_MAX_BYTES, RECORD_ENVELOPE_MAX_BYTES, signEnvelope, StrictJsonError, verifyEnvelope,
  type DelegationV1, type JsonObject, type PeerVerifyContext, type RecordVerifyContext, type SignedEnvelopeV2, type VerifiedEnvelope, type VerifyEnvelopeContext,
} from "../envelope/index.js";

// Synced from protocol by scripts/sync-vectors.mjs; inputs are raw strings, never re-serialised.
// (ts.sys instead of node:fs: this repo has no @types/node.)
function load(name: string) {
  const text = ts.sys.readFile(ts.sys.resolvePath(`src/__tests__/vectors/${name}`), "utf8");
  if (text === undefined) throw new Error(`Missing ${name}; run npm run sync-vectors`);
  return JSON.parse(text);
}
const canonicalVectors = load("canonical-json.json") as {
  cases: { id: string; input?: string; inputHex?: string; expected: { accepted: true; canonical: string } | { accepted: false; reason: string } }[];
};
type FixtureContext = {
  channel: "record" | "peer"; roomId: string; senderPeerId: string; selfPeerId: string; now: number;
  seenNonces: { roomId: string; peerId: string; fromId: string; nonce: string; ts: number; acceptedAt: number }[];
  seenDigests: string[];
  verifier: string;
  states: string[];
};
type EnvelopeCase = {
  id: string; input: string; byteLength: number; context: FixtureContext;
  expected: { accepted: true; identity: { leaf: string; person: string; delegated: boolean; legacyDelegation: boolean }; signingString: string; signature: string; digest: string }
    | { accepted: false; reason: string };
};
const envelopeVectors = load("signed-envelope-v2.json") as {
  keys: Record<"root" | "leaf" | "other" | "nextRoot", { dummySeedByte: number; did: string }>;
  cases: EnvelopeCase[];
  mergeCases: { id: string; inputCaseIds: [string, string]; expectedWinner: string }[];
};

const encoder = new TextEncoder();
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], b => parseInt(b, 16));

describe("canonical-json.json", () => {
  it.each(canonicalVectors.cases.map(c => [c.id, c] as const))("%s", (_id, c) => {
    const input = c.inputHex !== undefined ? fromHex(c.inputHex) : encoder.encode(c.input!);
    let actual: { accepted: true; canonical: string } | { accepted: false; reason: string };
    try { actual = { accepted: true, canonical: canonicalJson(parseStrictJson(input)) }; }
    catch (error) {
      if (!(error instanceof StrictJsonError)) throw error;
      actual = { accepted: false, reason: error.reason };
    }
    expect(actual).toEqual(c.expected);
    // Strings parse identically to their UTF-8 bytes.
    if (c.input !== undefined) {
      const viaString = (() => { try { return canonicalJson(parseStrictJson(c.input!)); } catch (e) { return (e as StrictJsonError).reason; } })();
      expect(viaString).toBe(c.expected.accepted ? c.expected.canonical : c.expected.reason);
    }
  });

  it("keeps __proto__ as an own data key and rejects non-JSON values", () => {
    const parsed = parseStrictJson('{"__proto__":{"x":1}}') as JsonObject;
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.keys(parsed)).toEqual(["__proto__"]);
    for (const bad of [{ a: undefined }, [1.5], -0, new Date(0), () => 1, [, 1]]) expect(() => canonicalJson(bad)).toThrow(StrictJsonError);
  });

  it("bounds nesting depth instead of overflowing the stack", () => {
    expect(() => parseStrictJson("[".repeat(20_000) + "]".repeat(20_000))).toThrow(expect.objectContaining({ reason: "depth" }));
  });
});

// ---- Application layer (step 8): the library implements the tc:profile / tc:avatar rules.
/** Profile data as docs/auth.md says; "tc:test" is a type of the fixtures alone. */
function requestOf(e: SignedEnvelopeV2): { use: "chat" | "profile"; act: string; res: string } {
  if (e.type === "tc:test") return { use: "chat", act: "post", res: grantResource(e.kind === "peer" ? e.roomId : e.collection) };
  return { use: "profile", act: "publish", res: e.kind === "peer" ? grantResource(e.roomId) : "*" };
}

async function toContext(c: FixtureContext): Promise<VerifyEnvelopeContext> {
  const store = new StateStore(Object.values(envelopeVectors.keys).map(key => key.did));
  for (const state of c.states) await store.add(state, c.now);
  const grants = { store, verifier: c.verifier, request: requestOf };
  if (c.channel === "record") return { channel: "record", now: c.now, grants, isKnownDigest: d => c.seenDigests.includes(d) };
  const nonces = createNonceCache({ capacity: 64 });
  for (const n of c.seenNonces) expect(nonces.admit(n, n.acceptedAt)).toBe("admitted");
  return { channel: "peer", roomId: c.roomId, senderPeerId: c.senderPeerId, selfPeerId: c.selfPeerId, now: c.now, grants, nonces };
}

async function run(c: EnvelopeCase) {
  const bytes = encoder.encode(c.input);
  expect(bytes.length).toBe(c.byteLength);
  const result = await verifyEnvelope(bytes, await toContext(c.context));
  if (!result.ok) return { result, actual: { accepted: false, reason: result.reason } };
  // "tc:test" is the fixtures' generic type; the library only knows tc:profile / tc:avatar.
  const accepted = result.envelope.type === "tc:test" ? result : await acceptProfileEnvelope(bytes, await toContext(c.context));
  if (!accepted.ok) return { result, actual: { accepted: false, reason: accepted.reason } };
  // The channel-specific entry points agree with the generic one.
  if (accepted.envelope.type !== "tc:test") {
    const { channel: _channel, ...rest } = await toContext(c.context);
    const specific = c.context.channel === "record"
      ? await acceptProfileRecord(bytes, rest as Omit<RecordVerifyContext, "channel">)
      : await acceptAvatarMessage(bytes, rest as Omit<PeerVerifyContext, "channel">);
    expect(specific).toEqual(accepted);
  }
  return {
    result,
    actual: {
      accepted: true,
      identity: { leaf: result.leaf, person: result.person, delegated: result.delegated, legacyDelegation: result.legacyDelegation },
      signingString: new TextDecoder().decode(envelopeSigningBytes(result.envelope)),
      signature: result.envelope.signature,
      digest: result.digest,
    },
  };
}

describe("signed-envelope-v2.json", () => {
  it.each(envelopeVectors.cases.map(c => [c.id, c] as const))("%s", async (_id, c) => {
    const { result, actual } = await run(c);
    expect(actual).toEqual(c.expected);
    // The raw string form behaves identically to its UTF-8 bytes.
    expect(await verifyEnvelope(c.input, await toContext(c.context))).toEqual(result);
  });

  it.each(envelopeVectors.mergeCases.map(m => [m.id, m] as const))("merge %s", async (_id, m) => {
    const candidates = await Promise.all(m.inputCaseIds.map(async id => {
      const { result } = await run(envelopeVectors.cases.find(c => c.id === id)!);
      expect(result.ok).toBe(true);
      const verified = result as VerifiedEnvelope;
      expect(verified.envelope.kind).toBe("record");
      return { id, envelope: verified.envelope as Extract<SignedEnvelopeV2, { kind: "record" }>, digest: verified.digest };
    }));
    for (const order of [candidates, [...candidates].reverse()]) {
      expect(order.reduce((winner, item) => compareRecords(item, winner) > 0 ? item : winner).id).toBe(m.expectedWinner);
    }
  });

  it("verifies the relayed record independently of the outer peer", async () => {
    const c = envelopeVectors.cases.find(c => c.id === "relayed-record-in-body")!;
    const outer = await verifyEnvelope(c.input, await toContext(c.context));
    expect(outer.ok).toBe(true);
    const inner = (outer as VerifiedEnvelope).envelope.body.record;
    const result = await verifyEnvelope(canonicalJson(inner), { channel: "record", now: c.context.now });
    expect(result).toMatchObject({ ok: true, leaf: envelopeVectors.keys.root.did, person: envelopeVectors.keys.root.did, delegated: false });
  });

  it("reproduces the fixture signature with a non-extractable key from the public test seed", async () => {
    const c = envelopeVectors.cases.find(c => c.id === "direct-record")!;
    const e = parseStrictJson(c.input) as unknown as Extract<SignedEnvelopeV2, { kind: "record" }>;
    const signer = await seedSigner(envelopeVectors.keys.root.dummySeedByte, envelopeVectors.keys.root.did);
    const signed = await signEnvelope(signer, { kind: "record", type: e.type, collection: e.collection, recordId: e.recordId, rev: e.rev, op: e.op, ts: e.ts, body: e.body });
    expect(canonicalJson(signed)).toBe(c.input);
  });

  it("exports the spec size limits", () => {
    expect([PEER_ENVELOPE_MAX_BYTES, RECORD_ENVELOPE_MAX_BYTES, ENVELOPE_ID_MAX_BYTES, ENVELOPE_DELEGATION_MAX_BYTES]).toEqual([7800, 57344, 128, 1024]);
  });
});

async function seedSigner(seedByte: number, did: string): Promise<DidSigner> {
  const pkcs8 = new Uint8Array([...fromHex("302e020100300506032b657004220420"), ...new Uint8Array(32).fill(seedByte)]);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  expect(key.extractable).toBe(false);
  return didSignerFromCryptoKey(did, key);
}

async function nonExtractableSigner(): Promise<DidSigner> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  expect(pair.privateKey.extractable).toBe(false);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return didSignerFromCryptoKey(didKeyFromEd25519PublicKey(raw), pair.privateKey);
}

describe("sign → verify round trips", () => {
  const now = Date.parse("2026-11-30T00:00:00.000Z");
  const peerContext = { channel: "peer" as const, roomId: "room", senderPeerId: "peer-a", selfPeerId: "peer-b", now };

  it("signs a direct record with a stored DidIdentity", async () => {
    const identity = await createDidIdentity();
    const record = await signEnvelope(identity, { kind: "record", type: "app:note", collection: "app:note", recordId: "n1", rev: 1, op: "put", ts: now, body: { text: "日本語 😀" } });
    expect(record.personId).toBe(identity.did);
    const result = await verifyEnvelope(canonicalJson(record), { channel: "record", now });
    expect(result).toMatchObject({ ok: true, leaf: identity.did, person: identity.did, delegated: false });
    // Non-canonical whitespace in transit still verifies.
    expect((await verifyEnvelope(JSON.stringify(record, null, 2), { channel: "record", now })).ok).toBe(true);
  });

  it("signs a granted peer message with a non-extractable CryptoKey leaf and rejects its replay", async () => {
    const root = await createDidIdentity();
    const leaf = await nonExtractableSigner();
    const grant = await issueGrant(root, { aud: leaf.did, rel: "device", use: "chat", res: "room", nbf: now });
    const grants = { store: new StateStore([root.did]), request: () => ({ use: "chat" as const, act: "post", res: "room" }) };
    const message = await signEnvelope(leaf, { kind: "peer", type: "app:chat", roomId: "room", peerId: "peer-a", toPeerId: null, ts: now, body: { text: "hi" }, grant });
    expect(message.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(message.personId).toBe(root.did);
    const nonces = createNonceCache({ capacity: 8 });
    const first = await verifyEnvelope(canonicalJson(message), { ...peerContext, grants, nonces });
    expect(first).toMatchObject({ ok: true, leaf: leaf.did, person: root.did, delegated: true });
    expect(nonces.admit((first as VerifiedEnvelope<typeof message>).envelope, now)).toBe("admitted");
    expect(await verifyEnvelope(canonicalJson(message), { ...peerContext, grants, now: now + 1, nonces })).toEqual({ ok: false, reason: "nonce" });
    // A second, independently generated nonce is accepted.
    const again = await signEnvelope(leaf, { kind: "peer", type: "app:chat", roomId: "room", peerId: "peer-a", toPeerId: null, ts: now, body: { text: "hi" }, grant });
    expect(again.nonce).not.toBe(message.nonce);
    expect((await verifyEnvelope(canonicalJson(again), { ...peerContext, grants, nonces })).ok).toBe(true);

    // Every way in which the grant does not cover the message refuses it, instead of falling back to the device.
    const refused = { ok: false, reason: "grant" }, raw = canonicalJson(again);
    expect(await verifyEnvelope(raw, peerContext)).toEqual(refused);
    for (const request of [() => undefined, () => ({ use: "profile" as const, act: "publish", res: "room" }), () => ({ use: "chat" as const, act: "post", res: "other" })]) {
      expect(await verifyEnvelope(raw, { ...peerContext, grants: { ...grants, request } })).toEqual(refused);
    }
    await grants.store.add(await issueState(root, undefined, { revokeDevices: [{ did: leaf.did }] }, now), now);
    expect(await verifyEnvelope(raw, { ...peerContext, grants })).toEqual(refused);
  });

  it("works with an external (non-WebCrypto-wrapper) signer object", async () => {
    const inner = await nonExtractableSigner();
    const external: DidSigner = { did: inner.did, sign: payload => inner.sign(payload) };
    const record = await signEnvelope(external, { kind: "record", type: "app:x", collection: "c", recordId: "r", rev: 1, op: "delete", ts: now, body: {} });
    expect(await verifyEnvelope(canonicalJson(record), { channel: "record", now })).toMatchObject({ ok: true, delegated: false });
  });

  it("takes an old delegation as proof of nothing, and refuses a broken one", async () => {
    const root = await createDidIdentity();
    const leaf = await nonExtractableSigner();
    const old = async (delegation: DelegationV1) => {
      const { signature: _signature, ...plain } = await signEnvelope(leaf, { kind: "peer", type: "app:chat", roomId: "room", peerId: "peer-a", toPeerId: "peer-b", ts: now, body: {} });
      const unsigned = { ...plain, personId: root.did, delegation };
      return canonicalJson({ ...unsigned, signature: await signStringWithDidIdentity(leaf, envelopeSigningString(unsigned)) });
    };
    expect(await verifyEnvelope(await old(await signDelegation(root, leaf.did, { now })), peerContext))
      .toMatchObject({ ok: true, person: leaf.did, delegated: false, legacyDelegation: true });
    expect(await verifyEnvelope(await old(await signDelegation(root, leaf.did, { now: now - 3 * 86_400_000, ttlMs: 86_400_000 })), peerContext))
      .toEqual({ ok: false, reason: "delegation" });
  });

  it("refuses to sign inconsistent identity, bad schema or oversize envelopes", async () => {
    const identity = await createDidIdentity();
    const other = await createDidIdentity();
    const base = { kind: "record" as const, type: "app:x", collection: "c", recordId: "r", rev: 1, op: "put" as const, ts: now, body: {} };
    const reason = (p: Promise<unknown>) => p.then(() => "signed", (e: unknown) => (e as EnvelopeError).reason);
    expect(await reason(signEnvelope(identity, { ...base, personId: other.did }))).toBe("person");
    expect(await reason(signEnvelope(identity, { ...base, delegation: await signDelegation(other, identity.did) } as never))).toBe("delegation");
    const grant = (aud: string, more: Partial<IssueGrantOptions> = {}) => issueGrant(other, { aud, rel: "device", use: "chat", res: "*", nbf: now, ...more });
    expect(await reason(signEnvelope(identity, { ...base, grant: await grant((await createDidIdentity()).did) }))).toBe("grant");
    expect(await reason(signEnvelope(identity, { ...base, grant: await grant(identity.did, { use: "ai", rel: "guest" }) }))).toBe("grant");
    expect(await reason(signEnvelope(identity, { ...base, grant: await grant(identity.did, { lim: { period: "day", max_requests: 10 } }) }))).toBe("grant");
    expect(await reason(signEnvelope(identity, { ...base, type: "untyped" }))).toBe("schema");
    expect(await reason(signEnvelope(identity, { ...base, rev: 0 }))).toBe("schema");
    expect(await reason(signEnvelope(identity, { ...base, recordId: "x".repeat(129) }))).toBe("schema");
    expect(await reason(signEnvelope(identity, { ...base, body: { big: "x".repeat(RECORD_ENVELOPE_MAX_BYTES) } }))).toBe("size");
    expect(await reason(signEnvelope(identity, { kind: "peer", type: "app:x", roomId: "r", peerId: "p", toPeerId: null, ts: now, body: { big: "x".repeat(PEER_ENVELOPE_MAX_BYTES) } }))).toBe("size");
  });
});

describe("nonce cache", () => {
  const key = { roomId: "r", peerId: "p", fromId: "did:key:zX", nonce: "n" };

  it("retains until max(acceptedAt, ts) + 120000 inclusive", () => {
    const cache = createNonceCache({ capacity: 2 });
    expect(cache.has(key, 0)).toBe(false); // has() never registers
    expect(cache.admit({ ...key, ts: 5_000 }, 1_000)).toBe("admitted");
    expect(cache.admit({ ...key, ts: 5_000 }, 2_000)).toBe("nonce");
    expect(cache.has(key, 125_000)).toBe(true);
    expect(cache.has(key, 125_001)).toBe(false);
    expect(cache.has({ ...key, roomId: "other" }, 2_000)).toBe(false);
    expect(cache.admit({ ...key, ts: 200_000 }, 200_000)).toBe("admitted");
  });

  it("refuses new admissions instead of evicting live entries", () => {
    const cache = createNonceCache({ capacity: 2 });
    expect(cache.admit({ ...key, nonce: "a", ts: 0 }, 0)).toBe("admitted");
    expect(cache.admit({ ...key, nonce: "b", ts: 0 }, 0)).toBe("admitted");
    expect(cache.admit({ ...key, nonce: "c", ts: 0 }, 120_000)).toBe("capacity");
    expect(cache.has({ ...key, nonce: "a" }, 120_000)).toBe(true);
    expect(cache.admit({ ...key, nonce: "c", ts: 0 }, 120_001)).toBe("admitted");
    expect(cache.size).toBe(1);
  });
});
