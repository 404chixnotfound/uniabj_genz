import { parseWorld } from '../../shared/src/world.ts';
import { parseLifeConfig, type LifeConfig } from '../../shared/src/life-config.ts';
import worldData from '../../../apps/web/content/world.dev.json' with { type: 'json' };
import lifeData from '../../../apps/web/content/life.dev.json' with { type: 'json' };
import { advance, type LifeState } from '../src/life.ts';

export const world = parseWorld(worldData);
/** A fresh copy of the dev balance so a test can change numbers without touching the others. */
export const loadConfig = (edit?: (raw: any) => void): LifeConfig => {
  const raw = structuredClone(lifeData) as any;
  edit?.(raw);
  return parseLifeConfig(raw, world);
};
export const config = loadConfig();

/** Run `seconds` of simulation in quarter-second frames (exact in binary, so no float drift). */
export function run(state: LifeState, seconds: number, cfg: LifeConfig = config): LifeState {
  let s = state;
  for (let i = 0; i < seconds * 4; i++) s = advance(s, 0.25, cfg).state;
  return s;
}
