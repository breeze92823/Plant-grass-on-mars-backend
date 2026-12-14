import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type PlanetDoc } from "../src/db.js";
import { MARS_AREAS, MARS_REFILLS, MARS_TOOLS } from "../src/constants.js";
import { SOLAR, STATIONS, tankCap } from "../src/economy.js";
import { Planet } from "../src/planet.js";
import { LAUNCH_TOKEN, MarsRoom } from "../src/rooms/MarsRoom.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Step 7: Rings 3-5 behind their stations, the Ignition (Blue Mars), the New World.

function inbox(room: any) {
  const got: Record<string, any> = {};
  room.onMessage("*", (type: string, msg: unknown) => (got[type] = msg));
  return { got };
}
const ringAreas = (...rings: number[]) => Object.entries(MARS_AREAS).filter(([, a]) => rings.includes(a.ring)).map(([id]) => id);
const grown = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { done: true }]));
const BUILT = ["atmosphere", "cloudSeeder", "rainMaker", "oceanPump"];

describe("rings 3-5 rules", () => {
  it("each ring waits for its station; ash pours three times slower", () => {
    const p = Planet.fromAreas(grown(ringAreas(1, 2, 3, 4)), ["atmosphere", "cloudSeeder", "rainMaker"]);
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, -128, -240, 0.1), [], "the Mech Works (Ring 5) waits for the Ocean Pump");
    p.stations.add("oceanPump");
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, -128, -240, 0.1), ["-8,-15"], "the Mech Works: ash");
    const fresh = new Planet();
    fresh.pour("bo", MARS_TOOLS.blaster, -16, 0, 0.1); // the Tool bay: sand
    const ash = p.squares.get("-8,-15")!.shares.get("ann")!.soil;
    const sand = fresh.squares.get("-1,0")!.shares.get("bo")!.soil;
    assert.ok(Math.abs(sand / ash - 3) < 0.05, `ash takes 3x the pouring (${sand / ash})`);
  });

  it("every outer outpost has a spout at its area's centre", () => {
    const outer = MARS_REFILLS.filter((r) => MARS_AREAS[r.area].ring >= 3);
    assert.strictEqual(outer.length, 15, "16 areas, the Terraform Tower has the Ignition instead");
    assert.deepStrictEqual(MARS_REFILLS.find((r) => r.area === "droneHangar"), { kind: "water", area: "droneHangar", x: -144, z: -128 });
  });
});

describe("stations, the Ignition and the New World in a room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    __setPlayersForTest(null);
    __setPlanetsForTest(null);
    MarsRoom.solarEverySeconds = SOLAR.every;
  });

  async function host(areas: Record<string, unknown>, stations: string[], mars = 0) {
    const players = fakePlayers();
    const planets = fakePlayers([{ _id: `u1:mars-${mars + 1}`, owner: "u1", mars: `mars-${mars + 1}`, areas, stations, version: 1, updatedAt: new Date() } as PlanetDoc] as any) as any;
    players.release();
    planets.release();
    __setPlayersForTest(players);
    __setPlanetsForTest(planets);
    const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1"], mars });
    const h = await colyseus.sdk.joinById(room.roomId, { userId: "u1", username: "Ann" });
    const hIn = inbox(h);
    await sleep(100);
    return { room: room as any, h, hIn, planets: planets.docs as Map<string, PlanetDoc> };
  }
  const ask = async (h: any, hIn: any, req: object) => {
    h.send("buy", req);
    await sleep(60);
    return hIn.got.buyResult;
  };

  it("the Cloud Seeder needs Ring 2 grown and Level 16; it opens Ring 3", async () => {
    MarsRoom.solarEverySeconds = 3600; // its Solar farm would pay between the two money checks
    const { room, h, hIn } = await host(grown(ringAreas(1)), ["atmosphere"]);
    h.send("seedPlayer", { money: 100000, xp: 2900 }); // Ring 2's four fills cost $47,040
    await sleep(50);
    assert.strictEqual((await ask(h, hIn, { what: "station", id: "cloudSeeder" })).reason, "ring");
    for (const id of ringAreas(2)) h.send("fillArea", { area: id });
    await sleep(500); // four whole areas finishing
    const money = hIn.got.me.money;
    assert.deepStrictEqual(await ask(h, hIn, { what: "station", id: "cloudSeeder" }), { what: "station", id: "cloudSeeder", ok: true, price: 12000 });
    assert.strictEqual(hIn.got.me.money, money - 12000);
    assert.ok(room.planet.ringOpen("droneHangar"));
  });

  it("the Ignition makes the host's Mars Blue Mars: +25% pay for good", async () => {
    MarsRoom.solarEverySeconds = 0.25;
    const { h, hIn, planets } = await host(grown(ringAreas(1, 2, 3, 4, 5)), BUILT);
    h.send("seedPlayer", { money: 600000, xp: 18499 });
    await sleep(50);
    assert.strictEqual((await ask(h, hIn, { what: "station", id: "ignition" })).reason, "level", "Level 50");
    h.send("seedPlayer", { money: 600000, xp: 18500 }); // a second seed changes nothing
    await sleep(50);
    assert.strictEqual(hIn.got.me.level, 49);
    await colyseus.cleanup();
    const again = await host(grown(ringAreas(1, 2, 3, 4, 5)), BUILT);
    again.h.send("seedPlayer", { money: 600000, xp: 18500 });
    await sleep(50);
    assert.deepStrictEqual(await ask(again.h, again.hIn, { what: "station", id: "ignition" }), { what: "station", id: "ignition", ok: true, price: STATIONS.ignition.price });
    assert.deepStrictEqual(again.hIn.got.me.blue, ["mars-1"]);
    await sleep(300);
    assert.deepStrictEqual([again.hIn.got.paid.kind, again.hIn.got.paid.money], ["solar", 6], "$5 x 1.25");
    void planets;
  });

  it("Mars 2 is closed until Mars 1 is Blue Mars", async () => {
    const shut = await host({}, [], 1);
    shut.h.send("seedPlayer", { money: 10 });
    await sleep(150);
    assert.deepStrictEqual(shut.hIn.got.closing, { reason: "locked" });
    await colyseus.cleanup();
    const open = await host({}, [], 1);
    open.h.send("seedPlayer", { money: 10, blue: ["mars-1"] });
    await sleep(150);
    assert.strictEqual(open.hIn.got.closing, undefined);
  });

  it("a Ring 3 outpost refills water at its spout", async () => {
    const { h, hIn } = await host(grown([...ringAreas(1, 2), "droneHangar"]), ["atmosphere", "cloudSeeder"]);
    h.send("seedPlayer", { water: 0 });
    h.send("pose", { x: -144, y: 0, z: -126, yaw: 0, speed: 0 });
    h.send("refill", { kind: "water" });
    await sleep(60);
    assert.strictEqual(hIn.got.me.water, tankCap(0));
  });
});
