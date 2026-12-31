// Room checks for apps that have none of their own. The app's build is served unchanged, and each side of a room is
// a browser process of its own (or the app's real CLI). Relays are stand-ins on this machine; WebRTC is real.
// A check passes only when something the other side made up for this run shows up in the app.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { extname, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build } from "vite";
import { WebSocketServer } from "ws";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";
import { LocalRelay } from "../../dist/testing/relay.js";
import { check as checkNote } from "../tc-note/browser.mjs";

const TIMEOUT = 60_000;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const peersRoot = fileURLToPath(new URL("./peers/", import.meta.url));

export async function until(what, test, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(100);
  }
}

/** Builds one page of peers/ against the packages installed in the app, so both sides run the same mistlib. */
async function buildPeer(name, { app, work }) {
  const outDir = join(work, "peers", name);
  await build({
    configFile: false, logLevel: "error", root: join(peersRoot, name), base: `/peers/${name}/`,
    resolve: { alias: [{ find: /^app:(.*)$/, replacement: join(app, "node_modules/@tik-choco/$1") }] },
    build: { outDir, emptyOutDir: true, target: "esnext" }, plugins: [exportsOf(app)],
  });
}
/** Aliases skip the `exports` of a package; this follows them. */
const exportsOf = app => ({
  name: "app-packages", enforce: "pre",
  async resolveId(id) {
    const prefix = join(app, "node_modules/@tik-choco/");
    if (!id.startsWith(prefix)) return;
    const [name, ...rest] = id.slice(prefix.length).split("/");
    return this.resolve(["@tik-choco", name, ...rest].join("/"), join(app, "package.json"), { skipSelf: true });
  },
});

/** Serves the build, the peer pages and an AI API that repeats the question after `answer`. */
async function serve({ dist, base = "/", work }) {
  const state = { answer: `answer ${randomUUID()}`, asked: [] };
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    if (pathname === "/mock/v1/chat/completions") {
      let body = "";
      for await (const chunk of request) body += chunk;
      state.asked.push(JSON.parse(body));
      response.setHeader("content-type", "text/event-stream");
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: state.answer } }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    const peer = pathname.startsWith("/peers/");
    if (!peer && !pathname.startsWith(base)) { response.writeHead(404).end(); return; }
    const file = peer ? join(work, normalize(decodeURIComponent(pathname))) : join(dist, normalize(`/${decodeURIComponent(pathname.slice(base.length))}`));
    for (const path of [file, join(file, "index.html")]) {
      const data = await readFile(path).catch(() => undefined);
      if (!data) continue;
      response.setHeader("content-type", TYPES[extname(path)] ?? "application/octet-stream");
      response.end(data);
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, url: origin + base, state, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

/** One run: its own server, relays and browsers. `run` gets the tools below. */
async function session(options, run) {
  const site = await serve(options), relays = new LocalRelays(), closing = [], errors = [], players = [], steps = [], consoles = [];
  let version;
  const tools = {
    ...options, ...site, relays, closing,
    /** A browser process. `storage` is written before the page runs, only where nothing is stored yet. */
    async open(name, path, { storage = {}, launch = {}, isolate } = {}) {
      const browser = await chromium.launch({ ...launch, args: [...isolatedArgs(site.url), ...launch.args ?? []] });
      closing.push(() => browser.close());
      version = browser.version();
      const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 1280, height: 800 } });
      await relays.isolate(context, site.url);
      await isolate?.(context);
      await context.addInitScript(entries => {
        for (const [key, value] of entries) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }, Object.entries(storage).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
      const page = await context.newPage();
      page.setDefaultTimeout(TIMEOUT);
      page.on("pageerror", error => errors.push(`${name}: ${error}`));
      page.on("console", message => consoles.push(`${name}: ${message.text()}`.slice(0, 300)));
      await page.goto(new URL(path, site.url).href);
      players.push({ name, page });
      return page;
    },
    links: page => page.evaluate(() => (globalThis.__roomLinks ?? []).map(link => link.connectionState)),
    linked: (page, from = 0) => until("there is a new WebRTC link", async () => (await tools.links(page)).slice(from).includes("connected")),
    /** Reloads `page` and waits until both sides have a WebRTC link made after that. */
    async reload(page, other) {
      const before = (await tools.links(other)).length;
      await page.reload();
      await Promise.all([tools.linked(page), tools.linked(other, before)]);
    },
    async step(name, act) {
      const started = Date.now();
      const note = await act();
      assert.deepEqual(errors, [], "uncaught page errors");
      steps.push({ name, ms: Date.now() - started, ...typeof note === "string" && { note } });
    },
  };
  try {
    await run(tools);
    return { ok: true, chromium: version, steps, relayEvents: relays.events, refused: [...relays.blocked] };
  } catch (error) {
    const state = [];
    for (const { name, page } of players) {
      state.push(`${name}: links ${JSON.stringify(await tools.links(page).catch(() => "page unavailable"))}`);
      state.push(...await page.evaluate(() => globalThis.provider ? [JSON.stringify(globalThis.provider())] : []).catch(() => []));
      if (process.env.CHECK_SHOTS) await page.screenshot({ path: join(process.env.CHECK_SHOTS, `${name}.png`) }).catch(() => {});
    }
    return { ok: false, chromium: version, steps, relayEvents: relays.events, refused: [...relays.blocked], error: String(error?.message ?? error), state, errors, console: ["", ...new Set(players.map(({ name }) => name))].flatMap(name => name ? consoles.filter(line => line.startsWith(`${name}:`) && !/NostrStats/.test(line)).slice(-12) : []) };
  } finally {
    for (const close of closing.reverse()) await close().catch(() => {});
    await site.close();
  }
}

