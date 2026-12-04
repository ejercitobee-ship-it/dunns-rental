import { describe, it, expect } from 'vitest';
import {
  normalizeVendor,
  levenshtein,
  namesLikelySame,
  suggestVendorGroups,
  type VendorRow,
} from './vendors';

describe('normalizeVendor', () => {
  it('lowercases, strips punctuation, and collapses whitespace', () => {
    expect(normalizeVendor('  Fernando   Penida.')).toBe('fernando penida');
    expect(normalizeVendor("O'Brien & Sons, LLC")).toBe('o brien sons llc');
  });
});

describe('levenshtein', () => {
  it('is zero for identical strings', () => {
    expect(levenshtein('benito', 'benito')).toBe(0);
  });
  it('counts a single-character typo as distance 1', () => {
    expect(levenshtein('fernado', 'fernando')).toBe(1);
  });
});

describe('namesLikelySame', () => {
  it('matches a one-letter typo on a long name', () => {
    expect(namesLikelySame(normalizeVendor('Fernado Penida'), normalizeVendor('Fernando Penida'))).toBe(true);
  });
  it('matches a first-name-only entry against the full name', () => {
    expect(namesLikelySame(normalizeVendor('Benito'), normalizeVendor('Benito Juarez'))).toBe(true);
  });
  it('keeps two genuinely different vendors apart', () => {
    expect(namesLikelySame(normalizeVendor('ACE Plumbing'), normalizeVendor('Comcast'))).toBe(false);
  });
  it('does not over-merge two short but different names', () => {
    expect(namesLikelySame(normalizeVendor('Ace'), normalizeVendor('Abe'))).toBe(false);
  });
});

describe('suggestVendorGroups', () => {
  const vendors: VendorRow[] = [
    { name: 'Fernando Penida', count: 3, total: 1500 },
    { name: 'Fernado Penida', count: 1, total: 400 },
    { name: 'Benito Juarez', count: 2, total: 900 },
    { name: 'Benito', count: 1, total: 200 },
    { name: 'Comcast', count: 4, total: 600 },
  ];

  it('groups look-alike names and leaves singletons out', () => {
    const groups = suggestVendorGroups(vendors);
    expect(groups).toHaveLength(2);
    // Highest-spend group (Fernando) comes first.
    const names = groups.map(g => g.members.map(m => m.name).sort());
    expect(names[0]).toEqual(['Fernado Penida', 'Fernando Penida']);
    expect(names[1]).toEqual(['Benito', 'Benito Juarez']);
  });

  it('suggests the highest-spend variant as the canonical name', () => {
    const groups = suggestVendorGroups(vendors);
    expect(groups[0].canonical).toBe('Fernando Penida');
    expect(groups[1].canonical).toBe('Benito Juarez');
  });

  it('totals the spend and count across the group', () => {
    const groups = suggestVendorGroups(vendors);
    expect(groups[0].total).toBe(1900);
    expect(groups[0].count).toBe(4);
  });

  it('returns nothing when every vendor is distinct', () => {
    const distinct: VendorRow[] = [
      { name: 'Comcast', count: 1, total: 100 },
      { name: 'ACE Plumbing', count: 1, total: 200 },
      { name: 'City Water', count: 1, total: 300 },
    ];
    expect(suggestVendorGroups(distinct)).toHaveLength(0);
  });
});
