import { GUEST_ID_PREFIX } from "./constants.js";
import { getPlayers, type MarsPlayer, type PlayerDoc } from "./db.js";

// A player's lobby record: Station Rewards state (daily.ts, spin.ts), the reward money waiting for
// their next landing (`gift`) and playtime. Signed-in players with a database: their `players`
// document. Guests, and everyone while there is no database: memory, for as long as the server runs.
// MarsRoom owns the `mars` field (the wallet); the lobby only ever reads it.

const MEMORY_MAX = 10_000; // records kept in memory (the oldest is dropped first)
const memory = new Map<string, PlayerDoc>();
const queues = new Map<string, Promise<unknown>>();

// Is this identity's record in the database?
export const isStored = (id: string): boolean => !!id && !id.startsWith(GUEST_ID_PREFIX) && !!getPlayers();

function memoryDoc(id: string): PlayerDoc {
  let doc = memory.get(id);
  if (!doc) {
    if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value!);
    memory.set(id, (doc = { _id: id, version: 1, updatedAt: new Date() }));
  }
  return doc;
}

// Runs `fn` after every earlier one for the same player, so two claims never read the same state.
export function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(id) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => {});
  queues.set(id, tail);
  void tail.then(() => queues.get(id) === tail && queues.delete(id));
  return next;
}

// null = no record yet. Throws when the database can't be read.
export async function readAccount(id: string): Promise<PlayerDoc | null> {
  if (!isStored(id)) return memory.get(id) ?? null;
  return getPlayers()!.findOne({ _id: id });
}

// False when it could not be stored.
export async function writeAccount(id: string, set: Partial<PlayerDoc>, inc?: { gift?: number; playtime?: number }): Promise<boolean> {
  if (!isStored(id)) {
    const doc = memoryDoc(id);
    Object.assign(doc, set);
    for (const [k, v] of Object.entries(inc ?? {}) as ["gift" | "playtime", number][]) doc[k] = (doc[k] ?? 0) + v;
    return true;
  }
  try {
    await getPlayers()!.updateOne(
      { _id: id },
      { $set: { ...set, updatedAt: new Date() }, ...(inc && { $inc: inc }), $setOnInsert: { version: 1 } },
      { upsert: true },
    );
    return true;
  } catch (err) {
    console.warn("[accounts] write failed", err);
    return false;
  }
}

// Empties the waiting reward money and answers how much it was (0: none, or it could not be taken).
export function takeGift(id: string): Promise<number> {
  return locked(id, async () => {
    if (!isStored(id)) {
      const doc = memory.get(id);
      const gift = doc?.gift ?? 0;
      if (doc) doc.gift = 0;
      return gift;
    }
    try {
      const players = getPlayers()!;
      const gift = (await players.findOne({ _id: id }))?.gift ?? 0;
      if (!(gift > 0)) return 0;
      // Only if it is still what we read: another server may have paid it out meanwhile.
      const res = await players.updateOne({ _id: id, gift }, { $set: { gift: 0 } });
      return res.modifiedCount === 1 ? gift : 0;
    } catch (err) {
      console.warn("[accounts] gift take failed", err);
      return 0;
    }
  });
}

// The XP of a player who has no stored wallet, so their rewards still follow their Level.
export function noteXp(id: string, xp: number): void {
  if (id && !isStored(id)) memoryDoc(id).mars = { xp } as MarsPlayer;
}

export function __resetAccountsForTest(): void {
  memory.clear();
  queues.clear();
}
