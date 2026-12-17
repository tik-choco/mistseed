// Treats @tik-choco/mistlib (engine) and @tik-choco/mistlib-web (wrapper) as one pair.
//
//   node scripts/check-mistlib-pair.mjs                 fail unless the locked pair is published and matches
//   node scripts/check-mistlib-pair.mjs --base <ref>    also classify the update since <ref>: none, auto or manual
//   ... --require-auto                                  fail unless that update is none or auto
//
// Reads package.json and package-lock.json from the working directory. It never installs or changes
// anything and needs no credentials. "auto" only means the versions qualify; CI must still pass.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ENGINE = "@tik-choco/mistlib";
export const WEB = "@tik-choco/mistlib-web";
const REGISTRY = "https://registry.npmjs.org/";
const FILES = ["package.json", "package-lock.json"];
const EXACT = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

const locked = (lock, name) => lock.packages?.[`node_modules/${name}`];
const spec = (manifest, name) => manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];

/** Problems that make the pair unusable. `lookup(name, version)` returns npm metadata, or null when unpublished. */
export async function checkPair(manifest, lock, lookup) {
  const problems = [];
  const published = {};
  for (const name of [ENGINE, WEB]) {
    const wanted = spec(manifest, name), entry = locked(lock, name);
    if (!wanted || !EXACT.test(wanted)) problems.push(`package.json must pin ${name} to an exact version, found ${wanted ?? "nothing"}`);
    if (!entry) { problems.push(`package-lock.json has no ${name}`); continue; }
    if (wanted && entry.version !== wanted) problems.push(`package.json has ${name} ${wanted} but the lockfile has ${entry.version}`);
    for (const [path, other] of Object.entries(lock.packages)) {
      if (path.endsWith(`/node_modules/${name}`)) problems.push(`a second copy of ${name} (${other.version}) is locked at ${path}`);
    }
    const meta = published[name] = await lookup(name, entry.version);
    if (!meta) problems.push(`${name}@${entry.version} is not published on npm`);
    else if (!entry.resolved?.startsWith(`${REGISTRY}${name}/-/`) || !entry.integrity || entry.integrity !== meta.integrity) {
      problems.push(`the locked ${name}@${entry.version} is not the npm release`);
    }
  }
  const web = published[WEB], engine = locked(lock, ENGINE);
  if (web && engine) {
    const needs = web.peerDependencies?.[ENGINE];
    if (needs !== engine.version) {
      problems.push(`${WEB}@${locked(lock, WEB).version} needs ${ENGINE} ${needs ?? "(undeclared)"}, but ${engine.version} is locked`);
    }
  }
  return problems;
}

/** Only a stable patch within the same >=1.0 minor line can qualify without a human decision. */
function versionReason(name, from, to) {
  if (from === to) return undefined;
  const a = EXACT.exec(from ?? ""), b = EXACT.exec(to ?? "");
  if (!a || !b) return `${name} was added, removed or is not an exact version`;
  if (a[4] || b[4]) return `${name} ${from} -> ${to} involves a prerelease`;
  if (a[1] !== b[1]) return `${name} ${from} -> ${to} changes the major version`;
  if (a[1] === "0") return `${name} ${from} -> ${to} is 0.x, where any release may break`;
  if (a[2] !== b[2]) return `${name} ${from} -> ${to} changes the minor version`;
  return Number(b[3]) > Number(a[3]) ? undefined : `${name} ${from} -> ${to} is a downgrade`;
}

function withoutPair({ manifest, lock }) {
  const copy = structuredClone({ manifest, lock });
  for (const root of [copy.manifest, copy.lock.packages?.[""]]) {
    for (const field of ["dependencies", "devDependencies"]) for (const name of [ENGINE, WEB]) delete root?.[field]?.[name];
  }
  for (const name of [ENGINE, WEB]) delete copy.lock.packages?.[`node_modules/${name}`];
  return copy;
}
const sorted = value => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item);

/** `files` are the paths changed since `base`. */
export function classifyUpdate(base, head, files) {
  const version = (side, name) => locked(side.lock, name)?.version;
  if ([ENGINE, WEB].every(name => version(base, name) === version(head, name))) return { verdict: "none", reasons: [] };
  const reasons = [ENGINE, WEB].map(name => versionReason(name, version(base, name), version(head, name))).filter(Boolean);
  const others = files.filter(file => !FILES.includes(file));
  if (others.length) reasons.push(`other files change too: ${others.join(", ")}`);
  if (sorted(withoutPair(base)) !== sorted(withoutPair(head))) reasons.push("package.json or the lockfile changes more than the pair");
  return { verdict: reasons.length ? "manual" : "auto", reasons };
}

async function npmLookup(name, version) {
  const response = await fetch(`${REGISTRY}${name.replace("/", "%2f")}/${version}`, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${name}@${version}`);
  const { dist, peerDependencies } = await response.json();
  return { integrity: dist.integrity, peerDependencies };
}

async function main(args) {
  const at = args.indexOf("--base"), ref = at < 0 ? undefined : args[at + 1];
  const requireAuto = args.includes("--require-auto");
  if ((at >= 0 && (!ref || ref.startsWith("-"))) || (requireAuto && !ref)) throw new Error("--base needs a git ref, and --require-auto needs --base");
  const git = (...argv) => execFileSync("git", argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const [manifest, lock] = FILES.map(file => JSON.parse(readFileSync(file, "utf8")));

  const problems = await checkPair(manifest, lock, npmLookup);
  const lines = [`Pair: ${ENGINE} ${locked(lock, ENGINE)?.version} + ${WEB} ${locked(lock, WEB)?.version}`];
  for (const problem of problems) lines.push(`Problem: ${problem}`);
  if (!problems.length) lines.push("Published and matching.");
  let blocked = problems.length > 0;
  if (ref) {
    const [baseManifest, baseLock] = FILES.map(file => JSON.parse(git("show", `${ref}:./${file}`)));
    const files = git("diff", "--name-only", "--relative", ref).split("\n").filter(Boolean);
    const { verdict, reasons } = classifyUpdate({ manifest: baseManifest, lock: baseLock }, { manifest, lock }, files);
    lines.push(`Update: ${blocked ? "rejected" : verdict}`, ...reasons.map(reason => `Needs a human: ${reason}`));
    if (requireAuto && verdict === "manual") blocked = true;
  }
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### MistLib pair\n\n${lines.map(line => `- ${line}`).join("\n")}\n`);
  if (blocked) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
