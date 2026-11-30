import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkProfileImage, createProfileImageSource, makeProfileImage, sniffImage,
  PROFILE_IMAGE_MAX_BYTES, PROFILE_IMAGE_MAX_DIMENSION,
  type ProfileImageMime,
} from "../profile/image.js";

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff);
const webp = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50);

function encoded(mime: ProfileImageMime, size?: number): Blob {
  const magic = { "image/png": png, "image/jpeg": jpeg, "image/webp": webp }[mime];
  const bytes = new Uint8Array(size ?? magic.length);
  bytes.set(magic);
  return new Blob([bytes], { type: mime });
}

const close = vi.fn();
const drawImage = vi.fn();
const fillRect = vi.fn();
const decode = vi.fn<(blob: Blob) => Promise<{ width: number; height: number; close: () => void }>>();
const convert = vi.fn<(options: ImageEncodeOptions, width: number, height: number) => Promise<Blob>>();
const canvases: { width: number; height: number }[] = [];
class MockOffscreenCanvas {
  width: number;
  height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; canvases.push(this); }
  getContext() { return { drawImage, fillRect, fillStyle: "" }; }
  convertToBlob(options: ImageEncodeOptions) { return convert(options, this.width, this.height); }
}

beforeEach(() => {
  vi.resetAllMocks();
  canvases.length = 0;
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal("OffscreenCanvas", MockOffscreenCanvas);
  decode.mockResolvedValue({ width: 128, height: 128, close });
  convert.mockImplementation(async ({ type }) => encoded(type as ProfileImageMime));
});
afterEach(() => vi.unstubAllGlobals());

describe("sniffImage", () => {
  it("recognizes only PNG, JPEG and RIFF/WEBP magic", () => {
    expect(sniffImage(png)).toBe("image/png");
    expect(sniffImage(jpeg)).toBe("image/jpeg");
    expect(sniffImage(webp)).toBe("image/webp");
    for (const bytes of [new Uint8Array(), png.slice(0, 7), jpeg.slice(0, 2), webp.slice(0, 11), Uint8Array.of(0x52, 0x49, 0x46, 0x46)]) {
      expect(sniffImage(bytes)).toBeNull();
    }
  });
});

