// Checks that tc-note keeps every character entered while a peer has the same note open, in two Chromium processes,
// and in the block it was entered in when the peer adds or removes blocks.
//   node interop/tc-note/typing.mjs <dist> [rounds]
// The kinds of input are shared out among three pairs of browsers that run at the same time (about a minute).
// Prints one line of JSON per kind of input, and exits with 1 when any text was lost or misplaced.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { isolatedArgs, LocalRelays } from "../../dist/testing.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
if (!process.argv[2]) throw new Error("Usage: node interop/tc-note/typing.mjs <dist> [rounds]");
const dist = resolve(process.argv[2]), rounds = Number(process.argv[3] ?? 6);

async function until(what, test, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(50);
  }
}

const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  const data = await readFile(join(dist, path === "/" ? "index.html" : path)).catch(() => undefined);
  if (!data) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": path === "/" ? "text/html" : TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
  response.end(data);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const browsers = [];

async function start(name, relays, folder, errors) {
  const browser = await chromium.launch({ args: isolatedArgs(url) });
  browsers.push(browser);
  const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", viewport: { width: 1280, height: 800 } });
  await relays.isolate(context, url);
  await context.addInitScript(folder => {
    const seed = { "tc-note:onboarding-done": "1", "tc-note:folders": JSON.stringify([folder]) };
    for (const [key, value] of Object.entries(seed)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, folder);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(`${name}: ${error}`));
  await page.goto(url);
  return { name, page, cdp: await context.newCDPSession(page) };
}

const index = page => page.evaluate(() => JSON.parse(localStorage.getItem("tc-note:index") ?? "[]"));
const text = page => page.evaluate(() => document.querySelector(".block-editor")?.textContent ?? "");
const linked = page => until("the peers are linked", () => page.evaluate(() => (globalThis.__roomLinks ?? []).some(link => link.connectionState === "connected")));
async function newBlock({ page }) {
  await page.locator(".block-add, .block-row .block-empty").last().click();
  await page.locator(".cm-content").last().waitFor();
}
const blur = ({ page }) => page.evaluate(() => document.activeElement?.blur());
const paste = ({ page }, value) => page.evaluate(value => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", value);
  document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, value);
/** Composes the reading letter by letter, then commits the converted text, as an IME does. */
async function convert({ cdp }, reading, result) {
  for (let end = 1; end <= reading.length; end++) {
    await cdp.send("Input.imeSetComposition", { text: reading.slice(0, end), selectionStart: end, selectionEnd: end });
  }
  await cdp.send("Input.insertText", { text: result });
}

// Each enters text into a new block and returns the pieces that both browsers must then show.
const inputs = {
  "keys without pauses": async player => {
    const value = `keys-${randomUUID()}`;
    await player.page.keyboard.type(value);
    return [value];
  },
  "keys without pauses, then blur": async player => {
    const value = `blur-${randomUUID()}`;
    await player.page.keyboard.type(value);
    await blur(player);
    return [value];
  },
  "inserted text in quick pieces": async player => {
    const parts = Array.from({ length: 8 }, () => randomUUID().slice(0, 6));
    for (const part of parts) await player.page.keyboard.insertText(part);
    return [parts.join("")];
  },
  "one paste": async player => {
    const value = `paste-${randomUUID()}`;
    await paste(player, value);
    return [value];
  },
  "keys, a paste, then keys": async player => {
    const [head, middle, tail] = Array.from({ length: 3 }, () => randomUUID().slice(0, 8));
    await player.page.keyboard.type(head);
    await paste(player, middle);
    await player.page.keyboard.type(tail);
    return [head + middle + tail];
  },
  "a paste of several blocks, then keys": async player => {
    const [head, first, second, tail] = Array.from({ length: 4 }, () => randomUUID().slice(0, 8));
    await player.page.keyboard.type(head);
    await paste(player, `${first}\n\n${second}`);
    await player.page.keyboard.type(tail);
    return [head + first, second + tail];
  },
  "Enter between keys": async player => {
    const [first, second] = [randomUUID(), randomUUID()];
    await player.page.keyboard.type(first);
    await player.page.keyboard.press("Enter");
    await player.page.keyboard.type(second);
    return [first, second];
  },
  "one conversion": async player => {
    const id = randomUUID().slice(0, 6);
    await player.page.keyboard.insertText(id);
    await sleep(300);
    await convert(player, "にほんご", "日本語");
    return [`${id}日本語`];
  },
  "conversions one after another": async player => {
    const id = randomUUID().slice(0, 6);
    await player.page.keyboard.type(id);
    await convert(player, "にほんご", "日本語");
    await convert(player, "にゅうりょく", "入力");
    await convert(player, "かくてい", "確定");
    return [`${id}日本語入力確定`];
  },
};

const rows = ({ page }) => page.evaluate(() => Array.from(document.querySelectorAll(".block-row"),
  row => row.querySelector(".cm-content, .block")?.textContent.trim() ?? ""));
/** Selects the block with this text and deletes it. */
async function removeBlock({ page }, value) {
  const block = page.locator(".block-row", { hasText: value }).locator(".block");
  await block.click(); // a Shift+click selects from the block that was clicked last
  await blur({ page });
  await block.click({ modifiers: ["Shift"] });
  await sleep(200); // the key is handled by an effect that runs after the next paint
  await page.keyboard.press("Delete");
}

/** Drags the block with this text to below the other one, by its handle. */
async function moveBlock({ page }, value, target) {
  const row = text => page.locator(".block-row", { hasText: text });
  // The page must not scroll once the button is down: the browser would then start no drag.
  await row(target).evaluate(element => element.scrollIntoView({ block: "center" }));
  await row(value).hover();
  const { height } = await row(target).boundingBox();
  await row(value).locator(".block-drag-handle").dragTo(row(target), { targetPosition: { x: 60, y: height - 2 } });
}

/** What the peer does meanwhile. Each gets a block that the writer is typing in and returns how the note is wrong. */
const changes = {
  "the peer adds and then removes a line above": async (writer, peer) => {
    const [head, above, first, second] = ["mine-", "above-", "", ""].map(start => start + randomUUID().slice(0, 18));
    await newBlock(writer);
    await writer.page.keyboard.type(`${head}|`, { delay: 40 });
    await writer.page.keyboard.press("ArrowLeft"); // the caret must stay where it is, too
    await until("the peer has the block", async () => (await rows(peer)).includes(`${head}|`));
    await writer.page.evaluate(() => { document.activeElement.dataset.same = "yes"; });
    const position = async () => (await rows(writer)).findIndex(row => row.startsWith(head));
    const start = await position();
    await Promise.all([writer.page.keyboard.type(first, { delay: 100 }), (async () => {
      await peer.page.locator('.block-row[data-index="0"] .block').click();
      await peer.page.keyboard.press("End");
      await peer.page.keyboard.press("Enter");
      await peer.page.keyboard.type(above, { delay: 40 });
      await blur(peer);
    })()]);
    await until("the line is above", async () => (await rows(writer)).includes(above) && await position() === start + 1);
    await writer.page.keyboard.type("+");
    await Promise.all([writer.page.keyboard.type(second, { delay: 100 }), removeBlock(peer, above)]);
    await until("the line is gone", async () => !(await rows(writer)).includes(above) && await position() === start);
    await writer.page.keyboard.type("!");
    await sleep(500);
    const expected = `${head}${first}+${second}!|`;
    const [mine, theirs] = await Promise.all([rows(writer), rows(peer)]);
    const same = await writer.page.evaluate(() => document.activeElement?.dataset.same === "yes");
    if (!same || !mine.includes(expected) || JSON.stringify(mine) !== JSON.stringify(theirs)) return { expected, same, mine, theirs };
  },
  "the peer moves the block being edited, then the one above it": async (writer, peer) => {
    const [above, head, below, first, second, third] = ["above-", "mine-", "below-", "", "", ""].map(start => start + randomUUID().slice(0, 12));
    await newBlock(writer);
    for (const [i, value] of [above, head, below].entries()) {
      if (i) await writer.page.keyboard.press("Enter");
      await writer.page.keyboard.type(value, { delay: 40 });
    }
    await writer.page.keyboard.press("Home");
    await writer.page.keyboard.press("ArrowUp");
    await writer.page.keyboard.press("End");
    await until("the peer has all three", async () => { const shown = await rows(peer); return [above, head, below].every(value => shown.includes(value)); });
    const order = async () => (await rows(writer)).map(row => [above, head, below].find(value => row.startsWith(value))).filter(Boolean).join();
    await Promise.all([writer.page.keyboard.type(first, { delay: 100 }), moveBlock(peer, head, below)]);
    await until("the block has moved", async () => await order() === [above, below, head].join());
    await writer.page.keyboard.type(second, { delay: 40 });
    await Promise.all([writer.page.keyboard.type(third, { delay: 100 }), moveBlock(peer, above, head)]);
    await until("the block above has moved", async () => await order() === [below, head, above].join());
    await writer.page.keyboard.type("!");
    await sleep(500);
    const expected = [below, `${head}${first}${second}${third}!`, above];
    const [mine, theirs] = (await Promise.all([rows(writer), rows(peer)])).map(shown => shown.slice(-3));
    if ([mine, theirs].some(shown => JSON.stringify(shown) !== JSON.stringify(expected))) return { expected, mine, theirs };
  },
  "the peer presses Enter above the empty block being edited, and both type": async (writer, peer) => {
    const [above, theirs, mine] = ["above-", "theirs-", "mine-"].map(start => start + randomUUID().slice(0, 18));
    await newBlock(writer);
    await writer.page.keyboard.type(above, { delay: 40 });
    await writer.page.keyboard.press("Enter");
    await until("the peer has both", async () => (await rows(peer)).at(-2) === above);
    await peer.page.locator(".block-row", { hasText: above }).locator(".block").click();
    await peer.page.keyboard.press("End");
    await peer.page.keyboard.press("Enter");
    await until("the line is there", async () => (await rows(writer)).at(-3) === above);
    await Promise.all([writer.page.keyboard.type(mine, { delay: 40 }), peer.page.keyboard.type(theirs, { delay: 40 })]);
    await sleep(500);
    const expected = [above, theirs, mine];
    const [here, there] = (await Promise.all([rows(writer), rows(peer)])).map(shown => shown.slice(-3));
    if ([here, there].some(shown => JSON.stringify(shown) !== JSON.stringify(expected))) return { expected, writer: here, peer: there };
  },
  "the peer removes the block being edited": async (writer, peer) => {
    const [below, value] = ["below-", "gone-"].map(start => start + randomUUID().slice(0, 8));
    await newBlock(writer);
    await writer.page.keyboard.type(value, { delay: 40 });
    await writer.page.keyboard.press("Enter");
    await writer.page.keyboard.type(below, { delay: 40 });
    await writer.page.keyboard.press("Home");
    await writer.page.keyboard.press("ArrowUp"); // back to the block that will go
    await until("the peer has both", async () => { const shown = await rows(peer); return shown.includes(value) && shown.includes(below); });
    await removeBlock(peer, value);
    await until("the block is gone", async () => !(await rows(writer)).some(row => row === value));
    const expected = await rows(writer);
    await writer.page.keyboard.type("stray", { delay: 40 });
    await sleep(500);
    const [mine, theirs] = await Promise.all([rows(writer), rows(peer)]);
    if ([mine, theirs].some(shown => JSON.stringify(shown) !== JSON.stringify(expected))) return { expected, mine, theirs };
  },
};

/** Opens one shared daily note in two browsers and enters the named kinds of input, from each browser in turn. */
async function pair(names) {
  const relays = new LocalRelays(), errors = [], now = Date.now();
  const folder = { id: randomUUID(), name: "Dummy folder", parentId: null, roomId: randomUUID(), shared: true, createdAt: now, updatedAt: now };
  const [a, b] = await Promise.all(["a", "b"].map(name => start(name, relays, folder, errors)));
  const today = '.calendar-view button[aria-current="date"]';
  await a.page.locator(today).click();
  await a.page.locator(`${today}[data-active="true"]`).waitFor();
  const id = await until("the daily note is open", () => new URL(a.page.url()).searchParams.get("note"));
  await newBlock(a);
  await a.page.keyboard.type("start", { delay: 40 });
  await until("the note is saved", async () => (await index(a.page)).some(note => note.id === id && note.cid));
  await sleep(1000);
  await a.page.evaluate(([id, folderId]) => {
    const index = JSON.parse(localStorage.getItem("tc-note:index"));
    Object.assign(index.find(note => note.id === id), { folderId, updatedAt: Date.now() });
    localStorage.setItem("tc-note:index", JSON.stringify(index));
  }, [id, folder.id]);
  await a.page.reload();
  await Promise.all([linked(a.page), linked(b.page)]);
  await until("b has the note", async () => (await index(b.page)).some(note => note.id === id && note.cid));
  const open = async players => {
    for (const { page } of players) await page.goto(`${url}?note=${encodeURIComponent(id)}`);
    await Promise.all([linked(a.page), linked(b.page)]);
    for (const { page } of players) await until("the note is shown", async () => (await text(page)).includes("start"));
    await sleep(3000); // the live session of the note starts after the text is shown
  };
  await open([a, b]);

  let ok = true;
  for (const name of names) {
    let lost = 0, example;
    for (let round = 0; round < rounds; round++) {
      const [writer, reader] = round % 2 ? [b, a] : [a, b];
      const shows = async ({ page }, parts) => { const shown = await text(page); return parts.every(part => shown.includes(part)); };
      let parts, error;
      const kept = await (async () => {
        await newBlock(writer);
        parts = await inputs[name](writer);
        await until("both show it", async () => await shows(writer, parts) && await shows(reader, parts), 2000);
        return true;
      })().catch(reason => { error = String(reason).split("\n")[0]; return false; });
      if (!kept) {
        lost++;
        example ??= { error, entered: parts, ...parts && { writer: await shows(writer, parts), reader: await shows(reader, parts) }, shown: (await text(writer.page)).slice(-60) };
      }
      await blur(writer);
      await sleep(200);
      if (!parts) await open([writer]); // no block could be opened: go on from a fresh page
    }
    ok &&= lost === 0;
    console.log(JSON.stringify({ input: name, rounds, lost, ...example && { example } }));
  }

  // Both write at once, each in a block of its own.
  for (const [player, head] of [[a, "block-a-"], [b, "block-b-"]]) {
    await newBlock(player);
    await player.page.keyboard.type(head, { delay: 40 });
    await sleep(500);
  }
  const values = [randomUUID() + randomUUID(), randomUUID() + randomUUID()];
  await Promise.all([a, b].map(({ page }, i) => page.keyboard.type(values[i])));
  await sleep(1500);
  const shown = await Promise.all([text(a.page), text(b.page)]);
  const kept = shown.every(value => value.includes(`block-a-${values[0]}`) && value.includes(`block-b-${values[1]}`));
  console.log(JSON.stringify({ input: "keys in both browsers at once", rounds: 1, lost: kept ? 0 : 1, ...!kept && { example: { entered: values, shown: shown.map(value => value.slice(-170)) } } }));

  await Promise.all([blur(a), blur(b)]);
  await sleep(500);
  for (const [name, change] of Object.entries(changes)) {
    let wrong = 0, example;
    for (const [writer, peer] of [[a, b], [b, a]]) {
      const problem = await change(writer, peer).catch(error => ({ error: String(error).split("\n")[0] }));
      if (problem) { wrong++; example ??= problem; }
      await Promise.all([blur(a), blur(b)]);
      await sleep(300);
    }
    ok &&= wrong === 0;
    console.log(JSON.stringify({ change: name, rounds: 2, wrong, ...example && { example } }));
  }

  // What was kept must also be what is stored.
  await Promise.all([blur(a), blur(b)]);
  await sleep(2500);
  const before = await Promise.all([text(a.page), text(b.page)]);
  await Promise.all([a.page.reload(), b.page.reload()]);
  await sleep(2500);
  const after = await Promise.all([text(a.page), text(b.page)]);
  const same = new Set([...before, ...after]).size === 1;
  console.log(JSON.stringify({ check: "both show the same note, and again after a reload", ok: same }));
  if (errors.length) console.log(JSON.stringify({ errors }));
  return ok && kept && same && errors.length === 0;
}

try {
  const names = Object.keys(inputs);
  const results = await Promise.allSettled([0, 1, 2].map(group => pair(names.filter((_, i) => i % 3 === group))));
  for (const { reason } of results) if (reason) console.log(JSON.stringify({ stopped: String(reason).split("\n")[0] }));
  process.exitCode = results.every(({ value }) => value === true) ? 0 : 1;
} finally {
  await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
