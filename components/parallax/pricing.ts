/**
 * Price-skimming preview math (mirrors ReportAccess.priceAt):
 * price(k) = max(floor, start · (1 − decayBps/10000)^k), k = whole steps since finalization.
 * The chain is authoritative; the detail page reads the published schedule with priceAt.
 */

export interface ScheduleTerms {
  startPrice: bigint;
  floorPrice: bigint;
  decayBps: number;
  stepSeconds: number;
}

const BPS = BigInt(10000);
const MAX_STEPS = 64;

export function priceAtStep(t: ScheduleTerms, step: number): bigint {
  let price = t.startPrice;
  const keep = BPS - BigInt(Math.max(0, Math.min(10000, t.decayBps)));
  for (let k = 0; k < step && price > t.floorPrice; k++) price = (price * keep) / BPS;
  return price > t.floorPrice ? price : t.floorPrice;
}

/** Number of steps until the price first reaches the floor (capped). */
export function stepsToFloor(t: ScheduleTerms): number {
  if (t.decayBps <= 0 || t.startPrice <= t.floorPrice) return 0;
  for (let k = 1; k <= MAX_STEPS; k++) if (priceAtStep(t, k) <= t.floorPrice) return k;
  return MAX_STEPS;
}

export interface ScheduleRow {
  step: number;
  offsetSec: number;
  price: bigint;
  /** Reimbursed to the funder so far if one reader buys at every step up to this one. */
  reimbursed: bigint;
  funderNet: bigint;
  /** Paid beyond the bounty (goes to afterReimbursementTo / the winner's owner). */
  toOther: bigint;
}

/** One reader per step, from the first step through the floor (plus one floor row). */
export function buildSchedule(t: ScheduleTerms, bounty: bigint, maxRows = 12): ScheduleRow[] {
  const count = Math.min(maxRows, stepsToFloor(t) + 1);
  const prices = Array.from({ length: count }, (_, k) => priceAtStep(t, k));
  return scheduleFromPrices(prices, t.stepSeconds, bounty);
}

/** Rows for a list of per-step prices (e.g. read from ReportAccess.priceAt), one reader per step. */
export function scheduleFromPrices(prices: bigint[], stepSeconds: number, bounty: bigint): ScheduleRow[] {
  let paid = BigInt(0);
  return prices.map((price, k) => {
    paid += price;
    const reimbursed = paid < bounty ? paid : bounty;
    return { step: k, offsetSec: k * stepSeconds, price, reimbursed, funderNet: bounty - reimbursed, toOther: paid - reimbursed };
  });
}
