import { MARS_SHOPS, MARS_TERMINALS, MARS_TOOLS, ROBOT_SHOPS, VEHICLE_SHOPS } from "./constants.js";
import type { MarsPlayer, OwnedRobot, Upgrades } from "./db.js";
import {
  MONEY, ROBOTS, ROBOT_SLOTS, ROBOT_UPS, STARTER_TOOLS, TANKS, TOOLS, UPGRADE_MAX, VEHICLES, VEHICLE_UPS, levelFor, tankCap, tankCapacity, upgradePrice, vehicleStats,
} from "./economy.js";

// One player's Mars progress as the room keeps it (MarsRoom.ts): the only place money, XP, tools
// and upgrades change while online. Rules and prices come from economy.js (the client's copy).

export interface Wallet {
  money: number;
  xp: number;
  owned: Set<string>;
  equip: { soil: string; water: string };
  hand: "soil" | "water";
  soil: number; // kg in the soil tank
  water: number; // L in the water tank
  tank: { soil: number; water: number }; // upgrade levels
  moneyLevel: number;
  claimed: boolean; // the free tank upgrade
  seenIntro: boolean;
  robots: OwnedRobot[]; // economy.js ROBOTS with upgrade levels
  slots: number; // how many of them work at once
  vehicles: Record<string, Upgrades>; // owned vehicles -> upgrade levels
  riding: string; // the vehicle ridden, "" = on foot
  blue: string[]; // their Mars that reached Blue Mars (the New World, a pay bonus)
  active: number; // epoch ms of the last pour (the idle rule)
  dirty: boolean; // changed since it was last stored
}

export function freshWallet(): Wallet {
  return {
    money: 0,
    xp: 0,
    owned: new Set(STARTER_TOOLS),
    equip: { soil: "canister", water: "can" },
    hand: "soil",
    soil: tankCap(0),
    water: tankCap(0),
    tank: { soil: 0, water: 0 },
    moneyLevel: 0,
    claimed: false,
    seenIntro: false,
    robots: [],
    slots: 1,
    vehicles: {},
    riding: "",
    blue: [],
    active: 0,
    dirty: false,
  };
}

// From a stored / seeded save (sanitized by marsSave.ts).
export function walletFrom(data: MarsPlayer | null): Wallet {
  const w = freshWallet();
  if (!data) return w;
  w.money = data.money;
  w.xp = data.xp ?? 0;
  for (const id of data.owned) if (MARS_TOOLS[id]) w.owned.add(id);
  w.tank = { soil: Math.min(data.tank.soil, TANKS.sizes.length - 1), water: Math.min(data.tank.water, TANKS.sizes.length - 1) };
  w.moneyLevel = Math.min(data.moneyLevel, MONEY.mult.length - 1);
  w.claimed = data.claimed;
  w.seenIntro = data.seenIntro;
  w.robots = (data.robots ?? []).map((r) => ({ ...r }));
  w.slots = Math.max(1, Math.min(data.slots ?? 1, ROBOT_SLOTS.length));
  w.vehicles = Object.fromEntries(Object.entries(data.vehicles ?? {}).map(([id, u]) => [id, { ...u }]));
  w.riding = data.riding && w.vehicles[data.riding] ? data.riding : "";
  w.blue = [...(data.blue ?? [])];
  w.soil = Math.min(data.soil, capOf(w, "soil"));
  w.water = Math.min(data.water, capOf(w, "water"));
  setLook(w, data);
  return w;
}

// What the client may set on its own: the tool in each hand slot (an owned one), which hand, the
// intro seen.
export function setLook(w: Wallet, data: Pick<MarsPlayer, "equip" | "hand" | "seenIntro">) {
  for (const kind of ["soil", "water"] as const) {
    const id = data.equip?.[kind];
    const k = MARS_TOOLS[id]?.kind;
    if (id && w.owned.has(id) && (k === kind || k === "both")) w.equip[kind] = id; // a both-kinds tool fits either hand
  }
  w.hand = data.hand === "water" ? "water" : "soil";
  w.seenIntro ||= data.seenIntro === true;
}

// The vehicle ridden as economy.js vehicleStats, or null on foot.
export const rideOf = (w: Wallet) => (w.riding ? vehicleStats(w.riding, w.vehicles[w.riding]) : null);
// A tank's capacity now (spare tanks count while riding).
export const capOf = (w: Wallet, kind: "soil" | "water") => tankCapacity(w.tank[kind], rideOf(w));

