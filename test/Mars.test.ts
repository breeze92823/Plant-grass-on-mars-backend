import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type PlanetAreas, type PlanetDoc } from "../src/db.js";
import { MARS_HOST_GONE_SECONDS, MARS_MASK_MAX_LEN, MARS_POUR_BANK_SECONDS, MARS_SQUARES_MAX, MARS_TOOLS } from "../src/constants.js";

// Sum of brush.js's edge noise x 1000, rounded: pins the field every client paints with.
const EDGE_SUM = 8294686;
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mergeAreas, sanitizeAreas, sanitizeMarsPlayer } from "../src/marsSave.js";
import { Planet, type SquareDone } from "../src/planet.js";
import { edgeField } from "../src/brush.js";
import { LAUNCH_TOKEN, MarsRoom } from "../src/rooms/MarsRoom.js";
import type { WorldRoom } from "../src/rooms/WorldRoom.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Every message a client gets, by type (the last one of each).
function inbox(room: any) {
  const got: Record<string, any> = {};
  const all: string[] = [];
  room.onMessage("*", (type: string, msg: unknown) => {
    got[type] = msg;
    all.push(type);
  });
  return { got, all };
}

function fakes(planets: PlanetDoc[] = []) {
  const players = fakePlayers();
  const planetsFake = fakePlayers(planets as any) as any;
  players.release();
  planetsFake.release();
  __setPlayersForTest(players);
  __setPlanetsForTest(planetsFake);
  return { players, planets: planetsFake.docs as Map<string, PlanetDoc> };
}

describe("mars saves", () => {
  it("bounds planet parts", () => {
    const areas = sanitizeAreas({
      toolBay: { squares: { "-1,0": { m: "abc", s: 1, g: 0 }, "0,0": { m: "x", s: 1, g: 1 }, "bad key": { s: 1 }, "1,1": { m: "y".repeat(MARS_MASK_MAX_LEN + 1) } } },
      upgrade: { done: true, squares: { "1,0": { s: 1 } } },
      "Bad Id!": { done: true },
      lab: "nope",
    });
    assert.deepStrictEqual(areas, {
      toolBay: { squares: { "-1,0": { m: "abc", s: 1, g: 0 }, "0,0": { s: 1, g: 1 }, "1,1": { s: 0, g: 0 } } },
      upgrade: { done: true },
    });
  });

  it("merges parts: squares replace, a done area stays done, the planet stays bounded", () => {
    const into: PlanetAreas = sanitizeAreas({ a: { squares: { "0,0": { m: "1", s: 1, g: 0 } } }, b: { done: true } });
    mergeAreas(into, sanitizeAreas({ a: { squares: { "0,0": { m: "2", s: 1, g: 0 }, "0,1": { s: 0, g: 0 } } }, b: { squares: { "5,5": { s: 1 } } } }));
    assert.deepStrictEqual(into, { a: { squares: { "0,0": { m: "2", s: 1, g: 0 }, "0,1": { s: 0, g: 0 } } }, b: { done: true } });
    const big: Record<string, unknown> = {};
    for (let i = 0; i < MARS_SQUARES_MAX + 10; i++) big[`${i % 1000},${Math.floor(i / 1000)}`] = { s: 0, g: 0 };
    mergeAreas(into, sanitizeAreas({ c: { squares: big } }));
    const total = Object.values(into as PlanetAreas).reduce((n, a) => n + Object.keys(a.squares ?? {}).length, 0);
    assert.strictEqual(total, MARS_SQUARES_MAX);
  });

  it("bounds the personal progress", () => {
    assert.strictEqual(sanitizeMarsPlayer("x"), null);
    assert.deepStrictEqual(
      sanitizeMarsPlayer({ money: -5, owned: ["canister", "can", "Bad Id!"], equip: { soil: "canister", water: "duckbill" }, hand: "water", soil: 0.5, water: "1", tank: { soil: 3.7, water: 999 }, moneyLevel: 2, claimed: true }),
      { money: 0, xp: 0, owned: ["canister", "can"], equip: { soil: "canister", water: "" }, hand: "water", soil: 0.5, water: 0, tank: { soil: 3, water: 64 }, moneyLevel: 2, claimed: true, seenIntro: false, robots: [], slots: 1, vehicles: {}, riding: "", blue: [] },
    );
  });
});

