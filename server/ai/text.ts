// Tokenising for TF-IDF: unicode-aware words, lowercase, small English stopword list, light stemming.
const STOP = new Set((
  "a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing " +
  "down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me " +
  "more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the " +
  "their theirs them themselves then there these they this those through to too under until up us very was we were what when where which while " +
  "who whom why will with would you your yours yourself yourselves im ive id dont didnt isnt wasnt got get gets getting today day one two felt feel feeling feels lot really bit much many still even also went made make need want like"
).split(/\s+/));

export function stem(w: string): string {
  if (w.length <= 3 || !/^[a-z]+$/.test(w)) return w;
  const undouble = (s: string) => (/([^aeiouls])\1$/.test(s) ? s.slice(0, -1) : s);
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("ness") && w.length > 6) return w.slice(0, -4);
  if (w.endsWith("ment") && w.length > 6) return w.slice(0, -4);
  if (w.endsWith("ing") && w.length > 5) return undouble(w.slice(0, -3));
  if (w.endsWith("ed") && w.length > 4) return undouble(w.slice(0, -2));
  if (w.endsWith("ly") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("es") && w.length > 4 && /(?:ch|sh|x|z|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) return w.slice(0, -1);
  return w;
}

/** Surface forms seen for each stem, so terms can be shown readably ("energi" -> "energy"). */
export class Surface {
  private m = new Map<string, Map<string, number>>();
  note(stemmed: string, surface: string) {
    if (stemmed === surface) return;
    let x = this.m.get(stemmed);
    if (!x) this.m.set(stemmed, (x = new Map()));
    x.set(surface, (x.get(surface) ?? 0) + 1);
  }
  show(stemmed: string): string {
    const x = this.m.get(stemmed);
    if (!x) return stemmed;
    let best = stemmed, n = 0;
    for (const [s, c] of x) if (c > n || (c === n && s.length < best.length)) { best = s; n = c; }
    return best;
  }
}

export const surface = new Surface();

export function tokenize(text: string): string[] {
  const out: string[] = [];
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const w of words) {
    if (w.length < 2 || STOP.has(w) || /^\d+$/.test(w)) continue;
    const s = stem(w);
    if (STOP.has(s)) continue;
    surface.note(s, w);
    out.push(s);
  }
  return out;
}
