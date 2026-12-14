import { deflateRawSync, inflateRawSync } from "node:zlib";

import { DONE_AT, MASK, coverage, paintSquare, squareOf, strokeTargets } from "./brush.js";
import { MARS_AREAS } from "./constants.js";
import { STATIONS, TEAM, groundOf } from "./economy.js";
import type { PlanetAreas, PlanetSquare } from "./db.js";

// A Mars as the room plays it (MarsRoom.ts): grown areas, and every square someone has poured on
// with its live soil / water masks, whether its soil / grass is done, and who poured how much.
// Strokes are painted with the client's own brush (brush.js), so the room's masks match what the
// players see; the room alone decides when a square is done (DONE_AT covered).

const N2 = MASK * MASK;

// "i,j" -> area id, and each area's squares (MARS_AREAS).
const AREA_OF = new Map<string, string>();
const AREA_SQUARES = new Map<string, string[]>();
for (const [id, { sq: [x0, x1, z0, z1] }] of Object.entries(MARS_AREAS)) {
  const keys: string[] = [];
  for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) keys.push(`${i},${j}`);
  for (const k of keys) AREA_OF.set(k, id);
  AREA_SQUARES.set(id, keys);
}
export const areaOf = (key: string) => AREA_OF.get(key);

type Share = { soil: number; wet: number };
export interface LiveSquare {
  key: string;
  i: number;
  j: number;
  area: string;
  soil: Float32Array | null; // null once both are done
  wet: Float32Array | null;
  s: boolean; // soil done
  g: boolean; // grass done
  shares: Map<string, Share>; // player identity -> what they added
  soilAt: number; // epoch ms its soil finished (0 = not yet)
  soilShares: Map<string, number>; // who poured its soil (fractions), kept for the combo
}
// A square's soil or grass just finished. shares: identity -> fraction of what was poured (empty
// = nobody is paid, e.g. a bought fill). Grass: combo = soil and water came mostly from different
// players and it grew within TEAM.comboSeconds of its soil; soilShares = who poured the soil.
export type SquareDone = {
  key: string;
  area: string;
  kind: "soil" | "grass";
  shares: Map<string, number>;
  combo?: boolean;
  soilShares?: Map<string, number>;
};

// Who poured the most.
function top(shares: Map<string, number>): string {
  let best = "";
  let max = -1;
  for (const [who, f] of shares) if (f > max) [best, max] = [who, f];
  return best;
}

// Masks on the wire and in Mongo: soil then water as bytes (the client's plot serialize),
// deflated, "z:" + base64. Unpacked: "z:..." or the client's raw base64.
export function packMask(soil: Float32Array, wet: Float32Array): string {
  const out = new Uint8Array(N2 * 2);
  for (let k = 0; k < N2; k++) {
    out[k] = Math.round(soil[k] * 255);
    out[N2 + k] = Math.round(wet[k] * 255);
  }
  return `z:${deflateRawSync(out).toString("base64")}`;
}
export function unpackMask(m: string | undefined): { soil: Float32Array; wet: Float32Array } | null {
  if (!m) return null;
  try {
    const bytes = m.startsWith("z:") ? inflateRawSync(Buffer.from(m.slice(2), "base64")) : Buffer.from(m, "base64");
    if (bytes.length !== N2 * 2) return null;
    const soil = new Float32Array(N2);
    const wet = new Float32Array(N2);
    for (let k = 0; k < N2; k++) {
      soil[k] = bytes[k] / 255;
      wet[k] = bytes[N2 + k] / 255;
    }
    return { soil, wet };
  } catch {
    return null;
  }
}

function fractions(sq: LiveSquare, kind: keyof Share): Map<string, number> {
  let total = 0;
  for (const s of sq.shares.values()) total += s[kind];
  const out = new Map<string, number>();
  if (total <= 0) return out;
  for (const [who, s] of sq.shares) if (s[kind] > 0) out.set(who, s[kind] / total);
  return out;
}

// What a stroke pours (economy.js brushFor): soil, water or both; brush radius (m); fill per second
// at its centre; `line` m of pour along the stroke's angle; grounds it pours on at full speed.
export type Brush = { kind: "soil" | "water" | "both"; radius: number; paint: number; line?: number; ignore?: string[] };

