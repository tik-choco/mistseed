import type { JsonObject } from "../envelope/index.js";

export const LOBBY_MODE_MAX_LENGTH = 64;
export const LOBBY_TITLE_MAX_LENGTH = 80;
export const LOBBY_CAPACITY_MAX = 64;
/** Longest seat hold a host may promise. */
export const LOBBY_HOLD_MAX_MS = 120_000;

export const ANNOUNCE_TYPE = "mistseed:lobby-announce";
export const CLOSE_TYPE = "mistseed:lobby-close";
export const REQUEST_TYPE = "mistseed:lobby-request";
export const REPLY_TYPE = "mistseed:lobby-reply";

/** What a host tells the lobby. It never contains the match room. */
export interface LobbyListing {
  id: string;
  mode: string;
  title: string;
  /** Seats including the host. */
  capacity: number;
  /** Seats that are neither taken nor held. */
  open: number;
}
export type LobbyRefusal = "full" | "closed" | "refused";
export type LobbyReply = { id: string; req: string } &
  ({ ok: true; roomId: string; holdMs: number } | { ok: false; reason: LobbyRefusal });

const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const MODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
// Control, format (bidi overrides and the like) and line separator characters could disguise a title.
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const int = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const token = (v: unknown): v is string => typeof v === "string" && TOKEN.test(v);

export const isLobbyMode = (v: unknown): v is string => typeof v === "string" && MODE.test(v);
export const isLobbyTitle = (v: unknown): v is string => typeof v === "string" && v.length <= LOBBY_TITLE_MAX_LENGTH && !UNSAFE_TEXT.test(v);
export const isLobbyCapacity = (v: unknown): v is number => int(v, 2, LOBBY_CAPACITY_MAX);
export const isLobbyHold = (v: unknown): v is number => int(v, 1, LOBBY_HOLD_MAX_MS);

export function parseListing({ id, mode, title, capacity, open }: JsonObject): LobbyListing | null {
  return token(id) && isLobbyMode(mode) && isLobbyTitle(title) && isLobbyCapacity(capacity) && int(open, 0, capacity - 1)
    ? { id, mode, title, capacity, open } : null;
}

export function parseClose({ id }: JsonObject): { id: string } | null {
  return token(id) ? { id } : null;
}

export function parseRequest({ id, req }: JsonObject): { id: string; req: string } | null {
  return token(id) && token(req) ? { id, req } : null;
}

/** `matchPrefix` keeps a host from sending guests into a room of another app or purpose. */
export function parseReply({ id, req, ok, reason, roomId, holdMs }: JsonObject, matchPrefix: string): LobbyReply | null {
  if (!token(id) || !token(req)) return null;
  if (ok === false) return reason === "full" || reason === "closed" || reason === "refused" ? { id, req, ok, reason } : null;
  return ok === true && typeof roomId === "string" && roomId.startsWith(matchPrefix) && token(roomId.slice(matchPrefix.length)) && isLobbyHold(holdMs)
    ? { id, req, ok, roomId, holdMs } : null;
}
