/** Local save slot for the single-player life simulation. Separate from settings and from the account. */
const KEY = 'genz.save.v1';
const BAD_KEY = 'genz.save.v1.bad';

export type Loaded = { kind: 'none' } | { kind: 'data'; data: unknown } | { kind: 'corrupt' };

export function readSave(): Loaded {
  let text: string | null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    return { kind: 'none' };
  }
  if (text === null) return { kind: 'none' };
  try {
    return { kind: 'data', data: JSON.parse(text) as unknown };
  } catch {
    return { kind: 'corrupt' };
  }
}

/** Keep one copy of unreadable data so it is not silently destroyed by the next save. */
export function backUpUnreadable(): void {
  try {
    const text = localStorage.getItem(KEY);
    if (text !== null) localStorage.setItem(BAD_KEY, text);
  } catch {
    // Nothing more can be done.
  }
}

/** Returns false when the browser refused (private mode, full storage). */
export function writeSave(data: unknown): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function clearSave(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Ignore.
  }
}

export const SAVE_KEY = KEY;
