import { describe, expect, it } from "vitest";
import ts from "typescript";

// Installing mistseed alone must give every entry of the libraries it bundles, so a dependency update
// cannot add an entry or a stylesheet that apps would have to install the library itself to reach.
const read = (path: string) => {
  const text = ts.sys.readFile(ts.sys.resolvePath(path), "utf8");
  if (text === undefined) throw new Error(`Missing ${path}`);
  return text;
};
type Manifest = { exports?: Record<string, unknown>; dependencies: Record<string, string> };
const pkg = JSON.parse(read("package.json")) as Manifest;
const LIBRARIES = { mistlib: "mistlib-web", mistai: "mistai", mistvault: "mistvault", mistsign: "mistsign", "mistlib-mcp": "mistlib-mcp" };

const entries = Object.entries(LIBRARIES).flatMap(([name, library]) => {
  const { exports } = JSON.parse(read(`node_modules/@tik-choco/${library}/package.json`)) as Manifest;
  return Object.keys(exports!).map(key => ({ theirs: `@tik-choco/${library}${key.slice(1)}`, ours: `./${name}${key.slice(1)}` }));
});
entries.push({ theirs: "@tik-choco/mistlib", ours: "./mistlib/engine" });

// Placeholders in the library. Forward them, and drop them here, once they export something.
const EMPTY = ["./mistsign/preact", "./mistsign/ui.css", "./mistsign/elements", "./mistsign/transport"];

describe("bundled libraries", () => {
  it("pins every bundled library exactly as a regular dependency", () => {
    const names = ["mistlib", ...Object.values(LIBRARIES)].map(name => `@tik-choco/${name}`);
    expect(Object.keys(pkg.dependencies).sort()).toEqual(names.sort());
    for (const name of names) expect(pkg.dependencies[name], name).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?$/);
  });

  it.each(entries.filter(({ ours }) => EMPTY.includes(ours)))("leaves out the empty $theirs", async ({ theirs, ours }) => {
    expect(Object.keys(pkg.exports!)).not.toContain(ours);
    if (ours.endsWith(".css")) {
      const { exports } = JSON.parse(read("node_modules/@tik-choco/mistsign/package.json")) as Manifest;
      expect(read(`node_modules/@tik-choco/mistsign/${exports!["./ui.css"]}`).trim()).toBe("");
    } else expect(Object.keys(await import(/* @vite-ignore */ theirs))).toEqual([]);
  });

  it.each(entries.filter(({ ours }) => !EMPTY.includes(ours)))("exports $theirs as $ours", async ({ theirs, ours }) => {
    expect(Object.keys(pkg.exports!)).toContain(ours);
    const self = `@tik-choco/mistseed${ours.slice(1)}`;
    if (ours.endsWith(".css")) {
      const [name, file] = ours.slice(2).split("/");
      const { exports } = JSON.parse(read(`node_modules/@tik-choco/${name}/package.json`)) as Manifest;
      expect(read(`dist/${name}/${file}`)).toBe(read(`node_modules/@tik-choco/${name}/${exports![`./${file}`]}`));
      return;
    }
    const [original, forwarded] = await Promise.all([import(/* @vite-ignore */ theirs), import(/* @vite-ignore */ self)]);
    expect(Object.keys(original).length).toBeGreaterThan(0);
    // Same bindings, not copies: classes and shared state stay identical whichever path loads them.
    for (const key of Object.keys(original)) expect(forwarded[key], `${self} ${key}`).toBe(original[key]);
  });

  it("keeps the shared-node adapter on ./mistai", async () => {
    const mistai = await import("../mistai.js");
    expect(mistai.createSharedMistaiNode("id")).toMatchObject({ init: expect.any(Function), requireNodeId: expect.any(Function) });
    expect(mistai.Network).toEqual(expect.any(Function));
  });
});
