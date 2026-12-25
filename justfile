set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

npm := if os() == "windows" { "npm.cmd" } else { "npm" }
npx := if os() == "windows" { "npx.cmd" } else { "npx" }

# List recipes
default:
    @just --list

# Run the release workflow's checks
check:
    {{npm}} ls @tik-choco/mistlib @tik-choco/mistlib-web
    {{npm}} run check:mistlib-pair
    {{npx}} tsc --noEmit
    {{npm}} test
    {{npm}} run test:interop
    {{npx}} playwright-core install --only-shell chromium
    {{npm}} run test:room

# Prepare an npm release on develop. CI stages it after a push to main.
#   just publish status
#   just publish beta [minor|patch|major] [--push] [--allow-changes] [--dry-run]
#   just publish stable [patch|minor|major] [--push] [--allow-changes] [--dry-run]
# With --push, guru merges develop into main. An unpublished version for the requested channel is reused.
publish *args:
    node scripts/publish.mjs {{args}}
