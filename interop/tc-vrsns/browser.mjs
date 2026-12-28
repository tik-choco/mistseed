// Pairs of isolated Chromium processes use one unmodified tc-vrsns build with each other.
// The app, mistlib and WebRTC are real. Replaced: the relays (mistseed's LocalRelays) and the
// microphones (Chromium's fake device, playing another tone for each player).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TIMEOUT = 30_000;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
const TONES = { alice: 600, bob: 1100 };
/** Loudest allowed level of a silent sound, and quietest allowed level of a heard tone (dB). */
const SILENT = -90, HEARD = -60;

/**
 * `dist` is the built app. Every scenario runs in browsers and a room of its own, all at the same time.
 * `ok` covers the scenarios; `defects` tells which known faults of the build were seen again.
 */
export async function checkBrowsers({ dist, work, log }) {
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const file = pathname === "/" ? "index.html" : pathname;
    try {
      const data = await readFile(join(dist, normalize(join("/", file))));
      // The headers of the app's own preview server.
      response.setHeader("cross-origin-opener-policy", "same-origin");
      response.setHeader("cross-origin-embedder-policy", "require-corp");
      response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      response.end(data);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  for (const [name, hz] of Object.entries(TONES)) await writeFile(join(work, `${name}.wav`), tone(hz));
  try {
    // allSettled: every scenario closes its browsers before the server goes.
    const runs = await Promise.allSettled(Object.entries({ ...SCENARIOS, ...DEFECTS }).map(([name, run]) => play({ name, run, url, work, log })));
    for (const { reason } of runs) if (reason) throw reason;
    const all = runs.map(({ value }) => value), checks = all.filter(({ name }) => name in SCENARIOS);
    return {
      ok: checks.every(({ ok }) => ok) && all.every(({ error }) => !error),
      chromium: all[0].chromium, wasm: [...new Set(all.flatMap(({ wasm }) => wasm))],
      scenarios: checks, defects: all.filter(({ name }) => name in DEFECTS),
    };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function play({ name: scenario, run, url, work, log }) {
  const relays = new LocalRelays(), browsers = [], steps = [], players = [], wasm = new Set(), lines = [];
  const room = `check-${randomUUID()}`, elsewhere = `check-${randomUUID()}`;
  let chromiumVersion = "";

  const until = async (what, test, timeout = TIMEOUT) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const value = await test();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
      await sleep(100);
    }
  };

  // --- One player: a browser process of its own, used through the keyboard and the app's buttons.
  async function open(name, room) {
    const browser = await chromium.launch({ args: [...isolatedArgs(url), "--enable-unsafe-swiftshader",
      "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${join(work, `${name}.wav`)}`] });
    browsers.push(browser);
    chromiumVersion = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 1280, height: 720 } });
    await relays.isolate(context, url);
    await context.addInitScript(name => {
      localStorage.setItem("vrsns.profileName", name);
      // three.js reports its scenes here (made for its devtools), so the build needs no test hook.
      globalThis.__THREE_DEVTOOLS__ = new EventTarget();
      globalThis.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
        if (detail.isScene) globalThis.__scene ??= detail;
      });
      // The chat removes its lines after 10 seconds; keep them all.
      globalThis.__chat = [];
      new MutationObserver(changes => {
        for (const { addedNodes } of changes) for (const node of addedNodes) {
          if (node.classList?.contains("chat-message")) globalThis.__chat.push(node.textContent);
        }
      }).observe(document, { childList: true, subtree: true });
    }, name);
    const page = await context.newPage();
    const player = { name, page, errors: [], console: [] };
    page.on("pageerror", error => player.errors.push(String(error)));
    page.on("console", message => {
      if (!/Unknown event type|NostrStats/.test(message.text())) player.console.push(`${new Date().toISOString()} ${message.text()}`);
    });
    page.on("response", response => { if (response.url().endsWith(".wasm")) wasm.add(new URL(response.url()).pathname); });
    await page.goto(`${url}?roomId=${encodeURIComponent(room)}`);
    return player;
  }

  const links = ({ page }) => page.evaluate(() => globalThis.__roomLinks.map(link => link.connectionState));
  const chat = ({ page }) => page.evaluate(() => globalThis.__chat);
  const mark = async player => (await chat(player)).length;
  const says = (player, line, from = 0) => until(`${player.name} shows "${line}"`, async () => (await chat(player)).slice(from).includes(line));
  /** Where the page draws its own avatar and those of the others. Only loaded avatars count. */
  const drawn = ({ page }) => page.evaluate(() => {
    const avatar = object => object.children.some(child => child.name === "VRMHumanoidRig");
    const at = ({ position: { x, y, z } }) => [x, y, z];
    const children = globalThis.__scene?.children ?? [];
    return {
      own: children.filter(avatar).map(at)[0],
      others: children.filter(child => child.visible && child.children.some(avatar)).map(at),
    };
  });
  const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
  const voices = ({ page }) => page.locator("#remote-audio-container audio").count();
  /** What the audio elements of the page play: the strongest frequency and its level. */
  const sound = ({ page }) => page.evaluate(async () => {
    const elements = [...document.querySelectorAll("#remote-audio-container audio")];
    if (elements.length !== 1) return { elements: elements.length };
    const [element] = elements, context = globalThis.__listener ??= new AudioContext();
    if (element.__analyser === undefined) {
      element.__analyser = context.createAnalyser();
      Object.assign(element.__analyser, { fftSize: 8192, smoothingTimeConstant: 0 });
      context.createMediaStreamSource(element.srcObject).connect(element.__analyser);
    }
    const before = element.currentTime;
    await new Promise(resolve => setTimeout(resolve, 400));
    const bins = new Float32Array(element.__analyser.frequencyBinCount);
    element.__analyser.getFloatFrequencyData(bins);
    let top = 0;
    bins.forEach((value, i) => { if (value > bins[top]) top = i; });
    return { elements: 1, context: context.state, playing: !element.paused && element.currentTime > before,
      hz: Math.round(top * context.sampleRate / 8192), db: Number.isFinite(bins[top]) ? Math.round(bins[top]) : -999 };
  });
  const hears = async (player, from) => {
    let last;
    await until(`${player.name} hears ${from.name}`, async () => {
      last = await sound(player);
      return last.playing && last.db > HEARD && Math.abs(last.hz - TONES[from.name]) < 30;
    }).catch(error => { throw new Error(`${error.message}; last ${JSON.stringify(last)}`); });
    return `${player.name} hears ${last.hz} Hz at ${last.db} dB`;
  };
  /** Silent for two seconds, whether or not there is an audio element. */
  const hearsNothing = async player => {
    const quiet = value => value.elements === 0 || value.context === "running" && value.db < SILENT;
    await until(`${player.name} hears nothing`, async () => quiet(await sound(player)));
    for (let i = 0; i < 5; i++) {
      const value = await sound(player);
      assert.ok(quiet(value), `${player.name} hears nothing: ${JSON.stringify(value)}`);
    }
  };

  async function meet(...pair) {
    for (const player of pair) {
      await until(`${player.name} has a WebRTC link`, async () => (await links(player)).includes("connected"));
      await until(`${player.name} draws both avatars`, async () => { const { own, others } = await drawn(player); return own && others.length === 1; });
    }
  }
  let messages = 0;
  async function talk(from, to) {
    const text = `message ${++messages} from ${from.name}`;
    await from.page.keyboard.press("Enter");
    await from.page.locator("#chat-container.active #chat-input").fill(text);
    await from.page.keyboard.press("Enter");
    await says(to, `${from.name}: ${text}`);
    await sleep(500);
    assert.equal((await chat(to)).filter(line => line.endsWith(text)).length, 1, `${to.name} shows it once`);
    await closeChat(from);
  }
  async function closeChat({ page }) {
    if (await page.locator("#chat-container.active").count()) await page.locator("#chat-input").press("Escape");
    await page.locator("#chat-container:not(.active)").waitFor();
  }
  /** `from` walks; `to` must see the walk and then the place where it ended. */
  async function walk(from, to) {
    const start = (await drawn(from)).own;
    const seen = await until(`${to.name} sees ${from.name} standing at ${start}`, async () =>
      (await drawn(to)).others.find(place => distance(start, place) < 0.3));
    await from.page.keyboard.down("w");
    await until(`${from.name} walks`, async () => distance((await drawn(from)).own, start) > 2);
    await from.page.keyboard.up("w");
    let own, other;
    await until(`${to.name} sees where ${from.name} went`, async () => {
      own = (await drawn(from)).own;
      other = (await drawn(to)).others[0];
      return other && distance(own, other) < 0.1;
    });
    assert.ok(distance(other, seen) > 1.5, "the avatar moved");
    return `${from.name} walked ${distance(start, own).toFixed(2)} m, seen ${distance(own, other).toFixed(3)} m off`;
  }
  const microphone = async (player, state) => {
    await player.page.keyboard.press("v");
    await player.page.locator("#mic-indicator .status-label", { hasText: `Voice: ${state}` }).waitFor();
  };
  /** Changes the room the way a user does; the app has no other way to leave one. */
  async function enter(player, room) {
    const { page } = player, from = await mark(player);
    await page.keyboard.press("Escape");
    await page.locator("#main-menu.open #menu-room").click();
    await page.locator("#room-id-input").fill(room);
    await page.locator("#btn-room-enter").click();
    await says(player, `System: Entered room: ${room}`, from);
    assert.equal(new URL(page.url()).searchParams.get("roomId"), room);
    await page.locator("#room-close").click();
    if (await page.locator("#main-menu.open").count()) await page.keyboard.press("Escape");
    await page.locator("#main-menu:not(.open)").waitFor({ state: "attached" });
  }
  async function gone(player, other, from) {
    await says(player, `System: ${other.name} left`, from);
    await until(`${player.name} has no trace of ${other.name}`, async () =>
      (await drawn(player)).others.length === 0 && await voices(player) === 0 && !(await links(player)).includes("connected"));
  }

  const step = async (name, run) => {
    const started = Date.now();
    const notes = [await run()].flat().filter(Boolean);
    for (const player of players) assert.deepEqual(player.errors, [], `uncaught errors of ${player.name}`);
    steps.push({ name, ms: Date.now() - started, ...notes.length && { notes } });
    lines.push(`PASS ${name} (${Date.now() - started} ms)`, ...notes.map(note => `     ${note}`));
  };
  const result = { name: scenario, ok: true };
  try {
    let alice, bob;
    await step("both enter the room named in ?roomId=", async () => {
      players.push(...await Promise.all([open("alice", room), open("bob", room)]));
      [alice, bob] = players;
      await Promise.all([says(alice, "System: Connected to room"), says(bob, "System: Connected to room")]);
      await meet(alice, bob);
      // The line shows the node ID when the first packet that arrives carries no name.
      for (const player of players) {
        assert.equal((await chat(player)).filter(line => /^System: (alice|bob|user-[\w-]+) joined$/.test(line)).length, 1, `${player.name} sees one other join`);
      }
    });
    const reproduced = await run({ alice, bob, room, elsewhere, step, until, chat, mark, links, drawn, voices, says, sound, hears, hearsNothing, meet, talk, walk, microphone, enter, gone, closeChat, players });
    if (reproduced !== undefined) result.reproduced = reproduced;
  } catch (error) {
    Object.assign(result, { ok: false, error: error.message });
    lines.push(`FAIL ${error.message}`);
    for (const player of players) {
      lines.push(`--- ${player.name}: links ${JSON.stringify(await links(player).catch(() => "page unavailable"))}, errors ${JSON.stringify(player.errors)}`);
      lines.push(...player.console.slice(-40).map(line => `    ${line}`));
    }
  } finally {
    await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
  }
  // The scenarios run side by side; each is reported as one block.
  log([`\n${scenario}`, ...lines, ...result.reproduced === undefined ? [] : [`KNOWN DEFECT ${result.reproduced ? "seen again" : "NOT seen"}`]].join("\n"));
  return { ...result, chromium: chromiumVersion, wasm: [...wasm], relayEvents: relays.events, blocked: [...relays.blocked], steps };
}

