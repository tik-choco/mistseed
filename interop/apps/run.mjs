// Checks every app in apps.mjs from a fresh clone of its fixed commit and records the evidence:
//   npm ci && npm run build && node interop/apps/run.mjs [--only name,name] [--out directory]
// Then `node interop/apps/table.mjs` writes the table in docs/app-checks.md.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { chromium } from "playwright-core";
import { APPS } from "./apps.mjs";

const here = fileURLToPath(new URL(".", import.meta.url)), root = join(here, "../..");
const { values } = parseArgs({ options: { only: { type: "string" }, out: { type: "string", default: join(here, "results") } } });
const { out } = values, only = values.only?.split(",");
for (const name of only ?? []) if (!APPS.some(app => app.name === name)) throw new Error(`${name} is not in apps.mjs`);
const apps = APPS.filter(({ name }) => !only || only.includes(name));

/** Lines of each log that are kept, enough for the summary of every test runner used here. */
const TAIL = 40;
const ENGINE = ["@tik-choco/mistseed", "@tik-choco/mistlib", "@tik-choco/mistlib-web"];
const sha256 = data => createHash("sha256").update(data).digest("hex");
const work = await mkdtemp(join(tmpdir(), "apps-"));
const clean = text => stripVTControlCharacters(text).replaceAll(work, "<work>").replaceAll(root.replace(/\/$/, ""), "<mistseed>")
  .replaceAll(homedir(), "~").replace(/[ \t]+$/gm, "");

function capture(command, args, cwd, env) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { output += text; });
    child.on("error", error => resolve({ exitCode: 127, output: String(error) }));
    child.on("close", exitCode => resolve({ exitCode: exitCode ?? 1, output }));
  });
}
const limit = count => {
  const waiting = [];
  return async run => {
    if (count === 0) await new Promise(resolve => waiting.push(resolve)); else count--;
    try { return await run(); } finally { const next = waiting.shift(); if (next) next(); else count++; }
  };
};
// A pair of browsers takes up to 1.3 GB, and tests with short limits fail on a crowded machine.
const heavy = limit(4), browsers = limit(2);

/** The tests that ran, from the summaries of vitest and node --test. */
function counts(output) {
  const sum = pattern => [...output.matchAll(pattern)].reduce((total, [, count]) => total + Number(count), 0);
  const vitest = [...output.matchAll(/^ +Tests +(.*)$/gm)].map(([, line]) => line).join("\n");
  const node = name => sum(new RegExp(`^(?:#|ℹ) ${name} (\\d+)$`, "gm"));
  return { passed: count(vitest, "passed") + node("pass"), failed: count(vitest, "failed") + node("fail"),
    skipped: count(vitest, "skipped") + node("skipped") + node("todo") };
}
const count = (text, word) => [...text.matchAll(new RegExp(`(\\d+) ${word}`, "g"))].reduce((total, [, number]) => total + Number(number), 0);

