# Working on mistseed

Instructions for coding agents changing this repository. To use mistseed in another project,
read [llms.txt](llms.txt) and [skills/mistseed/SKILL.md](skills/mistseed/SKILL.md) instead.

## Commands

- `npm ci`, `npm run build`, `npm test` (builds first). CI also runs `npx tsc --noEmit`.
- `npm run test:interop` tests the bundled mistai and mistvault against `src/`. `npm test` does not
  include it.
- `npm run test:room` checks the bundled mistlib in two real Chromium processes with local relays only
  ([docs/room-check.md](docs/room-check.md)). Install the browser once with `npx playwright-core install --only-shell chromium`.
- `npm run sync-vectors` copies the protocol's test vectors; `-- --check` only compares.

## Layout

- `src/<entry>.ts` and `src/<entry>/` implement the subpaths in `package.json` `exports`.
- `src/__tests__/` holds the tests, including the protocol vectors and the docs consistency test.
- `src/mistlib*`, `src/mistai.ts`, `src/mistai/`, `src/mistvault*`, `src/mistsign*` and
  `src/mistlib-mcp*` only re-export the bundled libraries. `src/mistai-node.ts` is mistseed's own mistai adapter.
- `interop/` holds the tests that run mistseed together with mistai and mistvault.
  `interop/tc-meeting/` checks and records tc-meeting's move to mistseed; run it by hand ([README](interop/tc-meeting/README.md)).
  `interop/tc-note/` holds the patch that moved tc-note to mistseed, now in its `develop`, and checks that it keeps the note ids ([README](interop/tc-note/README.md)).
  `interop/tc-space/` holds the patch that moves tc-space to mistseed, not yet in its `develop`, and checks it ([README](interop/tc-space/README.md)).
  `interop/tc-travel/` holds the patch that moves tc-travel to mistseed, not in its `develop`, and checks it ([README](interop/tc-travel/README.md)).
  `interop/tc-vrsns/` does the same as `interop/tc-meeting/` for tc-vrsns in a room, voice included ([README](interop/tc-vrsns/README.md)).
  `interop/apps/` checks every app on mistseed at a fixed commit; the count and the evidence are in [docs/app-checks.md](docs/app-checks.md).
  Its `imports.mjs` counts the imports of mistseed in the private apps again; never publish what it prints with `--files`.
  `interop/shared-blocks/` opens the apps that share the DID in every order and checks that no other data is lost ([docs/shared-blocks.md](docs/shared-blocks.md)); run it by hand.
  Its `patches/` hold the fixes for four apps, not yet in their `develop`.
- `src/testing.ts` is the room check that apps use too; `e2e/` runs it on a minimal page.
- `docs/` holds contracts specific to mistseed (peer proofs, the DID key store, the deletion of the shared record's blocks, achievement records, the public lobby, grants and gossip, the room check) and the
  acceptance conditions of a candidate shared media API ([docs/media-acceptance.md](docs/media-acceptance.md)). Shared contracts live in
  tik-choco-lab/protocol; link to them rather than copying.

## Rules

- Storage keys and wire formats follow the protocol data contracts. Never rename them.
- Entries documented as not needing `@tik-choco/mistlib-web` must not import it statically;
  `published-entry.test.ts` checks this.
- Keep `README.md`, `README.ja.md` and `README.zh.md` in step.
- A new export subpath needs a README section and a row in `llms.txt`.
- mistlib, mistlib-web, mistai, mistvault, mistsign and mistlib-mcp are regular dependencies pinned to
  exact versions, and every non-empty entry they export has a mistseed subpath (`bundled-libraries.test.ts` checks
  this). When changing a pin, update the versions in the READMEs and `llms.txt`. A library whose peer
  range excludes the current mistseed cannot be bundled.

## Updating mistlib

`@tik-choco/mistlib` (engine) and `@tik-choco/mistlib-web` (wrapper) are pinned as one pair. Change both
pins and the lockfile together, only to versions on npm where the wrapper's peer is that exact engine.

- `npm run check:mistlib-pair` fails on an unpublished or mismatched pair. CI runs it on every push and PR.
- `npm run check:mistlib-pair -- --base origin/develop` also says whether the update could be applied
  without a human (`auto`) or not (`manual`: prerelease, 0.x, minor, major, downgrade, or other changes).
  Nothing merges automatically today; `--require-auto` is the gate to use if that is ever enabled.
- `npm run test:room` must pass with the new pair. The other tests replace mistlib-web with a fake.
- `.github/dependabot.yml` is a disabled pilot. It follows the
  [shared policy](https://github.com/tik-choco/.github/blob/main/dependencies/README.md).

## Releasing

Use `just publish` to prepare releases and let it update the version.

A push to `main` with a `package.json` version that is not on npm stages it on npm for maintainer
approval (`.github/workflows/release.yml`). When bumping the version or a bundled
library, update the pinned install lines in the three READMEs, `llms.txt` and the
skill in the same change. `agent-docs.test.ts` fails until they match `package.json`.
