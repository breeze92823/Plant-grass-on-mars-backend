import { schema, t, type SchemaType } from "@colyseus/schema";

// The lobby's live roster: who is on the station and where to draw them. Durable records live in
// Mongo (src/db.ts).
export const PlayerState = schema(
  {
    username: t.string().default(""), // client-reported Bloxity displayName/username, not validated
    uid: t.string().default(""), // verified Boxity account id ("" = guest): chat bubbles find them by it
    emote: t.string().default(""), // "<emote id>:<server ms it started>", "" = none
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none)
    // Presence (presence.ts, `pose` / `setAvatar`): what the others draw.
    x: t.float64().default(0), // feet position, lobby metres
    y: t.float64().default(0),
    z: t.float64().default(0),
    yaw: t.float32().default(0), // heading, rad
    speed: t.float32().default(0), // m/s
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, skin }, "" = default
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// One lobby launch pad's party (party.ts). Server-authoritative: clients only ask (party* messages).
//   free -> reserved (leader picking a Mars) -> open (guests join) -> launching (countdown) -> free
export const PartyPad = schema(
  {
    state: t.string().default("free"), // free | reserved | open | launching
    members: t.array("string"), // sessionIds, [0] = the leader
    mars: t.int8().default(-1), // the picked Mars card (client MARS_LIST index), -1 = none yet
    endsAt: t.float64().default(0), // server epoch ms the current state's timer runs out (0 = free)
  },
  "PartyPad",
);
export type PartyPad = SchemaType<typeof PartyPad>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    pads: t.array(PartyPad), // the lobby's launch pads, PARTY_PADS of them (filled by WorldRoom)
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
