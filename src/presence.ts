import { AVATAR_MAX_LEN, POSE_BOUNDS } from "./constants.js";

// Presence: what the other clients need to draw a player (client lobby/remotes.js). Relayed through
// the roster as sent, only bounded here: it is client-authoritative and purely cosmetic.
type Posed = { x: number; y: number; z: number; yaw: number; speed: number };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// `pose` { x, y, z, yaw, speed }: feet position (lobby metres, or Mars-local ones), heading (rad)
// and ground speed (m/s).
export function applyPose(p: Posed, msg: unknown): void {
  if (!msg || typeof msg !== "object") return;
  const m = msg as Record<string, unknown>;
  const b = POSE_BOUNDS;
  if (finite(m.x)) p.x = clamp(m.x, -b.xyz, b.xyz);
  if (finite(m.y)) p.y = clamp(m.y, -b.xyz, b.xyz);
  if (finite(m.z)) p.z = clamp(m.z, -b.xyz, b.xyz);
  if (finite(m.yaw)) p.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
  if (finite(m.speed)) p.speed = clamp(m.speed, 0, b.speed);
}

// `emote` { id }: the Boxity emote this player started ("" = stopped), for the others to play.
export function applyEmote(p: { emote: string }, msg: unknown, now = Date.now()): void {
  const id = (msg as { id?: unknown })?.id;
  if (id === "") p.emote = "";
  else if (typeof id === "string" && /^[A-Za-z0-9]{1,32}$/.test(id)) p.emote = `${id}:${now}`;
}

// `setAvatar` { avatar }: the Bloxity look as an opaque JSON string ("" = default), length-capped.
export function applyAvatar(p: { avatar: string }, msg: unknown): void {
  const a = (msg as { avatar?: unknown })?.avatar;
  if (typeof a === "string" && a.length <= AVATAR_MAX_LEN) p.avatar = a;
}
