// Opens the apps that share the DID in every order on origins with made-up data, and records what happens to that data:
//   npm ci && npm run build && node interop/shared-blocks/run.mjs [--out directory]
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { build, preview } from "vite";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const here = fileURLToPath(new URL(".", import.meta.url)), root = join(here, "../..");
const { values } = parseArgs({ options: { out: { type: "string", default: join(here, "results") } } });
const POINTER = "kv:tc-shared-did-identity-v1";
/** What the apps change when they move the record: the pointer and mistseed's list. */
const MOVED = ["localStorage/tc-shared-did-identity-cid-v1", "localStorage/tc-shared-did-identity-old-cids-v1"];

/** `entry` runs the app's own code that resolves the shared DID. With `patch`, the app needs patches/<app>.patch, which is not in its `develop` yet. */
const APPS = {
  "tc-storage": {
    commit: "7ec8f9e", entry: `import { createSharedIdentityStore } from "APP/src/storage/mistStorage.ts";
      import { reconcileSharedDidIdentity, resolveDidIdentity } from "APP/src/crypto/sharedDidIdentity.ts";
      window.launch = async () => { const store = createSharedIdentityStore(), { did } = await resolveDidIdentity(store); await reconcileSharedDidIdentity(store); return did; };`,
  },
  "tc-vrm-viewer": {
    commit: "fdb922d", entry: `import { getIdentityStore } from "APP/src/profile/identityStorage.ts";
      import { ensureSharedDidIdentity } from "APP/src/profile/didIdentity.ts";
      window.launch = async () => (await ensureSharedDidIdentity({ store: await getIdentityStore("fake-node") })).did;`,
    patch: true,
  },
  "tc-chat": {
    commit: "b3db0b3", entry: `import { resolveSharedIdentity } from "APP/src/lib/identityStorage.ts"; window.launch = async () => (await resolveSharedIdentity()).did;`,
    patch: true,
  },
  "mistseed": {
    commit: "59b703f", entry: `import { ensureSharedDidIdentity, nodeStorageBackend } from "APP/src/identity.ts";
      import { configureNode } from "APP/src/node.ts";
      configureNode({ app: "fake-app" });
      window.launch = async () => (await ensureSharedDidIdentity({ app: "fake-app", backend: await nodeStorageBackend() })).did;`,
    checkedFrom: root,
  },
  "tc-lingo": {
    commit: "47ec1a1", entry: `import { ensureDidIdentity } from "APP/src/lib/did/identity.ts"; window.launch = async () => (await ensureDidIdentity()).did;`,
    patch: true,
  },
  "tc-books": {
    commit: "e51835e", entry: `import { resolveSharedIdentity } from "APP/src/lib/sharedIdentity.ts"; window.launch = async () => (await resolveSharedIdentity()).did;`,
    patch: true,
  },
  "tc-music": {
    commit: "3d1a94c", entry: `import { loadIdentity } from "APP/src/identity.ts";
      import { configureNode } from "APP/node_modules/@tik-choco/mistseed/dist/index.js";
      configureNode({ app: "tc-music" });
      window.launch = async () => (await loadIdentity()).did;`,
    patch: true,
  },
};
/** Whether the record's blocks must go, or everything must stay. "listed": the record is on mistseed's list of blocks to delete. */
const KINDS = { "alone": "deleted", "own-pin": "deleted", "copy": "deleted", "listed": "deleted",
  "file": "kept", "pin": "kept", "indexedDB": "kept", "kv": "kept", "localStorage": "kept", "content": "kept", "listed-pin": "kept" };

const permutations = list => list.length < 2 ? [list] : list.flatMap((first, i) => permutations(list.toSpliced(i, 1)).map(rest => [first, ...rest]));
const names = Object.keys(APPS), core = names.slice(0, 4), others = names.slice(4);
/** Every order of the four apps, and each of the other apps first. */
const ORDERS = [...permutations(core), ...others.map((name, i) => [name, ...others.toSpliced(i, 1), ...core])];

const work = await mkdtemp(join(tmpdir(), "shared-blocks-"));
let server, browser;
const run = (command, args, cwd) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output += data; });
  child.on("error", reject);
  child.on("close", code => code ? reject(new Error(`${command} ${args.join(" ")}: ${code}\n${output.slice(-2000)}`)) : resolve(output.trim()));
});
async function parallel(count, list, work) {
  const queue = [...list.entries()], results = [];
  await Promise.all(Array.from({ length: count }, async () => { for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await work(next[1]); }));
  return results;
}

