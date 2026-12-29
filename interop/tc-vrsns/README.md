# tc-vrsns on mistseed 0.4.3

Evidence that tc-vrsns (`develop`, commit `270aa8a`) builds, passes its tests and works between two browsers:
entering a room, chat, positions, voice, reloading and leaving. The result of the last run is in [results/](results/).
The same run shows two [faults of the microphone's mute](#known-defects) at that commit.

## Run it again

```sh
npm ci
npm run build
npx playwright-core install --only-shell chromium   # once
node interop/tc-vrsns/run.mjs                       # about 90 seconds; exit code 0 when every scenario passes
```

`--out <directory>` writes somewhere else than `results/`. Only the files listed under [Results](#results) are replaced
there. Git, npm and access to GitHub and the npm registry are needed. Nothing is pushed or published, and the clone is
deleted at the end.

## What it does

[run.mjs](run.mjs) clones the commit by full SHA, then runs `npm ci`, `npm ls`, `npm test` and `npm run build`. Exactly one
copy each of mistseed, mistlib and mistlib-web must be installed.

[browser.mjs](browser.mjs) serves that build unchanged. Alice and Bob are a Chromium process each and use the keyboard and
the app's buttons. The scenarios run at the same time, each with its own browsers, relays and room.

| Scenario | Passes when |
| --- | --- |
| chat, position, voice, reload, leaving | Both enter through `?roomId=` and draw each other's avatar. Chat arrives once, both ways. An avatar that walks at least 2 m ends less than 0.1 m from its place on the other page. Voice arrives both ways, stops on mute and returns. Each reloads in turn, and everything works again. After Bob closes the page, Alice has no avatar, sound or WebRTC link of Bob left |
| voice after entering the room again | Alice changes to another room (the app has no other way to leave) and disappears for Bob; Bob's chat does not follow. Back in the room with the microphone still on, both hear each other without touching it. Coming back muted, Alice is silent until unmuting |

Each microphone is Chromium's fake device playing a tone, 600 Hz for Alice and 1100 Hz for Bob. "Hears" means that the
app's audio element is playing and its strongest frequency is the other player's tone. Positions are read from the
three.js scene that the page draws.

## Known defects

Seen again by every run and listed under `defects` in the results. They do not change the exit code,
so `ok: true` here is not enough to adopt a shared media API: see its [acceptance conditions](../../docs/media-acceptance.md).

| Defect | What happens |
| --- | --- |
| a muted microphone is heard by whoever connects next | Alice turns the microphone on and mutes it. Bob reloads and hears Alice, while Alice's page shows "Voice: Muted" |
| a microphone unmuted after entering again is silent for whoever connects next | Alice enters again muted and unmutes. Bob reloads and hears nothing, while Alice's page shows "Voice: Active" |

mistlib 0.8.0-beta.6, which mistseed 0.4.3 and 0.4.4 install, copies a track when it is registered, and
`setLocalTrackEnabled` does not reach the copy that later connections get. Neither defect appeared in a copy of the app
with mistlib 0.8.0-beta.10 and mistlib-web 0.3.1-beta.9, nor in one that keeps beta.6 but mutes with
`registerLocalTrack(track.id, track, { enabled })`. Those two trials are not recorded here.

A run can also fail because no voice arrives after entering again, with `The order of m-lines in subsequent offer` in
`browser.log`: both sides sent an offer at once and the audio was never negotiated. This happened in 1 of 28 further
entries with beta.6 and in none of 30 with beta.10, too few to call it fixed there.

## Results

- `results/results.json`: overall `ok`, commit, every command with exit code and log hash, installed versions, SHA-256 of
  each built file, tool versions, hashes of these scripts, every browser step, and `defects`. After the recorded run,
  `dist` was only rearranged into a list, in the results and in `run.mjs`; the recorded hash of `run.mjs` is the one that ran.
- `results/logs/`: full output of each command and `browser.log`. Only the temporary and home directories are replaced in
  them, by `<work>` and `~`, and terminal colors are removed.

## What it does not show

The relays are stand-ins in the test process, as in the [room check](../../docs/room-check.md). Public relays, NAT
traversal, real microphones, more than two players, sharing avatars and worlds, and browsers other than Chromium are not
covered.