// ---- Shared AI models: both sides are the app ----------------------------------------------------------------

const roomProvider = room => ({ id: "room", label: "Room", baseUrl: `mist-network://${room}`, apiKey: "", enabled: true, models: [] });
const roomModels = page => page.evaluate(() =>
  JSON.parse(localStorage.getItem("tc-shared-llm-config-v1")).providers.find(({ id }) => id === "room")?.models ?? []);
const provide = model => ({ room: { enabled: true, shared: [{ providerId: "api", model }] } });
const llmConfig = (room, api, model) => ({
  v: 1, presets: [], defaultPresetId: "", network: { roomId: room }, updatedAt: "2026-01-01T00:00:00.000Z", defaultModel: { providerId: "api", model },
  providers: [roomProvider(room), { id: "api", label: "API", baseUrl: api, apiKey: "dummy", enabled: true, models: [model], modelsFetchedAt: "2026-01-01T00:00:00.000Z" }],
});

/**
 * Two copies of the app share one AI model each in the same room; each must store the name of the other's model.
 * `settings` gives the app's own keys for a `roomProvide` value.
 */
const sharedModels = ({ settings, path = "" }) => options => session(options, async ({ open, origin, linked, reload, step }) => {
  const room = `check-${randomUUID()}`, names = { a: `model-a-${randomUUID()}`, b: `model-b-${randomUUID()}` };
  const start = name => open(name, path, { storage: { "tc-shared-llm-config-v1": llmConfig(room, `${origin}/mock/v1`, names[name]), ...settings(provide(names[name])) } });
  const receives = (page, name) => until(`the model ${name} arrives`, async () => (await roomModels(page)).includes(name));
  let a, b;
  await step("both open the app and connect", async () => {
    [a, b] = await Promise.all([start("a"), start("b")]);
    await Promise.all([linked(a), linked(b)]);
  });
  await step("each stores the model that the other shares", () => Promise.all([receives(a, names.b), receives(b, names.a)]));
  for (const [name, page, other, theirs] of [["b", b, a, names.a], ["a", a, b, names.b]]) {
    await step(`${name} forgets the model, reloads and gets it again`, async () => {
      await page.evaluate(() => {
        const config = JSON.parse(localStorage.getItem("tc-shared-llm-config-v1"));
        config.providers.find(({ id }) => id === "room").models = [];
        localStorage.setItem("tc-shared-llm-config-v1", JSON.stringify(config));
      });
      assert.deepEqual(await roomModels(page), []);
      await reload(page, other);
      await receives(page, theirs);
    });
  }
});
const llmSettings = key => roomProvide => ({ [key]: { schemaVersion: 2, tasks: {}, roomProvide, recentModels: [] } });

