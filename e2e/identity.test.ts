// The shared identity record stays on this device, and a record of an earlier version is moved there.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build, preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { isolatedArgs, LocalRelays } from "../src/testing.js";

let outDir: string, server: PreviewServer, url: string;
const browsers: Browser[] = [];
beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "mistseed-identity-"));
  const root = new URL("app", import.meta.url).pathname;
  await build({
    configFile: false, root, logLevel: "warn",
    // The date that mistseed leaves unset until every app has been updated.
    plugins: [{ name: "renewal-date", enforce: "pre", transform: (_code, id) => id.endsWith("/identity-renewal-date.ts") ? 'export const RENEW_DIDS_CREATED_BEFORE = "2026-06-01T00:00:00.000Z";' : undefined }],
    build: { outDir, emptyOutDir: true, target: "es2022", rollupOptions: { input: join(root, "identity.html") } },
  });
  server = await preview({ configFile: false, root, logLevel: "warn", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
  url = `${server.resolvedUrls!.local[0]!}identity.html`;
});
afterAll(async () => {
  await Promise.all(browsers.map(browser => browser.close()));
  await server?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

/** Two browsers in one room. The owner has a record of an earlier version, and the peer knows its CID. */
async function connect(blocksLost: boolean) {
  const relays = new LocalRelays(), room = `identity-${crypto.randomUUID()}`, asked: string[] = [];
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
  peer.on("console", message => { if (/Storage: (QUERY|WANT) received/.test(message.text())) asked.push(message.text()); });
  const { cid, did } = await owner.evaluate(() => window.identityPage.legacy());
  if (blocksLost) {
    await owner.evaluate(() => window.identityPage.dropBlocks());
    await owner.reload(); // the node may keep blocks in memory
    await owner.waitForFunction(() => window.identityPage);
  }
  expect(await peer.evaluate(() => window.identityPage.watch())).toBe(true);
  for (const page of [owner, peer]) await page.evaluate(room => window.app.join(room), room);
  for (const page of [owner, peer]) await page.waitForFunction(() => window.app.peers().length === 1, null, { timeout: 60_000 });
  const fetch = (page: Page, cid: string) => page.evaluate(cid => window.identityPage.fetch(cid), cid);
  return { owner, peer, cid, did, asked, fetch };
}

it.concurrent.each([false, true])("moves the shared identity record and reads it from this device only, with its blocks lost: %s", async blocksLost => {
  const { owner, peer, cid, did, asked, fetch } = await connect(blocksLost);
  expect(await owner.evaluate(() => window.identityPage.resolve())).toBe(did);
  expect(await owner.evaluate(() => window.identityPage.pointer())).toBe("kv:tc-shared-did-identity-v1");
  expect(await owner.evaluate(() => window.identityPage.keyBlocks())).toEqual([]);
  // The peer does get what the owner shares, but not the record.
  expect(await fetch(peer, await owner.evaluate(() => window.identityPage.share("public")))).toBe("public");
  expect(await fetch(peer, cid)).toBeNull();

  // An older app put the CID back.
  await owner.evaluate(cid => window.identityPage.setPointer(cid), cid);
  expect(await owner.evaluate(() => window.identityPage.resolve())).toBe(did);
  await new Promise(resolve => setTimeout(resolve, 3_000));
  expect(asked).toEqual([]);
  // The check above would have seen a request.
  expect(await fetch(owner, await peer.evaluate(() => window.identityPage.share("from the peer")))).toBe("from the peer");
  expect(asked).not.toEqual([]);
});

it.concurrent("deletes blocks that an earlier version failed to delete", async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: isolatedArgs(url) });
  browsers.push(browser);
  const context = await browser.newContext({ serviceWorkers: "block" });
  await new LocalRelays().isolate(context, url);
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.identityPage);
  for (const [stored, computed] of await page.evaluate(() => window.identityPage.cids([1, 23, 24, 255, 256, 65_535, 65_536]))) expect(computed).toBe(stored);
  const did = await page.evaluate(() => window.identityPage.leftover());
  expect(await page.evaluate(() => window.identityPage.keyBlocks())).toHaveLength(1);
  await page.reload();
  await page.waitForFunction(() => window.identityPage);
  expect(await page.evaluate(() => window.identityPage.resolve())).toBe(did);
  expect(await page.evaluate(() => window.identityPage.keyBlocks())).toEqual([]);
});

it.concurrent("renews the DID in every app and keeps the new record on this device", async () => {
  const { owner, peer, cid, did, asked, fetch } = await connect(false);
  for (const app of ["identity-check", "another-app"]) expect(await owner.evaluate(app => window.identityPage.resolve(app), app)).toBe(did);
  expect(await owner.evaluate(did => window.identityPage.renewal(did), did)).toEqual({ affected: true, ask: true });
  const next = await owner.evaluate(did => window.identityPage.renew(did), did);
  expect(next).not.toBe(did);

  await owner.reload();
  await owner.waitForFunction(() => window.identityPage);
  for (const app of ["identity-check", "another-app", "new-app"]) expect(await owner.evaluate(app => window.identityPage.resolve(app), app)).toBe(next);
  expect(await owner.evaluate(did => window.identityPage.renewal(did), next)).toEqual({ affected: false, ask: false });
  expect(await owner.evaluate(did => window.identityPage.holds(did), next)).toBe(true);
  expect(await owner.evaluate(did => window.identityPage.holds(did), did)).toBe(false);
  expect(await owner.evaluate(() => window.identityPage.pointer())).toBe("kv:tc-shared-did-identity-v1");
  expect(await owner.evaluate(() => window.identityPage.keyBlocks())).toEqual([]);
  expect(await fetch(peer, cid)).toBeNull();
  expect(asked).toEqual([]);
});
