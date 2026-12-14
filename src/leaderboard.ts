import { LEADERBOARD_EVERY_MS, LEADERBOARD_SIZE, LEADERBOARD_STATS, type LeaderboardStat } from "./constants.js";
import { getPlayers, type PlayerDoc } from "./db.js";
import { levelFor } from "./economy.js";

// The station's leaderboards (client ui/rewards.js): the top LEADERBOARD_SIZE saved players by
// Level, money and playtime. The top lists are one shared cache per process (every room reads it),
// refreshed at most every LEADERBOARD_EVERY_MS; each player's own rank is counted per refresh.
// Guests are never saved, so they never appear (their rank is null).

// The doc field each board ranks by (Level ranks by XP and shows the Level).
export const LEADERBOARD_FIELDS: Record<LeaderboardStat, string> = { level: "mars.xp", money: "mars.money", playtime: "playtime" };

export interface LeaderRow {
  name: string;
  value: number;
}
export type Boards = Record<LeaderboardStat, LeaderRow[]>;
export type Ranks = Record<LeaderboardStat, number | null>;

const empty = (): Boards => Object.fromEntries(LEADERBOARD_STATS.map((s): [string, LeaderRow[]] => [s, []])) as unknown as Boards;
const read = (doc: PlayerDoc, field: string): number => Number(field.split(".").reduce((o: any, k) => o?.[k], doc)) || 0;
const shown = (stat: LeaderboardStat, value: number) => (stat === "level" ? levelFor(value) : Math.floor(value));

let cache: { at: number; boards: Boards } = { at: -Infinity, boards: empty() };
let inflight: Promise<Boards> | null = null;

// Top lists, from the cache while fresh. Never throws: no database / a failed read keeps the last lists.
export function topBoards(now = Date.now()): Promise<Boards> {
  if (now - cache.at < LEADERBOARD_EVERY_MS) return Promise.resolve(cache.boards);
  return (inflight ??= readBoards()
    .then((boards) => {
      cache = { at: Date.now(), boards };
      return boards;
    })
    .catch((err) => {
      console.warn("[leaderboard] read failed", err);
      cache.at = Date.now(); // don't hammer a failing database
      return cache.boards;
    })
    .finally(() => (inflight = null)));
}

async function readBoards(): Promise<Boards> {
  const players = getPlayers();
  if (!players) return empty();
  const boards = empty();
  await Promise.all(
    LEADERBOARD_STATS.map(async (stat) => {
      const field = LEADERBOARD_FIELDS[stat];
      const docs = await players
        .find({ [field]: { $gt: 0 } }, { projection: { username: 1, [field]: 1 } })
        .sort({ [field]: -1 })
        .limit(LEADERBOARD_SIZE)
        .toArray();
      boards[stat] = docs.map((d) => ({ name: d.username || "Player", value: shown(stat, read(d, field)) }));
    }),
  );
  return boards;
}

// A saved player's place on each board (1 = top), null when it has no score there or can't be read.
export async function ranksOf(userId: string): Promise<Ranks> {
  const ranks = Object.fromEntries(LEADERBOARD_STATS.map((s): [string, null] => [s, null])) as unknown as Ranks;
  const players = getPlayers();
  if (!userId || !players) return ranks;
  try {
    const doc = await players.findOne({ _id: userId });
    if (!doc) return ranks;
    await Promise.all(
      LEADERBOARD_STATS.map(async (stat) => {
        const field = LEADERBOARD_FIELDS[stat];
        const v = read(doc, field);
        if (!(v > 0)) return;
        ranks[stat] = (await players.countDocuments({ [field]: { $gt: v } })) + 1;
      }),
    );
  } catch (err) {
    console.warn("[leaderboard] rank read failed", err);
  }
  return ranks;
}

// Test-only: forget the cached lists.
export function __resetLeaderboardForTest(): void {
  cache = { at: -Infinity, boards: empty() };
  inflight = null;
}
