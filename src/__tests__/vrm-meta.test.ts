import { describe, expect, it } from "vitest";
import { normalizeVrmMeta } from "../avatar/library.js";

const vrm0 = (meta: unknown) => ({ extensions: { VRM: { meta } } });
const vrm1 = (meta: unknown) => ({ extensions: { VRMC_vrm: { specVersion: "1.0", meta } } });

describe("normalizeVrmMeta", () => {
  it("normalizes VRM 0.x without conflating its commercial terms with 1.0", () => {
    expect(normalizeVrmMeta(vrm0({
      title: " Old ", author: " Alice ", licenseName: "Other", allowedUserName: "ExplicitlyLicensedPerson",
      commercialUssageName: "Disallow", otherLicenseUrl: "https://example.org/license",
      otherPermissionUrl: "https://example.org/permissions", allowRedistribution: false, modification: "not a VRM 0.x field",
    }))).toEqual({
      vrmVersion: "0.x", title: "Old", authors: ["Alice"], licenseName: "Other",
      licenseUrl: "https://example.org/license", avatarPermission: "licensed", commercialUsage: "Disallow",
    });
  });

  it("normalizes VRM 1.0 including explicit false and multiple authors", () => {
    expect(normalizeVrmMeta(vrm1({
      name: " Model ", authors: [" Alice ", "Bob"], avatarPermission: "onlyAuthor", allowRedistribution: false,
      commercialUsage: "personalNonProfit", modification: "prohibited", creditNotation: "required", licenseUrl: "https://example.org/terms",
    }))).toEqual({
      vrmVersion: "1.0", title: "Model", authors: ["Alice", "Bob"], avatarPermission: "author", allowRedistribution: false,
      commercialUsage: "personalNonProfit", modification: "prohibited", creditNotation: "required", licenseUrl: "https://example.org/terms",
    });
  });

  it.each([
    ["OnlyAuthor", "onlyAuthor", "author"],
    ["ExplicitlyLicensedPerson", "onlySeparatelyLicensedPerson", "licensed"],
    ["Everyone", "everyone", "everyone"],
    ["invalid", "invalid", "unknown"],
    [undefined, undefined, "unknown"],
  ])("maps permission values %s and %s to %s", (old, modern, expected) => {
    expect(normalizeVrmMeta(vrm0({ allowedUserName: old }))?.avatarPermission).toBe(expected);
    expect(normalizeVrmMeta(vrm1({ avatarPermission: modern }))?.avatarPermission).toBe(expected);
  });

  it("understands loader metaVersion tags and prefers a VRM 1 extension when both are present", () => {
    expect(normalizeVrmMeta({ metaVersion: "0", title: "old", author: "A" })).toMatchObject({ vrmVersion: "0.x", authors: ["A"] });
    expect(normalizeVrmMeta({ metaVersion: "1", name: "modern", authors: ["B"] })).toMatchObject({ vrmVersion: "1.0", authors: ["B"] });
    expect(normalizeVrmMeta({ extensions: { VRM: { meta: { title: "old" } }, VRMC_vrm: { meta: { name: "modern" } } } }))
      .toMatchObject({ vrmVersion: "1.0", title: "modern" });
  });

  it("preserves an unspecified redistribution flag as absent rather than false", () => {
    const normalized = normalizeVrmMeta(vrm1({ authors: ["A"], allowRedistribution: "false" }));
    expect(normalized).not.toHaveProperty("allowRedistribution");
    expect(normalizeVrmMeta(vrm1({ allowRedistribution: true }))?.allowRedistribution).toBe(true);
    expect(normalizeVrmMeta(vrm1({}))).toEqual({ vrmVersion: "1.0", authors: [], avatarPermission: "unknown" });
  });

  it("cleans bounded display fields and permits only HTTP/HTTPS license URLs", () => {
    const result = normalizeVrmMeta(vrm1({
      name: "  A\u0000\u202eB  ", authors: ["  A\u0000\u202eB  ", "x".repeat(300), 123, "", ...Array(30).fill("a")],
      licenseName: " Other ", licenseUrl: "javascript:alert(1)", avatarPermission: "bad",
    }))!;
    expect(result.title).toBe("AB");
    expect(result.authors).toHaveLength(18);
    expect(result.authors.slice(0, 2)).toEqual(["AB", "x".repeat(160)]);
    expect(result.licenseName).toBe("Other");
    expect(result).not.toHaveProperty("licenseUrl");
    expect(result.avatarPermission).toBe("unknown");
    for (const link of ["data:text/html,x", "file:///tmp/a", "/relative", "not a URL", "ftp://invalid"]) {
      expect(normalizeVrmMeta(vrm0({ otherLicenseUrl: link }))).not.toHaveProperty("licenseUrl");
    }
    expect(normalizeVrmMeta(vrm0({ otherLicenseUrl: "ftp://invalid", otherPermissionUrl: "https://example.org/permission" }))?.licenseUrl).toBe("https://example.org/permission");
  });

  it("returns null when the VRM version cannot be identified", () => {
    for (const value of [null, undefined, [], 123, {}, { metaVersion: "2" }, vrm0(null), vrm1("bad")]) expect(normalizeVrmMeta(value)).toBeNull();
  });
});
