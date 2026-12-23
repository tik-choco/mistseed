import { describe, expect, it } from "vitest";
import { nextVersion } from "./publish.mjs";

describe("release versions", () => {
  it.each([
    ["0.4.0", "stable", undefined, "0.4.1"],
    ["0.4.0", "beta", undefined, "0.5.0-beta.1"],
    ["0.4.0", "beta", "patch", "0.4.1-beta.1"],
    ["0.4.0", "stable", "major", "1.0.0"],
    ["0.4.0-beta.9", "beta", "major", "0.4.0-beta.10"],
    ["0.4.0-beta.9", "stable", "major", "0.4.0"],
  ])("moves %s for a %s release with bump %s to %s", (version, command, bump, target) => {
    expect(nextVersion(version, command, bump)).toBe(target);
  });

  it.each([
    ["0.4.0", "stable", "0.4.0"],
    ["0.4.0-beta.1", "beta", "0.4.0-beta.1"],
    ["0.4.0", "beta", "0.5.0-beta.1"],
    ["0.4.0-beta.1", "stable", "0.4.0"],
    ["0.0.0", "stable", "0.0.1"],
  ])("uses unpublished %s for a %s release with target %s", (version, command, target) => {
    expect(nextVersion(version, command, undefined, false)).toBe(target);
  });

  it("rejects malformed versions and refuses to promote the development placeholder", () => {
    expect(() => nextVersion("0.4.0-rc.1", "stable")).toThrow("unsupported version");
    expect(() => nextVersion("0.0.0-beta.1", "stable")).toThrow("development placeholder");
  });
});
