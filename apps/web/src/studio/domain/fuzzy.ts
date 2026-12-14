/**
 * A tiny hand-rolled fuzzy matcher for the command palette — no dependency needed.
 *
 * It does a subsequence match (every query character appears, in order) and scores matches so the
 * ranking feels keyboard-first: contiguous runs and word-boundary hits (start of string, or after a
 * space/`-`/`_`/`:`/`.`/`/`) score higher, and earlier matches beat later ones. An empty query
 * matches everything with score 0 so the palette can show its default list.
 */
export interface FuzzyResult {
  matched: boolean;
  score: number;
  /** Indices in the target that the query matched, for optional highlighting. */
  indices: number[];
}

const NON_MATCH: FuzzyResult = { matched: false, score: 0, indices: [] };
const BOUNDARY = /[\s\-_:./]/;

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text[index - 1] ?? "";
  return BOUNDARY.test(previous);
}

export function fuzzyMatch(query: string, target: string): FuzzyResult {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return { matched: true, score: 0, indices: [] };
  const haystack = target.toLowerCase();

  let score = 0;
  let streak = 0;
  let cursor = 0;
  const indices: number[] = [];

  for (let q = 0; q < trimmed.length; q += 1) {
    const needle = trimmed[q];
    let found = -1;
    for (let i = cursor; i < haystack.length; i += 1) {
      if (haystack[i] === needle) {
        found = i;
        break;
      }
    }
    if (found === -1) return NON_MATCH;

    let bonus = 1;
    const previousIndex = indices.length > 0 ? indices[indices.length - 1] : undefined;
    if (previousIndex !== undefined && found === previousIndex + 1) {
      streak += 1;
      bonus += streak;
    } else {
      streak = 0;
    }
    if (isBoundary(target, found)) bonus += 3;
    // Earlier matches are slightly preferred so "sa" ranks "Save" above "Scenarios".
    bonus += Math.max(0, 2 - found * 0.05);

    score += bonus;
    indices.push(found);
    cursor = found + 1;
  }

  return { matched: true, score, indices };
}
