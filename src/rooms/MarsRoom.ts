import { randomUUID } from "node:crypto";
import { Room, Client, CloseCode, ServerError, type Delayed } from "colyseus";

import { MarsState, MarsPlayer, MarsRobot } from "./schema/MarsState.js";
import {
  GUEST_ID_PREFIX, MARS_AREAS, MARS_DISPENSERS, MARS_REFILLS, MARS_HOST_GONE_SECONDS, MARS_PLANET_SAVE_MS, MARS_POUR_BANK_SECONDS, MARS_REACH_SLACK, MARS_REFILL_RANGE,
  MARS_MONEY_MAX, MARS_STROKE_MAX_DT, MARS_STROKES_MAX, MARS_TERMINALS, MARS_TOOLS, MARS_WALLET_SAVE_MS, NAME_MAX, PARTY_MARS, PARTY_MAX, PFP_MAX_LEN, RECONNECT_SECONDS,
} from "../constants.js";
import { getPlanets, getPlayers, type PlanetAreas } from "../db.js";
import { noteXp, takeGift, writeAccount } from "../accounts.js";
import { ROBOTS, SOLAR, STATIONS, TEAM, brushFor, comboExtra, fillPrice, groundOf, levelFor, marsOpen, moneyMult, payout, worldBonus } from "../economy.js";
import { mergeAreas, sanitizeAreas, sanitizeMarsPlayer } from "../marsSave.js";
import { Planet, type SquareDone } from "../planet.js";
import { buy, capOf, ride, rideOf, setLook, walletDoc, walletFrom, walletView, type Wallet } from "../wallet.js";
import { newBrain, stepRobot, type RobotBrain, type Spot } from "../robots.js";
import { applyAvatar, applyEmote, applyPose } from "../presence.js";
import { resolveIdentity, type Identity } from "../identity.js";
import { knob, knobs, reward } from "../events.js";
import { flushReports, noteStats } from "../reporting.js";
import { checkRibbons, loadRibbons } from "../ribbons.js";

// Only WorldRoom knows this: a room created with it is a launched party's (host + members from
// the options); any other `create("mars")` is a solo trip for the creator alone.
export const LAUNCH_TOKEN = randomUUID();

type CreateOptions = { launchToken?: unknown; host?: unknown; members?: unknown; mars?: unknown; userId?: unknown; token?: unknown };
type JoinOptions = { userId?: unknown; token?: unknown; username?: unknown; pfp?: unknown; pose?: unknown; avatar?: unknown };

