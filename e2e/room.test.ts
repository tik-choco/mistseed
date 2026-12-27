// The bundled mistlib, for real: two Chromium processes, WebRTC between them, relays in this process.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { build, preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checkRoom, isolatedArgs, LocalRelays, type RoomCheckOptions } from "../src/testing.js";

let outDir: string, server: PreviewServer, url: string;
beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "mistseed-room-"));
  const root = new URL("app", import.meta.url).pathname;
  await build({ configFile: false, root, logLevel: "warn", build: { outDir, emptyOutDir: true, target: "es2022" } });
  server = await preview({ configFile: false, root, logLevel: "warn", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
  url = server.resolvedUrls!.local[0]!;
});
afterAll(async () => {
  await server?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

const options = () => ({
  browserType: chromium,
  url,
  async join(page: Page, { room }) {
    await page.goto(url);
    await page.waitForFunction(() => window.app);
    await page.evaluate(room => window.app.join(room), room);
  },
  ready: (page: Page) => page.evaluate(() => window.app.peers().length === 1),
  send: (page: Page, { room, text }) => page.evaluate(([room, text]) => window.app.send(room, text), [room, text] as const),
  received: (page: Page, { text }) => page.evaluate(text => window.app.received.includes(text), text),
  leave: (page: Page) => page.evaluate(() => window.app.leave()),
  log: line => console.log(line),
}) satisfies Partial<RoomCheckOptions<Page, BrowserContext>>;

it.concurrent("joins, talks both ways, comes back after a reload and leaves", async () => {
  const { steps, blocked } = await checkRoom(options());
  expect(steps.map(step => step.name)).toEqual(["open", "join", "messages", "reload b", "reload a", "leave"]);
  expect(blocked).toEqual([]);
});

it.concurrent("reports the leaving player to the one who stays", async () => {
  await checkRoom({ ...options(), left: page => page.evaluate(() => window.app.peers().length === 0) });
});

it.concurrent("gives a peer's track to every subscriber of the rooms shared with it", async () => {
  await checkRoom({
    ...options(),
    async join(page, { room }) {
      await page.goto(url);
      await page.waitForFunction(() => window.app);
      await page.evaluate(room => window.app.joinWithMedia(room), room);
    },
    ready: page => page.evaluate(() => {
      const { tracks: { main1, main2, side, nobody }, peers } = window.app, [peer] = peers();
      if (nobody!.length) throw new Error("a room without the peer got its track");
      return peers().length === 1 && [main1, main2, side].every(seen => seen!.includes(peer!));
    }),
  });
});

it.concurrent("sends a limited track only to the chosen one of two connected peers", async () => {
  const relays = new LocalRelays(), room = `audience-${crypto.randomUUID()}`, browsers: Browser[] = [], errors: string[] = [];
  const open = async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: isolatedArgs(url) });
    browsers.push(browser);
    const context = await browser.newContext({ serviceWorkers: "block" });
    await relays.isolate(context, url);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(String(error)));
    await page.goto(url);
    await page.waitForFunction(() => window.app);
    await page.evaluate(room => window.app.joinWatching(room), room);
    return page;
  };
  const senders = (page: Page) => page.evaluate(() => window.app.tracks.main!);
  const received = (page: Page, from: string) =>
    page.waitForFunction(from => window.app.tracks.main!.includes(from), from, { timeout: 60_000 });
  try {
    const [publisher, chosen, other] = await Promise.all([open(), open(), open()]);
    for (const page of [publisher, chosen, other]) await page.waitForFunction(() => window.app.peers().length === 2, null, { timeout: 60_000 });
    const [from, to] = await Promise.all([publisher, chosen].map(page => page.evaluate(() => window.app.id())));

    await publisher.evaluate(to => window.app.publishTo([to]), to!);
    await received(chosen, from!);
    // Time for a track that should not come.
    await new Promise(resolve => setTimeout(resolve, 5_000));
    expect(await senders(other)).toEqual([]);

    // Without the limit it does arrive, so the silence above was the limit and not a broken link.
    await publisher.evaluate(() => window.app.setAudience(null));
    await received(other, from!);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
  }
});

it.concurrent("fails when a player does not really leave", async () => {
  await expect(checkRoom({ ...options(), leave: () => {}, timeoutMs: 5_000 })).rejects.toThrow(/failed at "leave"[^]*a: \[.*connected/);
});
