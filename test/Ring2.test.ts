import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type PlanetDoc } from "../src/db.js";
import { MARS_AREAS, MARS_POUR_BANK_SECONDS, MARS_TOOLS } from "../src/constants.js";
import { TEAM, tankCap, upgradePrice } from "../src/economy.js";
import { Planet } from "../src/planet.js";
import { LAUNCH_TOKEN, MarsRoom } from "../src/rooms/MarsRoom.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Step 5: Ring 2 behind its station, rocky ground, robots, the Dust Scooter, field refills.

function inbox(room: any) {
  const got: Record<string, any> = {};
  const all: [string, any][] = [];
  room.onMessage("*", (type: string, msg: unknown) => {
    got[type] = msg;
    all.push([type, msg]);
  });
  return { got, all, of: (type: string) => all.filter(([t]) => t === type).map(([, m]) => m) };
}
const RING1 = Object.entries(MARS_AREAS).filter(([, a]) => a.ring === 1).map(([id]) => id);
const grown = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { done: true }]));
// Strokes over square (i, j), `passes` times.
function over(i: number, j: number, passes = 3, step = 1.5): number[][] {
  const out: number[][] = [];
  for (let p = 0; p < passes; p++) for (let x = i * 16 - 7.5; x <= i * 16 + 7.5; x += step) for (let z = j * 16 - 7.5; z <= j * 16 + 7.5; z += step) out.push([x, z, 0.1]);
  return out;
}
async function pourAll(c: any, tool: string, strokes: number[][]) {
  for (let n = 0; n < strokes.length; n += 16) {
    const part = strokes.slice(n, n + 16);
    c.send("pose", { x: part[0][0], y: 0, z: part[0][1], yaw: 0, speed: 0 });
    c.send("pour", { t: tool, s: part.flat() });
  }
  await sleep(500); // a few hundred strokes take the server a moment
}

describe("ring 2 rules", () => {
  it("stays shut until its station stands, and pours slower on rocky ground", () => {
    const p = Planet.fromAreas(grown(RING1));
    assert.ok(p.ringDone(1) && !p.ringDone(2));
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, -112, -8, 0.1), [], "the Garage waits for the Atmosphere Processor");
    p.stations.add("atmosphere");
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, -112, 0, 0.1), ["-7,0"], "the Garage (sand)");
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, 0, -128, 0.1), ["0,-8"], "the Compost Works (rocky)");
    const sand = p.squares.get("-7,0")!.shares.get("ann")!.soil;
    const rocky = p.squares.get("0,-8")!.shares.get("ann")!.soil;
    assert.ok(Math.abs(sand / rocky - 1.5) < 0.05, `rocky takes 1.5x the pouring (${sand / rocky})`);
  });
});

