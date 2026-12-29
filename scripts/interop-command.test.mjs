import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandLine } from "../interop/command.mjs";

const cwd = realpathSync(".");
const show = [process.execPath, "-e", "console.log(JSON.stringify([process.cwd(), process.env.ADDED, ...process.argv.slice(1)]))", "--"];

describe("commandLine", () => {
  it.skipIf(process.platform === "win32")("gives the program the same directory, variables and arguments", () => {
    const places = { WORK: "/dummy/a 'b' $c", ROOT: cwd };
    const args = ["--test-name-pattern=follows|takes over", "", "it's", "$HOME `id` \\ \"q\"", "a;b&c>d<e", "*", "~", "#", "line\nbreak",
      places.WORK, `${places.WORK}/a b`, `--out=${places.WORK}/x:${cwd}`];
    const added = `${places.WORK}/a|b c`;
    const line = commandLine([...show, ...args], { cwd, env: { ADDED: added }, places });
    const output = execFileSync("sh", ["-c", line], { cwd: "/", env: { ...process.env, ...places }, encoding: "utf8" });
    expect(JSON.parse(output)).toEqual([cwd, added, ...args]);
  });

  it("is readable and names no directory of this machine", () => {
    const line = commandLine(["node", "--test-name-pattern=follows|takes over", "/tmp/w/app", "/opt/dummy/tool"],
      { cwd: "/tmp/w/app", env: { BROWSER: "/opt/dummy/shell" }, places: { WORK: "/tmp/w", HOME: "/opt/dummy" } });
    expect(line).toBe(`cd "$WORK"/app && BROWSER="$HOME"/shell node '--test-name-pattern=follows|takes over' "$WORK"/app "$HOME"/tool`);
  });
});
