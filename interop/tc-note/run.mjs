// Applies move.patch to a fresh clone of tc-note and checks it against the commit it was made for:
//   node interop/tc-note/run.mjs      about a minute; writes results.json, exit code 0 when everything passes
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "./browser.mjs";

const COMMIT = "afdd67814b8cf89a296d07bb666a2b07e518248b";
const here = name => fileURLToPath(new URL(name, import.meta.url));
const sha256 = async name => createHash("sha256").update(await readFile(here(name))).digest("hex");
const work = await mkdtemp(join(tmpdir(), "tc-note-")), old = join(work, "old"), moved = join(work, "new"), commands = [];

async function run(cwd, command, ...args) {
  const child = spawn(command, args, { cwd, env: { ...process.env, CI: "1", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
  const tests = /Tests\s+(.*)/.exec(output)?.[1];
  commands.push({ build: cwd === old ? "old" : cwd === moved ? "new" : "", command: [command, ...args].join(" ").replaceAll(work, "<work>").replaceAll(here("."), ""), code, ...tests && { tests } });
  if (code) throw new Error(`${command} ${args.join(" ")} ended with ${code}\n${output.slice(-3000)}`);
}

try {
  await run(work, "git", "clone", "--quiet", "https://github.com/tik-choco/tc-note.git", old);
  await run(old, "git", "checkout", "--quiet", "--detach", COMMIT);
  await run(work, "git", "clone", "--quiet", old, moved);
  await run(moved, "git", "apply", here("move.patch"));
  await Promise.all([old, moved].map(async cwd => {
    await run(cwd, "npm", "ci", "--strict-peer-deps", "--no-audit", "--no-fund");
    await run(cwd, "npm", "run", "build");
  }));
  await Promise.all([
    run(moved, "npm", "ls", "@tik-choco/mistlib", "@tik-choco/mistlib-web"),
    run(moved, "npm", "test"),
  ]);
  // The control makes the mistake the move must avoid: note ids from the network id.
  const source = join(moved, "src/lib/dailyNotes.ts"), text = await readFile(source, "utf8");
  const wrong = text.replace(`import { currentDeviceId } from "./deviceId";`, `import { currentNodeId as currentDeviceId } from "./mistNode";`);
  if (wrong === text) throw new Error("the control changes nothing");
  await writeFile(source, wrong);
  await run(moved, "npx", "vite", "build", "--outDir", "dist-control", "--logLevel", "error");

  const dists = { old: join(old, "dist"), new: join(moved, "dist") };
  const [control, ...checks] = await Promise.all([
    check({ ...dists, new: join(moved, "dist-control") }, "new-new"),
    ...["old-old", "new-old", "old-new", "new-new"].map(pair => check(dists, pair)),
  ]);
  const controlFailed = !control.ok && control.steps.length === 1 && /daily-/.test(control.error);
  const ok = controlFailed && checks.every(result => result.ok);
  await writeFile(here("results.json"), `${JSON.stringify({
    ok, commit: COMMIT, checkedAt: new Date().toISOString(), node: process.version,
    sha256: { "move.patch": await sha256("move.patch"), "browser.mjs": await sha256("browser.mjs"), "run.mjs": await sha256("run.mjs") },
    commands, checks: checks.map(({ ok, pair, chromium, steps, relayEvents, refused, error }) => ({ ok, pair, chromium, steps, relayEvents, refused, ...error && { error: error.split("\n")[0] } })),
    control: { failedAsExpected: controlFailed, error: control.error?.split("\n")[0] },
  }, null, 2)}\n`);
  console.log(ok ? "all checks passed" : JSON.stringify({ control: control.error, checks }, null, 2));
  process.exitCode = ok ? 0 : 1;
} finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }); }