/** The page of one app, as it is in the folder it was cloned to. */
async function buildPage(name, entry) {
  const folder = join(work, "pages", name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="./main.js"></script>');
  await writeFile(join(folder, "main.js"), entry);
  await build({ configFile: false, root: folder, base: `/${name}/`, logLevel: "error", build: { outDir: join(work, "site", name), target: "es2022", minify: false } });
}

try {
  const commits = {};
  await parallel(4, names, async name => {
    const { commit, entry, patch, checkedFrom } = APPS[name], checkout = join(work, "apps", name);
    await run("git", ["clone", "-q", "--branch", "develop", `https://github.com/tik-choco/${name}.git`, checkout], work);
    await run("git", ["checkout", "-q", commit], checkout);
    commits[name] = await run("git", ["rev-parse", "HEAD"], checkout);
    await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], checkout);
    await buildPage(`${name}-present`, entry.replaceAll("APP", checkout));
    if (patch) await run("git", ["apply", join(here, "patches", `${name}.patch`)], checkout);
    await buildPage(`${name}-fixed`, entry.replaceAll("APP", checkedFrom ?? checkout));
  });
  await buildPage("data", `import ${JSON.stringify(join(here, "page.ts"))};`);
  server = await preview({ configFile: false, root: work, logLevel: "error", build: { outDir: join(work, "site") }, preview: { host: "127.0.0.1", port: 0 } });
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: isolatedArgs(url) });

  const check = async ({ kind, order, variant }) => {
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      await new LocalRelays().isolate(context, url);
      const visit = async (page, ready, work) => {
        const tab = await context.newPage();
        // The apps start a minute later: a copy that was stored a moment ago counts as unfinished.
        if (page !== "data") await tab.addInitScript(() => { const now = Date.now; Date.now = () => now() + 60_000; });
        await tab.goto(`${url}${page}/index.html`);
        await tab.waitForFunction(name => window[name], ready);
        try { return await work(tab); } finally { await tab.close(); }
      };
      const data = work => visit("data", "checkPage", work);
      const { seeded, before } = await data(async tab => ({ seeded: await tab.evaluate(kind => window.checkPage.seed(kind), kind), before: await tab.evaluate(() => window.checkPage.snapshot()) }));
      const problems = [];
      for (const name of order) {
        const did = await visit(`${name}-${variant}`, "launch", tab => tab.evaluate(() => window.launch()));
        if (did !== seeded.did) problems.push(`${name} has another DID`);
      }
      const { after, pointer, file } = await data(async tab => ({ after: await tab.evaluate(() => window.checkPage.snapshot()), pointer: await tab.evaluate(() => window.checkPage.pointer()),
        file: seeded.file && await tab.evaluate(cid => window.checkPage.open(cid), seeded.file) }));
      const record = new Set(seeded.recordBlocks.map(name => `blocks/${name}`));
      if (record.size !== (["alone", "own-pin", "listed"].includes(kind) || KINDS[kind] === "kept" && !seeded.file ? 2 : 3)) problems.push("the data was not stored as expected");
      const lost = Object.keys(before).filter(name => after[name] !== before[name] && !MOVED.includes(name));
      if (pointer !== POINTER) problems.push("the pointer was not moved");
      if (lost.some(name => !record.has(name))) problems.push("unrelated data changed");
      const left = [...record].filter(name => !lost.includes(name));
      if (KINDS[kind] === "kept") { if (left.length < record.size) problems.push("blocks that other data needs were deleted"); }
      else if (left.some(name => name.startsWith("blocks/bafkrei"))) problems.push("the key can still be fetched");
      else if (left.length) problems.push("the key is gone, but a manifest of it is left");
      if (seeded.file && file !== seeded.record) problems.push("the file cannot be opened");
      return { kind, order, variant, problems };
    } catch (error) {
      return { kind, order, variant, problems: [String(error).split("\n")[0]] };
    } finally { await context.close(); }
  };
  const kinds = Object.keys(KINDS), cases = (orders, variant) => orders.flatMap(order => kinds.map(kind => ({ kind, order, variant })));
  const alone = names.map(name => [name]);
  const results = await parallel(12, [...cases(alone, "present"), ...cases(alone, "fixed"), ...cases(ORDERS, "fixed")], check);

  const verdicts = list => Object.fromEntries(kinds.map(kind => [kind, [...new Set(list.filter(result => result.kind === kind).flatMap(result => result.problems))].join("; ") || "pass"]));
  const table = variant => Object.fromEntries(names.map(name => [name, verdicts(results.filter(({ order, ...result }) => result.variant === variant && order.length === 1 && order[0] === name))]));
  const present = table("present"), fixed = table("fixed"), ordered = results.filter(({ order }) => order.length > 1);
  const failed = results.filter(({ variant, problems }) => variant === "fixed" && problems.length);
  const report = { date: new Date().toISOString(), browser: browser.version(), commits, patched: names.filter(name => APPS[name].patch), expected: KINDS,
    present, fixed, orders: { orders: ORDERS.map(order => order.join(" > ")), cases: ordered.length, verdicts: verdicts(ordered) }, failed };
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log("present:"); console.table(present);
  console.log("fixed:"); console.table(fixed);
  console.log(`fixed, in ${ORDERS.length} orders: ${ordered.filter(({ problems }) => !problems.length).length} of ${ordered.length} cases passed`);
  for (const { kind, order, problems } of failed) console.log(kind, order.join(" > "), problems.join("; "));
  if (failed.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  await rm(work, { recursive: true, force: true });
}
