// Proves identity wire compatibility with the published @tik-choco/mistai.
import { describe, expect, it, vi } from "vitest";
import * as theirs from "@tik-choco/mistai/identity";
import { issueGrant } from "../src/auth/index.js";
import * as ours from "../src/identity/index.js";
import { peerDidPayload, signPeerProof } from "../src/peer.js";
import type { MistNodeLike as TheirNode } from "@tik-choco/mistai";
import type { MistNodeLike as OurNode } from "../src/mist-node.js";

const CODES = ["ABCDEFGH1JK1MN0P", "0000000000000000", "ZZZZZZZZZZZZZZZZ"];
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

describe("compatibility with @tik-choco/mistai/identity", () => {
  // mistai-only layers built on the primitives (peer auth, capabilities, mistl signing) are not ported.
  const MISTAI_ONLY = /cap|hello|peer_?auth|mistl|nodeIdForDid|revokeApplies/i;

  // Replaced by grants, which the bundled mistai does not have yet.
  const WITHDRAWN = /^(signDelegation|saveDelegation|loadDelegationFor|subscribeDelegation|signWireWithDelegation|requestDelegation)$/;

  it("exports every mistai identity primitive name except the withdrawn delegation", () => {
    const shared = Object.keys(theirs).filter(name => !MISTAI_ONLY.test(name) && !WITHDRAWN.test(name));
    expect(shared.length).toBeGreaterThanOrEqual(25);
    expect(Object.keys(ours)).toEqual(expect.arrayContaining(shared));
    expect(ours.SHARED_DELEGATION_KEY).toBe(theirs.SHARED_DELEGATION_KEY);
  });

  it("accepts identities and signatures in both directions, and reads old delegations", async () => {
    const a = await ours.createDidIdentity(), b = await theirs.createDidIdentity();
    expect(theirs.parseStoredDidIdentity(JSON.stringify(a))).toEqual(a);
    expect(ours.parseStoredDidIdentity(JSON.stringify(b))).toEqual(b);
    expect(await theirs.verifyStringWithDid(a.did, "x", await ours.signStringWithDidIdentity(a, "x"))).toBe(true);
    expect(await ours.verifyStringWithDid(b.did, "x", await theirs.signStringWithDidIdentity(b, "x"))).toBe(true);
    const raw = ours.ed25519PublicKeyFromDidKey(a.did)!;
    expect(theirs.didKeyFromEd25519PublicKey(raw)).toBe(ours.didKeyFromEd25519PublicKey(raw));
    const now = Date.now();
    const yours = await theirs.signDelegation(b, a.did, { now });
    expect(await ours.verifyDelegation(yours, { leaf: a.did })).toBe(true);
    expect(ours.delegationSigningPayload(yours)).toBe(theirs.delegationSigningPayload(yours));
    expect(ours.parseDelegation(JSON.stringify(yours))).toEqual(theirs.parseDelegation(JSON.stringify(yours)));
    // mistai still sorts with localeCompare, so compare keys that both orders agree on.
    const value = { z: [1, { y: undefined, b: "B", a: null }], a: "é" };
    expect(ours.stableStringify(value)).toBe(theirs.stableStringify(value));
  });

  it("verifies signed wires in both directions, without taking an old delegation for the root", async () => {
    const root = await ours.createDidIdentity(), leaf = await theirs.createDidIdentity();
    const delegation = await theirs.signDelegation(root, leaf.did), fields = { type: "tc-chat:post", fromId: leaf.did, text: "hi" };
    const fromTheirs = await theirs.signWireWithDelegation(fields, leaf, delegation), fromOurs = await ours.signWire(fields, leaf);
    expect(await ours.resolveWireSender(fromTheirs)).toEqual({ id: leaf.did, leaf: leaf.did, legacyDelegation: true });
    expect(await theirs.resolveWireSender(fromOurs)).toEqual({ id: leaf.did, leaf: leaf.did, delegated: false });
    expect(await ours.verifyWire({ ...fromTheirs, text: "x" })).toBe(false);
    expect(await theirs.verifyWire({ ...fromOurs, text: "x" })).toBe(false);
  });

  it("produces byte-identical signatures with legacy, external and CryptoKey signers", async () => {
    const leaf = await theirs.createDidIdentity();
    const privateKey = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(leaf.privateKeyPkcs8), ch => ch.charCodeAt(0)), "Ed25519", false, ["sign"]);
    const leafSigner = ours.didSignerFromCryptoKey(leaf.did, privateKey);
    const external: ours.PeerIdentitySigner = { did: leaf.did, sign: payload => leafSigner.sign(payload) };
    const fields = { fromId: leaf.did, text: "日本語 🌱", type: "example" };
    const legacyWire = await theirs.signWireWithDelegation(fields, leaf);
    const binding = { room: "room", peerId: "peer" };
    const didSig = await theirs.signStringWithDidIdentity(leaf, peerDidPayload(binding.room, binding.peerId));
    for (const signer of [leaf, leafSigner, external, await ours.didSignerFromIdentity(leaf)]) {
      for (const payload of ["", "ASCII", "日本語 🌱\n"]) {
        expect(await ours.signStringWithDidIdentity(signer, payload)).toBe(await theirs.signStringWithDidIdentity(leaf, payload));
      }
      expect(await ours.signWire(fields, signer)).toEqual(legacyWire);
      expect(await signPeerProof(signer, binding)).toEqual({ did: leaf.did, didSig });
    }
  });

  it("derives identical pairing rooms, keys, MACs and normalization", async () => {
    for (const code of CODES) {
      expect(await ours.pairingRoomId(code)).toBe(await theirs.pairingRoomId(code));
      const key = await ours.pairingMacKey(code);
      expect(hex(key)).toBe(hex(await theirs.pairingMacKey(code)));
      const msg = { v: 1, type: "tc-did-pair:request", leaf: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK", nonce: "ab".repeat(16), app: "tc-storage" };
      expect(await ours.computePairingMac(msg, key)).toBe(await theirs.computePairingMac(msg, key));
    }
    for (const input of ["abcd-efgh-ijkl-mnop", " oilu 2345 6789 abcd efgh ", "short", "ABCD-EFGH-1JK1-MN0P-Q"]) {
      expect(ours.normalizePairingCode(input)).toBe(theirs.normalizePairingCode(input));
    }
    expect(ours.formatPairingCode(CODES[0])).toBe(theirs.formatPairingCode(CODES[0]));
  });

  it("completes a grant pairing driven by mistai's MAC helper, over mistai's node handle", async () => {
    const root = await theirs.createDidIdentity(), leaf = await ours.createDidIdentity(), grants = [await issueGrant(root, { aud: leaf.did, rel: "device", use: "chat", res: "*" })];
    const macKey = await theirs.pairingMacKey(CODES[0]);
    let handler: Parameters<OurNode["onEvent"]>[0] | undefined;
    const node: OurNode = {
      init: async () => {}, onEvent: (h: Parameters<OurNode["onEvent"]>[0]) => { handler = h; }, joinRoom: vi.fn(), leaveRoom: vi.fn(),
      sendMessage: (_to: string | null | undefined, payload: Uint8Array) => {
        const req = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        void (async () => {
          if (req.mac !== await theirs.computePairingMac(req, macKey)) return;
          const response = { v: 2, type: "tc-did-pair:response", nonce: req.nonce, grants };
          handler?.(0, "mistl", new TextEncoder().encode(JSON.stringify({ ...response, mac: await theirs.computePairingMac(response, macKey) })));
        })();
      },
    };
    const theirNode: TheirNode = node;
    expect(await ours.requestGrants({ code: CODES[0], leaf: leaf.did, app: "example", createNode: () => theirNode, resendIntervalMs: 60_000 })).toEqual(grants);
  });
});
