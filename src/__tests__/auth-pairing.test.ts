import { describe, expect, it, vi } from "vitest";
import { computePairingMac, normalizePairingCode, pairingMacKey, pairingRoomId, requestGrants } from "../identity/index.js";
import { readPairingAnswer } from "../identity/pairing-message.js";
import { isDid, isHex, isObject } from "../auth/common.js";
import type { GrantPurpose } from "../auth/index.js";
import type { MistNodeLike } from "../mist-node.js";
import { loadVectors } from "./auth-vectors.js";

type Case = { id: string; expected: unknown } & (
  | { kind: "derive"; input: { code: string } }
  | { kind: "request"; input: { code: string; message: string } }
  | { kind: "response"; input: { code: string; leaf: string; nonce: string; use: GrantPurpose[]; now: number; message: string } }
);
const { cases } = loadVectors<{ cases: Case[] }>("auth-pairing-v2.json");
const refused = (reason: string) => ({ accepted: false, reason });

async function derive(code: string): Promise<unknown> {
  const normalized = normalizePairingCode(code);
  return normalized ? { accepted: true, normalized, roomId: await pairingRoomId(normalized) } : refused("code");
}

/** The side that shows the code is not part of mistseed. This reader checks that the primitives serve it as well. */
async function readRequest(code: string, message: string): Promise<unknown> {
  let request: unknown;
  try { request = JSON.parse(message); } catch { return refused("message"); }
  if (!isObject(request) || request.v !== 2 || request.type !== "tc-did-pair:request" || typeof request.mac !== "string") return refused("message");
  if (await computePairingMac(request, await pairingMacKey(normalizePairingCode(code)!)) !== request.mac) return refused("mac");
  const { leaf, nonce, app, use } = request;
  const valid = isDid(leaf) && isHex(nonce, 32) && typeof app === "string" && Array.isArray(use) && use.length >= 1 && use.length <= 16 &&
    use.every(item => typeof item === "string") && new Set(use).size === use.length;
  return valid ? { accepted: true, leaf, app, use } : refused("schema");
}

async function readResponse({ code, message, ...context }: Extract<Case, { kind: "response" }>["input"]): Promise<unknown> {
  const answer = await readPairingAnswer(new TextEncoder().encode(message), { ...context, macKey: await pairingMacKey(normalizePairingCode(code)!) });
  if ("reason" in answer) return refused(answer.reason);
  if ("error" in answer) return { accepted: true, error: answer.error };
  return { accepted: true, root: answer.grants[0]!.iss, use: answer.grants.map(g => g.use) };
}

describe("auth-pairing-v2.json", () => {
  it.each(cases)("$kind $id", async c => {
    const actual = c.kind === "derive" ? derive(c.input.code) : c.kind === "request" ? readRequest(c.input.code, c.input.message) : readResponse(c.input);
    expect(await actual).toEqual(c.expected);
  });

  it("sends a request that the other side accepts, and none without a purpose", async () => {
    const code = "0123456789ABCDEF", leaf = "did:key:z6Mko9hTggMwjSTEaJaPUfE6tqcy2xvU6BnNq3e3o8qVBiyH";
    const sent: string[] = [];
    const node: MistNodeLike = {
      init: async () => {}, onEvent: () => {}, joinRoom: () => {}, leaveRoom: () => {},
      sendMessage: (_to, payload) => { sent.push(new TextDecoder().decode(payload as Uint8Array)); },
    };
    const options = { code, leaf, app: "tc-example", createNode: () => node, timeoutMs: 200 };
    const pairing = expect(requestGrants({ ...options, use: ["chat", "chat", "ai"] })).rejects.toMatchObject({ code: "PAIRING_TIMEOUT" });
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(await readRequest(code, sent[0]!)).toEqual({ accepted: true, leaf, app: "tc-example", use: ["chat", "ai"] });
    await pairing;
    await expect(requestGrants({ ...options, use: [] })).rejects.toThrow(TypeError);
  });
});
