import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptAvatarMessage, acceptProfileEnvelope, acceptProfileRecord, buildAvatarMessage, buildProfileEnvelope, ProfileError,
  publishSharedProfile, readSharedProfile, subscribeSharedProfile, USER_PROFILE_STORAGE_KEY, USER_PROFILE_TOPIC,
  type ProfileBody,
} from "../profile/index.js";
import { createSharedBus } from "../bus.js";
import { canonicalJson, createNonceCache, envelopeSigningString, signEnvelope, type PeerEnvelopeV2 } from "../envelope/index.js";
import { createDidIdentity, didKeyFromEd25519PublicKey, didSignerFromCryptoKey, signStringWithDidIdentity, type DidSigner } from "../identity/didKey.js";
import { issueGrant, StateStore } from "../auth/index.js";
import { signDelegation } from "./legacy-delegation.js";
import { memoryStorage } from "./fixtures.js";

const now = Date.parse("2026-11-30T00:00:00.000Z");
const encoder = new TextEncoder();
const VRM_REF = "bafyvrmcid";

async function nonExtractableSigner(): Promise<DidSigner> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return didSignerFromCryptoKey(didKeyFromEd25519PublicKey(raw), pair.privateKey);
}
const reasonOf = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e as { reason?: string }).reason);

describe("buildProfileEnvelope / acceptProfileRecord", () => {
  it("round-trips a direct profile and chains revisions from the previous winner", async () => {
    const identity = await createDidIdentity();
    const first = await buildProfileEnvelope(identity, { body: { displayName: "Tea", emoji: "🍵" }, now });
    expect(first).toMatchObject({ v: 2, kind: "record", type: "tc:profile", collection: "tc:profile", recordId: identity.did, personId: identity.did, op: "put", rev: 1, ts: now });
    expect(first.body).toEqual({ displayName: "Tea", emoji: "🍵", updatedAt: now });
    const accepted = await acceptProfileRecord(canonicalJson(first), { now });
    expect(accepted).toMatchObject({ ok: true, leaf: identity.did, person: identity.did, delegated: false, body: first.body });
    // Non-canonical whitespace in transit still verifies (size is measured as received).
    expect((await acceptProfileRecord(JSON.stringify(first, null, 2), { now })).ok).toBe(true);

    const same = await buildProfileEnvelope(identity, { previous: { rev: first.rev, body: first.body as ProfileBody }, body: { displayName: "Tea", emoji: "🍵" }, now: now + 10 });
    expect(same.rev).toBe(2);
    expect((same.body as ProfileBody).updatedAt).toBe(now); // unchanged content keeps updatedAt
    const changed = await buildProfileEnvelope(identity, { previous: { rev: same.rev, body: same.body as ProfileBody }, body: { displayName: "Tea", bio: "hello" }, now: now - 5 });
    expect(changed.rev).toBe(3);
    expect(changed.body).toEqual({ displayName: "Tea", bio: "hello", updatedAt: now + 1 }); // monotonic, emoji cleared
    expect((await acceptProfileRecord(canonicalJson(changed), { now })).ok).toBe(true);
  });

  it("round-trips a delegated profile signed by a non-extractable leaf (recordId is the root)", async () => {
    const root = await createDidIdentity();
    const leaf = await nonExtractableSigner();
    const grant = await issueGrant(root, { aud: leaf.did, rel: "device", use: "profile", res: "*", nbf: now }), grants = { store: new StateStore() };
    const envelope = await buildProfileEnvelope(leaf, { grant, body: { displayName: "Leaf", color: "#aabbcc" }, now });
    expect(envelope).toMatchObject({ fromId: leaf.did, personId: root.did, recordId: root.did });
    expect(await acceptProfileRecord(canonicalJson(envelope), { now, grants })).toMatchObject({ ok: true, leaf: leaf.did, person: root.did, delegated: true });
    // The record digest de-duplication of verifyEnvelope is passed through.
    const digest = (await acceptProfileRecord(canonicalJson(envelope), { now, grants }) as { digest: string }).digest;
    expect(await acceptProfileRecord(canonicalJson(envelope), { now, grants, isKnownDigest: d => d === digest })).toEqual({ ok: false, reason: "duplicate-digest" });
    // A grant for one room does not cover a record that belongs to none, and an old delegation covers nothing.
    const oneRoom = await issueGrant(root, { aud: leaf.did, rel: "device", use: "profile", res: "room", nbf: now });
    const body = { displayName: "Leaf" };
    expect(await acceptProfileRecord(canonicalJson(await buildProfileEnvelope(leaf, { grant: oneRoom, body, now })), { now, grants })).toEqual({ ok: false, reason: "grant" });
    const { signature: _signature, grant: _grant, ...unsigned } = envelope;
    const old = { ...unsigned, delegation: await signDelegation(root, leaf.did, { now }) };
    const raw = canonicalJson({ ...old, signature: await signStringWithDidIdentity(leaf, envelopeSigningString(old)) });
    expect(await acceptProfileRecord(raw, { now, grants })).toEqual({ ok: false, reason: "profile-authorisation" });
  });

  it("rejects invalid bodies and reserved fields before signing", async () => {
    const identity = await createDidIdentity();
    const build = (body: object) => buildProfileEnvelope(identity, { body: body as ProfileBody, now });
    expect(await reasonOf(build({ displayName: " padded " }))).toBe("displayName");
    expect(await reasonOf(build({ displayName: "Tea", color: "red" }))).toBe("color");
    expect(await reasonOf(build({ displayName: "Tea", vrmRef: VRM_REF }))).toBe("fields");
    expect(await reasonOf(build({ displayName: "Tea", imageCid: "data:image/png;base64,AAAA" }))).toBe("imageCid");
    await expect(build({})).rejects.toBeInstanceOf(ProfileError);
  });

  it("refuses envelopes over 7,800 UTF-8 bytes, but accepts one just under", async () => {
    const identity = await createDidIdentity();
    const links = Array.from({ length: 8 }, (_, i) => ({ url: `https://example.com/${i}/` + "a".repeat(480), label: "link" }));
    const big = { displayName: "Tea", bio: "😀".repeat(1000), links };
    const error = await buildProfileEnvelope(identity, { body: big, now }).then(() => undefined, (e: unknown) => e);
    expect(error).toMatchObject({ name: "ProfileError", reason: "profile-size" });

    // Binary search the largest bio (4-byte scalars, within the 1,000-scalar cap) that still fits: it is accepted, one more byte is not.
    let lo = 0, hi = 1000;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const ok = await buildProfileEnvelope(identity, { body: { ...big, bio: "😀".repeat(mid) }, now }).then(() => true, () => false);
      if (ok) lo = mid; else hi = mid - 1;
    }
    expect(lo).toBeGreaterThan(0);
    expect(lo).toBeLessThan(1000);
    const fits = await buildProfileEnvelope(identity, { body: { ...big, bio: "😀".repeat(lo) }, now });
    expect(encoder.encode(canonicalJson(fits)).length).toBeLessThanOrEqual(7800);
    expect(await reasonOf(buildProfileEnvelope(identity, { body: { ...big, bio: "😀".repeat(lo + 1) }, now }))).toBe("profile-size");
    expect((await acceptProfileRecord(canonicalJson(fits), { now })).ok).toBe(true);
  });

  describe("application reason codes on received records", () => {
    const record = async (fields: Partial<{ type: string; collection: string; recordId: string; op: "put" | "delete"; body: object }> = {}, signerOverride?: DidSigner) => {
      const signer = signerOverride ?? await createDidIdentity();
      const person = signer.did;
      const envelope = await signEnvelope(signer, {
        kind: "record", type: fields.type ?? "tc:profile", collection: fields.collection ?? "tc:profile", recordId: fields.recordId ?? person,
        rev: 1, op: fields.op ?? "put", ts: now, body: (fields.body ?? { displayName: "Tea", updatedAt: now }) as never,
      });
      return canonicalJson(envelope);
    };
    const accept = async (raw: string) => (await acceptProfileRecord(raw, { now }) as { ok: boolean; reason?: string }).reason;

    it("profile-authorisation: wrong recordId, op or collection", async () => {
      expect(await accept(await record({ recordId: (await createDidIdentity()).did }))).toBe("profile-authorisation");
      expect(await accept(await record({ op: "delete" }))).toBe("profile-authorisation");
      expect(await accept(await record({ collection: "tc:other" }))).toBe("profile-authorisation");
    });

    it("avatar-authorisation: tc:avatar sent as a record", async () => {
      expect(await accept(await record({ type: "tc:avatar", body: { vrmRef: VRM_REF } }))).toBe("avatar-authorisation");
    });

    it("type: unknown types are not application-authorised", async () => {
      expect(await accept(await record({ type: "app:note", collection: "app:note" }))).toBe("type");
    });

    it("profile-size: a signed record over 7,800 bytes as received", async () => {
      const links = Array.from({ length: 8 }, (_, i) => ({ url: `https://example.com/${i}/` + "a".repeat(480) }));
      const raw = await record({ body: { displayName: "Tea", bio: "a".repeat(4000), links, updatedAt: now } });
      expect(encoder.encode(raw).length).toBeGreaterThan(7800);
      expect(await accept(raw)).toBe("profile-size");
    });

    it("passes through body validation reasons and envelope reasons", async () => {
      expect(await accept(await record({ body: { displayName: "Tea" } }))).toBe("updatedAt");
      expect(await accept(await record({ body: { displayName: "Tea", vrmRef: VRM_REF, updatedAt: now } }))).toBe("fields");
      expect(await accept("{}")).toBe("schema");
      expect(await acceptProfileRecord(await record(), { now: now - 600_000 })).toEqual({ ok: false, reason: "future-ts" });
    });
  });
});

