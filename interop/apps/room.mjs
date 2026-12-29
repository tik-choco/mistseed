// Runs one room check on a checkout that is already built:
//   node interop/apps/room.mjs <name in ROOMS> <checkout> [base path]
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOMS } from "./rooms.mjs";

const [name, checkout, base] = process.argv.slice(2);
if (!Object.hasOwn(ROOMS, name) || !checkout) throw new Error(`Usage: node interop/apps/room.mjs <${Object.keys(ROOMS).join("|")}> <checkout> [base path]`);
const app = resolve(checkout), work = await mkdtemp(join(tmpdir(), "room-"));
try {
  const result = await ROOMS[name]({ app, dist: join(app, "dist"), base, work });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
} finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }); }
