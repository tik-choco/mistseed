// Applies move.patch to a fresh clone of tc-space and checks it against the commit it was made for:
//   node interop/tc-space/run.mjs      about a minute and a half; writes results.json, exit code 0 when everything passes
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check } from "./browser.mjs";

const COMMIT = "092b696fd82dc7d38ccf8f709ab9c63c582f1e26";
const NPM = ["npx", "--yes", "npm@11"]; // npm 9 refuses a lockfile with these overrides
const here = name => fileURLToPath(new URL(name, import.meta.url));
const sha256 = async name => createHash("sha256").update(await readFile(here(name))).digest("hex");

function measurements(output) {
  const rows = [];
  for (const line of output.split("\n")) {
    const start = line.indexOf("{");
    if (start < 0) continue;
    try { rows.push(JSON.parse(line.slice(start))); } catch { /* Ignore non-JSON logs. */ }
  }
  return rows;
}

async function runCommand({ work, commands }, cwd, command, ...args) {
  const child = spawn(command, args, { cwd, env: { ...process.env, CI: "1", NO_COLOR: "1", TMPDIR: work }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const [code, signal] = await once(child, "close");
  const tests = /Tests\s+(.*)/.exec(output)?.[1];
  const measured = command === "node" ? measurements(output) : [];
  commands.push({
    build: cwd === join(work, "old") ? "old" : cwd === join(work, "new") ? "new" : "",
    command: [command, ...args].join(" ").replaceAll(work, "<work>").replaceAll(here("."), ""),
    code, ...signal && { signal }, ...tests && { tests }, ...measured.length && { measured },
  });
  if (code !== 0 || signal) throw new Error(`${command} ${args.join(" ")} ended with ${signal ?? code}\n${output.slice(-3000)}`);
  return { output, measured };
}

const complete = ({ ok, of }) => ok === of;
/** e2e-room-reach.mjs ends with 0 whatever it measured, so its numbers are judged here. */
function judgeReach(rows, rooms) {
  if (rows.length !== rooms * 2) return false;
  return rows.every(({ failed, later, ...row }) => !failed && later.linked === later.of && later.seen === later.of && later.heard === later.of
    && [row, row.toMover, row.toOthers].filter(Boolean).every(part => ["linked", "seen", "heard"].every(kind => !part[kind] || complete(part[kind]))));
}

// Finish recording sibling commands before writing results and removing their working directories.
async function runAll(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

async function verify(work, run) {
  const old = join(work, "old"), moved = join(work, "new");
  await run(work, "git", "clone", "--quiet", "https://github.com/tik-choco/tc-space.git", old);
  await run(old, "git", "checkout", "--quiet", "--detach", COMMIT);
  await run(work, "git", "clone", "--quiet", old, moved);
  await run(moved, "git", "apply", here("move.patch"));
  await runAll([old, moved].map(async cwd => {
    await run(cwd, ...NPM, "ci", "--strict-peer-deps", "--no-audit", "--no-fund");
    await run(cwd, "npm", "run", "build");
  }));
  const copies = JSON.parse(await readFile(join(moved, "package-lock.json"), "utf8")).packages;
  const single = ["mistlib", "mistlib-web", "mistai", "mistseed"].every(name => Object.keys(copies).filter(path => path.endsWith(`node_modules/@tik-choco/${name}`)).length === 1);
  const dists = { old: join(old, "dist"), new: join(moved, "dist") }, both = ["--build", `old=${dists.old}`, "--build", `new=${dists.new}`];
  const script = (name, ...args) => run(moved, "node", `scripts/${name}.mjs`, ...args);
  const [, , , pairReach, mixedReach, apart, , ...checks] = await runAll([
    run(moved, ...NPM, "ls", "@tik-choco/mistlib", "@tik-choco/mistlib-web"),
    run(moved, "npm", "test"),
    script("e2e-voice-leave", "--check"),
    script("e2e-room-reach", ...both, "--room", "old,new", "--rounds", "1"),
    script("e2e-room-reach", ...both, "--room", "new,old,new", "--rounds", "1"),
    script("e2e-room-reach", ...both, "--apart", "new"),
    script("e2e-realspace"),
    ...["old-old", "new-old", "old-new", "new-new"].map(pair => check(dists, pair)),
  ]);
  const people = apart.measured[0]?.people ?? [];
  const reach = judgeReach(pairReach.measured, 1) && judgeReach(mixedReach.measured, 1);
  const separate = people.map(({ heard }) => heard.join()).join("|") === "P1|P0|" && people[2].voiceBytesReceived === 0 && people[2].voiceBytesSent === 0;
  const ok = single && reach && separate && checks.every(result => result.ok);
  console.log(ok ? "all checks passed" : JSON.stringify({ single, reach, separate, checks }, null, 2));
  return {
    ok,
    oneCopyOfEachLibrary: single, everyoneReachedInMixedRooms: reach, noVoiceAcrossRooms: separate,
    checks: checks.map(({ ok, pair, chromium, steps, relayEvents, refused, error }) => ({ ok, pair, chromium, steps, relayEvents, refused, ...error && { error: error.split("\n")[0] } })),
  };
}

export async function record(work, destination, verifyRun) {
  const commands = [];
  const run = runCommand.bind(null, { work, commands });
  let result = { ok: false };
  try {
    result = await verifyRun(work, run);
    return result.ok;
  } finally {
    const { ok, checks, ...summary } = result;
    await writeFile(destination, `${JSON.stringify({
      ok, commit: COMMIT, checkedAt: new Date().toISOString(), node: process.version,
      sha256: { "move.patch": await sha256("move.patch"), "browser.mjs": await sha256("browser.mjs"), "run.mjs": await sha256("run.mjs") },
      ...summary, commands, checks,
    }, null, 2)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const work = await mkdtemp(join(tmpdir(), "tc-space-"));
  try {
    process.exitCode = await record(work, here("results.json"), verify) ? 0 : 1;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}
