import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { __resetAccountsForTest } from "../src/accounts.js";
import { SPIN_CAP, SPIN_EVERY_MS, SPIN_START, SPIN_WEDGES } from "../src/constants.js";
import { accrue, rollWedge, spinStateFrom } from "../src/spin.js";
import { testServer } from "./server.js";
import { fakePlayers, sleep } from "./fakePlayers.js";

describe("spin wheel", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    __setPlayersForTest(null);
    __resetAccountsForTest();
  });

  it("accrues one free spin per interval up to the cap", () => {
    const s = { spins: 0, nextAt: 1000 };
    accrue(s, 999);
    assert.strictEqual(s.spins, 0);
    accrue(s, 1000 + SPIN_EVERY_MS);
    assert.strictEqual(s.spins, 2);
    assert.strictEqual(s.nextAt, 1000 + 2 * SPIN_EVERY_MS);
    accrue(s, 1e15);
    assert.strictEqual(s.spins, SPIN_CAP);
    assert.strictEqual(s.nextAt, 1e15 + SPIN_EVERY_MS, "the clock waits while capped");
  });

  it("starts new players with SPIN_START spins and caps a bogus saved clock", () => {
    assert.strictEqual(spinStateFrom(null, 0).spins, SPIN_START);
    const s = spinStateFrom({ spins: 0, spinAt: 1e18 }, 5000);
    assert.strictEqual(s.nextAt, 5000 + SPIN_EVERY_MS);
  });

  it("rolls wedges by weight, which add up to 100%", () => {
    assert.strictEqual(SPIN_WEDGES.reduce((n, w) => n + w.weight, 0), 100);
    assert.strictEqual(rollWedge(0).id, SPIN_WEDGES[0].id);
    assert.strictEqual(rollWedge(0.9999999).id, "jackpot");
    assert.strictEqual(rollWedge(0.36).id, "pebble");
  });

  const join = async (userId: string) => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId });
    const got: { view: any; results: any[] } = { view: null, results: [] };
    c.onMessage("rewards", (m: any) => (got.view = m));
    c.onMessage("leaderboard", () => {});
    c.onMessage("spinResult", (m: any) => got.results.push(m));
    return { c, got };
  };

  it("spends a spin, rolls the prize on the server and saves the count and the money", async () => {
    const fake = fakePlayers([{ _id: "s1", spins: 2, spinAt: Date.now() + 60_000, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    fake.release();
    const { c, got } = await join("s1");
    c.send("rewards");
    await sleep(150);
    assert.strictEqual(got.view?.spins.left, 2);
    assert.strictEqual(got.view?.spins.wedges.length, SPIN_WEDGES.length);

    c.send("spin");
    c.send("spin");
    c.send("spin");
    await sleep(250);
    assert.deepStrictEqual(got.results.map((r) => r.ok), [true, true, false]);
    assert.strictEqual(got.results[2].reason, "none");
    assert.ok(SPIN_WEDGES.some((w) => w.id === got.results[0].id));
    assert.strictEqual(fake.docs.get("s1")?.spins, 0);
    assert.strictEqual(fake.docs.get("s1")?.gift, got.results[0].money + got.results[1].money);
  });

  it("lets a guest spin without saving anything", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    fake.release();
    const { c, got } = await join("guest-q");
    c.send("spin");
    await sleep(150);
    assert.ok(got.results[0]?.ok);
    assert.strictEqual(got.view.spins.left, SPIN_START - 1);
    assert.strictEqual(fake.docs.size, 0);
  });
});
