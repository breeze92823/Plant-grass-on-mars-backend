import assert from "assert";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type PlanetDoc } from "../src/db.js";
import { MARS_POUR_BANK_SECONDS } from "../src/constants.js";
import { MONEY, SOLAR, TANKS, TEAM, TERRAFORM, TOOLS, comboExtra, marsOpen, worldBonus, fillPrice, levelFor, levelProgress, payout, stageFor, stageProgress, terraformPct, xpForLevel } from "../src/economy.js";
import { LAUNCH_TOKEN, MarsRoom } from "../src/rooms/MarsRoom.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Pay, XP and Level on the server (wallet.ts, economy.js, MarsRoom).

function inbox(room: any) {
  const got: Record<string, any> = {};
  const all: [string, any][] = [];
  room.onMessage("*", (type: string, msg: unknown) => {
    got[type] = msg;
    all.push([type, msg]);
  });
  return { got, all, of: (type: string) => all.filter(([t]) => t === type).map(([, m]) => m) };
}
function fakes(planets: PlanetDoc[] = []) {
  const players = fakePlayers();
  const planetsFake = fakePlayers(planets as any) as any;
  players.release();
  planetsFake.release();
  __setPlayersForTest(players);
  __setPlanetsForTest(planetsFake);
  return { players };
}
const planetDoc = (areas: Record<string, unknown>): PlanetDoc => ({ _id: "u1:mars-1", owner: "u1", mars: "mars-1", areas: areas as any, version: 1, updatedAt: new Date() });
// Strokes over the Tool bay's one square (-1, 0): x -24..-8, z -8..8.
function sweep(x0 = -24, x1 = -8, passes = 3, step = 1.5): number[][] {
  const out: number[][] = [];
  for (let p = 0; p < passes; p++) for (let x = x0; x <= x1; x += step) for (let z = -7.5; z <= 7.5; z += step) out.push([x, z, 0.1]);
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
const BIG = { tank: { soil: 12, water: 12 }, soil: 128, water: 128 };

describe("economy rules", () => {
  it("is the client's file", () => {
    const client = resolve("..", "Plant-grass-on-mars", "src", "mars", "economy.js");
    if (existsSync(client)) assert.strictEqual(readFileSync("src/economy.js", "utf8"), readFileSync(client, "utf8"), "src/economy.js must be a copy of the client's");
  });

  it("levels follow the work units", () => {
    assert.deepStrictEqual([1, 8, 16, 26, 37, 50].map(xpForLevel), [0, 1000, 2900, 6500, 11300, 18500]);
    assert.deepStrictEqual([0, 142, 143, 999, 1000, 18499, 18500, 1e9].map(levelFor), [1, 1, 2, 7, 8, 49, 50, 50]);
    assert.ok(Math.abs(levelProgress(500) - (500 - xpForLevel(4)) / (xpForLevel(5) - xpForLevel(4))) < 1e-9);
    assert.strictEqual(levelProgress(1e9), 1);
  });

  it("pays shares with the team bonus (capped), the combo and the XP bonus", () => {
    assert.deepStrictEqual(payout({ pay: 10, share: 1, mult: 1, mates: 0 }), { money: 10, xp: 5 });
    assert.deepStrictEqual(payout({ pay: 10, share: 0.5, mult: 2, mates: 1 }).money, 11);
    assert.strictEqual(payout({ pay: 100, share: 1, mult: 1, mates: 9 }).money, 130, "+30% at most");
    assert.ok(Math.abs(payout({ pay: 10, share: 1, mult: 1, mates: 3 }).xp - 5.25) < 1e-9, "+5% XP with any teammate");
    assert.strictEqual(payout({ pay: 10, share: 1, mult: 1, mates: 0, combo: true }).money, 15);
    assert.strictEqual(comboExtra({ pay: 10, share: 1, mult: 1, mates: 0 }), 5);
    assert.strictEqual(fillPrice(10, 2, 1.5), 60);
  });

  it("prices are the design doc's Ring 1 numbers, in-game $", () => {
    assert.deepStrictEqual(
      Object.entries(TOOLS).map(([id, t]) => [id, t.price, t.level]),
      [["canister", 0, 1], ["can", 0, 1], ["duckbill", 25, 1], ["mister", 60, 2], ["dropper", 150, 3], ["rainwand", 400, 5], ["blaster", 1200, 7], ["hydro", 2500, 10], ["mortar", 6000, 13], ["sprinkler", 9000, 16], ["mudcannon", 40000, 24], ["storm", 100000, 31], ["lance", 300000, 42]],
    );
    assert.strictEqual(TANKS.prices.length, TANKS.sizes.length - 1);
    assert.strictEqual(MONEY.prices.length, MONEY.mult.length - 1);
    assert.deepStrictEqual([MONEY.mult.length, MONEY.mult.at(-1), MONEY.prices.at(-1), TANKS.prices.at(-1)], [15, 5, 160000, 40000]);
  });

  it("terraforms in stages: each ring's last square reaches the next; Blue Mars takes the Ignition", () => {
    assert.deepStrictEqual([0, 100, 101, 292, 293, 651.5, 1131.5, 1867.5].map((u) => stageFor(u)), [0, 0, 1, 1, 2, 3, 4, 4]);
    assert.strictEqual(TERRAFORM.stages[stageFor(1867.5, ["ignition"])].name, "Blue Mars");
    assert.strictEqual(TERRAFORM.stages[stageFor(101)].name, "Pink Sky");
    assert.strictEqual(Math.round(terraformPct(101) * 10) / 10, 5.4);
    assert.strictEqual(stageProgress(50.5), 0.5);
    assert.strictEqual(stageProgress(1867.5, ["ignition"]), 1);
  });

  it("the New World: Mars 2 and 3 open with a Blue Mars 1, and each Blue Mars pays +25% for good", () => {
    assert.deepStrictEqual([marsOpen("mars-1"), marsOpen("mars-2"), marsOpen("mars-2", ["mars-1"])], [true, false, true]);
    assert.deepStrictEqual([worldBonus([]), worldBonus(["mars-1"]), worldBonus(["mars-1", "mars-2"])], [1, 1.25, 1.5]);
  });
});

describe("pay and XP on the server", () => {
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
    MarsRoom.solarEverySeconds = SOLAR.every;
  });

  // Ann hosts, Bo is her guest, on a planet with these areas grown (none = empty).
  async function team(areas?: Record<string, unknown>) {
    fakes(areas ? [planetDoc(areas)] : []);
    const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1", "guest-b"], mars: 0 });
    const h = await colyseus.sdk.joinById(room.roomId, { userId: "u1", username: "Ann" });
    const hIn = inbox(h);
    const g = await colyseus.sdk.joinById(room.roomId, { userId: "guest-b", username: "Bo" });
    const gIn = inbox(g);
    await sleep(100);
    if (!areas) h.send("planetPart", { areas: {}, final: true });
    await sleep(50);
    return { room, h, g, hIn, gIn };
  }

  it("a solo player is paid for a square, gets XP and keeps it", async () => {
    const { players } = fakes();
    const a = await colyseus.sdk.create("mars", { mars: 0, userId: "u1", username: "Ann" });
    const got = inbox(a);
    await sleep(100);
    a.send("seedPlayer", { owned: ["canister", "can", "blaster", "hydro"], ...BIG });
    a.send("planetPart", { areas: {}, final: true });
    await sleep(50);
    await pourAll(a, "blaster", sweep());
    assert.deepStrictEqual(got.of("paid")[0], { k: "-1,0", kind: "soil", money: 10, xp: 5, team: 0, combo: false });
    await pourAll(a, "hydro", sweep());
    assert.deepStrictEqual(got.of("paid").map((p) => [p.kind, p.money, p.xp]), [["soil", 10, 5], ["grass", 10, 5]]);
    assert.deepStrictEqual([got.got.me.money, got.got.me.xp, got.got.me.level], [20, 10, 1]);
    assert.ok(got.got.me.soil === undefined, "pouring does not reset the client's tank meters");
    await a.leave();
    await sleep(150);
    const mars = players.docs.get("u1")?.mars;
    assert.deepStrictEqual([mars?.money, mars?.xp, mars?.owned.includes("blaster")], [20, 10, true]);
  });

  it("soil by one and water by the other within 20 s is a combo for both", async () => {
    const { h, g, hIn, gIn } = await team();
    h.send("seedPlayer", { owned: ["canister", "can", "blaster"], ...BIG });
    g.send("seedPlayer", { owned: ["canister", "can", "hydro"], ...BIG });
    await sleep(50);
    await pourAll(h, "blaster", sweep());
    await pourAll(g, "hydro", sweep());
    const gp = gIn.of("paid").at(-1);
    assert.deepStrictEqual([gp.kind, gp.combo, gp.team, gp.money], ["grass", true, 0.1, 17], "$10 x 1.1 team x 1.5 combo");
    const hp = hIn.of("paid").at(-1);
    assert.deepStrictEqual([hp.kind, hp.combo, hp.money, hp.xp], ["grass", true, 6, 0], "the soil side gets half its soil pay again");
  });

  it("an idle teammate counts for no one's bonus", async () => {
    const idle = TEAM.idleSeconds;
    TEAM.idleSeconds = 0.3;
    try {
      const { h, g, gIn } = await team();
      h.send("seedPlayer", { owned: ["canister", "can", "blaster"], ...BIG });
      g.send("seedPlayer", { owned: ["canister", "can", "hydro"], ...BIG });
      await sleep(50);
      await pourAll(h, "blaster", sweep());
      await sleep(400);
      await pourAll(g, "hydro", sweep());
      const gp = gIn.of("paid").at(-1);
      assert.deepStrictEqual([gp.team, gp.money], [0, 15], "no team bonus; the combo still holds");
    } finally {
      TEAM.idleSeconds = idle;
    }
  });

  it("sells at this planet's shops and terminals, gated by Level, for in-game $", async () => {
    const { h, g, hIn, gIn } = await team({ toolBay: { done: true }, upgrade: { done: true }, greenhouse: { done: true }, lab: { done: true } });
    h.send("seedPlayer", { money: 1000, soil: 1 });
    g.send("seedPlayer", { money: 2000, xp: 900 });
    await sleep(50);
    const ask = async (c: any, inb: any, req: object) => {
      c.send("buy", req);
      await sleep(50);
      return inb.got.buyResult;
    };
    assert.deepStrictEqual(await ask(h, hIn, { what: "tool", id: "duckbill" }), { ok: true, what: "tool", id: "duckbill", price: 25 });
    assert.deepStrictEqual([hIn.got.me.money, hIn.got.me.owned.includes("duckbill")], [975, true]);
    assert.strictEqual((await ask(h, hIn, { what: "tool", id: "duckbill" })).reason, "owned");
    assert.strictEqual((await ask(h, hIn, { what: "tool", id: "dropper" })).reason, "locked", "the Soil workshop has not grown here");
    assert.strictEqual((await ask(h, hIn, { what: "tool", id: "blaster" })).reason, "level", "Level 7");
    assert.deepStrictEqual(await ask(g, gIn, { what: "tool", id: "blaster" }), { ok: true, what: "tool", id: "blaster", price: 1200 });
    assert.deepStrictEqual(await ask(h, hIn, { what: "tank", kind: "soil" }), { ok: true, what: "tank", kind: "soil", free: true, price: 0 });
    assert.deepStrictEqual([hIn.got.me.tank.soil, hIn.got.me.soil, hIn.got.me.claimed], [1, 2, true]);
    assert.deepStrictEqual(await ask(h, hIn, { what: "tank", kind: "soil" }), { ok: true, what: "tank", kind: "soil", free: false, price: 40 });
    assert.deepStrictEqual(await ask(h, hIn, { what: "money" }), { ok: true, what: "money", price: 100 });
    assert.deepStrictEqual([hIn.got.me.money, hIn.got.me.moneyLevel], [975 - 40 - 100, 1]);
    assert.strictEqual((await ask(h, hIn, { what: "gems" })).reason, "bad");

    // The bought Duckbill pours.
    const pours: any[] = [];
    g.onMessage("pours", (m: any) => pours.push(m));
    h.send("pose", { x: -16, y: 0, z: 20, yaw: 0, speed: 0 });
    h.send("pour", { t: "duckbill", s: [-16, 20, 0.1] });
    await sleep(50);
    assert.strictEqual(pours.at(-1)?.t, "duckbill");
  });

  it("tanks run dry and refill only at the rocket's spout", async () => {
    const { h, g, hIn } = await team();
    h.send("seedPlayer", { soil: 0 });
    await sleep(50);
    const pours: any[] = [];
    g.onMessage("pours", (m: any) => pours.push(m));
    h.send("pose", { x: -16, y: 0, z: 0, yaw: 0, speed: 0 });
    h.send("pour", { t: "canister", s: [-16, 0, 0.1] });
    h.send("refill", { kind: "soil" });
    await sleep(50);
    assert.deepStrictEqual([pours.length, hIn.got.me.soil], [0, 0], "empty: no strokes; too far to refill");
    h.send("pose", { x: -3.5, y: 0, z: -1, yaw: 0, speed: 0 });
    h.send("refill", { kind: "soil" });
    await sleep(50);
    assert.strictEqual(hIn.got.me.soil, 1);
    h.send("pose", { x: -16, y: 0, z: 0, yaw: 0, speed: 0 });
    h.send("pour", { t: "canister", s: Array.from({ length: 64 }, () => [-16, 0, 0.1]).flat() });
    await sleep(50);
    assert.strictEqual(pours.length, 1, "full again");
  });

  it("the Solar farm pays everyone on the planet", async () => {
    MarsRoom.solarEverySeconds = 0.2;
    const { h, hIn } = await team({ solar: { done: true } });
    h.send("seedPlayer", { moneyLevel: 2 });
    await sleep(350);
    assert.deepStrictEqual([hIn.got.paid.kind, hIn.got.paid.money], ["solar", 8], "$5 x1.5");
  });
});
