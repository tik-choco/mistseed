// What the devices of one person exchange about one app (docs/achievements.md). Pure data: merging is commutative,
// associative and idempotent, so any order, repetition or delay gives the same result.
import { isDid } from "../auth/common.js";
import { isApp, isId, isObject, isUint, parseAchievements, type UnlockedAchievement } from "./record.js";

/** Counters that only the device itself increases. */
export interface DevicePlay {
  playMs: number;
  playCount: number;
  /** Epoch ms, or null when unknown. */
  firstPlayedAt: number | null;
  lastPlayedAt: number | null;
}

export const PLAY_HISTORY_FIELDS = ["achievements", "firstPlayedAt", "lastPlayedAt", "playCount", "playMs"] as const;
export type PlayHistoryField = (typeof PLAY_HISTORY_FIELDS)[number];
export const PLAY_SHARING_MAX_PEOPLE = 100;

/** Who may get which fields. Chosen by the person, never by the app. */
export interface PlaySharing {
  /** A list names DIDs of persons. */
  to: "nobody" | "everyone" | string[];
  fields: PlayHistoryField[];
}

export interface AchievementSyncV1 {
  v: 1;
  app: string;
  /** By a random ID that each installation has for this app. */
  devices: Record<string, DevicePlay>;
  /** Without duplicate IDs, by unlock time and then ID. */
  achievements: UnlockedAchievement[];
  /** The latest choice wins. Absent until the person made one. */
  sharing?: PlaySharing & { changedAt: number };
}

/** The totals over all devices known here. */
export interface PlayHistory {
  app: string;
  playMs: number;
  playCount: number;
  firstPlayedAt: number | null;
  lastPlayedAt: number | null;
  achievements: UnlockedAchievement[];
}

/** The last instant a Date can hold. Leaves room below the safe integer limit, so a later choice can always be newer. */
const MAX_CHANGED_AT = 8_640_000_000_000_000;
const isTimeOrNull = (v: unknown): v is number | null => v === null || isUint(v);
export const isDeviceId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

export const addSafe = (a: number, b: number): number => Math.min(a + b, Number.MAX_SAFE_INTEGER);
export const earliest = (a: number | null, b: number | null): number | null => a === null ? b : b === null ? a : Math.min(a, b);
export const latest = (a: number | null, b: number | null): number | null => a === null ? b : b === null ? a : Math.max(a, b);

const byTime = (a: UnlockedAchievement, b: UnlockedAchievement) => a.unlockedAt - b.unlockedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sortedEntries = <T>(record: Record<string, T>) => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

/** A copy in a fixed order, or undefined when the choice is malformed. */
export function parsePlaySharing(value: unknown): PlaySharing | undefined {
  if (!isObject(value) || !Array.isArray(value.fields) || !value.fields.every(f => PLAY_HISTORY_FIELDS.includes(f as PlayHistoryField))) return undefined;
  const fields = PLAY_HISTORY_FIELDS.filter(f => (value.fields as unknown[]).includes(f));
  if (value.to === "nobody" || value.to === "everyone") return { to: value.to, fields };
  if (!Array.isArray(value.to) || value.to.length > PLAY_SHARING_MAX_PEOPLE || !value.to.every(isDid)) return undefined;
  return { to: [...new Set(value.to as string[])].sort(), fields };
}

/** Validates untrusted data and returns a copy with only the known fields, or `undefined`. */
export function parseAchievementSync(value: unknown): AchievementSyncV1 | undefined {
  if (!isObject(value) || value.v !== 1 || !isApp(value.app) || !isObject(value.devices)) return undefined;
  const achievements = parseAchievements(value.achievements);
  if (!achievements) return undefined;
  const devices: Record<string, DevicePlay> = {};
  for (const [id, d] of sortedEntries(value.devices)) {
    if (!isDeviceId(id) || !isObject(d) || !isUint(d.playMs) || !isUint(d.playCount) || !isTimeOrNull(d.firstPlayedAt) || !isTimeOrNull(d.lastPlayedAt)) return undefined;
    devices[id] = { playMs: d.playMs, playCount: d.playCount, firstPlayedAt: d.firstPlayedAt, lastPlayedAt: d.lastPlayedAt };
  }
  const result: AchievementSyncV1 = { v: 1, app: value.app, devices, achievements: achievements.sort(byTime) };
  if (value.sharing !== undefined) {
    const sharing = parsePlaySharing(value.sharing), { changedAt } = value.sharing as { changedAt?: unknown };
    if (!sharing || !isUint(changedAt) || changedAt > MAX_CHANGED_AT) return undefined;
    result.sharing = { ...sharing, changedAt };
  }
  return result;
}

export function mergeDevicePlay(a: DevicePlay | undefined, b: DevicePlay): DevicePlay {
  return a ? {
    playMs: Math.max(a.playMs, b.playMs), playCount: Math.max(a.playCount, b.playCount),
    firstPlayedAt: earliest(a.firstPlayedAt, b.firstPlayedAt), lastPlayedAt: latest(a.lastPlayedAt, b.lastPlayedAt),
  } : { ...b };
}

/** The choice as made now, after every earlier one even if the clock went back. */
export const changeSharing = (state: AchievementSyncV1, choice: PlaySharing, now: number): AchievementSyncV1 =>
  ({ ...state, sharing: { ...choice, changedAt: Math.min(Math.max(now, (state.sharing?.changedAt ?? -1) + 1), MAX_CHANGED_AT) } });

function mergeSharing(a: AchievementSyncV1["sharing"], b: AchievementSyncV1["sharing"]): AchievementSyncV1["sharing"] {
  if (!a || !b) return a ?? b;
  if (a.changedAt !== b.changedAt) return a.changedAt > b.changedAt ? a : b;
  // Two choices in the same millisecond: any rule does, as long as every device picks the same one.
  return JSON.stringify([a.to, a.fields]) <= JSON.stringify([b.to, b.fields]) ? a : b;
}

/** Joins two states of the same app. Throws TypeError for different apps. */
export function mergeAchievementSync(a: AchievementSyncV1, b: AchievementSyncV1): AchievementSyncV1 {
  if (a.app !== b.app) throw new TypeError("Cannot merge the records of different apps");
  const devices: Record<string, DevicePlay> = { ...a.devices };
  for (const [id, play] of Object.entries(b.devices)) devices[id] = mergeDevicePlay(devices[id], play);
  const unlocked = new Map(a.achievements.map(x => [x.id, x.unlockedAt]));
  for (const { id, unlockedAt } of b.achievements) unlocked.set(id, Math.min(unlocked.get(id) ?? unlockedAt, unlockedAt));
  const sharing = mergeSharing(a.sharing, b.sharing);
  return {
    v: 1, app: a.app, devices: Object.fromEntries(sortedEntries(devices)),
    achievements: [...unlocked].map(([id, unlockedAt]) => ({ id, unlockedAt })).sort(byTime),
    ...(sharing ? { sharing } : {}),
  };
}

export function totalPlayHistory({ app, devices, achievements }: AchievementSyncV1): PlayHistory {
  const total: PlayHistory = { app, playMs: 0, playCount: 0, firstPlayedAt: null, lastPlayedAt: null, achievements };
  for (const d of Object.values(devices)) {
    total.playMs = addSafe(total.playMs, d.playMs);
    total.playCount = addSafe(total.playCount, d.playCount);
    total.firstPlayedAt = earliest(total.firstPlayedAt, d.firstPlayedAt);
    total.lastPlayedAt = latest(total.lastPlayedAt, d.lastPlayedAt);
  }
  return total;
}
