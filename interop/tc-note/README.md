# tc-note's move to mistseed 0.4.4

[move.patch](move.patch) moves tc-note (`develop`, commit `afdd678`) to mistseed's shared node without changing the
ids of its daily and weekly notes. It is a tested proposal: **tc-note itself is not changed by this directory** and
counts as an app on mistseed only once the move is in its own `develop`.

## Why the ids need care

tc-note names a daily note `daily-<node id>-<date>` and a weekly one `weekly-<node id>-<week>`. The node id is the
UUID in `localStorage["tc-note:node-id"]`. mistseed makes a node id for every tab, in `sessionStorage`. Used for the
notes, that id would make "today" open a new, empty note in every tab. So the patch separates the two:

| Id | Where | Used for |
| --- | --- | --- |
| `currentDeviceId()`, new `src/lib/deviceId.ts` | `localStorage["tc-note:node-id"]`, same key and value | Daily and weekly note ids; the author that the folder vault records |
| `currentNodeId()`, from mistseed | `sessionStorage["tc-note:wire-id"]` | The network: rooms, folder sync, live editing |

mistai's shared scope stays on top of mistseed's node, because folder sync and the vault wait for `joinRoom()` to settle
and show its failure. `createSharedMistaiNode()` returns before the join is done.

The pinned pair becomes mistlib 0.8.0-beta.6 and mistlib-web 0.3.1-beta.7, the one mistseed 0.4.4 bundles, so that only
one copy is installed.

## Run it again

```sh
npm ci
npm run build
npx playwright-core install --only-shell chromium   # once
node interop/tc-note/run.mjs                        # about a minute; exit code 0 when everything passes
```

It clones tc-note, applies the patch to a second copy, runs `npm ci --strict-peer-deps` and the build in both and all
tests in the patched one, then [browser.mjs](browser.mjs) in two Chromium processes. [results.json](results.json) holds
the last run. Nothing is pushed or published, and the clones are deleted.

| Check | Passes when |
| --- | --- |
| Update on the same origin | The new build shows the daily note that the old one wrote, with the same id, text and index; "today" opens that id, in a second tab too |
| old/old, new/old, old/new, new/new | The daily note in a shared folder reaches the other browser under the same id; text typed in each appears in the other, again after each reloads |
| Control | A build that takes note ids from the network id **fails** the update check |

Weekly ids are covered by the patch's unit tests only. The relays are stand-ins on this machine, as in the
[room check](../../docs/room-check.md). Public relays, the vault, AI rooms, agent tools and other browsers are not covered.

The check types with 40 ms between keys. Keys sent without any pause can lose their last characters while a peer is in the
note. The old build does this too, so the move does not cause it.
