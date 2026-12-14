import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { __resetAccountsForTest } from "../src/accounts.js";
import { __setVerifierForTest, resolveIdentity } from "../src/identity.js";
import { applyKnobs, knobs, reward } from "../src/events.js";
import { flushReports, noteStats } from "../src/reporting.js";
import { checkRibbons, loadRibbons } from "../src/ribbons.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const real = async (token: string) => (token === "good" ? { id: "abc", carriedFrom: ["g1"] } : null);

describe("boxity identity", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  const env = process.env.NODE_ENV;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => {
    process.env.NODE_ENV = env;
    __setVerifierForTest(null);
    __setPlayersForTest(null);
    __resetAccountsForTest();
  });

  it("in production takes the account from the token, never from the claimed id", async () => {
    process.env.NODE_ENV = "production";
    __setVerifierForTest(real);
    assert.deepStrictEqual(await resolveIdentity({ userId: "victim", token: "good" }), { id: "abc", uid: "abc" });
    assert.deepStrictEqual(await resolveIdentity({ userId: "victim", token: "forged" }), { id: "guest-victim", uid: "" });
    assert.deepStrictEqual(await resolveIdentity({ userId: "victim" }), { id: "guest-victim", uid: "" });
    assert.deepStrictEqual(await resolveIdentity({ userId: "guest-x1" }), { id: "guest-x1", uid: "" });

    const fake = fakePlayers([{ _id: "victim", gift: 999, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    fake.release();
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "victim" });
    let view: any = null;
    c.onMessage("rewards", (m: any) => (view = m));
    c.onMessage("leaderboard", () => {});
    c.send("rewards");
    for (let i = 0; i < 100 && !view; i++) await sleep(50);
    assert.strictEqual(view.gift, 0, "not the victim's money");
    assert.strictEqual(room.state.players.get(c.sessionId)!.uid, "");
  });

  it("carries a guest's progress into a new account, once", async () => {
    __setVerifierForTest(real);
    const mars = { money: 7 } as any;
    const fake = fakePlayers([{ _id: "g1", mars, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    fake.release();
    await resolveIdentity({ userId: "abc", token: "good" });
    assert.deepStrictEqual(fake.docs.get("abc")?.mars, mars);
    assert.strictEqual(fake.docs.get("g1")?.carried, true);
  });

  it("relays an emote and the verified id", async () => {
    __setVerifierForTest(real);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "abc", token: "good" });
    c.send("emote", { id: "000e01" });
    await sleep(100);
    const p = room.state.players.get(c.sessionId)!;
    assert.strictEqual(p.uid, "abc");
    assert.match(p.emote, /^000e01:\d+$/);
    c.send("emote", { id: "" });
    await sleep(100);
    assert.strictEqual(p.emote, "");
  });
});

describe("boxity reporting", () => {
  const realFetch = globalThis.fetch;
  const calls: { url: string; body: any; auth: string }[] = [];
  beforeEach(() => {
    calls.length = 0;
    process.env.BLOXITY_REPORT_TOKEN = "secret";
    process.env.BLOXITY_GAME_ID = "plant-grass-on-mars";
    process.env.BLOXITY_API_URL = "https://api.test";
    globalThis.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, auth: init?.headers?.authorization });
      return new Response(JSON.stringify({ ok: true, owned: { legion_abc: ["first_soil"] } }), { status: 200 });
    }) as typeof fetch;
    __setVerifierForTest(real);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.BLOXITY_REPORT_TOKEN;
    delete process.env.BLOXITY_GAME_ID;
    delete process.env.BLOXITY_API_URL;
    __setVerifierForTest(null);
    applyKnobs(undefined);
  });

  it("reports stats and leaderboards for verified players only", async () => {
    await resolveIdentity({ token: "good" });
    noteStats("abc", { xp: 1000, money: 50.7, blue_mars: 0, tools: 3 });
    noteStats("guest-1", { money: 5 });
    await flushReports();
    const stats = calls.find((c) => c.url.endsWith("/v1/games/plant-grass-on-mars/stats"))!;
    assert.strictEqual(stats.auth, "Bearer secret");
    assert.deepStrictEqual(stats.body.players, [{ userId: "legion_abc", values: { level: 8, money: 50, blue_mars: 0, tools: 3 } }]);
    const boards = calls.find((c) => c.url.includes("/leaderboards/hosted/"))!;
    assert.deepStrictEqual(boards.body.scores.map((s: any) => [s.board, s.score]), [["level", 8], ["money", 50]]);
  });

  it("gives only the ribbons a player earned and doesn't have", async () => {
    await resolveIdentity({ token: "good" });
    const wallet = { xp: 1000, blue: [], robots: [], vehicles: {}, owned: new Set(["canister", "can", "duckbill"]) };
    await loadRibbons("abc", wallet);
    const awards = () => calls.filter((c) => c.url.endsWith("/award")).flatMap((c) => c.body.awards.map((a: any) => a.key));
    assert.deepStrictEqual(awards(), ["new_tool", "level_8"]);
    await checkRibbons("abc", wallet);
    assert.strictEqual(awards().length, 2, "never twice");
  });

  it("holds event knobs inside their ranges", () => {
    applyKnobs({ moneyMultiplier: 99, gravity: 0, moveSpeed: "fast" });
    assert.strictEqual(knobs().moneyMultiplier, 3);
    assert.strictEqual(knobs().gravity, 0.6);
    assert.strictEqual(knobs().moveSpeed, 1);
    assert.strictEqual(reward(10), 30);
  });
});