// Get on a vehicle you own ("" = get off: what the spare tanks held stays with the vehicle).
export function ride(w: Wallet, id: string): boolean {
  if (id && !w.vehicles[id]) return false;
  w.riding = id;
  w.soil = Math.min(w.soil, capOf(w, "soil"));
  w.water = Math.min(w.water, capOf(w, "water"));
  w.dirty = true;
  return true;
}

// The stored form (players.mars).
export function walletDoc(w: Wallet): MarsPlayer {
  return {
    money: w.money,
    xp: w.xp,
    owned: [...w.owned],
    equip: { ...w.equip },
    hand: w.hand,
    soil: w.soil,
    water: w.water,
    tank: { ...w.tank },
    moneyLevel: w.moneyLevel,
    claimed: w.claimed,
    seenIntro: w.seenIntro,
    robots: w.robots.map((r) => ({ ...r })),
    slots: w.slots,
    vehicles: Object.fromEntries(Object.entries(w.vehicles).map(([id, u]) => [id, { ...u }])),
    riding: w.riding,
    blue: [...w.blue],
  };
}

// `me` for the client: everything it shows; tank contents only when the room set them (join,
// refill, upgrade), as the client counts its own pouring down meanwhile.
export function walletView(w: Wallet, tanks = false) {
  return {
    money: w.money,
    xp: w.xp,
    level: levelFor(w.xp),
    owned: [...w.owned],
    tank: { ...w.tank },
    moneyLevel: w.moneyLevel,
    claimed: w.claimed,
    robots: w.robots.map((r) => ({ ...r })),
    slots: w.slots,
    vehicles: Object.fromEntries(Object.entries(w.vehicles).map(([id, u]) => [id, { ...u }])),
    riding: w.riding,
    blue: [...w.blue],
    ...(tanks && { soil: w.soil, water: w.water }),
  };
}

export type BuyRequest = { what?: unknown; id?: unknown; kind?: unknown; index?: unknown; line?: unknown };
export type BuyResult = {
  ok: boolean;
  what: string;
  id?: string;
  kind?: string;
  index?: number;
  line?: string;
  free?: boolean;
  price?: number;
  level?: number;
  reason?: "money" | "level" | "locked" | "owned" | "max" | "full" | "bad" | "host" | "ring";
};

// Pays `price` if it can (answers the refusal otherwise).
function pay(w: Wallet, price: number, ok: BuyResult): BuyResult {
  if (w.money < price) return { ...ok, ok: false, price, reason: "money" };
  w.money -= price;
  w.dirty = true;
  return { ...ok, price };
}