describe("rings, robots and vehicles in a room", () => {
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

  // Ann hosts, Bo is her guest, on a stored planet with these areas grown and stations built.
  async function team(areas: Record<string, unknown>, stations: string[] = []) {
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
    return { room: room as any, h, g, hIn, gIn, planets: planets.docs as Map<string, PlanetDoc> };
  }
  const ask = async (c: any, inb: any, req: object) => {
    c.send("buy", req);
    await sleep(120);
    return inb.got.buyResult;
  };

  it("only the host builds the Atmosphere Processor, once Ring 1 has grown, with Level 8 and $2,000", async () => {
    const { h, g, hIn, gIn, planets } = await team(grown(RING1.filter((id) => id !== "solar")));
    h.send("seedPlayer", { money: 10000, xp: 1000 });
    g.send("seedPlayer", { money: 10000, xp: 1000 });
    await sleep(50);
    assert.strictEqual((await ask(h, hIn, { what: "station", id: "atmosphere" })).reason, "ring", "the Solar farm has not grown");
    h.send("fillArea", { area: "solar" });
    await sleep(60);
    assert.strictEqual((await ask(g, gIn, { what: "station", id: "atmosphere" })).reason, "host");
    assert.deepStrictEqual(await ask(h, hIn, { what: "station", id: "atmosphere" }), { what: "station", id: "atmosphere", ok: true, price: 2000 });
    assert.deepStrictEqual(gIn.got.station, { id: "atmosphere" }, "everyone hears Ring 2 open");
    assert.strictEqual(hIn.got.me.money, 10000 - 3600 - 2000, "the Solar farm's fill (2 x $30 x 60 parts) and the station");
    await sleep(100);
    assert.deepStrictEqual(planets.get("u1:mars-1")?.stations, ["atmosphere"], "kept with the planet");
    assert.strictEqual((await ask(h, hIn, { what: "station", id: "atmosphere" })).reason, "owned");
  });

  it("a Sprout Bot waters its owner's soil, credited to them, and waits while they are idle", async () => {
    const { room, h, g, hIn } = await team(grown(RING1.filter((id) => id !== "toolBay")));
    h.send("seedPlayer", { money: 4000, xp: 900, owned: ["canister", "can", "blaster"], tank: { soil: 12, water: 12 }, soil: 128, water: 128 });
    await sleep(50);
    assert.deepStrictEqual(await ask(h, hIn, { what: "robot", id: "sprout" }), { ok: true, what: "robot", id: "sprout", price: 1500 });
    assert.strictEqual((await ask(h, hIn, { what: "robot", id: "sprout" })).reason, "full", "one slot");
    assert.deepStrictEqual(await ask(h, hIn, { what: "robotUp", index: 0, line: "speed" }), { ok: true, what: "robotUp", index: 0, line: "speed", price: upgradePrice(1500, 0) });
    assert.strictEqual((g.state as any).robots.size, 1, "everyone sees it");
    const pours: any[] = [];
    g.onMessage("pours", (m: any) => pours.push(m));
    await pourAll(h, "blaster", over(-1, 0)); // the Tool bay's soil, done
    await sleep(6000); // it drives over from the pad first
    const mine = pours.filter((m) => m.p === `${h.sessionId}:0:0`);
    assert.ok(mine.length > 3, `the robot waters (${mine.length} strokes)`);
    assert.deepStrictEqual([mine[0].t, mine[0].k, mine[0].r], ["sprout", "water", 1.4]);
    assert.ok(room.planet.squares.get("-1,0").shares.get("u1").wet > 0, "its water is Ann's share");

    const idle = TEAM.idleSeconds;
    TEAM.idleSeconds = 0.2;
    try {
      await sleep(400);
      const n = pours.length;
      await sleep(600);
      assert.strictEqual(pours.length, n, "Ann is idle: so is her robot");
    } finally {
      TEAM.idleSeconds = idle;
    }
  });

  it("the Dust Scooter: bought at the Garage with Level 8, ridden with a spare tank, upgraded", async () => {
    const { room, h, hIn } = await team({ ...grown(RING1), garage: { done: true } }, ["atmosphere"]);
    h.send("seedPlayer", { money: 3000, xp: 999 });
    await sleep(50);
    assert.strictEqual((await ask(h, hIn, { what: "vehicle", id: "scooter" })).reason, "level", "Level 8 at 1,000 XP");
    void room;
    const { h: h2, hIn: h2In } = await (async () => {
      await colyseus.cleanup();
      return team({ ...grown(RING1), garage: { done: true } }, ["atmosphere"]);
    })();
    h2.send("seedPlayer", { money: 3000, xp: 1000 });
    await sleep(50);
    assert.deepStrictEqual(await ask(h2, h2In, { what: "vehicle", id: "scooter" }), { ok: true, what: "vehicle", id: "scooter", price: 2500 });
    h2.send("ride", { id: "scooter" });
    h2.send("pose", { x: -3.5, y: 0, z: -1, yaw: 0, speed: 0 });
    h2.send("refill", { kind: "soil" });
    await sleep(60);
    assert.deepStrictEqual([h2In.got.me.riding, h2In.got.me.soil], ["scooter", tankCap(0) * 2], "a spare tank as big as yours");
    assert.deepStrictEqual(await ask(h2, h2In, { what: "vehicleUp", id: "scooter", line: "width" }), { ok: true, what: "vehicleUp", id: "scooter", line: "width", price: 250 });
    h2.send("ride", { id: "" });
    await sleep(60);
    assert.deepStrictEqual([h2In.got.me.riding, h2In.got.me.soil, h2In.got.me.vehicles.scooter.width], ["", tankCap(0), 1]);
  });

  it("the Compost Works refills soil out in the field once it has grown", async () => {
    const { h, hIn } = await team({ ...grown(RING1), compost: { done: true } }, ["atmosphere"]);
    h.send("seedPlayer", { soil: 0 });
    h.send("pose", { x: -8, y: 0, z: -124, yaw: 0, speed: 0 });
    h.send("refill", { kind: "soil" });
    h.send("refill", { kind: "water" });
    await sleep(60);
    assert.deepStrictEqual([hIn.got.me.soil, hIn.got.me.water], [tankCap(0), 0], "soil here, not water");
  });

  it("a rocky square gives 1.5x the XP", async () => {
    const { h, hIn } = await team(grown(RING1), ["atmosphere"]);
    h.send("seedPlayer", { owned: ["canister", "can", "blaster"], tank: { soil: 12, water: 12 }, soil: 128, water: 128 });
    await sleep(50);
    await pourAll(h, "blaster", over(0, -8, 5));
    const paid = hIn.of("paid")[0];
    assert.deepStrictEqual([paid?.kind, paid?.money, paid?.xp], ["soil", 70, 7.5], "Compost Works pays $70; 5 XP x 1.5");
  });
});
