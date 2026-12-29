// Writes the table and the count in docs/app-checks.md from results/, so that they cannot differ from the evidence:
//   node interop/apps/table.mjs           rewrites the part between the markers
//   node interop/apps/table.mjs --check   only compares; exit code 1 when they differ
import { readFile, writeFile } from "node:fs/promises";
import { APPS } from "./apps.mjs";

const file = new URL("../../docs/app-checks.md", import.meta.url), START = "<!-- results:start -->", END = "<!-- results:end -->";
const day = time => new Date(time).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const rows = [];
let passed = 0;
for (const { name, commit } of APPS) {
  const result = JSON.parse(await readFile(new URL(`results/${name}.json`, import.meta.url), "utf8"));
  if (result.commit !== commit) throw new Error(`the result of ${name} is for another commit`);
  const { tests, build, room } = result.conditions;
  // The verdict comes from the conditions and exit codes, not from the summary of the run.
  const code = step => result.commands.find(command => command.step === step)?.exitCode;
  const cell = (step, { ok }) => code(step) === undefined ? "**not run**" : `${ok && code(step) === 0 ? "pass" : "**fail**"} (${code(step)})`;
  const ok = [["tests", tests], ["build", build], ["room", room]].every(([step, { ok }]) => ok && code(step) === 0);
  if (ok !== result.ok) throw new Error(`${name}: the verdict does not follow from its commands`);
  if (ok) passed++;
  rows.push([`${name}${result.public ? "" : " (private)"}`, `\`${commit}\``, result.dependency, `${cell("tests", tests)}, ${tests.passed} tests`,
    cell("build", build), cell("room", room), day(result.finishedAt), `[json](../interop/apps/results/${name}.json)${result.public ? `, [log](../interop/apps/results/logs/${name}.log)` : ""}`,
    ok ? "**passed**" : "**not passed**"]);
}
const head = ["App", "Commit", "mistseed", "Tests", "Build", "Room", "Checked (JST)", "Evidence", "Verdict"];
const part = `${START}\n**${passed} of ${APPS.length} apps passed all three conditions.**\n\n${[head, head.map(() => "---"), ...rows].map(row => `| ${row.join(" | ")} |`).join("\n")}\n${END}`;
const text = await readFile(file, "utf8"), from = text.indexOf(START), to = text.indexOf(END);
if (from < 0 || to < from) throw new Error("docs/app-checks.md has no markers");
const next = text.slice(0, from) + part + text.slice(to + END.length);
if (process.argv.includes("--check")) {
  if (next !== text) { console.error("docs/app-checks.md differs from the results"); process.exitCode = 1; }
} else await writeFile(file, next);
console.log(`${passed} of ${APPS.length} apps passed all three conditions.`);
