#!/usr/bin/env node
// Copies cross-language envelope, profile, VRM ref and auth fixtures from the sibling
// protocol repository into src/__tests__/vectors/.
// node scripts/sync-vectors.mjs [--check]   (--check: compare only, exit 1 if stale)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "..", "protocol", "docs", "data-contracts", "test-vectors");
const target = join(root, "src", "__tests__", "vectors");
const files = ["canonical-json.json", "signed-envelope-v2.json", "tc-profile.json", "vrm-ref.json", "auth-grant-v1.json", "auth-state-v1.json", "auth-pairing-v2.json", "auth-message-v1.json", "README.md"];

const args = process.argv.slice(2);
if (!(args.length === 0 || (args.length === 1 && args[0] === "--check"))) {
  console.error("usage: node scripts/sync-vectors.mjs [--check]");
  process.exit(2);
}
const check = args[0] === "--check";
const read = path => { try { return readFileSync(path); } catch (error) { if (error.code === "ENOENT") return undefined; throw error; } };

let stale = false;
if (!check) mkdirSync(target, { recursive: true });
for (const name of files) {
  const upstream = read(join(source, name));
  if (!upstream) { console.error(`${name}: missing in ${source}`); process.exitCode = 1; continue; }
  const local = read(join(target, name));
  if (local?.equals(upstream)) console.log(`${name}: up to date`);
  else if (check) { console.error(`${name}: stale or missing`); stale = true; }
  else { writeFileSync(join(target, name), upstream); console.log(`${name}: copied ${upstream.length} bytes`); }
}
if (stale) process.exitCode = 1;
