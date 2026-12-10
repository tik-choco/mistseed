import { describe, expect, it } from "vitest";
import ts from "typescript";

// Keeps the agent-facing docs (llms.txt, the skill, AGENTS.md) and the READMEs in step with package.json,
// so a version bump or a new export cannot ship with stale install lines or a missing entry point.
// (ts.sys instead of node:fs: this repo has no @types/node.)
const read = (path: string) => {
  const text = ts.sys.readFile(ts.sys.resolvePath(path), "utf8");
  if (text === undefined) throw new Error(`Missing ${path}`);
  return text;
};
const exists = (path: string) => ts.sys.fileExists(ts.sys.resolvePath(path)) || ts.sys.directoryExists(ts.sys.resolvePath(path));

const rawPackage = read("package.json");
const pkg = JSON.parse(rawPackage) as {
  name: string; version: string; files: string[]; exports: Record<string, unknown>; peerDependencies: Record<string, string>;
};
const SKILL = "skills/mistseed/SKILL.md";
const READMES = ["README.md", "README.ja.md", "README.zh.md"];
const PINNED = ["llms.txt", SKILL, ...READMES];
const LINKED = ["llms.txt", SKILL, "AGENTS.md", ...READMES];
const REPO_BLOB = "https://github.com/tik-choco/mistseed/blob/main/";

type Version = { core: number[]; pre: (number | string)[] };
function parseVersion(text: string): Version {
  const [core, pre] = text.split("-", 2) as [string, string | undefined];
  return {
    core: core.split(".").map(Number),
    pre: pre === undefined ? [] : pre.split(".").map(part => (/^\d+$/.test(part) ? Number(part) : part)),
  };
}
function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
// Only the ">=A <B" form used in package.json.
function satisfies(version: string, range: string): boolean {
  const match = /^>=(\S+) <(\S+)$/.exec(range.trim());
  if (!match) throw new Error(`Unsupported range ${range}`);
  return compareVersions(version, match[1]!) >= 0 && compareVersions(version, match[2]!) < 0;
}

// GitHub's heading anchors: lower-case, drop punctuation other than "-" and "_", spaces become "-".
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const anchors = (markdown: string) => new Set([...markdown.matchAll(/^#{1,6}\s+(.+)$/gm)].map(m => slug(m[1]!)));
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "");
function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part !== "." && part !== "") out.push(part);
  }
  return out.join("/");
}

describe("agent docs", () => {
  it("declares each export once and lists it for agents and in the README", () => {
    const keys = [...rawPackage.matchAll(/^ {4}"(\.[^"]*)": \{/gm)].map(m => m[1]);
    expect(keys).toEqual(Object.keys(pkg.exports));
    const llms = read("llms.txt"), readme = read("README.md");
    for (const key of Object.keys(pkg.exports)) {
      const label = key === "." ? pkg.name : key;
      expect(llms, `llms.txt lists ${label}`).toContain(`\`${label}\``);
      expect(readme, `README.md documents ${label}`).toContain(`\`${label}\``);
    }
  });

  it("ships llms.txt and the skills in the package", () => {
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "llms.txt", "skills"]));
  });

  it("pins the current mistseed version and a mistlib-web the peer range accepts", () => {
    const range = pkg.peerDependencies["@tik-choco/mistlib-web"]!;
    const webVersions = new Set<string>();
    for (const path of PINNED) {
      const text = read(path);
      const seeds = [...text.matchAll(/@tik-choco\/mistseed@([0-9][\w.-]*[0-9a-z])/g)].map(m => m[1]);
      expect(seeds.length, `${path} has a pinned mistseed install`).toBeGreaterThan(0);
      for (const version of seeds) expect(version, `${path} pins mistseed`).toBe(pkg.version);
      for (const m of text.matchAll(/@tik-choco\/mistlib-web@([0-9][\w.-]*[0-9a-z])/g)) webVersions.add(m[1]!);
      expect(text, `${path} pins exactly`).not.toMatch(/npm install (?!--save-exact)[^\n]*@tik-choco\/mistseed/);
    }
    expect(webVersions.size, "one recommended mistlib-web version").toBe(1);
    const [web] = [...webVersions];
    expect(satisfies(web!, range), `${web} satisfies ${range}`).toBe(true);
    expect(read(SKILL)).toContain(`mistseed ${pkg.version}`);
  });

  it("has valid skill front matter", () => {
    const match = /^---\n([\s\S]*?)\n---\n/.exec(read(SKILL));
    expect(match).not.toBeNull();
    const fields = Object.fromEntries(match![1]!.split("\n").map(line => {
      const i = line.indexOf(":");
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }));
    expect(fields.name).toBe("mistseed");
    expect(fields.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fields.description!.length).toBeGreaterThan(0);
    expect(fields.description!.length).toBeLessThanOrEqual(1024);
  });

  it("links only to files and headings that exist", () => {
    for (const path of LINKED) {
      for (const m of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
        let target = m[1]!, base = dirOf(path);
        if (target.startsWith(REPO_BLOB)) { target = target.slice(REPO_BLOB.length); base = ""; }
        else if (/^[a-z]+:/i.test(target)) continue;
        const [file, anchor] = target.split("#", 2) as [string, string | undefined];
        const resolved = file ? normalizePath(base + file) : path;
        expect(exists(resolved), `${path} links to ${target}`).toBe(true);
        if (anchor) expect(anchors(read(resolved)).has(anchor), `${path} links to ${target}`).toBe(true);
      }
    }
  });
});
