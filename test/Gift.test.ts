import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlanetsForTest, __setPlayersForTest, type MarsPlayer } from "../src/db.js";
import { __resetAccountsForTest, writeAccount } from "../src/accounts.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const saved = (money: number) =>
  ({ money, xp: 0, owned: ["canister", "can"], equip: { soil: "canister", water: "can" }, hand: "soil", soil: 1, water: 1, tank: { soil: 0, water: 0 }, moneyLevel: 0, claimed: false, seenIntro: false }) as MarsPlayer;

describe("station reward money on landing", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    __setPlayersForTest(null);
    __setPlanetsForTest(null);
    __resetAccountsForTest();
  });

  const land = async (userId: string) => {
    const room = await colyseus.createRoom("mars", { userId, mars: 0 });
    const c = await colyseus.connectTo(room, { userId });
    const got: { gifts: number[]; me: any } = { gifts: [], me: null };
    c.onMessage("clock", () => {});
    c.onMessage("planet", () => {});
    c.onMessage("needSeed", () => {});
    c.onMessage("player", () => {});
    c.onMessage("me", (m: any) => (got.me = m));
    c.onMessage("gift", (m: any) => got.gifts.push(m.money));
    await sleep(100);
    return { c, got };
  };

  it("moves a saved player's waiting money into their wallet, once", async () => {
    const players = fakePlayers([{ _id: "g1", gift: 500, mars: saved(10), version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(players);
    const planets = fakePlayers();
    __setPlanetsForTest(planets as any);
    planets.release();
    players.release();
    const { c, got } = await land("g1");
    c.send("collectGift");
    c.send("collectGift");
    await sleep(200);
    assert.deepStrictEqual(got.gifts, [500]);
    assert.strictEqual(got.me.money, 510);
    assert.strictEqual(players.docs.get("g1")?.gift, 0);
    assert.strictEqual(players.docs.get("g1")?.mars?.money, 510);
  });

  it("adds a guest's waiting money on top of the browser save they bring", async () => {
    await writeAccount("guest-g", {}, { gift: 40 });
    const { c, got } = await land("guest-g");
    c.send("seedPlayer", saved(25));
    c.send("collectGift");
    await sleep(200);
    assert.deepStrictEqual(got.gifts, [40]);
    assert.strictEqual(got.me.money, 65);
  });
});
