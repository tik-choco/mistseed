// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { peerLabel, type DeviceStatusSource, type MistDeviceStatusElement } from "../auth/elements.js";
import type { DeviceStatus } from "../auth/index.js";
import { IdentityError } from "../identity/errors.js";

let status: DeviceStatus, changed: () => void, reconnect: ReturnType<typeof vi.fn<() => Promise<boolean>>>, stopped: number;
const exp = Date.UTC(2027, 0, 5);
const source: DeviceStatusSource = { status: () => status, subscribe: cb => { changed = cb; return () => { stopped++; }; }, reconnect: () => reconnect() };
const set = (next: DeviceStatus) => { status = next; changed(); };
const expired: DeviceStatus = { state: "expired", exp, restore: "auto", uses: ["chat"] };

beforeEach(() => {
  status = { state: "active", exp, uses: ["chat"] };
  stopped = 0;
  reconnect = vi.fn(async () => false);
  document.body.innerHTML = `<textarea id="draft"></textarea><mist-device-status locale="ja"></mist-device-status>`;
});
afterEach(() => { document.body.innerHTML = ""; });

function mount(pair?: (code: string) => Promise<unknown>) {
  const element = document.querySelector("mist-device-status") as MistDeviceStatusElement;
  element.source = source;
  element.pair = pair;
  const root = element.shadowRoot!, pairing = root.querySelector("mist-pairing")!;
  return {
    element, row: () => root.querySelector(".row")!, text: () => root.querySelector(".text")?.textContent, button: () => root.querySelector<HTMLButtonElement>(".row button"),
    dialog: root.querySelector("dialog")!, pairing, input: pairing.shadowRoot!.querySelector("input")!, form: pairing.shadowRoot!.querySelector("form")!, error: () => pairing.shadowRoot!.querySelector(".error")!.textContent,
  };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

it("shows each state and keeps its row", () => {
  const ui = mount();
  const row = ui.row();
  expect([row.classList.contains("idle"), ui.text()]).toEqual([true, undefined]);
  set({ state: "expiring", exp, uses: ["chat"] });
  expect(ui.text()).toMatch(/^1月.+ まで$/);
  expect(ui.button()).toBeNull();
  set(expired);
  expect([ui.text(), ui.button()?.textContent]).toEqual(["再接続が必要", "つなぎ直す"]);
  set({ state: "revoked", uses: ["chat"] });
  expect([ui.text(), ui.button()]).toEqual(["この端末は解除されました", null]);
  expect(ui.row()).toBe(row);
  ui.element.setAttribute("locale", "en");
  expect(ui.text()).toBe("This device was removed");
  ui.element.remove();
  expect(stopped).toBe(1);
});

it("tries the root first and leaves what the person typed alone", async () => {
  const pair = vi.fn(async () => undefined), ui = mount(pair), draft = document.querySelector<HTMLTextAreaElement>("#draft")!;
  draft.value = "書きかけ";
  set(expired);
  reconnect.mockImplementation(async () => { await settle(); set({ state: "active", exp, uses: ["chat"] }); return true; });
  ui.button()!.click();
  expect(ui.button()!.disabled).toBe(true);
  await settle();
  await settle();
  expect([reconnect.mock.calls.length, ui.dialog.open, ui.row().classList.contains("idle"), draft.value, draft.isConnected]).toEqual([1, false, true, "書きかけ", true]);
  expect(pair).not.toHaveBeenCalled();
});

it("opens pairing when the root is away, reports a failure and closes when paired", async () => {
  let fail = true;
  const pair = vi.fn(async (_code: string) => { if (fail) throw new IdentityError("PAIRING_TIMEOUT", "x"); set({ state: "active", exp, uses: ["chat"] }); });
  const ui = mount(pair), submit = async () => { ui.form.dispatchEvent(new Event("submit", { cancelable: true })); await settle(); };
  set(expired);
  ui.button()!.click();
  await settle();
  expect([ui.dialog.open, ui.button()!.disabled]).toEqual([true, false]);
  ui.input.value = "short";
  await submit();
  expect([ui.error(), pair.mock.calls.length]).toEqual(["コードを確認してください", 0]);
  ui.input.value = "abcd efgh jkmn pqrs";
  await submit();
  expect([ui.error(), ui.input.value, ui.dialog.open, pair.mock.calls]).toEqual(["応答がありません", "ABCD-EFGH-JKMN-PQRS", true, [["ABCDEFGHJKMNPQRS"]]]);
  fail = false;
  await submit();
  expect([ui.dialog.open, ui.input.value, ui.error()]).toEqual([false, "", ""]);
});

it("closes pairing when the root returns late", async () => {
  const ui = mount(async () => undefined);
  set(expired);
  ui.button()!.click();
  await settle();
  expect(ui.dialog.open).toBe(true);
  set({ state: "active", exp, uses: ["chat"] });
  expect(ui.dialog.open).toBe(false);
});

it("marks a name that is no longer proven", () => {
  const names = new Map([["did:alice", "$& Alice"]]), nameOf = (did: string) => names.get(did);
  expect(peerLabel({ person: "did:alice", unconfirmed: undefined }, nameOf, "ja")).toBe("$& Alice");
  expect(peerLabel({ person: "did:phone", unconfirmed: "did:alice" }, nameOf, "ja")).toBe("$& Alice（未確認）");
  expect(peerLabel({ person: undefined, unconfirmed: undefined }, nameOf)).toBeUndefined();
});
