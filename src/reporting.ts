import { gameId, hosted, report } from "./boxity.js";
import { isVerified } from "./identity.js";
import { levelFor } from "./economy.js";

// Profile stats and leaderboards (docs.bloxity.io), sent from state this server owns, never from a
// client packet. Rooms note what changed; every REPORT_EVERY_MS the changed players go out.

export const REPORT_EVERY_MS = 60 * 1000;
const BATCH = 200;

// Profile stats ("Only in this game").
const STATS = [
  { key: "level", label: "Level", type: "number", sortOrder: 1 },
  { key: "money", label: "Money", type: "currency", sortOrder: 2 },
  { key: "blue_mars", label: "Blue Mars planets", type: "number", sortOrder: 3 },
  { key: "tools", label: "Tools owned", type: "number", sortOrder: 4 },
];
// Leaderboards: the client declares the same ids (bloxity.js BOARDS).
export const BOARDS = [
  { id: "level", label: "Level", mode: "best", format: "number" },
  { id: "money", label: "Money", mode: "latest", format: "compact" },
  { id: "minutes", label: "Minutes played", mode: "best", format: "number" },
];

export type PlayerStats = { xp?: number; money?: number; blue_mars?: number; tools?: number; minutes?: number };
const pending = new Map<string, PlayerStats>();

export function noteStats(id: string, values: PlayerStats): void {
  if (!hosted() || !isVerified(id)) return;
  pending.set(id, { ...pending.get(id), ...values });
}

export async function flushReports(): Promise<void> {
  if (!hosted() || !pending.size) return;
  const rows = [...pending];
  pending.clear();
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const players: { userId: string; values: Record<string, number> }[] = [];
    const scores: { board: string; userId: string; score: number }[] = [];
    for (const [id, v] of batch) {
      const userId = `legion_${id}`;
      const values: Record<string, number> = {};
      const put = (key: string, n: number | undefined) => {
        if (n !== undefined && Number.isFinite(n) && n >= 0) values[key] = Math.floor(n);
      };
      put("level", v.xp === undefined ? undefined : levelFor(v.xp));
      put("money", v.money);
      put("blue_mars", v.blue_mars);
      put("tools", v.tools);
      if (Object.keys(values).length) players.push({ userId, values });
      for (const [board, score] of [["level", values.level], ["money", values.money], ["minutes", v.minutes]] as const) {
        if (score !== undefined && score > 0) scores.push({ board, userId, score: Math.floor(score) });
      }
    }
    if (players.length) console.log("[stats]", JSON.stringify(await report(`/v1/games/${gameId()}/stats`, { definitions: STATS, players })));
    if (scores.length) console.log("[leaderboards]", JSON.stringify(await report(`/v1/leaderboards/hosted/${gameId()}/report`, { boards: BOARDS, scores })));
  }
}

export function installReporter(): void {
  if (!hosted()) return;
  setInterval(() => void flushReports(), REPORT_EVERY_MS).unref();
}
