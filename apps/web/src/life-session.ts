/** Owns the single-player life state in the browser: runs the rules, feeds the HUD, saves and loads. */
import type { Interactable } from '../../../packages/shared/src/world.ts';
import type { LifeConfig } from '../../../packages/shared/src/life-config.ts';
import {
  advance, buyItem, cancelActivity, describeEvent, newLife, startActivity, summarize, useItem,
  type ActionResult, type LifeEvent, type LifeState,
} from '../../../packages/game-core/src/life.ts';
import { parseLifeSave, serializeLife } from '../../../packages/game-core/src/save.ts';
import { createHud, type Tone } from './hud.ts';
import { createPanels } from './panels.ts';
import { SAVE_KEY, backUpUnreadable, clearSave, readSave, writeSave } from './save.ts';

const el = (id: string) => document.getElementById(id)!;
const AUTOSAVE_MS = 15_000;
const STARTUP_GRACE_MS = 2000;
/// Same cap as the movement loop: a background tab does not catch up a long gap.
const MAX_FRAME_SEC = 0.25;

export interface FrameInput {
  ms: number;
  /** False while a dialog is open or the connection is not ready: nothing advances. */
  running: boolean;
  /** The player is pushing the movement controls. */
  moving: boolean;
  nearby: Interactable | null;
  /** The use key or button was pressed this frame. */
  interact: boolean;
}
export interface FrameOutput {
  prompt: string | null;
  message: string | null;
}

const toneOf = (e: LifeEvent): Tone => {
  if (e.kind === 'warn') return 'warn';
  if (e.kind === 'xp' || e.kind === 'cash') return e.delta > 0 ? 'gain' : 'loss';
  return 'info';
};

export function createLifeSession(config: LifeConfig, onDialogOpen: () => void) {
  const hud = createHud(config);
  let state: LifeState = newLife(config);
  let notice = '';

  const loaded = readSave();
  if (loaded.kind === 'data') {
    const parsed = parseLifeSave(loaded.data, config);
    if (parsed) state = parsed;
    else {
      backUpUnreadable();
      notice = 'Your saved game could not be read, so a new one was started. The old data was kept as a backup.';
    }
  } else if (loaded.kind === 'corrupt') {
    backUpUnreadable();
    notice = 'Your saved game could not be read, so a new one was started. The old data was kept as a backup.';
  }

  // Another tab writing the same save would silently overwrite this one, so the older tab stops saving.
  // A reload makes the dying page write its last save just as this page starts; that event must not lock us.
  const bornAt = performance.now();
  let locked = false;
  window.addEventListener('storage', (e) => {
    if (e.key !== SAVE_KEY || locked || performance.now() - bornAt < STARTUP_GRACE_MS) return;
    locked = true;
    el('savestate').textContent = 'This game is open in another tab. This tab will not save.';
  });

  const save = () => {
    if (locked) return;
    if (!writeSave(serializeLife(state))) el('savestate').textContent = 'Could not save: browser storage is unavailable or full.';
  };
  let sinceSave = 0;
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && save());
  window.addEventListener('pagehide', save);

  const show = (events: readonly LifeEvent[]) => {
    for (const e of events) hud.push(describeEvent(e, config.currency.name), toneOf(e));
    // Anything that changed money, items or XP is worth keeping right away.
    if (events.some((e) => e.kind === 'cash' || e.kind === 'xp' || e.kind === 'item')) save();
  };
  const apply = (result: ActionResult): ActionResult => {
    if (result.ok) {
      state = result.state;
      show(result.events);
    } else {
      hud.push(result.message, 'warn');
    }
    return result;
  };

  const panels = createPanels(config, onDialogOpen, {
    state: () => state,
    buy: (shopId, itemId, qty) => {
      const result = buyItem(state, config, shopId, itemId, qty);
      if (result.ok) {
        state = result.state;
        show(result.events);
      }
      return result;
    },
    use: (itemId) => {
      const result = useItem(state, config, itemId);
      if (result.ok) {
        state = result.state;
        show(result.events);
      }
      return result;
    },
  });
  el('open-bag').onclick = () => panels.openBag();

  el('new-game').onclick = () => {
    if (!confirm('Erase this character and start a new game? This cannot be undone.')) return;
    clearSave();
    state = newLife(config);
    locked = false;
    el('savestate').textContent = '';
    panels.closeAll();
    save();
    hud.push('New game started.', 'info');
  };

  let doingAt: string | null = null;
  const publish = () => {
    // Read-only snapshot for automated browser checks.
    const s = summarize(state, config);
    el('view').dataset.life = JSON.stringify({
      t: state.t, coins: s.coins, level: s.level, xp: s.xp, debt: s.debt, doing: state.doing?.activity ?? null,
      needs: Object.fromEntries(Object.entries(state.needs).map(([k, v]) => [k, Math.round(v)])),
      items: state.inventory,
    });
  };

  if (notice) hud.push(notice, 'warn');
  else if (state.t > 0) hud.push('Saved game loaded.', 'info');
  save();

  return {
    isPaused: () => panels.isOpen(),
    frame(input: FrameInput): FrameOutput {
      const out: FrameOutput = { prompt: null, message: null };
      hud.tick(input.ms);

      if (input.running) {
        const result = advance(state, Math.min(input.ms / 1000, MAX_FRAME_SEC), config);
        state = result.state;
        show(result.events);
        sinceSave += input.ms;
        if (sinceSave >= AUTOSAVE_MS) {
          sinceSave = 0;
          save();
        }
      }

      // Walking away from the spot, or any movement, abandons the activity without reward.
      if (state.doing && (input.moving || input.nearby?.id !== doingAt)) {
        apply(cancelActivity(state));
        doingAt = null;
      }

      const near = input.nearby;
      if (state.doing) {
        const def = config.activities.find((a) => a.id === state.doing!.activity)!;
        const remaining = state.doing.endsAt - state.t - state.acc;
        hud.activity(def.label, Math.max(0, remaining), 1 - remaining / def.durationSec);
      } else {
        hud.activity(null);
        if (near) out.prompt = near.prompt;
      }

      if (input.interact && near && input.running && !state.doing) {
        const action = near.action;
        if (action?.type === 'activity') {
          if (apply(startActivity(state, config, action.id)).ok) doingAt = near.id;
        } else if (action?.type === 'shop') {
          panels.openShop(action.id);
        } else {
          out.message = near.message;
        }
      }

      hud.render(state);
      publish();
      return out;
    },
    /** For tests and later server hand-off: the current serialisable snapshot. */
    snapshot: () => serializeLife(state),
  };
}
export type LifeSession = ReturnType<typeof createLifeSession>;
