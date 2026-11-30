import { describe, expect, it } from "vitest";
import {
  normalizeTcLinkaiProfile, normalizeGdmWorldProfile, normalizeMistlIpcProfile, normalizeMistlPeerProfile,
  normalizeTcChatSharedProfile, normalizeTcChatPeerProfile, normalizeTcVrmViewerSharedProfile,
  normalizeTcVrsns2SharedProfile, normalizeTcVrsns2GameProfile, normalizeTcTravelProfile,
  normalizeTcStorageProfile, normalizeTcTownProfile, normalizeTcNoteProfile, normalizeTcNewsProfile,
  normalizeTcJukeboxProfile,
} from "../profile/index.js";

const png = { bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), mime: "image/png" };
const pngBase64 = "iVBORw0KGgo=";
const portrait = `data:image/png;base64,${pngBase64}`;
const timestamp = "2026-07-28T12:30:00.123+09:00";
const updatedAt = Date.parse(timestamp);
const cid = "cid:Ab_12-9";
const sealed = `${cid}.${"A".repeat(43)}`;

describe("legacy profiles", () => {
  it("tc-linkai: maps name/color, a VRM ref, inline portrait and local uid separately", () => {
    const original = Object.freeze({ name: "  Tea  ", color: "#ABC", avatarCid: sealed, portrait, uid: "local-uid" });
    expect(normalizeTcLinkaiProfile(original)).toEqual({
      body: { displayName: "Tea", color: "#aabbcc" }, vrmRef: sealed, inlineImage: png, aliases: { uid: "local-uid" },
    });
    expect(original.portrait).toBe(portrait);
  });

  it("gdm-world: avatarCid is an image, not a VRM ref", () => {
    const links = [{ url: "https://example.test/", label: "site" }];
    expect(normalizeGdmWorldProfile({ displayName: "Tea", bio: "about", links, updatedAt, avatarCid: cid })).toEqual({
      body: { displayName: "Tea", bio: "about", links, updatedAt, imageCid: cid }, aliases: {},
    });
    expect(normalizeGdmWorldProfile({ avatarCid: sealed })).toEqual({ aliases: {} });
  });

  it("mistl IPC: maps snake_case fields and retains both image candidates", () => {
    expect(normalizeMistlIpcProfile({ display_name: "Tea", bio: "", avatar_cid: cid, avatar_thumb: portrait, updated_at: timestamp })).toEqual({
      body: { displayName: "Tea", bio: "", imageCid: cid, updatedAt }, inlineImage: png, aliases: {},
    });
  });

  it("mistl peer: maps peer name/avatar rather than the IPC fields", () => {
    expect(normalizeMistlPeerProfile({ name: "Tea", display_name: "Other", bio: "about", avatar: portrait, avatar_cid: cid, updated_at: timestamp })).toEqual({
      body: { displayName: "Tea", bio: "about", imageCid: cid, updatedAt }, inlineImage: png, aliases: {},
    });
  });

  it("tc-chat shared: reads fallback name, image CID, and separate VRM", () => {
    expect(normalizeTcChatSharedProfile({ display_name: " ", name: "Tea", bio: "about", avatar: cid, vrm: sealed, updatedAt: timestamp })).toEqual({
      body: { displayName: "Tea", bio: "about", imageCid: cid, updatedAt }, vrmRef: sealed, aliases: {},
    });
    expect(normalizeTcChatSharedProfile({ display_name: "primary", name: "fallback" }).body?.displayName).toBe("primary");
  });

  it("tc-chat peer: maps avatarCid only as an image, ignoring VRM fields", () => {
    expect(normalizeTcChatPeerProfile({ displayName: "Tea", avatarCid: cid, bio: "about", updatedAt, vrm: sealed })).toEqual({
      body: { displayName: "Tea", bio: "about", imageCid: cid, updatedAt }, aliases: {},
    });
  });

  it("tc-vrm-viewer shared: decodes avatarMime + avatarBase64, not a ref", () => {
    expect(normalizeTcVrmViewerSharedProfile({ name: "Tea", avatarMime: "image/png", avatarBase64: pngBase64, updatedAt: timestamp, avatarCid: sealed })).toEqual({
      body: { displayName: "Tea", updatedAt }, inlineImage: png, aliases: {},
    });
  });

  it("tc-vrsns2 shared: uses the same shared record mapping", () => {
    expect(normalizeTcVrsns2SharedProfile({ name: "Tea", avatarMime: "image/png", avatarBase64: pngBase64 })).toEqual({
      body: { displayName: "Tea" }, inlineImage: png, aliases: {},
    });
  });

  it("tc-vrsns2 game: avatarCid is VRM", () => {
    expect(normalizeTcVrsns2GameProfile({ name: "Tea", color: "#123456", avatarCid: cid, avatarBase64: pngBase64 })).toEqual({
      body: { displayName: "Tea", color: "#123456" }, vrmRef: cid, aliases: {},
    });
  });

  it("tc-travel: maps local JPEG, member image CID, emoji and separate VRM", () => {
    const jpeg = { bytes: Uint8Array.of(0xff, 0xd8, 0xff), mime: "image/jpeg" };
    expect(normalizeTcTravelProfile({ name: "Tea", color: "#123456", avatarImage: "data:image/jpeg;base64,/9j/", avatarEmoji: "🧭", vrmCid: sealed })).toEqual({
      body: { displayName: "Tea", color: "#123456", emoji: "🧭" }, inlineImage: jpeg, vrmRef: sealed, aliases: {},
    });
    expect(normalizeTcTravelProfile({ avatarCid: cid, avatarEmoji: "🧭", vrmCid: sealed })).toEqual({
      body: { imageCid: cid, emoji: "🧭" }, vrmRef: sealed, aliases: {},
    });
  });

  it("tc-storage", () => expect(normalizeTcStorageProfile({ profileName: "Tea" })).toEqual({ body: { displayName: "Tea" }, aliases: {} }));
  it("tc-town", () => expect(normalizeTcTownProfile({ displayName: "Tea" })).toEqual({ body: { displayName: "Tea" }, aliases: {} }));
  it("tc-note", () => expect(normalizeTcNoteProfile({ name: "Tea", color: "#ABCDEF" })).toEqual({ body: { displayName: "Tea", color: "#abcdef" }, aliases: {} }));
  it("tc-news", () => expect(normalizeTcNewsProfile({ userName: "Tea" })).toEqual({ body: { displayName: "Tea" }, aliases: {} }));
  it("tc-jukebox", () => expect(normalizeTcJukeboxProfile({ displayName: "Tea" })).toEqual({ body: { displayName: "Tea" }, aliases: {} }));

  it("omits missing or invalid fields and malformed inline data, without inventing profile metadata", () => {
    expect(normalizeTcLinkaiProfile(null)).toEqual({ aliases: {} });
    expect(normalizeTcLinkaiProfile({ name: " ", color: "red", portrait: "data:image/png;base64,!", avatarCid: "a.b", uid: 3 })).toEqual({ aliases: {} });
    expect(normalizeMistlPeerProfile({ name: "Tea", avatar_cid: sealed, updated_at: "yesterday", avatar: "https://example.test/" })).toEqual({ body: { displayName: "Tea" }, aliases: {} });
    expect(normalizeMistlIpcProfile({ updated_at: "2026-02-30T00:00:00Z" })).toEqual({ aliases: {} });
    expect(normalizeTcVrmViewerSharedProfile({ avatarMime: "image/svg+xml", avatarBase64: pngBase64 })).toEqual({ aliases: {} });
    expect(normalizeTcVrsns2SharedProfile({ avatarMime: "image/png", avatarBase64: "a" })).toEqual({ aliases: {} });
  });
});
