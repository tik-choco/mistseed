// The room check every app on mistlib can run: two real browsers, real WebRTC, no server but this process.
// Runs in Node.js next to the app's Playwright. Playwright is passed in, so mistseed does not depend on it.
import { LocalRelay } from "./testing/relay.js";

/** The parts of Playwright (1.48 or later) used here; its own objects fit. */
export interface CheckPage {
  evaluate(expression: string): Promise<unknown>;
  reload(): Promise<unknown>;
  on(event: "pageerror", listener: (error: Error) => void): unknown;
}
interface CheckRoute {
  request(): { url(): string };
  abort(): Promise<void>;
  fulfill(response: { status?: number; contentType?: string; headers?: Record<string, string>; body?: string }): Promise<void>;
}
interface CheckSocket {
  url(): string;
  send(message: string): void;
  close(options?: { code?: number; reason?: string }): Promise<void>;
  onMessage(handler: (message: string | { toString(): string }) => void): void;
  onClose(handler: () => void): void;
}
export interface CheckContext {
  route(url: (url: URL) => boolean, handler: (route: CheckRoute) => Promise<void>): Promise<unknown>;
  routeWebSocket(url: RegExp, handler: (socket: CheckSocket) => void): Promise<unknown>;
  addInitScript(script: () => void): Promise<unknown>;
}
export interface CheckBrowserType<Page extends CheckPage, Context extends CheckContext> {
  launch(options: object): Promise<{
    newContext(options: { serviceWorkers: "block" }): Promise<Context & { newPage(): Promise<Page> }>;
    close(): Promise<void>;
  }>;
}

/** As different as public relays are from each other (ms). */
const RELAYS: Record<string, number> = { "relay-a.test": 30, "relay-b.test": 80, "relay-c.test": 160 };
const LOOPBACK = /^(localhost|.*\.localhost|127\..*|\[::1\]|0\.0\.0\.0)$/;

/** The relays of one check. Share one instance between the contexts that should find each other. */
export class LocalRelays {
  /** Requests outside the app that were refused. */
  readonly blocked = new Set<string>();
  #relays = new Map<string, LocalRelay>();

