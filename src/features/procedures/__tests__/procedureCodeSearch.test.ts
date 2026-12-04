import { describe, expect, it } from 'vitest';
import {
  codeMatches,
  matchesProcedureFilters,
  matchesProcedureQuery,
  normalizeSearchText,
  textMatches,
} from '../procedureCodeSearch';

const COMPOSITE = 'Resin-based composite - one surface, posterior';
const PFM = 'Crown - porcelain fused to high noble metal';

describe('procedureCodeSearch', () => {
  it('normalises case, punctuation, spaces and number words', () => {
    expect(normalizeSearchText('  Resin-based   COMPOSITE - One surface ')).toBe('resin based composite 1 surface');
    expect(normalizeSearchText(null)).toBe('');
  });

  it('matches description words in any order', () => {
    expect(textMatches(COMPOSITE, 'composite posterior')).toBe(true);
    expect(textMatches(COMPOSITE, 'posterior composite')).toBe(true);
    expect(textMatches(PFM, 'crown porcelain')).toBe(true);
    expect(textMatches(PFM, 'crown noble metal')).toBe(true);
  });

  it('ignores punctuation and number-word differences', () => {
    expect(textMatches(COMPOSITE, 'resin based')).toBe(true);
    expect(textMatches(COMPOSITE, 'resinbased')).toBe(true);
    expect(textMatches(COMPOSITE, '1 surface')).toBe(true);
    expect(textMatches('Resin-based composite - 2 surfaces, posterior', 'two surfaces')).toBe(true);
  });

  it('matches partial words and is case-insensitive', () => {
    expect(textMatches(COMPOSITE, 'COMP POST')).toBe(true);
    expect(textMatches(COMPOSITE, 'anterior')).toBe(false);
  });

  it('treats an empty query as match-all and a null description as no match', () => {
    expect(textMatches(COMPOSITE, '   ')).toBe(true);
    expect(textMatches(null, 'crown')).toBe(false);
    expect(textMatches(undefined, '')).toBe(true);
  });

  it('matches codes ignoring case and spaces', () => {
    expect(codeMatches('D2391', 'd2391')).toBe(true);
    expect(codeMatches('D2391', 'd 239')).toBe(true);
    expect(codeMatches(null, 'x')).toBe(false);
    expect(codeMatches(null, '')).toBe(true);
  });

  it('applies the Code / User Code / Description boxes together', () => {
    const c = { code: 'D2391', legacy_code: '2391A', description: COMPOSITE };
    expect(matchesProcedureFilters(c, { description: 'posterior composite' })).toBe(true);
    expect(matchesProcedureFilters(c, { code: 'D23', description: 'composite' })).toBe(true);
    expect(matchesProcedureFilters(c, { code: 'D27', description: 'composite' })).toBe(false);
    expect(matchesProcedureFilters(c, { user_code: '2391a' })).toBe(true);
  });

  it('single-box query matches code, user code, description or a mix', () => {
    const c = { code: 'D2391', legacy_code: '2391A', description: COMPOSITE };
    expect(matchesProcedureQuery(c, 'd2391')).toBe(true);
    expect(matchesProcedureQuery(c, 'posterior composite')).toBe(true);
    expect(matchesProcedureQuery(c, 'D2391 composite')).toBe(true);
    expect(matchesProcedureQuery(c, 'crown')).toBe(false);
  });
});
