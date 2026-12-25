import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedArgs } from "../testing.js";
import { LocalRelay, matchesFilter } from "../testing/relay.js";

const event = { id: "e1", kind: 25049, pubkey: "alice", created_at: 100, tags: [["d", "room"], ["p", "bob"]] };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("local relay", () => {
  it("matches the filters mistlib subscribes with", () => {
    expect(matchesFilter(event, {})).toBe(true);
    expect(matchesFilter(event, { kinds: [25049], authors: ["alice"], since: 100, until: 100, "#d": ["room"], "#p": ["bob"] })).toBe(true);
    for (const filter of [{ ids: ["e2"] }, { kinds: [1] }, { authors: ["bob"] }, { since: 101 }, { until: 99 }, { "#d": ["other"] }, { "#x": ["room"] }]) {
      expect(matchesFilter(event, filter), JSON.stringify(filter)).toBe(false);
    }
  });

  it("passes live events to matching subscriptions until they close", () => {
    const relay = new LocalRelay(50), a = vi.fn(), b = vi.fn();
    const from = relay.connect(a), to = relay.connect(b);
    const publish = () => { from.receive(JSON.stringify(["EVENT", event])); vi.advanceTimersByTime(50); };
    publish(); // before the subscription: not stored
    to.receive(JSON.stringify(["REQ", "s", { kinds: [1] }, { "#d": ["room"] }]));
    expect(b.mock.calls).toEqual([[JSON.stringify(["EOSE", "s"])]]);
    publish();
    expect(a).toHaveBeenLastCalledWith(JSON.stringify(["OK", "e1", true, ""]));
    expect(b).toHaveBeenLastCalledWith(JSON.stringify(["EVENT", "s", event]));
    to.receive(JSON.stringify(["CLOSE", "s"]));
    publish();
    to.receive(JSON.stringify(["REQ", "s", {}]));
    from.receive(JSON.stringify(["EVENT", event]));
    to.close(); // closed while the event is on its way
    vi.advanceTimersByTime(50);
    expect(b).toHaveBeenCalledTimes(3);
    expect(relay.events).toBe(4);
  });
});

it("lets the browser resolve the app's host only", () => {
  expect(isolatedArgs("http://127.0.0.1:4173/app/")).toContain("--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
});
