// Browser image assets for tc:profile. No network or DOM work at import time.
import { AVATAR_FETCH_TIMEOUT_MS, withTimeout } from "../avatar/timeout.js";
import { isCid } from "./body.js";

export const PROFILE_IMAGE_MAX_BYTES = 128 * 1024;
export const PROFILE_IMAGE_MAX_DIMENSION = 256;

export type ProfileImageMime = "image/png" | "image/jpeg" | "image/webp";
export type ProfileImage = { bytes: Uint8Array; mime: ProfileImageMime };
export type ProfileImageInfo = { mime: ProfileImageMime; width: number; height: number };

const matches = (bytes: Uint8Array, prefix: number[], offset = 0): boolean =>
  prefix.every((b, i) => bytes[offset + i] === b);

/** Sniffs the asset's format, not its claimed MIME type or filename. */
export function sniffImage(bytes: Uint8Array): ProfileImageMime | null {
  if (matches(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (matches(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (matches(bytes, [0x52, 0x49, 0x46, 0x46]) && matches(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

function imageBlob(bytes: Uint8Array, mime?: string | null): Blob {
  return new Blob([new Uint8Array(bytes)], { type: mime ?? "" });
}

const positiveDimension = (n: number): boolean => Number.isInteger(n) && n > 0;

/** Returns verified format and dimensions; null for any unusable received asset. */
export async function checkProfileImage(bytes: Uint8Array): Promise<ProfileImageInfo | null> {
  if (bytes.byteLength > PROFILE_IMAGE_MAX_BYTES) return null;
  const mime = sniffImage(bytes);
  if (!mime) return null;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(imageBlob(bytes, mime));
    const { width, height } = bitmap;
    if (!positiveDimension(width) || width !== height || width > PROFILE_IMAGE_MAX_DIMENSION) return null;
    return { mime, width, height };
  } catch { return null; }
  finally { bitmap?.close(); }
}

type Canvas = {
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  encode(mime: ProfileImageMime, quality: number): Promise<Blob | null>;
};

function squareCanvas(size: number): Canvas {
  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const canvas = new OffscreenCanvas(size, size);
      const ctx = canvas.getContext("2d");
      if (ctx && typeof canvas.convertToBlob === "function") {
        return { ctx, encode: (type, quality) => canvas.convertToBlob({ type, quality }) };
      }
    } catch { /* fall back to DOM canvas */ }
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) return { ctx, encode: (mime, quality) => new Promise(resolve => canvas.toBlob(resolve, mime, quality)) };
  }
  throw new Error("No browser 2D canvas available");
}

const qualities = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4];

async function encode(canvas: Canvas, mime: ProfileImageMime): Promise<ProfileImage | null> {
  for (const quality of qualities) {
    let blob: Blob | null;
    try { blob = await canvas.encode(mime, quality); }
    catch { return null; }
    // Unsupported encoders fall back to PNG in some browsers.
    if (!blob || (blob.type && blob.type !== mime)) return null;
    if (blob.size > PROFILE_IMAGE_MAX_BYTES) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (sniffImage(bytes) !== mime) return null;
    return { bytes, mime };
  }
  return null;
}

/** Centre-crops, downscales (never upscales) and encodes a local image for publishing. */
export async function makeProfileImage(input: Blob | Uint8Array): Promise<ProfileImage> {
  const blob = input instanceof Uint8Array ? imageBlob(input, sniffImage(input)) : input;
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    if (!positiveDimension(width) || !positiveDimension(height)) throw new Error("Invalid image dimensions");
    const side = Math.min(width, height);
    const draw = (canvas: Canvas, size: number) =>
      canvas.ctx.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
    // Try decreasing quality before sacrificing resolution. JPEG is the
    // fallback when WebP is unavailable or cannot fit the byte budget.
    for (let size = Math.min(side, PROFILE_IMAGE_MAX_DIMENSION); size >= 1; size = Math.floor(size / 2)) {
      const canvas = squareCanvas(size);
      draw(canvas, size);
      const webp = await encode(canvas, "image/webp");
      if (webp) return webp;
      // Composite transparency over white for JPEG.
      canvas.ctx.fillStyle = "#ffffff";
      canvas.ctx.fillRect(0, 0, size, size);
      draw(canvas, size);
      const jpeg = await encode(canvas, "image/jpeg");
      if (jpeg) return jpeg;
    }
    throw new Error("Cannot encode a profile image within the size limit");
  } finally { bitmap.close(); }
}

export interface ProfileImageSourceOptions {
  /** A custom transport can enforce maxBytes while retrieving the asset. */
  fetch?: (cid: string, maxBytes: number) => Promise<Uint8Array>;
  store?: (name: string, bytes: Uint8Array, pin: boolean) => Promise<string>;
  /** Bounds the caller's wait, but does not cancel a transport. */
  timeoutMs?: number;
}
export interface ProfileImageSource {
  /** Rejects invalid CIDs, unavailable assets or invalid image bytes/dimensions. */
  get(cid: string): Promise<Uint8Array>;
  /** Validates before storing; pinned by default. */
  publish(name: string, bytes: Uint8Array, options?: { pin?: boolean }): Promise<string>;
}

async function defaultFetch(cid: string): Promise<Uint8Array> {
  const { ensureNode, networkEnabled } = await import("../node.js");
  await ensureNode();
  const { storage_get } = await import("@tik-choco/mistlib-web");
  if (!networkEnabled()) throw new Error("Content is not available on this device");
  // The current storage_get API returns a complete Uint8Array and has no
  // maxBytes parameter. The source rejects an oversized result before decode.
  return storage_get(cid);
}

async function defaultStore(name: string, bytes: Uint8Array, pin: boolean): Promise<string> {
  const { ensureNode, networkEnabled } = await import("../node.js");
  await ensureNode();
  const { storage_add, storage_add_pinned } = await import("@tik-choco/mistlib-web");
  if (!networkEnabled()) throw new Error("Content is not available on this device");
  return pin ? storage_add_pinned(name, bytes) : storage_add(name, bytes);
}

/** Uses the shared node lazily, or caller-supplied content-store operations. */
export function createProfileImageSource({
  fetch = defaultFetch, store = defaultStore, timeoutMs = AVATAR_FETCH_TIMEOUT_MS,
}: ProfileImageSourceOptions = {}): ProfileImageSource {
  return {
    async get(cid) {
      if (!isCid(cid)) throw new Error("Invalid profile image CID");
      return withTimeout((async () => {
        const bytes = await fetch(cid, PROFILE_IMAGE_MAX_BYTES);
        if (bytes.byteLength > PROFILE_IMAGE_MAX_BYTES) throw new Error("Invalid profile image");
        const snapshot = new Uint8Array(bytes);
        if (!await checkProfileImage(snapshot)) throw new Error("Invalid profile image");
        return snapshot;
      })(), timeoutMs);
    },
    async publish(name, bytes, { pin = true } = {}) {
      // Keep the exact validated byte snapshot even if the caller mutates its buffer.
      if (bytes.byteLength > PROFILE_IMAGE_MAX_BYTES) throw new Error("Invalid profile image");
      const snapshot = new Uint8Array(bytes);
      if (!await checkProfileImage(snapshot)) throw new Error("Invalid profile image");
      const cid = await store(name, snapshot, pin);
      if (!isCid(cid)) throw new Error("Invalid profile image CID returned by store");
      return cid;
    },
  };
}
