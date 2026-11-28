// Browser side of did-delegation.md pairing ("経路A"); wire-compatible with mistl's pairing.rs.
import { DELIVERY_RELIABLE, EVENT_RAW, type MistNodeLike } from "../mist-node.js";
import { bytesToBase64, hexLower, randomId, toArrayBuffer, toBase64Url } from "./bytes.js";
import { verifyDelegation, type DelegationV1 } from "./delegation.js";
import { IdentityError } from "./errors.js";
import { stableStringify } from "./stableStringify.js";

export type PairRequest = { v: 1; type: "tc-did-pair:request"; leaf: string; nonce: string; app: string; mac: string };
export type PairResponse = { v: 1; type: "tc-did-pair:response"; nonce: string; delegation: DelegationV1; mac: string };
export type PairError = { v: 1; type: "tc-did-pair:error"; nonce: string; code: "expired" | "rejected" | "internal"; message: string; mac: string };

// Crockford base32 without I/L/O/U.
const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PAIRING_CODE_LENGTH = 16;
const DEFAULT_PAIRING_TIMEOUT_MS = 60_000;
const DEFAULT_RESEND_INTERVAL_MS = 3_000;
const INVALID_PAIRING_CODE_MESSAGE = "The pairing code is invalid.";
const PAIRING_TIMEOUT_MESSAGE = "Pairing timed out.";
const PAIRING_REJECTED_MESSAGE = "The pairing request was rejected.";
const PAIRING_INVALID_DELEGATION_MESSAGE = "The received delegation is invalid.";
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

/** base64url_nopad(HMAC-SHA256(macKey, stableStringify(msg without `mac`))); produces and verifies. */
export async function computePairingMac(msg: Record<string, unknown>, macKey: Uint8Array): Promise<string> {
  const { mac: _mac, ...unsigned } = msg;
  const payload = new TextEncoder().encode(stableStringify(unsigned));
  const key = await crypto.subtle.importKey("raw", toArrayBuffer(macKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64Url(bytesToBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, payload))));
}

function decodeRawJson(payload: unknown): Record<string, unknown> | undefined {
  let bytes: Uint8Array | string | null;
  if (payload instanceof Uint8Array) bytes = payload;
  else if (typeof payload === "string") bytes = payload;
  else if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
  else if (ArrayBuffer.isView(payload)) bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  else {
    try { bytes = new Uint8Array(payload as ArrayLike<number>); } catch { bytes = null; }
  }
  if (bytes === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

export interface RequestDelegationOptions {
  /** User-typed pairing code; normalized internally. */
  code: string;
  /** This browser's leaf did:key. */
  leaf: string;
  /** App name shown in the peer's confirmation UI; not security-relevant. */
  app: string;
  createNode: (nodeId: string) => MistNodeLike;
  /** Defaults to 60s. */
  timeoutMs?: number;
  /** Request re-broadcast interval; defaults to 3s. */
  resendIntervalMs?: number;
}

/**
 * Joins the code-derived room, re-broadcasts a MAC'd request until a MAC-valid response or error
 * arrives, and resolves with the leaf-verified delegation. MAC-invalid messages are dropped silently;
 * timers and the room are always torn down before settling.
 */
export async function requestDelegation(options: RequestDelegationOptions): Promise<DelegationV1> {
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
  return new Promise<DelegationV1>((resolve, reject) => {
    const finishResolve = (delegation: DelegationV1) => { if (settled) return; cleanup(); resolve(delegation); };
    const finishReject = (err: unknown) => { if (settled) return; cleanup(); reject(err); };
    const handleRaw = async (payload: unknown) => {
      if (macKey === undefined) return;
      const msg = decodeRawJson(payload);
      if (!msg || msg.v !== 1 || typeof msg.type !== "string" || typeof msg.mac !== "string") return;
      if (msg.nonce !== nonce) return;
      if (await computePairingMac(msg, macKey) !== msg.mac) return;
      if (msg.type === "tc-did-pair:response") {
        if (!(await verifyDelegation(msg.delegation, { leaf: options.leaf }))) {
          finishReject(new IdentityError("PAIRING_INVALID_DELEGATION", PAIRING_INVALID_DELEGATION_MESSAGE));
          return;
        }
        finishResolve(msg.delegation as DelegationV1);
        return;
      }
      if (msg.type === "tc-did-pair:error") {
        const remoteCode = typeof msg.code === "string" ? msg.code : "internal";
        const remoteMessage = typeof msg.message === "string" && msg.message ? msg.message : PAIRING_REJECTED_MESSAGE;
        finishReject(new IdentityError("PAIRING_REJECTED", remoteMessage, { code: remoteCode }));
      }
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
        const request = { v: 1, type: "tc-did-pair:request", leaf: options.leaf, nonce, app: options.app };
        const mac = await computePairingMac(request, macKey!);
        node.sendMessage(null, new TextEncoder().encode(JSON.stringify({ ...request, mac })), DELIVERY_RELIABLE);
      };
      await sendRequest();
      if (settled) return;
      resendTimer = setInterval(() => void sendRequest(), options.resendIntervalMs ?? DEFAULT_RESEND_INTERVAL_MS);
    })();
  });
}
