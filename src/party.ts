import { ArraySchema } from "@colyseus/schema";

import {
  PARTY_KICK_SECONDS, PARTY_LAUNCH_SECONDS, PARTY_MARS, PARTY_MAX, PARTY_PADS, PARTY_PICK_SECONDS, PARTY_QUICK_SECONDS, PARTY_WAIT_SECONDS,
} from "./constants.js";
import { PartyPad } from "./rooms/schema/WorldState.js";

// The lobby's launch-pad parties, server-authoritative (the client's src/lobby/party.js runs the
// same rules offline). The pads live in the synced state (WorldState.pads); kick
// cooldowns stay here. Every change also goes out as an event (client netParty.js turns them into
// the same party events the HUD already consumes).
//
//   free --reserve--> reserved --confirm(mars)--> open --full or wait over--> launching --> launch --> free
//                        | pick timer / cancel         | leader leaves / cancels
//                        +------------> free <---------+
// With nobody else on the station (`alone`) there is no one to wait for: an open pad counts down at
// once. The leader may also stop waiting (`launchNow`, or `confirm` with now): a short
// PARTY_QUICK_SECONDS countdown, guests already aboard go along.
//
// A member is a sessionId; members[0] leads. Anyone may join a reserved or open party with room
// (not one that is launching), unless its leader kicked them less than PARTY_KICK_SECONDS ago.

export type PartyMember = { id: string; name: string };
export type DisbandReason = "cancel" | "timeout" | "leader";
export type PartyEvent =
  | { type: "joined" | "left" | "kicked"; pad: number; member: PartyMember }
  | { type: "confirmed"; pad: number; mars: number }
  | { type: "launch"; pad: number; members: PartyMember[]; mars: number }
  | { type: "disbanded"; pad: number; members: PartyMember[]; reason: DisbandReason };
// Why a request was turned down (sent back as `partyRefused`).
export type Refusal = "badPad" | "busy" | "taken" | "full" | "launching" | "kicked" | "notLeader" | "notReserved" | "notOpen" | "notInParty";

const padIndex = (raw: unknown): number => (Number.isInteger(raw) && (raw as number) >= 0 && (raw as number) < PARTY_PADS ? (raw as number) : -1);

export class Parties {
  // pad index -> (sessionId -> epoch ms the kick wears off)
  private kicked: Map<string, number>[] = Array.from({ length: PARTY_PADS }, () => new Map());

  constructor(
    readonly pads: ArraySchema<PartyPad>,
    private emit: (e: PartyEvent) => void,
    private nameOf: (id: string) => string,
    private alone: () => boolean = () => false,
  ) {
    while (pads.length < PARTY_PADS) pads.push(new PartyPad());
  }

  private member = (id: string): PartyMember => ({ id, name: this.nameOf(id) });

  padOf(id: string): number {
    for (let i = 0; i < this.pads.length; i++) if (this.pads[i].members.includes(id)) return i;
    return -1;
  }

  private set(pad: PartyPad, state: string, seconds: number, now: number) {
    pad.state = state;
    pad.endsAt = seconds > 0 ? now + seconds * 1000 : 0;
  }

  private release(i: number, now: number, reason: DisbandReason) {
    const pad = this.pads[i];
    const members = [...pad.members].map(this.member);
    pad.members.clear();
    pad.mars = -1;
    this.set(pad, "free", 0, now);
    this.emit({ type: "disbanded", pad: i, members, reason });
  }

  private maybeLaunch(pad: PartyPad, now: number) {
    if (pad.state === "open" && (pad.members.length >= PARTY_MAX || this.alone())) this.set(pad, "launching", PARTY_LAUNCH_SECONDS, now);
  }

  // Why `id` may not join pad i right now, or null when it may.
  joinRefusal(i: number, id: string, now: number): Refusal | null {
    const pad = this.pads[i];
    if (!pad) return "badPad";
    if (this.padOf(id) >= 0) return "busy";
    if (pad.state === "launching") return "launching";
    if (pad.state !== "reserved" && pad.state !== "open") return "taken";
    if (pad.members.length >= PARTY_MAX) return "full";
    if ((this.kicked[i].get(id) ?? 0) > now) return "kicked";
    return null;
  }

  // Step on a free pad: `id` leads it and has PARTY_PICK_SECONDS to pick a Mars.
  reserve(id: string, rawPad: unknown, now: number): Refusal | null {
    const i = padIndex(rawPad);
    if (i < 0) return "badPad";
    const pad = this.pads[i];
    if (this.padOf(id) >= 0) return "busy";
    if (pad.state !== "free") return "taken";
    pad.members.push(id);
    pad.mars = -1;
    this.kicked[i].clear();
    this.set(pad, "reserved", PARTY_PICK_SECONDS, now);
    this.emit({ type: "joined", pad: i, member: this.member(id) });
    return null;
  }

