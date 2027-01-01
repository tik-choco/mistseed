# App checks

Which apps depend on mistseed, and whether each one works at one fixed commit. An app passes when all three conditions
hold **at the same commit, in one run from a fresh clone**:

1. **Tests**: after `npm ci`, `npm test` ends with 0, at least one test passes and none fails.
2. **Build**: `npm run build` ends with 0.
3. **Room**: the unchanged build connects over real WebRTC to another process, and data made up for the run arrives
   in the app's page or its storage. [What each room check shows](#what-each-room-check-shows) lists the data.

## Result

The table is written from [interop/apps/results/](../interop/apps/results/) by `node interop/apps/table.mjs`. The number
after each verdict is the exit code of the command.

<!-- results:start -->
**20 of 20 apps passed all three conditions.**

| App | Commit | mistseed | Tests | Build | Room | Checked (JST) | Evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gdm-web-world | `6bf1c71ae746c2b0246eb94187742fbc660ee458` | 0.3.1 | pass (0), 1365 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/gdm-web-world.json), [log](../interop/apps/results/logs/gdm-web-world.log) | **passed** |
| tc-books | `5eacf97416438f0522dffc03b6c1e4ae2bf84901` | ^0.2.0 | pass (0), 737 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/tc-books.json), [log](../interop/apps/results/logs/tc-books.log) | **passed** |
| tc-chat | `b3db0b387c187dc16efc3f2ef16187ee5c7f5507` | 0.4.1 | pass (0), 1205 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-chat.json), [log](../interop/apps/results/logs/tc-chat.log) | **passed** |
| tc-guild | `8dea94d9e69f8a6db54a67bc161a9a1b7d79372d` | ^0.2.0 | pass (0), 148 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-guild.json), [log](../interop/apps/results/logs/tc-guild.log) | **passed** |
| tc-home | `833436f25fac494b379a29f185607071718c5b2b` | 0.4.2 | pass (0), 78 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-home.json), [log](../interop/apps/results/logs/tc-home.log) | **passed** |
| tc-jukebox | `7fb0c0703b7c7acad4f343e08c267047bd9d5b7d` | 0.2.0 | pass (0), 3272 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-jukebox.json), [log](../interop/apps/results/logs/tc-jukebox.log) | **passed** |
| tc-lingo | `3361c4a3c61c5174e28c1c555337119b823040a3` | 0.4.3 | pass (0), 490 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/tc-lingo.json), [log](../interop/apps/results/logs/tc-lingo.log) | **passed** |
| tc-linkai (private) | `e1b62b7c19143114a5150c4969ec93083883892f` | 0.4.1 | pass (0), 7495 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/tc-linkai.json) | **passed** |
| tc-livetail | `b6f185e1464a6a121d3a8b08b309c4094893d6c7` | 0.2.0 | pass (0), 301 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-livetail.json), [log](../interop/apps/results/logs/tc-livetail.log) | **passed** |
| tc-meeting | `a82d1ded2f553fb36f45123e2f0232b377bf776f` | 0.4.3 | pass (0), 479 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-meeting.json), [log](../interop/apps/results/logs/tc-meeting.log) | **passed** |
| tc-mistllm (private) | `c89b0adbadd6f79925bb8c837b22fda6b49d0820` | 0.4.3 | pass (0), 72 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-mistllm.json) | **passed** |
| tc-music | `3d1a94c76f62bffc38f36d36927f82b364f2872a` | 0.4.2 | pass (0), 56 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-music.json), [log](../interop/apps/results/logs/tc-music.log) | **passed** |
| tc-news | `d5843487d7fd7455c77c2aac983aeba5b819dc72` | 0.2.0 | pass (0), 880 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-news.json), [log](../interop/apps/results/logs/tc-news.log) | **passed** |
| tc-note | `26228f47af5ae31d7c195ea5579a1d31c35abedf` | 0.4.4 | pass (0), 1328 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-note.json), [log](../interop/apps/results/logs/tc-note.log) | **passed** |
| tc-presenter | `09d7955a29e3e6f6ae2b5f6e8fd09cc0b9e2d7a6` | 0.2.0 | pass (0), 80 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-presenter.json), [log](../interop/apps/results/logs/tc-presenter.log) | **passed** |
| tc-streaming (private) | `18ecdd919b51679a9bf0731c40d59921e300cd66` | 0.2.0 | pass (0), 649 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-streaming.json) | **passed** |
| tc-town | `0127f76cf8bdba2837de93d8b5b74b8165edadea` | 0.2.0 | pass (0), 446 tests | pass (0) | pass (0) | 2026-12-31 | [json](../interop/apps/results/tc-town.json), [log](../interop/apps/results/logs/tc-town.log) | **passed** |
| tc-vrm-viewer | `995dd2c8a090a8f0de10a3d95d3d2e2edc6f9a8f` | 0.2.0 | pass (0), 203 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/tc-vrm-viewer.json), [log](../interop/apps/results/logs/tc-vrm-viewer.log) | **passed** |
| tc-vrsns (private) | `8f042f273126ad29a184e52e4cf9df3a28159bda` | 0.4.3 | pass (0), 20 tests | pass (0) | pass (0) | 2026-12-29 | [json](../interop/apps/results/tc-vrsns.json) | **passed** |
| tc-web-p2p (private) | `75fec15375b64415b8dd703fbb95f6f0a6241131` | 0.2.0 | pass (0), 543 tests | pass (0) | pass (0) | 2027-01-01 | [json](../interop/apps/results/tc-web-p2p.json) | **passed** |
<!-- results:end -->

