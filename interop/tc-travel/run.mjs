// Applies move.patch to a fresh clone of tc-travel and checks it against the commit it was made for:
//   node interop/tc-travel/run.mjs      about a minute and a half; writes results.json, exit code 0 when everything passes
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "./browser.mjs";

const COMMIT = "5ca6718104137baf26bcbc7dbcb4d56ad385c0c8", REPOSITORY = "https://github.com/tik-choco/tc-travel.git";
const PACKAGES = ["mistlib", "mistlib-web", "mistai", "mistseed"].map(name => `@tik-choco/${name}`);
const here = name => fileURLToPath(new URL(name, import.meta.url));
const sha256 = async name => createHash("sha256").update(await readFile(here(name))).digest("hex");
const work = await mkdtemp(join(tmpdir(), "tc-travel-")), old = join(work, "old"), moved = join(work, "new"), commands = [];

async function run(cwd, command, ...args) {
  const child = spawn(command, args, { cwd, env: { ...process.env, CI: "1", NO_COLOR: "1", TMPDIR: work }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
  const tests = /Tests\s+(.*)/.exec(output)?.[1];
  commands.push({ build: cwd === old ? "old" : cwd === moved ? "new" : "", command: [command, ...args].join(" ").replaceAll(work, "<work>").replaceAll(here("."), ""), code, ...tests && { tests } });
  if (code) throw new Error(`${command} ${args.join(" ")} ended with ${code}\n${output.slice(-3000)}`);
  return output.trim();
}

try {
  const head = (await run(work, "git", "ls-remote", REPOSITORY, "refs/heads/develop")).split("\t")[0];
  await run(work, "git", "clone", "--quiet", "--branch", "develop", REPOSITORY, old);
  await run(old, "git", "checkout", "--quiet", "--detach", COMMIT);
  await run(work, "git", "clone", "--quiet", old, moved);
  await run(moved, "git", "apply", here("move.patch"));
  await Promise.all([old, moved].map(async cwd => {
    await run(cwd, "npm", "ci", "--strict-peer-deps", "--no-audit", "--no-fund");
    await run(cwd, "npx", "tsc", "-b");
    await Promise.all([run(cwd, "npm", "test"), run(cwd, "npm", "run", "build")]);
  }));
  const copies = JSON.parse(await readFile(join(moved, "package-lock.json"), "utf8")).packages;
  const paths = name => Object.keys(copies).filter(path => path.endsWith(`node_modules/${name}`));
  const single = PACKAGES.every(name => paths(name).length === 1);
  const versions = Object.fromEntries(PACKAGES.map(name => [name, copies[`node_modules/${name}`].version]));
  const { integrity } = copies["node_modules/@tik-choco/mistseed"];
  const published = await run(work, "npm", "view", `@tik-choco/mistseed@${versions["@tik-choco/mistseed"]}`, "dist.integrity") === integrity;
  const checks = await Promise.all([["old-old"], ["new-old"], ["old-new"], ["new-new"], ["new-new", false]].map(([pair, sharedId]) => check({ old, new: moved }, pair, sharedId)));
  const ok = single && published && checks.every(result => result.ok);
  await writeFile(here("results.json"), `${JSON.stringify({
    ok, commit: COMMIT, developHead: head, checkedAt: new Date().toISOString(), node: process.version,
    sha256: { "move.patch": await sha256("move.patch"), "browser.mjs": await sha256("browser.mjs"), "run.mjs": await sha256("run.mjs") },
    versions, oneCopyOfEachLibrary: single, sameMistseedAsOnNpm: published, commands,
    checks: checks.map(({ errors, error, ...result }) => ({ ...result, ...error && { error: error.split("\n")[0] } })),
  }, null, 2)}\n`);
  if (head !== COMMIT) console.log(`note: tc-travel's develop is now at ${head}`);
  console.log(ok ? "all checks passed" : JSON.stringify({ single, published, checks }, null, 2));
  process.exitCode = ok ? 0 : 1;
} finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }); }
