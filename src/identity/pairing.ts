// Browser side of pairing with the device that holds the root key (protocol docs/data-contracts/docs/did-delegation.md, "経路A").
import { DELIVERY_RELIABLE, EVENT_RAW, type MistNodeLike } from "../mist-node.js";
import { hexLower, randomId } from "./bytes.js";
import { BROWSER_DEFAULT_PURPOSES, type GrantPurpose, type GrantV1 } from "../auth/grant.js";
import { IdentityError } from "./errors.js";
import { computePairingMac, readPairingAnswer } from "./pairing-message.js";

export { computePairingMac, type PairRequest, type PairResponse, type PairError } from "./pairing-message.js";

// Crockford base32 without I/L/O/U.
const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PAIRING_CODE_LENGTH = 16;
const DEFAULT_PAIRING_TIMEOUT_MS = 60_000;
const DEFAULT_RESEND_INTERVAL_MS = 3_000;
const INVALID_PAIRING_CODE_MESSAGE = "The pairing code is invalid.";
const PAIRING_TIMEOUT_MESSAGE = "Pairing timed out.";
const PAIRING_REJECTED_MESSAGE = "The pairing request was rejected.";
const PAIRING_INVALID_GRANT_MESSAGE = "The received grants are invalid.";
const JOIN_FAILED_MESSAGE = "Failed to join the pairing room.";

/** Uppercases, maps I/L to 1 and O to 0, strips other characters; undefined unless exactly 16 remain. */
export function normalizePairingCode(input: string): string | undefined {
  const substituted = input.toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0");
  let normalized = "";
  for (const ch of substituted) if (PAIRING_ALPHABET.includes(ch)) normalized += ch;
  return normalized.length === PAIRING_CODE_LENGTH ? normalized : undefined;
}

/** `XXXX-XXXX-XXXX-XXXX` display form of a normalized code. */
export function formatPairingCode(code: string): string {
  const groups: string[] = [];
  for (let i = 0; i < code.length; i += 4) groups.push(code.slice(i, i + 4));
  return groups.join("-");
}

/** 16 characters, 80 bits of entropy. */
export function generatePairingCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH));
  return Array.from(bytes, b => PAIRING_ALPHABET[b & 0x1f]).join("");
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function pairingRoomId(code: string): Promise<string> {
  return `tc-did-pair-${hexLower(await sha256(`tc-did-pair-v1|room|${code}`)).slice(0, 32)}`;
}

export async function pairingMacKey(code: string): Promise<Uint8Array> {
  return sha256(`tc-did-pair-v1|mac|${code}`);
}

export interface RequestGrantsOptions {
  /** User-typed pairing code; normalized internally. */
  code: string;
  /** This browser's leaf did:key. */
  leaf: string;
  /** App name shown in the peer's confirmation UI; not security-relevant. */
  app: string;
  /** Defaults to BROWSER_DEFAULT_PURPOSES. Add file-sign, agreement or tunnel only when the person chose it. */
  use?: readonly GrantPurpose[];
  createNode: (nodeId: string) => MistNodeLike;
  /** Defaults to 60s. */
  timeoutMs?: number;
  /** Request re-broadcast interval; defaults to 3s. */
  resendIntervalMs?: number;
}

/**
 * Joins the code-derived room, re-broadcasts a MAC'd request until a MAC-valid response or error
 * arrives, and resolves with the verified grants. MAC-invalid messages are dropped silently;
 * timers and the room are always torn down before settling. An older mistl does not answer, so it ends in a timeout.
 */
export async function requestGrants(options: RequestGrantsOptions): Promise<GrantV1[]> {
  const use = [...new Set(options.use ?? BROWSER_DEFAULT_PURPOSES)];
  if (use.length < 1 || use.length > 16) throw new TypeError("use needs 1 to 16 purposes");
  const code = normalizePairingCode(options.code);
  if (!code) throw new IdentityError("INVALID_PAIRING_CODE", INVALID_PAIRING_CODE_MESSAGE);
  const nonce = hexLower(crypto.getRandomValues(new Uint8Array(16)));
  // Created synchronously so callers observe the node before the first await.
  const node = options.createNode(randomId());
  let roomId: string | undefined;
  let macKey: Uint8Array | undefined;
  let settled = false;
  let resendTimer: ReturnType<typeof setInterval> | undefined;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    settled = true;
    if (resendTimer !== undefined) clearInterval(resendTimer);
    if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
    try { if (roomId !== undefined) node.leaveRoom(roomId); } catch { /* session is over */ }
  };
  return new Promise<GrantV1[]>((resolve, reject) => {
    const finishResolve = (grants: GrantV1[]) => { if (settled) return; cleanup(); resolve(grants); };
    const finishReject = (err: unknown) => { if (settled) return; cleanup(); reject(err); };
    const handleRaw = async (payload: unknown) => {
      if (macKey === undefined) return;
      const answer = await readPairingAnswer(payload, { macKey, leaf: options.leaf, nonce, use, now: Date.now() });
      if ("grants" in answer) finishResolve(answer.grants);
      else if ("error" in answer) finishReject(new IdentityError("PAIRING_REJECTED", answer.message || PAIRING_REJECTED_MESSAGE, { code: answer.error }));
      else if (answer.reason === "grants") finishReject(new IdentityError("PAIRING_INVALID_GRANT", PAIRING_INVALID_GRANT_MESSAGE));
    };
    // Armed first so an init() that never settles still times out.
    timeoutTimer = setTimeout(() => finishReject(new IdentityError("PAIRING_TIMEOUT", PAIRING_TIMEOUT_MESSAGE)), options.timeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS);
    node.onEvent((eventType, _fromId, payload) => {
      if (settled || eventType !== EVENT_RAW) return;
      void handleRaw(payload);
    });
    void (async () => {
      try {
        [roomId, macKey] = await Promise.all([pairingRoomId(code), pairingMacKey(code)]);
        await node.init();
      } catch (err) {
        finishReject(new IdentityError("JOIN_FAILED", err instanceof Error ? err.message : JOIN_FAILED_MESSAGE));
        return;
      }
      if (settled) return;
      node.joinRoom(roomId);
      const sendRequest = async () => {
        const request = { v: 2, type: "tc-did-pair:request", leaf: options.leaf, nonce, app: options.app, use };
        const mac = await computePairingMac(request, macKey!);
        node.sendMessage(null, new TextEncoder().encode(JSON.stringify({ ...request, mac })), DELIVERY_RELIABLE);
      };
      await sendRequest();
      if (settled) return;
      resendTimer = setInterval(() => void sendRequest(), options.resendIntervalMs ?? DEFAULT_RESEND_INTERVAL_MS);
    })();
  });
}
