import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDelegation, createDidIdentity, delegationSigningPayload, loadDelegation, loadDelegationFor, parseDelegation, resolveWireSender,
  saveDelegation, SHARED_DELEGATION_KEY, signDelegation, signWireWithDelegation, subscribeDelegation, verifyDelegation, verifyWire,
  type DelegationV1, type DidIdentity } from "../identity/index.js";
import { memoryStorage } from "./fixtures.js";

const DAY = 24 * 60 * 60 * 1000, now = Date.parse("2026-01-01T00:00:00.000Z");
let root: DidIdentity, leaf: DidIdentity, other: DidIdentity, delegation: DelegationV1;
beforeAll(async () => {
  [root, leaf, other] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
  delegation = await signDelegation(root, leaf.did, { now });
});
beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("DelegationV1", () => {
  it("signs the key-sorted payload with a 60-day default TTL", async () => {
    expect(delegation).toMatchObject({ v: 1, root: root.did, leaf: leaf.did, iat: "2026-01-01T00:00:00.000Z", exp: "2026-03-02T00:00:00.000Z" });
    expect(delegationSigningPayload(delegation)).toBe(`{"exp":"2026-03-02T00:00:00.000Z","iat":"2026-01-01T00:00:00.000Z","leaf":"${leaf.did}","root":"${root.did}","v":1}`);
    expect(await verifyDelegation(delegation, { now, leaf: leaf.did })).toBe(true);
    expect(await verifyDelegation(delegation, { now: new Date(now + 30 * DAY) })).toBe(true);
    expect((await signDelegation(root, leaf.did, { now, ttlMs: DAY })).exp).toBe("2026-01-02T00:00:00.000Z");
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

describe("shared delegation store", () => {
  it("saves, loads, verifies per leaf without clearing, and clears", async () => {
    expect(SHARED_DELEGATION_KEY).toBe("tc-shared-did-delegation-v1");
    expect(loadDelegation()).toBeUndefined();
    const live = await signDelegation(root, leaf.did);
    saveDelegation(live);
    expect(JSON.parse(localStorage.getItem(SHARED_DELEGATION_KEY)!)).toEqual(live);
    expect(loadDelegation()).toEqual(live);
    expect(await loadDelegationFor(leaf.did)).toEqual(live);
    expect(await loadDelegationFor(other.did)).toBeUndefined();
    expect(loadDelegation()).toEqual(live);
    clearDelegation();
    expect(localStorage.getItem(SHARED_DELEGATION_KEY)).toBeNull();
  });

  it("swallows storage failures", () => {
    const fail = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, removeItem: fail });
    expect(() => saveDelegation(delegation)).not.toThrow();
    expect(() => clearDelegation()).not.toThrow();
    expect(loadDelegation()).toBeUndefined();
  });

  it("notifies on storage events for the shared key only", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const cb = vi.fn(), off = subscribeDelegation(cb);
    saveDelegation(delegation);
    const event = (key: string) => Object.assign(new Event("storage"), { key });
    target.dispatchEvent(event("other"));
    target.dispatchEvent(event(SHARED_DELEGATION_KEY));
    expect(cb.mock.calls).toEqual([[delegation]]);
    off(); target.dispatchEvent(event(SHARED_DELEGATION_KEY));
    expect(cb).toHaveBeenCalledOnce();
  });
});

describe("signed wire", () => {
  it("signs every field including the delegation and resolves the sender", async () => {
    const live = await signDelegation(root, leaf.did);
    const wire = await signWireWithDelegation({ type: "tc-chat:post", fromId: leaf.did, text: "hi", signature: "stale" }, leaf, live);
    expect(wire).toMatchObject({ type: "tc-chat:post", fromId: leaf.did, text: "hi", delegation: live });
    expect(wire.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(await verifyWire(wire)).toBe(true);
    expect(await resolveWireSender(wire)).toEqual({ id: root.did, leaf: leaf.did, root: root.did, delegated: true });
    expect(await verifyWire({ ...wire, text: "edited" })).toBe(false);
    expect(await resolveWireSender({ ...wire, delegation: undefined })).toBeNull();
    expect(await resolveWireSender(wire, { now: Date.parse(live.exp) + DAY })).toEqual({ id: leaf.did, leaf: leaf.did, delegated: false });
  });

  it("degrades foreign delegations to the leaf and rejects mismatched signers", async () => {
    const foreign = await signDelegation(root, other.did);
    const wire = await signWireWithDelegation({ fromId: leaf.did, n: 1 }, leaf, foreign);
    expect(await resolveWireSender(wire)).toEqual({ id: leaf.did, leaf: leaf.did, delegated: false });
    const plain = await signWireWithDelegation({ fromId: leaf.did, n: 1 }, leaf);
    expect(plain).not.toHaveProperty("delegation");
    expect(await resolveWireSender(plain)).toEqual({ id: leaf.did, leaf: leaf.did, delegated: false });
    await expect(signWireWithDelegation({ fromId: other.did }, leaf)).rejects.toThrow(/fromId/);
    expect(await verifyWire({ fromId: 1, signature: "x" })).toBe(false);
    expect(await verifyWire({ fromId: "did:web:x", signature: plain.signature })).toBe(false);
    expect(await verifyWire({ ...plain, signature: "!" })).toBe(false);
  });
});
