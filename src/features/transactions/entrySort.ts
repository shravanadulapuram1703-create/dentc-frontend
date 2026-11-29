import type { EntryRow } from './transactionsModel';

/** Transactions Entry grid columns that can be sorted — each is an `EntryRow` field. */
export type EntrySortKey =
  | 'pm'
  | 'date'
  | 'patient'
  | 'office'
  | 'apply_to'
  | 'code'
  | 'tooth'
  | 'surface'
  | 'description'
  | 'bill'
  | 'provider'
  | 'est_pat'
  | 'est_ins'
  | 'amount';

/** `null` = the default order (procedures, then payments, then adjustments, as loaded). */
export type EntrySort = { key: EntrySortKey; dir: 'asc' | 'desc' } | null;

const textCollator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

/** "MM/DD/YYYY" → sortable number (YYYYMMDD); anything else → null. */
function dateKey(display: string): number | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(display.trim());
  if (!m) return null;
  return Number(m[3]) * 10000 + Number(m[1]) * 100 + Number(m[2]);
}

/**
 * Sort rows by one column. Blank values always sink to the bottom; ties keep the
 * default (loaded) order so the result is stable.
 */
export function sortEntryRows(rows: EntryRow[], sort: EntrySort): EntryRow[] {
  if (!sort) return rows;
  const { key, dir } = sort;
  const sign = dir === 'asc' ? 1 : -1;
  const index = new Map(rows.map((r, i) => [r, i]));
  const value = (r: EntryRow): string | number | null => {
    switch (key) {
      case 'pm':
        return r.pm ? 1 : 0;
      case 'date':
        return dateKey(r.date);
      case 'est_pat':
      case 'est_ins':
      case 'amount':
        return r[key];
      default: {
        const v = (r[key] ?? '').trim();
        return v === '' ? null : v;
      }
    }
  };
  return [...rows].sort((a, b) => {
    const tie = (index.get(a) ?? 0) - (index.get(b) ?? 0);
    const va = value(a);
    const vb = value(b);
    if (va == null && vb == null) return tie;
    if (va == null) return 1;
    if (vb == null) return -1;
    const cmp =
      typeof va === 'number' && typeof vb === 'number' ? va - vb : textCollator.compare(String(va), String(vb));
    return cmp !== 0 ? cmp * sign : tie;
  });
}
