# Working on mistseed

Instructions for coding agents changing this repository. To use mistseed in another project,
read [llms.txt](llms.txt) and [skills/mistseed/SKILL.md](skills/mistseed/SKILL.md) instead.

## Commands

- `npm ci`, `npm run build`, `npm test` (builds first). CI also runs `npx tsc --noEmit`.
- `npm run sync-vectors` copies the protocol's test vectors; `-- --check` only compares.

## Layout

- `src/<entry>.ts` and `src/<entry>/` implement the subpaths in `package.json` `exports`.
- `src/__tests__/` holds the tests, including the protocol vectors and the docs consistency test.
- `docs/` holds contracts specific to mistseed (peer proofs). Shared contracts live in
  tik-choco-lab/protocol; link to them rather than copying.

## Rules

- Storage keys and wire formats follow the protocol data contracts. Never rename them.
- Entries documented as not needing `@tik-choco/mistlib-web` must not import it statically;
  `published-entry.test.ts` checks this.
- Keep `README.md`, `README.ja.md` and `README.zh.md` in step.
- A new export subpath needs a README section and a row in `llms.txt`.

## Releasing

A push to `main` with a `package.json` version that is not on npm stages it on npm for maintainer
approval (`.github/workflows/release.yml`). When bumping the version or the recommended
`@tik-choco/mistlib-web`, update the pinned install lines in the three READMEs, `llms.txt` and the
skill in the same change. `agent-docs.test.ts` fails until they match `package.json`.