// A purchase at a shop or terminal of a planet whose grown areas are `grown`. The wallet changes
// only when it answers ok.
export function buy(w: Wallet, req: BuyRequest, grown: Set<string>): BuyResult {
  const what = String(req?.what ?? "");
  if (what === "tool") {
    const id = String(req?.id ?? "");
    const rule = TOOLS[id as keyof typeof TOOLS];
    if (!rule || !MARS_TOOLS[id]) return { ok: false, what, id, reason: "bad" };
    if (w.owned.has(id)) return { ok: false, what, id, reason: "owned" };
    if (!grown.has(MARS_SHOPS[id])) return { ok: false, what, id, reason: "locked" };
    if (levelFor(w.xp) < rule.level) return { ok: false, what, id, reason: "level" };
    if (w.money < rule.price) return { ok: false, what, id, price: rule.price, reason: "money" };
    w.money -= rule.price;
    w.owned.add(id);
    const k = MARS_TOOLS[id].kind;
    w.equip[k === "both" ? "soil" : k] = id;
    w.dirty = true;
    return { ok: true, what, id, price: rule.price };
  }
  if (what === "tank") {
    const kind = req?.kind === "water" ? "water" : req?.kind === "soil" ? "soil" : "";
    if (!kind) return { ok: false, what, reason: "bad" };
    if (!grown.has(MARS_TERMINALS.tanks)) return { ok: false, what, kind, reason: "locked" };
    const lv = w.tank[kind];
    if (lv >= TANKS.sizes.length - 1) return { ok: false, what, kind, reason: "max" };
    const free = !w.claimed;
    const price = free ? 0 : TANKS.prices[lv];
    if (w.money < price) return { ok: false, what, kind, price, reason: "money" };
    w.money -= price;
    w.claimed = true;
    w.tank[kind] = lv + 1;
    w[kind] = capOf(w, kind);
    w.dirty = true;
    return { ok: true, what, kind, free, price };
  }
  if (what === "money") {
    if (!grown.has(MARS_TERMINALS.money)) return { ok: false, what, reason: "locked" };
    const lv = w.moneyLevel;
    if (lv >= MONEY.mult.length - 1) return { ok: false, what, reason: "max" };
    const price = MONEY.prices[lv];
    if (w.money < price) return { ok: false, what, price, reason: "money" };
    w.money -= price;
    w.moneyLevel = lv + 1;
    w.dirty = true;
    return { ok: true, what, price };
  }
  // Robot Bay (the Solar farm): a robot, if there is a free slot for it.
  if (what === "robot") {
    const id = String(req?.id ?? "");
    const rule = ROBOTS[id as keyof typeof ROBOTS];
    if (!rule) return { ok: false, what, id, reason: "bad" };
    if (!grown.has(ROBOT_SHOPS[id])) return { ok: false, what, id, reason: "locked" };
    if (levelFor(w.xp) < rule.level) return { ok: false, what, id, level: rule.level, reason: "level" };
    if (w.robots.length >= w.slots) return { ok: false, what, id, reason: "full" };
    const r = pay(w, rule.price, { ok: true, what, id });
    if (r.ok) w.robots.push({ kind: id, speed: 0, tank: 0, radius: 0 });
    return r;
  }
  if (what === "robotUp") {
    const index = Number.isInteger(req?.index) ? (req.index as number) : -1;
    const line = String(req?.line ?? "");
    const robot = w.robots[index];
    if (!robot || !(line in ROBOT_UPS)) return { ok: false, what, reason: "bad" };
    if (!grown.has(MARS_TERMINALS.robots)) return { ok: false, what, index, line, reason: "locked" };
    const lv = robot[line as keyof OwnedRobot] as number;
    if (lv >= UPGRADE_MAX) return { ok: false, what, index, line, reason: "max" };
    const r = pay(w, upgradePrice(ROBOTS[robot.kind as keyof typeof ROBOTS].price, lv), { ok: true, what, index, line });
    if (r.ok) (robot as Record<string, number | string>)[line] = lv + 1;
    return r;
  }
  // Robot Yard (Ring 2): another slot.
  if (what === "slot") {
    if (!grown.has(MARS_TERMINALS.slots)) return { ok: false, what, reason: "locked" };
    const next = ROBOT_SLOTS[w.slots];
    if (!next) return { ok: false, what, reason: "max" };
    if (levelFor(w.xp) < next.level) return { ok: false, what, level: next.level, reason: "level" };
    const r = pay(w, next.price, { ok: true, what });
    if (r.ok) w.slots++;
    return r;
  }
  // Garage (Ring 2): a vehicle, then its upgrades.
  if (what === "vehicle") {
    const id = String(req?.id ?? "");
    const rule = VEHICLES[id as keyof typeof VEHICLES];
    if (!rule) return { ok: false, what, id, reason: "bad" };
    if (w.vehicles[id]) return { ok: false, what, id, reason: "owned" };
    if (!grown.has(VEHICLE_SHOPS[id])) return { ok: false, what, id, reason: "locked" };
    if (levelFor(w.xp) < rule.level) return { ok: false, what, id, level: rule.level, reason: "level" };
    const r = pay(w, rule.price, { ok: true, what, id });
    if (r.ok) w.vehicles[id] = { speed: 0, tank: 0, width: 0 };
    return r;
  }
  if (what === "vehicleUp") {
    const id = String(req?.id ?? "");
    const line = String(req?.line ?? "");
    const ups = w.vehicles[id];
    if (!ups || !(line in VEHICLE_UPS)) return { ok: false, what, id, reason: "bad" };
    if (!grown.has(VEHICLE_SHOPS[id])) return { ok: false, what, id, line, reason: "locked" };
    const lv = ups[line] ?? 0;
    if (lv >= UPGRADE_MAX) return { ok: false, what, id, line, reason: "max" };
    const r = pay(w, upgradePrice(VEHICLES[id as keyof typeof VEHICLES].price, lv), { ok: true, what, id, line });
    if (r.ok) ups[line] = lv + 1;
    return r;
  }
  return { ok: false, what, reason: "bad" };
}
