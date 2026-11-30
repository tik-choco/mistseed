import { describe, expect, it } from "vitest";
import { nextProfileRevision, type ProfileRevision } from "../profile/index.js";

describe("nextProfileRevision", () => {
  const previous: ProfileRevision = { rev: 4, body: { displayName: "茶子", color: "#123456", updatedAt: 100 } };

  it("starts at revision 1 and uses now, even if the draft has an updatedAt", () => {
    expect(nextProfileRevision(undefined, { displayName: "茶子", updatedAt: 1 }, 42)).toEqual({
      rev: 1, body: { displayName: "茶子", updatedAt: 42 },
    });
  });

  it("keeps updatedAt for identical content, ignoring object key order, timestamps and undefined optional fields", () => {
    const before = { rev: 8, body: { ...previous.body, links: [{ url: "https://example.test/", label: "site" }] } };
    const draft = { bio: undefined, updatedAt: 200, links: [{ label: "site", url: "https://example.test/" }], color: "#123456", displayName: "茶子" };
    expect(nextProfileRevision(before, draft, 500)).toEqual({ rev: 9, body: before.body });
  });

  it.each([99, 100, 101, 200])("advances the timestamp monotonically with now=%i", now => {
    expect(nextProfileRevision(previous, { ...previous.body, bio: "new" }, now)).toEqual({
      rev: 5, body: { ...previous.body, bio: "new", updatedAt: Math.max(now, 101) },
    });
  });

  it("clears omitted optional fields rather than merging them", () => {
    expect(nextProfileRevision(previous, { displayName: "茶子" }, 1)).toEqual({
      rev: 5, body: { displayName: "茶子", updatedAt: 101 },
    });
  });

  it("detects order changes in links and leaves the previous and draft unchanged", () => {
    const links = [{ url: "https://example.test/a" }, { url: "https://example.test/b" }];
    const before = { rev: 1, body: { ...previous.body, links } };
    const draft = { ...previous.body, links: [links[1], links[0]] };
    const result = nextProfileRevision(before, draft, 0);
    expect(result.body).toEqual({ ...draft, updatedAt: 101 });
    expect(result.body.links).not.toBe(draft.links);
    expect(before.body.links).toEqual(links);
    expect(draft.updatedAt).toBe(100);
  });

  it("rejects revision or timestamp overflow", () => {
    expect(() => nextProfileRevision({ ...previous, rev: Number.MAX_SAFE_INTEGER }, previous.body, 0)).toThrow(RangeError);
    expect(() => nextProfileRevision({ ...previous, body: { ...previous.body, updatedAt: Number.MAX_SAFE_INTEGER } }, { displayName: "new" }, 0)).toThrow(RangeError);
  });
});
