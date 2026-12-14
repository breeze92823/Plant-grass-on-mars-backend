import { gameSlug, request } from "./boxity.js";
import { GUEST_ID_PREFIX } from "./constants.js";
import { getPlayers } from "./db.js";

// Who a connection plays as. A signed-in player sends their Boxity token and is whoever Boxity
// says it belongs to (POST /v1/auth/game-token/verify): the id the client claims is never used as
// an account id in production. No token, or a refused one, is a guest. Outside production (local
// dev and the tests) the client's own id is trusted.

export interface Identity {
  id: string; // what saves and rewards are kept under ("guest-..." = never saved)
  uid: string; // the verified Boxity account id, "" for guests
}

type Verified = { id: string; carriedFrom: string[] };
type Verifier = (token: string) => Promise<Verified | null>;

const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 5000;
const cache = new Map<string, { at: number; who: Verified }>();
const verifiedIds = new Set<string>();

async function askBoxity(token: string): Promise<Verified | null> {
  const res = await request("/v1/auth/game-token/verify", { body: { gameSlug: gameSlug() }, bearer: token });
  const id = res?.valid === false ? "" : res?.user?._id;
  if (typeof id !== "string" || !id) return null;
  return { id, carriedFrom: Array.isArray(res.carriedFrom) ? res.carriedFrom.filter((g: unknown) => typeof g === "string").slice(0, 5) : [] };
}
let verifier: Verifier = askBoxity;

export const trustsClientIds = () => process.env.NODE_ENV !== "production";
// Only these may be reported to Boxity (stats, leaderboards, ribbons).
export const isVerified = (id: string) => verifiedIds.has(id);

export async function resolveIdentity(options: { userId?: unknown; token?: unknown } | undefined): Promise<Identity> {
  const claimed = typeof options?.userId === "string" ? options.userId.slice(0, 128) : "";
  const token = typeof options?.token === "string" ? options.token.slice(0, 4096) : "";
  if (token) {
    let who = cache.get(token);
    if (!who || Date.now() - who.at > CACHE_MS) {
      const fresh = await verifier(token);
      if (fresh) {
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(token, (who = { at: Date.now(), who: fresh }));
      } else who = undefined;
    }
    if (who) {
      verifiedIds.add(who.who.id);
      await carryGuest(who.who);
      return { id: who.who.id, uid: who.who.id };
    }
  }
  if (trustsClientIds() || !claimed) return { id: claimed, uid: "" };
  // Unverified in production: a guest, under an id that can never name an account.
  return { id: claimed.startsWith(GUEST_ID_PREFIX) ? claimed : `${GUEST_ID_PREFIX}${claimed}`, uid: "" };
}

// Signing in to a new account keeps the progress of the Boxity guest this browser played as
// (CrazyGames players start as guests). Each guest save is carried over once.
async function carryGuest({ id, carriedFrom }: Verified): Promise<void> {
  const players = getPlayers();
  if (!players || !carriedFrom.length) return;
  try {
    if ((await players.findOne({ _id: id }))?.mars) return; // their own progress stays
    for (const guest of carriedFrom) {
      const doc = await players.findOne({ _id: guest });
      if (!doc?.mars || doc.carried) continue;
      const taken = await players.updateOne({ _id: guest }, { $set: { carried: true } });
      if (taken.modifiedCount !== 1) continue;
      await players.updateOne({ _id: id }, { $set: { mars: doc.mars, updatedAt: new Date() }, $setOnInsert: { version: 1 } }, { upsert: true });
      return;
    }
  } catch (err) {
    console.warn("[identity] guest carry-over failed", err);
  }
}

export function __setVerifierForTest(fake: Verifier | null): void {
  verifier = fake ?? askBoxity;
  cache.clear();
  verifiedIds.clear();
}
