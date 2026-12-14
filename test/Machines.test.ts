import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type PlanetDoc } from "../src/db.js";
import { MARS_AREAS, MARS_POUR_BANK_SECONDS, MARS_TOOLS } from "../src/constants.js";
import { brushFor, tankCap } from "../src/economy.js";
import { Planet } from "../src/planet.js";
import { LAUNCH_TOKEN, MarsRoom } from "../src/rooms/MarsRoom.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Part 2 of step 7: the Rings 3-5 machines and the one brush they all pour with.

function inbox(room: any) {
  const got: Record<string, any> = {};
  const all: [string, any][] = [];
  room.onMessage("*", (type: string, msg: unknown) => {
    got[type] = msg;
    all.push([type, msg]);
  });
  return { got, of: (t: string) => all.filter(([x]) => x === t).map(([, m]) => m) };
}
const ringAreas = (...rings: number[]) => Object.entries(MARS_AREAS).filter(([, a]) => rings.includes(a.ring)).map(([id]) => id);
const grown = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { done: true }]));
const ALL_STATIONS = ["atmosphere", "cloudSeeder", "rainMaker", "oceanPump"];
const share = (p: Planet, key: string, who = "ann") => p.squares.get(key)?.shares.get(who);

describe("one brush for every machine", () => {
  it("brushFor: the tool in hand, or the vehicle's own pour, widened by its upgrades", () => {
    assert.deepStrictEqual(brushFor(MARS_TOOLS.mudcannon, "water"), { kind: "both", radius: 3, paint: 4.2, use: 0.4, reach: 5.5, line: 0, ignore: [] });
    assert.strictEqual(brushFor(MARS_TOOLS.mortar, "soil").reach, 15);
    assert.deepStrictEqual(brushFor(MARS_TOOLS.canister, "soil", "tractor", { width: 2 }), { kind: "soil", radius: 3 * 1.3, paint: 4.2, use: 0.5, reach: 5.5, line: 0, ignore: [] });
    assert.strictEqual(brushFor(MARS_TOOLS.can, "water", "tractor").radius, 1.5, "the tractor spreads soil only");
    assert.strictEqual(brushFor(MARS_TOOLS.can, "water", "crawler").kind, "both");
  });

  it("pours both kinds, paints every square of the aimed area it reaches, and no other area", () => {
    const p = new Planet();
    const keys = p.pour("ann", brushFor(MARS_TOOLS.storm, "water"), -8, -10, 0.1);
    assert.deepStrictEqual(keys, [], "water needs soil under it");
    const both = { kind: "both" as const, radius: 5, paint: 4, line: 0 };
    const soil = p.pour("ann", both, -8, -10, 0.1);
    assert.deepStrictEqual(soil.sort(), ["-1,-1", "0,-1"], "the Water modules' two squares; not the Tool bay next door");
    assert.strictEqual(share(p, "-1,-1")!.wet, 0, "one pass of soil is not enough to water");
    p.pour("ann", both, -8, -10, 0.1);
    assert.ok(share(p, "-1,-1")!.wet > 0, "the second pass waters the soil the first laid");
    assert.strictEqual(p.squares.get("-1,0"), undefined);
  });

  it("a line pours along its angle; a brush that ignores a ground pours there at full speed", () => {
    const a = new Planet();
    const b = new Planet();
    a.pour("ann", { kind: "soil", radius: 1.6, paint: 3, line: 0 }, 0, -16, 0.1);
    b.pour("ann", { kind: "soil", radius: 1.6, paint: 3, line: 6 }, 0, -16, 0.1, Math.PI / 2);
    assert.ok(share(b, "0,-1")!.soil > share(a, "0,-1")!.soil * 3, "six metres of it");
    const ice = Planet.fromAreas({}, ALL_STATIONS);
    const ice2 = Planet.fromAreas({}, ALL_STATIONS);
    ice.pour("ann", { kind: "soil", radius: 3, paint: 3, line: 0, ignore: ["ice"] }, 240, 0, 0.1); // the East Flats: ice
    ice2.pour("ann", { kind: "soil", radius: 3, paint: 3, line: 0 }, 240, 0, 0.1);
    assert.ok(Math.abs(share(ice, "15,0")!.soil / share(ice2, "15,0")!.soil - 2) < 0.05, "ice takes 2x, unless ignored");
  });
});