/** The app uses the model that peers/provider shares, for apps that cannot share models themselves. */
const usesModel = ({ storage, path = "", kind, enter, shown = async (page, model) => (await roomModels(page)).includes(model) }) => async options => {
  await buildPeer("provider", options);
  return session(options, async tools => {
    const { open, origin, linked, reload, step } = tools;
    const room = `check-${randomUUID()}`, model = `model-${randomUUID()}`;
    const receives = page => until(`the model ${model} arrives`, () => shown(page, model));
    let app, peer;
    await step("the app connects to a provider page", async () => {
      peer = await open("provider", `/peers/provider/?room=${room}&model=${model}${kind ? `&${kind}=1` : ""}`);
      app = await open("app", path, { storage: { ...storage, "tc-shared-llm-config-v1": { ...llmConfig(room, "", ""), providers: [roomProvider(room)], defaultModel: { providerId: "room", model } } } });
      await enter?.(app);
      await Promise.all([linked(app), linked(peer)]);
    });
    await step("the app has the model that the provider shares", () => receives(app));
    await step("the provider reloads and the app connects again", () => reload(peer, app));
  });
};

// ---- Apps with rooms of their own ----------------------------------------------------------------------------

async function chat(options) {
  return session(options, async ({ open, linked, reload, step }) => {
    const room = `check-${randomUUID()}`;
    const start = name => open(name, `#/${room}`, { storage: { "tc-chat:onboarding-done": "1", "tc-chat:username": name, "tc-chat:locale": "en" } });
    const shows = (page, text) => page.locator(".md-body", { hasText: text }).first().waitFor({ timeout: 8000 });
    const talk = async (from, to) => {
      const text = `message ${randomUUID()}`;
      const { length } = tries;
      // Just after a reload the page can send before the app knows the other side again; a user would send again.
      for (tries.push(0); tries[length] < 4;) {
        await from.locator(".message-input textarea").fill(`${text} try ${++tries[length]}`);
        await from.locator(".message-input .send-btn").click();
        if (await shows(to, text).then(() => true, () => false)) return;
      }
      throw new Error("no message arrived in 4 tries");
    };
    const tries = [], sent = () => `sent ${tries.splice(0).join(" and ")} time(s)`;
    let a, b;
    await step("both open the room and connect", async () => {
      [a, b] = await Promise.all([start("alice"), start("bob")]);
      await Promise.all([linked(a), linked(b)]);
    });
    await step("a message each way appears on the other page", async () => { await talk(a, b); await talk(b, a); return sent(); });
    await step("bob reloads; a message each way", async () => { await reload(b, a); await talk(a, b); await talk(b, a); return sent(); });
    await step("alice reloads; a message each way", async () => { await reload(a, b); await talk(b, a); await talk(a, b); return sent(); });
  });
}

async function mistllm(options) {
  return session(options, async ({ open, origin, state, linked, reload, step }) => {
    const room = `check-${randomUUID()}`, model = "dummy-model";
    const start = (name, role) => open(name, "", { storage: { "tc-mistllm:settings": { role, roomId: room, baseUrl: `${origin}/mock/v1`, apiKey: "dummy", model } } });
    const connect = page => page.locator(".panel > button.primary", { hasText: "接続" }).click();
    const ask = async consumer => {
      const question = `question ${randomUUID()}`;
      state.answer = `answer ${randomUUID()}`;
      await consumer.locator(".chat-input input").fill(question);
      await consumer.locator(".chat-input button:enabled").click();
      await consumer.locator(".chat-msg.assistant", { hasText: state.answer }).waitFor();
      assert.equal(state.asked.at(-1).messages.at(-1).content, question);
    };
    let provider, consumer;
    await step("provider and consumer connect", async () => {
      [provider, consumer] = await Promise.all([start("provider", "provider"), start("consumer", "consumer")]);
      await Promise.all([connect(provider), connect(consumer)]);
      await Promise.all([linked(provider), linked(consumer)]);
    });
    await step("the question reaches the provider's AI and the answer the consumer", () => ask(consumer));
    await step("the provider reloads and answers again", async () => {
      const before = (await consumer.evaluate(() => globalThis.__roomLinks.length));
      await provider.reload();
      await connect(provider);
      await Promise.all([linked(provider), linked(consumer, before)]);
      // The consumer notices the lost provider after about 11 seconds.
      await consumer.getByText("提供者ピアの接続を待っています").waitFor({ state: "detached" });
      await until("an answer comes back", () => ask(consumer).then(() => true, () => false));
    });
  });
}

