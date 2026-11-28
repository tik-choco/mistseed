// The only file allowed to import @tik-choco/mistai (devDependency): proves wire compatibility.
import { describe, expect, it, vi } from "vitest";
import * as theirs from "@tik-choco/mistai/identity";
import * as ours from "../identity/index.js";
import type { MistNodeLike as TheirNode } from "@tik-choco/mistai";
import type { MistNodeLike as OurNode } from "../mist-node.js";

const CODES = ["ABCDEFGH1JK1MN0P", "0000000000000000", "ZZZZZZZZZZZZZZZZ"];
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

describe("compatibility with @tik-choco/mistai/identity", () => {
  it("exports every mistai identity name", () => {
    expect(Object.keys(ours)).toEqual(expect.arrayContaining(Object.keys(theirs)));
    expect(ours.SHARED_DELEGATION_KEY).toBe(theirs.SHARED_DELEGATION_KEY);
  });

  it("accepts identities, signatures and delegations in both directions", async () => {
    const a = await ours.createDidIdentity(), b = await theirs.createDidIdentity();
    expect(theirs.parseStoredDidIdentity(JSON.stringify(a))).toEqual(a);
    expect(ours.parseStoredDidIdentity(JSON.stringify(b))).toEqual(b);
    expect(await theirs.verifyStringWithDid(a.did, "x", await ours.signStringWithDidIdentity(a, "x"))).toBe(true);
    expect(await ours.verifyStringWithDid(b.did, "x", await theirs.signStringWithDidIdentity(b, "x"))).toBe(true);
    const raw = ours.ed25519PublicKeyFromDidKey(a.did)!;
    expect(theirs.didKeyFromEd25519PublicKey(raw)).toBe(ours.didKeyFromEd25519PublicKey(raw));
    const now = Date.now();
    const mine = await ours.signDelegation(a, b.did, { now }), yours = await theirs.signDelegation(b, a.did, { now });
    expect(await theirs.verifyDelegation(mine, { leaf: b.did })).toBe(true);
    expect(await ours.verifyDelegation(yours, { leaf: a.did })).toBe(true);
    expect(ours.delegationSigningPayload(mine)).toBe(theirs.delegationSigningPayload(mine));
    expect(ours.parseDelegation(JSON.stringify(yours))).toEqual(theirs.parseDelegation(JSON.stringify(yours)));
    const value = { z: [1, { y: undefined, b: "B", a: null }], Z: true, a: "é" };
    expect(ours.stableStringify(value)).toBe(theirs.stableStringify(value));
  });

  it("verifies signed wires and resolves delegated senders in both directions", async () => {
    const root = await ours.createDidIdentity(), leaf = await theirs.createDidIdentity();
    const delegation = await theirs.signDelegation(root, leaf.did);
    const fromTheirs = await theirs.signWireWithDelegation({ type: "tc-chat:post", fromId: leaf.did, text: "hi" }, leaf, delegation);
    const fromOurs = await ours.signWireWithDelegation({ type: "tc-chat:post", fromId: leaf.did, text: "hi" }, leaf, delegation);
    const expected = { id: root.did, leaf: leaf.did, root: root.did, delegated: true };
    expect(await ours.resolveWireSender(fromTheirs)).toEqual(expected);
    expect(await theirs.resolveWireSender(fromOurs)).toEqual(expected);
    expect(await ours.verifyWire({ ...fromTheirs, text: "x" })).toBe(false);
    expect(await theirs.verifyWire({ ...fromOurs, text: "x" })).toBe(false);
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

  it("completes a pairing exchange driven by mistai's MAC helper, over a node handle of either type", async () => {
    const root = await theirs.createDidIdentity(), leaf = await ours.createDidIdentity(), delegation = await theirs.signDelegation(root, leaf.did);
    const macKey = await theirs.pairingMacKey(CODES[0]);
    let handler: Parameters<OurNode["onEvent"]>[0] | undefined;
    const node: OurNode = {
      init: async () => {}, onEvent: (h: Parameters<OurNode["onEvent"]>[0]) => { handler = h; }, joinRoom: vi.fn(), leaveRoom: vi.fn(),
      sendMessage: (_to: string | null | undefined, payload: Uint8Array) => {
        const req = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        void (async () => {
          if (req.mac !== await theirs.computePairingMac(req, macKey)) return;
          const response = { v: 1, type: "tc-did-pair:response", nonce: req.nonce, delegation };
          handler?.(0, "mistl", new TextEncoder().encode(JSON.stringify({ ...response, mac: await theirs.computePairingMac(response, macKey) })));
        })();
      },
    };
    const theirNode: TheirNode = node, ourNode: OurNode = theirNode;
    expect(await ours.requestDelegation({ code: CODES[0], leaf: leaf.did, app: "example", createNode: () => theirNode, resendIntervalMs: 60_000 })).toEqual(delegation);
    expect(await theirs.requestDelegation({ code: CODES[0], leaf: leaf.did, app: "example", createNode: () => ourNode, resendIntervalMs: 60_000 })).toEqual(delegation);
  });
});
