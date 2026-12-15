import assert from "assert";
import { ArraySchema } from "@colyseus/schema";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState, type PartyPad } from "../src/rooms/schema/WorldState.js";
import {
  PARTY_KICK_SECONDS, PARTY_LAUNCH_SECONDS, PARTY_MARS, PARTY_MAX, PARTY_PADS, PARTY_PICK_SECONDS, PARTY_QUICK_SECONDS, PARTY_WAIT_SECONDS,
} from "../src/constants.js";
import { Parties, type PartyEvent } from "../src/party.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// The rules on their own, on a fake clock.
function rules() {
  const events: PartyEvent[] = [];
  const pads = new ArraySchema<PartyPad>();
  const parties = new Parties(pads, (e) => events.push(e), (id) => id.toUpperCase());
  return { parties, pads, events, types: () => events.map((e) => e.type) };
}
const S = 1000;

describe("party rules", () => {
  it("reserve -> confirm -> fill -> countdown -> launch", () => {
    const { parties, pads, events, types } = rules();
    assert.strictEqual(pads.length, PARTY_PADS);
    assert.strictEqual(parties.reserve("a", 2, 0), null);
    assert.deepStrictEqual([pads[2].state, [...pads[2].members], pads[2].endsAt], ["reserved", ["a"], PARTY_PICK_SECONDS * S]);
    assert.strictEqual(parties.join("b", 2, 1), null, "guests may join while the leader picks");
    assert.strictEqual(parties.confirm("b", 1, 2), "notLeader");
    assert.strictEqual(parties.confirm("a", 99, 2), null);
    assert.deepStrictEqual([pads[2].state, pads[2].mars, pads[2].endsAt], ["open", PARTY_MARS - 1, 2 + PARTY_WAIT_SECONDS * S], "mars clamped");
    for (let i = 3; i <= PARTY_MAX; i++) assert.strictEqual(parties.join(`p${i}`, 2, 3), null);
    assert.strictEqual(pads[2].state, "launching", "a full party counts down");
    assert.strictEqual(parties.join("late", 2, 4), "launching");
    parties.tick(3 + PARTY_LAUNCH_SECONDS * S - 1);
    assert.strictEqual(pads[2].state, "launching");
    parties.tick(3 + PARTY_LAUNCH_SECONDS * S);
    assert.deepStrictEqual([pads[2].state, pads[2].members.length, pads[2].mars, pads[2].endsAt], ["free", 0, -1, 0]);
    const launch = events.at(-1) as Extract<PartyEvent, { type: "launch" }>;
    assert.strictEqual(launch.type, "launch");
    assert.deepStrictEqual(launch.members.map((m) => m.name), ["A", "B", "P3", "P4"]);
    assert.strictEqual(launch.mars, PARTY_MARS - 1);
    assert.deepStrictEqual(types().slice(0, 3), ["joined", "joined", "confirmed"]);
  });

  it("an open party launches when its wait runs out; an unpicked one frees up", () => {
    const { parties, pads, events } = rules();
    parties.reserve("a", 0, 0);
    parties.confirm("a", 0, 0);
    parties.reserve("b", 1, 0);
    parties.tick(PARTY_PICK_SECONDS * S);
    assert.strictEqual(pads[1].state, "free");
    assert.deepStrictEqual(events.at(-1), { type: "disbanded", pad: 1, members: [{ id: "b", name: "B" }], reason: "timeout" });
    parties.tick(PARTY_WAIT_SECONDS * S);
    assert.strictEqual(pads[0].state, "launching", "launches with whoever is there");
    parties.tick(PARTY_WAIT_SECONDS * S + PARTY_LAUNCH_SECONDS * S);
    assert.strictEqual(events.at(-1)!.type, "launch");
  });

  it("the leader may launch now: a short countdown, guests go along", () => {
    const { parties, pads, events } = rules();
    parties.reserve("a", 0, 0);
    assert.strictEqual(parties.launchNow("a", 0), "notOpen", "pick a Mars first");
    parties.confirm("a", 0, 0);
    parties.join("b", 0, 0);
    assert.strictEqual(parties.launchNow("b", 1), "notLeader");
    assert.strictEqual(parties.launchNow("a", 1), null);
    assert.deepStrictEqual([pads[0].state, pads[0].endsAt], ["launching", 1 + PARTY_QUICK_SECONDS * S]);
    assert.strictEqual(parties.launchNow("a", 2), null, "asking again is harmless");
    assert.strictEqual(pads[0].endsAt, 1 + PARTY_QUICK_SECONDS * S, "and never restarts the countdown");
    parties.tick(1 + PARTY_QUICK_SECONDS * S);
    const launch = events.at(-1) as Extract<PartyEvent, { type: "launch" }>;
    assert.deepStrictEqual([launch.type, launch.members.map((m) => m.id)], ["launch", ["a", "b"]]);
    // confirm with now: straight to the short countdown (a new player's first trip).
    parties.reserve("c", 1, 10);
    parties.confirm("c", 0, 10, true);
    assert.deepStrictEqual([pads[1].state, pads[1].endsAt], ["launching", 10 + PARTY_QUICK_SECONDS * S]);
  });

  it("refuses the wrong requests", () => {
    const { parties } = rules();
    assert.strictEqual(parties.reserve("a", 7, 0), "badPad");
    assert.strictEqual(parties.reserve("a", "1", 0), "badPad");
    assert.strictEqual(parties.join("a", 0, 0), "taken", "a free pad is reserved, not joined");
    parties.reserve("a", 0, 0);
    assert.strictEqual(parties.reserve("a", 1, 0), "busy", "one party at a time");
    assert.strictEqual(parties.reserve("b", 0, 0), "taken");
    assert.strictEqual(parties.leave("nobody", 0), "notInParty");
    assert.strictEqual(parties.cancel("nobody", 0), "notInParty");
    parties.join("b", 0, 0);
    assert.strictEqual(parties.cancel("b", 0), "notLeader");
    assert.strictEqual(parties.kick("b", "a", 0), "notLeader");
    assert.strictEqual(parties.kick("a", "a", 0), "notInParty", "the leader can't kick themself");
    for (let i = 2; i < PARTY_MAX; i++) parties.join(`p${i}`, 0, 0);
    assert.strictEqual(parties.join("z", 0, 0), "full");
  });

  it("kicks: the guest goes, stays off for the cooldown, and a launching party reopens", () => {
    const { parties, pads, events } = rules();
    parties.reserve("a", 3, 0);
    parties.confirm("a", 0, 0);
    for (let i = 2; i <= PARTY_MAX; i++) parties.join(`p${i}`, 3, 0);
    assert.strictEqual(pads[3].state, "launching");
    assert.strictEqual(parties.kick("a", "p2", 10), null);
    assert.deepStrictEqual(events.at(-1), { type: "kicked", pad: 3, member: { id: "p2", name: "P2" } });
    assert.deepStrictEqual([pads[3].state, pads[3].endsAt], ["open", 10 + PARTY_WAIT_SECONDS * S]);
    assert.strictEqual(parties.join("p2", 3, 20), "kicked");
    parties.tick(10 + PARTY_KICK_SECONDS * S);
    assert.strictEqual(parties.join("p2", 3, 10 + PARTY_KICK_SECONDS * S), null, "the cooldown wore off");
  });

  it("a guest leaving stays a party; the leader leaving ends it", () => {
    const { parties, pads, events } = rules();
    parties.reserve("a", 5, 0);
    parties.join("b", 5, 0);
    parties.join("c", 5, 0);
    parties.leave("b", 1);
    assert.deepStrictEqual([...pads[5].members], ["a", "c"]);
    assert.strictEqual(events.at(-1)!.type, "left");
    parties.leave("a", 2);
    assert.strictEqual(pads[5].state, "free");
    assert.deepStrictEqual(events.at(-1), { type: "disbanded", pad: 5, members: [{ id: "a", name: "A" }, { id: "c", name: "C" }], reason: "leader" });
    assert.strictEqual(parties.padOf("c"), -1);
  });
});