describe("buildAvatarMessage / acceptAvatarMessage", () => {
  const context = { roomId: "room", senderPeerId: "peer-a", selfPeerId: "peer-b", now };

  it("round-trips a direct message and leaves nonce registration to the caller", async () => {
    const identity = await createDidIdentity();
    const message = await buildAvatarMessage(identity, { roomId: "room", peerId: "peer-a", body: { vrmRef: VRM_REF, vrmChecksum: "0".repeat(64) }, now });
    expect(message).toMatchObject({ kind: "peer", type: "tc:avatar", roomId: "room", peerId: "peer-a", toPeerId: null, personId: identity.did, ts: now });
    const nonces = createNonceCache({ capacity: 8 });
    const accepted = await acceptAvatarMessage(canonicalJson(message), { ...context, nonces });
    expect(accepted).toMatchObject({ ok: true, person: identity.did, delegated: false, body: { vrmRef: VRM_REF, vrmChecksum: "0".repeat(64) } });
    if (!accepted.ok) throw new Error("unreachable");
    expect(nonces.size).toBe(0);
    expect(nonces.admit(accepted.envelope, now)).toBe("admitted");
    expect(await acceptAvatarMessage(canonicalJson(message), { ...context, nonces })).toEqual({ ok: false, reason: "nonce" });
  });

  it("round-trips a delegated, addressed message", async () => {
    const root = await createDidIdentity();
    const leaf = await nonExtractableSigner();
    const grant = await issueGrant(root, { aud: leaf.did, rel: "device", use: "profile", res: "room", nbf: now }), grants = { store: new StateStore() };
    const message = await buildAvatarMessage(leaf, { roomId: "room", peerId: "peer-a", toPeerId: "peer-b", body: { vrmRef: VRM_REF, thumbCid: "thumb-1" }, grant, now });
    expect(message.toPeerId).toBe("peer-b");
    expect(await acceptAvatarMessage(canonicalJson(message), { ...context, grants })).toMatchObject({ ok: true, leaf: leaf.did, person: root.did, delegated: true, body: { vrmRef: VRM_REF, thumbCid: "thumb-1" } });
    expect(await acceptAvatarMessage(canonicalJson(message), { ...context, selfPeerId: "peer-c" })).toEqual({ ok: false, reason: "recipient" });
    expect(await acceptAvatarMessage(canonicalJson(message), { ...context, roomId: "elsewhere" })).toEqual({ ok: false, reason: "room" });
  });

  it("rejects bad bodies at build time (ref/avatar) and on receipt (ref)", async () => {
    const identity = await createDidIdentity();
    const bad = (body: object) => buildAvatarMessage(identity, { roomId: "room", peerId: "peer-a", body: body as never, now });
    expect(await reasonOf(bad({ vrmRef: "not a ref!" }))).toBe("ref");
    expect(await reasonOf(bad({ vrmRef: VRM_REF, vrmChecksum: "XYZ" }))).toBe("avatar");
    const raw = canonicalJson(await signEnvelope(identity, { kind: "peer", type: "tc:avatar", roomId: "room", peerId: "peer-a", toPeerId: null, ts: now, body: { vrmRef: "not a ref!" } }));
    expect(await acceptAvatarMessage(raw, context)).toEqual({ ok: false, reason: "ref" });
  });

  it("avatar-authorisation / profile-authorisation / type through the generic entry point", async () => {
    const identity = await createDidIdentity();
    const peer = (type: string, body: object): Promise<PeerEnvelopeV2> => signEnvelope(identity, { kind: "peer", type, roomId: "room", peerId: "peer-a", toPeerId: null, ts: now, body: body as never });
    const generic = async (envelope: PeerEnvelopeV2) => acceptProfileEnvelope(canonicalJson(envelope), { channel: "peer", ...context });
    expect(await generic(await peer("tc:profile", { displayName: "Tea", updatedAt: now }))).toEqual({ ok: false, reason: "profile-authorisation" });
    expect(await generic(await peer("app:chat", {}))).toEqual({ ok: false, reason: "type" });
    expect(await generic(await peer("tc:avatar", { vrmRef: VRM_REF }))).toMatchObject({ ok: true, body: { vrmRef: VRM_REF } });
    // A record channel context never yields a peer's body.
    expect(await acceptProfileRecord(canonicalJson(await peer("tc:avatar", { vrmRef: VRM_REF })), { now })).toEqual({ ok: false, reason: "schema" });
  });
});