// The station that opens each ring past the first (economy.js STATIONS).
const OPENED_BY = new Map<number, string>(Object.entries(STATIONS).map(([id, st]) => [st.opens, id]));

export class Planet {
  done = new Set<string>();
  stations = new Set<string>(); // stage stations built (economy.js STATIONS ids)
  squares = new Map<string, LiveSquare>();
  dirty = false; // changed since the last write

  // From a stored / uploaded planet (sanitized). Unknown areas and squares are dropped.
  static fromAreas(areas: PlanetAreas, stations: string[] = []): Planet {
    const p = new Planet();
    for (const id of stations) if (STATIONS[id as keyof typeof STATIONS]) p.stations.add(id);
    p.merge(areas);
    p.dirty = false;
    return p;
  }

  // Folds a stored-format planet in: grown areas grow, its squares replace ours.
  merge(areas: PlanetAreas): void {
    for (const [id, a] of Object.entries(areas)) {
      if (!AREA_SQUARES.has(id)) continue;
      if (a.done) {
        this.areaDone(id);
        continue;
      }
      if (this.done.has(id)) continue;
      for (const [key, sv] of Object.entries(a.squares ?? {})) {
        if (AREA_OF.get(key) !== id) continue;
        const sq = this.fresh(key);
        sq.s = sv.s === 1;
        sq.g = sv.s === 1 && sv.g === 1;
        const masks = unpackMask(sv.m);
        if (sq.s && sq.g) sq.soil = sq.wet = null;
        else if (masks) Object.assign(sq, masks);
        if (sq.s && sq.soil) sq.soil.fill(1);
        this.squares.set(key, sq);
      }
      this.checkArea(id);
    }
    this.dirty = true;
  }

  // The stored format (masks packed), for Mongo and for players landing.
  toAreas(): PlanetAreas {
    const out: PlanetAreas = {};
    for (const id of this.done) out[id] = { done: true };
    for (const sq of this.squares.values()) {
      const area = (out[sq.area] ??= { squares: {} });
      const v: PlanetSquare = { s: sq.s ? 1 : 0, g: sq.g ? 1 : 0 };
      if (sq.soil && sq.wet) v.m = packMask(sq.soil, sq.wet);
      area.squares![sq.key] = v;
    }
    return out;
  }

  private fresh(key: string): LiveSquare {
    const [i, j] = key.split(",").map(Number);
    return { key, i, j, area: AREA_OF.get(key)!, soil: new Float32Array(N2), wet: new Float32Array(N2), s: false, g: false, shares: new Map(), soilAt: 0, soilShares: new Map() };
  }

  // Is this area's ring open (Ring 1 always; later rings once their station stands)?
  ringOpen(area: string): boolean {
    const ring = MARS_AREAS[area]?.ring ?? 1;
    if (ring <= 1) return true;
    const station = OPENED_BY.get(ring);
    return !!station && this.stations.has(station);
  }
  // Has every area of `ring` grown?
  ringDone(ring: number): boolean {
    return Object.entries(MARS_AREAS).every(([id, a]) => a.ring !== ring || this.done.has(id));
  }

  // The square at `key` to pour on, made on first use; null outside the open areas or once grown.
  private square(key: string): LiveSquare | null {
    const area = AREA_OF.get(key);
    if (!area || this.done.has(area) || !this.ringOpen(area)) return null;
    let sq = this.squares.get(key);
    if (!sq) this.squares.set(key, (sq = this.fresh(key)));
    return sq;
  }

  // One stroke by `who` with `brush` aimed at Mars-local (x, z) for dt s (along `angle` for a line
  // brush): it paints every square of the aimed area its brush reaches (brush.js strokeTargets),
  // slower on hard ground unless the brush ignores it. Returns the squares it changed.
  pour(who: string, brush: Brush, x: number, z: number, dt: number, angle = 0): string[] {
    const [ai, aj] = squareOf(x, z);
    const area = AREA_OF.get(`${ai},${aj}`);
    if (!area) return [];
    const changed: string[] = [];
    const kinds: ("soil" | "water")[] = brush.kind === "both" ? ["soil", "water"] : [brush.kind];
    for (const t of strokeTargets(x, z, brush.radius, brush.line ?? 0, angle, (i: number, j: number) => AREA_OF.get(`${i},${j}`) === area)) {
      const sq = this.square(`${t.i},${t.j}`);
      if (!sq || !sq.soil || !sq.wet) continue;
      const ground = MARS_AREAS[sq.area].ground;
      const slow = brush.ignore?.includes(ground) ? 1 : groundOf(ground).slow;
      let added = 0;
      for (const kind of kinds) {
        if (kind === "soil" ? sq.s : sq.g) continue;
        const a = paintSquare(sq.soil, sq.wet, t.i, t.j, kind, t.x, t.z, brush.radius, brush.paint / slow, dt);
        if (a <= 0) continue;
        const share = sq.shares.get(who) ?? { soil: 0, wet: 0 };
        share[kind === "soil" ? "soil" : "wet"] += a;
        sq.shares.set(who, share);
        added += a;
      }
      if (added > 0 && !changed.includes(sq.key)) changed.push(sq.key);
    }
    if (changed.length) this.dirty = true;
    return changed;
  }

