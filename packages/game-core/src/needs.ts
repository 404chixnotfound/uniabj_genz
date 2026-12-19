/** Character needs: five meters from 0 to 100. Game attributes only, not health or medical advice. */
import { DECAYING_NEEDS, NEEDS, type LifeConfig, type Need, type NeedDelta, type NeedLevels } from '../../shared/src/life-config.ts';

export type Needs = Readonly<NeedLevels>;

const clamp = (v: number) => Math.min(100, Math.max(0, v));

/** Needs that, at zero, start to hurt health. Happiness at zero does not (it costs XP through the wellbeing rule). */
const HEALTH_RISK: readonly Need[] = ['hygiene', 'hunger', 'energy'];

export function applyNeeds(needs: Needs, delta: NeedDelta): Needs {
  const next = { ...needs };
  for (const n of NEEDS) {
    const d = delta[n];
    if (d !== undefined && Number.isFinite(d)) next[n] = clamp(next[n] + d);
  }
  return next;
}

/** One step of passive change. Rates are per minute in config. */
export function decayNeeds(needs: Needs, config: LifeConfig, seconds: number): Needs {
  const next = { ...needs };
  for (const n of DECAYING_NEEDS) next[n] = clamp(next[n] - (config.needs.decayPerMinute[n] * seconds) / 60);
  const { lossPerMinute, recoverPerMinute, recoverAbove } = config.needs.health;
  if (HEALTH_RISK.some((n) => next[n] <= 0)) {
    next.health = clamp(next.health - (lossPerMinute * seconds) / 60);
  } else if (DECAYING_NEEDS.every((n) => next[n] >= recoverAbove)) {
    next.health = clamp(next.health + (recoverPerMinute * seconds) / 60);
  }
  return next;
}

/** First need that is below the required minimum, or null when all minimums are met. */
export function firstUnmet(needs: Needs, minimums: NeedDelta): Need | null {
  for (const n of NEEDS) {
    const min = minimums[n];
    if (min !== undefined && needs[n] < min) return n;
  }
  return null;
}

export function lowestNeed(needs: Needs): Need {
  let worst: Need = NEEDS[0];
  for (const n of NEEDS) if (needs[n] < needs[worst]) worst = n;
  return worst;
}

export const needLabel = (n: Need): string => n.charAt(0).toUpperCase() + n.slice(1);
