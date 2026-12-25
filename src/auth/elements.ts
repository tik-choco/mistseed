// <mist-device-status> and <mist-pairing>: tell the person that this device lost its connection to them, and pair it again.
import { formatPairingCode, normalizePairingCode } from "../identity/pairing.js";
import { pairingError, type PairingError } from "../identity/pairing-error.js";
import type { DeviceStatus } from "./device.js";
import type { Peer } from "./peer.js";
import type { AuthRoom } from "./room.js";

export type AuthLocale = "en" | "ja" | "zh";
const TEXT = {
  en: {
    until: "Until {date}", expired: "Reconnection needed", revoked: "This device was removed", reconnect: "Reconnect", reconnecting: "Reconnecting…",
    code: "Pairing code", pair: "Connect", pairing: "Connecting…", close: "Close", unconfirmed: "{name} (unconfirmed)",
    error_code: "Check the code", error_timeout: "No answer", error_rejected: "Refused", error_network: "No network", error_failed: "Could not connect",
  },
  ja: {
    until: "{date} まで", expired: "再接続が必要", revoked: "この端末は解除されました", reconnect: "つなぎ直す", reconnecting: "接続中…",
    code: "ペアリングコード", pair: "接続", pairing: "接続中…", close: "閉じる", unconfirmed: "{name}（未確認）",
    error_code: "コードを確認してください", error_timeout: "応答がありません", error_rejected: "拒否されました", error_network: "ネットワークに接続できません", error_failed: "接続できませんでした",
  },
  zh: {
    until: "有效期至 {date}", expired: "需要重新连接", revoked: "此设备已被移除", reconnect: "重新连接", reconnecting: "正在连接…",
    code: "配对码", pair: "连接", pairing: "正在连接…", close: "关闭", unconfirmed: "{name}（未确认）",
    error_code: "请检查配对码", error_timeout: "没有响应", error_rejected: "已被拒绝", error_network: "无法连接网络", error_failed: "无法连接",
  },
} satisfies Record<AuthLocale, Record<string, string>>;

function localeOf(tag: string | null | undefined): AuthLocale {
  const lang = (tag || globalThis.document?.documentElement.lang || globalThis.navigator?.language || "en").toLowerCase();
  return lang.startsWith("ja") ? "ja" : lang.startsWith("zh") ? "zh" : "en";
}

/**
 * The name to show for a peer: of the person, or of the one last confirmed, marked as unconfirmed.
 * `nameOf` looks a DID up, e.g. in your contacts. Undefined when nobody is proven or no name is known.
 */
export function peerLabel(peer: Pick<Peer, "person" | "unconfirmed">, nameOf: (did: string) => string | undefined, locale?: string): string | undefined {
  const last = peer.unconfirmed === undefined ? undefined : nameOf(peer.unconfirmed);
  if (last !== undefined) return TEXT[localeOf(locale)].unconfirmed.replace("{name}", () => last);
  return peer.person === undefined ? undefined : nameOf(peer.person);
}

const CSS = `
:host { display: block; font: inherit; color: var(--mist-fg, inherit); }
:host([hidden]) { display: none; }
* { box-sizing: border-box; }
.row { display: flex; align-items: center; gap: .5rem; min-height: 2.75rem; }
.idle { visibility: hidden; }
svg { width: 1.1em; height: 1.1em; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.text { overflow-wrap: anywhere; }
.expiring { color: var(--mist-muted, #6d7772); font-size: .85em; }
.warn svg { color: var(--mist-warn, #a65f00); }
button, input { font: inherit; color: inherit; min-height: 2.75rem; border: 1px solid var(--mist-border, rgba(127, 127, 127, .35)); border-radius: .5rem; background: var(--mist-bg, transparent); }
button { padding: .4rem .8rem; font-weight: 600; cursor: pointer; white-space: nowrap; }
button:disabled { opacity: .5; cursor: default; }
button.primary { color: var(--mist-bg, #fff); background: var(--mist-accent, #315fbd); border-color: var(--mist-accent, #315fbd); }
:focus-visible { outline: 2px solid var(--mist-accent, #315fbd); outline-offset: 2px; }
form { display: grid; gap: .4rem; margin: 0; }
label { font-weight: 600; }
.field { display: flex; gap: .5rem; }
input { flex: 1; min-width: 0; padding: .4rem .6rem; letter-spacing: .05em; text-transform: uppercase; }
.error { min-height: 1.5em; margin: 0; font-size: .9em; color: var(--mist-danger, #b3261e); }
dialog { width: min(26rem, calc(100vw - 2rem)); padding: 1rem; border: 1px solid var(--mist-border, rgba(127, 127, 127, .35)); border-radius: .75rem; color: var(--mist-fg, CanvasText); background: var(--mist-bg, Canvas); }
.close { display: flex; justify-content: flex-end; }
`;

