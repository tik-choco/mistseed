// Applies move.patch to a fresh clone of tc-space and checks it against the commit it was made for:
//   node interop/tc-space/run.mjs      about a minute and a half; writes results.json, exit code 0 when everything passes
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "./browser.mjs";

const COMMIT = "092b696fd82dc7d38ccf8f709ab9c63c582f1e26";
const NPM = ["npx", "--yes", "npm@11"]; // npm 9 refuses a lockfile with these overrides
const here = name => fileURLToPath(new URL(name, import.meta.url));
const sha256 = async name => createHash("sha256").update(await readFile(here(name))).digest("hex");
const work = await mkdtemp(join(tmpdir(), "tc-space-")), old = join(work, "old"), moved = join(work, "new"), commands = [];

async function run(cwd, command, ...args) {
  const child = spawn(command, args, { cwd, env: { ...process.env, CI: "1", NO_COLOR: "1", TMPDIR: work }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
  const tests = /Tests\s+(.*)/.exec(output)?.[1];
  // The app's own browser checks print one JSON object per measurement.
  const measured = command === "node" ? output.split("\n").flatMap(line => { try { return [JSON.parse(line.slice(line.indexOf("{")))]; } catch { return []; } }) : [];
  commands.push({ build: cwd === old ? "old" : cwd === moved ? "new" : "", command: [command, ...args].join(" ").replaceAll(work, "<work>").replaceAll(here("."), ""), code, ...tests && { tests }, ...measured.length && { measured } });
  if (code) throw new Error(`${command} ${args.join(" ")} ended with ${code}\n${output.slice(-3000)}`);
  return { output, measured };
}
const complete = ({ ok, of }) => ok === of;
/** e2e-room-reach.mjs ends with 0 whatever it measured, so its numbers are judged here. */
function judgeReach(rows, rooms) {
  if (rows.length !== rooms * 2) return false;
  return rows.every(({ failed, later, ...row }) => !failed && later.linked === later.of && later.seen === later.of && later.heard === later.of
    && [row, row.toMover, row.toOthers].filter(Boolean).every(part => ["linked", "seen", "heard"].every(kind => !part[kind] || complete(part[kind]))));
}

try {
  await run(work, "git", "clone", "--quiet", "https://github.com/tik-choco/tc-space.git", old);
  await run(old, "git", "checkout", "--quiet", "--detach", COMMIT);
  await run(work, "git", "clone", "--quiet", old, moved);
  await run(moved, "git", "apply", here("move.patch"));
  await Promise.all([old, moved].map(async cwd => {
    await run(cwd, ...NPM, "ci", "--strict-peer-deps", "--no-audit", "--no-fund");
    await run(cwd, "npm", "run", "build");
  }));
  const copies = JSON.parse(await readFile(join(moved, "package-lock.json"), "utf8")).packages;
  const single = ["mistlib", "mistlib-web", "mistai", "mistseed"].every(name => Object.keys(copies).filter(path => path.endsWith(`node_modules/@tik-choco/${name}`)).length === 1);
  const dists = { old: join(old, "dist"), new: join(moved, "dist") }, both = ["--build", `old=${dists.old}`, "--build", `new=${dists.new}`];
  const script = (name, ...args) => run(moved, "node", `scripts/${name}.mjs`, ...args);
  const [, , , pairReach, mixedReach, apart, , ...checks] = await Promise.all([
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
  await writeFile(here("results.json"), `${JSON.stringify({
    ok, commit: COMMIT, checkedAt: new Date().toISOString(), node: process.version,
    sha256: { "move.patch": await sha256("move.patch"), "browser.mjs": await sha256("browser.mjs"), "run.mjs": await sha256("run.mjs") },
    oneCopyOfEachLibrary: single, everyoneReachedInMixedRooms: reach, noVoiceAcrossRooms: separate, commands,
    checks: checks.map(({ ok, pair, chromium, steps, relayEvents, refused, error }) => ({ ok, pair, chromium, steps, relayEvents, refused, ...error && { error: error.split("\n")[0] } })),
  }, null, 2)}\n`);
  console.log(ok ? "all checks passed" : JSON.stringify({ single, reach, separate, checks }, null, 2));
  process.exitCode = ok ? 0 : 1;
} finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }); }
