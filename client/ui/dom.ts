// Tiny DOM helpers.
type Child = Node | string | null | undefined | false;
type Attrs = Record<string, unknown> | null;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = String(v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): ((...a: A) => void) & { cancel(): void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  const d = (...a: A) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export const lower = (s: string) => s.toLowerCase();

export function folderOf(p: string): string { return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""; }
export function joinP(...parts: string[]): string { return parts.filter(Boolean).join("/"); }
export function nameOf(p: string): string { return p.split("/").pop() ?? p; }
export function stripMd(p: string): string { return p.replace(/\.md$/i, ""); }
export function extOf(p: string): string { const m = /\.([A-Za-z0-9]+)$/.exec(p); return m ? m[1].toLowerCase() : ""; }

/** Highlight positions in a label as <mark> spans. */
export function highlighted(text: string, positions: number[] | undefined): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!positions || !positions.length) { frag.append(text); return frag; }
  const set = new Set(positions);
  let buf = ""; let inMark = false;
  const flush = () => {
    if (!buf) return;
    if (inMark) frag.append(h("mark", null, buf)); else frag.append(buf);
    buf = "";
  };
  for (let i = 0; i < text.length; i++) {
    const m = set.has(i);
    if (m !== inMark) { flush(); inMark = m; }
    buf += text[i];
  }
  flush();
  return frag;
}

export function formatDate(d: Date, fmt: string): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const map: Record<string, string> = {
    YYYY: String(d.getFullYear()), YY: pad(d.getFullYear() % 100), MMMM: months[d.getMonth()], MMM: months[d.getMonth()].slice(0, 3),
    MM: pad(d.getMonth() + 1), DD: pad(d.getDate()), dddd: days[d.getDay()], ddd: days[d.getDay()].slice(0, 3),
    M: String(d.getMonth() + 1), D: String(d.getDate()), H: String(d.getHours()), HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()),
  };
  return fmt.replace(/YYYY|YY|MMMM|MMM|MM|DD|dddd|ddd|HH|mm|ss|M|D|H/g, (t) => map[t]);
}
