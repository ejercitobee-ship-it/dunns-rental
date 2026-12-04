// Vendor-name consolidation for the 1099 tracker. Expense vendor names are free
// text entered from several places (manual entry, handyman auto-expense, vendor
// invoice forms, imports), so the same vendor can appear under slightly
// different spellings (Fernado vs Fernando Penida, or Benito vs Benito Juarez).
// These helpers group look-alike names so the office can merge them into one
// canonical name. The logic is pure and runs in the UI; the merge itself is a
// backend UPDATE given an explicit from/to list the user confirms.

export interface VendorRow {
  name: string;
  count: number;
  total: number;
}

export interface VendorGroup {
  /** Suggested canonical name (the highest-spend, most complete variant). */
  canonical: string;
  members: VendorRow[];
  total: number;
  count: number;
}

/** Normalize a vendor name for comparison: lowercased, punctuation stripped,
 *  internal whitespace collapsed, trimmed. Used only for matching, never for
 *  display. */
export function normalizeVendor(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,/#!$%^&*;:{}=\-_`~()'"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Levenshtein edit distance between two strings (iterative, one row of state). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prevDiag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(
        prev[j] + 1,                                   // deletion
        prev[j - 1] + 1,                               // insertion
        prevDiag + (a[i - 1] === b[j - 1] ? 0 : 1),    // substitution
      );
      prevDiag = tmp;
    }
  }
  return prev[b.length];
}

/** Whether two normalized names are similar enough to be the same vendor. */
export function namesLikelySame(aNorm: string, bNorm: string): boolean {
  if (!aNorm || !bNorm) return false;
  if (aNorm === bNorm) return true;
  // Whole-word prefix catches a first-name-only entry: "benito" vs "benito juarez".
  if (bNorm.startsWith(aNorm + ' ') || aNorm.startsWith(bNorm + ' ')) return true;
  // Small typo tolerance, scaled to length. Very short names (<=4 chars) get no
  // tolerance, so genuinely different ones like "Ace" vs "Abe" stay apart.
  const maxLen = Math.max(aNorm.length, bNorm.length);
  const threshold = maxLen <= 4 ? 0 : maxLen <= 7 ? 1 : 2;
  return levenshtein(aNorm, bNorm) <= threshold;
}

/**
 * Group vendor rows into clusters of likely-same names via union-find over
 * pairwise similarity. Only clusters with 2+ members are returned, sorted by
 * total spend. Within a group the suggested canonical is the highest-spend
 * name, with the longer (more complete) name winning ties. The office reviews
 * each group and can drop members before merging, so a loose match is a
 * suggestion, not an automatic change.
 */
export function suggestVendorGroups(vendors: VendorRow[]): VendorGroup[] {
  const n = vendors.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number) => { parent[find(a)] = find(b); };

  const norms = vendors.map(v => normalizeVendor(v.name));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (namesLikelySame(norms[i], norms[j])) union(i, j);
    }
  }

  const clusters = new Map<number, VendorRow[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root)!.push(vendors[i]);
  }

  const groups: VendorGroup[] = [];
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => b.total - a.total || b.name.length - a.name.length);
    groups.push({
      canonical: sorted[0].name,
      members: sorted,
      total: members.reduce((s, m) => s + m.total, 0),
      count: members.reduce((s, m) => s + m.count, 0),
    });
  }
  groups.sort((a, b) => b.total - a.total);
  return groups;
}