describe("party room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("syncs the pads and broadcasts each change after its patch", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Ann" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const seen: { type: string; padsState: string; members: number }[] = [];
    let refused: any = null;
    b.onMessage("party", (e: any) => {
      const pad = (b.state as any).pads[e.pad];
      seen.push({ type: e.type, padsState: pad.state, members: pad.members.length });
    });
    a.onMessage("party", () => {});
    b.onMessage("partyRefused", (r: any) => (refused = r));
    await sleep(50);
    assert.strictEqual((b.state as any).pads.length, PARTY_PADS);

    a.send("partyReserve", { pad: 1 });
    await sleep(120);
    b.send("partyReserve", { pad: 1 });
    await sleep(120);
    assert.deepStrictEqual({ action: refused?.action, pad: refused?.pad, reason: refused?.reason }, { action: "reserve", pad: 1, reason: "taken" });
    a.send("partyConfirm", { mars: 2 });
    await sleep(120); // separate patches, so each event's snapshot below is exact
    b.send("partyJoin", { pad: 1 });
    await sleep(150);
    const pad = (b.state as any).pads[1];
    assert.deepStrictEqual([pad.state, [...pad.members], pad.mars], ["open", [a.sessionId, b.sessionId], 2]);
    assert.ok(pad.endsAt > Date.now(), "the timer is server epoch ms");
    // Events arrive with the state already showing them.
    assert.deepStrictEqual(seen, [
      { type: "joined", padsState: "reserved", members: 1 },
      { type: "confirmed", padsState: "open", members: 1 },
      { type: "joined", padsState: "open", members: 2 },
    ]);

    a.send("partyKick", { id: b.sessionId });
    await sleep(150);
    assert.deepStrictEqual([...pad.members], [a.sessionId]);
    assert.strictEqual(seen.at(-1)!.type, "kicked");
    b.send("partyJoin", { pad: 1 });
    await sleep(120);
    assert.strictEqual(refused.reason, "kicked");
  });

  it("names members in events and frees a departed leader's pad", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Ann" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const events: any[] = [];
    b.onMessage("party", (e: any) => events.push(e));
    a.onMessage("party", () => {});
    await sleep(50);
    a.send("partyReserve", { pad: 4 });
    b.send("partyJoin", { pad: 4 });
    await sleep(150);
    assert.deepStrictEqual(events.map((e) => [e.type, e.member?.name]), [["joined", "Ann"], ["joined", "Bo"]]);
    await a.leave(true);
    await sleep(150);
    assert.strictEqual(room.state.pads[4].state, "free");
    const last = events.at(-1);
    assert.deepStrictEqual([last.type, last.reason, last.members.map((m: any) => m.name)], ["disbanded", "leader", ["Ann", "Bo"]]);
  });
  it("alone on the station: no wait for guests", () => {
    let alone = true;
    const pads = new ArraySchema<PartyPad>();
    const parties = new Parties(pads, () => {}, (id) => id, () => alone);
    parties.reserve("a", 0, 0);
    parties.confirm("a", 0, 0);
    assert.deepStrictEqual([pads[0].state, pads[0].endsAt], ["launching", PARTY_LAUNCH_SECONDS * S]);
    alone = false;
    parties.reserve("b", 1, 0);
    parties.confirm("b", 0, 0);
    parties.tick(1);
    assert.strictEqual(pads[1].state, "open", "others may still join");
    alone = true; // everyone else left
    parties.tick(2);
    assert.deepStrictEqual([pads[1].state, pads[1].endsAt], ["launching", 2 + PARTY_LAUNCH_SECONDS * S]);
  });

});
