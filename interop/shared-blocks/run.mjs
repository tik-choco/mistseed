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

/** `entry` runs the app's own code that resolves the shared DID. `remove` finds the deletion that the checked variant replaces. */
const blocksModule = { pattern: /export async function deleteLocalFile\(cid: string\): Promise<void> \{[\s\S]*?\n\}/, checked: "export { retire as deleteLocalFile } from ADAPTER" };
const APPS = {
  "tc-storage": {
    commit: "e87dc98", entry: `import { createSharedIdentityStore } from "APP/src/storage/mistStorage.ts";
      import { reconcileSharedDidIdentity, resolveDidIdentity } from "APP/src/crypto/sharedDidIdentity.ts";
      window.launch = async () => { const store = createSharedIdentityStore(), { did } = await resolveDidIdentity(store); await reconcileSharedDidIdentity(store); return did; };`,
    remove: { file: "src/storage/localBlocks.ts", ...blocksModule },
  },
  "tc-vrm-viewer": {
    commit: "fdb922d", entry: `import { getIdentityStore } from "APP/src/profile/identityStorage.ts";
      import { ensureSharedDidIdentity } from "APP/src/profile/didIdentity.ts";
      window.launch = async () => (await ensureSharedDidIdentity({ store: await getIdentityStore("fake-node") })).did;`,
    remove: { file: "src/profile/localBlocks.ts", ...blocksModule },
  },
  "tc-chat": {
    commit: "b3db0b3", entry: `import { resolveSharedIdentity } from "APP/src/lib/identityStorage.ts"; window.launch = async () => (await resolveSharedIdentity()).did;`,
  },
  "mistseed": {
    commit: "5e467c4", entry: `import { ensureSharedDidIdentity, nodeStorageBackend } from "APP/src/identity.ts";
      import { configureNode } from "APP/src/node.ts";
      configureNode({ app: "fake-app" });
      window.launch = async () => (await ensureSharedDidIdentity({ app: "fake-app", backend: await nodeStorageBackend() })).did;`,
    checkedFrom: root,
  },
  "tc-lingo": {
    commit: "47ec1a1", entry: `import { ensureDidIdentity } from "APP/src/lib/did/identity.ts"; window.launch = async () => (await ensureDidIdentity()).did;`,
    remove: { file: "src/lib/did/localBlocks.ts", ...blocksModule },
  },
  "tc-books": {
    commit: "e51835e", entry: `import { resolveSharedIdentity } from "APP/src/lib/sharedIdentity.ts"; window.launch = async () => (await resolveSharedIdentity()).did;`,
    remove: { file: "src/lib/localBlocks.ts", ...blocksModule },
  },
  "tc-music": {
    commit: "3d1a94c", entry: `import { loadIdentity } from "APP/src/identity.ts";
      import { configureNode } from "APP/node_modules/@tik-choco/mistseed/dist/index.js";
      configureNode({ app: "tc-music" });
      window.launch = async () => (await loadIdentity()).did;`,
    remove: { file: "src/shared-record.ts", pattern: /remove: async \(\) => \{ for .*\},\n/, checked: "remove: async () => { await (await import(ADAPTER)).retire(cid) },\n" },
  },
};
/** Whether the record's blocks must go, or everything must stay. */
const KINDS = { "alone": "deleted", "own-pin": "deleted", "copy": "deleted",
  "file": "kept", "pin": "kept", "indexedDB": "kept", "kv": "kept", "localStorage": "kept", "content": "kept" };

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

/** The page of one app, as it is at its commit or with the check in place of its own deletion. */
async function buildPage(name, entry, plugins = []) {
  const folder = join(work, "pages", name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="./main.js"></script>');
  await writeFile(join(folder, "main.js"), entry);
  await build({ configFile: false, root: folder, base: `/${name}/`, logLevel: "error", plugins, build: { outDir: join(work, "site", name), target: "es2022", minify: false } });
}
function replaceDeletion(checkout, { file, pattern, checked }) {
  let replaced = false;
  const path = join(checkout, file);
  return { name: "checked-deletion", enforce: "pre",
    transform(code, id) {
      if (id !== path) return;
      if (code.split(pattern).length !== 2) throw new Error(`${file} has another deletion now`);
      replaced = true;
      return code.replace(pattern, () => checked.replace("ADAPTER", JSON.stringify(join(work, "adapter.js"))));
    },
    buildEnd(error) { if (!error && !replaced) throw new Error(`${file} was not used`); },
  };
}

try {
  // What an app without its own check has to do: the pointer first, then the check. The kept blocks need no second attempt here.
  await writeFile(join(work, "adapter.js"), `import { deleteRecordBlocks } from ${JSON.stringify(join(root, "src/local-blocks.ts"))};
    export async function retire(cid) {
      const key = "tc-shared-did-identity-cid-v1";
      if (localStorage.getItem(key)?.trim() === cid) localStorage.setItem(key, ${JSON.stringify(POINTER)});
      await deleteRecordBlocks(cid);
    }`);
  const commits = {};
  await parallel(4, names, async name => {
    const { commit, entry, remove, checkedFrom } = APPS[name], checkout = join(work, "apps", name);
    await run("git", ["clone", "-q", "--branch", "develop", `https://github.com/tik-choco/${name}.git`, checkout], work);
    await run("git", ["checkout", "-q", commit], checkout);
    commits[name] = await run("git", ["rev-parse", "HEAD"], checkout);
    await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], checkout);
    await buildPage(`${name}-present`, entry.replaceAll("APP", checkout));
    await buildPage(`${name}-checked`, entry.replaceAll("APP", checkedFrom ?? checkout), remove && [replaceDeletion(checkout, remove)]);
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
      if (record.size !== (["alone", "own-pin"].includes(kind) || KINDS[kind] === "kept" && !seeded.file ? 2 : 3)) problems.push("the data was not stored as expected");
      const lost = Object.keys(before).filter(name => after[name] !== before[name] && name !== "localStorage/tc-shared-did-identity-cid-v1");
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
  const results = await parallel(8, [...cases(names.map(name => [name]), "present"), ...cases(ORDERS, "checked")], check);

  const verdicts = list => Object.fromEntries(kinds.map(kind => [kind, [...new Set(list.filter(result => result.kind === kind).flatMap(result => result.problems))].join("; ") || "pass"]));
  const present = Object.fromEntries(names.map(name => [name, verdicts(results.filter(result => result.variant === "present" && result.order[0] === name))]));
  const checked = results.filter(result => result.variant === "checked"), failed = checked.filter(result => result.problems.length);
  const report = { date: new Date().toISOString(), browser: browser.version(), commits, expected: KINDS,
    present, checked: { orders: ORDERS.map(order => order.join(" > ")), cases: checked.length, verdicts: verdicts(checked), failed } };
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.table(present);
  console.log(`checked: ${checked.length - failed.length} of ${checked.length} cases passed in ${ORDERS.length} orders`);
  for (const { kind, order, problems } of failed) console.log(kind, order.join(" > "), problems.join("; "));
  if (failed.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  await rm(work, { recursive: true, force: true });
}
