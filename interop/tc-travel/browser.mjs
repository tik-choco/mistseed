// Checks tc-travel before ("old") and after ("new") its move to mistseed's shared node, in two Chromium processes:
// a travel room, the AI Network room on the same node, reconnecting, and replacing the build on the same origin.
//   node interop/tc-travel/browser.mjs <old checkout, built> <new checkout, built> [a's build-b's build, such as new-old] [--no-shared-id]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".json": "application/json" };
const NODE_ID = "tc-travel:nodeId", POINTER = "tc-shared-did-identity-cid-v1", KV_KEY = "tc-shared-did-identity-v1";
/** Stores made-up data with the engine of the old build, as another app of the origin would. */
const SEED = `<!doctype html><script type="importmap">{"imports":{"@tik-choco/mistlib":"/lib/mistlib/mistlib_wasm.js"}}</script>
<script type="module">import * as mistlib from "/lib/mistlib-web/index.js"; window.mistlib = mistlib;</script>`;

async function until(what, test, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(100);
  }
}

/** Runs before the app: settings where none are stored yet, and a note of every short text the engine hands to the page, which includes the node id of each sender. */
function prepare(entries) {
  for (const [key, value] of Object.entries(entries)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  const decode = TextDecoder.prototype.decode, texts = globalThis.__texts = new Set();
  TextDecoder.prototype.decode = function (...args) {
    const text = decode.apply(this, args);
    if (text.length < 100) texts.add(text);
    return text;
  };
}

/** Both have the same AI room and share a model of their own API in it. */
function settings(name, origin, aiRoom) {
  const at = "2026-01-01T00:00:00.000Z", model = `model-${name}`;
  return {
    "tc-travel:onboarding-done": "1",
    "tc-travel:profile": JSON.stringify({ id: randomUUID(), name: `Dummy ${name}`, color: "#2b6f9e", avatarEmoji: "🧭", language: "en", theme: "light" }),
    "tc-shared-llm-config-v1": JSON.stringify({
      v: 1, presets: [], defaultPresetId: "", network: { roomId: aiRoom }, updatedAt: at, providers: [
        { id: "room", label: "Room", baseUrl: `mist-network://${aiRoom}`, apiKey: "", enabled: true, models: [] },
        { id: "api", label: "API", baseUrl: `${origin}/mock/v1`, apiKey: "dummy", enabled: true, models: [model], modelsFetchedAt: at },
      ],
    }),
    "tc-travel:aiCompanion": JSON.stringify({ tasks: {}, recentModels: [], ttsEnabled: false, modelsMigrated: true, roomProvide: { room: { enabled: true, shared: [{ providerId: "api", model }] } } }),
  };
}

export async function check(checkouts, pair, sharedId = true) {
  const builds = Object.fromEntries(pair.split("-").map((build, i) => ["ab"[i], build]));
  const room = `check-${randomUUID()}`, aiRoom = `ai-${randomUUID()}`;
  const relays = new LocalRelays(), browsers = [], players = [], errors = [], steps = [];
  // Each browser picks its build with a cookie, so that one origin serves both.
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const build = /build=(old|new)/.exec(request.headers.cookie ?? "")?.[1];
    const file = path.startsWith("/lib/") ? join(checkouts.old, "node_modules/@tik-choco", path.slice(5))
      : build && join(checkouts[build], "dist", path === "/" ? "index.html" : path);
    const data = path === "/seed.html" ? SEED : file && await readFile(file).catch(() => undefined);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": path === "/" ? "text/html" : TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" }).end(data);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let version, visits = 0;

  const use = (player, build) => { player.build = build; return player.context.addCookies([{ name: "build", value: build, url }]); };
  const start = async name => {
    const browser = await chromium.launch({ args: [...isolatedArgs(url), "--enable-unsafe-swiftshader"] });
    browsers.push(browser);
    version = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 500, height: 900 } });
    await relays.isolate(context, url);
    await context.addInitScript(prepare, settings(name, url.slice(0, -1), aiRoom));
    const page = await context.newPage(), player = { name, context, page };
    page.setDefaultTimeout(20_000);
    page.on("pageerror", error => errors.push(`${name}: ${error}`));
    players.push(player);
    return player;
  };

  /** a's record is in the key-value store, b's is in the older form, a file. */
  const seed = async player => {
    player.did = `did:key:zDummy${player.name}${randomUUID().replaceAll("-", "")}`;
    await player.page.goto(`${url}seed.html`);
    await player.page.waitForFunction(() => window.mistlib);
    await player.page.evaluate(async ({ did, form, POINTER, KV_KEY }) => {
      const record = new TextEncoder().encode(JSON.stringify({ did, privateKey: "dummy" }));
      if (form === "kv") {
        await mistlib.getVersion();
        await mistlib.storage_kv_set(KV_KEY, record);
        localStorage.setItem(POINTER, `kv:${KV_KEY}`);
      } else {
        const node = new mistlib.MistNode("dummy-seed", { signaling: { mode: "nostr", nostr: { relays: [], inviteSalt: "dummy", inviteCode: "dummy" } } });
        await node.init();
        localStorage.setItem(POINTER, await mistlib.storage_add("tc-shared", record));
      }
    }, { did: player.did, form: player.name === "a" ? "kv" : "file", POINTER, KV_KEY });
    player.record = await record(player);
    assert.ok(player.record.files.length, "the shared record is on the disk");
  };
  /** The pointer, and every stored file with the DID in it. */
  const record = ({ page, did }) => page.evaluate(async ({ did, POINTER }) => {
    const files = [];
    for await (const [folder, handle] of (await navigator.storage.getDirectory()).entries()) {
      if (handle.kind !== "directory") continue;
      for await (const [name, file] of handle.entries()) {
        if (file.kind !== "file") continue;
        const text = await (await file.getFile()).text();
        if (text.includes(did) && text.includes("privateKey")) files.push(`${folder}/${name} ${text}`);
      }
    }
    return { pointer: localStorage.getItem(POINTER), files: files.sort() };
  }, { did, POINTER });

  const tab = ({ page }, label) => page.locator(".tab-bar-btn", { hasText: new RegExp(`^${label}$`) }).dispatchEvent("click");
  const open = (player, joining) => player.page.goto(`${url}?visit=${++visits}${joining ? `#/join/${room}` : ""}`);
  const presence = (player, state) => until(`${player.name} is ${state}`, () => player.page.locator(`.status-dot--${state}`).count());
  const together = (...list) => Promise.all(list.map(player => presence(player, "together")));
  const shows = async (player, title) => {
    await tab(player, "Journal");
    await until(`${player.name} shows ${title}`, () => player.page.locator(".diary-card .list-item-title", { hasText: title }).count());
  };
  const write = async (player, title) => {
    await tab(player, "Journal");
    await player.page.locator(".diary-screen .fab").dispatchEvent("click");
    const sheet = player.page.locator(".diary-sheet");
    await sheet.locator("input.input").fill(title);
    await sheet.locator("textarea").fill(`text of ${title}`);
    await sheet.locator(".diary-editor-actions .btn-primary").dispatchEvent("click");
    await sheet.waitFor({ state: "detached" });
    return title;
  };
  const written = [];
  /** A new journal entry of each reaches the other. */
  const meet = async (a, b) => {
    await together(a, b);
    for (const [from, to] of [[a, b], [b, a]]) {
      const title = await write(from, `entry ${randomUUID()}`);
      await shows(to, title);
      written.push(title);
    }
  };
  const all = async player => { for (const title of written) await shows(player, title); };
  /** The hashes of all photos in the album, once they are loaded. */
  const photos = async (player, count) => {
    await tab(player, "Album");
    await until(`${player.name} has ${count} photos`, async () => await player.page.locator(".photo-thumb img").count() === count);
    return player.page.locator(".photo-thumb img").evaluateAll(images => Promise.all(images.map(async image => {
      const data = await (await fetch(image.src)).arrayBuffer();
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }))).then(list => list.sort());
  };
  const addPhoto = async player => {
    const png = await player.page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 200;
      const paint = canvas.getContext("2d");
      for (let i = 0; i < 400; i++) { paint.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`; paint.fillRect(i % 20 * 10, Math.floor(i / 20) * 10, 10, 10); }
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await tab(player, "Album");
    await player.page.locator(".album-screen .fab").dispatchEvent("click");
    await player.page.locator(".sheet input[type=file]:not([capture])").setInputFiles({ name: "dummy.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    const save = player.page.locator(".sheet .sheet-actions .btn-primary:not([disabled])");
    await save.waitFor();
    await save.dispatchEvent("click");
    await player.page.locator(".sheet .pending-list").waitFor({ state: "detached" });
  };
  const roomModels = ({ page }) => page.evaluate(() => JSON.parse(localStorage.getItem("tc-shared-llm-config-v1")).providers.find(({ id }) => id === "room").models);
  const getsModel = (player, other) => until(`${player.name} gets ${other.name}'s model`, async () => (await roomModels(player)).includes(`model-${other.name}`));
  const forgetModels = ({ page }) => page.evaluate(() => {
    const config = JSON.parse(localStorage.getItem("tc-shared-llm-config-v1"));
    config.providers.find(({ id }) => id === "room").models = [];
    localStorage.setItem("tc-shared-llm-config-v1", JSON.stringify(config));
  });
  /** Each side's engine names the other by the expected id, and nothing changed the shared record. */
  const sameIds = async (a, b) => {
    for (const [player, other] of [[a, b], [b, a]]) {
      const saved = await player.page.evaluate(key => localStorage.getItem(key), NODE_ID);
      player.id ??= player.did ?? saved;
      assert.equal(saved, player.id, `${player.name} keeps its node id`);
      // Only the new build hands the id to mistseed here, so this also shows which build is running.
      if (player.build === "new") assert.equal(await player.page.evaluate(key => sessionStorage.getItem(key), NODE_ID), player.id);
      else if (!player.hadNew) assert.equal(await player.page.evaluate(key => sessionStorage.getItem(key), NODE_ID), null);
      player.hadNew ||= player.build === "new";
      if (player.did) assert.deepEqual(await record(player), player.record, `${player.name}'s shared record is unchanged`);
      else assert.equal(await player.page.evaluate(key => localStorage.getItem(key), POINTER), null);
      const id = other.did ?? await other.page.evaluate(key => localStorage.getItem(key), NODE_ID);
      await until(`${player.name}'s engine names ${other.name} as ${id}`, () => player.page.evaluate(id => globalThis.__texts.has(id), id));
    }
  };
  const step = async (name, act) => {
    const started = Date.now();
    await act();
    assert.deepEqual(errors, [], "uncaught page errors");
    steps.push({ name, ms: Date.now() - started });
  };

  try {
    const [a, b] = await Promise.all([start("a"), start("b")]);
    let solo, album;
    if (sharedId) await step("another app's shared id is on both devices", () => Promise.all([a, b].map(seed)));
    await step("a writes a journal entry alone and still has it after a reload", async () => {
      for (const player of [a, b]) await use(player, builds[player.name]);
      await open(a);
      solo = await write(a, `solo ${randomUUID()}`);
      await a.page.reload();
      await shows(a, solo);
    });
    await step("both join a room by its link; journal entries go both ways", async () => {
      await Promise.all([a, b].map(player => open(player, true)));
      await meet(a, b);
    });
    await step("a photo of each reaches the other with the same bytes", async () => {
      await addPhoto(a);
      await photos(b, 1);
      await addPhoto(b);
      album = await photos(a, 2);
      assert.equal(new Set(album).size, 2);
      assert.deepEqual(await photos(b, 2), album);
    });
    await step("each gets the other's AI model through the AI Network room", () => Promise.all([getsModel(a, b), getsModel(b, a)]));
    await step("the node ids are the expected ones", () => sameIds(a, b));
    for (const [player, other] of [[b, a], [a, b]]) {
      await step(`${player.name} reloads and joins again: entries, photos, AI model, same node id`, async () => {
        await forgetModels(player);
        await open(player, true);
        await meet(a, b);
        await all(player);
        assert.deepEqual(await photos(player, 2), album);
        await getsModel(player, other);
        await sameIds(a, b);
      });
    }
    await step("a leaves the travel room only: b is alone there, and still gets a's AI model after a reload", async () => {
      await a.page.locator(".app-header-actions .btn").last().dispatchEvent("click");
      await a.page.locator(".app-header .btn-danger").dispatchEvent("click");
      await a.page.locator(".app-header--solo").waitFor();
      await presence(b, "waiting");
      await forgetModels(b);
      await open(b);
      await getsModel(b, a);
    });
    await step("both enter the room again, a without a reload; entries go both ways", async () => {
      await open(b, true);
      await tab(a, "Home");
      await a.page.locator(".home-parties .list-item").first().dispatchEvent("click");
      await meet(a, b);
      await all(a);
    });
    for (const build of ["new", "old"]) {
      await step(`a gets the ${build} build on the same origin: own and shared data and the node id stay`, async () => {
        await use(a, build);
        await open(a, true);
        await meet(a, b);
        await all(a);
        await shows(a, solo);
        assert.deepEqual(await photos(a, 2), album);
        await sameIds(a, b);
      });
    }
    return { ok: true, pair, sharedId, chromium: version, steps, relayEvents: relays.events, refused: [...relays.blocked] };
  } catch (error) {
    if (process.env.CHECK_SHOTS) for (const { name, page } of players) await page.screenshot({ path: join(process.env.CHECK_SHOTS, `${pair}-${name}.png`) }).catch(() => {});
    return { ok: false, pair, sharedId, chromium: version, steps, error: String(error?.stack ?? error), errors, refused: [...relays.blocked] };
  } finally {
    await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), sharedId = !args.includes("--no-shared-id");
  const [old, next, pair = "new-new"] = args.filter(arg => arg !== "--no-shared-id");
  if (!old || !next) throw new Error("Usage: node interop/tc-travel/browser.mjs <old checkout> <new checkout> [new-new|new-old|old-new|old-old] [--no-shared-id]");
  const result = await check({ old: resolve(old), new: resolve(next) }, pair, sharedId);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
