import { gameId, gameSlug, hosted, report } from "./boxity.js";
import { isVerified } from "./identity.js";
import { levelFor } from "./economy.js";

// Game Ribbons ("badges" in Boxity's API): declared once at start, asked about when a player
// arrives (that is also how Boxity counts who played), and given from the wallet the server keeps.

type Progress = { xp: number; blue: string[]; robots: unknown[]; vehicles: Record<string, unknown>; owned: Set<string> };
type Ribbon = { key: string; name: string; description: string; icon: string; rarity: string; earned: (w: Progress) => boolean };

export const RIBBONS: Ribbon[] = [
  { key: "first_soil", name: "First Soil", description: "Finish your first square on Mars.", icon: "🌱", rarity: "common", earned: (w) => w.xp > 0 },
  { key: "new_tool", name: "Better Tools", description: "Buy your first new tool.", icon: "🛠️", rarity: "common", earned: (w) => w.owned.size > 2 },
  { key: "level_8", name: "Gardener", description: "Reach Level 8.", icon: "🌿", rarity: "uncommon", earned: (w) => levelFor(w.xp) >= 8 },
  { key: "robot_friend", name: "Robot Friend", description: "Buy a robot helper.", icon: "🤖", rarity: "uncommon", earned: (w) => w.robots.length > 0 },
  { key: "driver", name: "Mars Driver", description: "Own a vehicle.", icon: "🛵", rarity: "uncommon", earned: (w) => Object.keys(w.vehicles).length > 0 },
  { key: "level_16", name: "Terraformer", description: "Reach Level 16.", icon: "☁️", rarity: "rare", earned: (w) => levelFor(w.xp) >= 16 },
  { key: "level_31", name: "Planet Shaper", description: "Reach Level 31.", icon: "🌧️", rarity: "epic", earned: (w) => levelFor(w.xp) >= 31 },
  { key: "blue_mars", name: "Blue Mars", description: "Light the Ignition and turn Mars blue.", icon: "🌍", rarity: "legendary", earned: (w) => w.blue.length > 0 },
];

const given = new Map<string, Set<string>>(); // verified id -> keys they have

export async function declareRibbons(): Promise<void> {
  if (!hosted()) return;
  const badges = RIBBONS.map(({ earned: _earned, ...b }) => b);
  await report(`/v1/game-badges/hosted/${gameId()}/declare`, { gameSlug: gameSlug(), badges });
}

// On join: what they already have, then anything their save has already earned.
export async function loadRibbons(id: string, wallet: Progress | undefined): Promise<void> {
  if (!hosted() || !isVerified(id)) return;
  const userId = `legion_${id}`;
  const res = await report(`/v1/game-badges/hosted/${gameId()}/owned`, { userIds: [userId] });
  if (!res) return;
  given.set(id, new Set(res.owned?.[userId] ?? []));
  if (wallet) await checkRibbons(id, wallet);
}

export async function checkRibbons(id: string, wallet: Progress): Promise<void> {
  const have = given.get(id);
  if (!hosted() || !have) return;
  const fresh = RIBBONS.filter((r) => !have.has(r.key) && r.earned(wallet));
  if (!fresh.length) return;
  for (const r of fresh) have.add(r.key);
  const res = await report(`/v1/game-badges/hosted/${gameId()}/award`, { awards: fresh.map((r) => ({ userId: `legion_${id}`, key: r.key })) });
  if (!res) for (const r of fresh) have.delete(r.key); // try again next time
}