  // The leader picked a Mars: the pad opens to guests (or, with `launch`, counts down at once).
  confirm(id: string, rawMars: unknown, now: number, launch = false): Refusal | null {
    const i = this.padOf(id);
    if (i < 0) return "notInParty";
    const pad = this.pads[i];
    if (pad.members[0] !== id) return "notLeader";
    if (pad.state !== "reserved") return "notReserved";
    const m = Number.isInteger(rawMars) ? (rawMars as number) : 0;
    pad.mars = Math.max(0, Math.min(PARTY_MARS - 1, m));
    this.set(pad, "open", PARTY_WAIT_SECONDS, now);
    this.emit({ type: "confirmed", pad: i, mars: pad.mars });
    this.maybeLaunch(pad, now);
    if (launch) this.launchNow(id, now);
    return null;
  }

  // The leader stops waiting for guests: a short countdown (never a longer one).
  launchNow(id: string, now: number): Refusal | null {
    const i = this.padOf(id);
    if (i < 0) return "notInParty";
    const pad = this.pads[i];
    if (pad.members[0] !== id) return "notLeader";
    if (pad.state === "launching" && pad.endsAt <= now + PARTY_QUICK_SECONDS * 1000) return null;
    if (pad.state !== "open" && pad.state !== "launching") return "notOpen";
    this.set(pad, "launching", PARTY_QUICK_SECONDS, now);
    return null;
  }

  join(id: string, rawPad: unknown, now: number): Refusal | null {
    const i = padIndex(rawPad);
    if (i < 0) return "badPad";
    const why = this.joinRefusal(i, id, now);
    if (why) return why;
    const pad = this.pads[i];
    pad.members.push(id);
    this.emit({ type: "joined", pad: i, member: this.member(id) });
    this.maybeLaunch(pad, now);
    return null;
  }

  // A member walks off (or disconnects). The leader leaving takes the whole party down.
  leave(id: string, now: number): Refusal | null {
    const i = this.padOf(id);
    if (i < 0) return "notInParty";
    const pad = this.pads[i];
    if (pad.members[0] === id) {
      this.release(i, now, "leader");
      return null;
    }
    pad.members.splice(pad.members.indexOf(id), 1);
    this.emit({ type: "left", pad: i, member: this.member(id) });
    return null;
  }

  // The leader sends a guest away; they may not rejoin this party for PARTY_KICK_SECONDS.
  kick(id: string, target: unknown, now: number): Refusal | null {
    const i = this.padOf(id);
    if (i < 0) return "notInParty";
    const pad = this.pads[i];
    if (pad.members[0] !== id) return "notLeader";
    const at = typeof target === "string" ? pad.members.indexOf(target) : -1;
    if (at <= 0) return "notInParty"; // not a guest here (the leader can't kick themself)
    pad.members.splice(at, 1);
    this.kicked[i].set(target as string, now + PARTY_KICK_SECONDS * 1000);
    if (pad.state === "launching" && pad.members.length < PARTY_MAX) this.set(pad, "open", PARTY_WAIT_SECONDS, now);
    this.emit({ type: "kicked", pad: i, member: this.member(target as string) });
    return null;
  }

  // The leader closes the party (Pick a Mars X, or the party bar's X).
  cancel(id: string, now: number): Refusal | null {
    const i = this.padOf(id);
    if (i < 0) return "notInParty";
    if (this.pads[i].members[0] !== id) return "notLeader";
    this.release(i, now, "cancel");
    return null;
  }

  // Advances the timers: an unpicked reservation frees up, a waited-out party starts its
  // countdown, a finished countdown launches.
  tick(now: number) {
    for (let i = 0; i < this.pads.length; i++) {
      const pad = this.pads[i];
      for (const [id, until] of this.kicked[i]) if (until <= now) this.kicked[i].delete(id);
      if (pad.state === "open" && this.alone()) { this.maybeLaunch(pad, now); continue; } // the others left
      if (pad.state === "free" || pad.endsAt > now) continue;
      if (pad.state === "reserved") this.release(i, now, "timeout");
      else if (pad.state === "open") this.set(pad, "launching", PARTY_LAUNCH_SECONDS, now);
      else if (pad.state === "launching") {
        const members = [...pad.members].map(this.member);
        const mars = pad.mars;
        pad.members.clear();
        pad.mars = -1;
        this.set(pad, "free", 0, now);
        this.emit({ type: "launch", pad: i, members, mars });
      }
    }
  }
}
