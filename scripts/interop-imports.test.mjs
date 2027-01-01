import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPS } from "../interop/apps/apps.mjs";
import { importSites, loadedModules, recordedImports } from "../interop/apps/import-sites.mjs";

const scan = files => importSites(new Set(Object.keys(files)), path => files[path]);
const page = '<!-- <script src="/old.ts"></script> --><script async src="https://example.com/a.js"></script><script type="module" src="/src/main.ts"></script>';

describe("loadedModules", () => {
  it.each([
    ['import "m"', 1], ['import a from "m"', 1], ['import { type A, b } from "m"', 1], ['import a, { type B } from "m"', 1], ['import * as a from "m"', 1],
    ['export * from "m"', 1], ['export { a } from "m"', 1], ['const a = import("m")', 1], ['new Worker(new URL("m", import.meta.url))', 1],
    ['import type { A } from "m"', 0], ['import { type A, type B } from "m"', 0], ['export type { A } from "m"', 0], ['export { type A } from "m"', 0],
    ['type A = import("m").A', 0], ['// import "m"', 0], ['const a = `import "m"`', 0], ['vi.mock("m")', 0], ["export const a = 1", 0],
  ])("%s", (text, count) => expect(loadedModules("a.ts", text)).toHaveLength(count));
});

describe("importSites", () => {
  it("counts only the files that the page reaches", () => {
    expect(scan({
      "index.html": page,
      "src/main.ts": 'import "./a.js";\nimport "./style.css";\nimport type { T } from "./types";\nconst later = () => import("./later");',
      "src/a.ts": '// a comment\nimport {\n  ensureNode,\n} from "@tik-choco/mistseed/node";\nexport { toBytes } from "@tik-choco/mistseed";',
      "src/style.css": "", "src/types.ts": 'import "@tik-choco/mistseed/bus";',
      "src/later/index.tsx": 'import "../main"; new Worker(new URL("../w.ts", import.meta.url));',
      "src/w.ts": 'import "@tik-choco/mistseed/node"; import "@tik-choco/mistseed-other";',
      "src/a.test.ts": 'import "./a"; import "@tik-choco/mistseed/testing";', "old.ts": 'import "@tik-choco/mistseed/peer";',
    })).toEqual({
      sites: [{ path: "src/a.ts", line: 2, entry: "mistseed/node" }, { path: "src/a.ts", line: 5, entry: "mistseed" }, { path: "src/w.ts", line: 1, entry: "mistseed/node" }],
      unresolved: [], entries: ["mistseed", "mistseed/node"], files: 2,
    });
  });

  it("reports what it cannot follow", () => {
    expect(scan({ "index.html": page, "src/main.ts": 'import "./gone";\nimport "@/alias";\nimport "preact";' }).unresolved)
      .toEqual([{ path: "src/main.ts", line: 1, specifier: "./gone" }, { path: "src/main.ts", line: 2, specifier: "@/alias" }]);
    expect(() => scan({ "index.html": "<p>none</p>" })).toThrow("no script");
  });
});

it("docs/app-checks.md records every private app, with the same numbers in both tables", () => {
  const text = readFileSync("docs/app-checks.md", "utf8"), records = recordedImports(text);
  expect(records.map(({ name }) => name)).toEqual(APPS.filter(app => app.private).map(({ name }) => name));
  const expected = [...text.matchAll(/^\| (\S+) \| `([0-9a-f]{12})` \| (\d+) \|$/gm)].map(([, name, commit, files]) => ({ name, commit, files: Number(files) }));
  expect(expected).toEqual(records.map(({ name, commit, files }) => ({ name, commit: commit.slice(0, 12), files })));
  for (const { entries } of records) expect(entries.length).toBeGreaterThan(0);
});
