import { DAILY_SHARES, REWARD_FLOOR, SPIN_WEDGES } from "./constants.js";
import { TOOLS, levelFor } from "./economy.js";

// Station Rewards pay Mars money only (never tools or XP: those come from a player's own work).
// Amounts follow the player's Level: a "payday" is the price of the dearest hand tool that Level
// may buy, and each reward is a share of it. The client is sent the dollar amounts.

export function payday(xp: number): number {
  const level = levelFor(xp);
  return Math.max(REWARD_FLOOR, ...Object.values(TOOLS).filter((t) => t.level <= level).map((t) => t.price));
}
export const rewardMoney = (share: number, xp: number): number => Math.round(share * payday(xp));

export const dailyMoney = (xp: number): number[] => DAILY_SHARES.map((share) => rewardMoney(share, xp));
// Each wedge with its prize and its chance (%), which the wheel shows.
export const wheelMoney = (xp: number) => SPIN_WEDGES.map((w) => ({ id: w.id, money: rewardMoney(w.share, xp), chance: w.weight }));