  // Squares of open, unfinished areas within `reach` m of (x, z) that nobody has poured on yet
  // (robots that pour soil may start them).
  untouchedNear(x: number, z: number, reach: number): string[] {
    const out: string[] = [];
    for (const [id, keys] of AREA_SQUARES) {
      if (this.done.has(id) || !this.ringOpen(id)) continue;
      for (const key of keys) {
        if (this.squares.has(key)) continue;
        const [i, j] = key.split(",").map(Number);
        if (Math.hypot(i * 16 - x, j * 16 - z) <= reach + 8) out.push(key);
      }
    }
    return out;
  }
  // The live square at `key`, made if it may be poured on (open ring, area not grown).
  open(key: string): LiveSquare | null {
    return this.square(key);
  }

  // Finishes what a square has earned: soil at DONE_AT covered, then grass at DONE_AT watered.
  check(key: string, now = Date.now()): SquareDone[] {
    const sq = this.squares.get(key);
    if (!sq?.soil || !sq.wet) return [];
    const out: SquareDone[] = [];
    let c = coverage(sq.soil, sq.wet);
    if (!sq.s && c.soil >= DONE_AT) {
      sq.s = true;
      sq.soil.fill(1);
      sq.soilAt = now;
      sq.soilShares = fractions(sq, "soil");
      out.push({ key, area: sq.area, kind: "soil", shares: sq.soilShares });
      c = coverage(sq.soil, sq.wet);
    }
    if (sq.s && !sq.g && c.wet >= DONE_AT) {
      sq.g = true;
      const shares = fractions(sq, "wet");
      const soilBy = top(sq.soilShares);
      const combo = sq.soilAt > 0 && now - sq.soilAt <= TEAM.comboSeconds * 1000 && !!soilBy && soilBy !== top(shares);
      out.push({ key, area: sq.area, kind: "grass", shares, combo, soilShares: sq.soilShares });
      sq.soil = sq.wet = null;
      sq.shares.clear();
    }
    if (out.length) {
      this.dirty = true;
      this.checkArea(sq.area);
    }
    return out;
  }

  // "Fill this area": every square of it finishes, and nobody is paid for those.
  fillArea(id: string): SquareDone[] {
    const keys = AREA_SQUARES.get(id);
    if (!keys || this.done.has(id)) return [];
    const out: SquareDone[] = [];
    for (const key of keys) {
      const sq = this.squares.get(key);
      if (!sq?.s) out.push({ key, area: id, kind: "soil", shares: new Map() });
      if (!sq?.g) out.push({ key, area: id, kind: "grass", shares: new Map() });
    }
    this.areaDone(id);
    return out;
  }

  // Unfinished parts (a square's soil, its grass) of an area: what "Fill this area" is priced on.
  partsLeft(id: string): number {
    if (this.done.has(id)) return 0;
    let n = 0;
    for (const key of AREA_SQUARES.get(id) ?? []) {
      const sq = this.squares.get(key);
      n += (sq?.s ? 0 : 1) + (sq?.g ? 0 : 1);
    }
    return n;
  }

  // An area whose every square has grown is done; its squares are not kept.
  private checkArea(id: string) {
    const keys = AREA_SQUARES.get(id) ?? [];
    if (keys.every((k) => this.squares.get(k)?.g)) this.areaDone(id);
  }
  private areaDone(id: string) {
    this.done.add(id);
    for (const k of AREA_SQUARES.get(id) ?? []) this.squares.delete(k);
    this.dirty = true;
  }
}