const HTMLElementBase = (globalThis.HTMLElement ?? class {}) as typeof HTMLElement;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function icon(path: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), shape = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}
const CLOCK = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2", WARNING = "M12 4 2.5 20h19zM12 10v4M12 17v.01";

abstract class MistElement extends HTMLElementBase {
  static observedAttributes = ["locale"];
  protected readonly root: ShadowRoot;
  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    // Not a <style> element, which a Content-Security-Policy may refuse.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    this.root.adoptedStyleSheets = [sheet];
  }
  protected get text() { return TEXT[localeOf(this.getAttribute("locale"))]; }
  /** Takes over properties that were set before the element was defined. */
  protected upgrade(...names: string[]): void {
    for (const name of names) {
      if (!Object.hasOwn(this, name)) continue;
      const value: unknown = Reflect.get(this, name);
      Reflect.deleteProperty(this, name);
      Reflect.set(this, name, value);
    }
  }
  attributeChangedCallback(): void { if (this.isConnected) this.render(); }
  protected abstract render(): void;
}

/** Pairs with the code, e.g. `code => pairWithDevice({ code, leaf, app })`. */
export type PairFunction = (code: string) => Promise<unknown>;

/** Asks for a pairing code. Set `pair`. Fires `mist-paired` when it succeeded. */
export class MistPairingElement extends MistElement {
  #pair?: PairFunction;
  #busy = false;
  #error?: PairingError;
  #label?: HTMLLabelElement;
  #input!: HTMLInputElement;
  #button!: HTMLButtonElement;
  #message!: HTMLParagraphElement;

