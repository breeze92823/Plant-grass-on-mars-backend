import { gameId, gameSlug, hosted, report } from "./boxity.js";

// Boxity events: the game declares what may change (knobs, each with a range it handles), Boxity
// sets values while an event runs, and this server applies them. Rewards go through reward();
// movement knobs are sent to the clients (`knobs`), which apply them on Mars.

const KNOBS = [
  { key: "moneyMultiplier", kind: "multiplier", group: "reward", role: "coins", label: "Money", describe: "Multiplies all money earned from squares, the solar farm and station rewards.", min: 1, max: 3, step: 0.5, tags: ["generous", "any"], visible: true },
  { key: "xpMultiplier", kind: "multiplier", group: "reward", role: "xp", label: "XP", describe: "Multiplies XP earned from finished squares.", min: 1, max: 2, step: 0.5, tags: ["generous", "any"], visible: true },
  { key: "moveSpeed", kind: "number", group: "rules", role: "moveSpeed", label: "Speed", describe: "How fast players move on Mars.", min: 1, max: 1.4, default: 1, tags: ["chaotic", "easier"], visible: true },
  { key: "jumpPower", kind: "number", group: "rules", role: "jumpPower", label: "Jump", describe: "How high players jump on Mars.", min: 1, max: 1.4, default: 1, tags: ["chaotic"], visible: true },
  { key: "gravity", kind: "number", group: "rules", role: "gravity", label: "Gravity", describe: "How strongly players fall on Mars; lower is floatier.", min: 0.6, max: 1, default: 1, tags: ["chaotic"], visible: true },
] as const;

export type KnobKey = (typeof KNOBS)[number]["key"];
export type Knobs = Record<KnobKey, number>;

const defaults = (): Knobs => ({ moneyMultiplier: 1, xpMultiplier: 1, moveSpeed: 1, jumpPower: 1, gravity: 1 });
let values = defaults();
export const knobs = (): Knobs => values;
export const knob = (key: KnobKey): number => values[key];
export const reward = (money: number): number => Math.round(money * values.moneyMultiplier);

// Boxity's answer, held inside the declared ranges.
export function applyKnobs(raw: Record<string, unknown> | undefined): void {
  const next = defaults();
  for (const k of KNOBS) {
    const v = raw?.[k.key];
    if (typeof v === "number" && Number.isFinite(v)) next[k.key] = Math.min(k.max, Math.max(k.min, v));
  }
  values = next;
}

export async function installEvents(): Promise<void> {
  if (!hosted()) return;
  await report(`/v1/game-events/hosted/${gameId()}/declare`, { gameSlug: gameSlug(), knobs: KNOBS });
  const poll = async () => {
    const res = await report(`/v1/game-events/hosted/${gameId()}/active?gameSlug=${encodeURIComponent(gameSlug())}`);
    if (res?.knobs) applyKnobs(res.knobs);
    setTimeout(poll, Math.max(30, Number(res?.pollSeconds) || 60) * 1000).unref();
  };
  void poll();
}
