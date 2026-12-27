// Two isolated Chromium processes run the old and the new tc-meeting build against each other.
// The apps, mistlib and WebRTC are real. Replaced: the relays (mistseed's LocalRelays) and the AI
// service behind the provider (a small OpenAI-like server in this process).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { build } from "vite";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TIMEOUT = 60_000;
const QUIET_MS = 10_000;
const CONFIG = "tc-shared-llm-config-v1", SETTINGS = "tc-meeting:settings-v1", INBOX = "tc-shared-meeting-note-inbox-v1";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".wasm": "application/wasm", ".mp3": "audio/mpeg" };

/** `checkouts.old` and `checkouts.new` are built checkouts, `commits` their SHAs. Rejects on the first failure. */
export async function checkBrowsers({ checkouts, commits, work, log }) {
  const probe = join(work, "probe");
  const modules = join(checkouts.new, "node_modules/@tik-choco");
  await build({
    configFile: false, root: new URL("probe", import.meta.url).pathname, logLevel: "warn",
    resolve: { alias: {
      "@tik-choco/mistseed/node": join(modules, "mistseed/dist/node.js"),
      "@tik-choco/mistlib-web": join(modules, "mistlib-web"),
    } },
    build: { outDir: probe, emptyOutDir: true, target: "es2022", assetsDir: "probe-assets" },
  });

  // --- The one origin of all pages. The `build` cookie selects the version, so changing it is an update.
  const chats = [];
  const server = createServer(async (request, response) => {
    const cookies = Object.fromEntries((request.headers.cookie ?? "").split("; ").map(part => part.split("=")));
    const { pathname } = new URL(request.url, "http://localhost");
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const token = /token-[\w-]+/;
    if (pathname === "/fake/v1/audio/transcriptions") {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify({ text: `We agreed to verify ${cookies.token} on Monday.` }));
    }
    if (pathname === "/fake/v1/chat/completions") {
      const sent = Buffer.concat(body).toString(), about = token.exec(sent)?.[0];
      const chat = { n: chats.filter(chat => chat.token === about).length + 1, from: cookies.player, token: about, minutes: sent.includes("Produce Markdown meeting minutes") };
      chats.push(chat);
      const text = `## Overview\n\nanswer-${chat.n} about ${chat.token}`;
      response.setHeader("content-type", "text/event-stream");
      for (const content of text.match(/[\s\S]{1,12}/g)) response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      return response.end("data: [DONE]\n\n");
    }
    const [root, file] = pathname === "/probe" ? [probe, "index.html"]
      : pathname.startsWith("/probe-assets/") ? [probe, pathname]
      : [join(checkouts[cookies.build] ?? checkouts.old, "dist"), pathname === "/" ? "index.html" : pathname];
    try {
      const data = await readFile(join(root, normalize(join("/", file))));
      response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      response.setHeader("cache-control", "no-store");
      response.end(data);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const until = async (what, test) => {
    const deadline = Date.now() + TIMEOUT;
    for (;;) {
      const value = await test();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
      await sleep(100);
    }
  };
  const results = [];
  let chromiumVersion = "";

  // --- One player: a browser process of its own.
  async function open({ relays, browsers, token }, name, version) {
    const browser = await chromium.launch({ args: isolatedArgs(url) });
    browsers.push(browser);
    chromiumVersion = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US" });
    await relays.isolate(context, url);
    // Counts every WebSocket, including those LocalRelays answers.
    await context.addInitScript(() => {
      globalThis.__sockets = 0;
      globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
        construct(target, args) { globalThis.__sockets++; return Reflect.construct(target, args); },
      });
    });
    const cookie = (name, value) => context.addCookies([{ name, value, url }]);
    await cookie("player", name);
    await cookie("token", token);
    const page = await context.newPage();
    const player = { name, page, context, errors: [], outside: [], wasm: new Set() };
    page.on("pageerror", error => player.errors.push(String(error)));
    context.on("request", request => {
      const target = new URL(request.url());
      if (/^https?:$/.test(target.protocol) && target.origin !== new URL(url).origin) player.outside.push(target.href);
      if (target.pathname.endsWith(".wasm")) player.wasm.add(target.pathname);
    });
    player.links = () => page.evaluate(() => globalThis.__roomLinks.map(link => link.connectionState));
    player.use = async version => {
      await cookie("build", version);
      await page.goto("about:blank");
      await page.goto(player.meeting ? `${url}#/m/${player.meeting}` : url);
      await page.locator(".app-shell").waitFor();
      const { commit } = await page.evaluate(() => fetch("/version.json").then(response => response.json()));
      assert.equal(commit, commits[version], `${name} runs the ${version} build`);
    };
    // Written like another tab of the family would: the value, then the storage event.
    player.store = (config, settings) => page.evaluate(entries => {
      for (const [key, value] of entries) {
        const newValue = JSON.stringify(value);
        localStorage.setItem(key, newValue);
        dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
      }
    }, [[CONFIG, config], [SETTINGS, settings]]);
    await player.use(version);
    return player;
  }

  const upstream = { id: "upstream", label: "Fake AI", baseUrl: `${url}fake/v1`, apiKey: "dummy-key", models: ["dummy-chat", "dummy-stt"] };
  const config = (room, defaultModel) => ({
    v: 1, presets: [], defaultPresetId: "", network: { roomId: "" }, updatedAt: "2026-12-28T00:00:00.000Z",
    providers: [upstream, ...room ? [{ id: "room", label: "Room", baseUrl: `mist-network://${room}`, apiKey: "", models: ["dummy-chat"] }] : []],
    ...defaultModel && { defaultModel }, stt: { providerId: "upstream", model: "dummy-stt" },
  });
  const settings = provide => ({ tasks: {}, recentModels: [],
    roomProvide: provide ? { room: { enabled: true, shared: [{ providerId: "upstream", model: "dummy-chat" }] } } : {} });
  const consume = (player, room) => player.store(config(room, { providerId: "room", model: "dummy-chat" }), settings(false));
  const provide = (player, room) => player.store(config(room, { providerId: "upstream", model: "dummy-chat" }), settings(true));

  /** The app itself makes the meeting: it imports a recording, and the fake service transcribes it. */
  async function importMeeting(player, title) {
    const { page } = player;
    await page.locator(".import-card input[type=file]").setInputFiles({ name: "dummy.wav", mimeType: "audio/wav", buffer: tone() });
    await page.locator(".transcript-panel").waitFor({ timeout: TIMEOUT });
    player.meeting = decodeURIComponent(new URL(page.url()).hash.slice("#/m/".length));
    await until("the recording is transcribed", async () => (await saved(player)).segments.some(segment => segment.status === "done"));
    // The note dialog copies what the page shows when it opens.
    await until("the transcript is shown", async () => (await shown(player)).transcript.includes("We agreed"));
    await page.locator(".title-input").fill(title);
    await page.locator(".title-input").blur();
    await until("the title is saved", async () => (await saved(player)).meeting.title === title);
  }
  const saved = player => player.page.evaluate(id => new Promise((resolve, reject) => {
    const request = indexedDB.open("tc-meeting");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(["meetings", "segments", "audio"]);
      const meeting = tx.objectStore("meetings").get(id), segments = tx.objectStore("segments").getAll(), audio = tx.objectStore("audio").getAll();
      tx.oncomplete = () => { db.close(); resolve({ meeting: meeting.result, segments: segments.result, audioBytes: audio.result.map(blob => blob.size) }); };
    };
  }), player.meeting);
  const shown = async player => ({
    title: await player.page.locator(".title-input").inputValue(),
    transcript: await player.page.locator(".transcript-scroll").innerText(),
    summary: await player.page.locator(".summary-panel").innerText(),
  });

  /** One click must bring one answer that the provider's browser, not the consumer's, asked the AI service for. */
  async function ask(consumer, token) {
    const minutes = () => chats.filter(chat => chat.token === token && chat.minutes);
    const before = minutes().length;
    await consumer.page.locator(".summary-panel button.primary:enabled").click({ timeout: TIMEOUT });
    const summary = await until("the answer is saved", async () => {
      const text = (await saved(consumer)).meeting.summary?.text;
      const n = minutes()[before]?.n;
      return n && text?.includes(`answer-${n} `) && text;
    });
    const [answer, ...more] = minutes().slice(before);
    assert.deepEqual(more, []);
    assert.equal(answer.from, "provider");
    await until("the answer is shown", async () => (await shown(consumer)).summary.includes(`answer-${answer.n} about ${token}`));
    return JSON.stringify(summary.split("\n").at(-1));
  }
  const connected = (...players) => Promise.all(players.map(player =>
    until(`${player.name} has a WebRTC link`, async () => (await player.links()).includes("connected"))));
  const apart = (...players) => Promise.all(players.map(player =>
    until(`${player.name} has no WebRTC link`, async () => !(await player.links()).includes("connected"))));

  /** Sends only the transcript to the note inbox, through the app's dialog. */
  async function sendNote(player) {
    const { page } = player;
    await page.locator(".note-share-trigger").click();
    await page.locator(".note-share-dialog").getByRole("checkbox", { name: "Transcript", exact: true }).check();
    await page.locator(".note-share-dialog button.primary:enabled").click();
    await page.locator(".note-share-dialog .notice.success").waitFor({ timeout: TIMEOUT });
    await page.locator(".note-share-dialog button").last().click();
    return (await inbox(player)).at(-1);
  }
  const inbox = player => player.page.evaluate(key => JSON.parse(localStorage.getItem(key)).meta.items, INBOX);
  async function readCid({ page }, cid) {
    await page.goto(`${url}probe`);
    await page.waitForFunction(() => globalThis.readCid);
    return page.evaluate(cid => globalThis.readCid(cid).catch(() => null), cid);
  }

  async function scenario(name, run) {
    const steps = [], lines = [], browsers = [], relays = new LocalRelays(), players = [], room = `check-${crypto.randomUUID()}`, token = `token-${crypto.randomUUID()}`;
    const result = { name, ok: false, steps };
    results.push(result);
    const step = async (what, work) => {
      const started = Date.now();
      try {
        const detail = await work();
        for (const { name, errors } of players) assert.deepEqual(errors, [], `uncaught errors of ${name}`);
        steps.push({ step: what, ok: true, ms: Date.now() - started, ...detail && { detail } });
        lines.push(`PASS ${what} (${Date.now() - started} ms)${detail ? `: ${detail}` : ""}`);
      } catch (error) {
        const links = await Promise.all(players.map(async player => `${player.name} [${await player.links().catch(() => "?")}]`));
        steps.push({ step: what, ok: false, ms: Date.now() - started, detail: String(error) });
        lines.push(`FAIL ${what} (${Date.now() - started} ms): ${error}\n     links ${links.join(", ")}; ${relays.events} relay events; page errors ${JSON.stringify(players.map(player => player.errors))}`);
        throw error;
      }
    };
    const join = async (name, version) => { const player = await open({ relays, browsers, token }, name, version); players.push(player); return player; };
    try {
      await run({ step, join, relays, room, token });
      await step("nothing but the app and the local relays was reached, with one engine per build", () => {
        assert.deepEqual([...relays.blocked], []);
        for (const player of players) for (const target of player.outside) assert.match(target, /\/relays\.json$/);
        for (const player of players) assert.ok([...player.wasm].filter(path => !path.startsWith("/probe-assets/")).length <= 1);
      });
      result.ok = true;
    } catch (error) {
      if (steps.every(step => step.ok)) lines.push(`FAIL ${error}`);
    } finally {
      log(`\n# ${name}\n${lines.join("\n")}`);
      await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
    }
  }

  // Each scenario has its own browsers, relays, room and token, so they run at the same time.
  const running = [];
  try {
    for (const consumerVersion of ["old", "new"]) for (const providerVersion of ["old", "new"]) {
      running.push(scenario(`consumer ${consumerVersion}, provider ${providerVersion}`, async ({ step, join, relays, room, token }) => {
        const consumer = await join("consumer", consumerVersion), provider = await join("provider", providerVersion);
        await step("the consumer imports a recording", async () => {
          await consumer.store(config(), settings(false));
          await importMeeting(consumer, `Meeting ${token}`);
        });
        await step("AI answer through the room", async () => {
          await provide(provider, room);
          await consume(consumer, room);
          await connected(consumer, provider);
          return ask(consumer, token);
        });
        await step("the consumer leaves", async () => {
          await consumer.store(config(), settings(false));
          await apart(consumer, provider);
        });
        await step("the consumer enters again and gets an answer", async () => {
          await consume(consumer, room);
          await connected(consumer, provider);
          return ask(consumer, token);
        });
        await step("the provider leaves", async () => {
          await provider.store(config(), settings(false));
          await apart(consumer, provider);
        });
        await step("the provider enters again and the consumer gets an answer", async () => {
          await provide(provider, room);
          await connected(consumer, provider);
          return ask(consumer, token);
        });
        for (const [reloaded, other] of [[consumer, provider], [provider, consumer]]) {
          await step(`the ${reloaded.name} reloads, returns by itself, and the consumer gets an answer`, async () => {
            const before = (await other.links()).length;
            await reloaded.page.reload();
            await connected(reloaded);
            // The old link can look connected for a while on the other side.
            await until(`${other.name} has a new WebRTC link`, async () => (await other.links()).slice(before).includes("connected"));
            return ask(consumer, token);
          });
        }
        assert.ok(relays.events > 0);
      }));
    }

    running.push(scenario("update from old to new on the same origin", async ({ step, join, room, token }) => {
      const consumer = await join("consumer", "old"), provider = await join("provider", "old");
      let before, item;
      await step("the old build saves a meeting, an AI summary, settings and a note with a CID", async () => {
        await consumer.store(config(), settings(false));
        await importMeeting(consumer, `Meeting ${token}`);
        await provide(provider, room);
        await consume(consumer, room);
        await connected(consumer, provider);
        const answer = await ask(consumer, token);
        item = await sendNote(consumer);
        assert.match(item.cid, /^baf/);
        assert.equal(item.text, undefined);
        // Written in the background; a later write would look like a change made by the update.
        await until("the live notes are saved", async () => (await saved(consumer)).meeting.liveNotes);
        before = await snapshot();
        return `${answer}, CID ${item.cid}, audio ${before.saved.audioBytes} bytes`;
      });
      async function snapshot() {
        return { saved: await saved(consumer), shown: await shown(consumer),
          stored: await consumer.page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [CONFIG, SETTINGS, INBOX]) };
      }
      await step("the new build shows the same meeting, summary and settings, and rewrites none of them", async () => {
        await consumer.use("new");
        await until("the summary is shown", async () => (await shown(consumer)).summary.includes("answer-"));
        const after = await snapshot();
        assert.deepEqual(after, before);
        assert.ok(after.shown.title.includes(token) && after.shown.transcript.includes(token));
      });
      await step("the updated consumer gets an answer from the old provider", async () => {
        await connected(consumer);
        return ask(consumer, token);
      });
      await step("the updated provider keeps its sharing settings and answers", async () => {
        const links = (await consumer.links()).length;
        await provider.use("new");
        await connected(provider);
        await until("consumer has a new WebRTC link", async () => (await consumer.links()).slice(links).includes("connected"));
        return ask(consumer, token);
      });
      await step("the new build reads the CID that the old build saved, without any peer", async () => {
        const text = await readCid(consumer, item.cid);
        assert.ok(text?.includes(token));
        assert.deepEqual(await consumer.links(), []);
        return `${text.length} characters`;
      });
      await step("control: a browser without the data cannot read that CID", async () => {
        const stranger = await join("stranger", "new");
        assert.equal(await readCid(stranger, item.cid), null);
      });
    }));

    for (const version of ["old", "new"]) {
      running.push(scenario(`sending a note only, ${version}`, async ({ step, join, relays, room, token }) => {
        const consumer = await join("consumer", version);
        const traffic = async () => ({ sockets: await consumer.page.evaluate(() => globalThis.__sockets), links: (await consumer.links()).length,
          relayEvents: relays.events, outsideRequests: consumer.outside.length });
        await step(`no connection starts in the ${QUIET_MS / 1000} s after sending, and the text is in the note itself`, async () => {
          await consumer.store(config(), settings(false));
          await importMeeting(consumer, `Meeting ${token}`);
          const item = await sendNote(consumer);
          await sleep(QUIET_MS);
          const counted = await traffic();
          assert.deepEqual(counted, { sockets: 0, links: 0, relayEvents: 0, outsideRequests: 0 });
          assert.equal(item.cid, "");
          assert.ok(item.text.includes(token));
          return JSON.stringify(counted);
        });
        await step("control: the same counters see the connection once a room is used", async () => {
          await consume(consumer, room);
          await until("the counters move", async () => { const { sockets, relayEvents, outsideRequests } = await traffic(); return sockets && relayEvents && outsideRequests; });
          return JSON.stringify(await traffic());
        });
      }));
    }
    await Promise.all(running);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  return { ok: results.every(result => result.ok), chromium: chromiumVersion, scenarios: results };
}

/** Two seconds of a 220 Hz tone as a WAV file. */
function tone(rate = 16_000, seconds = 2) {
  const samples = rate * seconds, wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i / rate * 220 * 2 * Math.PI) * 12_000), 44 + i * 2);
  return wav;
}
