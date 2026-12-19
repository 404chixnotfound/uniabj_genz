/** Heads-up display: level, XP, coins, needs, activity progress and a short feed of what just changed. */
import { NEEDS, type LifeConfig, type Need } from '../../../packages/shared/src/life-config.ts';
import { summarize, type LifeState } from '../../../packages/game-core/src/life.ts';
import { needLabel } from '../../../packages/game-core/src/needs.ts';

const el = (id: string) => document.getElementById(id)!;
const FEED_MAX = 5;
const FEED_MS = 6000;

export type Tone = 'gain' | 'loss' | 'warn' | 'info';

export function createHud(config: LifeConfig) {
  const root = el('life');
  const bar = () => {
    const track = document.createElement('div');
    track.className = 'bar';
    const fill = document.createElement('i');
    track.append(fill);
    return { track, fill };
  };
  const row = (className: string) => {
    const r = document.createElement('div');
    r.className = className;
    return r;
  };

  const level = row('level');
  const levelText = document.createElement('span');
  const xpBar = bar();
  const xpText = document.createElement('span');
  level.append(levelText, xpBar.track, xpText);
  const debt = row('debt');
  debt.hidden = true;
  const wallet = row('wallet');
  const walletLabel = document.createElement('span');
  walletLabel.textContent = config.currency.name;
  const walletValue = document.createElement('b');
  wallet.append(walletLabel, walletValue);

  const meters = new Map<Need, { box: HTMLElement; fill: HTMLElement; value: HTMLElement }>();
  const meterBox = document.createElement('div');
  meterBox.className = 'meters';
  for (const need of NEEDS) {
    const box = row('meter');
    box.setAttribute('role', 'meter');
    box.setAttribute('aria-label', needLabel(need));
    box.setAttribute('aria-valuemin', '0');
    box.setAttribute('aria-valuemax', '100');
    const label = document.createElement('span');
    label.textContent = needLabel(need);
    const b = bar();
    const value = document.createElement('span');
    value.className = 'n';
    box.append(label, b.track, value);
    meterBox.append(box);
    meters.set(need, { box, fill: b.fill, value });
  }
  root.replaceChildren(level, debt, wallet, meterBox);

  const doing = el('doing');
  const doingText = document.createElement('span');
  const doingBar = bar();
  doing.replaceChildren(doingText, doingBar.track);
  const feed = el('feed');
  const lines: { node: HTMLElement; left: number }[] = [];
  let key = '';

  return {
    render(state: LifeState) {
      const s = summarize(state, config);
      const critical = config.xp.wellbeing.criticalAtOrBelow;
      const parts = [s.level, s.into, s.needed, s.debt, s.coins, ...NEEDS.map((n) => Math.round(state.needs[n]))];
      const next = parts.join('|');
      if (next === key) return;
      key = next;
      levelText.textContent = `Lv ${s.level}`;
      xpBar.fill.style.width = `${s.needed === null ? 100 : Math.min(100, (s.into / s.needed) * 100)}%`;
      xpText.textContent = s.needed === null ? `${s.xp} XP` : `${s.into}/${s.needed} XP`;
      debt.hidden = s.debt === 0;
      debt.textContent = `XP debt: ${s.debt} (new XP pays it off first)`;
      walletValue.textContent = String(s.coins);
      for (const need of NEEDS) {
        const m = meters.get(need)!;
        const v = Math.round(state.needs[need]);
        m.fill.style.width = `${v}%`;
        m.value.textContent = v <= critical ? `${v} !` : String(v);
        m.box.classList.toggle('low', v <= critical);
        m.box.setAttribute('aria-valuenow', String(v));
      }
    },
    /** Progress of the running activity, or null to hide it. */
    activity(label: string | null, remainingSec = 0, fraction = 0) {
      doing.hidden = label === null;
      if (label === null) return;
      doingText.textContent = `${label} · ${Math.ceil(remainingSec)} s · move to cancel`;
      doingBar.fill.style.width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
    },
    push(text: string, tone: Tone) {
      const node = document.createElement('li');
      node.className = tone;
      node.textContent = text;
      feed.append(node);
      lines.push({ node, left: FEED_MS });
      while (lines.length > FEED_MAX) lines.shift()!.node.remove();
    },
    tick(ms: number) {
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        line.left -= ms;
        if (line.left <= 0) {
          line.node.remove();
          lines.splice(i, 1);
        }
      }
    },
  };
}
export type Hud = ReturnType<typeof createHud>;
