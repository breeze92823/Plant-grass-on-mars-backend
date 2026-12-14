import { MongoClient, type Collection } from "mongodb";

// The fields the leaderboards sort and count by (leaderboard.ts LEADERBOARD_FIELDS).
const INDEXED = ["mars.xp", "mars.money", "playtime"];

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// One saved player. The lobby's fields are written by the server only (accounts.ts); `mars` by
// MarsRoom only.
export interface PlayerDoc {
  _id: string; // Bloxity user id (guests are never saved)
  username?: string; // display name as of the last write
  playtime?: number; // s connected to the station (counted by the server)
  lastSeen?: number; // epoch ms of the last activity
  gift?: number; // Station Reward money waiting for the next landing
  carried?: boolean; // a guest save already copied into an account (identity.ts)
  // Spin wheel (spin.ts).
  spins?: number; // spins ready to use
  spinAt?: number; // epoch ms the next free spin arrives
  // Daily Reward (daily.ts).
  dailyDay?: number; // days unlocked this cycle
  dailyLast?: number; // UTC day index of the last unlock
  dailyClaimed?: number[]; // claimed day indexes this cycle
  // The personal progress that travels with the player from planet to planet (marsSave.ts).
  mars?: MarsPlayer;
  version: number;
  updatedAt: Date;
}

// Personal Mars progress (client mars/state.js; sanitized by marsSave.ts).
export interface MarsPlayer {
  money: number;
  xp?: number; // Level comes from it (economy.js levelFor)
  owned: string[]; // tool ids (client MARS.tools)
  equip: { soil: string; water: string }; // the tool in each hand slot (an owned one)
  hand: "soil" | "water";
  soil: number; // kg in the soil tank
  water: number; // L in the water tank
  tank: { soil: number; water: number }; // tank upgrade levels (MARS.tanks.sizes index)
  moneyLevel: number; // money upgrade level (MARS.money.mult index)
  claimed: boolean; // the Upgrade station's free tank claim
  seenIntro: boolean;
  robots?: OwnedRobot[]; // economy.js ROBOTS, with their upgrade levels
  slots?: number; // robot slots (robots at work at once), at least 1
  vehicles?: Record<string, Upgrades>; // owned economy.js VEHICLES id -> upgrade levels
  riding?: string; // the vehicle ridden, "" = on foot
  blue?: string[]; // their Mars that reached Blue Mars (economy.js NEW_WORLD)
}
export type Upgrades = { speed: number; tank: number; [line: string]: number };
export type OwnedRobot = { kind: string; speed: number; tank: number; radius: number };

// One square of a planet: the packed soil + water mask while it is in progress ("" = empty; done
// squares carry none) and whether its soil / grass has been paid out.
export interface PlanetSquare {
  m?: string;
  s: 0 | 1;
  g: 0 | 1;
}
// Areas by id (client MARS.areas): done, or the squares poured so far ("i,j" -> square).
export type PlanetAreas = Record<string, { done?: boolean; squares?: Record<string, PlanetSquare> }>;

// One player's Mars (the "planets" collection): shared by everyone who lands on it with the owner.
export interface PlanetDoc {
  _id: string; // `${owner}:${mars}`
  owner: string; // the owner's user id
  mars: string; // the client MARS_LIST id ("mars-1")
  areas: PlanetAreas;
  stations?: string[]; // stage stations built (economy.js STATIONS ids)
  version: number;
  updatedAt: Date;
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;
let planets: Collection<PlanetDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    planets = client.db().collection<PlanetDoc>("planets");
    console.log("[db] connected to MongoDB");
    for (const field of INDEXED) {
      players.createIndex({ [field]: -1 }).catch((err) => console.warn(`[db] index on ${field} failed`, err));
    }
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
    planets = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// The Mars planets (MarsRoom.ts); null like getPlayers().
export function getPlanets(): Collection<PlanetDoc> | null {
  return planets;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
export function __setPlanetsForTest(fake: Collection<PlanetDoc> | null): void {
  planets = fake;
}
