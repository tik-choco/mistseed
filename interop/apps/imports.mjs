// Counts the imports of mistseed in the private apps again, at the commits recorded under "Apps in use" in docs/app-checks.md:
//   npm ci && node interop/apps/imports.mjs [--only name,name] [--files]
// Needs read access to the repositories. The names of their files are printed only with --files.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { APPS } from "./apps.mjs";
import { CODE, importSites, recordedImports } from "./import-sites.mjs";

function git(args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args), output = [], errors = [];
    child.stdout.on("data", data => output.push(data));
    child.stderr.on("data", data => errors.push(data));
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(String(Buffer.concat(errors)).trim() || `git ended with ${code}`)));
    child.stdin.on("error", () => {}).end(input);
  });
}

/** The code and the page of one commit, as a map from path to text, and the set of all its paths. Nothing is checked out. */
async function readCommit(directory, repository, commit, folder) {
  const run = (args, input) => git(["--git-dir", directory, ...args], input);
  await git(["init", "--quiet", "--bare", directory]);
  // Only this commit is fetched, by its full hash, so a branch that has moved on makes no difference.
  await run(["fetch", "--quiet", "--depth=1", repository, commit]);
  const blobs = new Map(String(await run(["ls-tree", "-r", "-z", commit])).split("\0").map(line => line.match(/^\d+ blob (\w+)\t([^]*)$/))
    .filter(match => match?.[2].startsWith(folder)).map(([, hash, path]) => [path.slice(folder.length), hash]));
  const wanted = [...blobs].filter(([path]) => path === "index.html" || CODE.test(path)), texts = new Map();
  const data = await run(["cat-file", "--batch"], wanted.map(([, hash]) => `${hash}\n`).join(""));
  let at = 0;
  for (const [path] of wanted) {
    const start = data.indexOf(10, at) + 1, size = Number(data.toString("utf8", at, start).trim().split(" ")[2]);
    texts.set(path, data.toString("utf8", start, start + size));
    at = start + size + 1;
  }
  return { paths: new Set(blobs.keys()), texts };
}

const { values } = parseArgs({ options: { only: { type: "string" }, files: { type: "boolean", default: false } } });
const only = values.only?.split(",");
const records = recordedImports(readFileSync(new URL("../../docs/app-checks.md", import.meta.url), "utf8"));
const expected = APPS.filter(app => app.private).map(({ name }) => name);
for (const name of expected) if (!records.some(record => record.name === name)) throw new Error(`docs/app-checks.md has no readable record of ${name}`);
for (const name of only ?? []) if (!expected.includes(name)) throw new Error(`${name} is not a private app in apps.mjs`);

const work = mkdtempSync(join(tmpdir(), "imports-"));
async function check(record) {
  const { repository, workspace } = APPS.find(({ name }) => name === record.name), folder = workspace ? `${workspace}/` : "";
  const title = `${record.name} ${record.commit}`;
  try {
    const { paths, texts } = await readCommit(join(work, record.name), repository, record.commit, folder);
    const found = importSites(paths, path => texts.get(path) ?? ""), sameEntries = found.entries.join() === record.entries.join();
    const ok = found.files === record.files && sameEntries && !found.unresolved.length;
    const lines = [`${ok ? "PASS" : "FAIL"} ${title}: ${found.files} of ${record.files} files; ${found.entries.join(", ")}`];
    if (!sameEntries) lines.push(`  recorded: ${record.entries.join(", ")}`);
    if (found.unresolved.length) lines.push(`  imports that could not be followed: ${found.unresolved.length}${values.files ? "" : " (--files names them)"}`);
    if (values.files) for (const { path, line, entry, specifier } of [...found.unresolved, ...found.sites]) lines.push(`  ${folder}${path}:${line} ${entry ?? `not followed: ${specifier}`}`);
    return { ok, lines };
  } catch (error) { return { ok: false, lines: [`FAIL ${title}: ${error.message}`] }; }
}

try {
  const results = await Promise.all(records.filter(({ name }) => !only || only.includes(name)).map(check));
  for (const { lines } of results) console.log(lines.join("\n"));
  process.exitCode = results.every(({ ok }) => ok) ? 0 : 1;
} finally { rmSync(work, { recursive: true, force: true }); }
