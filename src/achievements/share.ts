import {
  signEnvelope, verifyEnvelope,
  type DidIdentity, type DidSigner, type EnvelopeGrantContext, type EnvelopeRejectReason, type JsonObject,
  type RecordEnvelopeV2, type RecordVerifyContext, type VerifiedEnvelope,
} from "../envelope/index.js";
import { isDid } from "../auth/common.js";
import { PLAY_HISTORY_FIELDS, type PlayHistory } from "./history.js";
import { ACHIEVEMENTS_MAX_COUNT, isApp, isObject, isUint, parseAchievements } from "./record.js";
import type { SignAchievementsOptions } from "./signed.js";
import type { AchievementStore } from "./store.js";

/** Envelope `type` and `collection` of a shared play history. */
export const PLAY_HISTORY_TYPE = "mistseed:play-history";

/** Only the fields that the person chose to share. Self-reported, like everything here. */
export interface SharedPlayHistoryV1 extends Partial<Omit<PlayHistory, "app">> {
  v: 1;
  app: string;
  /** The person it was made for. Absent when it was shared with everyone. */
  to?: string;
}

export interface SharePlayHistoryOptions extends SignAchievementsOptions {
  /** The DID of the person who will get it (`peer.person`), as proved by a session. Leave out to publish. */
  viewer?: string;
}

export type PlayHistoryRejectReason = EnvelopeRejectReason | "type" | "play-history-authorisation" | "play-history-body" | "play-history-audience";
export type VerifiedPlayHistory = VerifiedEnvelope<RecordEnvelopeV2> & { history: SharedPlayHistoryV1 };
export type PlayHistoryRejection = { ok: false; reason: PlayHistoryRejectReason };

function parseShared(value: unknown): SharedPlayHistoryV1 | undefined {
  if (!isObject(value) || value.v !== 1 || !isApp(value.app) || (value.to !== undefined && !isDid(value.to))) return undefined;
  const result: SharedPlayHistoryV1 = { v: 1, app: value.app, ...(value.to === undefined ? {} : { to: value.to }) };
  for (const key of ["playMs", "playCount"] as const) {
    const n = value[key];
    if (n === undefined) continue;
    if (!isUint(n)) return undefined;
    result[key] = n;
  }
  for (const key of ["firstPlayedAt", "lastPlayedAt"] as const) {
    const at = value[key];
    if (at === undefined) continue;
    if (at !== null && !isUint(at)) return undefined;
    result[key] = at;
  }
  if (value.achievements !== undefined) {
    const achievements = parseAchievements(value.achievements);
    if (!achievements || achievements.length > ACHIEVEMENTS_MAX_COUNT) return undefined;
    result.achievements = achievements;
  }
  return result;
}

/**
 * Signs what the person allows `viewer` to see, or returns undefined when that is nothing. This is the only function that
 * asks `store.sharing()`; `signAchievements` does not.
 */
export async function sharePlayHistory(
  signer: DidIdentity | DidSigner, store: AchievementStore, { viewer, grant, now }: SharePlayHistoryOptions = {},
): Promise<RecordEnvelopeV2 | undefined> {
  const { to, fields } = store.sharing();
  const allowed = to === "everyone" || (viewer !== undefined && Array.isArray(to) && to.includes(viewer));
  if (!allowed || !fields.length) return undefined;
  const history = store.history();
  const body: Record<string, unknown> = { v: 1, app: store.app, ...(to === "everyone" ? {} : { to: viewer }) };
  for (const field of PLAY_HISTORY_FIELDS) {
    if (fields.includes(field)) body[field] = field === "achievements" ? history.achievements.slice(0, ACHIEVEMENTS_MAX_COUNT) : history[field];
  }
  const personId = grant?.iss ?? signer.did;
  return signEnvelope(signer, {
    kind: "record", type: PLAY_HISTORY_TYPE, collection: PLAY_HISTORY_TYPE, recordId: `${personId}:${store.app}`,
    rev: 1, op: "put", personId, body: body as JsonObject, ts: now, ...(grant ? { grant } : {}),
  });
}

/**
 * Verifies a shared play history as received. `self` is the DID of the person looking at it: one made for somebody else is
 * refused. Never throws for bad input. Compare `person` with the DID you expect.
 */
export async function verifyPlayHistory(
  raw: string | Uint8Array,
  { self, grants, ...context }: Omit<RecordVerifyContext, "channel" | "grants"> & { self?: string; grants?: EnvelopeGrantContext } = {},
): Promise<VerifiedPlayHistory | PlayHistoryRejection> {
  const verified = await verifyEnvelope(raw, {
    ...context, channel: "record", grants: grants && { ...grants, request: () => ({ use: "profile", act: "publish", res: "*" }) },
  });
  if (!verified.ok) return verified;
  const e = verified.envelope;
  if (e.type !== PLAY_HISTORY_TYPE) return { ok: false, reason: "type" };
  const history = parseShared(e.body);
  if (!history) return { ok: false, reason: "play-history-body" };
  if (e.collection !== PLAY_HISTORY_TYPE || e.op !== "put" || e.recordId !== `${verified.person}:${history.app}`) {
    return { ok: false, reason: "play-history-authorisation" };
  }
  if (history.to !== undefined && history.to !== self) return { ok: false, reason: "play-history-audience" };
  return { ...verified, history };
}
