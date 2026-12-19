/**
 * XP with a separate debt value. Level comes from `xp` only and is never below 1.
 * Losing XP first drains `xp`, then grows `debt` up to a cap; gains pay debt off first.
 * At most one of the two is above zero. Every change is logged with a reason the player can read.
 */
import type { LifeConfig } from '../../shared/src/life-config.ts';

export interface XpLogEntry {
  readonly seq: number;
  readonly t: number;
  /** Net change in (xp - debt). */
  readonly delta: number;
  readonly reason: string;
  readonly xp: number;
  readonly debt: number;
}

export interface XpState {
  readonly xp: number;
  readonly debt: number;
  readonly nextSeq: number;
  /** Most recent changes, oldest first. Trimmed to LOG_LIMIT. */
  readonly log: readonly XpLogEntry[];
  /** Per-source action times inside the repeat window, for diminishing returns. */
  readonly history: Readonly<Record<string, readonly number[]>>;
  /** Hour window for the wellbeing cap. */
  readonly window: { readonly index: number; readonly gained: number; readonly lost: number };
}

export const LOG_LIMIT = 50;

export const newXp = (): XpState => ({ xp: 0, debt: 0, nextSeq: 1, log: [], history: {}, window: { index: 0, gained: 0, lost: 0 } });

/** Level for an XP total. Always at least 1 and at most levels.length. */
export function levelOf(xp: number, levels: readonly number[]): number {
  let level = 1;
  for (let i = 1; i < levels.length; i++) if (xp >= levels[i]!) level = i + 1;
  return level;
}

export interface LevelProgress {
  level: number;
  /** XP earned inside the current level. */
  into: number;
  /** XP needed to finish the current level, or null at the top level. */
  needed: number | null;
}
export function levelProgress(xp: number, levels: readonly number[]): LevelProgress {
  const level = levelOf(xp, levels);
  const start = levels[level - 1]!;
  const next = levels[level];
  return { level, into: xp - start, needed: next === undefined ? null : next - start };
}

/** Change XP by `delta` (positive or negative whole number). Returns the new state and the net change made. */
export function changeXp(s: XpState, delta: number, reason: string, t: number, config: LifeConfig): { state: XpState; applied: number } {
  if (!Number.isInteger(delta) || delta === 0) return { state: s, applied: 0 };
  let xp = s.xp;
  let debt = s.debt;
  if (delta > 0) {
    const repay = Math.min(debt, delta);
    debt -= repay;
    xp += delta - repay;
  } else {
    const loss = -delta;
    const fromXp = Math.min(xp, loss);
    xp -= fromXp;
    debt = Math.min(config.xp.maxDebt, debt + (loss - fromXp));
  }
  const applied = xp - debt - (s.xp - s.debt);
  if (applied === 0) return { state: s, applied: 0 };
  const entry: XpLogEntry = { seq: s.nextSeq, t, delta: applied, reason, xp, debt };
  const log = [...s.log, entry].slice(-LOG_LIMIT);
  return { state: { ...s, xp, debt, nextSeq: s.nextSeq + 1, log }, applied };
}

/** Reward multiplier for repeating `key` inside the window: 1 the first time, then falling by `step` down to `floor`. */
export function repeatMultiplier(s: XpState, key: string, t: number, config: LifeConfig): number {
  const { windowSec, step, floor } = config.xp.diminish;
  const recent = (Object.hasOwn(s.history, key) ? s.history[key]! : []).filter((at) => t - at < windowSec).length;
  return Math.max(floor, 1 - step * recent);
}

/**
 * Award XP for a repeatable action. The action is counted even when the reward has shrunk to zero,
 * so spamming it inside the window cannot pay more than the first few completions.
 */
export function awardAction(
  s: XpState, key: string, base: number, reason: string, t: number, config: LifeConfig,
): { state: XpState; applied: number; multiplier: number } {
  const multiplier = repeatMultiplier(s, key, t, config);
  const old = Object.hasOwn(s.history, key) ? s.history[key]! : [];
  const recent = [...old.filter((at) => t - at < config.xp.diminish.windowSec), t];
  const counted: XpState = { ...s, history: { ...s.history, [key]: recent } };
  const amount = Math.round(base * multiplier);
  const text = multiplier < 1 ? `${reason} (repeated, reduced)` : reason;
  const { state, applied } = changeXp(counted, amount, text, t, config);
  return { state, applied, multiplier };
}

/** Wellbeing rule: +reward when all needs are good, -penalty when one is critical, each capped per hour. */
export function wellbeingChange(
  s: XpState, direction: 'gain' | 'loss', reason: string, t: number, config: LifeConfig,
): { state: XpState; applied: number } {
  const { reward, penalty, hourlyCap } = config.xp.wellbeing;
  const index = Math.floor(t / 3600);
  const window = s.window.index === index ? s.window : { index, gained: 0, lost: 0 };
  const used = direction === 'gain' ? window.gained : window.lost;
  const amount = Math.min(direction === 'gain' ? reward : penalty, Math.max(0, hourlyCap - used));
  const next = { ...s, window: direction === 'gain' ? { ...window, gained: window.gained + amount } : { ...window, lost: window.lost + amount } };
  if (amount === 0) return { state: next, applied: 0 };
  return changeXp(next, direction === 'gain' ? amount : -amount, reason, t, config);
}
