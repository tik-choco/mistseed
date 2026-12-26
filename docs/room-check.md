# Room check

`./testing` runs one fixed check of an app that uses mistlib rooms, in two real browsers. mistseed runs
it on its own node before a mistlib update; an app runs the same steps on its build, for example to
decide whether a migration to a new version works.

## What it checks

| Step | Passes when |
| --- | --- |
| `join` | Both players enter the room and each has a connected WebRTC link |
| `messages` | A message from each player reaches the other |
| `reload b`, `reload a` | After the reload both have a new WebRTC link, and messages pass both ways again |
| `leave` | b leaves with the page still open, and no connected WebRTC link is left on either side |

Uncaught page errors fail the step they happen in. A failure names the step, the state of every WebRTC
link, the number of relay events and the refused requests.

## What is real

mistlib, the app and WebRTC are real, and each player is a browser process of its own. Only the outside
is replaced: the list of relays (`relays.json`) names three stand-in relays, and every WebSocket to a host
that is not this machine is answered by a small Nostr relay inside the test process, one per host. Relays running on
this machine are refused, as are STUN, TURN and every request to another origin. The check therefore says nothing
about public relays, NAT traversal or browsers other than Chromium.

The relays store nothing. An app that reads stored Nostr events needs more than this.

## In an app

Install Playwright 1.48 or later in the app (`npm install --save-dev playwright`, then
`npx playwright install chromium`). Build the app, then run a script like this with Node.js:

```js
import { chromium } from "playwright";
import { preview } from "vite";
import { checkRoom } from "@tik-choco/mistseed/testing";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const url = server.resolvedUrls.local[0];
try {
  await checkRoom({
    browserType: chromium,
    url,
    log: console.log,
    async join(page, { room, name }) {
      await page.goto(url);
      await page.getByLabel("Room").fill(room);
      await page.getByLabel("Name").fill(name);
      await page.getByRole("button", { name: "Join" }).click();
    },
    ready: page => page.getByText("2 people").isVisible(),
    async send(page, { text }) {
      await page.getByLabel("Message").fill(text);
      await page.keyboard.press("Enter");
    },
    received: (page, { text }) => page.getByText(text).isVisible(),
    leave: page => page.getByRole("button", { name: "Leave" }).click(),
  });
} finally {
  await server.close();
}
```

`checkRoom` rejects on failure, so the script exits with an error. The labels are examples; use the app's own.

- `join` runs again after a reload. If the app returns to the room by itself, pass `rejoin` and wait there for the room.
- `ready` is polled before messages are sent. Give it whenever the app shows who is present: a WebRTC link
  can be up before the app knows the other player, and `send` is not repeated.
- Apps without text messages can use `n`, which counts up over the check: show page `n` in `send`, and
  compare the page shown in `received`.
- If the app stays connected through another room after leaving, no link closes. Pass `left` and
  look at what a, who stays, shows.
- `prepare(context)` runs before the page opens. Use it for `localStorage` and for `context.route` when the app needs a
  file from another origin; routes added there win. Refused requests are listed in `blocked` in the result.
- `tolerate` lists page errors to ignore, `timeoutMs` limits each wait (60 seconds by default), and `launch` takes Playwright's launch options.

To add the stand-in relays to a test that opens its own browsers, launch them with
`isolatedArgs(url)` and call `isolate(context, url)` of one shared `LocalRelays` for each context.

## In this repository

`npm run test:room` builds `e2e/app`, a minimal page on `./node`, and runs the check on it. It needs the
browser once: `npx playwright-core install --only-shell chromium`. CI runs it on every push and pull request.

### Release and adoption of `subscribeRoomMedia`

Keep mistseed releases that include `subscribeRoomMedia` on hold. Audio and video apps should
also wait to adopt it. The underlying mistlib reconnection issue was already reproducible in
mistseed 0.4.2 using `onMediaEvent` directly.

To reproduce, join the same room in two browsers, publish video from one of them, then reload
the publishing page and rejoin while the other browser stays in the room. Repeat the sequence.
Intermittently, WebRTC shows a connected link but the room never reports the peer as present.
For example, when `a` publishes video, `reload a` can time out waiting for `a` to be ready.

Resume release and adoption work only after mistseed bundles the mistlib fix and
`npm run test:room` passes consistently across repeated runs **including the video reload case**.
The current room check exchanges messages without publishing video, so a pass alone cannot
verify the fix. Keep the existing timeouts and pass criteria, including peer presence and
two-way messaging after each reload. Release approval remains a separate decision.