  get pair(): PairFunction | undefined { return this.#pair; }
  set pair(value: PairFunction | undefined) { this.#pair = value; if (this.isConnected) this.render(); }

  connectedCallback(): void { this.upgrade("pair"); this.render(); }
  override focus(): void { this.#input?.focus(); }

  #build(): void {
    this.#input = el("input", { id: "code", type: "text", autocomplete: "off", spellcheck: false, maxLength: 40 });
    this.#input.setAttribute("autocapitalize", "characters");
    this.#input.setAttribute("aria-describedby", "error");
    this.#input.addEventListener("input", () => { this.#error = undefined; this.render(); });
    this.#button = el("button", { type: "submit", className: "primary" });
    this.#message = el("p", { id: "error", className: "error" });
    this.#message.setAttribute("role", "status");
    this.#label = el("label", { htmlFor: "code" });
    const form = el("form", { noValidate: true }, this.#label, el("div", { className: "field" }, this.#input, this.#button), this.#message);
    form.addEventListener("submit", event => { event.preventDefault(); void this.#submit(); });
    this.root.append(form);
  }

  async #submit(): Promise<void> {
    const pair = this.#pair;
    if (!pair || this.#busy) return;
    const code = normalizePairingCode(this.#input.value);
    if (!code) { this.#error = "code"; this.render(); return; }
    this.#input.value = formatPairingCode(code);
    this.#busy = true;
    this.#error = undefined;
    this.render();
    let done = false;
    try { await pair(code); done = true; } catch (error) { this.#error = pairingError(error); }
    this.#busy = false;
    if (done) this.#input.value = ""; // a code works once
    this.render();
    if (done) this.dispatchEvent(new CustomEvent("mist-paired", { bubbles: true, composed: true }));
  }

  protected render(): void {
    if (!this.#label) this.#build();
    const { text } = this;
    this.#label!.textContent = text.code;
    this.#input.readOnly = this.#busy;
    this.#button.textContent = this.#busy ? text.pairing : text.pair;
    this.#button.disabled = this.#busy || !this.#pair;
    this.#message.textContent = this.#error ? text[`error_${this.#error}`] : "";
  }
}

export type DeviceStatusSource = Pick<AuthRoom, "status" | "subscribe" | "reconnect">;

/**
 * Shows when this device is about to stop, or stopped, counting as the person's, with the button that fixes it. Set `source` to
 * the room of `createAuthRoom` and `pair`. Keeps its height in every state; pairing opens above the page and changes nothing else in it.
 */
export class MistDeviceStatusElement extends MistElement {
  #source?: DeviceStatusSource;
  #pair?: PairFunction;
  #stop?: () => void;
  #busy = false;
  #row?: HTMLDivElement;
  #dialog!: HTMLDialogElement;
  #pairing!: MistPairingElement;
  #close!: HTMLButtonElement;
  #button!: HTMLButtonElement;
  #shown = "";

  get source(): DeviceStatusSource | undefined { return this.#source; }
  set source(value: DeviceStatusSource | undefined) { if (value !== this.#source) { this.#source = value; this.#bind(); } }
  get pair(): PairFunction | undefined { return this.#pair; }
  set pair(value: PairFunction | undefined) { this.#pair = value; if (this.isConnected) this.render(); }

  connectedCallback(): void { this.upgrade("source", "pair"); this.#bind(); }
  disconnectedCallback(): void { this.#stop?.(); this.#stop = undefined; }
  #bind(): void {
    this.#stop?.();
    this.#stop = undefined;
    if (!this.isConnected) return;
    this.#stop = this.#source?.subscribe(() => this.render());
    this.render();
  }

  #build(): void {
    this.#row = el("div", { className: "row idle" });
    this.#row.setAttribute("role", "status");
    this.#button = el("button", { type: "button" });
    this.#button.addEventListener("click", () => void this.#reconnect());
    this.#pairing = document.createElement("mist-pairing") as MistPairingElement;
    this.#pairing.addEventListener("mist-paired", () => this.#dialog.close());
    this.#close = el("button", { type: "button" });
    this.#close.addEventListener("click", () => this.#dialog.close());
    this.#dialog = el("dialog", {}, this.#pairing, el("div", { className: "close" }, this.#close));
    this.root.append(this.#row, this.#dialog);
  }

  async #reconnect(): Promise<void> {
    const source = this.#source;
    if (!source || this.#busy) return;
    this.#busy = true;
    this.render();
    let back = false;
    try { back = await source.reconnect(); } catch (error) { console.warn("mistseed: reconnect", error); }
    this.#busy = false;
    this.render();
    if (back || !this.isConnected || source !== this.#source || !this.#dialog || this.#dialog.open) return;
    const { state } = source.status();
    if (!this.#pair || (state !== "expired" && state !== "replaced")) return;
    this.#dialog.showModal();
    this.#pairing.focus();
  }

  protected render(): void {
    if (!this.#row) this.#build();
    const { text } = this, locale = this.getAttribute("locale") ?? "";
    this.#pairing.setAttribute("locale", locale || localeOf(null));
    this.#pairing.pair = this.#pair;
    this.#close.textContent = text.close;
    const status: DeviceStatus = this.#source?.status() ?? { state: "none", uses: [] };
    // The root came back while the person was looking for a code.
    if ((status.state === "active" || status.state === "expiring" || status.state === "revoked") && this.#dialog.open) this.#dialog.close();
    this.#button.textContent = this.#busy ? text.reconnecting : text.reconnect;
    this.#button.disabled = this.#busy;

    const broken = status.state === "expired" || status.state === "replaced";
    const label = broken ? text.expired : status.state === "revoked" ? text.revoked : status.state === "expiring" ? text.until.replace("{date}", () =>
      new Intl.DateTimeFormat(locale || localeOf(null), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(status.exp)) : "";
    const shown = `${status.state}\n${label}`;
    if (shown === this.#shown) return; // keeps the focus on the button
    this.#shown = shown;
    this.#row!.className = `row ${label ? status.state === "expiring" ? "expiring" : "warn" : "idle"}`;
    this.#row!.replaceChildren(...(label ? [icon(status.state === "expiring" ? CLOCK : WARNING), el("span", { className: "text" }, label)] : []), ...(broken ? [this.#button] : []));
  }
}

/** Runs on import. Does nothing outside a browser page. */
export function defineMistAuthElements(): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") return;
  if (!customElements.get("mist-pairing")) customElements.define("mist-pairing", MistPairingElement);
  if (!customElements.get("mist-device-status")) customElements.define("mist-device-status", MistDeviceStatusElement);
}
defineMistAuthElements();

declare global {
  interface HTMLElementTagNameMap { "mist-pairing": MistPairingElement; "mist-device-status": MistDeviceStatusElement }
}