  get events(): number { return [...this.#relays.values()].reduce((sum, relay) => sum + relay.events, 0); }

  /**
   * Leaves a browser context with only the app at `url` and these relays; WebRTC stays real, without
   * STUN or TURN. Call it before the first page opens. Launch the browser with `isolatedArgs(url)` too.
   */
  async isolate(context: CheckContext, url: string): Promise<void> {
    const app = new URL(url).origin;
    await context.route(target => /^https?:$/.test(target.protocol) && target.origin !== app, async route => {
      const target = new URL(route.request().url());
      if (!target.pathname.endsWith("/relays.json")) {
        this.blocked.add(target.origin + target.pathname);
        return route.abort();
      }
      return route.fulfill({
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify(Object.keys(RELAYS).map(host => `wss://${host}`)),
      });
    });
    await context.routeWebSocket(/.*/, socket => {
      const { hostname } = new URL(socket.url());
      // A relay that happens to run on this machine must not take part.
      if (LOOPBACK.test(hostname)) { void socket.close({ code: 1001, reason: "isolated" }); return; }
      // One relay per host, so peers that share no relay do not meet here either.
      let relay = this.#relays.get(hostname);
      if (!relay) this.#relays.set(hostname, relay = new LocalRelay(RELAYS[hostname] ?? 30));
      const connection = relay.connect(text => {
        try { socket.send(text); } catch { /* the page is gone */ }
      });
      socket.onMessage(message => connection.receive(String(message)));
      socket.onClose(() => connection.close());
    });
    await context.addInitScript(() => {
      const page = globalThis as unknown as { RTCPeerConnection: typeof RTCPeerConnection; __roomLinks: RTCPeerConnection[] };
      const links: RTCPeerConnection[] = page.__roomLinks = [];
      page.RTCPeerConnection = class extends page.RTCPeerConnection {
        constructor(config?: RTCConfiguration) {
          super({ ...config, iceServers: [] });
          links.push(this);
        }
      };
    });
  }
}

/** Chromium arguments: no name but the app's host resolves, and WebRTC works without mDNS. */
export function isolatedArgs(url: string): string[] {
  return [
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(url).hostname}`,
    "--disable-features=WebRtcHideLocalIpsWithMdns",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
  ];
}

export interface RoomPlayer { room: string; name: "a" | "b"; peer: "a" | "b" }
/** `n` counts up over the whole check, for apps that show a state (a page number, a position) instead of text. */
export interface RoomMessage extends RoomPlayer { text: string; n: number }
type Hook<Page, Info> = (page: Page, info: Info) => unknown;

export interface RoomCheckOptions<Page extends CheckPage, Context extends CheckContext> {
  /** `chromium` from the app's `playwright` or `playwright-core`. */
  browserType: CheckBrowserType<Page, Context>;
  /** Where the app is served, normally a local preview of its build. */
  url: string;
  /** Opens the app and enters `room`, the way a user does. */
  join: Hook<Page, RoomPlayer>;
  /** After a reload. Default: `join`. Pass `() => {}` when the app returns to the room by itself. */
  rejoin?: Hook<Page, RoomPlayer>;
  /** Polled until true before messages are sent. Default: the WebRTC link alone counts. */
  ready?: Hook<Page, RoomPlayer>;
  /** Sends `text` (or a state derived from `n`) once. `peer` in `info` is who should get it. */
  send: Hook<Page, RoomMessage>;
  /** Polled on the receiver until true. `peer` in `info` is the sender. */
  received: Hook<Page, RoomMessage>;
  /** Leaves the room without closing the page. */
  leave: Hook<Page, RoomPlayer>;
  /**
   * Polled on the player who stayed until true. Replaces the default, which waits until no WebRTC
   * link is left on either side; needed only when the app stays connected through another room.
   */
  left?: Hook<Page, RoomPlayer>;
  /** Prepares each browser context before its page opens: localStorage, or routes for other requests. */
  prepare?: (context: Context, info: RoomPlayer) => unknown;
  room?: string;
  /** Limit per wait, in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Uncaught page errors that do not fail the check. */
  tolerate?: RegExp;
  /** Playwright launch options; `args` are added to the isolating ones. */
  launch?: { args?: string[]; [option: string]: unknown };
  log?: (line: string) => void;
}
export interface RoomCheckResult {
  steps: { name: string; ms: number }[];
  /** Requests outside the app that were refused. */
  blocked: string[];
}

const LINKS = "(globalThis.__roomLinks ?? []).map(link => link.connectionState)";

/**
 * Two browsers join one room, exchange messages both ways, reload in turn and exchange again, then
 * one leaves. Rejects with the failing step. Nothing outside this machine is contacted.
 */
export async function checkRoom<Page extends CheckPage, Context extends CheckContext>(
  options: RoomCheckOptions<Page, Context>,
): Promise<RoomCheckResult> {
  const { browserType, url, timeoutMs = 60_000, room = `room-check-${crypto.randomUUID()}`, log } = options;
  type Player = { page: Page; info: RoomPlayer };
  const relays = new LocalRelays();
  const steps: RoomCheckResult["steps"] = [];
  const errors: string[] = [];
  const browsers: { close(): Promise<void> }[] = [];
  let sent = 0;

  const until = async (what: string, test: () => unknown) => {
    const deadline = Date.now() + timeoutMs;
    while (!await test()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const links = async (player: Player) => await player.page.evaluate(LINKS) as string[];
  const linked = ({ info }: Player) => `${info.name} has a WebRTC link`;

  const open = async (name: "a" | "b"): Promise<Player> => {
    const info: RoomPlayer = { room, name, peer: name === "a" ? "b" : "a" };
    // A browser process each: nothing but WebRTC and the relays connects the two.
    const browser = await browserType.launch({ ...options.launch, args: [...isolatedArgs(url), ...options.launch?.args ?? []] });
    browsers.push(browser);
    const context = await browser.newContext({ serviceWorkers: "block" });
    await relays.isolate(context, url);
    await options.prepare?.(context, info);
    const page = await context.newPage();
    page.on("pageerror", error => { if (!options.tolerate?.test(String(error))) errors.push(`[${name}] ${error}`); });
    return { page, info };
  };
  const exchange = async (players: Player[]) => {
    if (options.ready) {
      for (const player of players) await until(`${player.info.name} is ready`, () => options.ready!(player.page, player.info));
    }
    for (const [from, to] of [players, [...players].reverse()] as [Player, Player][]) {
      const n = ++sent, text = `room check ${n} from ${from.info.name}`;
      await options.send(from.page, { ...from.info, text, n });
      await until(`${to.info.name} receives message ${n} from ${from.info.name}`, () => options.received(to.page, { ...to.info, text, n }));
    }
  };

  let players: Player[] = [];
  const step = async (name: string, run: () => Promise<void>) => {
    const started = Date.now();
    try {
      await run();
      if (errors.length) throw new Error("uncaught page errors");
    } catch (cause) {
      const state = await Promise.all(players.map(async player =>
        `${player.info.name}: [${await links(player).catch(() => "page unavailable")}]`));
      throw new Error([
        `Room check failed at "${name}": ${cause instanceof Error ? cause.message : cause}`,
        `WebRTC links ${state.join(", ")}; ${relays.events} relay events`,
        ...errors,
        ...relays.blocked.size ? [`Refused requests: ${[...relays.blocked].join(", ")}`] : [],
      ].join("\n"), { cause });
    }
    steps.push({ name, ms: Date.now() - started });
    log?.(`${name}: ${steps.at(-1)!.ms} ms`);
  };

  try {
    await step("open", async () => { for (const name of ["a", "b"] as const) players.push(await open(name)); });
    const [a, b] = players as [Player, Player];
    await step("join", async () => {
      await Promise.all(players.map(player => options.join(player.page, player.info)));
      for (const player of players) await until(linked(player), async () => (await links(player)).includes("connected"));
    });
    await step("messages", () => exchange(players));
    for (const [reloaded, other] of [[b, a], [a, b]] as const) {
      await step(`reload ${reloaded.info.name}`, async () => {
        // The old link can look connected for a while on the other side; only a new one counts there.
        const before = (await links(other)).length;
        await reloaded.page.reload();
        await (options.rejoin ?? options.join)(reloaded.page, reloaded.info);
        await until(linked(reloaded), async () => (await links(reloaded)).includes("connected"));
        await until(`${other.info.name} has a new WebRTC link`, async () => (await links(other)).slice(before).includes("connected"));
        await exchange(players);
      });
    }
    await step("leave", async () => {
      await options.leave(b.page, b.info);
      if (options.left) return until("a sees b leave", () => options.left!(a.page, a.info));
      for (const player of players) {
        await until(`${player.info.name} has no WebRTC link`, async () => !(await links(player)).includes("connected"));
      }
    });
    return { steps, blocked: [...relays.blocked] };
  } finally {
    await Promise.all(browsers.map(browser => browser.close().catch(() => {})));
  }
}
