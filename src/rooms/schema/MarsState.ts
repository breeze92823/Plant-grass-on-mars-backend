import { schema, t, type SchemaType } from "@colyseus/schema";

// One player on a Mars (MarsRoom.ts): who they are and where to draw them. Positions are
// Mars-local metres (the client's MARS grid: the landing pad is 0, 0).
export const MarsPlayer = schema(
  {
    username: t.string().default(""),
    uid: t.string().default(""), // verified Boxity account id ("" = guest): chat bubbles find them by it
    emote: t.string().default(""), // "<emote id>:<server ms it started>", "" = none
    pfp: t.string().default(""),
    host: t.boolean().default(false), // owns this planet
    level: t.int16().default(1), // their Level (economy.js), from XP the room keeps
    x: t.float64().default(0),
    y: t.float64().default(0),
    z: t.float64().default(0),
    yaw: t.float32().default(0),
    speed: t.float32().default(0),
    avatar: t.string().default(""), // Bloxity look JSON, "" = default (presence.ts)
    ride: t.string().default(""), // the vehicle they ride (economy.js VEHICLES id), "" = on foot
  },
  "MarsPlayer",
);
export type MarsPlayer = SchemaType<typeof MarsPlayer>;

// A robot at work (MarsRoom.ts robots): its owner's sessionId, kind (economy.js ROBOTS), where it
// is (Mars-local m) and whether it is pouring right now.
export const MarsRobot = schema(
  {
    owner: t.string().default(""),
    kind: t.string().default(""),
    x: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    pouring: t.boolean().default(false),
  },
  "MarsRobot",
);
export type MarsRobot = SchemaType<typeof MarsRobot>;

export const MarsState = schema(
  {
    players: t.map(MarsPlayer), // keyed by sessionId
    robots: t.map(MarsRobot), // keyed by "<owner sessionId>:<n>"
    mars: t.int8().default(0), // the client MARS_LIST index
    hostName: t.string().default(""), // whose planet this is
    host: t.string().default(""), // the host's sessionId while they are here, "" = gone
    closingAt: t.float64().default(0), // server epoch ms the room closes (the host left), 0 = open
  },
  "MarsState",
);
export type MarsState = SchemaType<typeof MarsState>;
