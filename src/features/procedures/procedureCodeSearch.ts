// ONE matcher for every "add procedure" code table (Transactions / Ledger,
// Treatment Plan, Restorative chart, Appointment picker, Setup pickers).
//
// Plain `description.toLowerCase().includes(query)` failed for ordinary input:
//   • word order / gaps   "composite posterior" vs "resin-based composite - one surface, posterior"
//   • punctuation         "resin based" vs "resin-based", "crown pfm" vs "crown - porcelain/ceramic"
//   • number words        "1 surface" vs "one surface"
//   • extra spaces / case / accents in legacy rows, and null descriptions (crashed the filter)
// Here a query matches when EVERY word of it appears somewhere in the text, after both
// sides are normalised the same way.

const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th',
};

/** Lower-case, strip accents and punctuation, collapse spaces, number words → digits. */
export function normalizeSearchText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => NUMBER_WORDS[w] ?? w)
    .join(' ');
}

function tokens(query: string | null | undefined): string[] {
  return normalizeSearchText(query).split(' ').filter(Boolean);
}

/**
 * True when every word of `query` occurs in `text` (any order, partial words allowed,
 * so "post" finds "posterior"). An empty query matches everything.
 */
export function textMatches(text: string | null | undefined, query: string | null | undefined): boolean {
  const words = tokens(query);
  if (words.length === 0) return true;
  const hay = normalizeSearchText(text);
  if (!hay) return false;
  const compact = hay.replace(/ /g, '');
  return words.every((w) => hay.includes(w) || compact.includes(w));
}

/** Code / user-code match: case- and punctuation-insensitive substring ("d 2391" finds "D2391"). */
export function codeMatches(code: string | null | undefined, query: string | null | undefined): boolean {
  const q = normalizeSearchText(query).replace(/ /g, '');
  if (!q) return true;
  return normalizeSearchText(code).replace(/ /g, '').includes(q);
}

export interface ProcedureSearchable {
  code: string;
  description?: string | null;
  legacy_code?: string | null;
}

export interface ProcedureSearchFilters {
  code?: string;
  user_code?: string;
  description?: string;
}

/** The "Add Procedure By" Code / User Code / Description boxes, all applied together. */
export function matchesProcedureFilters(c: ProcedureSearchable, f: ProcedureSearchFilters): boolean {
  return (
    codeMatches(c.code, f.code) &&
    codeMatches(c.legacy_code, f.user_code) &&
    textMatches(c.description, f.description)
  );
}

/** True when any procedure filter box has text in it. */
export function hasProcedureFilter(f: ProcedureSearchFilters): boolean {
  return Boolean(f.code?.trim() || f.user_code?.trim() || f.description?.trim());
}

/** Single search box: matches the code, the user (legacy) code, or the description words. */
export function matchesProcedureQuery(c: ProcedureSearchable, query: string | null | undefined): boolean {
  if (!tokens(query).length) return true;
  return (
    codeMatches(c.code, query) ||
    codeMatches(c.legacy_code, query) ||
    // Description words, optionally mixed with a code word ("D2391 composite").
    textMatches(`${c.code} ${c.legacy_code ?? ''} ${c.description ?? ''}`, query)
  );
}