async function copies(folder) {
  const found = [];
  for (const entry of await readdir(join(folder, "node_modules"), { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name), name = ENGINE.find(name => path.endsWith(join("node_modules", name)));
    if (name) found.push({ name, version: JSON.parse(await readFile(join(path, "package.json"), "utf8")).version, path: relative(folder, path) });
  }
  return found.sort((a, b) => a.path < b.path ? -1 : 1);
}
function roomCommand({ name, room, base }, checkout) {
  if (Array.isArray(room)) return room;
  if (room === "meeting") return ["node", join(root, "interop/tc-meeting/run.mjs"), "--out", join(work, `${name}-room`)];
  const command = ["node", join(here, "room.mjs"), room, checkout, ...base ? [base] : []];
  // Sockets of the full Chromium and of the livetail CLI need a short path. This gives them a private /tmp.
  const wrap = ["jukebox", "livetail"].includes(room) && tmpdir().length > 40;
  return wrap ? ["bwrap", "--dev-bind", "/", "/", "--tmpfs", "/tmp", "--setenv", "TMPDIR", "/tmp", ...command] : command;
}
const headlessShell = chromium.executablePath().replace("chromium-", "chromium_headless_shell-").replace(/chrome-linux64\/chrome$/, "chrome-headless-shell-linux64/chrome-headless-shell");

async function check(app) {
  const checkout = join(work, app.name), folder = join(checkout, app.workspace ?? ""), commands = [], tails = [], started = new Date();
  const env = app.browserEnv && existsSync(headlessShell) ? { [app.browserEnv]: process.env[app.browserEnv] ?? headlessShell } : undefined;
  const record = async (step, [command, ...args], cwd = checkout) => {
    const startedAt = new Date(), { exitCode, output } = await capture(command, args, cwd, env);
    const line = clean([command, ...args].join(" ")), text = clean(output).trimEnd();
    commands.push({ step, command: line, exitCode, startedAt: startedAt.toISOString(), ms: Date.now() - startedAt, lines: text.split("\n").length, sha256: sha256(text) });
    tails.push(`$ ${line}\n${text.split("\n").slice(-TAIL).join("\n")}\n[exit code ${exitCode}]\n`);
    console.log(`${exitCode === 0 ? "PASS" : "FAIL"} ${app.name}: ${step} (${Math.round((Date.now() - startedAt) / 1000)} s)`);
    return { ok: exitCode === 0, text };
  };
  const result = { ok: false, name: app.name, repository: app.repository, public: !app.private, commit: app.commit, startedAt: started.toISOString(),
    conditions: { tests: { ok: false }, build: { ok: false }, room: { ok: false } } };
  const { tests, build, room } = result.conditions;
  try {
    const installed = await heavy(async () => {
      if (!(await record("clone", ["git", "clone", "--quiet", "--no-checkout", app.repository, checkout], work)).ok) throw new Error("the clone failed");
      if (!(await record("checkout", ["git", "-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", app.commit])).ok) throw new Error("the commit cannot be checked out");
      const head = (await record("commit", ["git", "rev-parse", "HEAD"])).text;
      if (head !== app.commit) throw new Error(`checked out ${head}`);
      result.commitDate = (await capture("git", ["log", "-1", "--format=%cI"], checkout)).output.trim();
      result.dependency = JSON.parse(await readFile(join(folder, "package.json"), "utf8")).dependencies?.["@tik-choco/mistseed"];
      if (!result.dependency) throw new Error("the app does not depend on mistseed at this commit");
      if (!(await record("install", ["npm", "ci"])).ok) throw new Error("npm ci failed");
      result.installed = await copies(folder);
      const tested = await record("tests", ["npm", "test"]);
      Object.assign(tests, { ok: tested.ok, ...counts(tested.text) });
      // A runner that found nothing to run can end with 0.
      if (tests.passed === 0 || tests.failed > 0) tests.ok = false;
      build.ok = (await record("build", ["npm", "run", "build"])).ok;
      const { text } = await record("status", ["git", "status", "--porcelain"]);
      result.changedByCommands = app.private ? text.split("\n").filter(Boolean).length : text.split("\n").filter(Boolean);
      return true;
    });
    if (!installed || !build.ok) room.error = "not run: there is no build";
    else await browsers(async () => {
      const { ok, text } = await record("room", roomCommand(app, checkout));
      room.ok = ok;
      // `node --test` ends with 0 as well when no test has the name that was asked for.
      if (app.roomTests) {
        room.tests = counts(text);
        if (room.tests.passed !== app.roomTests || room.tests.failed || room.tests.skipped) room.ok = false;
      }
      room.check = Array.isArray(app.room) ? "the app's own" : app.room === "meeting" ? "interop/tc-meeting" : `interop/apps/rooms.mjs: ${app.room}`;
      if (typeof app.room === "string" && app.room !== "meeting") {
        const { console: lines, refused, ...details } = JSON.parse(text.slice(text.indexOf("{")));
        Object.assign(room, details, !app.private && { refused }, !ok && !app.private && { console: lines });
      }
    });
  } catch (error) { result.error = clean(String(error?.message ?? error)); }
  result.ok = tests.ok && build.ok && room.ok;
  result.finishedAt = new Date().toISOString();
  result.commands = commands;
  await writeFile(join(out, `${app.name}.json`), `${JSON.stringify({ ...result, environment }, null, 2)}\n`);
  if (!app.private) await writeFile(join(out, "logs", `${app.name}.log`), `${tails.join("\n")}`);
  await rm(checkout, { recursive: true, force: true, maxRetries: 5 });
  return result;
}

await mkdir(join(out, "logs"), { recursive: true });
// A run that stops early must not leave the files of an earlier run behind as if they were its own.
for (const { name } of apps) for (const file of [`${name}.json`, `logs/${name}.log`]) await rm(join(out, file), { force: true });
const git = async (...args) => (await capture("git", args, here)).output.trim();
const environment = {
  node: process.version, npm: (await capture("npm", ["--version"], here)).output.trim(), platform: `${process.platform} ${process.arch}`,
  playwrightCore: JSON.parse(await readFile(join(root, "node_modules/playwright-core/package.json"), "utf8")).version,
  mistseedCommit: await git("rev-parse", "HEAD"), mistseedSourceChanges: await git("status", "--porcelain", "--", "../../src", "../../package-lock.json"), scripts: {},
};
for (const file of (await readdir(here, { recursive: true })).filter(file => /\.(mjs|js|html)$/.test(file) && !file.startsWith("results")).sort()) {
  environment.scripts[file] = sha256(await readFile(join(here, file)));
}
let results;
try { results = await Promise.all(apps.map(check)); } finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }); }
for (const { name, ok, conditions, error } of results) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `: ${error ?? Object.entries(conditions).filter(([, { ok }]) => !ok).map(([name, { error }]) => `${name}${error ? ` (${error})` : ""}`).join(", ")}`}`);
}
console.log(`\n${results.filter(({ ok }) => ok).length} of ${results.length} apps passed all three conditions.`);
process.exitCode = results.every(({ ok }) => ok) ? 0 : 1;
