import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { __resetAccountsForTest } from "../src/accounts.js";
import { DAILY_DAYS } from "../src/constants.js";
import { claimDaily, readDaily, rollDaily, utcDay } from "../src/daily.js";
import { dailyMoney, payday } from "../src/rewards.js";
import { xpForLevel } from "../src/economy.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("daily reward rules", () => {
  it("unlocks one day per new UTC day and starts over once every day is claimed", () => {
    const s = readDaily(null);
    assert.ok(rollDaily(s, 100));
    assert.deepStrictEqual(s, { day: 1, last: 100, claimed: [] });
    assert.ok(!rollDaily(s, 100), "once per day");
    assert.ok(rollDaily(s, 105), "days need not be consecutive");
    assert.strictEqual(s.day, 2);
    for (let d = 106; d < 120; d++) rollDaily(s, d);
    assert.strictEqual(s.day, DAILY_DAYS, "capped while days are unclaimed");
    for (let i = 0; i < DAILY_DAYS; i++) assert.ok(claimDaily(s, i));
    assert.ok(rollDaily(s, 120));
    assert.deepStrictEqual(s, { day: 1, last: 120, claimed: [] });
  });

  it("only claims unlocked, unclaimed days and bounds a stored state", () => {
    const s = readDaily({ dailyDay: 2, dailyLast: 7, dailyClaimed: [0, 0, 5, -1, 1.5] as number[] });
    assert.deepStrictEqual(s.claimed, [0]);
    assert.ok(!claimDaily(s, 0), "already claimed");
    assert.ok(!claimDaily(s, 2), "not unlocked yet");
    assert.ok(!claimDaily(s, "1"));
    assert.ok(claimDaily(s, 1));
    assert.ok(!rollDaily(s, 6), "a clock going back unlocks nothing");
    assert.strictEqual(readDaily({ dailyDay: 99 }).day, DAILY_DAYS);
  });

  it("pays more at a higher Level", () => {
    assert.strictEqual(payday(0), 100, "a floor for new players");
    assert.strictEqual(payday(xpForLevel(10)), 2500, "the Hydro Sprayer's price");
    const low = dailyMoney(0);
    assert.strictEqual(low.length, DAILY_DAYS);
    assert.deepStrictEqual([low[0], low[DAILY_DAYS - 1]], [10, 100]);
  });
});

describe("daily reward room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    __setPlayersForTest(null);
    __resetAccountsForTest();
  });

  const join = async (userId: string) => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId });
    const got: { view: any; results: any[] } = { view: null, results: [] };
    c.onMessage("rewards", (m: any) => (got.view = m));
    c.onMessage("leaderboard", () => {});
    c.onMessage("dailyResult", (m: any) => got.results.push(m));
    return { c, got };
  };

  it("unlocks today, adds each claim to the waiting money and refuses a second claim", async () => {
    const today = utcDay();
    const fake = fakePlayers([{ _id: "d1", dailyDay: 1, dailyLast: today - 1, dailyClaimed: [0], version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    fake.release();
    const { c, got } = await join("d1");
    c.send("rewards");
    await sleep(150);
    assert.strictEqual(got.view?.daily.unlocked, 2);
    assert.deepStrictEqual(got.view?.daily.claimed, [0]);
    assert.strictEqual(got.view?.daily.nextAt, (today + 1) * 86_400_000);
    assert.strictEqual(fake.docs.get("d1")?.dailyLast, today);

    c.send("claimDaily", { day: 1 });
    c.send("claimDaily", { day: 1 });
    c.send("claimDaily", { day: 2 });
    await sleep(200);
    assert.deepStrictEqual(got.results.map((r) => r.ok), [true, false, false]);
    assert.strictEqual(got.results[0].money, 15);
    assert.deepStrictEqual(fake.docs.get("d1")?.dailyClaimed, [0, 1]);
    assert.strictEqual(fake.docs.get("d1")?.gift, 15, "paid once");
    assert.strictEqual(got.view.gift, 15);
  });

  it("keeps a guest's calendar in memory, so rejoining can't claim twice", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    fake.release();
    const first = await join("guest-q");
    first.c.send("claimDaily", { day: 0 });
    await sleep(150);
    assert.strictEqual(first.got.results[0]?.ok, true);
    await first.c.leave();
    const again = await join("guest-q");
    again.c.send("claimDaily", { day: 0 });
    await sleep(150);
    assert.strictEqual(again.got.results[0]?.ok, false);
    assert.strictEqual(again.got.view.gift, 10);
    assert.strictEqual(fake.docs.size, 0, "a guest is never written");
  });
});
