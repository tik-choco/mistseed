# tc-travel's move to mistseed 0.4.4

[move.patch](move.patch) moves tc-travel (`develop`, commit `5ca6718104137baf26bcbc7dbcb4d56ad385c0c8`) to mistseed's shared node.
**It is prepared ahead of time and is not in tc-travel's `develop`.** tc-travel's changes wait for its release together with the other apps that share the DID,
so tc-travel does not count as an app on mistseed in [docs/app-checks.md](../../docs/app-checks.md).

To apply it, in a checkout of tc-travel:

```sh
git apply --3way --index <mistseed>/interop/tc-travel/move.patch
npm ci && npm test && npm run build
```

If `develop` has moved on, change `COMMIT` in [run.mjs](run.mjs), renew the patch and run the checks again before applying it.

| Part | Change |
| --- | --- |
| `src/lib/mistNode.ts` | Uses `configureNode`, `ensureNode`, `subscribeRoom` and `acquireRoom` of mistseed. Its exports keep their names, so the rest of the app is unchanged |
| Node id | The same as before: the shared DID, else the id in `localStorage["tc-travel:nodeId"]`. It is copied to `sessionStorage` under the same name on every load, where mistseed reads it |
| Shared DID | `src/lib/sharedDid.ts` is unchanged. The app still only reads the record |
| `src/lib/drive/mistSignaling.ts` | Removed. mistseed has the same namespace, but its mode is `nostr_auto` instead of `nostr`: relays on the same device are tried first |
| Dependencies | mistseed 0.4.4, and the versions it pins: mistlib 0.8.0-beta.6 (was 0.7.1), mistlib-web 0.3.1-beta.7 (was 0.3.0), mistai 0.11.0 (was 0.11.0-beta.3). One copy of each is installed |
| Deploy | The step that installed a newer mistlib after `npm ci` is removed. It would add a second copy of the engine; now the locked versions are what ships |
| Tests | Four new ones for the rooms on the shared node, and the tests of the shared DID run through the real mistseed |

As before the move, tabs that are open at the same time have the same node id. mistseed's own default, an id per tab, would avoid that,
but the id would no longer be the shared DID. That choice is left to tc-travel.

## Run it again

```sh
npm ci
npm run build
npx playwright-core install --only-shell chromium   # once
node interop/tc-travel/run.mjs                      # about a minute; exit code 0 when everything passes
```

Nothing is pushed or published, and the clones are deleted. [results.json](results.json) holds the last run, with the head of tc-travel's `develop` at that time.

| Check | Passes when |
| --- | --- |
| `npm ci --strict-peer-deps`, `tsc -b`, all tests, build, before and after the move | Each ends with 0 |
| Lockfile | It has one copy of mistlib, mistlib-web, mistai and mistseed, and its mistseed is the one published on npm |
| [browser.mjs](browser.mjs), old/old, new/old, old/new, new/new, and new/new without a shared DID | See below |

[browser.mjs](browser.mjs) opens two Chromium processes with local relays and real WebRTC. They share a travel room and an AI Network room:

- Journal entries go both ways, and a photo of each reaches the other with the same bytes.
- Each gets the name of the other's AI model through the AI Network room.
- Each reloads and joins again. New entries go both ways, and the earlier entries, the photos and the AI model are there.
- One leaves the travel room only. The other is alone there, but still gets the AI model. Then both enter again, one of them without a reload.
- One gets the new build on the same origin, then the old one again. Its own and the shared entries, the photos and the node id stay.
- The other side's engine names it by the expected node id: the DID of a made-up shared record, one in the key-value store and one in the older form,
  or the app's own id. The record and its pointer are the same afterwards.

## Not covered

None of these was tried, so nothing here says that they work or that they fail. They do not count as passed.

| Not checked | Why |
| --- | --- |
| Public relays | The check answers the relay list and every relay connection itself and refuses other addresses, so that a run does not depend on outside servers and nothing of it leaves the machine. That includes the relays on the same device that `nostr_auto` tries first: their connections are closed |
| Browsers other than Chromium | [browser.mjs](browser.mjs) starts only Chromium, with Chromium's own switches for the isolation. It has no such setup for Firefox or WebKit |
| A camera or a VRM model | The headless browsers get no camera and no model file. The patch does not change that code, only the node it loads shared models through |
| A question to an AI and its answer in the browser | The app offers the conversation only with a VRM model loaded, and the check loads none. It goes as far as the name of the other's model arriving through the AI Network room; tc-travel's unit tests cover the messages of a question and its answer, on a stand-in for the connection |
| Two tabs at once | Each browser has one tab. The patch keeps one node id for all tabs, as before the move, so this known limit was left as it is and not measured |
| The other apps on the same origin | Only tc-travel's two builds are served. The shared record is a made-up one, written with the engine of the old build in place of another app. Running the apps that share the DID together belongs to their joint release |
| The published page | The move is not in tc-travel's `develop` and is not published, so there is no page with it. The check serves the builds from this machine at `/`, not at `/tc-travel/` |
