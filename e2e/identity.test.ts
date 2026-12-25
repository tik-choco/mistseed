// The shared identity record stays on this device, and a record of an earlier version is moved there.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { build, preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { isolatedArgs, LocalRelays } from "../src/testing.js";

let outDir: string, server: PreviewServer, url: string;
const browsers: Browser[] = [];
beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "mistseed-identity-"));
  const root = new URL("app", import.meta.url).pathname;
  await build({ configFile: false, root, logLevel: "warn", build: { outDir, emptyOutDir: true, target: "es2022", rollupOptions: { input: join(root, "identity.html") } } });
  server = await preview({ configFile: false, root, logLevel: "warn", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
  url = `${server.resolvedUrls!.local[0]!}identity.html`;
});
afterAll(async () => {
  await Promise.all(browsers.map(browser => browser.close()));
  await server?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

it("moves the shared identity record and reads it from this device only", async () => {
  const relays = new LocalRelays(), room = `identity-${crypto.randomUUID()}`, queries: string[] = [];
  const open = async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: isolatedArgs(url) });
    browsers.push(browser);
    const context = await browser.newContext({ serviceWorkers: "block" });
    await relays.isolate(context, url);
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.identityPage);
    return page;
  };
  const owner = await open(), peer = await open();
  peer.on("console", message => { if (message.text().includes("Storage: QUERY received")) queries.push(message.text()); });
  const { cid, did } = await owner.evaluate(() => window.identityPage.legacy());
  expect(await peer.evaluate(() => window.identityPage.watch())).toBe(true);
  for (const page of [owner, peer]) await page.evaluate(room => window.app.join(room), room);
  for (const page of [owner, peer]) await page.waitForFunction(() => window.app.peers().length === 1, null, { timeout: 60_000 });

  expect(await owner.evaluate(() => window.identityPage.resolve())).toBe(did);
  expect(await owner.evaluate(() => window.identityPage.pointer())).toBe("kv:tc-shared-did-identity-v1");
  // The blocks are gone.
  expect(await peer.evaluate(cid => window.identityPage.fetch(cid), cid)).toBeNull();

  // An older app put the CID back.
  await owner.evaluate(cid => window.identityPage.setPointer(cid), cid);
  expect(await owner.evaluate(() => window.identityPage.resolve())).toBe(did);
  await new Promise(resolve => setTimeout(resolve, 3_000));
  expect(queries).toEqual([]);
});
