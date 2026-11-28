import { describe, expect, it } from "vitest";
import { createDidIdentity, didKeyFromEd25519PublicKey, didKeyFromPublicKeyMultibase, ed25519PublicKeyFromDidKey, isEd25519DidKey,
  parseStoredDidIdentity, publicDidIdentity, publicKeyMultibaseFromEd25519, signStringWithDidIdentity, stableStringify, verifyStringWithDid } from "../identity/index.js";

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
    expect(parseStoredDidIdentity(JSON.stringify(noDate))?.createdAt).toMatch(/Z$/);
    for (const raw of [null, undefined, "", "{", "null", JSON.stringify({ ...identity, did: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK" }),
      JSON.stringify({ ...identity, keyType: "X25519" }), JSON.stringify({ ...identity, privateKeyPkcs8: 1 })]) {
      expect(parseStoredDidIdentity(raw)).toBeUndefined();
    }
  });
});

describe("stableStringify", () => {
  it("sorts keys with localeCompare, drops undefined object fields and recurses", () => {
    expect(stableStringify({ b: 1, a: [{ d: undefined, c: "x" }, null], B: 2 })).toBe('{"a":[{"c":"x"},null],"b":1,"B":2}');
    expect(stableStringify("s")).toBe('"s"');
    expect(stableStringify(null)).toBe("null");
  });
});
