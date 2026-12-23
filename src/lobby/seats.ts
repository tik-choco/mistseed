/** A guest: the transport peer ID and the DID that was verified for it. */
export interface LobbyPlayer { peerId: string; person: string }
export interface LobbySeat extends LobbyPlayer {
  /** False while the seat is only held for a guest on the way to the match room. */
  claimed: boolean;
}

/** Guest seats of one hosted room. Unclaimed holds lapse after `holdMs`. */
export class SeatTable {
  private readonly seats = new Map<string, { person: string; heldUntil: number }>();
  private readonly guests: number;
  private readonly holdMs: number;

  constructor(guests: number, holdMs: number) {
    this.guests = guests;
    this.holdMs = holdMs;
  }

  /** Drops lapsed holds. Returns whether any were dropped. */
  prune(now: number): boolean {
    const before = this.seats.size;
    for (const [peerId, seat] of this.seats) if (now >= seat.heldUntil) this.seats.delete(peerId);
    return this.seats.size !== before;
  }

  open(now: number): number {
    this.prune(now);
    return this.guests - this.seats.size;
  }

  list(now: number): LobbySeat[] {
    this.prune(now);
    return [...this.seats].map(([peerId, { person, heldUntil }]) => ({ peerId, person, claimed: heldUntil === Infinity }));
  }

  hold({ peerId, person }: LobbyPlayer, now: number): boolean {
    this.prune(now);
    const seat = this.seats.get(peerId);
    if (seat ? seat.person !== person : this.seats.size >= this.guests) return false;
    // Asking again (a lost reply) renews the hold but never un-claims the seat.
    if (seat?.heldUntil !== Infinity) this.seats.set(peerId, { person, heldUntil: now + this.holdMs });
    return true;
  }

  claim({ peerId, person }: LobbyPlayer, now: number): boolean {
    this.prune(now);
    const seat = this.seats.get(peerId);
    if (seat?.person !== person) return false;
    seat.heldUntil = Infinity;
    return true;
  }

  release(peerId: string): boolean { return this.seats.delete(peerId); }
}
