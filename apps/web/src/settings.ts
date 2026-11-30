/** Per-device preferences only. Never store gameplay or account state here. */
export const ACTIONS = ['forward', 'back', 'left', 'right', 'run', 'jump', 'interact'] as const;
export type Action = (typeof ACTIONS)[number];

export interface Settings {
  sensitivity: number;
  renderScale: number;
  reducedEffects: boolean;
  /** Shown to other players. The server sanitises it again. */
  name: string;
  bindings: Record<Action, string>;
}

const KEY = 'genz.settings.v1';

export const defaults = (): Settings => ({
  sensitivity: 1,
  renderScale: 1,
  reducedEffects: false,
  name: '',
  bindings: {
    forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
    run: 'ShiftLeft', jump: 'Space', interact: 'KeyE',
  },
});

export function loadSettings(): Settings {
  const base = defaults();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    if (!saved) return base;
    const within = (v: unknown, lo: number, hi: number, fallback: number) =>
      typeof v === 'number' && v >= lo && v <= hi ? v : fallback;
    for (const action of ACTIONS) {
      const code = saved.bindings?.[action];
      if (typeof code === 'string') base.bindings[action] = code;
    }
    base.sensitivity = within(saved.sensitivity, 0.3, 2.5, base.sensitivity);
    base.renderScale = within(saved.renderScale, 0.5, 1, base.renderScale);
    base.reducedEffects = saved.reducedEffects === true;
    if (typeof saved.name === 'string') base.name = saved.name.slice(0, 16);
  } catch {
    // Storage unavailable or corrupt: use defaults.
  }
  return base;
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Non-essential preference; ignore.
  }
}