describe("machines in a room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    MarsRoom.pourBankSeconds = 1000;
  });
  afterEach(() => {
    __setPlayersForTest(null);
    __setPlanetsForTest(null);
    MarsRoom.pourBankSeconds = MARS_POUR_BANK_SECONDS;
  });

  async function team(areas: Record<string, unknown>, stations: string[]) {
    const players = fakePlayers();
    const planets = fakePlayers([{ _id: "u1:mars-1", owner: "u1", mars: "mars-1", areas, stations, version: 1, updatedAt: new Date() } as PlanetDoc] as any) as any;
    players.release();
    planets.release();
    __setPlayersForTest(players);
    __setPlanetsForTest(planets);
    const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1", "guest-b"], mars: 0 });
    const h = await colyseus.sdk.joinById(room.roomId, { userId: "u1", username: "Ann" });
    const hIn = inbox(h);
    const g = await colyseus.sdk.joinById(room.roomId, { userId: "guest-b", username: "Bo" });
    const gIn = inbox(g);
    await sleep(100);
    return { room: room as any, h, g, hIn, gIn };
  }
  const BIG = { tank: { soil: 12, water: 12 }, soil: 128, water: 128 };

  it("the Mud Cannon needs both tanks and uses both; the Seed Mortar lands 15 m away; a line stroke carries its angle", async () => {
    const { h, gIn, hIn } = await team({}, []);
    h.send("seedPlayer", { owned: ["canister", "can", "mudcannon", "mortar", "sprinkler"], tank: { soil: 12, water: 12 }, soil: 128, water: 0 });
    await sleep(80);
    h.send("pose", { x: 0, y: 0, z: -12, yaw: 0, speed: 0 });
    h.send("pour", { t: "mudcannon", h: "soil", s: [0, -16, 0.1] });
    await sleep(80);
    assert.strictEqual(gIn.got.pours, undefined, "no water in the tank: no stroke");
    h.send("pose", { x: -3.5, y: 0, z: 1, yaw: 0, speed: 0 });
    h.send("refill", { kind: "water" });
    h.send("pose", { x: 0, y: 0, z: -12, yaw: 0, speed: 0 });
    h.send("pour", { t: "mudcannon", h: "water", s: [0, -16, 0.1] });
    await sleep(80);
    assert.deepStrictEqual([gIn.got.pours.k, gIn.got.pours.r], ["both", 3]);
    h.send("refill", { kind: "soil" }); // too far: the room's count comes back
    await sleep(60);
    assert.ok(hIn.got.me.soil < 128 && hIn.got.me.water < tankCap(12), "both tanks used");

    h.send("pour", { t: "mortar", h: "soil", s: [0, 2, 0.1, 0, -27, 0.1] }); // 14 m and 15 m from the pose... and 26 m
    h.send("pour", { t: "mortar", h: "soil", s: [0, -40, 0.1] });
    await sleep(80);
    const mortar = gIn.of("pours").filter((m) => m.t === "mortar");
    assert.deepStrictEqual(mortar.map((m) => m.s.length / 3), [2], "within its 15 m reach (+ slack) only");

    h.send("pour", { t: "sprinkler", h: "water", s: [0, -16, 0.1, 1.57] });
    await sleep(80);
    assert.deepStrictEqual([gIn.got.pours.l, gIn.got.pours.s], [6, [0, -16, 0.1, 1.57]]);
  });

  it("riding the Spreader Tractor spreads its own 6 m soil strip; the Soil Hauler carries three spare tanks", async () => {
    const { h, hIn, gIn } = await team({ ...grown([...ringAreas(1, 2), "tractorBarn"]) }, ["atmosphere", "cloudSeeder"]);
    h.send("seedPlayer", { money: 100000, xp: 6500, ...BIG }); // Level 26: the tractor needs 22
    await sleep(60);
    for (const id of ["hauler", "tractor"]) h.send("buy", { what: "vehicle", id });
    await sleep(120);
    assert.ok(hIn.got.me.vehicles.hauler && hIn.got.me.vehicles.tractor);
    h.send("ride", { id: "tractor" });
    h.send("pose", { x: 0, y: 0, z: -12, yaw: 0, speed: 0 });
    h.send("pour", { t: "canister", h: "soil", s: [0, -16, 0.1] });
    await sleep(80);
    assert.deepStrictEqual([gIn.got.pours.k, gIn.got.pours.r], ["soil", 3]);
    h.send("ride", { id: "hauler" });
    h.send("pose", { x: -3.5, y: 0, z: -1, yaw: 0, speed: 0 });
    h.send("refill", { kind: "soil" });
    await sleep(80);
    assert.strictEqual(hIn.got.me.soil, tankCap(12) * 4);
  });

  it("robots: Digger Bots dig the squares you poured soil on, a Drone Swarm is three drones, the Gardener Mech starts squares itself", async () => {
    const areas = grown([...ringAreas(1, 2, 3, 4), "mechWorks"].filter((id) => id !== "water"));
    const { room, h, hIn, g } = await team(areas, ALL_STATIONS);
    h.send("seedPlayer", { money: 1e6, xp: 18500, owned: ["canister", "can", "blaster"], slots: 3, ...BIG });
    await sleep(60);
    for (const id of ["digger", "drones", "mech"]) h.send("buy", { what: "robot", id });
    await sleep(150);
    assert.deepStrictEqual(hIn.got.me.robots.map((r: any) => r.kind), ["digger", "drones", "mech"]);
    assert.strictEqual((g.state as any).robots.size, 1 + 3 + 1, "three drones");
    // Ann marks one Water modules square by pouring on it, and stands there (active).
    h.send("pose", { x: -16, y: 0, z: -14, yaw: 0, speed: 0 });
    h.send("pour", { t: "blaster", h: "soil", s: [-16, -16, 0.1] });
    await sleep(6000);
    const sq = (k: string) => room.planet.squares.get(k);
    const dug = (k: string) => (sq(k)?.shares.get("u1")?.soil ?? 0);
    assert.ok(dug("-1,-1") > 2, `the marked square is dug (${dug("-1,-1")})`);
    assert.ok(dug("0,-1") + dug("1,-1") > 0, "the Mech started an untouched square (the Digger only digs marked ones)");
    void hIn;
  });

  it("robots are sold where their building stands", async () => {
    const { h, hIn } = await team(grown(ringAreas(1, 2)), ["atmosphere"]);
    h.send("seedPlayer", { money: 1e6, xp: 18500, slots: 3 });
    await sleep(60);
    h.send("buy", { what: "robot", id: "drones" });
    await sleep(100);
    assert.strictEqual(hIn.got.buyResult.reason, "locked", "no Drone Hangar here yet");
    h.send("buy", { what: "robot", id: "digger" });
    await sleep(100);
    assert.strictEqual(hIn.got.buyResult.ok, true, "the Robot Yard sells Digger Bots");
  });
});
