// Checks tc-space before ("old") and after ("new") its move to mistseed's shared node, in two Chromium processes:
// the world room, the AI Network room on the same node, and the switch to real-space mode and back.
//   node interop/tc-space/browser.mjs <old dist> <new dist> [a's build-b's build, such as new-old]
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".json": "application/json" };
const MODEL = "dummy-voice";

// A reload can take mistlib more than 20 seconds to connect again now and then, in both builds (see README.md).
async function until(what, test, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(100);
  }
}

/** Runs before the app: settings where none are stored yet, and no drawing, which software rendering would make slow. */
function prepare(entries) {
  for (const [key, value] of Object.entries(entries)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  for (const draw of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "readPixels"]) WebGL2RenderingContext.prototype[draw] = () => {};
  window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 50);
  window.cancelAnimationFrame = id => clearTimeout(id);
}

/** b shares a voice of an API that only b can use; a knows nothing but the room. */
function settings(name, origin, aiRoom) {
  const at = "2026-01-01T00:00:00.000Z";
  const room = { id: "room", label: "Room", baseUrl: `mist-network://${aiRoom}`, apiKey: "", enabled: true, models: [] };
  const api = { id: "api", label: "API", baseUrl: `${origin}/mock/v1`, apiKey: "dummy", enabled: true, models: [MODEL], modelsFetchedAt: at };
  const provides = name === "b";
  return {
    "tc-vrsns2:locale": "en",
    "tc-vrsns2:onboarding-done": "1",
    "tc-shared-llm-config-v1": JSON.stringify({
      v: 1, providers: provides ? [room, api] : [room], presets: [], defaultPresetId: "", network: { roomId: aiRoom }, updatedAt: at,
      tts: { providerId: provides ? "api" : "room", model: MODEL, voice: "alloy" },
    }),
    "tc-vrsns2-provider-settings-v1": JSON.stringify({
      tasks: {}, recentModels: [], roomProvide: provides ? { room: { enabled: true, shared: [{ providerId: "api", model: MODEL }] } } : {},
    }),
  };
}