async function guild(options) {
  return session(options, async ({ open, url, linked, reload, step }) => {
    const start = name => open(name, "", { storage: { "tc-guild:v2:onboarding-done": "1", "tc-guild:v2:settings": { lang: "en", theme: "system" } } });
    let a, b;
    // Requesting an agreement needs a DID paired with mistl; offers do not.
    const publish = async seller => {
      const title = `Offer ${randomUUID()}`;
      await seller.goto(`${url}#/new`);
      await seller.locator('input[name=title], [data-testid=offer-profile-form]').first().waitFor();
      if (await seller.getByTestId("offer-profile-save").count()) {
        await seller.locator("[data-testid=offer-profile-form] input[name=name]").fill("Dummy seller");
        await seller.getByTestId("offer-profile-save").click();
      }
      await seller.locator("input[name=title]").fill(title);
      await seller.locator("textarea[name=description]").fill("Dummy offer of a check");
      await seller.getByTestId("offer-manual-entry").click();
      await seller.locator("input[name=model-name-0]").fill("dummy-model");
      await seller.locator("input[name=room]").fill(`check-${randomUUID()}`);
      await seller.getByTestId("offer-save").click();
      await seller.waitForURL(/#\/offer\//);
      return title;
    };
    const offer = async (from, to) => {
      const title = await publish(from);
      await to.goto(`${url}#/browse`);
      await to.getByText(title).first().waitFor();
    };
    await step("both open the app and connect", async () => {
      [a, b] = await Promise.all([start("a"), start("b")]);
      await Promise.all([linked(a), linked(b)]);
    });
    await step("an offer of each appears in the other's list", async () => { await offer(a, b); await offer(b, a); });
    await step("b reloads; a new offer each way", async () => { await reload(b, a); await offer(a, b); await offer(b, a); });
  });
}

async function linkai(options) {
  return session(options, async ({ open, linked, step }) => {
    const room = `check-${randomUUID()}`;
    const start = name => open(name, `?room=${room}`, { launch: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
      storage: { "tc-linkai:visited-rooms-v1": [room], "tc-linkai:locale": "en" } });
    const talk = async (from, to) => {
      const text = `message ${randomUUID()}`, overlay = page => page.locator(".hud-chat-overlay");
      for (const page of [from, to]) if (!await overlay(page).count()) {
        await page.keyboard.press("Enter");
        await overlay(page).waitFor();
        await overlay(page).locator('[data-channel="world"]').first().click();
      }
      await overlay(from).locator("input").fill(text);
      await overlay(from).locator("input").press("Enter");
      await overlay(to).locator(".hud-chat-message:not(.is-own)", { hasText: text }).waitFor();
    };
    let a, b;
    await step("both enter the room and connect", async () => {
      [a, b] = await Promise.all([start("a"), start("b")]);
      await Promise.all([linked(a), linked(b)]);
      for (const page of [a, b]) await page.locator(".play-loading").waitFor({ state: "detached" });
      await sleep(5000);
    });
    await step("a chat message each way appears on the other page", async () => { await talk(a, b); await talk(b, a); });
  });
}

async function vrmViewer(options) {
  await buildPeer("vrm-sender", options);
  return session(options, async ({ open, linked, reload, step }) => {
    const room = `check-${randomUUID()}`;
    let sender, viewer;
    const join = async () => {
      await viewer.locator(".side-panel [role=tab], .side-panel__tab").nth(3).click();
      await viewer.locator("#room-panel-id").fill(room);
      await viewer.getByRole("button", { name: "Join (receive-only)" }).click();
    };
    const receive = async () => {
      const file = `dummy-${randomUUID()}.glb`, name = `Sender ${randomUUID()}`;
      await sender.evaluate(([file, name]) => share(file, name), [file, name]);
      await viewer.locator(".room-panel__sender-name", { hasText: name }).waitFor();
      // The library is IndexedDB; the record must hold what was sent.
      await until("the shared file is in the library", () => viewer.evaluate(async file => {
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
          try {
            for (const store of db.objectStoreNames) {
              const rows = await new Promise((resolve, reject) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
              if (rows.some(row => row?.name === file && row.dataUrl === `data:model/gltf-binary;base64,${btoa(`dummy ${file}`)}`)) return true;
            }
          } finally { db.close(); }
        }
        return false;
      }, file));
    };
    await step("the viewer joins the sender's room and connects", async () => {
      [sender, viewer] = await Promise.all([open("sender", `/peers/vrm-sender/?room=${room}`), open("viewer", "")]);
      await join();
      await Promise.all([linked(sender), linked(viewer)]);
    });
    await step("the viewer shows the sender and stores the shared file", receive);
    await step("the sender reloads; the next file arrives too", async () => { await reload(sender, viewer); await receive(); });
  });
}

async function webP2p(options) {
  await buildPeer("mcp-gateway", options);
  return session(options, async ({ open, linked, reload, step }) => {
    const code = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ23-45"; // dummy; at least 26 characters
    let gateway, app;
    const read = async () => {
      const list = await until("the gateway lists articles", () => gateway.evaluate(async () =>
        globalThis.gateway.session() && globalThis.gateway.call("article.list", {}).catch(() => undefined)));
      const text = JSON.stringify(list);
      assert.ok(text.length > 200, "articles came over the room");
      return `article.list returned ${text.length} characters`;
    };
    await step("the site pairs with the gateway page", async () => {
      gateway = await open("gateway", "/peers/mcp-gateway/");
      await gateway.waitForFunction(() => globalThis.gateway);
      await gateway.evaluate(code => globalThis.gateway.offer(code), code);
      app = await open("site", "", { storage: { "tc-web-p2p:mcp-enabled": "true" } });
      await app.getByRole("button", { name: /MCP/ }).click();
      const dialog = app.locator("dialog[open]");
      await dialog.getByRole("textbox").fill(code);
      await dialog.getByRole("button", { name: /^(Pair|ペアリング|配对)$/ }).click();
      await Promise.all([linked(gateway), linked(app)]);
    });
    await step("the gateway reads the article list from the site", read);
    await step("the site reloads and the gateway reads again", async () => { await reload(app, gateway); return read(); });
  });
}

// ---- Real relays on this machine, for sides that are not a page ----------------------------------------------

async function socketRelay(closing) {
  const relay = new LocalRelay(30), server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise(resolve => server.once("listening", resolve));
  server.on("connection", socket => {
    const connection = relay.connect(text => socket.send(text));
    socket.on("message", data => connection.receive(String(data)));
    socket.on("close", () => connection.close());
    socket.on("error", () => {});
  });
  closing.push(async () => { for (const client of server.clients) client.terminate(); server.close(); });
  return { relay, url: `ws://127.0.0.1:${server.address().port}` };
}

async function livetail(options) {
  return session(options, async ({ app, work, open, linked, step, closing }) => {
    // The CLI has no option for its relays, so the copy gets one. The page under test is the unchanged build.
    const source = join(app, "cli/src/net.rs"), text = await readFile(source, "utf8"), marker = `"inviteCode": "tik-choco-public-v1",`;
    assert.equal(text.split(marker).length, 2, "the place for the relay is known");
    await writeFile(source, text.replace(marker, `${marker}\n            "relays": [std::env::var("CHECK_RELAY").expect("CHECK_RELAY")],`));
    execFileSync("cargo", ["build", "--locked", "--quiet"], { cwd: join(app, "cli"), stdio: ["ignore", "ignore", "pipe"] });
    const { relay, url } = await socketRelay(closing);
    const home = join(work, "livetail-home"), events = join(home, "events.jsonl");
    await mkdir(home, { recursive: true });
    await writeFile(events, "");
    const cli = (...args) => {
      const child = spawn(join(app, "cli/target/debug/livetail"), args, { env: { ...process.env, XDG_CONFIG_HOME: home, CHECK_RELAY: url }, stdio: ["pipe", "pipe", "pipe"] });
      const running = { child, output: "" };
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { running.output += chunk; });
      closing.push(async () => { child.kill("SIGKILL"); });
      running.line = pattern => until(`the CLI prints ${pattern}`, () => {
        const found = pattern.exec(running.output);
        if (!found && child.exitCode !== null) throw new Error(`the CLI ended: ${running.output.slice(-500)}`);
        return found;
      }, 125_000);
      return running;
    };
    let page;
    const append = async () => {
      const repo = `example/${randomUUID().slice(0, 8)}`;
      await appendFile(events, `${JSON.stringify({ timestamp: new Date().toISOString(), type: "finished", phase: "check", task: "check", repo })}\n`);
      await page.locator(".wb-records tbody").getByRole("row").filter({ hasText: repo }).first().waitFor();
    };
    await step("the dashboard pairs with the real CLI", async () => {
      const host = cli("serve", "--file", events), [, did] = await host.line(/Livetail ready as (did:key:z\w+)/);
      page = await open("dashboard", "", { isolate: joinRelay });
      await page.locator("#menu-button").click();
      await page.locator("#connect").click();
      const pair = cli("pair"), [, code] = await pair.line(/Pairing code: ([A-Z0-9-]{19}) /);
      await page.locator("#code").fill(code);
      await page.getByRole("button", { name: "Find host" }).click();
      const [, , , confirmation] = await pair.line(/Browser fingerprint: ([a-f0-9]{64})\s+Host fingerprint: ([a-f0-9]{64})\s+Confirmation: (\d{6})/);
      await page.locator("#sas", { hasText: confirmation }).waitFor();
      assert.equal(await page.locator("#host-did").textContent(), did);
      await page.locator("#approve").click();
      pair.child.stdin.end("y\n");
      await pair.line(/\bPaired\r?\n/);
      await page.locator("#status").filter({ hasText: /^Connected$/ }).waitFor({ timeout: 120_000 });
      await linked(page);
    });
    await step("a new line of the log file appears on the dashboard", async () => {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await append();
    });
    await step("the dashboard reloads and gets the next line", async () => {
      await page.reload();
      // The app does not connect by itself; the paired host is in the dialog's list.
      await page.locator("#menu-button").click();
      await page.locator("#connect").click();
      await page.locator("#pairs button", { hasText: "Connect" }).first().click();
      await page.locator("#status").filter({ hasText: /^Connected$/ }).waitFor({ timeout: 120_000 });
      await linked(page);
      await page.getByRole("button", { name: "History", exact: true }).click();
      await append();
      return `${relay.events} relay events`;
    });

    /** The page must meet the CLI, so its sockets go to the CLI's relay. The routes added last win. */
    async function joinRelay(context) {
      await context.route(target => target.pathname.endsWith("/relays.json"), route => route.fulfill({ json: ["wss://relay-cli.test"], headers: { "access-control-allow-origin": "*" } }));
      await context.routeWebSocket(/.*/, socket => {
        if (new URL(socket.url()).hostname !== "relay-cli.test") { void socket.close(); return; }
        const connection = relay.connect(message => { try { socket.send(message); } catch { /* closed */ } });
        socket.onMessage(message => connection.receive(String(message)));
        socket.onClose(() => connection.close());
      });
    }
  });
}

