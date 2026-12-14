import {
  ID_PATTERN, MARS_AREAS_MAX, MARS_LEVEL_MAX, MARS_MASK_MAX_LEN, MARS_MONEY_MAX, MARS_SQUARE_KEY, MARS_SQUARES_MAX, MARS_TANK_MAX, MARS_XP_MAX, OWNED_MAX,
} from "./constants.js";
import type { MarsPlayer, PlanetAreas, PlanetSquare } from "./db.js";
import { clampInt, clampNum, finite, sanitizeIds } from "./sanitize.js";
import { ROBOTS, ROBOT_SLOTS, UPGRADE_MAX, VEHICLES } from "./economy.js";

// Planting Grass on Mars saves (MarsRoom.ts). Like the rest of the game the client decides what
// happens (pay and squares move to the server in later steps); this only bounds shapes, so a
// forged message can never store something broken.

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);
const flag = (v: unknown): 0 | 1 => (v === 1 || v === true ? 1 : 0);
// An upgrade level, 0..UPGRADE_MAX.
const up = (v: unknown): number => (finite(v) ? clampInt(v, UPGRADE_MAX) : 0);

function sanitizeSquare(raw: unknown): PlanetSquare | null {
  if (!isObject(raw)) return null;
  const sq: PlanetSquare = { s: flag(raw.s), g: flag(raw.g) };
  if (sq.s && sq.g) return sq; // done: no mask to keep
  if (typeof raw.m === "string" && raw.m.length <= MARS_MASK_MAX_LEN) sq.m = raw.m;
  return sq;
}

// A planet, or one part of it as `planetPart` sends it: { areaId: { done?, squares?: { "i,j": { m, s, g } } } }.
export function sanitizeAreas(raw: unknown): PlanetAreas {
  const out: PlanetAreas = {};
  if (!isObject(raw)) return out;
  let squares = 0;
  for (const [id, a] of Object.entries(raw)) {
    if (Object.keys(out).length >= MARS_AREAS_MAX) break;
    if (!isId(id) || !isObject(a)) continue;
    if (a.done === true) {
      out[id] = { done: true };
      continue;
    }
    const area: { squares: Record<string, PlanetSquare> } = { squares: {} };
    if (isObject(a.squares)) {
      for (const [k, v] of Object.entries(a.squares)) {
        if (squares >= MARS_SQUARES_MAX) break;
        const sq = MARS_SQUARE_KEY.test(k) ? sanitizeSquare(v) : null;
        if (!sq) continue;
        area.squares[k] = sq;
        squares++;
      }
    }
    out[id] = area;
  }
  return out;
}

const countSquares = (areas: PlanetAreas) => Object.values(areas).reduce((n, a) => n + Object.keys(a.squares ?? {}).length, 0);

// Folds a sanitized part into the planet: a done area drops its squares, otherwise the part's
// squares replace the stored ones (new squares only while the planet stays under MARS_SQUARES_MAX).
export function mergeAreas(into: PlanetAreas, part: PlanetAreas): void {
  let total = countSquares(into);
  for (const [id, a] of Object.entries(part)) {
    if (a.done) {
      into[id] = { done: true };
      continue;
    }
    if (!into[id] && Object.keys(into).length >= MARS_AREAS_MAX) continue;
    const area = (into[id] ??= {});
    if (area.done) continue; // a grown area stays grown
    const squares = (area.squares ??= {});
    for (const [k, sq] of Object.entries(a.squares ?? {})) {
      if (!squares[k]) {
        if (total >= MARS_SQUARES_MAX) continue;
        total++;
      }
      squares[k] = sq;
    }
  }
}

// The personal Mars progress `savePlayer` carries (client mars/state.js playerPart()).
export function sanitizeMarsPlayer(raw: unknown): MarsPlayer | null {
  if (!isObject(raw)) return null;
  const owned = sanitizeIds(raw.owned, OWNED_MAX);
  const equip = isObject(raw.equip) ? raw.equip : {};
  const tank = isObject(raw.tank) ? raw.tank : {};
  const slot = (v: unknown) => (isId(v) && owned.includes(v) ? v : "");
  const level = (v: unknown) => (finite(v) ? clampInt(v, MARS_LEVEL_MAX) : 0);
  return {
    money: finite(raw.money) ? clampNum(raw.money, MARS_MONEY_MAX) : 0,
    xp: finite(raw.xp) ? clampNum(raw.xp, MARS_XP_MAX) : 0,
    owned,
    equip: { soil: slot(equip.soil), water: slot(equip.water) },
    hand: raw.hand === "water" ? "water" : "soil",
    soil: finite(raw.soil) ? clampNum(raw.soil, MARS_TANK_MAX) : 0,
    water: finite(raw.water) ? clampNum(raw.water, MARS_TANK_MAX) : 0,
    tank: { soil: level(tank.soil), water: level(tank.water) },
    moneyLevel: level(raw.moneyLevel),
    claimed: raw.claimed === true,
    seenIntro: raw.seenIntro === true,
    robots: Array.isArray(raw.robots)
      ? raw.robots
          .filter((r): r is Record<string, unknown> => isObject(r) && typeof r.kind === "string" && r.kind in ROBOTS)
          .slice(0, ROBOT_SLOTS.length)
          .map((r) => ({ kind: r.kind as string, speed: up(r.speed), tank: up(r.tank), radius: up(r.radius) }))
      : [],
    slots: finite(raw.slots) ? clampInt(raw.slots, ROBOT_SLOTS.length, 1) : 1,
    vehicles: Object.fromEntries(
      Object.entries(isObject(raw.vehicles) ? raw.vehicles : {})
        .filter(([id, v]) => id in VEHICLES && isObject(v))
        .map(([id, v]) => [id, { speed: up((v as Record<string, unknown>).speed), tank: up((v as Record<string, unknown>).tank), width: up((v as Record<string, unknown>).width) }]),
    ),
    riding: typeof raw.riding === "string" && raw.riding in VEHICLES ? raw.riding : "",
    blue: Array.isArray(raw.blue) ? [...new Set(raw.blue.filter((id): id is string => typeof id === "string" && /^mars-\d{1,2}$/.test(id)))] : [],
  };
}
