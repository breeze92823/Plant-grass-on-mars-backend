import { Room, Client, CloseCode, matchMaker } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import {
  DAILY_SHARES, LEADERBOARD_EVERY_MS, NAME_MAX, PARTY_TICK_MS, PFP_MAX_LEN, PLAYTIME_EVERY_MS, RECONNECT_SECONDS, ROOM_MAX_CLIENTS, SPIN_CAP,
} from "../constants.js";
import { isStored, locked, readAccount, writeAccount } from "../accounts.js";
import { accrue, rollWedge, spinStateFrom } from "../spin.js";
import { claimDaily, dailyFields, dailyView, readDaily, rollDaily } from "../daily.js";
import { dailyMoney, rewardMoney, wheelMoney } from "../rewards.js";
import { gameSlug, request } from "../boxity.js";
import { resolveIdentity, isVerified, type Identity } from "../identity.js";
import { reward } from "../events.js";
import { noteStats } from "../reporting.js";
import { applyAvatar, applyEmote, applyPose } from "../presence.js";
import { ranksOf, topBoards } from "../leaderboard.js";
import { Parties, type PartyEvent, type Refusal } from "../party.js";
import { LAUNCH_TOKEN } from "./MarsRoom.js";

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

function sanitizePfp(raw: unknown): string {
  return typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "";
}