async function jukebox(options) {
  return session(options, async ({ dist, work, closing, step }) => {
    const { relay, url } = await socketRelay(closing);
    // The extension's own page asks for the relay list, out of reach of Playwright's routes.
    const key = join(work, "key.pem"), cert = join(work, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=data.tik-choco.com"], { stdio: "ignore" });
    const list = createSecureServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
      response.setHeader("access-control-allow-origin", "*");
      response.setHeader("content-type", "application/json");
      response.end(request.url === "/server/relays.json" ? JSON.stringify([url]) : "{}");
    });
    await new Promise(resolve => list.listen(0, "127.0.0.1", resolve));
    closing.push(async () => { list.closeAllConnections(); list.close(); });
    const open = async name => {
      const context = await chromium.launchPersistentContext(await mkdtemp(join(work, `${name}-`)), {
        channel: "chromium", locale: "en-US", viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true,
        args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--ignore-certificate-errors", "--disable-features=WebRtcHideLocalIpsWithMdns",
          `--host-resolver-rules=MAP data.tik-choco.com:443 127.0.0.1:${list.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`],
      });
      closing.push(() => context.close());
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
      const page = await context.newPage();
      await page.goto(`${new URL("/dashboard.html", worker.url()).href}`);
      return page;
    };
    const view = page => page.evaluate(async () => (await chrome.storage.session.get("listenTogether")).listenTogether);
    let host, guest;
    await step("both set up the extension", async () => {
      [host, guest] = await Promise.all([open("host"), open("guest")]);
      for (const page of [host, guest]) {
        await page.locator('input[name="global"][value="off"]').check();
        await page.locator('.consent-panel button[type="submit"]').click();
        await page.locator('.consent-panel button[type="submit"]').waitFor({ state: "detached" });
      }
    });
    await step("the host opens a listening room and the guest joins with its link", async () => {
      for (const page of [host, guest]) await page.locator(".listen-panel").waitFor({ timeout: 5000 }).catch(() => page.getByRole("tab", { name: /Friends/ }).or(page.getByRole("button", { name: /Friends/ })).first().click());
      await host.locator(".listen-panel > button.filled").click();
      const invite = await until("the host has an invite", () => host.evaluate(() => localStorage.getItem("tc-jukebox:listen-invite-display")));
      await guest.locator(".listen-join-form input").fill(invite);
      await guest.locator('.listen-join-form button[type="submit"]').click();
      const [theirs, ours] = [await until("the guest is in sync", async () => { const state = await view(guest); return state?.status === "synced" && state; }), await until("the host sees the guest", async () => { const state = await view(host); return state?.members.length === 1 && state; })];
      assert.equal(theirs.hostDid, ours.selfDid);
      assert.deepEqual(ours.members, [theirs.selfDid]);
      assert.notEqual(theirs.selfDid, ours.selfDid);
    });
    await step("the host's setting reaches the guest", async () => {
      await host.locator('.listen-panel input[role="switch"]').click();
      await until("the guest may control", async () => (await view(guest))?.guestControl === true);
    });
    await step("the guest leaves and the host's list is empty", async () => {
      await guest.locator(".listen-panel .actions button").first().click();
      await until("the host sees nobody", async () => (await view(host))?.members.length === 0);
      return `${relay.events} relay events`;
    });
  });
}

