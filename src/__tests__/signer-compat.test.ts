import { expect, it, vi } from "vitest";
import { createDidIdentity, signStringWithDidIdentity, type DidIdentity, type DidSigner } from "../identity/index.js";

it("preserves legacy signing for a DidIdentity with an unrelated sign method", async () => {
  const identity = await createDidIdentity();
  const payload = "legacy signing regression";
  const expected = await signStringWithDidIdentity(identity, payload);
  const unrelatedSign = vi.fn(async (_payload: Uint8Array): Promise<Uint8Array> => {
    throw new Error("This method is not the legacy identity's signing implementation");
  });
  // A complete, valid DidIdentity can have extra methods (including inherited ones).
  const decorated: DidIdentity = Object.assign(Object.create({ sign: unrelatedSign }), identity);
  expect(await signStringWithDidIdentity(decorated, payload)).toBe(expected);
  expect(await signStringWithDidIdentity({ ...identity, sign: unrelatedSign }, payload)).toBe(expected);
  expect(unrelatedSign).not.toHaveBeenCalled();
});

it("rejects invalid signer shapes with TypeError", async () => {
  const sign = vi.fn(async () => new Uint8Array(64));
  for (const invalid of [null, undefined, "identity", {}, { sign }, { did: 1, sign }, { did: "did:key:example" }, { did: "did:key:example", sign: true }]) {
    await expect(signStringWithDidIdentity(invalid as unknown as DidSigner, "payload")).rejects.toBeInstanceOf(TypeError);
  }
  expect(sign).not.toHaveBeenCalled();
});

it("requires raw Uint8Array signatures of exactly 64 bytes", async () => {
  for (const invalid of [new Uint8Array(63), new Uint8Array(65), new Uint16Array(64), new Array(64).fill(0), { length: 64 }, null]) {
    const signer = { did: "did:key:example", sign: async () => invalid as Uint8Array };
    await expect(signStringWithDidIdentity(signer, "payload")).rejects.toThrow(/64-byte.*Uint8Array/);
  }
});
