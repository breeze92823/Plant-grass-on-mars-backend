// Mars money, XP and Level rules (design doc "Team Mars and 10-hour economy design"). Shared by
// the client (config.js prices, mars/index.js offline play and the HUD) and the game server
// (backend src/economy.js pays, charges and gates with it): the two copies must stay
// byte-identical. No imports. Every price is in-game $, never premium currency.

// --- XP and Level ---------------------------------------------------------------------------------
// A work unit is one square grown (soil and grass) on plain sand; it is worth XP_PER_UNIT XP, half
// when its soil is done and half when its grass is, split by who poured it.
export const XP_PER_UNIT = 10
// Level thresholds follow the work units: [level, XP]; levels in between are spaced evenly.
export const LEVELS = [
  [1, 0],
  [8, 1000],
  [16, 2900],
  [26, 6500],
  [37, 11300],
  [50, 18500],
]
export const MAX_LEVEL = LEVELS[LEVELS.length - 1][0]

export function xpForLevel(level) {
  if (level <= 1) return 0
  for (let n = 1; n < LEVELS.length; n++) {
    const [la, xa] = LEVELS[n - 1]
    const [lb, xb] = LEVELS[n]
    if (level <= lb) return Math.round(xa + ((level - la) * (xb - xa)) / (lb - la))
  }
  return LEVELS[LEVELS.length - 1][1]
}
export function levelFor(xp) {
  let level = 1
  while (level < MAX_LEVEL && xp >= xpForLevel(level + 1)) level++
  return level
}
// Progress through the current level, 0..1 (1 at the top level).
export function levelProgress(xp) {
  const level = levelFor(xp)
  if (level >= MAX_LEVEL) return 1
  const a = xpForLevel(level)
  return Math.min(1, Math.max(0, (xp - a) / (xpForLevel(level + 1) - a)))
}

// --- Team play ---------------------------------------------------------------------------------------
// bonusPerMate: money per active teammate on the planet, up to bonusMax; xpBonus: XP with any
// active teammate; combo: money for both sides when a square's soil and water came from different
// players and its grass grew within comboSeconds of its soil; a player with no pour for
// idleSeconds is idle (gets no team bonus, and counts for no one's).
export const TEAM = { bonusPerMate: 0.1, bonusMax: 0.3, xpBonus: 0.05, combo: 1.5, comboSeconds: 20, idleSeconds: 60 }

// --- Prices (in-game $) and gates ----------------------------------------------------------------------
// Each price is the minutes of income a player has when it unlocks (design doc "How prices are
// set"): a short save-up, never a wall.
// Hand tools: price and the Level that may buy them (Level only comes from your own work).
export const TOOLS = {
  canister: { price: 0, level: 1 },
  can: { price: 0, level: 1 },
  duckbill: { price: 20, level: 1 }, // = the Tool bay's pay: the first purchase right after the first square
  mister: { price: 60, level: 2 },
  dropper: { price: 150, level: 3 },
  rainwand: { price: 400, level: 5 },
  blaster: { price: 1200, level: 7 },
  hydro: { price: 2500, level: 10 },
  // Rings 3-5 (each tool's pour: config.js MARS.tools / the server's MARS_TOOLS).
  mortar: { price: 6000, level: 13 },
  sprinkler: { price: 9000, level: 16 },
  mudcannon: { price: 40000, level: 24 },
  storm: { price: 100000, level: 31 },
  lance: { price: 300000, level: 42 },
}
// How far from your feet a tool's pour lands, unless the tool says otherwise (`reach`).
export const DEFAULT_REACH = 5.5
export const STARTER_TOOLS = ['canister', 'can']
// Tank upgrades: capacity (kg | L) per level, price to reach the next; the first one is free (the
// Upgrade station's claim).
export const TANKS = {
  sizes: [1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128],
  prices: [20, 40, 80, 150, 300, 600, 1200, 2500, 5000, 10000, 20000, 40000],
}
// Money upgrades: pay multiplier per level, price to reach the next.
export const MONEY = {
  mult: [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.5, 5],
  prices: [100, 250, 500, 1000, 2000, 4000, 7000, 12000, 20000, 32000, 50000, 75000, 110000, 160000],
}
// The Solar farm: $ every `every` s to each player on the planet (money only, no XP).
export const SOLAR = { amount: 5, every: 10 }
// "Fill this area" costs this many times what its unfinished squares would pay, and pays nothing.
export const FILL_FACTOR = 2