// The identity a client plays as (signed-in user id, or its guest- / dev- id), as sent.
const rawId = (v: unknown): string => (typeof v === "string" ? v.slice(0, 128) : "");
// The id a save is stored under: guests are never saved.
const savedId = (raw: string): string => (raw.startsWith(GUEST_ID_PREFIX) ? "" : raw);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * One Mars trip (client src/mars/net.js): the host's planet with up to PARTY_MAX players on it.
 * WorldRoom creates one when a party launches (launch event `trip` = this room's id); a player
 * launching alone creates their own (`create("mars", { mars, userId })`).
 *
 * The planet: read from Mongo (`planets`, keyed by the host's id and the Mars) when the host is
 * signed in; otherwise, or when there is none yet, the host's client uploads its browser save
 * (`needSeed` -> `planetPart`... `final`). Everyone gets it as `planet` once it is ready. Only
 * the host's client writes it for now (`planetPart`, the changed squares); the room keeps it in
 * memory and writes it to Mongo every MARS_PLANET_SAVE_MS, when the host leaves and on close.
 * Each player's own progress (money, tools, upgrades) is theirs: `player` on join, `savePlayer`.
 * Presence: `pose` / `setAvatar` into the roster, Mars-local metres.
 *
 * Shared squares (planet.ts): once the planet is in, the room owns it. Players send their pour
 * strokes (`pour` { t: tool, s: [x, z, dt, ...] }); the room checks each one (a tool the player
 * owns, the aim within reach of their pose, no more pour time than real time), paints its own
 * masks with the client's brush and relays the kept strokes to the others (`pours` { p, t, s }).
 * A square that reaches DONE_AT is decided here: `squareDone` { k, kind: soil | grass, shares:
 * { sessionId: fraction } } goes to everyone, who finish it the same way (each client pays
 * itself its share for now). `fillArea` { area } finishes an area unpaid. Players landing later
 * get the live masks in `planet`.
 *
 * Money and XP (wallet.ts, rules in economy.js): each player's wallet lives here and only here
 * changes it. `player` { data } on join is the stored one (null: none stored, the client sends
 * its browser copy once, `seedPlayer`). A finished square pays everyone who poured on it their
 * share (`paid` { k, kind, money, xp, team, combo }), with the team bonus for active teammates
 * and the teamwork combo; Fill this area is charged and pays nothing; the Solar farm pays every
 * SOLAR.every s. `buy` { what: tool | tank | money, id?, kind? } at a shop / terminal of this
 * planet (Level gates, prices) answers `buyResult`; `refill` { kind } at the rocket's spout fills
 * a tank; pouring uses the tank up and stops when it is empty. `collectGift` (on landing) pays the
 * Station Reward money waiting from the lobby (`gift` { money }). `me` { money, xp, level, owned,
 * tank, moneyLevel, claimed, soil?, water? } follows every change. `savePlayer` only sets the
 * look (hand, equipped tools, intro seen). Wallets are written every MARS_WALLET_SAVE_MS while
 * they change and when their player goes.
 *
 * Rings, robots, vehicles (step 5): a ring past the first opens once the host builds its stage
 * station (`buy` { what: "station", id }: host only, their Level and money, the ring before fully
 * grown; `station` { id } to everyone; kept with the planet). Robots a player owns (up to their
 * slots) work for them while they are here and not idle: state.robots carries where they are,
 * their strokes go out as `pours` { p: robot key, t: kind, k, r, a, s } and what they grow pays
 * their owner (robots.ts). `ride` { id } gets on an owned vehicle ("" = off): roster `ride`, the
 * pour is wider and spare tanks carry more (wallet.ts capOf). Refills also work at the field spouts
 * of grown areas (MARS_REFILLS).
 */
export class MarsRoom extends Room<{ state: MarsState }> {
  // Tests shorten / widen these.
  static hostGoneSeconds = MARS_HOST_GONE_SECONDS;
  static pourBankSeconds = MARS_POUR_BANK_SECONDS;
  static solarEverySeconds = SOLAR.every;

  state = new MarsState();
  maxClients = PARTY_MAX;

  private hostKey = ""; // the planet owner's identity (rawId)
  private ownerId = ""; // the same as a save id, "" = a guest's planet (never stored)
  private members = new Set<string>(); // identities allowed in
  private planet: Planet | null = null; // null until loaded or seeded
  private seed: PlanetAreas | null = null; // the host's upload in progress
  private seedStations = new Set<string>();
  private source: "server" | "seed" = "seed";
  private persist = false; // the planet may be written to Mongo (its read succeeded)
  private ids = new Map<string, string>(); // sessionId -> identity
  private wallets = new Map<string, Wallet>(); // identity -> its wallet, while it is here
  private walletUsers = new Map<string, string>(); // identity -> save id, once its stored wallet was read
  private seedable = new Set<string>(); // identities with nothing stored: their client may seed one
  private names = new Map<string, string>(); // identity -> display name (stored with the wallet)
  private pourBank = new Map<string, { left: number; at: number }>(); // sessionId -> pour seconds banked
  private brains = new Map<string, RobotBrain>(); // robot key -> its brain (state.robots mirrors it)
  private marks = new Map<string, string[]>(); // identity -> squares they poured soil on lately (Digger Bots work there)
  private closeTimer: Delayed | null = null;
  private closing = false;

  private get planetId() {
    return `${this.ownerId}:${this.marsId}`;
  }
  private get marsId() {
    return `mars-${this.state.mars + 1}`;
  }

  messages = {
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    emote: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyEmote(p, msg);
    },
    // The host's planet: { areas, final? }. While the room waits for a seed the parts build it up
    // and `final` makes it the planet; afterwards each part is the squares that changed.
    planetPart: (client: Client, msg: { areas?: unknown; final?: unknown; stations?: unknown }) => {
      if (client.sessionId !== this.state.host || this.closing) return;
      const part = sanitizeAreas(msg?.areas);
      const stations = Array.isArray(msg?.stations) ? msg.stations.filter((id): id is string => typeof id === "string" && id in STATIONS) : [];
      if (this.planet) {
        for (const id of stations) this.planet.stations.add(id);
        this.planet.merge(part); // the host's copy from offline play, newer than ours
        return;
      }
      mergeAreas((this.seed ??= {}), part);
      for (const id of stations) this.seedStations.add(id);
      if (msg?.final !== true) return;
      this.planet = Planet.fromAreas(this.seed, [...this.seedStations]);
      this.planet.dirty = true; // a browser save moves to the server here
      this.seed = null;
      this.source = "seed";
      this.broadcast("planet", this.planetView());
    },
    // Pour strokes, ~10 messages a second while pouring: { t: tool id, h: hand (soil | water),
    // s: [x, z, dt, (angle,) ...] } (angle for a line brush). The brush is economy.js brushFor: the
    // tool in that hand, or the vehicle ridden's own pour, widened by its upgrades.
    pour: (client: Client, msg: { t?: unknown; h?: unknown; s?: unknown }) => {
      const sid = client.sessionId;
      const p = this.state.players.get(sid);
      const tool = typeof msg?.t === "string" ? msg.t : "";
      const s = Array.isArray(msg?.s) ? msg.s : null;
      const who = this.ids.get(sid)!;
      const w = this.wallets.get(who);
      const def = MARS_TOOLS[tool];
      if (!p || !s || !w || !this.planet || this.closing || !def || !w.owned.has(tool)) return;
      const hand = msg?.h === "water" ? "water" : msg?.h === "soil" ? "soil" : def.kind === "water" ? "water" : "soil";
      if (def.kind !== "both" && def.kind !== hand) return;
      const brush = brushFor(def, hand, w.riding, w.vehicles[w.riding] ?? {});
      const stride = brush.line > 0 ? 4 : 3;
      const tanks: ("soil" | "water")[] = brush.kind === "both" ? ["soil", "water"] : [brush.kind];
      const bank = this.bank(sid);
      const kept: number[] = [];
      const touched = new Set<string>();
      for (let n = 0; n + stride - 1 < s.length && n < MARS_STROKES_MAX * stride; n += stride) {
        const [x, z, dt] = [s[n], s[n + 1], s[n + 2]];
        const angle = stride === 4 ? s[n + 3] : 0;
        if (![x, z, dt, angle].every(Number.isFinite) || dt <= 0 || dt > MARS_STROKE_MAX_DT) continue;
        if (Math.hypot(x - p.x, z - p.z) > brush.reach + MARS_REACH_SLACK || bank.left < dt || tanks.some((k) => w[k] <= 0.0005)) continue;
        bank.left -= dt;
        kept.push(...s.slice(n, n + stride));
        w.active = Date.now();
        const keys = this.planet.pour(who, brush, x, z, dt, angle);
        if (!keys.length) continue;
        for (const key of keys) touched.add(key);
        for (const k of tanks) w[k] = Math.max(0, w[k] - brush.use * dt); // like the client: only strokes that land use it
        w.dirty = true;
        if (brush.kind !== "water") this.mark(who, keys);
      }
      if (kept.length) this.broadcast("pours", { p: sid, t: tool, k: brush.kind, r: brush.radius, a: brush.paint, l: brush.line, g: brush.ignore, s: kept }, { except: client });
      for (const key of touched) this.announce(this.planet.check(key));
    },
    // "Fill this area": charged FILL_FACTOR x what its unfinished squares would pay, then every
    // square of it finishes for everyone, unpaid. Answers `buyResult` { what: "fill" }.
    fillArea: (client: Client, msg: { area?: unknown }) => {
      const id = typeof msg?.area === "string" ? msg.area : "";
      const w = this.walletOf(client.sessionId);
      if (!w || !this.planet || this.closing || !MARS_AREAS[id]) return;
      const parts = this.planet.partsLeft(id);
      if (!parts) return;
      const price = fillPrice(MARS_AREAS[id].pay, parts, moneyMult(w.moneyLevel) * worldBonus(w.blue));
      if (w.money < price) return client.send("buyResult", { ok: false, what: "fill", id, price, reason: "money" });
      w.money -= price;
      w.dirty = true;
      client.send("buyResult", { ok: true, what: "fill", id, price });
      this.sendMe(client.sessionId);
      this.announce(this.planet.fillArea(id));
    },
    // A purchase at one of this planet's shops / terminals (wallet.ts buy).
    buy: (client: Client, msg: unknown) => {
      const w = this.walletOf(client.sessionId);
      if (!w || !this.planet || this.closing) return;
      if ((msg as { what?: unknown })?.what === "station") return this.buildStation(client, w, String((msg as { id?: unknown }).id ?? ""));
      const result = buy(w, msg as object, this.planet.done);
      client.send("buyResult", result);
      if (!result.ok) return;
      this.sendMe(client.sessionId, result.what === "tank");
      if (result.what === "robot" || result.what === "robotUp" || result.what === "slot") this.syncRobots(client.sessionId);
    },
    // Get on an owned vehicle, or off it (id "").
    ride: (client: Client, msg: { id?: unknown }) => {
      const w = this.walletOf(client.sessionId);
      const p = this.state.players.get(client.sessionId);
      const id = typeof msg?.id === "string" ? msg.id : "";
      if (!w || !p || !ride(w, id)) return;
      p.ride = w.riding;
      this.sendMe(client.sessionId, true);
    },
    // At the rocket's soil / water spout: that tank fills up.
    refill: (client: Client, msg: { kind?: unknown }) => {
      const sid = client.sessionId;
      const w = this.walletOf(sid);
      const p = this.state.players.get(sid);
      const kind = msg?.kind === "water" ? "water" : msg?.kind === "soil" ? "soil" : "";
      if (!w || !p || !kind) return;
      if (this.spouts(kind).some((at) => Math.hypot(p.x - at.x, p.z - at.z) <= MARS_REFILL_RANGE)) {
        w[kind] = capOf(w, kind);
        w.dirty = true;
      }
      this.sendMe(sid, true); // full, or the room's count when too far away
    },
    // The client's own choices: equipped tools, the hand, the intro seen. Money and tools never.
    savePlayer: (client: Client, msg: unknown) => {
      const w = this.walletOf(client.sessionId);
      const data = sanitizeMarsPlayer(msg);
      if (!w || !data) return;
      setLook(w, data);
      w.dirty = true;
    },
    // Nothing stored for this player (new, a guest, no database): their browser copy, once.
    seedPlayer: (client: Client, msg: unknown) => {
      const who = this.ids.get(client.sessionId);
      const data = sanitizeMarsPlayer(msg);
      if (!who || !data || !this.seedable.has(who)) return;
      this.seedable.delete(who);
      const w = walletFrom(data);
      w.dirty = true;
      this.wallets.set(who, w);
      const p = this.state.players.get(client.sessionId);
      if (p) p.ride = w.riding;
      this.sendMe(client.sessionId, true);
      this.syncRobots(client.sessionId);
      this.checkOpen(client.sessionId);
    },
    // Sent on landing: the Station Reward money claimed in the lobby goes into the wallet
    // (`gift` { money }, then `me`). Left waiting if this wallet can't be saved.
    collectGift: async (client: Client): Promise<void> => {
      const who = this.ids.get(client.sessionId);
      if (!who || !this.wallets.has(who)) return;
      if (savedId(who) && getPlayers() && !this.walletUsers.has(who)) return;
      const money = await takeGift(who);
      if (!money) return;
      const w = this.wallets.get(who);
      if (!w || this.ids.get(client.sessionId) !== who) return void (await writeAccount(who, {}, { gift: money })); // left meanwhile
      w.money = Math.min(MARS_MONEY_MAX, w.money + money);
      w.dirty = true;
      client.send("gift", { money });
      this.sendMe(client.sessionId);
      await this.saveWallet(who);
    },
    // "Start this Mars over" (host only): the planet is emptied and stored, and the trip ends.
    resetPlanet: async (client: Client) => {
      if (client.sessionId !== this.state.host || this.closing) return;
      this.planet = new Planet();
      this.planet.dirty = true;
      await this.close("reset");
    },
  };

  async onCreate(options: CreateOptions = {}) {
    void this.setPrivate(true); // reached by id only (the launch event, or the creator)
    const party = options.launchToken === LAUNCH_TOKEN;
    this.hostKey = party ? rawId(options.host) : (await resolveIdentity(options)).id;
    const guests = party && Array.isArray(options.members) ? options.members.map(rawId) : [];
    for (const id of [this.hostKey, ...guests]) if (id && this.members.size < PARTY_MAX) this.members.add(id);
    const m = Number.isInteger(options.mars) ? (options.mars as number) : 0;
    this.state.mars = Math.max(0, Math.min(PARTY_MARS - 1, m));
    this.ownerId = savedId(this.hostKey);

    const planets = getPlanets();
    if (this.ownerId && planets) {
      try {
        const doc = await planets.findOne({ _id: this.planetId });
        this.persist = true;
        if (doc) {
          this.planet = Planet.fromAreas(sanitizeAreas(doc.areas), Array.isArray(doc.stations) ? doc.stations : []);
          this.source = "server";
        }
      } catch (err) {
        // Unreadable: play on the host's browser save and never overwrite the stored one.
        console.warn("[MarsRoom] planet load failed", err);
      }
    }
    this.clock.setInterval(() => {
      void this.savePlanet();
    }, MARS_PLANET_SAVE_MS);
    this.clock.setInterval(() => {
      for (const who of this.wallets.keys()) void this.saveWallet(who);
    }, MARS_WALLET_SAVE_MS);
    this.clock.setInterval(() => this.solar(), MarsRoom.solarEverySeconds * 1000);
    this.clock.setInterval(() => this.robotTick(0.1), 100);
    // A Boxity event starting or ending changes the knobs.
    let sent = knobs();
    this.clock.setInterval(() => {
      if (knobs() === sent) return;
      sent = knobs();
      this.broadcast("knobs", sent);
    }, 5000);
  }

  async onAuth(_client: Client, options: JoinOptions) {
    const who = await resolveIdentity(options);
    if (!who.id || !this.members.has(who.id)) throw new ServerError(403, "not in this party");
    return who;
  }

  onJoin(client: Client, options: JoinOptions = {}) {
    const who = client.auth as Identity;
    const id = who.id;
    // The same player again (a reloaded tab): their old session makes way, quietly.
    for (const [sid, other] of this.ids) {
      if (sid === client.sessionId || other !== id) continue;
      this.forget(sid);
      try {
        this.clients.find((c) => c.sessionId === sid)?.leave(CloseCode.CONSENTED);
      } catch {
        // Already gone.
      }
    }
    const p = new MarsPlayer();
    p.username = text(options.username, NAME_MAX);
    p.uid = who.uid;
    const pfp = text(options.pfp, PFP_MAX_LEN + 1);
    p.pfp = pfp.length <= PFP_MAX_LEN && /^https?:\/\//i.test(pfp) ? pfp : "";
    applyPose(p, options.pose);
    applyAvatar(p, options);
    p.host = id === this.hostKey;
    this.state.players.set(client.sessionId, p);
    this.ids.set(client.sessionId, id);
    this.names.set(id, p.username);
    if (p.host) {
      this.state.host = client.sessionId;
      this.state.hostName = p.username || "Player";
      this.cancelClosing();
    }
    client.send("clock", { serverTime: Date.now() });
    client.send("knobs", knobs());
    if (this.planet) client.send("planet", this.planetView());
    else if (p.host) client.send("needSeed", {});
    void this.loadPlayer(client, id, p).then(() => loadRibbons(id, this.wallets.get(id)));
  }

  // `player` { data }: the stored wallet, or null (new, guest, no database: the client seeds it
  // from its browser copy, `seedPlayer`). A failed read answers { data: null, error: true }: the
  // client may seed, but nothing is ever written over the stored one. A player rejoining keeps the
  // wallet the room already has.
  private async loadPlayer(client: Client, id: string, p: MarsPlayer) {
    let w = this.wallets.get(id);
    if (w) {
      client.send("player", { data: walletDoc(w) });
      p.level = levelFor(w.xp);
      p.ride = w.riding;
      this.syncRobots(client.sessionId);
      return;
    }
    const userId = savedId(id);
    const players = getPlayers();
    let data = null;
    let error = false;
    if (userId && players) {
      try {
        const doc = await players.findOne({ _id: userId });
        data = doc?.mars ? sanitizeMarsPlayer(doc.mars) : null;
      } catch (err) {
        console.warn("[MarsRoom] player load failed", err);
        error = true;
      }
    }
    if (this.state.players.get(client.sessionId) !== p) return; // left meanwhile
    w = this.wallets.get(id) ?? walletFrom(data);
    this.wallets.set(id, w);
    if (userId && players && !error) this.walletUsers.set(id, userId);
    if (!data) this.seedable.add(id);
    p.level = levelFor(w.xp);
    p.ride = w.riding;
    client.send("player", { data: data ? walletDoc(w) : null, ...(error && { error: true }) });
    this.syncRobots(client.sessionId);
    if (data) this.checkOpen(client.sessionId);
  }

  // Mars 2 and 3 are the host's New World: closed until their Mars 1 is Blue Mars.
  private checkOpen(sid: string) {
    const w = this.walletOf(sid);
    if (sid === this.state.host && w && !marsOpen(this.marsId, w.blue)) void this.close("locked");
  }

  // --- Rings, robots -------------------------------------------------------------------------
  // The host builds a stage station: the ring it opens is open for everyone from now on.
  private buildStation(client: Client, w: Wallet, id: string) {
    const rule = STATIONS[id as keyof typeof STATIONS];
    const answer = (r: object) => client.send("buyResult", { what: "station", id, ...r });
    if (!rule || !this.planet) return answer({ ok: false, reason: "bad" });
    if (client.sessionId !== this.state.host) return answer({ ok: false, reason: "host" });
    if (this.planet.stations.has(id)) return answer({ ok: false, reason: "owned" });
    if (!this.planet.ringDone(rule.after)) return answer({ ok: false, reason: "ring" });
    if (levelFor(w.xp) < rule.level) return answer({ ok: false, level: rule.level, reason: "level" });
    if (w.money < rule.price) return answer({ ok: false, price: rule.price, reason: "money" });
    w.money -= rule.price;
    w.dirty = true;
    this.planet.stations.add(id);
    this.planet.dirty = true;
    // The Ignition: this is the host's Blue Mars (the New World, a pay bonus for good).
    if ("final" in rule && rule.final && !w.blue.includes(this.marsId)) w.blue.push(this.marsId);
    answer({ ok: true, price: rule.price });
    this.sendMe(client.sessionId);
    this.broadcast("station", { id });
    void this.savePlanet();
  }

  // Where a tank of `kind` refills: the rocket's spout and the grown field spouts.
  private spouts(kind: "soil" | "water"): Spot[] {
    const out: Spot[] = [MARS_DISPENSERS[kind]];
    for (const r of MARS_REFILLS) if (r.kind === kind && this.planet?.done.has(r.area)) out.push(r);
    return out;
  }

  // A player's robots at work: their owned robots, as many as they have slots, by the player.
  private syncRobots(sid: string) {
    const w = this.walletOf(sid);
    const p = this.state.players.get(sid);
    const who = this.ids.get(sid);
    const want = w && p && who ? w.robots.slice(0, w.slots) : [];
    const keep = new Set<string>();
    want.forEach((owned, n) => {
      const count = ROBOTS[owned.kind as keyof typeof ROBOTS] && "count" in ROBOTS[owned.kind as keyof typeof ROBOTS] ? (ROBOTS[owned.kind as keyof typeof ROBOTS] as { count: number }).count : 1;
      for (let k = 0; k < count; k++) {
        const key = `${sid}:${n}:${k}`;
        keep.add(key);
        const old = this.brains.get(key);
        const a = n + k * 2.1;
        const at = old && old.kind === owned.kind ? old : { x: p!.x + 1.5 * Math.cos(a), z: p!.z + 1.5 * Math.sin(a) };
        const brain = newBrain(key, sid, who!, owned.kind, owned, at);
        if (!brain) continue;
        if (old && old.kind === owned.kind) Object.assign(brain, { tank: Math.min(old.tank, brain.stats.tank), yaw: old.yaw, target: old.target });
        this.brains.set(key, brain);
        let r = this.state.robots.get(key);
        if (!r) this.state.robots.set(key, (r = new MarsRobot()));
        r.owner = sid;
        r.kind = owned.kind;
        r.x = brain.x;
        r.z = brain.z;
      }
    });
    for (const key of [...this.brains.keys()]) if (key.startsWith(`${sid}:`) && !keep.has(key)) this.dropRobot(key);
  }
  // Squares `who` just poured soil on (the last few): where their Digger Bots dig.
  private mark(who: string, keys: string[]) {
    const list = this.marks.get(who) ?? [];
    for (const key of keys) {
      const at = list.indexOf(key);
      if (at >= 0) list.splice(at, 1);
      list.push(key);
    }
    this.marks.set(who, list.slice(-8));
  }
  private dropRobot(key: string) {
    this.brains.delete(key);
    this.state.robots.delete(key);
  }
  // Every robot takes a step; their strokes go out like players' and pay their owners.
  private robotTick(dt: number) {
    if (!this.planet || this.closing || !this.brains.size) return;
    const now = Date.now();
    const touched = new Set<string>();
    for (const brain of this.brains.values()) {
      const p = this.state.players.get(brain.owner);
      const w = this.wallets.get(brain.who);
      if (!p || !w) continue;
      const active = now - w.active <= TEAM.idleSeconds * 1000;
      const k = brain.stats.kind;
      const spouts = k === "both" ? [...this.spouts("soil"), ...this.spouts("water")] : this.spouts(k as "soil" | "water");
      const { stroke, keys } = stepRobot(brain, dt, this.planet, p, active, spouts, new Set(this.marks.get(brain.who) ?? []));
      const r = this.state.robots.get(brain.key);
      if (r) Object.assign(r, { x: brain.x, z: brain.z, yaw: brain.yaw, pouring: brain.pouring });
      for (const key of keys) touched.add(key);
      if (stroke) this.broadcast("pours", { p: brain.key, t: brain.kind, k, r: brain.stats.radius, a: brain.stats.paint, l: 0, g: brain.stats.ignore, s: stroke });
    }
    for (const key of touched) this.announce(this.planet.check(key));
  }

  private walletOf(sid: string): Wallet | undefined {
    const who = this.ids.get(sid);
    return who ? this.wallets.get(who) : undefined;
  }
  private sendMe(sid: string, tanks = false) {
    const w = this.walletOf(sid);
    const c = this.clients.find((x) => x.sessionId === sid);
    if (!w || !c) return;
    const p = this.state.players.get(sid);
    if (p) p.level = levelFor(w.xp);
    c.send("me", walletView(w, tanks));
  }
  // Teammates who count for `sid`'s team bonus: the others who poured in the last
  // TEAM.idleSeconds; none while `sid` itself is idle.
  private matesOf(sid: string, now: number): number {
    const idle = TEAM.idleSeconds * 1000;
    const w = this.walletOf(sid);
    if (!w || now - w.active > idle) return 0;
    let n = 0;
    for (const other of this.ids.keys()) {
      const o = other === sid ? null : this.walletOf(other);
      if (o && now - o.active <= idle) n++;
    }
    return n;
  }
  // The Solar farm, once this planet grew it: money to everyone here.
  private solar() {
    if (!this.planet?.done.has(MARS_TERMINALS.solar) || this.closing) return;
    for (const sid of this.ids.keys()) {
      const w = this.walletOf(sid);
      if (!w) continue;
      const money = reward(Math.round(SOLAR.amount * moneyMult(w.moneyLevel) * worldBonus(w.blue)));
      w.money += money;
      w.dirty = true;
      this.clients.find((c) => c.sessionId === sid)?.send("paid", { kind: "solar", money, xp: 0 });
      this.sendMe(sid);
    }
  }
  private async saveWallet(who: string) {
    const userId = this.walletUsers.get(who);
    const w = this.wallets.get(who);
    const players = getPlayers();
    if (w) noteXp(who, w.xp); // an unsaved player's rewards still follow their Level
    if (w?.dirty) {
      noteStats(who, { xp: w.xp, money: w.money, blue_mars: w.blue.length, tools: w.owned.size });
      void checkRibbons(who, w);
    }
    if (!userId || !w?.dirty || !players) return;
    w.dirty = false;
    const name = this.names.get(who) || "Player";
    try {
      await players.updateOne(
        { _id: userId },
        { $set: { mars: walletDoc(w), username: name, updatedAt: new Date() }, $setOnInsert: { version: 1 } },
        { upsert: true },
      );
    } catch (err) {
      w.dirty = true;
      console.warn("[MarsRoom] wallet save failed", err);
    }
  }

  async onLeave(client: Client, code?: number) {
    if (code === CloseCode.CONSENTED || this.closing) return this.gone(client.sessionId);
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      this.gone(client.sessionId);
    }
  }

  async onDispose() {
    this.closeTimer?.clear();
    await Promise.all([this.savePlanet(), ...[...this.wallets.keys()].map((who) => this.saveWallet(who))]);
    await flushReports();
  }

  private planetView() {
    return { areas: this.planet?.toAreas() ?? {}, stations: [...(this.planet?.stations ?? [])], hostName: this.state.hostName, source: this.source };
  }

  // Pour time a session has: real time passed since its last stroke, at most MARS_POUR_BANK_SECONDS.
  private bank(sid: string) {
    const now = Date.now();
    let b = this.pourBank.get(sid);
    const cap = MarsRoom.pourBankSeconds;
    if (!b) this.pourBank.set(sid, (b = { left: cap, at: now }));
    b.left = Math.min(cap, b.left + (now - b.at) / 1000);
    b.at = now;
    return b;
  }
  // Squares finished: everyone hears it (with each player here's share, by session), and each
  // player here who poured on it is paid (economy.js payout; the combo pays the soil side too).
  private announce(done: SquareDone[]) {
    const now = Date.now();
    for (const e of done) {
      const pay = MARS_AREAS[e.area]?.pay ?? 0;
      const shares: Record<string, number> = {};
      for (const [sid, who] of this.ids) {
        const share = e.shares.get(who) ?? 0;
        if (share) shares[sid] = share;
        const w = this.wallets.get(who);
        if (!w) continue;
        const mates = this.matesOf(sid, now);
        const mult = moneyMult(w.moneyLevel) * worldBonus(w.blue);
        const combo = e.kind === "grass" && !!e.combo;
        let money = 0;
        let xp = 0;
        if (share > 0) ({ money, xp } = payout({ pay, share, mult, mates, combo, units: groundOf(MARS_AREAS[e.area]?.ground ?? "sand").units }));
        const soilShare = combo ? e.soilShares?.get(who) ?? 0 : 0;
        if (soilShare > 0) money += comboExtra({ pay, share: soilShare, mult, mates });
        if (!money && !xp) continue;
        money = reward(money);
        xp *= knob("xpMultiplier");
        w.money += money;
        w.xp += xp;
        w.dirty = true;
        const team = Math.min(TEAM.bonusMax, TEAM.bonusPerMate * mates);
        this.clients.find((c) => c.sessionId === sid)?.send("paid", { k: e.key, kind: e.kind, money, xp, team, combo: combo && (share > 0 || soilShare > 0) });
        this.sendMe(sid);
      }
      this.broadcast("squareDone", { k: e.key, kind: e.kind, shares });
    }
  }

  private forget(sessionId: string) {
    for (const key of [...this.brains.keys()]) if (key.startsWith(`${sessionId}:`)) this.dropRobot(key);
    this.state.players.delete(sessionId);
    this.ids.delete(sessionId);
    this.pourBank.delete(sessionId);
  }

  // A player has really gone. The host going starts the countdown: the planet saves now, and the
  // others get MarsRoom.hostGoneSeconds (state.closingAt) before the room closes.
  private gone(sessionId: string) {
    const wasHost = this.state.host === sessionId;
    const who = this.ids.get(sessionId);
    this.forget(sessionId);
    // Their wallet is stored and let go (unless the same player is still here on another session).
    if (who && ![...this.ids.values()].includes(who)) {
      void this.saveWallet(who).finally(() => {
        if ([...this.ids.values()].includes(who)) return;
        this.wallets.delete(who);
        this.walletUsers.delete(who);
        this.seedable.delete(who);
        this.names.delete(who);
      });
    }
    if (!wasHost) return;
    this.state.host = "";
    void this.savePlanet();
    if (this.closing || this.state.players.size === 0) return;
    this.state.closingAt = Date.now() + MarsRoom.hostGoneSeconds * 1000;
    this.closeTimer = this.clock.setTimeout(() => {
      void this.close("host");
    }, MarsRoom.hostGoneSeconds * 1000);
  }

  private cancelClosing() {
    this.closeTimer?.clear();
    this.closeTimer = null;
    this.state.closingAt = 0;
  }

  // Ends the trip: the planet is stored, everyone gets `closing` { reason: host | reset }.
  private async close(reason: "host" | "reset" | "locked") {
    if (this.closing) return;
    this.closing = true;
    this.cancelClosing();
    await this.savePlanet();
    this.broadcast("closing", { reason });
    await this.disconnect();
  }

  private async savePlanet() {
    const planets = getPlanets();
    if (!this.persist || !this.planet?.dirty || !planets) return;
    const planet = this.planet;
    planet.dirty = false;
    try {
      await planets.updateOne(
        { _id: this.planetId },
        { $set: { owner: this.ownerId, mars: this.marsId, areas: planet.toAreas(), stations: [...planet.stations], updatedAt: new Date() }, $setOnInsert: { version: 1 } },
        { upsert: true },
      );
    } catch (err) {
      planet.dirty = true;
      console.warn("[MarsRoom] planet save failed", err);
    }
  }
}