/**
 * The lobby (the Greenhouse Station), which every client joins via
 * `client.joinOrCreate("world", { userId, username })` and stays in while it is on Mars: the
 * roster, the launch-pad parties, Station Rewards (daily reward + spin wheel, server-authoritative,
 * paid into the wallet by MarsRoom on the next landing) and the leaderboards. Full rooms spill into
 * a fresh one automatically (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> the identity the client plays as, as sent (guest- / dev- ids included). NOT part
  // of WorldState. A launched party's Mars room lets these in (MarsRoom.ts).
  private ids = new Map<string, string>();
  // saved identity -> epoch ms its playtime was last counted (one clock per player, however many tabs).
  private playing = new Map<string, number>();

  // The lobby's launch-pad parties (party.ts), synced as state.pads. Each change is broadcast as
  // `party` { type, pad, ..., serverTime } once the patch carrying it has gone out, so a client
  // handles the event with the new pads already in its state.
  parties = new Parties(
    this.state.pads,
    (e: PartyEvent) => (e.type === "launch" ? void this.launch(e) : this.broadcast("party", { ...e, serverTime: Date.now() }, { afterNextPatch: true })),
    (id: string) => this.state.players.get(id)?.username || "Player",
    () => this.state.players.size <= 1,
  );

  // A party lifts off: its Mars room (MarsRoom.ts, the leader's planet) is made first, and the
  // launch event carries its id as `trip` ("" when it could not be made: the clients go alone).
  private async launch(e: Extract<PartyEvent, { type: "launch" }>) {
    let trip = "";
    const host = this.ids.get(e.members[0]?.id ?? "");
    if (host) {
      try {
        const members = e.members.map((m) => this.ids.get(m.id)).filter(Boolean);
        trip = (await matchMaker.createRoom("mars", { launchToken: LAUNCH_TOKEN, host, members, mars: e.mars })).roomId;
      } catch (err) {
        console.warn("[WorldRoom] could not make the Mars room", err);
      }
    }
    this.broadcast("party", { ...e, trip, serverTime: Date.now() }, { afterNextPatch: true });
  }

  // Runs a party request; a refusal goes back to the sender as `partyRefused` { action, pad, reason }.
  private party(client: Client, action: string, pad: unknown, run: () => Refusal | null) {
    if (!this.state.players.has(client.sessionId)) return;
    const reason = run();
    if (reason) client.send("partyRefused", { action, pad: Number.isInteger(pad) ? pad : -1, reason, serverTime: Date.now() });
  }

  messages = {
    // Presence (presence.ts): the sender's pose ~10x/s and its Bloxity look, relayed through the
    // roster so everyone draws them on the station.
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
    // A rewarded ad was watched for one more spin: { rewardToken }. Only a token Boxity confirms
    // counts. Answers `adResult` { ok }, then `rewards`.
    adSpin: async (client: Client, msg: { rewardToken?: unknown }) => {
      const id = this.ids.get(client.sessionId);
      const token = typeof msg?.rewardToken === "string" ? msg.rewardToken.slice(0, 2048) : "";
      if (!id || !token) return;
      const v = await request("/v1/ads/reward/verify", { body: { gameSlug: gameSlug(), rewardToken: token } });
      const uid = this.state.players.get(client.sessionId)?.uid;
      let ok = v?.valid === true && (!v.userId || v.userId === uid);
      if (ok) {
        ok = await locked(id, async () => {
          const s = spinStateFrom(await readAccount(id), Date.now());
          return writeAccount(id, { spins: s.spins + 1, spinAt: s.nextAt });
        }).catch(() => false);
      }
      this.reply(client, "adResult", { ok });
      await this.sendRewards(client);
    },
    // Lobby parties (party.ts): step on a free pad (`partyReserve` { pad }), pick its Mars
    // (`partyConfirm` { mars, now }: now = launch at once), stop waiting for guests (`partyLaunchNow`),
    // step on someone's open pad (`partyJoin` { pad }), walk off /
    // close it (`partyLeave`), send a guest away (`partyKick` { id }), close Pick a Mars
    // (`partyCancel`). Refusals answer `partyRefused`.
    partyReserve: (client: Client, msg: { pad?: unknown }) =>
      this.party(client, "reserve", msg?.pad, () => this.parties.reserve(client.sessionId, msg?.pad, Date.now())),
    partyConfirm: (client: Client, msg: { mars?: unknown; now?: unknown }) =>
      this.party(client, "confirm", -1, () => this.parties.confirm(client.sessionId, msg?.mars, Date.now(), msg?.now === true)),
    partyLaunchNow: (client: Client) => this.party(client, "launchNow", -1, () => this.parties.launchNow(client.sessionId, Date.now())),
    partyJoin: (client: Client, msg: { pad?: unknown }) =>
      this.party(client, "join", msg?.pad, () => this.parties.join(client.sessionId, msg?.pad, Date.now())),
    partyLeave: (client: Client) => this.party(client, "leave", -1, () => this.parties.leave(client.sessionId, Date.now())),
    partyKick: (client: Client, msg: { id?: unknown }) =>
      this.party(client, "kick", -1, () => this.parties.kick(client.sessionId, msg?.id, Date.now())),
    partyCancel: (client: Client) => this.party(client, "cancel", -1, () => this.parties.cancel(client.sessionId, Date.now())),
    // Station Rewards and the leaderboards: the client asks on joining and on opening the panel.
    // Answers `rewards` and `leaderboard`.
    rewards: (client: Client) => this.sendAll(client),
    // Claims Daily Reward day `day` (0-based). Answers `dailyResult` { ok, day, money | reason },
    // then `rewards`.
    claimDaily: async (client: Client, msg: { day?: unknown }) => {
      const id = this.ids.get(client.sessionId);
      const day = msg?.day;
      if (!id) return;
      const result = await locked(id, async () => {
        const doc = await readAccount(id);
        const s = readDaily(doc);
        const rolled = rollDaily(s); // midnight may have passed while online
        if (!claimDaily(s, day)) {
          if (rolled) await writeAccount(id, dailyFields(s));
          return { ok: false, day, reason: "locked" };
        }
        const money = reward(rewardMoney(DAILY_SHARES[day as number], doc?.mars?.xp ?? 0));
        const stored = await writeAccount(id, dailyFields(s), { gift: money });
        return stored ? { ok: true, day, money } : { ok: false, day, reason: "save" };
      }).catch((err) => {
        console.warn("[WorldRoom] claimDaily failed", err);
        return { ok: false, day, reason: "save" };
      });
      this.reply(client, "dailyResult", result);
      await this.sendRewards(client);
    },
    // Spin wheel: uses one spin and rolls the prize here, so the client can't choose it. Answers
    // `spinResult` { ok, id (SPIN_WEDGES id), money | reason }, then `rewards`.
    spin: async (client: Client) => {
      const id = this.ids.get(client.sessionId);
      if (!id) return;
      const result = await locked(id, async () => {
        const doc = await readAccount(id);
        const now = Date.now();
        const s = spinStateFrom(doc, now);
        if (s.spins < 1) return { ok: false, reason: "none" };
        s.spins--;
        accrue(s, now); // dropping below the cap starts the free-spin clock
        const wedge = rollWedge();
        const money = reward(rewardMoney(wedge.share, doc?.mars?.xp ?? 0));
        const stored = await writeAccount(id, { spins: s.spins, spinAt: s.nextAt }, { gift: money });
        return stored ? { ok: true, id: wedge.id, money } : { ok: false, reason: "save" };
      }).catch((err) => {
        console.warn("[WorldRoom] spin failed", err);
        return { ok: false, reason: "save" };
      });
      this.reply(client, "spinResult", result);
      await this.sendRewards(client);
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session).
    identify: async (client: Client, msg: { username?: string; userId?: string; token?: string; pfp?: string }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (typeof msg?.username === "string") p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId !== "string") return;
      const who = await resolveIdentity(msg);
      if (this.state.players.get(client.sessionId) !== p) return; // left meanwhile
      p.uid = who.uid;
      if (this.setIdentity(client.sessionId, who.id)) await this.sendAll(client);
    },
  };

  onCreate() {
    this.clock.setInterval(() => this.parties.tick(Date.now()), PARTY_TICK_MS);
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
    this.clock.setInterval(() => {
      for (const id of this.playing.keys()) void this.countPlaytime(id);
    }, PLAYTIME_EVERY_MS);
  }

  // Who they are comes from their Boxity token (identity.ts), not from what they claim.
  onAuth(_client: Client, options: { userId?: unknown; token?: unknown }) {
    return resolveIdentity(options);
  }

  onJoin(client: Client, options?: { username?: string; userId?: string; pfp?: string; pose?: unknown; avatar?: string }) {
    const who = client.auth as Identity;
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyAvatar(p, options);
    this.state.players.set(client.sessionId, p);
    p.uid = who.uid;
    this.setIdentity(client.sessionId, who.id);
    // The party timers are server epoch ms (PartyPad.endsAt): the client keeps the offset.
    client.send("clock", { serverTime: Date.now() });
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything
  // else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    if (code === CloseCode.CONSENTED) return this.forgetSession(client.sessionId);
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      this.forgetSession(client.sessionId);
    }
  }

  async onDispose() {
    await Promise.all([...this.playing.keys()].map((id) => this.countPlaytime(id)));
  }

  // Sets who this session plays as. True when it changed. Guest ids are kept (their rewards live in
  // memory) but never stored. A forged id can only touch that id's own rewards.
  private setIdentity(sessionId: string, raw: string): boolean {
    const id = raw.slice(0, 128);
    if (id === (this.ids.get(sessionId) ?? "")) return false;
    this.dropIdentity(sessionId);
    if (!id) return true;
    this.ids.set(sessionId, id);
    if (isStored(id) && !this.playing.has(id)) this.playing.set(id, Date.now());
    return true;
  }

  // The session stops playing as its identity; the last one out counts the player's time.
  private dropIdentity(sessionId: string) {
    const id = this.ids.get(sessionId);
    if (!id) return;
    const name = this.state.players.get(sessionId)?.username;
    this.ids.delete(sessionId);
    if ([...this.ids.values()].includes(id)) return;
    void this.countPlaytime(id, name);
    this.playing.delete(id);
  }

  // Adds the time since it was last counted to a saved player's playtime (server clock).
  private countPlaytime(id: string, name?: string): Promise<unknown> {
    const from = this.playing.get(id);
    if (from === undefined || !isStored(id)) return Promise.resolve();
    const now = Date.now();
    const seconds = Math.round((now - from) / 1000);
    this.playing.set(id, now);
    const session = [...this.ids].find(([, other]) => other === id)?.[0];
    const username = name ?? this.state.players.get(session ?? "")?.username;
    const stored = writeAccount(id, { lastSeen: now, ...(username && { username }) }, { playtime: seconds });
    if (!isVerified(id)) return stored;
    return stored.then(async () => noteStats(id, { minutes: Math.floor(((await readAccount(id))?.playtime ?? 0) / 60) })).catch(() => {});
  }

  // Drops a session's per-connection bookkeeping.
  private forgetSession(sessionId: string) {
    this.parties.leave(sessionId, Date.now()); // a gone leader takes their party down
    this.dropIdentity(sessionId);
    this.state.players.delete(sessionId);
  }

  private reply(client: Client, type: string, message: unknown) {
    if (!this.state.players.has(client.sessionId)) return;
    client.send(type, message);
  }

  private async sendAll(client: Client) {
    await Promise.all([this.sendRewards(client), this.sendLeaderboard(client)]);
  }

  // `rewards` { serverTime, gift, daily: { unlocked, claimed, nextAt, money[] }, spins: { left, cap,
  // nextAt, wedges: [{ id, money, chance }] } }, or { error: true } when the record can't be read. Today's
  // Daily Reward day unlocks here (server clock).
  private async sendRewards(client: Client) {
    const id = this.ids.get(client.sessionId);
    if (!id) return;
    const view = await locked(id, async () => {
      const doc = await readAccount(id);
      const now = Date.now();
      const daily = readDaily(doc);
      const spin = spinStateFrom(doc, now);
      const fresh = {
        ...(rollDaily(daily) && dailyFields(daily)),
        ...(!Number.isFinite(doc?.spins) && { spins: spin.spins, spinAt: spin.nextAt }), // start their free-spin clock
      };
      if (Object.keys(fresh).length) await writeAccount(id, fresh);
      const xp = doc?.mars?.xp ?? 0;
      const { unlocked, claimed, nextAt } = dailyView(daily, now);
      return {
        serverTime: now,
        gift: doc?.gift ?? 0,
        daily: { unlocked, claimed, nextAt, money: dailyMoney(xp).map(reward) },
        spins: { left: spin.spins, cap: SPIN_CAP, nextAt: spin.nextAt, wedges: wheelMoney(xp).map((w) => ({ ...w, money: reward(w.money) })) },
      };
    }).catch((err) => {
      console.warn("[WorldRoom] rewards read failed", err);
      return { error: true };
    });
    if (this.ids.get(client.sessionId) === id) this.reply(client, "rewards", view);
  }

  // `leaderboard` { boards: { level|money|playtime: [{ name, value }] }, ranks: { stat: n | null } }.
  private async sendLeaderboard(client: Client) {
    const id = this.ids.get(client.sessionId) ?? "";
    const [boards, ranks] = await Promise.all([topBoards(), ranksOf(isStored(id) ? id : "")]);
    this.reply(client, "leaderboard", { boards, ranks });
  }
}
