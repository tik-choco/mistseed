// A stand-in Nostr relay with the part mistlib uses: live events only, nothing stored or passed on.

export interface RelayEvent { id: string; kind: number; pubkey: string; created_at: number; tags: string[][] }
type Filter = Record<string, unknown>;

const includes = (list: unknown, value: unknown) => !Array.isArray(list) || list.includes(value);

export function matchesFilter(event: RelayEvent, filter: Filter): boolean {
  return includes(filter.ids, event.id) && includes(filter.kinds, event.kind) && includes(filter.authors, event.pubkey) &&
    !(typeof filter.since === "number" && event.created_at < filter.since) &&
    !(typeof filter.until === "number" && event.created_at > filter.until) &&
    Object.entries(filter).every(([key, values]) => !key.startsWith("#") ||
      event.tags.some(tag => tag[0] === key.slice(1) && includes(values, tag[1])));
}

export interface RelayConnection { receive(text: string): void; close(): void }

export class LocalRelay {
  /** Events accepted so far, for failure reports. */
  events = 0;
  #clients = new Map<(text: string) => void, Map<string, Filter[]>>();
  #delayMs: number;

  constructor(delayMs = 0) { this.#delayMs = delayMs; }

  connect(send: (text: string) => void): RelayConnection {
    const subscriptions = new Map<string, Filter[]>();
    this.#clients.set(send, subscriptions);
    return {
      receive: text => {
        const [type, first, ...rest] = JSON.parse(text) as [string, unknown, ...Filter[]];
        if (type === "REQ") {
          subscriptions.set(first as string, rest);
          send(JSON.stringify(["EOSE", first]));
        } else if (type === "CLOSE") subscriptions.delete(first as string);
        else if (type === "EVENT") {
          const event = first as RelayEvent;
          this.events++;
          send(JSON.stringify(["OK", event.id, true, ""]));
          for (const [client, theirs] of this.#clients) for (const [id, filters] of theirs) {
            if (!filters.some(filter => matchesFilter(event, filter))) continue;
            setTimeout(() => { if (this.#clients.has(client)) client(JSON.stringify(["EVENT", id, event])); }, this.#delayMs);
          }
        }
      },
      close: () => { this.#clients.delete(send); },
    };
  }
}
