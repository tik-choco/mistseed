# tc-note's move to mistseed 0.4.4

[move.patch](move.patch) moves tc-note (`develop`, commit `afdd678`) to mistseed's shared node without changing the
ids of its daily and weekly notes. **The move is done**: tc-note's `develop` has it since `1054375f4eff` (2026-12-31), whose
files are exactly those that the patch gives. tc-note therefore counts as an app on mistseed, and the check of a newer commit of its `develop` is in
[docs/app-checks.md](../../docs/app-checks.md). This directory keeps the comparison of the builds before and after the move;
[browser.mjs](browser.mjs) is also the room check that [interop/apps](../apps/rooms.mjs) uses for tc-note.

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
note. The old build does this too, so the move does not cause it. The next section has the cause and the fix.

## Lost characters while a peer has the note open

At `1054375f4eff`, tc-note loses text that is entered faster than the screen is painted. `useCollab` wrote each render to the
shared document in a plain effect. Preact runs a waiting effect at the start of the next render, when the next key has already
set its state. The effect wrote text that was one key old, `onDocChange` ran at once for that same write, and the old text
replaced the newer key.

[typing.patch](typing.patch) applies to `1054375f4eff`; tc-note's `develop` has the fix since `321bdd516c7e`. It writes in a layout effect, does not bring the app's own writes back
to the screen, and does not write to the session of a note that was just left. Its unit tests use Preact's own timing.

```sh
node interop/tc-note/typing.mjs <tc-note dist> [rounds]   # after npm run build here; one to two minutes
```

[typing.mjs](typing.mjs) enters text from both browsers in turn and requires both to show all of it. Results on 2026-12-31:

| Input | Lost before the fix | Lost with the fix |
| --- | --- | --- |
| Keys without pauses | 3 of 4 | 0 of 6 |
| Keys without pauses, then blur | 2 of 4 | 0 of 6 |
| Inserted text in quick pieces | 4 of 4 | 0 of 6 |
| One paste | 4 of 4 (missing in the peer) | 0 of 6 |
| Keys, a paste, then keys | 4 of 4 | 0 of 6 |
| A paste of several blocks, then keys | 4 of 4 | 0 of 6 |
| Enter between keys | 4 of 4 | 0 of 6 |
| One conversion (IME) | 4 of 4 | 0 of 6 |
| Conversions one after another | 4 of 4 | 0 of 6 |
| Keys in both browsers at once | 3 of 3 | 0 of 3 |

The pastes are synthetic paste events and the conversions use Chromium's `Input.imeSetComposition`; no real clipboard or
input method was used. Only Chromium was tried.

## Text in the wrong block when a peer adds or removes blocks

At `321bdd516c7e`, tc-note remembers the block being edited by its position only. When a peer adds or removes a block above
it, the position then belongs to a neighbour, and the next keys go there.

[reorder.patch](reorder.patch) applies to `321bdd516c7e`. `useCollab` finds the block again by its id and moves
`activeBlockIndex` with it. When the peer removed that very block, editing ends, so that later keys change no other block.

[typing.mjs](typing.mjs) checks this too, after the inputs above; with `0` rounds it checks little else, in less than a
minute. Results on 2026-12-31, in three notes with each browser as the writer once:

| What the peer does while the other types | Wrong before the fix | Wrong with the fix |
| --- | --- | --- |
| Adds a line above, then removes it | 6 of 6 | 0 of 6 |
| Removes the block being edited | 6 of 6 | 0 of 6 |

The first also requires that the caret stays inside the text and that the editor is not replaced. In the second, "wrong" means
that the keys went into another block.

tc-note's `develop` has this fix since `0a43ce49d704`, whose files are exactly those that the patch gives. Nothing was missing.

It was checked again on 2026-12-31 at `58b2dd0ef2f08bc6a9d660faf71543478d571d2f`, then the head of `develop`:

| Check | `321bdd516c7e`, before the fix | `58b2dd0ef2f0` |
| --- | --- | --- |
| Peer adds a line above, then removes it (two browsers) | 6 of 6 wrong | 0 of 6 wrong |
| Peer removes the block being edited (two browsers) | 6 of 6 wrong | 0 of 6 wrong |
| The tests that `0a43ce49d704` has in `useCollabTyping.test.ts` | 6 of 11 fail | all pass |
| All tests | not run | 1336 pass, in 121 files |
| `npm ci --strict-peer-deps` and the build | not recorded | pass |

At `58b2dd0ef2f0` every other line of [typing.mjs](typing.mjs) passed too, with two rounds of each input, and so did the moves and the
Enter of the next section.

## Two people in one block after a move or an Enter

At `cb4ae8b440db`, tc-note works out which block is which from the text alone, in `reconcileBlockIds`. Two edits got the
wrong answer:

- **Moving a block.** The number of blocks stays the same, so every id stayed in its place and the texts were exchanged.
  Whoever was typing in one of those blocks went on in another.
- **Enter above an empty block.** The new line and the empty block are both empty. The new line took the id of the block
  that the other person was in, and both then typed into the same block.

[moving.patch](moving.patch) applies to `cb4ae8b440db`:

- The actions that add, remove, split, join or move blocks record which old block each new one continues. The text is
  compared only for lists without a record, such as a restored version.
- A moved block keeps its id. When two people move the same block at once, its id is in the list twice; every peer then
  drops the same copy.
- The browser takes the focus from an editor that is moved in the page. The editor now takes it back. Without this part,
  typing stops when the peer moves the block being edited (6 of 6).

[typing.mjs](typing.mjs) checks both. Results on 2026-12-31, counted as above:

| What the peer does while the other types | Wrong before the fix | Wrong with the fix |
| --- | --- | --- |
| Drags the block being edited down, then the one above it | 6 of 6 | 0 of 6 |
| Presses Enter above the empty block being edited, and both type | 6 of 6 | 0 of 6 |

With the patch, the inputs and the other changes above still pass, all 1323 tests and the build pass, and
[browser.mjs](browser.mjs) passes with `cb4ae8b440db` in one browser and the patched build in the other, both ways round.
That pair was not tried with moves or Enter. A conversion (IME) that is open while the peer moves the block was not tried either.

tc-note's `develop` has this fix since `abb3d6f20f01`. Its files are those that the patch gives, plus one more test in
`NotePaneSelection.test.ts`. Nothing was missing. It was checked again on 2027-01-01 at
`0866232bdf6f4132526db050a76f77ac4f4df110`, then the head of `develop`:

| Check | `cb4ae8b440db`, before the fix | `0866232bdf6f` |
| --- | --- | --- |
| Peer moves the block being edited, then the one above it (two browsers) | 6 of 6 wrong | 0 of 6 wrong |
| Peer presses Enter above the empty block being edited, and both type (two browsers) | 6 of 6 wrong | 0 of 6 wrong |
| The tests that `abb3d6f20f01` has in `useCollabTyping.test.ts` and `blockDiff.test.ts` | 11 of 29 fail | those 11 pass |
| All tests | not run | 1355 pass, in 121 files |
| `npm ci --strict-peer-deps` and the build | pass | pass |

Every other line of [typing.mjs](typing.mjs) passed at `0866232bdf6f` too, with two rounds of each input.

At `cb4ae8b440db` with the patch, leaving a block still removed every empty block in the note, also one that a peer is in.
`58b2dd0ef2f0` changes this: it tells peers which block is open and keeps it. That was not tried in two browsers here.
