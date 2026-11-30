import { describe, expect, it } from "vitest";
import ts from "typescript";
import { parseAvatarRef, type AvatarRef } from "../avatar/index.js";
import { validateAvatarBody, validateProfileBody } from "../profile/index.js";

type Expected<T = object> = ({ accepted: true } & T) | { accepted: false; reason: string };
type Fixture<T> = { id: string; input: unknown; expected: Expected<T> };
function load<T>(name: string): Fixture<T>[] {
  const text = ts.sys.readFile(ts.sys.resolvePath(`src/__tests__/vectors/${name}`), "utf8");
  if (text === undefined) throw new Error(`Missing ${name}; run npm run sync-vectors`);
  return JSON.parse(text).cases;
}

describe("tc-profile.json", () => {
  it.each(load<object>("tc-profile.json"))("$id", ({ input, expected }) => {
    const result = validateProfileBody(input);
    expect(result.ok ? { accepted: true } : { accepted: false, reason: result.reason }).toEqual(expected);
    if (result.ok) expect(validateProfileBody(result.body)).toEqual(result);
  });
});

describe("vrm-ref.json", () => {
  it.each(load<{ ref: AvatarRef }>("vrm-ref.json"))("$id", ({ input, expected }) => {
    const ref = parseAvatarRef(input);
    expect(ref ? { accepted: true, ref } : { accepted: false, reason: "ref" }).toEqual(expected);
    const result = validateAvatarBody({ vrmRef: input });
    expect(result).toEqual(expected.accepted ? { ok: true, body: { vrmRef: input } } : { ok: false, reason: expected.reason });
  });
});

describe("body validation", () => {
  it("projects unknown fields without mutating or normalizing the signed input", () => {
    const link = Object.freeze({ url: "HTTPS://EXAMPLE.TEST/資料", label: "", rel: "me" });
    const input = Object.freeze({ displayName: "例", updatedAt: 0, pronouns: "they/them", links: Object.freeze([link]) });
    expect(validateProfileBody(input)).toEqual({
      ok: true, body: { displayName: "例", updatedAt: 0, links: [{ url: link.url, label: "" }] },
    });
    expect(input.pronouns).toBe("they/them");
    expect(input.links[0].rel).toBe("me");
  });

  it("validates avatar optional fields, discarding unknown ones", () => {
    const body = { vrmRef: " cid:legacy ", vrmChecksum: "a".repeat(64), thumbCid: "cid:thumb" };
    expect(validateAvatarBody({ ...body, extra: "future" })).toEqual({ ok: true, body });
    for (const value of [null, [], 1, { ...body, vrmChecksum: "A".repeat(64) }, { ...body, thumbCid: "a.b" }]) {
      expect(validateAvatarBody(value)).toEqual({ ok: false, reason: "avatar" });
    }
    expect(validateAvatarBody({})).toEqual({ ok: false, reason: "ref" });
  });

  it("rejects non-objects, non-scalars, negative zero and reserved own fields even if undefined", () => {
    const body = { displayName: "例", updatedAt: 0 };
    for (const value of [null, [], false]) expect(validateProfileBody(value)).toEqual({ ok: false, reason: "fields" });
    for (const key of ["vrmRef", "avatarCid", "portrait", "avatarBase64", "avatarDataUrl"]) {
      expect(validateProfileBody({ ...body, [key]: undefined })).toEqual({ ok: false, reason: "fields" });
    }
    expect(validateProfileBody({ ...body, displayName: "\ud800" })).toEqual({ ok: false, reason: "surrogate" });
    expect(validateProfileBody({ ...body, updatedAt: -0 })).toEqual({ ok: false, reason: "updatedAt" });
    expect(validateProfileBody({ ...body, links: [{ url: "https://example.test/\ud800" }] })).toEqual({ ok: false, reason: "url" });
    expect(validateProfileBody({ ...body, displayName: "\u0085例" })).toEqual({ ok: false, reason: "displayName" });
  });
});
