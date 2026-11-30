import { formatAvatarRef, parseAvatarRef } from "../avatar/index.js";
import { base64ToBytes } from "../identity/bytes.js";
import { isRecord, trimProfileWhitespace, validateProfileBody, type ProfileBody } from "./body.js";

export type InlineProfileImage = { bytes: Uint8Array; mime: string };
export type LegacyProfile = {
  body?: Partial<ProfileBody>;
  vrmRef?: string;
  inlineImage?: InlineProfileImage;
  aliases: Record<string, string>;
};

const record = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
const trim = (value: unknown): unknown => typeof value === "string" ? trimProfileWhitespace(value) : value;
const base: ProfileBody = { displayName: "x", updatedAt: 0 };

// Reuse the body schema for each candidate field independently. Missing or
// invalid fields are omitted; migration never invents a name or timestamp.
function candidate<K extends keyof ProfileBody>(key: K, ...values: unknown[]): Partial<ProfileBody> {
  for (const value of values) {
    if (value === undefined) continue;
    const result = validateProfileBody({ ...base, [key]: value });
    if (result.ok) return { [key]: result.body[key] };
  }
  return {};
}

function name(...values: unknown[]): Partial<ProfileBody> {
  return candidate("displayName", ...values.map(trim));
}
function color(value: unknown): Partial<ProfileBody> {
  if (typeof value !== "string") return {};
  let hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(hex)) hex = "#" + [...hex.slice(1)].map(c => c + c).join("");
  return candidate("color", hex);
}
function imageCid(...values: unknown[]): Partial<ProfileBody> {
  return candidate("imageCid", ...values.map(trim));
}
function date(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!parts) return undefined;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  // Date.parse can silently roll over impossible dates and 24:00.
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) return undefined;
  return Date.parse(value);
}
function vrm(value: unknown): string | undefined {
  const ref = parseAvatarRef(value);
  return ref ? formatAvatarRef(ref.cid, ref.key) : undefined;
}
function inlineBase64(mime: unknown, data: unknown): InlineProfileImage | undefined {
  if (typeof mime !== "string" || !/^image\/(?:png|jpeg|webp)$/i.test(mime) ||
    typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  try { return { mime: mime.toLowerCase(), bytes: base64ToBytes(data) }; }
  catch { return undefined; }
}
function inlineDataUrl(value: unknown): InlineProfileImage | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  return parsed ? inlineBase64(parsed[1], parsed[2]) : undefined;
}
function legacy(body: Partial<ProfileBody>, vrmRef?: string, inlineImage?: InlineProfileImage, aliases: Record<string, string> = {}): LegacyProfile {
  return {
    ...(Object.keys(body).length ? { body } : {}),
    ...(vrmRef === undefined ? {} : { vrmRef }),
    ...(inlineImage === undefined ? {} : { inlineImage }),
    aliases,
  };
}

// These are local/display candidates only. Verify signed legacy data with its
// original rules before converting it; sign a new v2 record before sharing.
export function normalizeTcLinkaiProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({ ...name(v.name), ...color(v.color) }, vrm(v.avatarCid), inlineDataUrl(v.portrait),
    typeof v.uid === "string" && v.uid ? { uid: v.uid } : {});
}

export function normalizeGdmWorldProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({
    ...name(v.displayName), ...candidate("bio", v.bio), ...candidate("links", v.links),
    ...candidate("updatedAt", v.updatedAt), ...imageCid(v.avatarCid),
  });
}

function mistl(value: unknown, nameKey: "display_name" | "name", thumbKey: "avatar_thumb" | "avatar"): LegacyProfile {
  const v = record(value);
  return legacy({
    ...name(v[nameKey]), ...candidate("bio", v.bio), ...imageCid(v.avatar_cid),
    ...candidate("updatedAt", date(v.updated_at)),
  }, undefined, inlineDataUrl(v[thumbKey]));
}
export function normalizeMistlIpcProfile(value: unknown): LegacyProfile { return mistl(value, "display_name", "avatar_thumb"); }
export function normalizeMistlPeerProfile(value: unknown): LegacyProfile { return mistl(value, "name", "avatar"); }

export function normalizeTcChatSharedProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({
    ...name(v.display_name, v.name), ...candidate("bio", v.bio), ...imageCid(v.avatar),
    ...candidate("updatedAt", date(v.updatedAt)),
  }, vrm(v.vrm));
}

export function normalizeTcChatPeerProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({
    ...name(v.displayName), ...candidate("bio", v.bio), ...imageCid(v.avatarCid), ...candidate("updatedAt", v.updatedAt),
  });
}

function normalizeSharedVrmProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({ ...name(v.name), ...candidate("updatedAt", date(v.updatedAt)) }, undefined,
    inlineBase64(v.avatarMime, v.avatarBase64));
}
export const normalizeTcVrmViewerSharedProfile = normalizeSharedVrmProfile;
export const normalizeTcVrsns2SharedProfile = normalizeSharedVrmProfile;

export function normalizeTcVrsns2GameProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({ ...name(v.name), ...color(v.color) }, vrm(v.avatarCid));
}

export function normalizeTcTravelProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({
    ...name(v.name), ...color(v.color), ...imageCid(v.avatarCid, v.avatarImage), ...candidate("emoji", v.avatarEmoji),
  }, vrm(v.vrmCid), inlineDataUrl(v.avatarImage));
}

export function normalizeTcStorageProfile(value: unknown): LegacyProfile { return legacy(name(record(value).profileName)); }
export function normalizeTcTownProfile(value: unknown): LegacyProfile { return legacy(name(record(value).displayName)); }
export function normalizeTcNoteProfile(value: unknown): LegacyProfile {
  const v = record(value);
  return legacy({ ...name(v.name), ...color(v.color) });
}
export function normalizeTcNewsProfile(value: unknown): LegacyProfile { return legacy(name(record(value).userName)); }
export function normalizeTcJukeboxProfile(value: unknown): LegacyProfile { return legacy(name(record(value).displayName)); }
