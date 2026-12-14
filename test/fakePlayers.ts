import type { Collection } from "mongodb";

import type { PlayerDoc } from "../src/db.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const get = (doc: any, path: string) => path.split(".").reduce((o, k) => o?.[k], doc);

// Just what the server calls: findOne() and updateOne() (upsert, $set, $inc, $setOnInsert; a filter
// of _id plus equal fields), and the leaderboard's find({ f: { $gt } }).sort({ f: -1 }).limit(n)
// .toArray() and countDocuments({ f: { $gt } }) (f may be a dotted path).
// Reads wait for release(), so a test registers its message handlers before the load answers.
export function fakePlayers(seed: PlayerDoc[] = []) {
  const docs = new Map<string, PlayerDoc>(seed.map((d) => [d._id, d]));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const matching = (filter: Record<string, { $gt: number }>) => {
    const [field, { $gt }] = Object.entries(filter)[0];
    return [...docs.values()].filter((d) => get(d, field) > $gt);
  };
  const fake = {
    docs,
    gate,
    release,
    async findOne(filter: { _id: string }) {
      await gate;
      return docs.get(filter._id) ?? null;
    },
    find(filter: Record<string, { $gt: number }>) {
      let rows = matching(filter);
      const cursor = {
        sort(by: Record<string, number>) {
          const [f, dir] = Object.entries(by)[0];
          rows = rows.sort((a, b) => dir * ((get(a, f) ?? 0) - (get(b, f) ?? 0)));
          return cursor;
        },
        limit(n: number) {
          rows = rows.slice(0, n);
          return cursor;
        },
        toArray: async () => rows,
      };
      return cursor;
    },
    async countDocuments(filter: Record<string, { $gt: number }>) {
      return matching(filter).length;
    },
    async updateOne(filter: { _id: string } & Record<string, unknown>, update: any, options?: any) {
      const existing: any = docs.get(filter._id);
      if (existing && Object.entries(filter).some(([k, v]) => existing[k] !== v)) return { modifiedCount: 0 };
      if (!existing && !options?.upsert) return { modifiedCount: 0 };
      const next: any = { ...(existing ?? { _id: filter._id, ...(update.$setOnInsert ?? {}) }), ...(update.$set ?? {}) };
      for (const [k, v] of Object.entries(update.$inc ?? {})) next[k] = (next[k] ?? 0) + (v as number);
      docs.set(filter._id, next);
      return { modifiedCount: 1 };
    },
  };
  return fake as unknown as Collection<PlayerDoc> & { docs: Map<string, PlayerDoc>; gate: Promise<void>; release: () => void };
}
