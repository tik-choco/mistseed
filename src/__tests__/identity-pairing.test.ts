import { describe, expect, it, vi } from "vitest";
import { computePairingMac, createDidIdentity, formatPairingCode, generatePairingCode, normalizePairingCode, pairingMacKey, pairingRoomId,
  requestDelegation, signDelegation, stableStringify, type DelegationV1 } from "../identity/index.js";
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_RAW, type MistNodeLike } from "../mist-node.js";

const CODE = "ABCDEFGH1JK1MN0P";
const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

describe("pairing codes", () => {
  it("normalizes miskeys and separators to exactly 16 characters", () => {
    expect(normalizePairingCode("abcd-efgh-ijkl-mnop")).toBe(CODE);
    expect(normalizePairingCode(" ABCD efgh 1JK1 mn0p ")).toBe(CODE);
    expect(normalizePairingCode("ABCD-EFGH-1JK1-MN0PU")).toBe(CODE);
    expect(normalizePairingCode("ABCD-EFGH-1JK1-MN0")).toBeUndefined();
    expect(normalizePairingCode("ABCD-EFGH-1JK1-MN0P-Q")).toBeUndefined();
    expect(formatPairingCode(CODE)).toBe("ABCD-EFGH-1JK1-MN0P");
    for (let i = 0; i < 20; i++) {
      const code = generatePairingCode();
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
      expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
    }
  });

  it("derives the room id, MAC key and MAC exactly as did-delegation.md specifies", async () => {
    expect(await pairingRoomId(CODE)).toBe(`tc-did-pair-${hex(await sha(`tc-did-pair-v1|room|${CODE}`)).slice(0, 32)}`);
    expect(await pairingRoomId(CODE)).toMatch(/^tc-did-pair-[0-9a-f]{32}$/);
    const macKey = await pairingMacKey(CODE);
    expect(hex(macKey)).toBe(hex(await sha(`tc-did-pair-v1|mac|${CODE}`)));
    const msg = { v: 1, type: "tc-did-pair:request", leaf: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK", nonce: "00".repeat(16), app: "tc-storage" };
    const key = await crypto.subtle.importKey("raw", macKey.slice(), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(stableStringify(msg))));
    expect(await computePairingMac(msg, macKey)).toBe(expected);
    expect(await computePairingMac({ ...msg, mac: "ignored" }, macKey)).toBe(expected);
    expect(await computePairingMac({ ...msg, app: "x" }, macKey)).not.toBe(expected);
  });
});

function fakeNode(init: () => Promise<void> = async () => {}) {
  let handler: ((event: number, from: string, payload: unknown) => void) | undefined;
  const sent: Record<string, unknown>[] = [];
  const node = {
    init: vi.fn(init),
    onEvent: vi.fn((h: typeof handler) => { handler = h; }),
    joinRoom: vi.fn(),
    leaveRoom: vi.fn(),
    sendMessage: vi.fn((_to: string | null | undefined, payload: Uint8Array, _delivery?: number) => { sent.push(JSON.parse(new TextDecoder().decode(payload))); }),
  } satisfies MistNodeLike;
  return { node, sent, emit: (event: number, payload: unknown) => handler?.(event, "peer", payload) };
}

async function setup(timeoutMs = 10_000) {
  const leaf = await createDidIdentity(), root = await createDidIdentity();
  const fake = fakeNode(), createNode = vi.fn(() => fake.node);
  const promise = requestDelegation({ code: "abcd-efgh-ijkl-mnop", leaf: leaf.did, app: "example", createNode, timeoutMs, resendIntervalMs: 60_000 });
  const macKey = await pairingMacKey(CODE);
  await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
  const nonce = fake.sent[0].nonce as string;
  const reply = async (msg: Record<string, unknown>, event = EVENT_RAW) => {
    const full = { v: 1, nonce, ...msg };
    fake.emit(event, new TextEncoder().encode(JSON.stringify({ ...full, mac: await computePairingMac(full, macKey) })));
  };
  return { leaf, root, fake, createNode, promise, macKey, nonce, reply };
}

describe("requestDelegation", () => {
  it("joins the derived room, sends a MAC'd request and resolves with a verified delegation", async () => {
    const { leaf, root, fake, createNode, promise, macKey, nonce, reply } = await setup();
    expect(createNode).toHaveBeenCalledOnce();
    expect(fake.node.joinRoom).toHaveBeenCalledExactlyOnceWith(await pairingRoomId(CODE));
    const request = fake.sent[0];
    expect(request).toMatchObject({ v: 1, type: "tc-did-pair:request", leaf: leaf.did, app: "example" });
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(request.mac).toBe(await computePairingMac(request, macKey));
    expect(fake.node.sendMessage.mock.calls[0][0]).toBeNull();
    expect(fake.node.sendMessage.mock.calls[0][2]).toBe(DELIVERY_RELIABLE);
    const delegation = await signDelegation(root, leaf.did);
    fake.emit(EVENT_RAW, JSON.stringify({ v: 1, type: "tc-did-pair:response", nonce, delegation, mac: "forged" }));
    await reply({ type: "tc-did-pair:response", delegation }, EVENT_PEER_CONNECTED);
    await reply({ type: "tc-did-pair:response", delegation, nonce: "f".repeat(32) });
    await reply({ type: "tc-did-pair:response", delegation });
    expect(await promise).toEqual(delegation);
    expect(fake.node.leaveRoom).toHaveBeenCalledExactlyOnceWith(await pairingRoomId(CODE));
  });

  it("rejects remote errors, invalid delegations and timeouts with stable codes", async () => {
    const a = await setup();
    await a.reply({ type: "tc-did-pair:error", code: "rejected", message: "" });
    await expect(a.promise).rejects.toMatchObject({ code: "PAIRING_REJECTED", message: "The pairing request was rejected.", details: { code: "rejected" } });
    const b = await setup();
    const wrongLeaf: DelegationV1 = await signDelegation(b.root, (await createDidIdentity()).did);
    await b.reply({ type: "tc-did-pair:response", delegation: wrongLeaf });
    await expect(b.promise).rejects.toMatchObject({ code: "PAIRING_INVALID_DELEGATION" });
    const hung = fakeNode(() => new Promise<void>(() => {}));
    await expect(requestDelegation({ code: CODE, leaf: "did:key:x", app: "a", createNode: () => hung.node, timeoutMs: 20 }))
      .rejects.toMatchObject({ code: "PAIRING_TIMEOUT", message: "Pairing timed out." });
    expect(hung.node.joinRoom).not.toHaveBeenCalled();
  });

  it("rejects invalid codes before creating a node, and init failures as JOIN_FAILED", async () => {
    const createNode = vi.fn();
    await expect(requestDelegation({ code: "short", leaf: "did:key:x", app: "a", createNode })).rejects.toMatchObject({ code: "INVALID_PAIRING_CODE", name: "IdentityError" });
    expect(createNode).not.toHaveBeenCalled();
    const fake = fakeNode(async () => { throw new Error("offline"); });
    await expect(requestDelegation({ code: CODE, leaf: "did:key:x", app: "a", createNode: () => fake.node })).rejects.toMatchObject({ code: "JOIN_FAILED", message: "offline" });
    expect(fake.node.joinRoom).not.toHaveBeenCalled();
  });
});
