import { describe, expect, it } from "vitest";
import { createDidIdentity } from "../identity/didKey.js";
import { signDelegation } from "./legacy-delegation.js";
import { signWire, verifyWire, resolveWireSender } from "../identity/wire.js";

describe("signWire / verifyWire / resolveWireSender", () => {
  it("throws when fromId doesn't match the signing identity", async () => {
    const leaf = await createDidIdentity();
    await expect(signWire({ fromId: "did:key:zSomeoneElse", body: "hi" }, leaf)).rejects.toThrow();
  });

  it("signs a plain wire (no delegation) that resolves to the leaf itself", async () => {
    const leaf = await createDidIdentity();
    const wire = await signWire({ fromId: leaf.did, body: "hello" }, leaf);

    expect(await verifyWire(wire)).toBe(true);
    const resolved = await resolveWireSender(wire);
    expect(resolved).toEqual({ id: leaf.did, leaf: leaf.did, legacyDelegation: false });
  });

  it("resolves a wire with an old delegation to the leaf, never to the root", async () => {
    const root = await createDidIdentity();
    const leaf = await createDidIdentity();
    const delegation = await signDelegation(root, leaf.did);

    const wire = await signWire({ fromId: leaf.did, body: "hello", delegation }, leaf);

    // The delegation-unaware low-level check must still pass: this is the
    // backward-compat guarantee did-delegation.md relies on — a legacy
    // verifyWire() (signature-only, no notion of `delegation`) sees one more
    // opaque field and verifies it exactly like any other app field.
    expect(await verifyWire(wire)).toBe(true);

    const resolved = await resolveWireSender(wire);
    expect(resolved).toEqual({ id: leaf.did, leaf: leaf.did, legacyDelegation: true });
  });

  it("rejects a wire whose signature was tampered with", async () => {
    const leaf = await createDidIdentity();
    const wire = await signWire({ fromId: leaf.did, body: "hello" }, leaf);
    const tampered = { ...wire, body: "goodbye" };

    expect(await verifyWire(tampered)).toBe(false);
    expect(await resolveWireSender(tampered)).toBeNull();
  });

  it("rejects a wire whose signature-protected delegation was swapped out", async () => {
    const root = await createDidIdentity();
    const leaf = await createDidIdentity();
    const delegation = await signDelegation(root, leaf.did);
    const wire = await signWire({ fromId: leaf.did, body: "hello", delegation }, leaf);

    const otherRoot = await createDidIdentity();
    const swappedDelegation = await signDelegation(otherRoot, leaf.did);
    const tampered = { ...wire, delegation: swappedDelegation };

    // Swapping the delegation invalidates the outer signature (delegation is
    // signed-over), so the wire itself is now invalid, not just "leaf-only".
    expect(await verifyWire(tampered)).toBe(false);
    expect(await resolveWireSender(tampered)).toBeNull();
  });
});
