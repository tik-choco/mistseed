// Body constraints from protocol/docs/data-contracts/docs/user-profile-v2.md.
// These are display projections, not replacements for the signed JSON.
import { parseAvatarRef } from "../avatar/index.js";

export type ProfileLink = { url: string; label?: string };
export type ProfileBody = {
  displayName: string;
  bio?: string;
  color?: string;
  links?: ProfileLink[];
  imageCid?: string;
  emoji?: string;
  updatedAt: number;
};

export type AvatarBody = {
  vrmRef: string;
  vrmChecksum?: string;
  thumbCid?: string;
};

export type ProfileValidationReason =
  "fields" | "displayName" | "bio" | "color" | "links" | "url" | "label" | "imageCid" | "emoji" | "updatedAt" | "surrogate";
export type AvatarValidationReason = "avatar" | "ref";
export type BodyValidation<T, R extends string> = { ok: true; body: T } | { ok: false; reason: R };

export const own = (v: object, key: string): boolean => Object.prototype.hasOwnProperty.call(v, key);
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isCid = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(v);
export const isUint = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
export const trimProfileWhitespace = (v: string): string => v.replace(/^[\p{White_Space}\uFEFF]+|[\p{White_Space}\uFEFF]+$/gu, "");

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;
const whitespace = /[\p{White_Space}\uFEFF]/u;
const control = /\p{Cc}/u;
// In Unicode mode, paired surrogates are a single scalar and do not match.
const hasSurrogate = (v: unknown): boolean => typeof v === "string" && /\p{Surrogate}/u.test(v);
const boundedText = (v: unknown, scalars: number, bytes = Infinity): v is string =>
  typeof v === "string" && !hasSurrogate(v) && [...v].length <= scalars && byteLen(v) <= bytes;
const reservedProfileFields = ["vrmRef", "avatarCid", "portrait", "avatarBase64", "avatarDataUrl"];
let segmenter: Intl.Segmenter | undefined;

function validUrl(value: unknown): value is string {
  if (typeof value !== "string" || hasSurrogate(value) || byteLen(value) > 512 ||
    whitespace.test(value) || control.test(value) || value.includes("\\")) return false;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@")) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

function invalid<R extends string>(reason: R): { ok: false; reason: R } { return { ok: false, reason }; }

/** Validates a decoded tc:profile body and returns only its known display fields. */
export function validateProfileBody(value: unknown): BodyValidation<ProfileBody, ProfileValidationReason> {
  if (!isRecord(value) || reservedProfileFields.some(k => own(value, k))) return invalid("fields");
  const { displayName, updatedAt } = value;
  if (hasSurrogate(displayName)) return invalid("surrogate");
  if (!own(value, "displayName") || !boundedText(displayName, 64, 256) || !displayName ||
    displayName !== trimProfileWhitespace(displayName) || control.test(displayName)) return invalid("displayName");
  const fields: Omit<ProfileBody, "updatedAt"> = { displayName };
  if (own(value, "bio")) {
    if (hasSurrogate(value.bio)) return invalid("surrogate");
    if (!boundedText(value.bio, 1000, 4000)) return invalid("bio");
    fields.bio = value.bio;
  }
  if (own(value, "color")) {
    if (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/.test(value.color)) return invalid("color");
    fields.color = value.color;
  }
  if (own(value, "links")) {
    if (!Array.isArray(value.links) || value.links.length < 1 || value.links.length > 8) return invalid("links");
    fields.links = [];
    for (const link of value.links) {
      if (!isRecord(link) || !own(link, "url") || !validUrl(link.url)) return invalid("url");
      const known: ProfileLink = { url: link.url };
      if (own(link, "label")) {
        if (hasSurrogate(link.label)) return invalid("surrogate");
        if (!boundedText(link.label, 32)) return invalid("label");
        known.label = link.label;
      }
      fields.links.push(known);
    }
  }
  if (own(value, "imageCid")) {
    if (!isCid(value.imageCid)) return invalid("imageCid");
    fields.imageCid = value.imageCid;
  }
  if (own(value, "emoji")) {
    const emoji = value.emoji;
    if (hasSurrogate(emoji)) return invalid("surrogate");
    if (typeof emoji !== "string" || byteLen(emoji) > 32 ||
      [...(segmenter ??= new Intl.Segmenter("und", { granularity: "grapheme" })).segment(emoji)].length !== 1) return invalid("emoji");
    fields.emoji = emoji;
  }
  if (!own(value, "updatedAt") || !isUint(updatedAt)) return invalid("updatedAt");
  return { ok: true, body: { ...fields, updatedAt } };
}

/** Validates a decoded tc:avatar body without rewriting the received ref. */
export function validateAvatarBody(value: unknown): BodyValidation<AvatarBody, AvatarValidationReason> {
  if (!isRecord(value)) return invalid("avatar");
  if (!own(value, "vrmRef") || typeof value.vrmRef !== "string" || !parseAvatarRef(value.vrmRef)) return invalid("ref");
  const body: AvatarBody = { vrmRef: value.vrmRef };
  if (own(value, "vrmChecksum")) {
    if (typeof value.vrmChecksum !== "string" || !/^[0-9a-f]{64}$/.test(value.vrmChecksum)) return invalid("avatar");
    body.vrmChecksum = value.vrmChecksum;
  }
  if (own(value, "thumbCid")) {
    if (!isCid(value.thumbCid)) return invalid("avatar");
    body.thumbCid = value.thumbCid;
  }
  return { ok: true, body };
}
