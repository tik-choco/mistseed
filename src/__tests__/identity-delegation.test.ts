import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDelegation, createDidIdentity, delegationSigningPayload, loadDelegation, parseDelegation, resolveWireSender,
  SHARED_DELEGATION_KEY, signWire, verifyDelegation, verifyWire,
  type DelegationV1, type DidIdentity } from "../identity/index.js";
import { signDelegation } from "./legacy-delegation.js";
import { memoryStorage } from "./fixtures.js";

const DAY = 24 * 60 * 60 * 1000, now = Date.parse("2026-01-01T00:00:00.000Z");
let root: DidIdentity, leaf: DidIdentity, other: DidIdentity, delegation: DelegationV1;
beforeAll(async () => {
  [root, leaf, other] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
  delegation = await signDelegation(root, leaf.did, { now });
});
beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("DelegationV1 (old data)", () => {
  it("verifies the key-sorted payload", async () => {
    expect(delegation).toMatchObject({ v: 1, root: root.did, leaf: leaf.did, iat: "2026-01-01T00:00:00.000Z", exp: "2026-03-02T00:00:00.000Z" });
    expect(delegationSigningPayload(delegation)).toBe(`{"exp":"2026-03-02T00:00:00.000Z","iat":"2026-01-01T00:00:00.000Z","leaf":"${leaf.did}","root":"${root.did}","v":1}`);
    expect(await verifyDelegation(delegation, { now, leaf: leaf.did })).toBe(true);
    expect(await verifyDelegation(delegation, { now: new Date(now + 30 * DAY) })).toBe(true);
  });

  it("enforces each verification rule", async () => {
    const bad = async (patch: Partial<Record<keyof DelegationV1, unknown>>, opts: { now?: number; leaf?: string } = { now }) =>
      verifyDelegation({ ...delegation, ...patch }, opts);
    expect(await verifyDelegation(null)).toBe(false);
    expect(await verifyDelegation("x")).toBe(false);
    expect(await bad({ v: 2 })).toBe(false);
    expect(await bad({ root: 1 })).toBe(false);
    expect(await bad({ sig: undefined })).toBe(false);
    expect(await bad({ root: "did:web:example.com" })).toBe(false);
    expect(await verifyDelegation(await signDelegation(root, root.did, { now }), { now })).toBe(false);
    expect(await bad({ iat: "not a date" })).toBe(false);
    expect(await bad({ iat: delegation.exp })).toBe(false);
    expect(await verifyDelegation(await signDelegation(root, leaf.did, { now, ttlMs: 401 * DAY }), { now })).toBe(false);
    expect(await verifyDelegation(await signDelegation(root, leaf.did, { now, ttlMs: 400 * DAY }), { now })).toBe(true);
    expect(await bad({}, { now: now - 4 * 60_000 })).toBe(true);
    expect(await bad({}, { now: now - 6 * 60_000 })).toBe(false);
    expect(await bad({}, { now: Date.parse(delegation.exp) + 6 * 60_000 })).toBe(false);
    expect(await bad({}, { now, leaf: other.did })).toBe(false);
    expect(await bad({ leaf: other.did })).toBe(false);
    expect(await bad({ sig: "A".repeat(86) })).toBe(false);
    expect(await bad({ sig: "!" })).toBe(false);
  });

  it("parses without verifying and never throws", () => {
    expect(parseDelegation(JSON.stringify({ ...delegation, extra: true }))).toEqual(delegation);
    for (const raw of [null, undefined, "", "{", "[]", JSON.stringify({ ...delegation, v: "1" }), JSON.stringify({ ...delegation, exp: 0 })]) {
      expect(parseDelegation(raw)).toBeUndefined();
    }
  });
});

describe("saved delegation of an older version", () => {
  it("can be found and cleared", () => {
    expect(loadDelegation()).toBeUndefined();
    localStorage.setItem(SHARED_DELEGATION_KEY, JSON.stringify(delegation));
    expect(loadDelegation()).toEqual(delegation);
    clearDelegation();
    expect(localStorage.getItem("tc-shared-did-delegation-v1")).toBeNull();
  });

  it("swallows storage failures", () => {
    const fail = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, removeItem: fail });
    expect(() => clearDelegation()).not.toThrow();
    expect(loadDelegation()).toBeUndefined();
  });
});

describe("signed wire", () => {
  it("signs every field and never takes the sender for the root of an old delegation", async () => {
    const live = await signDelegation(root, leaf.did);
    const wire = await signWire({ type: "tc-chat:post", fromId: leaf.did, text: "hi", signature: "stale", delegation: live }, leaf);
    expect(wire.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(await verifyWire(wire)).toBe(true);
    expect(await resolveWireSender(wire)).toEqual({ id: leaf.did, leaf: leaf.did, legacyDelegation: true });
    expect(await verifyWire({ ...wire, text: "edited" })).toBe(false);
    expect(await resolveWireSender({ ...wire, delegation: undefined })).toBeNull();
  });

  it("rejects mismatched signers and malformed messages", async () => {
    const plain = await signWire({ fromId: leaf.did, n: 1 }, leaf);
    expect(await resolveWireSender(plain)).toEqual({ id: leaf.did, leaf: leaf.did, legacyDelegation: false });
    await expect(signWire({ fromId: other.did }, leaf)).rejects.toThrow(/fromId/);
    expect(await verifyWire({ fromId: 1, signature: "x" })).toBe(false);
    expect(await verifyWire({ fromId: "did:web:x", signature: plain.signature })).toBe(false);
    expect(await verifyWire({ ...plain, signature: "!" })).toBe(false);
  });
});
