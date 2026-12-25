// The per-app achievement record (docs/achievements.md). The numbers are self-reported and never proof of play.

/** Longest app name and achievement ID accepted here, in ASCII characters. */
export const ACHIEVEMENT_NAME_MAX_LENGTH = 64;
/** Keeps a signed record within the 56 KiB envelope limit, even with a delegation. */
export const ACHIEVEMENTS_MAX_COUNT = 500;

export interface UnlockedAchievement {
  /** Chosen by the app and stable across releases. Titles and icons stay in the app. */
  id: string;
  /** Epoch ms, by the device clock. */
  unlockedAt: number;
}

export interface AchievementRecordV1 {
  v: 1;
  app: string;
  /** Total milliseconds a page of the app was visible while tracking. */
  playMs: number;
  /** Epoch ms of the last change, or 0 if nothing was recorded yet. */
  updatedAt: number;
  /** In unlock order, without duplicate IDs. */
  achievements: UnlockedAchievement[];
}

export const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
export const isUint = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
export const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v) && v.length <= ACHIEVEMENT_NAME_MAX_LENGTH;
export const isApp = (v: unknown): v is string => isId(v) && !v.includes(":");

export function assertAchievementApp(app: string): void {
  if (!isApp(app)) throw new TypeError("Invalid app name: expected 1-64 letters, digits, dots, hyphens or underscores, starting with a letter or digit");
}

export function assertAchievementId(id: string): void {
  if (!isId(id)) throw new TypeError("Invalid achievement ID: expected 1-64 letters, digits, dots, colons, hyphens or underscores, starting with a letter or digit");
}

/** The list with only the known fields, or `undefined` if an entry is malformed or an ID appears twice. */
export function parseAchievements(value: unknown): UnlockedAchievement[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>(), achievements: UnlockedAchievement[] = [];
  for (const item of value as unknown[]) {
    if (!isObject(item) || !isId(item.id) || !isUint(item.unlockedAt) || seen.has(item.id)) return undefined;
    seen.add(item.id);
    achievements.push({ id: item.id, unlockedAt: item.unlockedAt });
  }
  return achievements;
}

/** Validates untrusted data strictly and returns a copy with only the known fields, or `undefined`. */
export function parseAchievementRecord(value: unknown): AchievementRecordV1 | undefined {
  if (!isObject(value) || value.v !== 1 || !isApp(value.app) || !isUint(value.playMs) || !isUint(value.updatedAt)) return undefined;
  const achievements = parseAchievements(value.achievements);
  if (!achievements || achievements.length > ACHIEVEMENTS_MAX_COUNT) return undefined;
  return { v: 1, app: value.app, playMs: value.playMs, updatedAt: value.updatedAt, achievements };
}