const SCENARIOS = {
  "chat, position, voice, reload, leaving": async ({ alice, bob, step, chat, mark, links, says, voices, hears, hearsNothing, until, meet, talk, walk, microphone, gone, players }) => {
    await step("chat, both ways", async () => { await talk(alice, bob); await talk(bob, alice); });
    await step("position, both ways", async () => [await walk(alice, bob), await walk(bob, alice)]);
    await step("microphones on, both ways", async () => {
      assert.deepEqual([await voices(alice), await voices(bob)], [0, 0], "no sound before");
      await microphone(alice, "Active");
      const first = await hears(bob, alice);
      assert.equal(await voices(alice), 0, "bob is not heard yet");
      await microphone(bob, "Active");
      return [first, await hears(alice, bob)];
    });
    await step("mute and unmute", async () => {
      await microphone(alice, "Muted");
      await hearsNothing(bob);
      await microphone(alice, "Active");
      return hears(bob, alice);
    });
    for (const [reloaded, other] of [[bob, alice], [alice, bob]]) {
      await step(`${reloaded.name} reloads`, async () => {
        const before = (await links(other)).length;
        await reloaded.page.reload();
        await says(reloaded, "System: Connected to room");
        await until(`${other.name} has a new WebRTC link`, async () => (await links(other)).slice(before).includes("connected"));
        await meet(reloaded, other);
        const heard = [await hears(reloaded, other)];
        // A reload ends the capture; the app starts muted.
        await hearsNothing(other);
        await microphone(reloaded, "Active");
        heard.push(await hears(other, reloaded));
        await talk(reloaded, other);
        await talk(other, reloaded);
        return [...heard, await walk(reloaded, other), await walk(other, reloaded)];
      });
    }
    await step("bob closes the page", async () => {
      const from = await mark(alice);
      await bob.page.close();
      players.splice(players.indexOf(bob), 1);
      await gone(alice, bob, from);
    });
  },

  "voice after entering the room again": async ({ alice, bob, room, elsewhere, step, chat, mark, drawn, voices, hears, hearsNothing, meet, talk, walk, microphone, enter, gone, closeChat }) => {
    const leave = async () => {
      const from = await mark(bob);
      await enter(alice, elsewhere);
      await gone(bob, alice, from);
    };
    await step("microphones on, both ways", async () => {
      await microphone(alice, "Active");
      await microphone(bob, "Active");
      return [await hears(bob, alice), await hears(alice, bob)];
    });
    await step("alice leaves for another room", async () => {
      await leave();
      assert.deepEqual([(await drawn(alice)).others.length, await voices(alice)], [0, 0]);
      // Nothing may cross between the rooms.
      const from = await mark(alice);
      await bob.page.keyboard.press("Enter");
      await bob.page.locator("#chat-input").fill("only for the first room");
      await bob.page.keyboard.press("Enter");
      await closeChat(bob);
      await sleep(3000);
      assert.deepEqual((await chat(alice)).slice(from), []);
    });
    await step("alice comes back with the microphone still on", async () => {
      await enter(alice, room);
      await meet(alice, bob);
      const heard = [await hears(bob, alice), await hears(alice, bob)];
      await talk(alice, bob);
      await talk(bob, alice);
      return [...heard, await walk(alice, bob)];
    });
    await step("alice leaves and comes back muted, then unmutes", async () => {
      await microphone(alice, "Muted");
      await leave();
      await enter(alice, room);
      await meet(alice, bob);
      const heard = await hears(alice, bob);
      await hearsNothing(bob);
      await microphone(alice, "Active");
      return [heard, await hears(bob, alice)];
    });
  },
};