describe("mars room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    __setPlayersForTest(null);
    __setPlanetsForTest(null);
    MarsRoom.hostGoneSeconds = MARS_HOST_GONE_SECONDS;
  });

  it("a solo host seeds a new planet from the browser save; both saves are stored", async () => {
    const { players, planets } = fakes();
    const a = await colyseus.sdk.create("mars", { mars: 0, userId: "u1", username: "Ann" });
    const { got } = inbox(a);
    await sleep(100);
    assert.ok(got.needSeed, "a new planet asks the host for its browser save");
    assert.deepStrictEqual(got.player, { data: null });
    assert.strictEqual(got.planet, undefined, "no planet until the seed is in");

    a.send("planetPart", { areas: { toolBay: { squares: { "-1,0": { s: 1, g: 0 } } } } });
    a.send("planetPart", { areas: { upgrade: { done: true } }, final: true });
    await sleep(100);
    assert.deepStrictEqual([got.planet.hostName, got.planet.source, got.planet.areas.upgrade], ["Ann", "seed", { done: true }]);
    const sq = got.planet.areas.toolBay.squares["-1,0"];
    assert.deepStrictEqual([sq.s, sq.g, sq.m.startsWith("z:")], [1, 0, true], "the room's live masks, packed");

    // Nothing stored for Ann: her browser copy seeds her wallet, once.
    a.send("seedPlayer", { money: 12.5, owned: ["canister", "can"], equip: { soil: "canister", water: "can" }, hand: "water", tank: { soil: 2, water: 1 }, moneyLevel: 1, claimed: true, seenIntro: true });
    a.send("seedPlayer", { money: 1e9 });
    a.send("savePlayer", { money: 1e9, hand: "soil" });
    a.send("planetPart", { areas: { workshop: { squares: { "0,1": { s: 0, g: 0 } } } } });
    await sleep(100);
    assert.strictEqual(got.me.money, 12.5, "a second seed, or money in savePlayer, changes nothing");

    await a.leave();
    await sleep(200);
    assert.deepStrictEqual([players.docs.get("u1")?.mars?.money, players.docs.get("u1")?.mars?.hand, players.docs.get("u1")?.username], [12.5, "soil", "Ann"], "the wallet is stored as she goes");
    const doc = planets.get("u1:mars-1");
    assert.ok(doc, "the planet is written when the room closes");
    assert.strictEqual(doc.owner, "u1");
    assert.deepStrictEqual(Object.keys(doc.areas.toolBay.squares!), ["-1,0"]);
    assert.deepStrictEqual(Object.keys(doc.areas.workshop.squares!), ["0,1"]);
  });

  it("a launched party lands on the leader's stored planet; nobody else gets in", async () => {
    fakes([{ _id: "u1:mars-1", owner: "u1", mars: "mars-1", areas: { toolBay: { done: true } }, version: 1, updatedAt: new Date() }]);
    const world = await colyseus.createRoom<WorldRoom>("world", {});
    const lead = await colyseus.connectTo(world, { userId: "u1", username: "Ann" });
    const guest = await colyseus.connectTo(world, { userId: "guest-b", username: "Bo" });
    await colyseus.connectTo(world, { userId: "guest-c", username: "Cy" });
    let launch: any = null;
    guest.onMessage("party", (e: any) => e.type === "launch" && (launch = e));
    await sleep(100);
    lead.send("partyReserve", { pad: 0 });
    await sleep(50);
    guest.send("partyJoin", { pad: 0 });
    lead.send("partyConfirm", { mars: 0 });
    await sleep(50);
    world.parties.tick(Date.now() + 1e7); // the wait runs out...
    world.parties.tick(Date.now() + 2e7); // ...and the countdown
    await sleep(200);
    assert.ok(launch?.trip, "the launch carries the Mars room id");

    const g = await colyseus.sdk.joinById(launch.trip, { userId: "guest-b", username: "Bo" });
    const gIn = inbox(g);
    await sleep(100);
    assert.deepStrictEqual(gIn.got.planet?.areas, { toolBay: { done: true } }, "the stored planet, for guests too");
    assert.strictEqual(gIn.got.planet.source, "server");
    assert.deepStrictEqual(gIn.got.player, { data: null }, "guests are never saved");
    await assert.rejects(colyseus.sdk.joinById(launch.trip, { userId: "guest-c" }), "not in the party");

    const h = await colyseus.sdk.joinById(launch.trip, { userId: "u1", username: "Ann", pose: { x: 3, y: 0, z: -2, yaw: 0, speed: 0 } });
    const hIn = inbox(h);
    await sleep(150);
    assert.strictEqual(hIn.got.needSeed, undefined, "a stored planet needs no seed");
    const seen = (g.state as any).players.get(h.sessionId);
    assert.deepStrictEqual([seen.username, seen.host, seen.x, seen.z], ["Ann", true, 3, -2], "teammates see the host");
    assert.strictEqual((g.state as any).hostName, "Ann");
  });

  it("only the host writes the planet; the host leaving closes the trip after a countdown", async () => {
    MarsRoom.hostGoneSeconds = 0.3;
    const { planets } = fakes();
    const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1", "guest-b"], mars: 0 });
    const h = await colyseus.connectTo(room, { userId: "u1", username: "Ann" });
    const g = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const gIn = inbox(g);
    await sleep(100);
    g.send("planetPart", { areas: { toolBay: { done: true } }, final: true });
    await sleep(50);
    assert.strictEqual(gIn.got.planet, undefined, "a guest cannot seed the planet");
    h.send("planetPart", { areas: { toolBay: { squares: { "-1,0": { s: 1, g: 0 } } } }, final: true });
    await sleep(100);
    assert.deepStrictEqual(Object.keys(gIn.got.planet.areas.toolBay.squares), ["-1,0"]);

    await h.leave();
    await sleep(100);
    assert.ok((g.state as any).closingAt > Date.now(), "the team sees the countdown");
    assert.ok(planets.get("u1:mars-1"), "the planet saves as the host leaves");
    await sleep(400);
    assert.deepStrictEqual(gIn.got.closing, { reason: "host" });
  });

  it("the host coming back stops the countdown; Start over empties the planet", async () => {
    MarsRoom.hostGoneSeconds = 0.3;
    const { planets } = fakes([{ _id: "u1:mars-1", owner: "u1", mars: "mars-1", areas: { toolBay: { done: true } }, version: 1, updatedAt: new Date() }]);
    const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1", "guest-b"], mars: 0 });
    const h = await colyseus.connectTo(room, { userId: "u1" });
    const g = await colyseus.connectTo(room, { userId: "guest-b" });
    const gIn = inbox(g);
    await h.leave();
    await sleep(50);
    const h2 = await colyseus.connectTo(room, { userId: "u1" });
    inbox(h2);
    await sleep(400);
    assert.strictEqual((g.state as any).closingAt, 0);
    assert.strictEqual(gIn.got.closing, undefined);

    g.send("resetPlanet");
    await sleep(50);
    assert.deepStrictEqual(planets.get("u1:mars-1")?.areas, { toolBay: { done: true } }, "a guest cannot start it over");
    h2.send("resetPlanet");
    await sleep(150);
    assert.deepStrictEqual(planets.get("u1:mars-1")?.areas, {});
    assert.deepStrictEqual(gIn.got.closing, { reason: "reset" });
  });
});

