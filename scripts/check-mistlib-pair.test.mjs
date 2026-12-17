import { describe, expect, it } from "vitest";
import { ENGINE, WEB, checkPair, classifyUpdate } from "./check-mistlib-pair.mjs";

const integrity = (name, version) => `sha512-${name}-${version}`;
function project(engine, web) {
  const entry = (name, version) => ({ version, resolved: `https://registry.npmjs.org/${name}/-/x-${version}.tgz`, integrity: integrity(name, version) });
  const devDependencies = { [ENGINE]: engine, [WEB]: web, vitest: "^4.0.0" };
  return {
    manifest: { name: "app", devDependencies: { ...devDependencies } },
    lock: { packages: {
      "": { name: "app", devDependencies: { ...devDependencies } },
      [`node_modules/${ENGINE}`]: entry(ENGINE, engine),
      [`node_modules/${WEB}`]: entry(WEB, web),
      "node_modules/vitest": { version: "4.0.0" },
    } },
  };
}
/** A registry holding the given engines, and wrappers mapped to the engine they need. */
const registry = (engines, webs) => async (name, version) => {
  if (name === ENGINE) return engines.includes(version) ? { integrity: integrity(name, version) } : null;
  return version in webs ? { integrity: integrity(name, version), peerDependencies: { [ENGINE]: webs[version] } } : null;
};
const npm = registry(["1.2.3", "1.2.4"], { "2.0.0": "1.2.3", "2.0.1": "1.2.4" });
const check = ({ manifest, lock }, lookup = npm) => checkPair(manifest, lock, lookup);

describe("checkPair", () => {
  it("accepts a published pair whose peer matches", async () => {
    expect(await check(project("1.2.4", "2.0.1"))).toEqual([]);
  });
  it("rejects an engine the wrapper does not ask for", async () => {
    expect(await check(project("1.2.4", "2.0.0"))).toEqual([expect.stringContaining("needs @tik-choco/mistlib 1.2.3")]);
  });
  it("rejects unpublished engines and wrappers", async () => {
    expect(await check(project("1.2.5", "2.0.1"))).toContain(`${ENGINE}@1.2.5 is not published on npm`);
    expect(await check(project("1.2.4", "2.0.2"))).toEqual([`${WEB}@2.0.2 is not published on npm`]);
  });
  it("rejects a wrapper whose peer is a range or missing", async () => {
    expect(await check(project("1.2.4", "2.0.1"), registry(["1.2.4"], { "2.0.1": "^1.2.0" }))).toHaveLength(1);
    expect(await check(project("1.2.4", "2.0.1"), registry(["1.2.4"], { "2.0.1": undefined }))).toHaveLength(1);
  });
  it("rejects ranges, a stale lockfile, second copies and tarballs from elsewhere", async () => {
    const range = project("1.2.4", "2.0.1");
    range.manifest.devDependencies[WEB] = "^2.0.1";
    expect(await check(range)).toContainEqual(expect.stringContaining("exact version"));
    const stale = project("1.2.4", "2.0.1");
    stale.manifest.devDependencies[ENGINE] = "1.2.3";
    expect(await check(stale)).toEqual([expect.stringContaining("the lockfile has 1.2.4")]);
    const twice = project("1.2.4", "2.0.1");
    twice.lock.packages[`node_modules/other/node_modules/${ENGINE}`] = { version: "1.2.3" };
    expect(await check(twice)).toEqual([expect.stringContaining("second copy")]);
    for (const change of [{ resolved: "https://example.invalid/x.tgz" }, { integrity: "sha512-other" }]) {
      const foreign = project("1.2.4", "2.0.1");
      Object.assign(foreign.lock.packages[`node_modules/${WEB}`], change);
      expect(await check(foreign)).toEqual([expect.stringContaining("not the npm release")]);
    }
  });
  it("does not treat a registry failure as unpublished", async () => {
    await expect(check(project("1.2.4", "2.0.1"), async () => { throw new Error("503"); })).rejects.toThrow("503");
  });
});

describe("classifyUpdate", () => {
  const files = ["package.json", "package-lock.json"];
  const verdict = (from, to) => classifyUpdate(project(...from), project(...to), files).verdict;
  it("reports no update when neither version moves", () => {
    expect(classifyUpdate(project("1.2.3", "2.0.0"), project("1.2.3", "2.0.0"), ["src/index.ts"]).verdict).toBe("none");
  });
  it("lets only stable patches from 1.0 on qualify", () => {
    expect(verdict(["1.2.3", "2.0.0"], ["1.2.4", "2.0.1"])).toBe("auto");
    expect(verdict(["1.2.9", "2.0.0"], ["1.2.10", "2.0.1"])).toBe("auto");
  });
  it.each([
    ["beta to beta", ["1.2.3-beta.1", "2.0.0-beta.1"], ["1.2.3-beta.2", "2.0.0-beta.2"]],
    ["stable to beta", ["1.2.3", "2.0.0"], ["1.2.4-beta.1", "2.0.1"]],
    ["beta to stable", ["1.2.3-beta.1", "2.0.0"], ["1.2.3", "2.0.1"]],
    ["0.x patch", ["0.7.2", "0.3.0"], ["0.7.3", "0.3.1"]],
    ["minor", ["1.2.3", "2.0.0"], ["1.3.0", "2.0.1"]],
    ["major", ["1.2.3", "2.0.0"], ["1.2.4", "3.0.0"]],
    ["downgrade", ["1.2.4", "2.0.1"], ["1.2.3", "2.0.0"]],
  ])("leaves %s to a human", (_label, from, to) => {
    expect(verdict(from, to)).toBe("manual");
  });
  it("leaves updates that change anything else to a human", () => {
    const base = project("1.2.3", "2.0.0"), head = project("1.2.4", "2.0.1");
    expect(classifyUpdate(base, head, [...files, "scripts/check-mistlib-pair.mjs"]).verdict).toBe("manual");
    head.lock.packages["node_modules/vitest"].version = "4.0.1";
    expect(classifyUpdate(base, head, files).verdict).toBe("manual");
  });
});