// --- Ground -----------------------------------------------------------------------------------------
// units: work units (XP, Terraform) a square of it is worth; slow: pouring on it is this many times
// slower (rocky ground takes more passes).
// (Clay takes two layers of soil, ice melting with water first, ash crust dries water fast: each
// is modelled as that many passes.)
export const GROUND = {
  sand: { units: 1, slow: 1 },
  rocky: { units: 1.5, slow: 1.5 },
  clay: { units: 2, slow: 2 },
  ice: { units: 2, slow: 2 },
  ash: { units: 3, slow: 3 },
}
export const groundOf = (id) => GROUND[id] ?? GROUND.sand

// --- Stage stations ------------------------------------------------------------------------------------
// Each opens the next ring of the planet. Only the planet's host builds one, with their own Level
// and money, once ring `after` has fully grown.
// The Ignition (`final`) opens no ring: it makes the planet Blue Mars.
export const STATIONS = {
  atmosphere: { name: 'Atmosphere Processor', level: 8, price: 2000, after: 1, opens: 2 },
  cloudSeeder: { name: 'Cloud Seeder', level: 16, price: 12000, after: 2, opens: 3 },
  rainMaker: { name: 'Rain Maker', level: 26, price: 60000, after: 3, opens: 4 },
  oceanPump: { name: 'Ocean Pump', level: 37, price: 200000, after: 4, opens: 5 },
  ignition: { name: 'Ignition', level: 50, price: 500000, after: 5, opens: 0, final: true },
}

// --- The New World ---------------------------------------------------------------------------------------
// A player's Mars 1 reaching Blue Mars opens their Mars 2 and 3; each Blue Mars they reach adds a
// permanent pay bonus everywhere (money only). Level, money and machines carry on.
export const NEW_WORLD = { opensWith: 'mars-1', bonus: 0.25 }
// The pay multiplier from the Blue Mars reached (`blue`: Mars ids).
export const worldBonus = (blue = []) => 1 + NEW_WORLD.bonus * blue.length
// May this player land on `marsId`?
export const marsOpen = (marsId, blue = []) => marsId === NEW_WORLD.opensWith || blue.includes(NEW_WORLD.opensWith)

// --- Upgrades for robots and vehicles: three lines, three levels each, priced at these fractions
// of the machine's price. ---
export const UPGRADE_COSTS = [0.1, 0.15, 0.2]
export const UPGRADE_MAX = UPGRADE_COSTS.length
export const upgradePrice = (price, level) => (level < UPGRADE_MAX ? Math.round(price * UPGRADE_COSTS[level]) : Infinity)

