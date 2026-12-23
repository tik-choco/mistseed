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
  name: string; version: string; files: string[]; exports: Record<string, unknown>; dependencies: Record<string, string>;
};
const SKILL = "skills/mistseed/SKILL.md";
const READMES = ["README.md", "README.ja.md", "README.zh.md"];
const PINNED = ["llms.txt", SKILL, ...READMES];
const LINKED = ["llms.txt", SKILL, "AGENTS.md", ...READMES];
const REPO_BLOB = "https://github.com/tik-choco/mistseed/blob/main/";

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
    const keys = [...rawPackage.matchAll(/^ {4}"(\.[^"]*)": ["{]/gm)].map(m => m[1]);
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

  it("installs only the current mistseed and states the bundled versions", () => {
    for (const path of PINNED) {
      const text = read(path);
      const installs = [...text.matchAll(/npm install [^\n`]*@tik-choco\/[^\n`]*/g)].map(m => m[0].trim());
      expect(installs.length, `${path} has an install line`).toBeGreaterThan(0);
      for (const line of installs) expect(line, path).toBe(`npm install --save-exact ${pkg.name}@${pkg.version}`);
      if (path === SKILL) continue;
      for (const [name, version] of Object.entries(pkg.dependencies)) {
        expect(text, `${path} states ${name} ${version}`).toContain(`${name.replace("@tik-choco/", "")}${path === "llms.txt" ? "" : "`"} ${version}`);
      }
    }
    const skill = read(SKILL);
    expect(skill).toContain(`mistseed ${pkg.version}`);
    expect(skill).toContain(`engine is ${pkg.dependencies["@tik-choco/mistlib"]}`);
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