/** Each brings the app to the fault and returns whether it is there. Nothing else may go wrong on the way. */
const DEFECTS = {
  "a muted microphone is heard by whoever connects next": async ({ alice, bob, step, says, sound, hears, hearsNothing, meet, microphone }) => {
    await step("alice turns the microphone on and mutes it", async () => {
      await microphone(alice, "Active");
      await hears(bob, alice);
      await microphone(alice, "Muted");
      await hearsNothing(bob);
    });
    return heardAfterReload({ alice, bob, step, says, sound, meet }, "Muted");
  },
  "a microphone unmuted after entering again is silent for whoever connects next": async ({ alice, bob, room, elsewhere, step, mark, says, sound, hears, meet, microphone, enter, gone }) => {
    await step("alice enters again muted and unmutes", async () => {
      await microphone(alice, "Active");
      await hears(bob, alice);
      await microphone(alice, "Muted");
      const from = await mark(bob);
      await enter(alice, elsewhere);
      await gone(bob, alice, from);
      await enter(alice, room);
      await meet(alice, bob);
      await microphone(alice, "Active");
      return hears(bob, alice);
    });
    return !await heardAfterReload({ alice, bob, step, says, sound, meet }, "Active");
  },
};

async function heardAfterReload({ alice, bob, step, says, sound, meet }, shown) {
  let heard;
  await step("bob reloads", async () => {
    await bob.page.reload();
    await says(bob, "System: Connected to room");
    await meet(bob, alice);
    // Ten seconds; in the scenarios a working connection is heard at once.
    const samples = [];
    while (samples.length < 20) { samples.push(await sound(bob)); await sleep(100); }
    const tones = samples.filter(({ db, hz }) => db > HEARD && Math.abs(hz - TONES.alice) < 30);
    const silent = samples.filter(({ elements, db }) => elements === 0 || db < SILENT);
    assert.ok(tones.length > 10 || silent.length === samples.length, `neither heard nor silent: ${JSON.stringify(samples)}`);
    heard = tones.length > 10;
    assert.equal(await alice.page.locator("#mic-indicator .status-label").textContent(), `Voice: ${shown}`);
    return `alice's page shows "Voice: ${shown}"; bob ${heard ? `hears ${tones.at(-1).hz} Hz at ${tones.at(-1).db} dB` : "hears nothing"}`;
  });
  return heard;
}

/** Ten seconds of a sine, a whole number of periods, as 16-bit mono WAV. Chromium repeats it. */
function tone(hz, rate = 48_000, seconds = 10) {
  const samples = rate * seconds, wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(12_000 * Math.sin(2 * Math.PI * hz * i / rate)), 44 + i * 2);
  return wav;
}
