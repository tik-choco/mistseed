// Checks tc-vrsns on mistseed 0.4.3 from a fresh clone of one fixed commit and records the evidence.
//   npm ci && npm run build && node interop/tc-vrsns/run.mjs [--out <directory>]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { checkBrowsers } from "./browser.mjs";

const REPOSITORY = "https://github.com/tik-choco/tc-vrsns.git";
const COMMIT = "270aa8afc7c1686db70ba27b22ea47fa778ac105"; // develop
const ENGINE = ["@tik-choco/mistseed", "@tik-choco/mistlib", "@tik-choco/mistlib-web"];

// Every file this script writes below --out. Nothing else there is touched.
const STEPS = ["1-clone", "2-checkout", "3-commit", "4-npm-ci", "5-npm-ls", "6-test", "7-build", "8-status"];
const OUTPUTS = ["results.json", "logs/browser.log", ...STEPS.map(name => `logs/${name}.log`)];

const here = fileURLToPath(new URL(".", import.meta.url));
const { values } = parseArgs({ options: { out: { type: "string", default: join(here, "results") } } });
const out = values.out;
await mkdir(join(out, "logs"), { recursive: true });
// A run that stops early must not leave the files of an earlier run behind as if they were its own.
for (const file of OUTPUTS) await rm(join(out, file), { force: true });
const work = await mkdtemp(join(tmpdir(), "tc-vrsns-check-"));
const checkout = join(work, "tc-vrsns"), app = join(checkout, "vrsns");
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
async function record(name, command, args, cwd = checkout) {
  if (!STEPS.includes(name)) throw new Error(`${name} is missing in STEPS`);
  const startedAt = new Date();
  const { exitCode, output } = await capture(command, args, cwd);
  const line = clean([command, ...args].join(" ")), log = `logs/${name}.log`;
  const text = `$ ${line}\n${clean(output).trimEnd()}\n[exit code ${exitCode}]\n`;
  await writeFile(join(out, log), text);
  commands.push({ command: line, exitCode, startedAt: startedAt.toISOString(), ms: Date.now() - startedAt, log, sha256: sha256(text) });
  console.log(`${exitCode === 0 ? "PASS" : "FAIL"} ${line}`);
  if (exitCode !== 0) throw new Error(`${line} failed; see ${log}`);
  return output;
}
/** Every installed copy, wherever npm put it. */
async function copies(root) {
  const found = [];
  for (const entry of await readdir(join(root, "node_modules"), { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name), name = ENGINE.find(name => path.endsWith(join("node_modules", name)));
    if (name) found.push({ name, version: JSON.parse(await readFile(join(path, "package.json"), "utf8")).version, path: relative(root, path) });
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}
/** A list, not `name: hash`: secret scanners take the hash of `.htaccess` for an access key. */
async function files(root) {
  const result = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) { const path = join(entry.parentPath, entry.name); result.push({ sha256: sha256(await readFile(path)), file: relative(root, path) }); }
  }
  return result.sort((a, b) => a.file < b.file ? -1 : 1);
}

const result = { ok: false, repository: REPOSITORY, commit: COMMIT };
try {
  await record("1-clone", "git", ["clone", "--no-checkout", REPOSITORY, checkout], work);
  await record("2-checkout", "git", ["-c", "advice.detachedHead=false", "checkout", "--detach", COMMIT]);
  const head = (await record("3-commit", "git", ["rev-parse", "HEAD"])).trim();
  if (head !== COMMIT) throw new Error(`checked out ${head}`);
  await record("4-npm-ci", "npm", ["ci"]); // its postinstall runs npm ci in vrsns/
  await record("5-npm-ls", "npm", ["ls", ...ENGINE], app);
  await record("6-test", "npm", ["test"]);
  await record("7-build", "npm", ["run", "build"]);
  const status = await record("8-status", "git", ["status", "--porcelain"]);
  if (status.trim()) throw new Error("the checkout was changed by the build");
  result.engine = await copies(app);
  if (ENGINE.some(name => result.engine.filter(copy => copy.name === name).length !== 1)) throw new Error(`not one copy each: ${JSON.stringify(result.engine)}`);
  result.dist = await files(join(app, "dist"));
  const lines = [], log = line => { console.log(line); lines.push(line); };
  result.browser = await checkBrowsers({ dist: join(app, "dist"), work, log }).finally(() =>
    writeFile(join(out, "logs/browser.log"), `${clean(lines.join("\n")).trim()}\n`));
  result.ok = result.browser.ok;
} catch (error) {
  result.error = clean(String(error));
  console.error(result.error);
} finally {
  const git = async (...args) => (await capture("git", args, here)).output.trim();
  const scripts = {};
  for (const name of ["run.mjs", "browser.mjs"]) scripts[name] = sha256(await readFile(join(here, name)));
  const environment = {
    node: process.version, npm: (await capture("npm", ["--version"], here)).output.trim(), platform: `${process.platform} ${process.arch}`,
    mistseedCommit: await git("rev-parse", "HEAD"), mistseedSourceChanges: await git("status", "--porcelain", "--", "../../src", "../../package-lock.json"),
    playwrightCore: JSON.parse(await readFile(new URL("../../node_modules/playwright-core/package.json", import.meta.url), "utf8")).version, scripts,
  };
  const { ok, ...rest } = result;
  await writeFile(join(out, "results.json"), `${JSON.stringify({ ok, startedAt: started.toISOString(), finishedAt: new Date().toISOString(), environment, commands, ...rest }, null, 2)}\n`);
  await rm(work, { recursive: true, force: true });
}
const seen = result.browser?.defects.filter(({ reproduced }) => reproduced).length ?? 0;
console.log(result.ok ? `\nAll scenarios passed. Known defects seen again: ${seen}.` : "\nThe check failed.");
process.exitCode = result.ok ? 0 : 1;
