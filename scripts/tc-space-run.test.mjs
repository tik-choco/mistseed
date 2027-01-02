import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { record } from "../interop/tc-space/run.mjs";

describe("tc-space verification", () => {
  let work, destination;
  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), "tc-space-test-"));
    destination = join(work, "results.json");
  });
  afterEach(() => rm(work, { recursive: true, force: true }));

  const results = async () => JSON.parse(await readFile(destination, "utf8"));
  const execute = source => record(work, destination, async (cwd, run) => {
    await run(cwd, "node", "-e", source);
    return { ok: true };
  });

  it("records only the measurements from a successful command", async () => {
    await expect(execute(`
      console.log('round 1');
      console.log('reach {"ok":true}');
      console.log('{invalid}');
      console.log('{"count":2}');
    `)).resolves.toBe(true);
    expect(await results()).toMatchObject({ ok: true, commands: [{ code: 0, measured: [{ ok: true }, { count: 2 }] }] });
  });

  it("does not turn trailing digits into measurements", async () => {
    await execute("console.log('Tests 12'); console.error('round 0')");
    const { commands } = await results();
    expect(commands[0]).not.toHaveProperty("measured");
  });

  it("records a nonzero exit as a failure", async () => {
    await expect(execute("process.exit(7)")).rejects.toThrow("ended with 7");
    expect(await results()).toMatchObject({ ok: false, commands: [{ code: 7 }] });
  });

  it("records an interrupted command as a failure even after successful output", async () => {
    await execute("process.exit(0)");
    await expect(execute(`console.log('{"ok":true}'); process.kill(process.pid, 'SIGTERM')`)).rejects.toThrow("ended with SIGTERM");
    expect(await results()).toMatchObject({ ok: false, commands: [{ code: null, signal: "SIGTERM" }] });
  });
});
