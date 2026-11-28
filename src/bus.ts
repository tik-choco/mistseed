import { assertAppName } from "./app-name.js";

export const BUS_VERSION = 1;
export type SharedAppName = string;

export interface SharedRecord {
  cid: string;
  meta: Record<string, unknown>;
  updatedAt: string;
  from: SharedAppName;
}

export interface SharedBusMessage {
  v: 1;
  type: "updated";
  topic: string;
  cid: string;
  from: SharedAppName;
  updatedAt: string;
}

export interface SharedBus {
  publish(topic: string, cid: string, meta: Record<string, unknown>): void;
  read(topic: string): SharedRecord | null;
  subscribe(topic: string, callback: (record: SharedRecord) => void): () => void;
}

const CHANNEL_NAME = "tc-shared-bus-v1";
const LOCAL_EVENT_NAME = "tc-shared-bus-local-update";
const sharedKey = (topic: string) => `tc-shared-${topic}-v1`;

function isSharedRecord(value: unknown): value is SharedRecord {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.cid === "string" && typeof record.updatedAt === "string" && typeof record.from === "string" &&
    record.meta !== null && typeof record.meta === "object" && !Array.isArray(record.meta);
}

function isSharedBusMessage(value: unknown): value is SharedBusMessage {
  if (value === null || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  return message.v === 1 && message.type === "updated" && typeof message.topic === "string" &&
    typeof message.cid === "string" && typeof message.from === "string" && typeof message.updatedAt === "string";
}

function openChannel(): BroadcastChannel | null {
  try { return new BroadcastChannel(CHANNEL_NAME); } catch { return null; }
}

function read(topic: string): SharedRecord | null {
  try {
    const raw = localStorage.getItem(sharedKey(topic));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSharedRecord(parsed) ? parsed : null;
  } catch { return null; }
}

function subscribe(topic: string, callback: (record: SharedRecord) => void): () => void {
  const key = sharedKey(topic);
  const channel = openChannel();
  const target = typeof window === "undefined" ? undefined : window;
  function notifyFromRecord() {
    const record = read(topic);
    if (record) callback(record);
  }
  function onChannelMessage(event: MessageEvent<unknown>) {
    const message = event.data;
    if (isSharedBusMessage(message) && message.topic === topic) notifyFromRecord();
  }
  function onLocalEvent(event: Event) {
    const message = (event as CustomEvent<unknown>).detail;
    if (isSharedBusMessage(message) && message.topic === topic) notifyFromRecord();
  }
  function onStorageEvent(event: StorageEvent) {
    if (event.key === key) notifyFromRecord();
  }
  channel?.addEventListener("message", onChannelMessage);
  target?.addEventListener(LOCAL_EVENT_NAME, onLocalEvent);
  target?.addEventListener("storage", onStorageEvent);
  return () => {
    channel?.removeEventListener("message", onChannelMessage);
    channel?.close();
    target?.removeEventListener(LOCAL_EVENT_NAME, onLocalEvent);
    target?.removeEventListener("storage", onStorageEvent);
  };
}

export function createSharedBus(appName: string): SharedBus {
  assertAppName(appName);
  function publish(topic: string, cid: string, meta: Record<string, unknown>): void {
    const record: SharedRecord = { cid, meta, updatedAt: new Date().toISOString(), from: appName };
    try { localStorage.setItem(sharedKey(topic), JSON.stringify(record)); }
    catch (error) { console.warn(`tc-shared-bus: failed to persist topic "${topic}"`, error); }

    const message: SharedBusMessage = { v: 1, type: "updated", topic, cid, from: appName, updatedAt: record.updatedAt };
    try { window.dispatchEvent(new CustomEvent<SharedBusMessage>(LOCAL_EVENT_NAME, { detail: message })); }
    catch (error) { console.warn(`tc-shared-bus: failed to dispatch local event for topic "${topic}"`, error); }
    const channel = openChannel();
    try { channel?.postMessage(message); }
    catch (error) { console.warn(`tc-shared-bus: failed to broadcast topic "${topic}"`, error); }
    finally { channel?.close(); }
  }
  return { publish, read, subscribe };
}
