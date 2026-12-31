# tc-space's move to mistseed 0.4.4

[move.patch](move.patch) moves tc-space (`develop`, commit `092b696`) to mistseed's shared node. **It is not in tc-space's `develop` yet**,
so tc-space does not count as an app on mistseed in [docs/app-checks.md](../../docs/app-checks.md).

| Part | Change |
| --- | --- |
| `src/lib/mistNode.ts` | Uses `configureNode`, `ensureNode`, `subscribeRoom` and `setNetworkEnabled` of mistseed. Its exports keep their names, so the rest of the app is unchanged |
| Node id | Still `sessionStorage["tc-vrsns2:node-id"]`, one per tab |
| `src/lib/mistSignaling.ts` | Removed; mistseed has the same settings |
| Dependencies | mistseed 0.4.4 pins mistlib 0.8.0-beta.6 and mistlib-web 0.3.1-beta.7. `overrides` keep the app's beta.10 and beta.9, so one copy of each is installed |
| Deploy | The step that installed a newer mistlib after `npm ci` is removed; the locked versions are what ships |

**npm 10 or later is needed.** npm 9.2.0 refuses the lockfile in `npm ci` (`Missing: @tik-choco/mistlib@0.8.0-beta.6 from lock file`),
however the overrides are written. The lockfile was written with npm 11.

One behaviour differs: an event that mistlib gives without a room now reaches the rooms as an empty neighbour event. Before, every room
got it with its data.

## Run it again

```sh
npm ci
npm run build
npx playwright-core install --only-shell chromium   # once
node interop/tc-space/run.mjs                       # about a minute and a half; exit code 0 when everything passes
```

tc-space's own scripts also need the Chromium of its Playwright version. Nothing is pushed or published, and the clones are deleted.
[results.json](results.json) holds the last run.

| Check | Passes when |
| --- | --- |
| `npm ci --strict-peer-deps`, build, all tests | Each ends with 0, and the lockfile has one copy of mistlib, mistlib-web, mistai and mistseed |
| tc-space's `e2e-voice-leave --check` | Voice stops within its limits after leaving, and never crosses rooms |
| tc-space's `e2e-room-reach`, rooms `old,new` and `new,old,new` | Everyone is linked, seen and heard, again after a reload |
| tc-space's `e2e-room-reach --apart new` | The person in the other room hears nobody and no voice data goes to or from them |
| tc-space's `e2e-realspace` | Its 13 checks pass (simulated camera) |
| [browser.mjs](browser.mjs), old/old, new/old, old/new, new/new | See below |

[browser.mjs](browser.mjs) opens two Chromium processes that share a world room and an AI Network room:

- Positions and chat go both ways.
- One asks for speech, which only the other's (stand-in) API can make. The same bytes come back through the AI Network room.
- One leaves for real-space mode, also while the engine is still starting. Its links close and the other's node no longer lists it.
- After coming back and entering again, positions, chat and speech work, and the node id is the same. So they do after each reloads.
- When the old build is replaced by the new one on the same origin, the tab keeps its node id.

## A rare slow connection

With a limit of 20 seconds per wait, [browser.mjs](browser.mjs) was run 30 times for each of old/old and new/new on 2026-12-31:

| Pair | Passed | Slow |
| --- | --- | --- |
| old/old | 28 of 30 | Twice, a position did not arrive within 20 seconds after the return from real-space mode |
| new/new | 30 of 30 | Once, the step with the reloads took 20 seconds; otherwise it took 2 to 11 |

Up to 12 runs shared the machine. The cause was not looked for. Both builds have the same engine, and the limit is now 60 seconds, as in tc-space's own scripts.

## Not covered

Public relays, browsers other than Chromium, a real camera or headset, a real AI service, and the published page.
