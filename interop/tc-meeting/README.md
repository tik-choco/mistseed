# tc-meeting on mistseed 0.4.3

Evidence that tc-meeting's move to mistseed (`develop`, commit `a82d1de`) builds, passes its tests and works
with the version before the move (`main`, commit `99cf530`). The result of the last run is in [results/](results/).

## Run it again

```sh
npm ci
npm run build
npx playwright-core install --only-shell chromium   # once
node interop/tc-meeting/run.mjs                     # about a minute; exit code 0 when everything passes
```

`--out <directory>` writes somewhere else than `results/`. Only the files listed under [Results](#results) are replaced
there; other files, also those in its `logs/`, are kept. Git, npm and access to GitHub and the npm registry are needed.
Nothing is pushed or published, and the clones are deleted at the end.

## What it does

[run.mjs](run.mjs) clones both commits by full SHA, then runs `npm ci` and `npm run build` in each. In the new one it
also runs `npm ls` and `npm run test`. Exactly one copy each of mistlib, mistlib-web and mistai must be installed.

[browser.mjs](browser.mjs) then serves both builds from one origin and runs seven scenarios. Each player is a Chromium
process of its own.

| Scenario | Passes when |
| --- | --- |
| consumer old/new × provider old/new (4) | The consumer gets an AI answer through the room. Each side in turn leaves and enters again, then reloads and returns without being told to; every time a new answer arrives |
| update from old to new on the same origin | The new build shows the meeting, transcript, summary and settings that the old build wrote and changes none of them, answers still arrive, and the CID saved by the old build is readable without any peer |
| sending a note only, old and new | For 10 s after sending there is no WebSocket, WebRTC link, relay event or request to another origin, and the text is in the note itself |

An answer counts only if the provider's browser asked the AI service for it and it names the token of the consumer's meeting.
Meetings are made by the app itself, by importing a generated recording. Two controls guard against empty passes: a
browser without the data cannot read the CID, and the traffic counters do move once a room is used.

The scenarios were also seen to fail on two deliberately broken copies of the new build (not recorded here): with another
invite code the old and new versions did not connect, and with `ensureNode()` added to `storageAdd` the note check failed.

## Results

- `results/results.json`: overall `ok`, commits, every command with exit code and log hash, installed versions, SHA-256 of
  each built file, tool versions, hashes of these scripts, and every browser step.
- `results/logs/`: full output of each command (`old-*.log` and `new-*.log`, listed in `results.json`), and `browser.log`. Only the temporary and home directories are replaced
  in them, by `<work>` and `~`, and terminal colors are removed.

## What it does not show

The relays are stand-ins in the test process and the AI service is a fake one, as in the
[room check](../../docs/room-check.md). Public relays, NAT traversal, real AI services and browsers other than Chromium are not covered.