/** The script compares two builds; given one build twice, its "old" and "new" are both the commit under test. */
async function note({ dist }) {
  const script = await readFile(new URL("../tc-note/browser.mjs", import.meta.url));
  // run.mjs hashes the scripts of this directory only.
  return { ...await checkNote({ old: dist, new: dist }, "new-new"), script: { file: "interop/tc-note/browser.mjs", sha256: createHash("sha256").update(script).digest("hex") } };
}

export const ROOMS = {
  chat, guild, mistllm, linkai, vrmViewer, webP2p, livetail, jukebox, note,
  books: sharedModels({ settings: roomProvide => ({ "tc-books:onboarding-done": "1", ...llmSettings("tc-books:settings-v1")(roomProvide) }) }),
  news: sharedModels({ settings: roomProvide => ({ "tc-news:onboarding-done": "1", ...llmSettings("tc-news:provider-settings")(roomProvide) }) }),
  town: sharedModels({ settings: roomProvide => ({ "tc-town:onboarding-done": "1", ...llmSettings("tc-town:provider-settings")(roomProvide) }) }),
  streaming: sharedModels({ settings: llmSettings("tc-streaming:settings-v1") }),
  gdm: usesModel({ storage: { "gdm-world:home-onboarding:v1": "1" }, path: "#/settings",
    enter: page => page.getByText("AI translation", { exact: true }).click() }),
  music: usesModel({ kind: "music", shown: (page, model) => page.locator("select option", { hasText: model }).count() }),
};