// --- Robots (Robot Bay) ---------------------------------------------------------------------------------
// They work for their owner while the owner is on the planet and not idle; what they grow counts as
// the owner's (pay, XP). speed m/s, radius m, paint fill per second, tank L, use L per second,
// reach m: how far from their owner they look for work. A second copy costs the same as the first.
// kind: soil | water | both; count: how many work as one (a swarm); fly: in the air; ignore: grounds
// it pours on at full speed; marked: works only on squares its owner has poured soil on lately.
export const ROBOTS = {
  sprout: { name: 'Sprout Bot', kind: 'water', price: 1500, level: 6, speed: 2.4, radius: 1.4, paint: 2.4, tank: 2, use: 0.09, reach: 48 },
  digger: { name: 'Digger Bot', kind: 'soil', price: 5000, level: 12, speed: 2.2, radius: 1.6, paint: 3, tank: 3, use: 0.12, reach: 64, marked: true },
  drones: { name: 'Drone Swarm', kind: 'water', price: 20000, level: 20, speed: 4.5, radius: 1.4, paint: 3, tank: 2, use: 0.1, reach: 72, count: 3, fly: true, ignore: ['rocky', 'clay', 'ice', 'ash'] },
  mech: { name: 'Gardener Mech', kind: 'both', price: 100000, level: 33, speed: 1.8, radius: 3.2, paint: 4.5, tank: 8, use: 0.35, reach: 80 },
}
// What each upgrade level adds (fraction of the base).
export const ROBOT_UPS = { speed: 0.25, tank: 0.5, radius: 0.2 }
// Robot slots (robots at work at once): [level, price] for slot 1, 2, ...; the first is free.
export const ROBOT_SLOTS = [
  { level: 1, price: 0 },
  { level: 10, price: 2000 },
  { level: 18, price: 8000 },
  { level: 26, price: 25000 },
  { level: 34, price: 60000 },
  { level: 42, price: 120000 },
]
export function robotStats(kind, ups = {}) {
  const r = ROBOTS[kind]
  if (!r) return null
  const up = (line) => 1 + ROBOT_UPS[line] * (ups[line] ?? 0)
  return { kind: r.kind, speed: r.speed * up('speed'), radius: r.radius * up('radius'), paint: r.paint, tank: r.tank * up('tank'), use: r.use, reach: r.reach, count: r.count ?? 1, fly: !!r.fly, ignore: r.ignore ?? [], marked: !!r.marked }
}

// --- Vehicles (Garage) ----------------------------------------------------------------------------------
// speed: walking speed times this; spare: spare tanks carried (each as big as your tank) while
// riding; width: the pour is this much wider; pour: what the vehicle pours itself instead of your
// tool, per hand (`soil` / `water`) or `both` at once, with its own radius m, fill per second, use
// kg | L per second and grounds it ignores; hover: it flies. (Seats past the first come later.)
export const VEHICLES = {
  scooter: { name: 'Dust Scooter', seats: 1, price: 2500, level: 8, speed: 1.8, spare: 1, width: 1 },
  hauler: { name: 'Soil Hauler', seats: 4, price: 10000, level: 15, speed: 1.5, spare: 3, width: 1 },
  tractor: { name: 'Spreader Tractor', seats: 2, price: 45000, level: 22, speed: 1.4, spare: 2, width: 1, pour: { soil: { radius: 3, paint: 4.2, use: 0.5 } } },
  rover: { name: 'Irrigation Rover', seats: 2, price: 110000, level: 30, speed: 1.6, spare: 2, width: 1, pour: { water: { radius: 4, paint: 4.4, use: 0.6, ignore: ['ice'] } } },
  hover: { name: 'Hover Planter', seats: 2, price: 220000, level: 38, speed: 2.2, spare: 2, width: 1, hover: true, pour: { both: { radius: 2.5, paint: 4.6, use: 0.6 } } },
  crawler: { name: 'Terraformer Crawler', seats: 4, price: 500000, level: 46, speed: 1, spare: 4, width: 1, pour: { both: { radius: 7, paint: 5, use: 1.2 } } },
}
export const VEHICLE_UPS = { speed: 0.15, tank: 0.5, width: 0.15 }
export function vehicleStats(id, ups = {}) {
  const v = VEHICLES[id]
  if (!v) return null
  const up = (line) => 1 + VEHICLE_UPS[line] * (ups[line] ?? 0)
  return { speed: v.speed * up('speed'), tankMult: 1 + v.spare * up('tank'), width: v.width * up('width') }
}

// What a stroke pours, for a `tool` ({ kind, radius, paint, use, reach?, line?, ignore? }) in the
// `hand` (soil | water) while riding `ride` (a VEHICLES id, '' = on foot) with its upgrade levels
// `ups`: { kind: soil | water | both, radius, paint, use, reach, line, ignore }. The client paints
// with it and the game server checks and paints with the same.
export function brushFor(tool, hand, ride = '', ups = {}) {
  const v = ride ? VEHICLES[ride] : null
  const width = v ? vehicleStats(ride, ups).width : 1
  const own = v?.pour && (v.pour.both ?? v.pour[hand])
  if (own) return { kind: v.pour.both ? 'both' : hand, radius: own.radius * width, paint: own.paint, use: own.use, reach: tool.reach ?? DEFAULT_REACH, line: 0, ignore: own.ignore ?? [] }
  return { kind: tool.kind === 'both' ? 'both' : hand, radius: tool.radius * width, paint: tool.paint, use: tool.use, reach: tool.reach ?? DEFAULT_REACH, line: tool.line ?? 0, ignore: tool.ignore ?? [] }
}