// Strokes over the Tool bay's one square (-1, 0): x -24..-8, z -8..8 (Mars-local m), on the
// columns from x0 to x1, `passes` times over.
function sweep(x0: number, x1: number, passes = 3, step = 1.5): number[][] {
  const out: number[][] = [];
  for (let p = 0; p < passes; p++) for (let x = x0; x <= x1; x += step) for (let z = -7.5; z <= 7.5; z += step) out.push([x, z, 0.1]);
  return out;
}

describe("shared squares", () => {
  it("the server's brush is the client's", () => {
    const client = resolve("..", "Plant-grass-on-mars", "src", "mars", "brush.js");
    if (existsSync(client)) assert.strictEqual(readFileSync("src/brush.js", "utf8"), readFileSync(client, "utf8"), "src/brush.js must be a copy of the client's");
    let sum = 0;
    for (const v of edgeField()) sum += v;
    assert.strictEqual(Math.round(sum * 1000), EDGE_SUM, "the ragged-edge noise every client paints with");
  });

  it("decides squares, splits the shares, grows the area", () => {
    const p = new Planet();
    const events: SquareDone[] = [];
    for (const [x, z, dt] of sweep(-24, -16.5)) {
      for (const k of p.pour("ann", MARS_TOOLS.blaster, x, z, dt)) events.push(...p.check(k));
    }
    assert.strictEqual(events.length, 0, "half a square is not done");
    for (const [x, z, dt] of sweep(-16, -8)) {
      for (const k of p.pour("bo", MARS_TOOLS.blaster, x, z, dt)) events.push(...p.check(k));
    }
    assert.deepStrictEqual(events.map((e) => [e.key, e.kind]), [["-1,0", "soil"]]);
    const ann = events[0].shares.get("ann")!;
    const bo = events[0].shares.get("bo")!;
    assert.ok(ann > 0.25 && bo > 0.25 && Math.abs(ann + bo - 1) < 1e-9, `shares ${ann} / ${bo}`);
    assert.deepStrictEqual(p.pour("bo", MARS_TOOLS.blaster, -16, 0, 0.1), [], "done soil takes no more");
    for (const [x, z, dt] of sweep(-24, -8)) {
      for (const k of p.pour("ann", MARS_TOOLS.hydro, x, z, dt)) events.push(...p.check(k));
    }
    assert.deepStrictEqual(events.at(-1)!.kind, "grass");
    assert.deepStrictEqual([...events.at(-1)!.shares], [["ann", 1]]);
    assert.ok(p.done.has("toolBay"), "its only square grew: the area is done");
    assert.deepStrictEqual(p.toAreas(), { toolBay: { done: true } });
    assert.deepStrictEqual(p.pour("ann", MARS_TOOLS.blaster, 200, 200, 0.1), [], "outside every area");
  });

  it("round-trips masks through the stored format", () => {
    const p = new Planet();
    for (const [x, z, dt] of sweep(-24, -20, 1)) p.pour("ann", MARS_TOOLS.canister, x, z, dt);
    const back = Planet.fromAreas(p.toAreas());
    const a = p.squares.get("-1,0")!;
    const b = back.squares.get("-1,0")!;
    let worst = 0;
    for (let k = 0; k < a.soil!.length; k++) worst = Math.max(worst, Math.abs(a.soil![k] - b.soil![k]));
    assert.ok(worst <= 0.5 / 255 + 1e-6, "bytes, like the client's save");
  });

  describe("in a room", () => {
    let colyseus: ColyseusTestServer<typeof appConfig>;
    before(async () => (colyseus = await testServer()));
    beforeEach(async () => await colyseus.cleanup());
    afterEach(() => {
      __setPlayersForTest(null);
      __setPlanetsForTest(null);
      MarsRoom.pourBankSeconds = MARS_POUR_BANK_SECONDS;
    });

    async function team() {
      fakes();
      const room = await colyseus.createRoom("mars", { launchToken: LAUNCH_TOKEN, host: "u1", members: ["u1", "guest-b"], mars: 0 });
      const h = await colyseus.connectTo(room, { userId: "u1", username: "Ann" });
      const g = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
      const hIn = inbox(h);
      const gIn = inbox(g);
      await sleep(100);
      h.send("planetPart", { areas: {}, final: true });
      await sleep(50);
      return { room, h, g, hIn, gIn };
    }
    // Moves the player beside each stroke, then pours it.
    async function pourAll(c: any, tool: string, strokes: number[][]) {
      for (let n = 0; n < strokes.length; n += 16) {
        const part = strokes.slice(n, n + 16);
        c.send("pose", { x: part[0][0], y: 0, z: part[0][1], yaw: 0, speed: 0 });
        c.send("pour", { t: tool, s: part.flat() });
      }
      await sleep(500); // a few hundred strokes take the server a moment
    }

    it("relays kept strokes; drops unowned tools, out-of-reach aims and pouring faster than time", async () => {
      const { h, g, gIn } = await team();
      const pours: any[] = [];
      g.onMessage("pours", (m: any) => pours.push(m));
      h.send("seedPlayer", { soil: 1 });
      await sleep(50);
      h.send("pose", { x: -16, y: 0, z: 0, yaw: 0, speed: 0 });
      h.send("pour", { t: "blaster", s: [-16, 0, 0.1] });
      h.send("pour", { t: "canister", s: [-16, 30, 0.1] });
      await sleep(100);
      assert.strictEqual(pours.length, 0, "not owned / out of reach");
      h.send("pour", { t: "canister", s: Array.from({ length: 30 }, () => [-16, 0, 0.1]).flat() });
      await sleep(100);
      assert.strictEqual(pours.length, 1);
      assert.strictEqual(pours[0].p, h.sessionId);
      assert.strictEqual(pours[0].s.length / 3, 10, "1 s banked: 10 strokes of 0.1 s");
      h.send("savePlayer", { owned: ["canister", "can", "blaster"] });
      await sleep(1100);
      h.send("pour", { t: "blaster", s: [-16, 0, 0.1] });
      await sleep(100);
      assert.strictEqual(pours.at(-1).t, "canister", "savePlayer cannot give a tool");
      void gIn;
    });

    it("two players finish a square together and each hears their share; late joiners get the live masks", async () => {
      MarsRoom.pourBankSeconds = 1000;
      const { room, h, g, hIn, gIn } = await team();
      for (const c of [h, g]) c.send("seedPlayer", { owned: ["canister", "can", "blaster", "hydro"], tank: { soil: 12, water: 12 }, soil: 128, water: 128 });
      await sleep(50);
      await pourAll(h, "blaster", sweep(-24, -16.5));
      assert.strictEqual(gIn.got.squareDone, undefined);
      await pourAll(g, "blaster", sweep(-16, -8));
      const done = hIn.got.squareDone;
      assert.deepStrictEqual([done.k, done.kind], ["-1,0", "soil"]);
      assert.deepStrictEqual(gIn.got.squareDone, done, "everyone hears the same");
      assert.ok(done.shares[h.sessionId] > 0.25 && done.shares[g.sessionId] > 0.25, JSON.stringify(done.shares));
      // Each is paid their share of $10, +10% for one active teammate; XP 5 x share x 1.05.
      for (const [who, inb] of [[h, hIn], [g, gIn]] as const) {
        const share = done.shares[who.sessionId];
        assert.deepStrictEqual([inb.got.paid.money, inb.got.paid.team], [Math.round(10 * share * 1.1), 0.1]);
        assert.ok(Math.abs(inb.got.paid.xp - 5 * share * 1.05) < 1e-9);
        assert.strictEqual(inb.got.me.money, inb.got.paid.money);
      }

      // Bo goes and comes back: the snapshot has the square's soil done and its masks.
      await g.leave();
      const g2 = await colyseus.sdk.joinById(room.roomId, { userId: "guest-b" }); // (connectTo resolves after the join messages)
      const g2In = inbox(g2);
      await sleep(150);
      const sq = g2In.got.planet.areas.toolBay.squares["-1,0"];
      assert.deepStrictEqual([sq.s, sq.g, sq.m.startsWith("z:")], [1, 0, true]);
    });

    it("Fill this area finishes it unpaid", async () => {
      const { room, h, g, hIn, gIn } = await team();
      g.send("seedPlayer", { money: 100 });
      await sleep(50);
      h.send("fillArea", { area: "toolBay" });
      await sleep(50);
      assert.deepStrictEqual(hIn.got.buyResult, { ok: false, what: "fill", id: "toolBay", price: 40, reason: "money" }, "2 x $10 for its soil and its grass, x2");
      g.send("fillArea", { area: "nope" });
      g.send("fillArea", { area: "toolBay" });
      g.send("fillArea", { area: "toolBay" });
      await sleep(100);
      assert.deepStrictEqual([gIn.got.buyResult.ok, gIn.got.me.money], [true, 60]);
      assert.strictEqual(gIn.got.paid, undefined, "a fill pays nothing");
      const done = hIn.all.filter((t) => t === "squareDone");
      assert.strictEqual(done.length, 2, "soil and grass of its one square, once");
      assert.deepStrictEqual(hIn.got.squareDone, { k: "-1,0", kind: "grass", shares: {} }, "nobody is paid");
      await g.leave();
      const g2 = await colyseus.sdk.joinById(room.roomId, { userId: "guest-b" }); // (connectTo resolves after the join messages)
      const g2In = inbox(g2);
      await sleep(150);
      assert.deepStrictEqual(g2In.got.planet.areas, { toolBay: { done: true } });
    });
  });
});
