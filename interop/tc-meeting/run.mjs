// Checks tc-meeting's move to mistseed 0.4.3 from fresh clones of two fixed commits and records the evidence.
//   npm ci && npm run build && node interop/tc-meeting/run.mjs [--out <directory>]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { checkBrowsers } from "./browser.mjs";

const REPOSITORY = "https://github.com/tik-choco/tc-meeting.git";
const commits = {
  old: "99cf530e242572b6017cff0e54cb2fcf32e93626", // main before the move
  new: "a82d1ded2f553fb36f45123e2f0232b377bf776f", // develop, moved to mistseed 0.4.3
};
const ENGINE = ["@tik-choco/mistlib", "@tik-choco/mistlib-web", "@tik-choco/mistai"];

// Every file this script writes below --out. Nothing else there is touched.
const STEPS = {
  old: ["1-clone", "2-checkout", "3-commit", "4-npm-ci", "6-build", "8-status"],
  new: ["1-clone", "2-checkout", "3-commit", "4-npm-ci", "5-npm-ls", "6-build", "7-test", "8-status"],
};
const OUTPUTS = ["results.json", "logs/browser.log",
  ...Object.entries(STEPS).flatMap(([version, names]) => names.map(name => `logs/${version}-${name}.log`))];

const here = fileURLToPath(new URL(".", import.meta.url));
const { values } = parseArgs({ options: { out: { type: "string", default: join(here, "results") } } });
const out = values.out;
await mkdir(join(out, "logs"), { recursive: true });
// A run that stops early must not leave the files of an earlier run behind as if they were its own.
for (const file of OUTPUTS) await rm(join(out, file), { force: true });
const work = await mkdtemp(join(tmpdir(), "tc-meeting-check-"));
const checkouts = { old: join(work, "old"), new: join(work, "new") };
const sha256 = data => createHash("sha256").update(data).digest("hex");
const clean = text => stripVTControlCharacters(text).replaceAll(work, "<work>").replaceAll(homedir(), "~").replace(/[ \t]+$/gm, "");
const started = new Date();
const commands = [];

function capture(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { output += text; });
    child.on("error", reject);
    child.on("close", exitCode => resolve({ exitCode, output }));
  });
}
async function record(version, name, command, args, cwd = checkouts[version]) {
  if (!STEPS[version].includes(name)) throw new Error(`${version}-${name} is missing in STEPS`);
  const startedAt = new Date();
  const { exitCode, output } = await capture(command, args, cwd);
  const line = clean([command, ...args].join(" ")), log = `logs/${version}-${name}.log`;
  const text = `$ ${line}\n${clean(output).trimEnd()}\n[exit code ${exitCode}]\n`;
  await writeFile(join(out, log), text);
  commands.push({ version, command: line, exitCode, startedAt: startedAt.toISOString(), ms: Date.now() - startedAt, log, sha256: sha256(text) });
  console.log(`${exitCode === 0 ? "PASS" : "FAIL"} ${version}: ${line}`);
  if (exitCode !== 0) throw new Error(`${line} failed for ${version}; see ${log}`);
  return output;
}
/** Every installed copy, wherever npm put it: `name version path`. */
async function copies(root) {
  const found = [];
  for (const entry of await readdir(join(root, "node_modules"), { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name), name = ENGINE.find(name => path.endsWith(join("node_modules", name)));
    if (name) found.push({ name, version: JSON.parse(await readFile(join(path, "package.json"), "utf8")).version, path: relative(root, path) });
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}
async function files(root) {
  const result = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) { const path = join(entry.parentPath, entry.name); result[relative(root, path)] = sha256(await readFile(path)); }
  }
  return Object.fromEntries(Object.entries(result).sort());
}
async function prepare(version) {
  await record(version, "1-clone", "git", ["clone", "--no-checkout", REPOSITORY, checkouts[version]], work);
  await record(version, "2-checkout", "git", ["-c", "advice.detachedHead=false", "checkout", "--detach", commits[version]]);
  const head = (await record(version, "3-commit", "git", ["rev-parse", "HEAD"])).trim();
  if (head !== commits[version]) throw new Error(`checked out ${head}`);
  await record(version, "4-npm-ci", "npm", ["ci"]);
  // The old commit relied on legacy-peer-deps, so npm ls rejects its peers; its copies are still counted below.
  if (version === "new") await record(version, "5-npm-ls", "npm", ["ls", "@tik-choco/mistseed", ...ENGINE]);
  await record(version, "6-build", "npm", ["run", "build"]);
  if (version === "new") await record(version, "7-test", "npm", ["run", "test"]);
  const status = await record(version, "8-status", "git", ["status", "--porcelain"]);
  if (status.trim()) throw new Error(`${version} was changed by the build`);
  const engine = await copies(checkouts[version]);
  if (ENGINE.some(name => engine.filter(copy => copy.name === name).length !== 1)) throw new Error(`not one copy each: ${JSON.stringify(engine)}`);
  return { commit: head, engine, dist: await files(join(checkouts[version], "dist")) };
}

const result = { ok: false, repository: REPOSITORY };
try {
  // allSettled: the directory must not be removed while the other version still runs.
  const [old, moved] = await Promise.allSettled([prepare("old"), prepare("new")]);
  for (const { reason } of [old, moved]) if (reason) throw reason;
  Object.assign(result, { versions: { old: old.value, new: moved.value } });
  const lines = [], log = line => { console.log(line); lines.push(line); };
  const browser = await checkBrowsers({ checkouts, commits, work, log }).finally(() =>
    writeFile(join(out, "logs/browser.log"), `${clean(lines.join("\n")).trim()}\n`));
  Object.assign(result, { browser, ok: browser.ok });
} catch (error) {
  result.error = clean(String(error));
  console.error(result.error);
} finally {
  const git = async (...args) => (await capture("git", args, here)).output.trim();
  const scripts = {};
  for (const name of ["run.mjs", "browser.mjs", "probe/index.html", "probe/probe.js"]) scripts[name] = sha256(await readFile(join(here, name)));
  const environment = {
    node: process.version, npm: (await capture("npm", ["--version"], here)).output.trim(), platform: `${process.platform} ${process.arch}`,
    mistseedCommit: await git("rev-parse", "HEAD"), mistseedSourceChanges: await git("status", "--porcelain", "--", "../../src", "../../package-lock.json"),
    playwrightCore: JSON.parse(await readFile(new URL("../../node_modules/playwright-core/package.json", import.meta.url), "utf8")).version, scripts,
  };
  commands.sort((a, b) => a.log.localeCompare(b.log));
  const { ok, ...rest } = result;
  await writeFile(join(out, "results.json"), `${JSON.stringify({ ok, startedAt: started.toISOString(), finishedAt: new Date().toISOString(), environment, commands, ...rest }, null, 2)}\n`);
  await rm(work, { recursive: true, force: true });
}
console.log(result.ok ? "\nAll checks passed." : "\nThe check failed.");
process.exitCode = result.ok ? 0 : 1;
