// Checks tc-note before ("old") and after ("new") its move to mistseed, in two Chromium processes.
//   node interop/tc-note/browser.mjs <old dist> <new dist> [a's build-b's build, such as new-old]
// One origin serves both builds, so the new one opens what the old one stored.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };

async function until(what, test, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(100);
  }
}

export async function check(dists, pair) {
  const [left, right] = pair.split("-");
  // Each browser picks its build with a cookie; the origin stays the same.
  const server = createServer(async (request, response) => {
    const build = /build=(old|new)/.exec(request.headers.cookie ?? "")?.[1] ?? "old";
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const data = await readFile(join(dists[build], path === "/" ? "index.html" : path)).catch(() => undefined);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": path === "/" ? "text/html" : TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(data);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const relays = new LocalRelays(), browsers = [], errors = [], steps = [];
  const room = randomUUID(), folder = { id: randomUUID(), name: "Dummy folder", parentId: null, roomId: room, shared: true, createdAt: 1_767_000_000_000, updatedAt: 1_767_000_000_000 };
  let chromiumVersion;

  const start = async name => {
    const browser = await chromium.launch({ args: isolatedArgs(url) });
    browsers.push(browser);
    chromiumVersion = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 1280, height: 800 } });
    await relays.isolate(context, url);
    await context.addInitScript(folder => {
      const seed = { "tc-note:onboarding-done": "1", "tc-note:folders": JSON.stringify([folder]) };
      for (const [key, value] of Object.entries(seed)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }, folder);
    return { name, context, page: await openPage(name, context) };
  };
  const openPage = async (name, context) => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", error => errors.push(`${name}: ${error}`));
    return page;
  };
  const open = async (player, build) => {
    await player.context.addCookies([{ name: "build", value: build, url }]);
    await player.page.goto(url);
  };
  const links = ({ page }) => page.evaluate(() => (globalThis.__roomLinks ?? []).map(link => link.connectionState));
  const linked = player => until(`${player.name} has a WebRTC link`, async () => (await links(player)).includes("connected"));
  const state = ({ page }) => page.evaluate(() => ({
    device: localStorage.getItem("tc-note:node-id"), wire: sessionStorage.getItem("tc-note:wire-id"), index: JSON.parse(localStorage.getItem("tc-note:index") ?? "[]"),
  }));
  const today = async ({ page }) => {
    // The app reopens the last note by itself, so wait until the calendar marks today's own id as the open note.
    const button = '.calendar-view button[aria-current="date"]';
    await page.locator(button).click();
    await page.locator(`${button}[data-active="true"]`).waitFor();
    return until("the daily note is open", () => new URL(page.url()).searchParams.get("note"));
  };
  const shows = (player, text) => until(`${player.name} shows ${text}`, () => player.page.evaluate(text => document.querySelector(".block-editor")?.textContent.includes(text), text), 15_000);
  /** Types a new block at the end of the open note and waits until it is stored. */
  const write = async (player, id) => {
    const text = `text-${randomUUID().slice(0, 13)}`, before = (await state(player)).index.find(note => note.id === id)?.cid;
    await typeText(player.page, text);
    await shows(player, text);
    await until("the note is saved", async () => { const cid = (await state(player)).index.find(note => note.id === id)?.cid; return cid && cid !== before; });
    return text;
  };
  const step = async (name, act) => {
    const started = Date.now();
    const note = await act();
    assert.deepEqual(errors, [], "uncaught page errors");
    steps.push({ name, ms: Date.now() - started, ...typeof note === "string" && { note } });
  };
  const exchange = async (a, b, id) => {
    const first = await write(a, id);
    await shows(b, first);
    const second = await write(b, id);
    await shows(a, second);
    return [first, second];
  };

  let a, b, id, written, saved;
  try {
    [a, b] = await Promise.all([start("a"), start("b")]);
    await step("the old build makes today's note and stores its text", async () => {
      await open(a, "old");
      id = await today(a);
      written = [await write(a, id)];
      saved = await state(a);
      assert.match(id, /^daily-.+-\d{4}-\d{2}-\d{2}$/);
      assert.ok(id.startsWith(`daily-${saved.device}-`), "the old id contains the stored node id");
    });
    await step("the new build shows the same note, text and index, and Today opens the same id", async () => {
      await open(a, "new");
      assert.equal(await today(a), id);
      await shows(a, written[0]);
      const now = await state(a);
      assert.equal(now.device, saved.device);
      assert.ok(now.wire && now.wire !== now.device, "the network has an id of its own");
      assert.deepEqual(now.index, saved.index);
    });
    await step("a second tab has another network id and the same daily note", async () => {
      const tab = { name: "a2", context: a.context, page: await openPage("a2", a.context) };
      await tab.page.goto(url);
      assert.equal(await today(tab), id);
      const [first, second] = [await state(a), await state(tab)];
      assert.notEqual(first.wire, second.wire);
      assert.equal(second.index.length, 1);
      await tab.page.close();
    });
    await step("the note is moved to the shared folder", async () => {
      await a.page.evaluate(([id, folderId]) => {
        const index = JSON.parse(localStorage.getItem("tc-note:index"));
        Object.assign(index.find(note => note.id === id), { folderId, updatedAt: Date.now() });
        localStorage.setItem("tc-note:index", JSON.stringify(index));
      }, [id, folder.id]);
    });
    await step(`${left} and ${right} connect; the daily note goes both ways`, async () => {
      await Promise.all([open(a, left), open(b, right)]);
      await Promise.all([linked(a), linked(b)]);
      await until("b has the note", async () => (await state(b)).index.some(note => note.id === id && note.cid));
      for (const player of [a, b]) {
        await player.page.goto(`${url}?note=${encodeURIComponent(id)}`);
      }
      await Promise.all([linked(a), linked(b)]);
      for (const player of [a, b]) await shows(player, written.at(-1));
      await sleep(3000); // the live session of the note starts after the text is shown
      written.push(...await exchange(a, b, id));
    });
    await step(`${left} and ${right}: each reloads and the exchange works again`, async () => {
      for (const player of [b, a]) {
        await player.page.reload();
        await Promise.all([linked(a), linked(b)]);
        await shows(player, written.at(-1));
        await sleep(3000);
        written.push(...await exchange(a, b, id));
      }
    });
    await step("both browsers end with the same id, and a's own id never changed", async () => {
      const [first, second] = [await state(a), await state(b)];
      assert.equal(first.device, saved.device);
      assert.deepEqual([first, second].map(({ index }) => index.map(note => note.id)), [[id], [id]]);
      for (const player of [a, b]) for (const text of written) await shows(player, text);
      return `${written.length} texts`;
    });
    return { ok: true, pair, chromium: chromiumVersion, steps, relayEvents: relays.events, refused: [...relays.blocked] };
  } catch (error) {
    const now = [];
    for (const player of [a, b]) if (player) {
      now.push({ name: player.name, url: player.page.url(), links: await links(player).catch(() => null), state: await state(player).catch(() => null) });
      if (process.env.CHECK_SHOTS) await player.page.screenshot({ path: join(process.env.CHECK_SHOTS, `${player.name}.png`) }).catch(() => {});
    }
    return { ok: false, pair, chromium: chromiumVersion, steps, error: String(error?.stack ?? error), errors, now, refused: [...relays.blocked] };
  } finally {
    await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

async function typeText(page, text) {
  await page.locator(".block-add, .block-row .block-empty").last().click();
  await page.locator(".cm-content, .block-editor textarea").last().waitFor();
  // At a typist's pace: with a peer in the note, both builds can lose the last characters of faster keys.
  await page.keyboard.type(text, { delay: 40 });
  await sleep(500);
  await page.evaluate(() => document.activeElement?.blur());
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [old, next, pair = "new-new"] = process.argv.slice(2);
  if (!old || !next) throw new Error("Usage: node interop/tc-note/browser.mjs <old dist> <new dist> [new-new|new-old|old-new|old-old]");
  const result = await check({ old: resolve(old), new: resolve(next) }, pair);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
