import { describe, expect, it } from "vitest";
import type * as Wire from "@tik-choco/mistlib-web";
import * as local from "../mist-node.js";

// Compile-time: each local constant has exactly mistlib-web's literal type.
const same: [typeof Wire.EVENT_RAW, typeof Wire.EVENT_PEER_CONNECTED, typeof Wire.EVENT_PEER_DISCONNECTED, typeof Wire.DELIVERY_RELIABLE,
  typeof Wire.DELIVERY_UNRELIABLE_ORDERED, typeof Wire.DELIVERY_UNRELIABLE, typeof Wire.DELIVERY_RELIABLE_UNORDERED] = [local.EVENT_RAW,
  local.EVENT_PEER_CONNECTED, local.EVENT_PEER_DISCONNECTED, local.DELIVERY_RELIABLE, local.DELIVERY_UNRELIABLE_ORDERED, local.DELIVERY_UNRELIABLE, local.DELIVERY_RELIABLE_UNORDERED];

describe("mistlib constants", () => {
  it("match @tik-choco/mistlib-web's runtime exports", async () => {
    const wire = await import("@tik-choco/mistlib-web");
    const names = ["EVENT_RAW", "EVENT_PEER_CONNECTED", "EVENT_PEER_DISCONNECTED", "DELIVERY_RELIABLE", "DELIVERY_UNRELIABLE_ORDERED", "DELIVERY_UNRELIABLE", "DELIVERY_RELIABLE_UNORDERED"] as const;
    expect(names.map(name => local[name])).toEqual(names.map(name => wire[name]));
    expect(same).toHaveLength(names.length);
  });
});
