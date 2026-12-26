import { describe, expect, it, vi } from "vitest";
import { createDidIdentity, didKeyFromEd25519PublicKey, didKeyFromPublicKeyMultibase, ed25519PublicKeyFromDidKey, isEd25519DidKey,
  didSignerFromCryptoKey, didSignerFromIdentity, parseStoredDidIdentity, publicDidIdentity, publicKeyMultibaseFromEd25519, signStringWithDidIdentity, stableStringify, verifyStringWithDid } from "@tik-choco/mistseed/identity/core";

// Importing/using the published core entry must not load networking modules.
vi.mock("../../dist/node.js", () => { throw new Error("Unexpected node import"); });
vi.mock("../../dist/mistai-node.js", () => { throw new Error("Unexpected mistai adapter import"); });
vi.mock("@tik-choco/mistlib-web", () => { throw new Error("Unexpected wrapper import"); });

describe("did:key", () => {
  it("creates an Ed25519 identity whose did round-trips through the multibase key", async () => {
    const identity = await createDidIdentity();
    expect(identity).toMatchObject({ method: "did:key", keyType: "Ed25519" });
    expect(identity.did).toBe(`did:key:${identity.publicKeyMultibase}`);
    expect(identity.did).toMatch(/^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]+$/);
    const raw = ed25519PublicKeyFromDidKey(identity.did)!;
    expect(raw).toHaveLength(32);
    expect(publicKeyMultibaseFromEd25519(raw)).toBe(identity.publicKeyMultibase);
    expect(didKeyFromEd25519PublicKey(raw)).toBe(identity.did);
    expect(publicDidIdentity(identity)).toEqual({ did: identity.did, method: "did:key", keyType: "Ed25519", publicKeyMultibase: identity.publicKeyMultibase, createdAt: identity.createdAt });
  });

  it("signs base64url without padding and verifies only the exact payload and key", async () => {
    const identity = await createDidIdentity(), other = await createDidIdentity();
    const sig = await signStringWithDidIdentity(identity, "payload");
    expect(sig).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(await verifyStringWithDid(identity.did, "payload", sig)).toBe(true);
    expect(await verifyStringWithDid(identity.did, "payload!", sig)).toBe(false);
    expect(await verifyStringWithDid(other.did, "payload", sig)).toBe(false);
    expect(await verifyStringWithDid("did:web:example.com", "payload", sig)).toBe(false);
  });

  it("reuses one non-extractable key across legacy calls and concurrent signer conversions", async () => {
    const identity = await createDidIdentity();
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    try {
      const [a, b, legacy] = await Promise.all([
        didSignerFromIdentity(identity), didSignerFromIdentity(identity), signStringWithDidIdentity(identity, "payload"),
      ]);
      expect(a.did).toBe(identity.did);
      expect(b.did).toBe(identity.did);
      expect(await signStringWithDidIdentity(a, "payload")).toBe(legacy);
      expect(await signStringWithDidIdentity(b, "payload")).toBe(legacy);
      expect(await signStringWithDidIdentity(identity, "payload")).toBe(legacy);
      expect(importKey).toHaveBeenCalledOnce();
      expect(importKey.mock.calls[0]).toMatchObject(["pkcs8", expect.any(ArrayBuffer), { name: "Ed25519" }, false, ["sign"]]);
      const key = await importKey.mock.results[0].value;
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("pkcs8", key)).rejects.toThrow();
    } finally { importKey.mockRestore(); }
  });

  it("does not reuse a stale cached key after a legacy identity's key changes", async () => {
    const identity = await createDidIdentity(), replacement = await createDidIdentity();
    const original = await signStringWithDidIdentity(identity, "payload");
    Object.assign(identity, replacement);
    const updated = await signStringWithDidIdentity(identity, "payload");
    expect(updated).not.toBe(original);
    expect(await verifyStringWithDid(replacement.did, "payload", updated)).toBe(true);
  });

  it("allows retrying a failed key import", async () => {
    const identity = await createDidIdentity();
    const importKey = vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("import failed"));
    try {
      await expect(didSignerFromIdentity(identity)).rejects.toThrow("import failed");
      const signature = await signStringWithDidIdentity(identity, "payload");
      expect(importKey).toHaveBeenCalledTimes(2);
      expect(await verifyStringWithDid(identity.did, "payload", signature)).toBe(true);
    } finally { importKey.mockRestore(); }
  });

  it("signs with a generated non-extractable key and no PKCS8 material", async () => {
    const { publicKey, privateKey } = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
    const did = didKeyFromEd25519PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)));
    const signer = didSignerFromCryptoKey(did, privateKey);
    expect(privateKey.extractable).toBe(false);
    expect(signer).not.toHaveProperty("privateKeyPkcs8");
    const sign = vi.spyOn(signer, "sign");
    const payload = "日本語 🌱";
    const signature = await signStringWithDidIdentity(signer, payload);
    expect(sign).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(payload));
    expect(signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(await verifyStringWithDid(did, payload, signature)).toBe(true);
    // A structural signer may carry other metadata, including legacy storage fields.
    const withMetadata = { ...signer, privateKeyPkcs8: undefined };
    expect(await signStringWithDidIdentity(withMetadata, payload)).toBe(signature);
    await expect(signStringWithDidIdentity({ did, sign: async () => new Uint8Array(63) }, payload)).rejects.toThrow(/64-byte/);
  });

  it("rejects non-Ed25519 and malformed keys", () => {
    expect(isEd25519DidKey("did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK")).toBe(true);
    for (const did of ["", "did:key:", "did:key:6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK", "did:key:z0OIl", "did:key:zQ3s", "did:web:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK"]) {
      expect(isEd25519DidKey(did)).toBe(false);
    }
    expect(() => didKeyFromPublicKeyMultibase("x")).toThrow(/base58btc/);
    expect(() => publicKeyMultibaseFromEd25519(new Uint8Array(31))).toThrow(/32 bytes/);
  });

  it("parses stored identities defensively", async () => {
    const identity = await createDidIdentity();
    expect(parseStoredDidIdentity(JSON.stringify(identity))).toEqual(identity);
    expect(parseStoredDidIdentity(JSON.stringify({ ...identity, extra: 1 }))).toEqual(identity);
    const { createdAt: _createdAt, ...noDate } = identity;
    expect(parseStoredDidIdentity(JSON.stringify(noDate))).toEqual({ ...identity, createdAt: "1970-01-01T00:00:00.000Z" });
    for (const raw of [null, undefined, "", "{", "null", JSON.stringify({ ...identity, did: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK" }),
      JSON.stringify({ ...identity, keyType: "X25519" }), JSON.stringify({ ...identity, privateKeyPkcs8: 1 })]) {
      expect(parseStoredDidIdentity(raw)).toBeUndefined();
    }
  });
});

describe("stableStringify", () => {
  it("sorts keys by UTF-16 code unit, drops undefined object fields and recurses", () => {
    expect(stableStringify({ b: 1, a: [{ d: undefined, c: "x" }, null], B: 2 })).toBe('{"B":2,"a":[{"c":"x"},null],"b":1}');
    expect(stableStringify("s")).toBe('"s"');
    expect(stableStringify(null)).toBe("null");
  });
});
