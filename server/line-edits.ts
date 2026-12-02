// Small text edits the task / move-line routes need. Pure string functions.

const TASK = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)(.)(\][ \t]+)(.*)$/;
const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;

/** True if the line is the one the client saw: the whole line, or a task line whose text equals `text`. */
export function lineMatches(raw: string | undefined, text: string): boolean {
  if (raw === undefined) return false;
  const line = raw.replace(/\r$/, "");
  const t = text.trim();
  if (line.trim() === t) return true;
  const m = TASK.exec(line);
  return !!m && m[4].trim() === t;
}

/** Tick or untick the task on `line`. Returns null when that line is not a task with this text. */
export function setTaskDone(src: string, line: number, text: string, done: boolean): string | null {
  const lines = src.split("\n");
  const raw = lines[line];
  if (raw === undefined) return null;
  const cr = raw.endsWith("\r") ? "\r" : "";
  const m = TASK.exec(cr ? raw.slice(0, -1) : raw);
  if (!m || m[4].trim() !== text.trim()) return null;
  lines[line] = m[1] + (done ? "x" : " ") + m[3] + m[4] + cr;
  return lines.join("\n");
}

export function removeLine(src: string, line: number): string {
  const lines = src.split("\n");
  lines.splice(line, 1);
  return lines.join("\n");
}

/** Add a line to the end of the text, or at the end of the section under `heading` (created if missing). */
export function insertLine(src: string, text: string, heading?: string): string {
  const crlf = src.includes("\r\n");
  const eol = crlf ? "\r\n" : "\n";
  const lines = src.split("\n");
  const cr = crlf ? "\r" : "";
  if (heading) {
    const want = heading.replace(/^#+\s*/, "").trim().toLowerCase();
    const h = lines.findIndex((l) => {
      const m = HEADING.exec(l.replace(/\r$/, ""));
      return !!m && m[2].trim().toLowerCase() === want;
    });
    if (h >= 0) {
      const level = HEADING.exec(lines[h].replace(/\r$/, ""))![1].length;
      let end = lines.length;
      for (let i = h + 1; i < lines.length; i++) {
        const m = HEADING.exec(lines[i].replace(/\r$/, ""));
        if (m && m[1].length <= level) { end = i; break; }
      }
      let at = h + 1;
      for (let i = end - 1; i > h; i--) if (lines[i].trim() !== "") { at = i + 1; break; }
      lines.splice(at, 0, text + cr);
      return lines.join("\n");
    }
    const base = src === "" || src.endsWith("\n") ? src : src + eol;
    return base + (base ? eol : "") + "## " + heading.replace(/^#+\s*/, "").trim() + eol + text + eol;
  }
  const base = src === "" || src.endsWith("\n") ? src : src + eol;
  return base + text + eol;
}