describe("user-profile shared bus helpers", () => {
  class FakeChannel extends EventTarget {
    static opened = new Set<FakeChannel>();
    name: string;
    constructor(name: string) { super(); this.name = name; FakeChannel.opened.add(this); }
    postMessage(message: unknown) {
      for (const channel of FakeChannel.opened) if (channel !== this && channel.name === this.name) channel.dispatchEvent(new MessageEvent("message", { data: message }));
    }
    close() { FakeChannel.opened.delete(this); }
  }
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    FakeChannel.opened.clear();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("uses the spec topic, storage key and an empty meta", () => {
    expect([USER_PROFILE_TOPIC, USER_PROFILE_STORAGE_KEY]).toEqual(["user-profile", "tc-shared-user-profile-v1"]);
    expect(readSharedProfile()).toBeNull();
    publishSharedProfile("cid-1", { app: "writer-app" });
    const raw = JSON.parse(localStorage.getItem("tc-shared-user-profile-v1")!) as Record<string, unknown>;
    expect(raw).toEqual({ cid: "cid-1", meta: {}, updatedAt: expect.any(String), from: "writer-app" });
    expect(readSharedProfile()).toEqual(raw);
    expect(readSharedProfile({ app: "reader-app" })).toEqual(raw);
  });

  it("notifies subscribers, supports an injected bus and unsubscribes", () => {
    const bus = createSharedBus("shared");
    const listener = vi.fn();
    const off = subscribeSharedProfile(listener, { bus });
    publishSharedProfile("cid-2", { bus });
    expect(listener).toHaveBeenCalled();
    expect(listener.mock.calls.every(([record]) => record.cid === "cid-2" && record.from === "shared")).toBe(true);
    const calls = listener.mock.calls.length;
    off();
    publishSharedProfile("cid-3", { bus });
    expect(listener).toHaveBeenCalledTimes(calls);
    expect(readSharedProfile({ bus })?.cid).toBe("cid-3");
  });

  it("refuses an empty CID and ignores an empty or foreign pointer", () => {
    expect(() => publishSharedProfile("")).toThrow(TypeError);
    expect(localStorage.getItem("tc-shared-user-profile-v1")).toBeNull();
    const listener = vi.fn();
    const off = subscribeSharedProfile(listener);
    createSharedBus("other").publish("user-profile", "", {}); // another writer, empty pointer
    createSharedBus("other").publish("unrelated", "cid-x", {});
    expect(listener).not.toHaveBeenCalled();
    expect(readSharedProfile()).toBeNull();
    off();
  });

  it("carries the CID of a verified envelope end to end", async () => {
    const identity = await createDidIdentity();
    const envelope = await buildProfileEnvelope(identity, { body: { displayName: "Tea" }, now });
    const store = new Map([["cid-env", canonicalJson(envelope)]]); // stand-in for the content store
    publishSharedProfile("cid-env");
    const pointer = readSharedProfile();
    expect(pointer?.cid).toBe("cid-env");
    expect(await acceptProfileRecord(store.get(pointer!.cid)!, { now })).toMatchObject({ ok: true, person: identity.did });
  });
});
