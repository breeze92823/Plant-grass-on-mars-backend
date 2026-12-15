// Keep in step with the client's src/config.js by hand.
export const ROOM_MAX_CLIENTS = 12; // players in one game room; the deploy sends it as roomSize

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`), relayed so other players can draw it.
export const PFP_MAX_LEN = 512;
// Presence (presence.ts): the Bloxity avatar JSON relayed for the others to draw, and the pose
// bounds (|x|, |y|, |z| in m; speed in m/s).
export const AVATAR_MAX_LEN = 3000;
export const POSE_BOUNDS = { xyz: 5000, speed: 2000 };

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 128 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Most tool ids in one save (client MARS.tools), with slack.
export const OWNED_MAX = 256;

// Station Rewards (rewards.ts; client ui/rewards.js shows what the server sends). Money only, as a
// share of a "payday" (the dearest hand tool the player's Level may buy, at least REWARD_FLOOR $).
export const REWARD_FLOOR = 100;
// Daily Reward (daily.ts): one share per day of the calendar cycle.
export const DAILY_SHARES = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 1];
export const DAILY_DAYS = DAILY_SHARES.length;
// Spin wheel (spin.ts): one free spin every SPIN_EVERY_MS, stored up to SPIN_CAP; a new player
// starts with SPIN_START. SPINS_MAX bounds a saved count.
export const SPIN_EVERY_MS = 30 * 60 * 1000;
export const SPIN_CAP = 3;
export const SPIN_START = 1;
export const SPINS_MAX = 1e6;
// The wedges' prizes and odds (weights in %). The client draws them in this order.
export const SPIN_WEDGES = [
  { id: "dust", share: 0.05, weight: 35 },
  { id: "pebble", share: 0.1, weight: 30 },
  { id: "rock", share: 0.2, weight: 20 },
  { id: "crystal", share: 0.4, weight: 10 },
  { id: "meteor", share: 1, weight: 4.5 },
  { id: "jackpot", share: 3, weight: 0.5 },
] as const;

// Leaderboards (leaderboard.ts): Level, money and playtime, rows per board and how often the lists
// are re-read and re-sent.
export const LEADERBOARD_STATS = ["level", "money", "playtime"] as const;
export type LeaderboardStat = (typeof LEADERBOARD_STATS)[number];
export const LEADERBOARD_SIZE = 10;
export const LEADERBOARD_EVERY_MS = 60 * 1000;
// How often the lobby adds the time played to each saved player's playtime.
export const PLAYTIME_EVERY_MS = 60 * 1000;

// Ids from the client's catalogs (tools, areas): camelCase slugs, so nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// The client's per-browser fallback id for players who are not signed in to Bloxity.
// Guests are never persisted.
export const GUEST_ID_PREFIX = "guest-";

// Lobby parties (party.ts; client PARTY / MARS_LIST / STATION.padBearings in config.js): the
// launch pads, seats per party, the Mars cards on offer and the timers (seconds).
export const PARTY_PADS = 6;
export const PARTY_MAX = 4;
export const PARTY_MARS = 3;
export const PARTY_PICK_SECONDS = 30; // reserved: the leader picks a Mars, or the pad frees up
export const PARTY_WAIT_SECONDS = 45; // open: guests may join; launches when the wait runs out
export const PARTY_LAUNCH_SECONDS = 7; // launching: the countdown (full, or the wait ran out)
export const PARTY_QUICK_SECONDS = 3; // launching: the countdown when the leader launches now
export const PARTY_KICK_SECONDS = 40; // a kicked player stays off that party this long
// How often the room advances the party timers.
export const PARTY_TICK_MS = 100;

// Mars rooms (rooms/MarsRoom.ts, marsSave.ts; client src/mars/net.js): one per launch, holding up
// to PARTY_MAX players on the host's planet. The room writes a changed planet every
// MARS_PLANET_SAVE_MS (and when it closes); a host who leaves gives the team MARS_HOST_GONE_SECONDS.
export const MARS_PLANET_SAVE_MS = 30 * 1000;
export const MARS_HOST_GONE_SECONDS = 30;
// Planet bounds (client MARS.areas, MARS.mask): area ids, squares still in progress across the
// planet, and one square's packed soil + water mask (base64 of 2 x 128 x 128 bytes is 43,692
// chars; the client deflates it when it can, prefix "z:").
export const MARS_AREAS_MAX = 64;
export const MARS_SQUARES_MAX = 2048;
export const MARS_MASK_MAX_LEN = 48 * 1024;
export const MARS_SQUARE_KEY = /^-?\d{1,3},-?\d{1,3}$/;
// Personal Mars progress (client mars/state.js): money, upgrade levels (MARS.tanks / MARS.money),
// tank contents (kg | L).
export const MARS_MONEY_MAX = 1e15;
export const MARS_LEVEL_MAX = 64;
export const MARS_TANK_MAX = 1e6;

// Shared squares (planet.ts; the brush math itself is src/brush.js, a byte-identical copy of the
// client's src/mars/brush.js; prices, XP and Level are src/economy.js, a copy of the client's
// src/mars/economy.js). These mirror the client's config.js by hand:
//  - MARS_AREAS = MARS.areas: id -> inclusive square ranges [x0, x1, z0, z1] and pay ($ per
//    square, for its soil and again for its grass);
//  - MARS_SHOPS = which area's building sells each tool (areas' reward.tool; the Duckbill is the
//    rocket door, open once the Tool bay grew), MARS_TERMINALS = the areas whose terminal sells
//    tank / money upgrades and the one that pays solar income;
//  - MARS_TOOLS = MARS.tools: what each tool pours, its brush radius (m), fill per second and
//    use (kg | L per second);
//  - MARS_DISPENSERS = the rocket's refill spouts (lander.js spots, Mars-local m), MARS_REFILLS
//    the field spouts of the Compost Works and the Ice Well;
//  - each area's ring (a ring past the first waits for its economy.js STATIONS entry) and ground.
export type Ground = "sand" | "rocky" | "clay" | "ice" | "ash";
export const MARS_AREAS: Record<string, { sq: readonly [number, number, number, number]; pay: number; ring: number; ground: Ground; refill?: "soil" | "water" }> = {
  toolBay: { sq: [-1, -1, 0, 0], pay: 10, ring: 1, ground: "sand" },
  upgrade: { sq: [1, 1, 0, 0], pay: 10, ring: 1, ground: "sand" },
  water: { sq: [-1, 1, -1, -1], pay: 10, ring: 1, ground: "sand" },
  workshop: { sq: [-1, 1, 1, 1], pay: 10, ring: 1, ground: "sand" },
  tank: { sq: [-3, -2, -1, 2], pay: 15, ring: 1, ground: "sand" },
  lab: { sq: [2, 4, -2, 2], pay: 15, ring: 1, ground: "sand" },
  pump: { sq: [-2, 1, -5, -2], pay: 20, ring: 1, ground: "sand" },
  greenhouse: { sq: [-1, 4, 3, 6], pay: 25, ring: 1, ground: "sand" },
  solar: { sq: [5, 9, -3, 2], pay: 30, ring: 1, ground: "sand" },
  garage: { sq: [-9, -4, -3, 2], pay: 60, ring: 2, ground: "sand" },
  compost: { sq: [-4, 3, -10, -6], pay: 70, ring: 2, ground: "rocky" },
  iceWell: { sq: [10, 13, -4, 5], pay: 80, ring: 2, ground: "rocky" },
  robotYard: { sq: [-3, 5, 7, 10], pay: 100, ring: 2, ground: "sand" },
  // Rings 3-5: their outposts have a spout at the area's centre (`refill`).
  droneHangar: { sq: [-11, -7, -12, -4], pay: 120, ring: 3, ground: "rocky", refill: "water" },
  seedVault: { sq: [5, 9, -12, -4], pay: 140, ring: 3, ground: "rocky", refill: "soil" },
  weatherLab: { sq: [-11, -7, 4, 12], pay: 160, ring: 3, ground: "rocky", refill: "water" },
  tractorBarn: { sq: [6, 9, 4, 14], pay: 180, ring: 3, ground: "rocky", refill: "soil" },
  projectSite: { sq: [-3, 5, 11, 15], pay: 200, ring: 3, ground: "clay", refill: "water" },
  northFields: { sq: [-4, 3, -16, -11], pay: 300, ring: 4, ground: "clay", refill: "soil" },
  eastFlats: { sq: [14, 17, -6, 5], pay: 350, ring: 4, ground: "ice", refill: "water" },
  roverDepot: { sq: [-17, -12, -4, 3], pay: 400, ring: 4, ground: "clay", refill: "soil" },
  hoverPad: { sq: [10, 15, -14, -7], pay: 450, ring: 4, ground: "ice", refill: "water" },
  westTerraces: { sq: [-17, -12, 6, 13], pay: 500, ring: 4, ground: "clay", refill: "soil" },
  frostCorner: { sq: [-17, -13, -16, -7], pay: 800, ring: 5, ground: "ice", refill: "water" },
  mechWorks: { sq: [-12, -5, -18, -13], pay: 880, ring: 5, ground: "ash", refill: "soil" },
  polarRim: { sq: [4, 15, -18, -15], pay: 960, ring: 5, ground: "ice", refill: "water" },
  crawlerDock: { sq: [11, 17, 7, 13], pay: 1040, ring: 5, ground: "ash", refill: "soil" },
  cinderBelt: { sq: [-11, 5, 16, 18], pay: 1120, ring: 5, ground: "ash", refill: "water" },
  terraformTower: { sq: [6, 17, 15, 18], pay: 1200, ring: 5, ground: "ice" },
};
export const MARS_SHOPS: Record<string, string> = {
  duckbill: "toolBay",
  mister: "water",
  dropper: "workshop",
  rainwand: "tank",
  hydro: "pump",
  blaster: "greenhouse",
  mortar: "seedVault",
  sprinkler: "weatherLab",
  mudcannon: "projectSite",
  storm: "eastFlats",
  lance: "cinderBelt",
};
// Where vehicles and robots are sold (and vehicles upgraded): the area whose building sells them
// (client config.js areas' reward.shop / terminals). Robots are upgraded at the Robot Bay.
export const VEHICLE_SHOPS: Record<string, string> = {
  scooter: "garage",
  hauler: "garage",
  tractor: "tractorBarn",
  rover: "roverDepot",
  hover: "hoverPad",
  crawler: "crawlerDock",
};
export const ROBOT_SHOPS: Record<string, string> = {
  sprout: "solar",
  digger: "robotYard",
  drones: "droneHangar",
  mech: "mechWorks",
};
export const MARS_TERMINALS = { tanks: "upgrade", money: "lab", solar: "solar", robots: "solar", slots: "robotYard", garage: "garage" } as const;
// kind "both" pours soil and water at once (it fits either hand); reach: m from the feet its pour
// may land (economy.js DEFAULT_REACH otherwise); line: m of pour along the aim; ignore: grounds it
// pours on at full speed.
export type ToolDef = { kind: "soil" | "water" | "both"; radius: number; paint: number; use: number; reach?: number; line?: number; ignore?: string[] };
export const MARS_TOOLS: Record<string, ToolDef> = {
  canister: { kind: "soil", radius: 1.0, paint: 3.0, use: 0.075 },
  duckbill: { kind: "soil", radius: 1.45, paint: 3.3, use: 0.09 },
  dropper: { kind: "soil", radius: 1.9, paint: 3.6, use: 0.11 },
  blaster: { kind: "soil", radius: 2.6, paint: 4.0, use: 0.15 },
  can: { kind: "water", radius: 1.5, paint: 2.6, use: 0.065 },
  mister: { kind: "water", radius: 2.0, paint: 3.0, use: 0.08 },
  rainwand: { kind: "water", radius: 2.6, paint: 3.4, use: 0.1 },
  hydro: { kind: "water", radius: 3.3, paint: 3.8, use: 0.13 },
  mortar: { kind: "soil", radius: 3, paint: 3.2, use: 0.35, reach: 15 },
  sprinkler: { kind: "water", radius: 1.6, paint: 3.6, use: 0.3, reach: 10, line: 6 },
  mudcannon: { kind: "both", radius: 3, paint: 4.2, use: 0.4 },
  storm: { kind: "water", radius: 5, paint: 4.4, use: 0.6, ignore: ["ice"] },
  lance: { kind: "both", radius: 2.5, paint: 5, use: 0.7, reach: 10, line: 5, ignore: ["ash"] },
};
export const MARS_DISPENSERS = { soil: { x: -2.93, z: -0.95 }, water: { x: -2.93, z: 0.95 } } as const;
// Field refill spouts (client buildings.js), usable once their area has grown.
export const MARS_REFILLS: { kind: "soil" | "water"; area: string; x: number; z: number }[] = [
  { kind: "soil", area: "compost", x: -8, z: -121 },
  { kind: "water", area: "iceWell", x: 177, z: 8 },
  ...Object.entries(MARS_AREAS)
    .filter(([, a]) => a.refill)
    .map(([area, a]) => ({ kind: a.refill!, area, x: ((a.sq[0] + a.sq[1]) / 2) * 16, z: ((a.sq[2] + a.sq[3]) / 2) * 16 })),
];
// A refill counts within this many m of its spout (the client lets you use it from 3.6 m away,
// measured from the eye; plus slack for the pose arriving 10 times a second).
export const MARS_REFILL_RANGE = 6;
// Wallets (wallet.ts) are written at most this often while they change (and when a player goes).
export const MARS_WALLET_SAVE_MS = 5 * 1000;
// Saved XP bound.
export const MARS_XP_MAX = 1e9;
// Stroke checks (MarsRoom `pour`): the aim may be at most this far past the brush's reach from the
// player's last pose (slack for the pose arriving 10 times a second); one stroke covers
// at most MARS_STROKE_MAX_DT s; strokes may add up to the real time passed, with this much banked.
export const MARS_REACH_SLACK = 4;
export const MARS_STROKE_MAX_DT = 0.1;
export const MARS_POUR_BANK_SECONDS = 1;
// Strokes in one `pour` message.
export const MARS_STROKES_MAX = 64;
