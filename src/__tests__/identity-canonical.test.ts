// @ts-expect-error -- node types are not installed
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { delegationSigningPayload, didKeyFromEd25519PublicKey, ed25519PublicKeyFromDidKey, isEd25519DidKey, parseStoredDidIdentity,
  stableStringify, verifyDelegation, verifyStringWithDid } from "@tik-choco/mistseed/identity/core";
import vectors from "./vectors/did-key-ed25519.json";

declare const process: { execPath: string; env: Record<string, string> };

// Not yet in the protocol repository, so sync-vectors does not cover this file.
type Case = { id: string; input: string; publicKeyHex: string; expected: { accepted: boolean; reason?: string } };
const cases: Case[] = vectors.cases;
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16));

describe("Ed25519 did:key public key validation", () => {
  it.each(cases)("$id", async ({ input, publicKeyHex, expected }) => {
    expect(isEd25519DidKey(input)).toBe(expected.accepted);
    if (expected.accepted) {
      expect(ed25519PublicKeyFromDidKey(input)).toEqual(fromHex(publicKeyHex));
      expect(didKeyFromEd25519PublicKey(fromHex(publicKeyHex))).toBe(input);
      return;
    }
    expect(() => didKeyFromEd25519PublicKey(fromHex(publicKeyHex))).toThrow();
    expect(parseStoredDidIdentity(JSON.stringify({ did: input, method: "did:key", keyType: "Ed25519", publicKeyMultibase: input.slice(8), privateKeyPkcs8: "" }))).toBeUndefined();
    // R = identity, S = 0
    const signature = `AQ${"A".repeat(84)}`;
    expect(await verifyStringWithDid(input, "any payload", signature)).toBe(false);
    const good = cases[0].input, now = Date.now();
    expect(await verifyDelegation({ v: 1, root: input, leaf: good, iat: new Date(now).toISOString(), exp: new Date(now + 1000).toISOString(), sig: signature })).toBe(false);
  });
});

describe("signing JSON key order", () => {
  it("does not consult the locale", () => {
    const spy = vi.spyOn(String.prototype, "localeCompare");
    expect(stableStringify({ cid: 1, channel: 2, h: 3, updated_at: 4, updatedAt: 5, "é": 6 }))
      .toBe('{"channel":2,"cid":1,"h":3,"updatedAt":5,"updated_at":4,"é":6}');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps the bytes that English-locale signers produced for mistseed's own wires", () => {
    const wires = [
      ["v", "root", "leaf", "iat", "exp"],
      ["v", "type", "leaf", "nonce", "app"], ["v", "type", "nonce", "delegation"], ["v", "type", "nonce", "code", "message"],
    ];
    for (const keys of wires) {
      const wire = Object.fromEntries(keys.map(key => [key, 1]));
      const english = [...keys].sort(new Intl.Collator("en").compare);
      expect(Object.keys(JSON.parse(stableStringify(wire)) as object)).toEqual(english);
    }
    expect(delegationSigningPayload({ v: 1, root: "r", leaf: "l", iat: "i", exp: "e" })).toBe('{"exp":"e","iat":"i","leaf":"l","root":"r","v":1}');
  });

  it("produces the same string in processes with different locales", () => {
    const script = `import { stableStringify } from "./dist/identity/stableStringify.js";
      process.stdout.write(Intl.DateTimeFormat().resolvedOptions().locale + "\\n" + stableStringify({ hue: 1, cid: 2, channel: 3, "ñ": 4, n: 5, o: 6 }));`;
    const run = (locale: string) => execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, LC_ALL: locale }, encoding: "utf8" }).split("\n");
    const [locale, czech] = run("cs_CZ.UTF-8");
    expect(locale).toMatch(/^cs/);
    expect(czech).toBe('{"channel":3,"cid":2,"hue":1,"n":5,"o":6,"ñ":4}');
    expect(run("en_US.UTF-8")[1]).toBe(czech);
  });
});