## Apps in use

**21 of 24 apps use mistseed**: 21 in use, 3 not in use, 0 unconfirmed. Two more apps are out of scope and in neither number.
Counted on 2027-01-01 from the heads of `develop`, 10:01 to 10:02 JST. At the end, all 26 commits below were still the heads
(`git ls-remote`). None had moved since the count of 02:32 JST on the same day, which gave the same numbers.

This counts use only. Whether an app works is in [Result](#result), which for tc-note is about an older commit and does not have tc-space.

- **In use**: the app's `package.json` has `@tik-choco/mistseed` in `dependencies`, and code that the app's entry point reaches imports a
  value from it. Imports of types alone, tests and scripts do not count.
- **Not in use**: neither the dependency nor such an import is there.
- **Out of scope**: left out by decision, whatever the code does.
- **Unconfirmed**: the head could not be read, or the two conditions disagree. No app was in this state.

The 24 are the 20 apps of the table above, tc-space, and the three known apps without mistseed. The organisations were not searched again for
other apps.

"Range" is the version in `package.json`, "Lock" the one in `package-lock.json`. "Import" gives one place as an example, with the entry point of
mistseed that it uses, and the number of files that count. For private repositories it gives all the entry points used, and no file names.

| App | Commit | Range | Lock | Import | State and reason |
| --- | --- | --- | --- | --- | --- |
| gdm-web-world | `6bf1c71ae746c2b0246eb94187742fbc660ee458` | 0.3.1 | 0.3.1 | `src/lib/network.ts:2` (`mistseed/profile`); 16 files | **in use** |
| tc-books | `5eacf97416438f0522dffc03b6c1e4ae2bf84901` | ^0.2.0 | 0.2.0 | `src/lib/sharedIdentity.ts:9` (`mistseed/identity`); 2 files | **in use** |
| tc-chat | `b3db0b387c187dc16efc3f2ef16187ee5c7f5507` | 0.4.1 | 0.4.1 | `src/lib/postEnvelope.ts:10` (`mistseed/envelope`); 1 file | **in use** |
| tc-guild | `8dea94d9e69f8a6db54a67bc161a9a1b7d79372d` | ^0.2.0 | 0.2.0 | `src/lib/network.ts:1` (`mistseed/envelope`); 17 files | **in use** |
| tc-home | `833436f25fac494b379a29f185607071718c5b2b` | 0.4.2 | 0.4.2 | `src/utils/mist.ts:1` (`mistseed/node`); 5 files | **in use** |
| tc-jukebox | `7fb0c0703b7c7acad4f343e08c267047bd9d5b7d` | 0.2.0 | 0.2.0 | `src/offscreen/host.ts:1` (`mistseed`); 13 files | **in use** |
| tc-lingo | `3361c4a3c61c5174e28c1c555337119b823040a3` | 0.4.3 | 0.4.3 | `src/lib/network.ts:3` (`mistseed/node`); 2 files | **in use** |
| tc-linkai (private) | `e1b62b7c19143114a5150c4969ec93083883892f` | 0.4.1 | 0.4.1 | `mistseed/avatar`, `mistseed/avatar/library`, `mistseed/bus`, `mistseed/envelope`, `mistseed/identity`, `mistseed/mistai`, `mistseed/node`, `mistseed/peer`, `mistseed/profile`, `mistseed/profile/image`, `mistseed/signaling`; 14 files, not named | **in use** |
| tc-livetail | `b6f185e1464a6a121d3a8b08b309c4094893d6c7` | 0.2.0 | 0.2.0 | `src/lib/mistNode.ts:1` (`mistseed/node`); 5 files | **in use** |
| tc-meeting | `a82d1ded2f553fb36f45123e2f0232b377bf776f` | 0.4.3 | 0.4.3 | `src/lib/nodeConfig.ts:6` (`mistseed/node`); 2 files | **in use** |
| tc-mistllm (private) | `c89b0adbadd6f79925bb8c837b22fda6b49d0820` | 0.4.3 | 0.4.3 | `mistseed`, `mistseed/node`; 2 files, not named | **in use** |
| tc-music | `3d1a94c76f62bffc38f36d36927f82b364f2872a` | 0.4.2 | 0.4.2 | `src/identity.ts:1` (`mistseed`); 4 files | **in use** |
| tc-news | `d5843487d7fd7455c77c2aac983aeba5b819dc72` | 0.2.0 | 0.2.0 | `src/lib/mistClient.ts:15` (`mistseed/node`); 3 files | **in use** |
| tc-note | `0866232bdf6f4132526db050a76f77ac4f4df110` | 0.4.4 | 0.4.4 | `src/lib/mistNode.ts:3` (`mistseed/node`); 1 file | **in use** |
| tc-presenter | `09d7955a29e3e6f6ae2b5f6e8fd09cc0b9e2d7a6` | 0.2.0 | 0.2.0 | `src/lib/mistNode.ts:4` (`mistseed/node`); 5 files | **in use** |
| tc-space | `10238db57a5e193e333d3ca31156cc837e4c5e64` | 0.4.4 | 0.4.4 | `src/lib/mistNode.ts:6` (`mistseed/node`); 1 file | **in use** |
| tc-streaming (private) | `18ecdd919b51679a9bf0731c40d59921e300cd66` | 0.2.0 | 0.2.0 | `mistseed/node`, `mistseed/signaling`; 1 file, not named | **in use** |
| tc-town | `0127f76cf8bdba2837de93d8b5b74b8165edadea` | 0.2.0 | 0.2.0 | `src/lib/mistClient.ts:25` (`mistseed/node`); 2 files | **in use** |
| tc-vrm-viewer | `995dd2c8a090a8f0de10a3d95d3d2e2edc6f9a8f` | 0.2.0 | 0.2.0 | `src/p2p/p2pMist.ts:1` (`mistseed/signaling`); 7 files | **in use** |
| tc-vrsns (private) | `8f042f273126ad29a184e52e4cf9df3a28159bda` | 0.4.3 | 0.4.3 | `mistseed/mistlib`, `mistseed/node`; 8 files, not named | **in use** |
| tc-web-p2p (private) | `75fec15375b64415b8dd703fbb95f6f0a6241131` | 0.2.0 | 0.2.0 | `mistseed/node`, `mistseed/signaling`; 1 file, not named | **in use** |
| tc-storage | `7ec8f9e1a30c509c045b4dc54539d68d589d2814` | none | none | none | **not in use**: it has its own code for the shared DID; mistseed is named only in comments and a test title |
| tc-translate | `ed70e66c8f77a20c5c1bf9b1bb03e50e934bce90` | none | none | none | **not in use**: its move was undone by `b45a17495e78` |
| tc-travel | `5ca6718104137baf26bcbc7dbcb4d56ad385c0c8` | none | none | none | **not in use**: the move is a [patch](../interop/tc-travel/README.md) that has not been applied |
| tc-papers | `a187579deb999e81d05e76ae6d4876d43d89c231` | 0.2.0 | 0.2.0 | `src/lib/mist.ts:3` (`mistseed/signaling`); 5 files | **out of scope**: in use, but to be retired |
| tc-pdf-viewer | `e916d331e26dd3ca69926178c67a7881b659802b` | 0.2.0 | 0.2.0 | `src/services/mistllm.js:3` (`mistseed/signaling`); 3 files | **out of scope**: in use, but to be retired |

The files were found by following static and dynamic imports from the script of `index.html` (for tc-jukebox, an extension, from its
background and offscreen code). tc-vrsns is in the `vrsns/` directory of its repository. tc-news and tc-town also have mistseed 0.4.4 in
`interop/room-check/`, a test tool of their own, which is not counted.

### The private apps: count the imports again

The table does not name the files of the five private apps. With read access to their repositories, this finds them again at the commits of the table:

```sh
npm ci
node interop/apps/imports.mjs            # the number of files and the entry points, compared with the table
node interop/apps/imports.mjs --files    # also the file and line of each import
```

Expected, with exit code 0 and the entry points of the table above:

| App | Commit | Files |
| --- | --- | --- |
| tc-linkai | `e1b62b7c1914` | 14 |
| tc-mistllm | `c89b0adbadd6` | 2 |
| tc-streaming | `18ecdd919b51` | 1 |
| tc-vrsns | `8f042f273126` | 8 |
| tc-web-p2p | `75fec15375b6` | 1 |

All five gave these numbers and entry points on 2027-01-01. The script fetches each commit by its full hash into a temporary directory, runs nothing
of the app, and applies the rules above: it follows imports from the scripts of `index.html` and leaves out imports of types alone, tests and scripts.
It reads the commits and the expected values from the table of all apps, so change that table when an app has moved on, and this one with it.
It fails when a number or an entry point differs, a commit cannot be read, or an import of the app's own files cannot be followed.

The record of a run of both commands on 2027-01-01 is [private-imports.json](../interop/apps/results/private-imports.json): the commit of mistseed, the
commands with their exit codes, the SHA-256 of their output, and for each app the expected and the found values. `listed` was counted from
the lines that `--files` printed, not taken from the summary. Those lines are not in the record, but with read access their hash can be compared:

```sh
node interop/apps/imports.mjs | sha256sum
node interop/apps/imports.mjs --files | sha256sum
```

The hashes stay the same as long as the table and the scripts do. After a change of either, they are only comparable at the recorded commit of mistseed.

**The output of `--files` names private files. Do not copy it into this repository, an issue or a public log.** `--only tc-vrsns` checks one app.

### Before using these numbers

`develop` can move on at any time. Compare the commits with `git ls-remote` before using these numbers, and count again the apps that have moved.

## Scope

The list was made on 2026-12-29 from the head of `develop` (or the default branch, where there is no `develop`) of every
repository of tik-choco, tik-choco-lab and metaverse-gdm that is neither archived nor a fork. An app counts when a
`package.json` has `@tik-choco/mistseed` in `dependencies` and code other than tests imports it. Each repository counts once.

tc-note was added on 2026-12-31, when its move to mistseed 0.4.4 was in its `develop` (`1054375f4eff`): `dependencies` has mistseed
and `src/lib/mistNode.ts` imports it. That made 20 apps in use, all 20 of them checked and passed. Its `develop` then moved on twice, to `0a43ce49d704`
and to `26228f47af5a`. Each was checked the same day in place of the one before. It is the same app, so the number in use stayed 20.
At `26228f47af5a` all three conditions passed: 1328 tests with none failed or skipped, the build, and the seven steps of the room check.

The heads were compared again on 2026-12-31. Of the 19 apps listed before, nine had moved on (gdm-web-world, tc-chat, tc-home, tc-linkai, tc-livetail,
tc-news, tc-presenter, tc-town and tc-web-p2p) and were checked again at their new heads; the other ten had not. The list of repositories was not searched again.

On 2027-01-01 the heads were compared again, and seven had moved on since their last check. Six were checked at their new heads in
one run (2:19 to 2:21 JST), under the same conditions, and all six passed:

| App | Commit before | Commit checked | Tests passed / failed / skipped | Room |
| --- | --- | --- | --- | --- |
| gdm-web-world | `fe43c091e53b` | `6bf1c71ae746` | 1365 / 0 / 0 | 3 steps |
| tc-books | `e51835e15564` | `5eacf9741643` | 737 / 0 / 0 | 4 steps |
| tc-lingo | `47ec1a167ea5` | `3361c4a3c61c` | 490 / 0 / 0 | 6 scenarios |
| tc-linkai | `c33b447d6ebd` | `e1b62b7c1914` | 7495 / 0 / 9 | 2 steps |
| tc-vrm-viewer | `fdb922ddb480` | `995dd2c8a090` | 203 / 0 / 0 | 3 steps |
| tc-web-p2p | `0738635fc50c` | `75fec15375b6` | 543 / 0 / 0 | 3 steps |

The seventh, tc-note, is being changed in work of its own and was left out of this run. Its result is still that of `26228f47af5a`.

All 20 commits above were compared with `git ls-remote` once more after the run, at 02:22 JST on 2027-01-01. The numbers differ:

- **Passed at the fixed commit in the table: 20.**
- **Passed, and that commit was still the head of `develop`: 19.** The other is tc-note, whose head
  `0866232bdf6f4132526db050a76f77ac4f4df110` is not checked.
- **In use: 21.** The 20 of the table and tc-space, whose move reached its `develop` on 2027-01-01. tc-space is not checked at that commit.

Not in the table:

| Repository | Reason |
| --- | --- |
| tc-papers, tc-pdf-viewer | They depend on mistseed but are to be retired. Left out by decision, not checked, and in neither number |
| tc-space | **In use, but not checked yet.** Its move is in its `develop` (`10238db57a5e`, mistseed 0.4.4). The checks of the move as a patch ([interop/tc-space](../interop/tc-space/README.md)) do not count for that commit. It is to be added here in work of its own |
| tc-translate | **Not passed, because it no longer uses mistseed.** Its move (`05d3e854794f`) was undone by `b45a17495e781275166f9e5a019631ab3ef13de3`, a commit about the deploy workflow that was the head of `develop` on 2026-12-29. Earlier checks of the move do not count for the current head. On 2027-01-01 its head (`ed70e66c8f77`) still had no dependency on mistseed |
| tc-travel | **Not in use.** Its `develop` (`5ca6718`) has no dependency on mistseed. A patch for the move is ready and checked ([interop/tc-travel](../interop/tc-travel/README.md)), which does not count |
| tc-storage | **Not in use.** Its `develop` (`7ec8f9e1a30c`) has no dependency on mistseed and no import of it |
| mistsign, mistvault | Libraries; mistvault uses mistseed only in its interop tests |
| mistseed | This repository |

Earlier lists of checked apps did not name the commits, and the commits guessed for them afterwards are not evidence.
Nothing from them is used here: every app in the table was checked again.

## tc-vrm-viewer is not to be retired

Recorded on 2027-01-01. **tc-vrm-viewer stays in development and in the joint release (A6)** of the apps that share the DID record on
`tik-choco.github.io`.

Grounds:

- The apps to be retired are tc-papers and tc-pdf-viewer only, as in the table above. tc-vrm-viewer is not among them, and its result counts.
- tc-chat's [release rules for the shared DID](https://github.com/tik-choco/tc-chat/blob/b3db0b387c187dc16efc3f2ef16187ee5c7f5507/docs/shared-did-release.md)
  name tc-vrm-viewer in the `tik-choco.github.io` group, whose apps are released together.
- At `995dd2c8a090`, the head of its `develop` on 2027-01-01, no document in tc-vrm-viewer says that it is to be retired.

**Unconfirmed discrepancy**: a work note of 2026-12-27 calls tc-vrm-viewer an app to be retired. Its source has not been found, so it is neither
confirmed nor refuted. If the source is found, correct this section.

This section approves no release and changes no condition. A6 follows its existing approval and the conditions in tc-chat's rules.
Whether they are met now is not judged here.

## What each room check shows

"Node" tells how much of the connection is mistseed's: **shared** means the app's rooms run on mistseed's shared node,
**signaling** that the app has a node of its own with mistseed's signaling settings, **own** that the connection does not go
through mistseed at all and the app uses other parts of it (identity, envelope, profile or avatar). A pass of an **own** app therefore
shows that the app works, not that mistseed connected it.

| App | Node | Other side | What must arrive |
| --- | --- | --- | --- |
| gdm-web-world | own | provider page | The name of an AI model shared in the room |
| tc-books | own | the same app | The name of the AI model that the other shares, both ways, again after each reloads |
| tc-chat | own | the same app | Chat messages, both ways, again after each reloads |
| tc-guild | shared | the same app | Offers, both ways, again after a reload |
| tc-home | shared | the same app | Sites and settings, both ways, after reloads, leaving and joining again. The app's own `scripts/room-check.mjs` |
| tc-jukebox | shared | the same extension | Membership of a listening room and the host's setting; leaving |
| tc-lingo | shared | the same app | Cards, both ways, in six scenarios. The app's own `test:did-sync` |
| tc-linkai | shared | the same app | World chat messages, both ways |
| tc-livetail | shared | the real CLI | Pairing, then new lines of a log file, again after a reload |
| tc-meeting | shared | the same app, also before its move | Seven scenarios of [interop/tc-meeting](../interop/tc-meeting/README.md) |
| tc-mistllm | shared | the same app | A question to the provider's (stand-in) AI and its answer, again after the provider reloads |
| tc-music | shared | provider page | A music model shared in the room, offered in the app's list |
| tc-news, tc-town | shared | the same app | As tc-books |
| tc-note | shared | the same app | The daily note of a shared folder, under the same id, and text typed into it, both ways, again after each reloads |
| tc-presenter | shared | the real CLI | Slides and presentations, from the CLI to the app and back. Three tests of the app's own `scripts/e2e.mjs` |
| tc-streaming | signaling | the same app | As tc-books |
| tc-vrm-viewer | signaling | sender page | A shared file and its sender's name. The app only receives |
| tc-vrsns | shared | the same app | Six scenarios with chat, positions and voice. The app's own `test:browser` |
| tc-web-p2p | shared | MCP gateway page | The gateway pairs and reads the article list, again after a reload |

In tc-chat, a message sent just after a reload did not arrive and was sent once more; the steps in its JSON note how often each was
sent. The check accepts up to four tries, so a pass does not mean that no message is lost at that moment.

For tc-note, the check is [interop/tc-note/browser.mjs](../interop/tc-note/README.md), written to compare the builds before and after the
move. Here it gets the build of the commit in the table as both, so "old" and "new" in the names of its steps are the same build. How the
two builds work together is shown there, not here.

The provider, sender and gateway pages are in [interop/apps/peers/](../interop/apps/peers/) and use the packages installed in the app
under test. For tc-livetail, the run adds a setting for the relay to the CLI's copy, which has none; the dashboard is unchanged. For
tc-jukebox, the WebRTC link itself cannot be observed, since the extension's hidden page is out of reach; the data can have come
only through the room, because the relay passes signaling events alone and nothing else connects the two browsers. Where Chromium's
sandbox is not available, tc-presenter's own tests run the browser of its CLI without it, and say so in the log.

## tc-vrsns: the earlier record

[interop/tc-vrsns/results/](../interop/tc-vrsns/results/) is a finished check of `270aa8afc7c1686db70ba27b22ea47fa778ac105`
(2026-12-28). It was compared again on 2026-12-29:

- All eight commands ended with 0, and the SHA-256 of all eight logs matches `results.json`. Both scenarios passed.
- `browser.mjs` has the recorded hash. `run.mjs` differs, for the reason given in its
  [README](../interop/tc-vrsns/README.md#results): only the layout of the list of built files changed after the run.
- Two known defects of the microphone's mute were seen at that commit. The app has since fixed them, and its own
  `test:browser` now checks both cases.

`develop` has moved on to the commit in the table, so that record is not what the verdict above rests on. The Git tree of the app at the
new commit, `db9e97d9ee2d35505e8f4d6ba5cfe1457ee2db8a`, is also the one that the app's own record of 2026-12-28 names.

## Evidence

Each `results/<app>.json` has the commit, the installed versions of mistseed and mistlib, every command with its exit code, time, number of
lines and the SHA-256 of its output, the counts of the tests, the steps of the room check, and the hashes of the scripts used.
Adding an app changes `apps.mjs` and may change `rooms.mjs`, so older results name earlier hashes of these two. tc-note's was the last
such change: it added one room check and left the others as they were, and the other apps were not run again for it.
`results/logs/<app>.log` has the last 40 lines of each output, with the temporary and home directories replaced. Repositories marked
private have no log here: the JSON has counts and hashes only.

### tc-linkai: the head of `develop`

tc-linkai is private and has no log here, so this is how its commit was compared with the head of `develop`, at 2027-01-01 02:22 JST,
after its check had ended. The head was the commit in the table:

```console
$ git ls-remote https://github.com/tik-choco/tc-linkai.git refs/heads/develop
e1b62b7c19143114a5150c4969ec93083883892f	refs/heads/develop
```

That the check ran on this commit can be seen without access to the repository. The output of its `commit` step (`git rev-parse HEAD`
in the clone) is recorded as a SHA-256, and this prints the same value, `ec23632b0318bb0b74f19bb1683dfc907c5e4150e2995a974d1610fb65d17371`:

```sh
printf %s e1b62b7c19143114a5150c4969ec93083883892f | sha256sum
node -p 'JSON.parse(fs.readFileSync("interop/apps/results/tc-linkai.json")).commands.find(({ step }) => step === "commit").sha256'
```

`git ls-remote` needs read access to the repository. `develop` can move on at any time; a different head then means that the app has
to be checked again, not that this record is wrong.

## Run it again

```sh
npm ci && npm run build
npx playwright-core install chromium             # once
node interop/apps/run.mjs                      # all apps, about 6 minutes
node interop/apps/run.mjs --only tc-home       # one app
node interop/apps/table.mjs                    # writes the table above
```

Needed: Linux, Git, npm, OpenSSL, Rust (for the CLI of tc-livetail), access to the private repositories, and `bwrap` when the temporary directory
has a long path. To check a newer version, change the commit in [apps.mjs](../interop/apps/apps.mjs), run that app and write the
table again; an old result never counts for a new commit. Nothing is pushed or published, and the clones are deleted at the end.

## What it does not show

Relays are stand-ins on this machine, as in the [room check](room-check.md). Public relays, NAT traversal, browsers other than
Chromium, the published pages and the `main` branches are not covered. The versions of mistseed are those that each app has installed,
not the current source of this repository.
