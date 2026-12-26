import { describe, expect, it } from 'vitest';

import { parseReach, REACH_SIZES, REACH_TEXT_CAP } from './reach';

describe('parseReach — shape checked, text capped and defused', () => {
  it.each(REACH_SIZES)('keeps a complete entry of size %s', (size) => {
    expect(parseReach({ evidence: 'src/a.ts:3', extra: 1, size, who: 'Anyone who opens the list.' })).toEqual({
      evidence: 'src/a.ts:3', size, who: 'Anyone who opens the list.',
    });
  });

  it.each([
    ['an unknown size', { evidence: 'e', size: 'many', who: 'w' }],
    ['no size', { evidence: 'e', who: 'w' }],
    ['no evidence', { size: 'all', who: 'w' }],
    ['a blank who', { evidence: 'e', size: 'all', who: ' \n ' }],
    ['a non-string who', { evidence: 'e', size: 'all', who: 3 }],
    ['an array', []],
    ['a string', 'all'],
    ['null', null],
  ])('refuses %s', (_name, v) => {
    expect(parseReach(v)).toBeNull();
  });

  it('caps each text and makes its markup inert', () => {
    const r = parseReach({ evidence: '<!-- x -->\nsrc/a.ts:3', size: 'some', who: 'w'.repeat(900) });
    expect(r?.who).toHaveLength(REACH_TEXT_CAP);
    expect(r?.evidence).toBe('<\\!-- x --> src/a.ts:3');
  });
});