export async function check(dists, pair) {
  const builds = Object.fromEntries(pair.split("-").map((build, i) => ["ab"[i], build]));
  const room = `check-${randomUUID().slice(0, 13)}`, aiRoom = `ai-${randomUUID()}`;
  const spoken = [], relays = new LocalRelays(), browsers = [], players = [], errors = [], steps = [];
  // Each browser picks its build with a cookie, so that one origin serves both.
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    if (path === "/mock/v1/audio/speech") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const audio = randomBytes(40_000);
      spoken.push({ text: JSON.parse(body).input, sha256: createHash("sha256").update(audio).digest("hex") });
      response.writeHead(200, { "content-type": "audio/mpeg" }).end(audio);
      return;
    }
    const build = /build=(old|new)/.exec(request.headers.cookie ?? "")?.[1];
    const data = build && await readFile(join(dists[build], path === "/" ? "index.html" : path)).catch(() => undefined);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": path === "/" ? "text/html" : TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" }).end(data);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let version;

  const use = (player, build) => player.context.addCookies([{ name: "build", value: build, url }]);
  const start = async name => {
    const browser = await chromium.launch({ args: [...isolatedArgs(url), "--enable-unsafe-swiftshader"] });
    browsers.push(browser);
    version = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 1280, height: 800 } });
    await relays.isolate(context, url);
    await context.addInitScript(prepare, settings(name, url.slice(0, -1), aiRoom));
    const page = await context.newPage(), player = { name, context, page };
    page.setDefaultTimeout(20_000);
    page.on("pageerror", error => errors.push(`${name}: ${error}`));
    players.push(player);
    return player;
  };
  const state = ({ page }) => page.evaluate(() => {
    const debug = globalThis.__vrsnsDebug;
    return { phase: debug?.phase, id: debug?.selfId, seen: Object.keys(debug?.states ?? {}), chats: (debug?.chats ?? []).map(chat => chat.text),
      node: debug?.peerScopes?.().node ?? [], links: (globalThis.__roomLinks ?? []).filter(link => link.connectionState === "connected").length };
  });
  const joined = async player => {
    await until(`${player.name} is in the room`, async () => (await state(player)).phase === "joined");
    player.id = (await state(player)).id;
  };
  const enter = async player => {
    const inputs = player.page.locator(".join-card input.input");
    await inputs.nth(0).fill(room);
    await inputs.nth(1).fill(player.name);
    await player.page.locator(".join-submit").click();
    await joined(player);
  };
  /** New positions and a chat message arrive both ways. */
  const meet = async (a, b) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      await to.page.evaluate(id => { delete globalThis.__vrsnsDebug.states[id]; }, from.id);
      await until(`${to.name} gets ${from.name}'s position`, async () => (await state(to)).seen.includes(from.id));
      const text = `text ${randomUUID()}`;
      await from.page.locator(".chat-input").fill(text);
      await from.page.locator(".chat-input").press("Enter");
      await until(`${to.name} gets ${from.name}'s message`, async () => (await state(to)).chats.includes(text));
      await from.page.keyboard.press("Escape");
    }
  };
  /** a asks for speech; b's API makes it, and the same bytes must come back through the AI Network room. */
  const speak = async a => {
    const text = `speech ${randomUUID()}`;
    const result = await a.page.evaluate(text => globalThis.__vrsnsDebug.tts({ text, route: "network" }), text);
    const made = spoken.filter(entry => entry.text === text);
    assert.equal(result.ok, true, `no speech: ${JSON.stringify(result)}`);
    assert.equal(result.route, "network");
    assert.ok(made.some(({ sha256 }) => sha256 === result.sha256), "the bytes are those that b's API made");
    return `${result.byteLength} bytes`;
  };
  const leave = async ({ page }) => {
    await page.locator(".hud-menu-btn").dispatchEvent("click");
    await page.getByRole("button", { name: "Leave", exact: true }).dispatchEvent("click");
    await page.locator(".join-submit").waitFor();
  };
  const openRealSpace = async ({ page }) => {
    await page.locator(".join-card > button.btn-ghost", { hasText: /real/i }).click();
    await page.getByTestId("rs-close").waitFor();
  };
  const closeRealSpace = async ({ page }) => {
    await page.getByTestId("rs-close").click();
    await page.locator(".join-submit").waitFor();
  };
  /** Nothing of a's engine is left: no link in a, and b's node (room, lobby and AI rooms) does not list a. */
  const offline = async (a, b) => {
    await until("a has no link", async () => (await state(a)).links === 0);
    await until("b's node lost a", async () => !(await state(b)).node.includes(a.id));
    await sleep(3000); // several rounds of the lobby
    assert.equal((await state(a)).links, 0, "a stays without a link");
    assert.ok(!(await state(b)).node.includes(a.id), "b does not find a again");
  };
  const step = async (name, act) => {
    const started = Date.now();
    const note = await act();
    assert.deepEqual(errors, [], "uncaught page errors");
    steps.push({ name, ms: Date.now() - started, ...typeof note === "string" && { note } });
  };

  try {
    const [a, b] = await Promise.all([start("a"), start("b")]);
    await step("both enter a room; positions and chat go both ways", async () => {
      for (const player of [a, b]) await use(player, builds[player.name]);
      await Promise.all([a, b].map(async player => { await player.page.goto(`${url}?debug`); await enter(player); }));
      await meet(a, b);
    });
    await step("a uses b's voice through the AI Network room", () => speak(a));
    await step("a leaves for real-space mode, which takes a's node off the network", async () => {
      await leave(a);
      await until("a is still in the lobby with b", async () => (await state(b)).node.includes(a.id));
      await openRealSpace(a);
      await offline(a, b);
    });
    await step("a comes back and enters again: positions, chat and voice, with the same id", async () => {
      const { id } = a;
      await closeRealSpace(a);
      await enter(a);
      assert.equal(a.id, id);
      await meet(a, b);
      return speak(a);
    });
    await step("a opens real-space mode while the engine is still starting", async () => {
      await leave(a);
      await a.page.evaluate(() => localStorage.removeItem("tc-vrsns2:resume-v1"));
      await a.page.reload();
      await openRealSpace(a);
      await offline(a, b);
      await closeRealSpace(a);
      await enter(a);
      await meet(a, b);
      return speak(a);
    });
    await step("each reloads and returns to the room; positions, chat and voice again", async () => {
      const started = Date.now(), times = [];
      const time = what => times.push(`${what} ${Date.now() - started}`);
      for (const player of [b, a]) {
        const { id } = player;
        await player.page.reload();
        await joined(player);
        assert.equal(player.id, id, "a reload keeps the node id");
        time(`${player.name} in the room`);
        await meet(a, b);
        time("met");
      }
      await speak(a);
      time("spoken");
      return `ms: ${times.join(", ")}`;
    });
    await step("a's build is replaced on the same origin; the tab keeps its node id", async () => {
      const { id } = a;
      await use(a, "new");
      await a.page.reload();
      await joined(a);
      assert.equal(a.id, id);
      await meet(a, b);
    });
    return { ok: true, pair, chromium: version, steps, relayEvents: relays.events, refused: [...relays.blocked] };
  } catch (error) {
    const now = [];
    for (const player of players) {
      now.push({ name: player.name, id: player.id, ...await state(player).catch(() => null) });
      if (process.env.CHECK_SHOTS) await player.page.screenshot({ path: join(process.env.CHECK_SHOTS, `${pair}-${player.name}.png`) }).catch(() => {});
    }
    return { ok: false, pair, chromium: version, steps, error: String(error?.stack ?? error), errors, now, refused: [...relays.blocked] };
  } finally {
    await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [old, next, pair = "new-new"] = process.argv.slice(2);
  if (!old || !next) throw new Error("Usage: node interop/tc-space/browser.mjs <old dist> <new dist> [new-new|new-old|old-new|old-old]");
  const result = await check({ old: resolve(old), new: resolve(next) }, pair);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
