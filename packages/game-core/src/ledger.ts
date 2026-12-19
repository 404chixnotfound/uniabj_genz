/**
 * Append-only virtual-cash ledger. Balance is always derived from entries, never stored on its own.
 * Whole numbers only. Every change carries an idempotency key: replaying a key is a no-op, never a second credit.
 * Virtual coins are not Naira and have no cash-out; see the master prompt, section 7.
 */
export interface LedgerEntry {
  readonly seq: number;
  /** Simulation seconds when the entry was made. */
  readonly t: number;
  readonly amount: number;
  readonly reason: string;
  readonly key: string;
  /** Balance after this entry. */
  readonly balance: number;
}

export interface Ledger {
  /** Balance before the first retained entry. Older entries are folded into this when the ledger is trimmed. */
  readonly opening: number;
  readonly nextSeq: number;
  readonly entries: readonly LedgerEntry[];
}

export const MAX_AMOUNT = 1_000_000_000;
export const MAX_BALANCE = 1_000_000_000_000;
const MAX_TEXT = 80;

export type LedgerFailure = 'invalid' | 'duplicate' | 'insufficient' | 'limit';
export type LedgerResult =
  | { ok: true; ledger: Ledger; entry: LedgerEntry }
  | { ok: false; code: LedgerFailure };

export const emptyLedger = (): Ledger => ({ opening: 0, nextSeq: 1, entries: [] });

export function balanceOf(ledger: Ledger): number {
  const last = ledger.entries[ledger.entries.length - 1];
  return last ? last.balance : ledger.opening;
}

const validText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT;

/**
 * Add one entry. Fails (and changes nothing) when the key was already used, when a debit would overdraw,
 * or when the input is not a plain non-zero whole number within limits.
 * `maxEntries` trims the oldest entries into `opening`; keys of trimmed entries can no longer be detected as duplicates.
 */
export function appendEntry(
  ledger: Ledger,
  input: { amount: number; reason: string; key: string; t: number },
  maxEntries: number,
): LedgerResult {
  const { amount, reason, key, t } = input;
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_AMOUNT) return { ok: false, code: 'invalid' };
  if (!validText(reason) || !validText(key) || !Number.isFinite(t) || t < 0) return { ok: false, code: 'invalid' };
  if (ledger.entries.some((e) => e.key === key)) return { ok: false, code: 'duplicate' };
  const balance = balanceOf(ledger) + amount;
  if (balance < 0) return { ok: false, code: 'insufficient' };
  if (balance > MAX_BALANCE) return { ok: false, code: 'limit' };

  const entry: LedgerEntry = { seq: ledger.nextSeq, t, amount, reason, key, balance };
  let entries = [...ledger.entries, entry];
  let opening = ledger.opening;
  if (entries.length > maxEntries) {
    const drop = entries.length - maxEntries;
    opening = entries[drop - 1]!.balance;
    entries = entries.slice(drop);
  }
  return { ok: true, ledger: { opening, nextSeq: ledger.nextSeq + 1, entries }, entry };
}

/** True when sequence numbers, running balances and keys are all consistent. Used to reject damaged saves. */
export function verifyLedger(ledger: Ledger): boolean {
  if (!Number.isSafeInteger(ledger.opening) || ledger.opening < 0 || ledger.opening > MAX_BALANCE) return false;
  if (!Number.isSafeInteger(ledger.nextSeq) || ledger.nextSeq < 1 + ledger.entries.length) return false;
  const keys = new Set<string>();
  let balance = ledger.opening;
  let seq = ledger.nextSeq - ledger.entries.length;
  let lastT = 0;
  for (const e of ledger.entries) {
    if (e.seq !== seq++) return false;
    if (!Number.isSafeInteger(e.amount) || e.amount === 0 || Math.abs(e.amount) > MAX_AMOUNT) return false;
    if (!validText(e.reason) || !validText(e.key) || keys.has(e.key)) return false;
    if (!Number.isFinite(e.t) || e.t < lastT) return false;
    lastT = e.t;
    keys.add(e.key);
    balance += e.amount;
    if (balance < 0 || balance > MAX_BALANCE || e.balance !== balance) return false;
  }
  return true;
}
