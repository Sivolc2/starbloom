// Hotkey parsing: "Mod-Shift-x" style. Mod = Cmd on macOS, Ctrl elsewhere.
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export interface Hotkey { mod: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string }

export function parseHotkey(spec: string): Hotkey {
  const hk: Hotkey = { mod: false, ctrl: false, alt: false, shift: false, key: "" };
  let rest = spec;
  for (;;) {
    const m = /^(Mod|Ctrl|Control|Alt|Option|Shift|Cmd|Meta)-(?=.)/i.exec(rest);
    if (!m) break;
    const t = m[1].toLowerCase();
    if (t === "mod" || t === "cmd" || t === "meta") hk.mod = true;
    else if (t === "ctrl" || t === "control") hk.ctrl = true;
    else if (t === "alt" || t === "option") hk.alt = true;
    else hk.shift = true;
    rest = rest.slice(m[0].length);
  }
  hk.key = rest.toLowerCase();
  return hk;
}

const CODES: Record<string, string> = {
  "\\": "Backslash", "/": "Slash", ",": "Comma", ".": "Period", "[": "BracketLeft", "]": "BracketRight",
  "-": "Minus", "=": "Equal", ";": "Semicolon", "'": "Quote", "`": "Backquote",
};
const NAMES: Record<string, string> = {
  left: "arrowleft", right: "arrowright", up: "arrowup", down: "arrowdown", esc: "escape", space: " ", return: "enter",
};

function keyMatches(e: KeyboardEvent, key: string): boolean {
  if (key.length === 1) {
    if (/[a-z]/.test(key)) return e.code === "Key" + key.toUpperCase() || e.key.toLowerCase() === key;
    if (/[0-9]/.test(key)) return e.code === "Digit" + key || e.key === key;
    return e.code === CODES[key] || e.key === key;
  }
  return e.key.toLowerCase() === (NAMES[key] ?? key);
}

export function matchHotkey(e: KeyboardEvent, hk: Hotkey): boolean {
  const needMeta = isMac && hk.mod;
  const needCtrl = (!isMac && hk.mod) || hk.ctrl;
  return e.metaKey === needMeta && e.ctrlKey === needCtrl && e.altKey === hk.alt && e.shiftKey === hk.shift && keyMatches(e, hk.key);
}

export function formatHotkey(spec: string): string {
  const hk = parseHotkey(spec);
  const key = ({ arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", enter: "↵" } as Record<string, string>)[NAMES[hk.key] ?? hk.key] ?? hk.key.toUpperCase();
  if (isMac) return (hk.ctrl ? "⌃" : "") + (hk.alt ? "⌥" : "") + (hk.shift ? "⇧" : "") + (hk.mod ? "⌘" : "") + key;
  return [hk.mod || hk.ctrl ? "Ctrl" : "", hk.alt ? "Alt" : "", hk.shift ? "Shift" : "", key].filter(Boolean).join("+");
}
