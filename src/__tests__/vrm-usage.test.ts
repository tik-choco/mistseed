import { describe, expect, it } from "vitest";
import {
  chooseVrmDisplayMode, classifyVrmUsage, normalizeVrmMeta, projectVrmTerms, resolveVrmLang, vrmUsageItems,
  type VrmMetaV1, type VrmTermsV1, type VrmUsageVerdict,
} from "../avatar.js";

const vrm0 = (meta: unknown) => normalizeVrmMeta({ extensions: { VRM: { meta } } });
const vrm1 = (meta: unknown) => normalizeVrmMeta({ extensions: { VRMC_vrm: { specVersion: "1.0", meta } } });

const v1 = (avatarPermission: VrmMetaV1["avatarPermission"], allowRedistribution?: boolean): VrmMetaV1 =>
  ({ vrmVersion: "1.0", authors: ["A"], avatarPermission, ...(allowRedistribution !== undefined && { allowRedistribution }) });

type Vector = { name: string; meta: VrmMetaV1 | null; terms?: VrmTermsV1; selfUse: VrmUsageVerdict; distribute: VrmUsageVerdict; mode: string };

const vectors: Vector[] = [
  // VRM 1.0
  { name: "1.0 everyone, redistribution allowed", meta: v1("everyone", true), selfUse: "allowed", distribute: "allowed", mode: "share-model" },
  { name: "1.0 everyone, redistribution forbidden", meta: v1("everyone", false), selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  { name: "1.0 everyone, redistribution not written", meta: v1("everyone"), selfUse: "allowed", distribute: "unknown", mode: "local-only-with-fallback" },
  { name: "1.0 author only", meta: v1("author", true), selfUse: "denied", distribute: "denied", mode: "blocked" },
  { name: "1.0 separately licensed, redistribution allowed", meta: v1("licensed", true), selfUse: "unknown", distribute: "unknown", mode: "blocked" },
  { name: "1.0 permission not written", meta: v1("unknown", true), selfUse: "unknown", distribute: "unknown", mode: "blocked" },
  // VRM 0.x has no redistribution field: never distributable
  { name: "0.x everyone", meta: { vrmVersion: "0.x", authors: ["A"], avatarPermission: "everyone" }, selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  { name: "0.x licensed", meta: { vrmVersion: "0.x", authors: [], avatarPermission: "licensed" }, selfUse: "unknown", distribute: "denied", mode: "blocked" },
  { name: "0.x everyone even with a stray redistribution flag", meta: { vrmVersion: "0.x", authors: [], avatarPermission: "everyone", allowRedistribution: true }, selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  // nothing written
  { name: "no metadata", meta: null, selfUse: "unknown", distribute: "unknown", mode: "blocked" },
  { name: "empty 1.0 metadata", meta: v1("unknown"), selfUse: "unknown", distribute: "unknown", mode: "blocked" },
  // individual terms
  { name: "terms settle a separately licensed model for the holder", meta: v1("licensed", true), terms: { selfUse: true }, selfUse: "allowed", distribute: "unknown", mode: "local-only-with-fallback" },
  { name: "terms settle unwritten metadata", meta: v1("unknown"), terms: { selfUse: true, redistribution: true }, selfUse: "allowed", distribute: "allowed", mode: "share-model" },
  { name: "terms forbid what the metadata allows (redistribution)", meta: v1("everyone", true), terms: { redistribution: false }, selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  { name: "terms forbid what the metadata allows (self use)", meta: v1("everyone", true), terms: { selfUse: false }, selfUse: "denied", distribute: "allowed", mode: "blocked" },
  { name: "terms cannot lift a metadata denial (redistribution)", meta: v1("everyone", false), terms: { redistribution: true }, selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  { name: "terms cannot lift author-only", meta: v1("author", true), terms: { selfUse: true, redistribution: true }, selfUse: "denied", distribute: "denied", mode: "blocked" },
  { name: "terms cannot lift the VRM 0.x rule", meta: { vrmVersion: "0.x", authors: [], avatarPermission: "everyone" }, terms: { redistribution: true }, selfUse: "allowed", distribute: "denied", mode: "local-only-with-fallback" },
  { name: "terms about other things leave the verdict alone", meta: v1("everyone", true), terms: { commercial: false, modification: false }, selfUse: "allowed", distribute: "allowed", mode: "share-model" },
  { name: "terms without metadata", meta: null, terms: { selfUse: true }, selfUse: "allowed", distribute: "unknown", mode: "local-only-with-fallback" },
];

describe("classifyVrmUsage / chooseVrmDisplayMode", () => {
  it.each(vectors)("$name", ({ meta, terms, selfUse, distribute, mode }) => {
    const usage = classifyVrmUsage(meta, terms);
    expect({ selfUse: usage.selfUse, distribute: usage.distribute }).toEqual({ selfUse, distribute });
    expect(chooseVrmDisplayMode(usage)).toBe(mode);
    expect(usage.reasons.length).toBeGreaterThan(0);
  });

  it("never reports unknown as allowed, across every combination", () => {
    const permissions = ["author", "licensed", "everyone", "unknown"] as const;
    const redistribution = [undefined, true, false];
    const flags = [undefined, true, false];
    for (const version of ["0.x", "1.0"] as const) for (const permission of permissions) for (const r of redistribution) for (const s of flags) for (const d of flags) {
      const meta = { vrmVersion: version, authors: [], avatarPermission: permission, ...(r !== undefined && { allowRedistribution: r }) } as VrmMetaV1;
      const usage = classifyVrmUsage(meta, { selfUse: s, redistribution: d });
      const mode = chooseVrmDisplayMode(usage);
      // Allowed requires an explicit yes from the terms or from every metadata factor.
      if (usage.distribute === "allowed") {
        expect(version === "1.0" && d !== false && r !== false && permission !== "author").toBe(true);
        expect(d === true || (permission === "everyone" && r === true)).toBe(true);
      }
      if (usage.selfUse === "allowed") {
        expect(s !== false && permission !== "author").toBe(true);
        expect(s === true || permission === "everyone").toBe(true);
      }
      if (mode === "share-model") expect(usage.selfUse === "allowed" && usage.distribute === "allowed").toBe(true);
    }
  });

  it("explains the verdict with reason codes", () => {
    const codes = (meta: VrmMetaV1 | null, terms?: VrmTermsV1) => classifyVrmUsage(meta, terms).reasons.map(r => `${r.target}:${r.code}`);
    expect(codes({ vrmVersion: "0.x", authors: [], avatarPermission: "everyone" })).toContain("distribute:redistribution-not-in-vrm0");
    expect(codes(v1("author", false), { redistribution: false })).toEqual([
      "selfUse:avatar-author-only", "distribute:avatar-author-only", "distribute:redistribution-denied", "distribute:terms-denied",
    ]);
    expect(codes(null)).toEqual(["selfUse:no-metadata", "distribute:no-metadata", "distribute:no-metadata"]);
  });

  it("works on metadata read from real VRM extensions", () => {
    expect(classifyVrmUsage(vrm0({ allowedUserName: "Everyone" }))).toMatchObject({ selfUse: "allowed", distribute: "denied" });
    expect(classifyVrmUsage(vrm1({ avatarPermission: "everyone", allowRedistribution: true }))).toMatchObject({ selfUse: "allowed", distribute: "allowed" });
    expect(classifyVrmUsage(vrm1({ avatarPermission: "everyone" }))).toMatchObject({ selfUse: "allowed", distribute: "unknown" });
    expect(classifyVrmUsage(vrm1({}))).toMatchObject({ selfUse: "unknown", distribute: "unknown" });
  });
});

describe("projectVrmTerms", () => {
  it("keeps only booleans, http(s) urls and a bounded note", () => {
    expect(projectVrmTerms({ selfUse: true, redistribution: "no", commercial: false, url: "javascript:x", note: ` ${"n".repeat(600)} `, extra: 1 }))
      .toEqual({ selfUse: true, commercial: false, note: "n".repeat(500) });
    expect(projectVrmTerms({ selfUse: "yes" })).toBeUndefined();
    expect(projectVrmTerms(null)).toBeUndefined();
  });
});

describe("vrmUsageItems", () => {
  const ids = ["avatar", "sexual", "violent", "commercial", "redistribution", "modification", "credit"];
  const full = vrm1({
    avatarPermission: "everyone", allowRedistribution: true, commercialUsage: "personalProfit", modification: "allowModification", creditNotation: "required",
  })!;

  it("lists the VRoid Hub conditions in order, in English, Japanese and Chinese", () => {
    for (const lang of ["en", "ja", "zh"]) {
      const items = vrmUsageItems(full, { lang });
      expect(items.map(i => i.id)).toEqual(ids);
      for (const item of items) { expect(item.label).not.toBe(""); expect(item.value).not.toBe(""); }
    }
    expect(vrmUsageItems(full, { lang: "ja" }).map(i => i.label)).toEqual(
      ["アバターとしての利用", "性的表現", "暴力表現", "商用利用", "再配布", "改変", "クレジット表記"]);
    expect(vrmUsageItems(full, { lang: "zh" })[3]).toMatchObject({ label: "商业使用", value: "个人（含营利）" });
    expect(vrmUsageItems(full, { lang: "en" })[4]).toMatchObject({ label: "Redistribution", value: "Allowed", verdict: "allowed" });
  });

  it("resolves language tags and falls back to English", () => {
    expect(resolveVrmLang("ja-JP")).toBe("ja");
    expect(resolveVrmLang("zh_TW")).toBe("zh");
    expect(resolveVrmLang("fr")).toBe("en");
    expect(resolveVrmLang()).toBe("en");
    expect(vrmUsageItems(full, { lang: "fr" })[0].label).toBe("Use as an avatar");
  });

  it("reports each condition for a 1.0 model", () => {
    const by = Object.fromEntries(vrmUsageItems(full, { lang: "en" }).map(i => [i.id, i]));
    expect(by.avatar).toMatchObject({ value: "Everyone", verdict: "allowed" });
    expect(by.commercial).toMatchObject({ value: "Individuals, including for-profit", verdict: "allowed" });
    expect(by.modification).toMatchObject({ verdict: "allowed" });
    expect(by.credit).toMatchObject({ value: "Required" });
    expect(by.credit).not.toHaveProperty("verdict");
    expect(by.sexual).toMatchObject({ verdict: "unknown" });
    expect(by.violent).toMatchObject({ verdict: "unknown" });
  });

  it("shows VRM 0.x redistribution as not allowed and commercial terms in their own words", () => {
    const items = vrmUsageItems(vrm0({ allowedUserName: "Everyone", commercialUssageName: "Disallow" }), { lang: "ja" });
    const by = Object.fromEntries(items.map(i => [i.id, i]));
    expect(by.redistribution).toMatchObject({ verdict: "denied", value: "VRM 0.x には項目がないため不可として扱います" });
    expect(by.commercial).toMatchObject({ verdict: "denied", value: "不可" });
    expect(by.modification).toMatchObject({ verdict: "unknown" });
  });

  it("marks missing metadata as not stated and never as allowed", () => {
    for (const item of vrmUsageItems(null, { lang: "en" })) {
      if (item.verdict !== undefined) expect(item.verdict).toBe("unknown");
      expect(item.value).toMatch(/^Not stated/);
    }
    expect(vrmUsageItems(v1("unknown"), { lang: "en" }).find(i => i.id === "credit")?.value).toBe("Not stated");
  });

  it("applies individual terms strictly and shows credit, note and links", () => {
    const meta = vrm1({ avatarPermission: "onlySeparatelyLicensedPerson", allowRedistribution: true, commercialUsage: "corporation", modification: "allowModificationRedistribution", licenseUrl: "https://example.org/vrm" })!;
    const items = vrmUsageItems(meta, {
      lang: "en",
      terms: { selfUse: true, redistribution: false, commercial: false, modification: true, sexualExpression: false, note: "Bought on Shop", url: "https://example.org/terms" },
      credit: { text: "Model by A", url: "https://example.org/a" },
    });
    const by = Object.fromEntries(items.map(i => [i.id, i]));
    expect(by.avatar).toMatchObject({ verdict: "allowed", detail: "Bought on Shop", url: "https://example.org/terms" });
    expect(by.avatar.value).toContain("Individual terms: Allowed");
    expect(by.redistribution).toMatchObject({ verdict: "denied" });
    expect(by.commercial).toMatchObject({ verdict: "denied" });
    expect(by.commercial.value).toBe("Individuals and companies / Individual terms: Not allowed");
    expect(by.modification.verdict).toBe("allowed");
    expect(by.sexual).toMatchObject({ verdict: "denied", value: "Not allowed" });
    expect(by.credit).toMatchObject({ detail: "Model by A", url: "https://example.org/a" });
  });

  it("keeps unrecognised metadata values visible without treating them as permission", () => {
    const meta = { ...v1("everyone", true), commercialUsage: "somethingNew", modification: "somethingElse" };
    const by = Object.fromEntries(vrmUsageItems(meta).map(i => [i.id, i]));
    expect(by.commercial).toMatchObject({ value: "somethingNew", verdict: "unknown" });
    expect(by.modification).toMatchObject({ value: "somethingElse", verdict: "unknown" });
    expect(vrmUsageItems({ ...v1("everyone"), commercialUsage: "constructor" })[3]).toMatchObject({ value: "constructor", verdict: "unknown" });
  });
});
