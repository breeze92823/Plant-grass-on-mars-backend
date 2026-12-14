import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest, type MarsPlayer, type PlayerDoc } from "../src/db.js";
import { LEADERBOARD_SIZE } from "../src/constants.js";
import { __resetLeaderboardForTest } from "../src/leaderboard.js";
import { xpForLevel } from "../src/economy.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const doc = (id: string, f: Partial<PlayerDoc>): PlayerDoc => ({ _id: id, version: 1, updatedAt: new Date(), ...f });
const mars = (money: number, xp = 0) => ({ money, xp }) as MarsPlayer;

describe("leaderboard", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    __resetLeaderboardForTest();
  });
  afterEach(() => __setPlayersForTest(null));

  const ask = async (userId: string, username: string) => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId, username });
    const got: { boards: any } = { boards: null };
    c.onMessage("leaderboard", (m: any) => (got.boards = m));
    c.onMessage("rewards", () => {});
    c.send("rewards");
    await sleep(200);
    return { c, got };
  };

  it("sends the top saved players by Level, money and playtime, and the player's own ranks", async () => {
    const seed = [
      doc("u1", { username: "Ann", mars: mars(500, xpForLevel(16)), playtime: 60 }),
      doc("u2", { username: "Bo", mars: mars(100, xpForLevel(8)), playtime: 7200 }),
      ...Array.from({ length: 15 }, (_, i) => doc(`x${i}`, { username: `P${i}`, mars: mars(1000 + i) })),
    ];
    const fake = fakePlayers(seed);
    __setPlayersForTest(fake);
    fake.release();
    const { got } = await ask("u1", "Ann");
    const { boards, ranks } = got.boards;
    assert.deepStrictEqual(boards.level, [{ name: "Ann", value: 16 }, { name: "Bo", value: 8 }], "players without a score are left out");
    assert.strictEqual(boards.money.length, LEADERBOARD_SIZE);
    assert.deepStrictEqual(boards.money[0], { name: "P14", value: 1014 });
    assert.strictEqual(boards.playtime[0].name, "Bo");
    assert.deepStrictEqual(ranks, { level: 1, money: 16, playtime: 2 });
  });

  it("gives a player with no score the lists and no ranks", async () => {
    const fake = fakePlayers([doc("u1", { username: "Ann", mars: mars(3) })]);
    __setPlayersForTest(fake);
    fake.release();
    const { got } = await ask("u9", "New");
    assert.deepStrictEqual(got.boards.boards.money, [{ name: "Ann", value: 3 }]);
    assert.deepStrictEqual(got.boards.ranks, { level: null, money: null, playtime: null });
  });

  it("counts a saved player's time on the station, once however many tabs", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    fake.release();
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "p1", username: "Ann" });
    const b = await colyseus.connectTo(room, { userId: "p1", username: "Ann" });
    await sleep(1100);
    await a.leave();
    await sleep(100);
    assert.strictEqual(fake.docs.get("p1")?.playtime, undefined, "still here in the other tab");
    await b.leave();
    await sleep(100);
    assert.strictEqual(fake.docs.get("p1")?.playtime, 1);
    assert.strictEqual(fake.docs.get("p1")?.username, "Ann");
  });
});
