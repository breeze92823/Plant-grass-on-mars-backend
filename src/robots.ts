import { COVER, MASK, SQUARE } from "./brush.js";
import { robotStats } from "./economy.js";
import type { LiveSquare, Planet } from "./planet.js";

// Robots at work (MarsRoom.ts runs them): simple grid walkers that pour like a player, for their
// owner (economy.js ROBOTS). Each looks round its owner for the 2 m patch that most needs what it
// pours, goes there, pours until the patch takes no more, and refills at a spout of its kind when
// its tank runs dry. It waits while its owner is idle.
//  - water (Sprout Bot, each drone of a Drone Swarm): soil that still needs water;
//  - soil (Digger Bot): bare ground, only on squares its owner has poured soil on lately (`marked`),
//    untouched ones too;
//  - both (Gardener Mech): anything unfinished, untouched squares too.

export type Spot = { x: number; z: number };
export interface RobotBrain {
  key: string; // "<owner sessionId>:<n>:<k>"
  owner: string; // sessionId
  who: string; // the owner's identity: what it grows is theirs
  kind: string; // economy.js ROBOTS id
  stats: NonNullable<ReturnType<typeof robotStats>>;
  x: number;
  z: number;
  yaw: number;
  tank: number;
  target: Spot | null;
  think: number; // s until it looks for work again
  refillT: number; // s spent at a spout
  pouring: boolean;
}

const CELLS = 8; // patches per square side (2 m each)
const CELL = MASK / CELLS;
const SAMPLE = 4; // texels between samples inside a patch
const ARRIVE = 0.6; // m
const REFILL_SECONDS = 1.5;
const FOLLOW = 3.5; // m from the owner when there is nothing to do

export function newBrain(key: string, owner: string, who: string, kind: string, ups: object, at: Spot): RobotBrain | null {
  const stats = robotStats(kind, ups as Record<string, number>);
  if (!stats) return null;
  return { key, owner, who, kind, stats, x: at.x, z: at.z, yaw: 0, tank: stats.tank, target: null, think: Math.random(), refillT: 0, pouring: false };
}

// Does texel k still need what `pours` pours?
function needs(sq: LiveSquare, k: number, pours: string): boolean {
  const soil = sq.soil![k];
  const wet = sq.wet![k] < COVER && soil >= COVER;
  if (pours === "water") return wet;
  if (pours === "soil") return soil < COVER;
  return soil < COVER || wet;
}

// The best patch for a robot pouring `pours`: the most need, nearest the robot, within `reach` of
// its owner. Untouched squares count as all need (soil and both robots); `only` limits the squares.
export function chooseCell(planet: Planet, owner: Spot, from: Spot, reach: number, pours: string, only?: Set<string>): Spot | null {
  let best: Spot | null = null;
  let bestScore = -Infinity;
  const consider = (cx: number, cz: number, a: number, b: number, need: number) => {
    if (need < 3) return;
    const px = cx - SQUARE / 2 + (b + 0.5) * (SQUARE / CELLS);
    const pz = cz - SQUARE / 2 + (a + 0.5) * (SQUARE / CELLS);
    if (Math.hypot(px - owner.x, pz - owner.z) > reach) return;
    const score = need - Math.hypot(px - from.x, pz - from.z) * 0.15;
    if (score > bestScore) [best, bestScore] = [{ x: px, z: pz }, score];
  };
  for (const sq of planet.squares.values()) {
    if (sq.g || !sq.soil || !sq.wet || (pours === "soil" && sq.s) || (only && !only.has(sq.key))) continue;
    const cx = sq.i * SQUARE;
    const cz = sq.j * SQUARE;
    if (Math.hypot(cx - owner.x, cz - owner.z) > reach + SQUARE) continue;
    for (let a = 0; a < CELLS; a++) {
      for (let b = 0; b < CELLS; b++) {
        let need = 0;
        for (let z = a * CELL + SAMPLE / 2; z < (a + 1) * CELL; z += SAMPLE) for (let x = b * CELL + SAMPLE / 2; x < (b + 1) * CELL; x += SAMPLE) if (needs(sq, z * MASK + x, pours)) need++;
        consider(cx, cz, a, b, need);
      }
    }
  }
  if (pours !== "water") {
    for (const key of planet.untouchedNear(owner.x, owner.z, reach)) {
      if (only && !only.has(key)) continue;
      const [i, j] = key.split(",").map(Number);
      for (let a = 0; a < CELLS; a++) for (let b = 0; b < CELLS; b++) consider(i * SQUARE, j * SQUARE, a, b, (CELL / SAMPLE) ** 2);
    }
  }
  return best;
}

function moveToward(r: RobotBrain, t: Spot, dt: number): number {
  const dx = t.x - r.x;
  const dz = t.z - r.z;
  const d = Math.hypot(dx, dz);
  if (d > 1e-3) {
    const step = Math.min(d, r.stats.speed * dt);
    r.x += (dx / d) * step;
    r.z += (dz / d) * step;
    r.yaw = Math.atan2(dx, dz);
  }
  return d;
}

// One tick. active: its owner is not idle; spouts: where it may refill (of its kind; both kinds
// for a robot pouring both); marked: its owner's marked squares (soil robots that need them).
// Returns its stroke ([x, z, dt]) and the squares it changed.
export function stepRobot(r: RobotBrain, dt: number, planet: Planet, owner: Spot, active: boolean, spouts: Spot[], marked?: Set<string>): { stroke: number[] | null; keys: string[] } {
  const none: { stroke: number[] | null; keys: string[] } = { stroke: null, keys: [] };
  r.pouring = false;
  if (!active) return none;
  if (r.tank <= 1e-4) {
    let spout = spouts[0];
    for (const s of spouts) if (Math.hypot(s.x - r.x, s.z - r.z) < Math.hypot(spout.x - r.x, spout.z - r.z)) spout = s;
    if (spout && moveToward(r, spout, dt) > 1.5) return none;
    r.refillT += dt;
    if (r.refillT >= REFILL_SECONDS) {
      r.tank = r.stats.tank;
      r.refillT = 0;
      r.target = null;
    }
    return none;
  }
  r.think -= dt;
  if (!r.target || r.think <= 0) {
    const only = r.stats.marked ? marked ?? new Set<string>() : undefined;
    r.target = chooseCell(planet, owner, r, r.stats.reach, r.stats.kind, only);
    r.think = 1;
  }
  if (!r.target) {
    // Nothing to do: keep near the owner.
    const d = Math.hypot(owner.x - r.x, owner.z - r.z);
    if (d > FOLLOW) moveToward(r, { x: owner.x + ((r.x - owner.x) / d) * FOLLOW, z: owner.z + ((r.z - owner.z) / d) * FOLLOW }, dt);
    return none;
  }
  if (moveToward(r, r.target, dt) > ARRIVE) return none;
  const { x, z } = r.target;
  const keys = planet.pour(r.who, { kind: r.stats.kind as "soil" | "water" | "both", radius: r.stats.radius, paint: r.stats.paint, ignore: r.stats.ignore }, x, z, dt);
  if (!keys.length) {
    r.target = null; // this patch takes no more
    return none;
  }
  r.pouring = true;
  r.tank = Math.max(0, r.tank - r.stats.use * dt);
  return { stroke: [x, z, dt], keys };
}