describe("checkProfileImage", () => {
  it("checks decoded dimensions and uses sniffed MIME with exactly the supplied byte view", async () => {
    const buffer = new Uint8Array(30);
    buffer.set(png, 3);
    expect(await checkProfileImage(buffer.subarray(3, 3 + png.length))).toEqual({ mime: "image/png", width: 128, height: 128 });
    const blob = decode.mock.calls[0][0];
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png);
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects oversized or unknown bytes before decoding and accepts the inclusive byte limit", async () => {
    const oversized = new Uint8Array(PROFILE_IMAGE_MAX_BYTES + 1);
    oversized.set(png);
    expect(await checkProfileImage(oversized)).toBeNull();
    expect(await checkProfileImage(Uint8Array.of(2))).toBeNull();
    expect(decode).not.toHaveBeenCalled();
    decode.mockResolvedValue({ width: 256, height: 256, close });
    expect(await checkProfileImage(oversized.subarray(0, PROFILE_IMAGE_MAX_BYTES))).toEqual({ mime: "image/png", width: 256, height: 256 });
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([[128, 64], [257, 257], [0, 0], [1.5, 1.5]])("rejects decoded dimensions %i × %i and closes the bitmap", async (width, height) => {
    decode.mockResolvedValue({ width, height, close });
    expect(await checkProfileImage(webp)).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });

  it("returns null if decoding fails", async () => {
    decode.mockRejectedValue(new Error("bad image"));
    expect(await checkProfileImage(jpeg)).toBeNull();
  });
});

describe("makeProfileImage", () => {
  it("centre-crops a wide input to the maximum square and steps down WebP quality", async () => {
    const bitmap = { width: 800, height: 400, close };
    decode.mockResolvedValue(bitmap);
    convert.mockResolvedValueOnce(encoded("image/webp", PROFILE_IMAGE_MAX_BYTES + 1));
    expect(await makeProfileImage(png)).toEqual({ bytes: webp, mime: "image/webp" });
    expect(canvases.map(({ width, height }) => [width, height])).toEqual([[PROFILE_IMAGE_MAX_DIMENSION, PROFILE_IMAGE_MAX_DIMENSION]]);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 200, 0, 400, 400, 0, 0, 256, 256);
    expect(convert.mock.calls.map(([options]) => options)).toEqual([{ type: "image/webp", quality: 0.9 }, { type: "image/webp", quality: 0.8 }]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("does not upscale small images and falls back to JPEG when WebP returns PNG", async () => {
    const bitmap = { width: 64, height: 96, close };
    decode.mockResolvedValue(bitmap);
    convert.mockResolvedValueOnce(encoded("image/png"));
    expect(await makeProfileImage(encoded("image/png"))).toEqual({ bytes: jpeg, mime: "image/jpeg" });
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 16, 64, 64, 0, 0, 64, 64);
    expect(fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 64, 64);
    expect(convert.mock.calls.map(([options]) => options.type)).toEqual(["image/webp", "image/jpeg"]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("reduces the square size if all quality steps for both formats are too large", async () => {
    decode.mockResolvedValue({ width: 512, height: 512, close });
    convert.mockImplementation(async ({ type }, width) => encoded(type as ProfileImageMime, width === 256 ? PROFILE_IMAGE_MAX_BYTES + 1 : 100));
    const result = await makeProfileImage(png);
    expect(result.mime).toBe("image/webp");
    expect(result.bytes.byteLength).toBe(100);
    expect(canvases.map(c => c.width)).toEqual([256, 128]);
    expect(convert.mock.calls.filter(([, width]) => width === 256)).toHaveLength(12);
  });

  it("uses DOM canvas when OffscreenCanvas is unavailable", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    const canvas = {
      width: 0, height: 0, getContext: vi.fn(() => ({ drawImage, fillRect, fillStyle: "" })),
      toBlob: vi.fn((callback: (value: Blob) => void, type: ProfileImageMime) => callback(encoded(type))),
    };
    vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });
    expect(await makeProfileImage(webp)).toEqual({ bytes: webp, mime: "image/webp" });
    expect([canvas.width, canvas.height]).toEqual([128, 128]);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/webp", 0.9);
    expect(close).toHaveBeenCalledOnce();
  });

  it("falls back after a rejected encoder and rejects if neither format works", async () => {
    convert.mockRejectedValueOnce(new Error("unsupported"));
    expect(await makeProfileImage(png)).toEqual({ bytes: jpeg, mime: "image/jpeg" });
    convert.mockResolvedValue(encoded("image/png"));
    await expect(makeProfileImage(png)).rejects.toThrow("Cannot encode");
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid decoded image and closes it", async () => {
    decode.mockResolvedValue({ width: 0, height: 128, close });
    await expect(makeProfileImage(png)).rejects.toThrow("Invalid image dimensions");
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("createProfileImageSource", () => {
  it("fetches by bare CID with the size limit and publishes a validated pinned snapshot", async () => {
    const fetch = vi.fn(async (_cid: string, _limit: number) => webp);
    const store = vi.fn(async (_name: string, _bytes: Uint8Array, _pin: boolean) => "cid:stored");
    const source = createProfileImageSource({ fetch, store });
    const fetched = await source.get("cid:image");
    expect(fetched).toEqual(webp);
    expect(fetched).not.toBe(webp);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("cid:image", PROFILE_IMAGE_MAX_BYTES);
    expect(await source.publish("profile.webp", webp)).toBe("cid:stored");
    expect(store).toHaveBeenCalledExactlyOnceWith("profile.webp", webp, true);
    expect(store.mock.calls[0][1]).not.toBe(webp);
    expect(await source.publish("profile.webp", webp, { pin: false })).toBe("cid:stored");
    expect(store).toHaveBeenLastCalledWith("profile.webp", webp, false);
  });

  it("rejects invalid CIDs, oversized fetched bytes before decode, and invalid publication", async () => {
    const oversized = new Uint8Array(PROFILE_IMAGE_MAX_BYTES + 1);
    oversized.set(png);
    const fetch = vi.fn(async () => oversized);
    const store = vi.fn(async () => "cid:stored");
    const source = createProfileImageSource({ fetch, store });
    await expect(source.get("cid.key")).rejects.toThrow("Invalid profile image CID");
    expect(fetch).not.toHaveBeenCalled();
    await expect(source.get("cid:image")).rejects.toThrow("Invalid profile image");
    await expect(source.publish("bad.png", oversized)).rejects.toThrow("Invalid profile image");
    expect(decode).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    await expect(source.publish("bad.png", Uint8Array.of(1))).rejects.toThrow("Invalid profile image");
    expect(store).not.toHaveBeenCalled();
  });

  it("validates fetched dimensions and rejects an invalid store result", async () => {
    const source = createProfileImageSource({ fetch: async () => jpeg, store: async () => "invalid.ref" });
    decode.mockResolvedValueOnce({ width: 16, height: 32, close });
    await expect(source.get("cid:image")).rejects.toThrow("Invalid profile image");
    await expect(source.publish("profile.jpg", jpeg)).rejects.toThrow("Invalid profile image CID returned by store");
  });

  it("bounds the caller's wait for a pending fetch", async () => {
    vi.useFakeTimers();
    try {
      let resolve!: (bytes: Uint8Array) => void;
      const source = createProfileImageSource({ fetch: () => new Promise(r => { resolve = r; }), timeoutMs: 20 });
      const rejection = expect(source.get("cid:image")).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(20);
      await rejection;
      resolve(webp);
      await vi.runAllTimersAsync();
    } finally { vi.useRealTimers(); }
  });
});
