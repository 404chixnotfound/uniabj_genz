/** Settings dialog, including key remapping. */
import { ACTIONS, defaults, saveSettings, type Action, type Settings } from './settings.ts';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const keyName = (code: string) => code.replace(/^(Key|Digit)/, '');

export function createMenu(settings: Settings, onOpen: () => void) {
  const dialog = el<HTMLDialogElement>('menu');
  const sensitivity = el<HTMLInputElement>('sensitivity');
  const quality = el<HTMLSelectElement>('quality');
  const reduced = el<HTMLInputElement>('reduced');
  const name = el<HTMLInputElement>('name');
  const list = el('bindings');
  let waiting: Action | null = null;

  const draw = () => {
    sensitivity.value = String(settings.sensitivity);
    quality.value = String(settings.renderScale);
    reduced.checked = settings.reducedEffects;
    name.value = settings.name;
    list.replaceChildren(
      ...ACTIONS.map((action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = action;
        button.textContent = `${action}: ${waiting === action ? 'press a key' : keyName(settings.bindings[action])}`;
        button.onclick = () => {
          waiting = action;
          draw();
        };
        return button;
      }),
    );
  };

  window.addEventListener('keydown', (e) => {
    if (!waiting) return;
    e.preventDefault();
    if (e.code !== 'Escape') {
      // Swap on conflict so every action keeps a unique key.
      const other = ACTIONS.find((a) => settings.bindings[a] === e.code);
      if (other) settings.bindings[other] = settings.bindings[waiting];
      settings.bindings[waiting] = e.code;
      saveSettings(settings);
    }
    waiting = null;
    draw();
  }, true);

  sensitivity.oninput = () => {
    settings.sensitivity = Number(sensitivity.value);
    saveSettings(settings);
  };
  quality.onchange = () => {
    settings.renderScale = Number(quality.value);
    saveSettings(settings);
  };
  reduced.onchange = () => {
    settings.reducedEffects = reduced.checked;
    saveSettings(settings);
  };
  name.oninput = () => {
    settings.name = name.value.slice(0, 16);
    saveSettings(settings);
  };
  el('reset').onclick = () => {
    Object.assign(settings, defaults());
    saveSettings(settings);
    draw();
  };
  el('open-menu').onclick = () => {
    onOpen();
    draw();
    dialog.showModal();
  };
  dialog.addEventListener('close', () => (waiting = null));

  return { isOpen: () => dialog.open };
}