export const tankCap = (level) => TANKS.sizes[Math.min(Math.max(0, level), TANKS.sizes.length - 1)]
// A tank's capacity, with the spare tanks of the vehicle ridden (vehicleStats, or null on foot).
export const tankCapacity = (level, ride) => tankCap(level) * (ride ? ride.tankMult : 1)
export const moneyMult = (level) => MONEY.mult[Math.min(Math.max(0, level), MONEY.mult.length - 1)]

// --- Terraforming -------------------------------------------------------------------------------------
// A planet holds TERRAFORM.units work units; Terraform % = units grown / that. Each stage is
// reached once the planet has grown its units (each ring of the planet ends on one): the sky and
// weather change with it.
// Each ring's last square reaches the next stage (the thresholds are the rings' running totals:
// Ring 1 101, Ring 2 192, Ring 3 358.5, Ring 4 480, Ring 5 736 units); Blue Mars also takes the
// Ignition (`station`).
export const TERRAFORM = {
  units: 1867.5,
  stages: [
    { id: 'red', name: 'Red Mars', units: 0 },
    { id: 'pink', name: 'Pink Sky', units: 101 },
    { id: 'clouds', name: 'Clouds', units: 293 },
    { id: 'rain', name: 'Rain', units: 651.5 },
    { id: 'green', name: 'Green Mars', units: 1131.5 },
    { id: 'blue', name: 'Blue Mars', units: 1867.5, station: 'ignition' },
  ],
}
export const terraformPct = (units) => Math.min(100, (units / TERRAFORM.units) * 100)
// The stage a planet with `units` grown and these `stations` built is at (index into
// TERRAFORM.stages).
export function stageFor(units, stations = []) {
  let n = 0
  while (n + 1 < TERRAFORM.stages.length && units >= TERRAFORM.stages[n + 1].units && (!TERRAFORM.stages[n + 1].station || stations.includes(TERRAFORM.stages[n + 1].station))) n++
  return n
}
// Way from the current stage to the next, 0..1 (1 at the last).
export function stageProgress(units, stations = []) {
  const n = stageFor(units, stations)
  const next = TERRAFORM.stages[n + 1]
  if (!next) return 1
  const from = TERRAFORM.stages[n].units
  return Math.min(1, Math.max(0, (units - from) / (next.units - from)))
}

// --- Payouts -----------------------------------------------------------------------------------------
// One player's take when a square's soil or grass finishes: `pay` = the area's pay per square,
// `share` = their fraction of what was poured, `mult` = their money multiplier, `mates` = active
// teammates besides them (0 when they are idle), `combo` = the teamwork combo applies, `units` =
// the square's work units (its ground).
export function payout({ pay, share, mult, mates, combo = false, units = 1 }) {
  const bonus = Math.min(TEAM.bonusMax, TEAM.bonusPerMate * mates)
  return {
    money: Math.round(pay * share * mult * (1 + bonus) * (combo ? TEAM.combo : 1)),
    xp: (XP_PER_UNIT / 2) * units * share * (mates > 0 ? 1 + TEAM.xpBonus : 1),
  }
}
// The combo's extra for the soil side, paid when the grass grows (the soil was paid already).
export function comboExtra({ pay, share, mult, mates }) {
  const bonus = Math.min(TEAM.bonusMax, TEAM.bonusPerMate * mates)
  return Math.round(pay * share * mult * (1 + bonus) * (TEAM.combo - 1))
}
// What "Fill this area" costs: `parts` unfinished square parts (soil, grass) at `pay` each.
export const fillPrice = (pay, parts, mult) => Math.round(FILL_FACTOR * pay * parts * mult)
