/** Shop and bag dialogs. They only ask the session to act; prices, rules and results come from game-core. */
import type { ItemDef, LifeConfig, NeedDelta } from '../../../packages/shared/src/life-config.ts';
import { summarize, type ActionResult, type LifeState } from '../../../packages/game-core/src/life.ts';
import { balanceOf } from '../../../packages/game-core/src/ledger.ts';
import { countOf, slotsUsed } from '../../../packages/game-core/src/inventory.ts';
import { needLabel } from '../../../packages/game-core/src/needs.ts';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const LIST_MAX = 12;

export interface PanelApi {
  state(): LifeState;
  buy(shopId: string, itemId: string, qty: number): ActionResult;
  use(itemId: string): ActionResult;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text; // Always textContent: names and reasons are data, never markup.
  if (className) node.className = className;
  return node;
}

const effectText = (needs: NeedDelta) =>
  Object.entries(needs).map(([n, d]) => `${needLabel(n as never)} ${d! > 0 ? '+' : ''}${d}`).join(', ');

export function createPanels(config: LifeConfig, onOpen: () => void, api: PanelApi) {
  const shop = el<HTMLDialogElement>('shop');
  const bag = el<HTMLDialogElement>('bag');
  let shopId: string | null = null;

  const itemOf = (id: string): ItemDef => config.items.find((i) => i.id === id)!;

  const drawShop = (message = '') => {
    const def = config.shops.find((s) => s.id === shopId);
    if (!def) return;
    const state = api.state();
    const coins = balanceOf(state.ledger);
    const list = h('ul', '', 'rows');
    for (const entry of def.stock) {
      const item = itemOf(entry.item);
      const li = h('li');
      const info = h('span', item.name);
      if (item.use) info.append(h('small', ` ${effectText(item.use.needs)}`));
      const buy = h('button', `Buy ${entry.price}`);
      buy.type = 'button';
      buy.disabled = coins < entry.price;
      if (buy.disabled) buy.title = `Not enough ${config.currency.name}`;
      buy.onclick = () => {
        const result = api.buy(def.id, entry.item, 1);
        drawShop(result.ok ? `Bought ${item.name}.` : result.message);
      };
      li.append(info, buy);
      list.append(li);
    }
    const status = h('p', message, 'status');
    status.setAttribute('role', 'status');
    const close = h('button', 'Close');
    close.value = 'close';
    const form = document.createElement('form');
    form.method = 'dialog';
    form.append(close);
    shop.replaceChildren(
      h('h2', def.name),
      h('p', `${config.currency.name}: ${coins} · Bag: ${slotsUsed(state.inventory, config.items)}/${config.inventory.slots} slots`),
      list,
      status,
      h('p', 'Dev fixture. Prices are placeholders. Coins are virtual game currency, not money.', 'note'),
      form,
    );
  };

  const drawBag = (message = '') => {
    const state = api.state();
    const s = summarize(state, config);

    const items = h('ul', '', 'rows');
    const owned = config.items.filter((i) => countOf(state.inventory, i.id) > 0);
    if (owned.length === 0) items.append(h('li', 'Empty. Buy food and soap at the shop.'));
    for (const item of owned) {
      const li = h('li');
      const info = h('span', `${item.name} ×${countOf(state.inventory, item.id)}`);
      if (item.use) info.append(h('small', ` ${effectText(item.use.needs)}`));
      li.append(info);
      if (item.use) {
        const use = h('button', 'Use');
        use.type = 'button';
        use.onclick = () => {
          const result = api.use(item.id);
          drawBag(result.ok ? `Used ${item.name}.` : result.message);
        };
        li.append(use);
      }
      items.append(li);
    }

    const cash = h('ul', '', 'rows ledger');
    const entries = state.ledger.entries.slice(-LIST_MAX).reverse();
    for (const e of entries) {
      const li = h('li');
      li.append(h('span', e.reason), h('span', `${e.amount > 0 ? '+' : ''}${e.amount} → ${e.balance}`, e.amount > 0 ? 'gain' : 'loss'));
      cash.append(li);
    }

    const xp = h('ul', '', 'rows ledger');
    if (state.xp.log.length === 0) xp.append(h('li', 'No XP changes yet.'));
    for (const e of state.xp.log.slice(-LIST_MAX).reverse()) {
      const li = h('li');
      li.append(h('span', e.reason), h('span', `${e.delta > 0 ? '+' : ''}${e.delta} XP`, e.delta > 0 ? 'gain' : 'loss'));
      xp.append(li);
    }

    const status = h('p', message, 'status');
    status.setAttribute('role', 'status');
    const close = h('button', 'Close');
    const form = document.createElement('form');
    form.method = 'dialog';
    form.append(close);
    const level = s.needed === null ? `Level ${s.level} (top level)` : `Level ${s.level}: ${s.into}/${s.needed} XP to next`;
    bag.replaceChildren(
      h('h2', 'Bag'),
      h('h3', `Items (${slotsUsed(state.inventory, config.items)}/${config.inventory.slots} slots)`),
      items,
      status,
      h('h3', `${config.currency.name}: ${s.coins}`),
      cash,
      h('h3', 'Why did my XP change?'),
      h('p', s.debt > 0 ? `${level}. XP debt ${s.debt}: new XP pays it off first. Level never drops below 1.` : level),
      xp,
      h('p', 'Meters are game attributes, not health advice. Saved on this device only; not server-verified, so it will not count for rankings.', 'note'),
      form,
    );
  };

  return {
    openShop(id: string) {
      shopId = id;
      onOpen();
      drawShop();
      shop.showModal();
    },
    openBag() {
      onOpen();
      drawBag();
      bag.showModal();
    },
    isOpen: () => shop.open || bag.open,
    /** Close dialogs, for example after a new game. */
    closeAll() {
      if (shop.open) shop.close();
      if (bag.open) bag.close();
    },
  };
}
