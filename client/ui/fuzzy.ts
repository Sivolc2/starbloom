// Small fuzzy matcher for the palette and switcher: substring first, then ordered subsequence.
export interface FuzzyResult { score: number; positions: number[] }

const isBoundary = (t: string, i: number) => i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]);

/** Lower-case and drop accents one character at a time, so match positions still index the original text. */
const fold = (s: string) => s.toLowerCase().replace(/[\u00c0-\u024f]/g, (c) => c.normalize("NFD")[0]);

export function fuzzyMatch(query: string, text: string): FuzzyResult | null {
  const q = fold(query.trim());
  if (!q) return { score: 0, positions: [] };
  const t = fold(text);
  const at = t.indexOf(q);
  if (at >= 0) {
    const positions = Array.from({ length: q.length }, (_, i) => at + i);
    return { score: 100 + (isBoundary(t, at) ? 20 : 0) - at * 0.5 - t.length * 0.05 + (t === q ? 50 : 0), positions };
  }
  const qs = q.replace(/\s+/g, "");
  const positions: number[] = [];
  let ti = 0; let score = 0; let prev = -2;
  for (let qi = 0; qi < qs.length; qi++) {
    const c = qs[qi];
    let found = -1;
    // Prefer a word boundary within a short lookahead, else the next occurrence.
    for (let j = ti; j < t.length; j++) if (t[j] === c) { if (found < 0) found = j; if (isBoundary(t, j)) { found = j; break; } if (j - found > 6) break; }
    if (found < 0) return null;
    positions.push(found);
    score += 1 + (found === prev + 1 ? 3 : 0) + (isBoundary(t, found) ? 4 : 0) - Math.min(3, (found - ti) * 0.2);
    prev = found; ti = found + 1;
  }
  return { score: score - t.length * 0.03, positions };
}

export const fuzzyScore = (q: string, text: string): number | null => fuzzyMatch(q, text)?.score ?? null;
