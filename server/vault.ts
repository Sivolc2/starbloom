// The vault on disk: scanning, path safety, atomic writes, an in-memory content cache and index,
// and a debounced recursive watcher. Everything that mutates files goes through here.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { parseNote } from "../core/parse.ts";
import { VaultIndex } from "../core/vault-index.ts";
import { DEFAULT_CONFIG } from "../core/types.ts";
import type { StarbloomConfig, ChangeEvent, FileEntry, FileKind, IndexedNote, VaultSnapshot } from "../core/types.ts";

export class HttpError extends Error {
  status: number;
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const IGNORED_DIRS = new Set(["node_modules"]);
/** First path segments nobody may write to through the API (compared lower-case: macOS is case-insensitive). */
const PROTECTED = new Set([".obsidian", ".git", ".trash", ".starbloom"]);
/** First path segments nobody may read through the API either. */
const UNREADABLE = new Set([".git"]);
const MAX_NOTE_BYTES = 10 * 1024 * 1024;

const ATTACHMENT_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "ico", "pdf",
  "mp3", "wav", "ogg", "m4a", "flac", "mp4", "webm", "mov", "mkv",
]);

export function kindOf(p: string): FileKind {
  const ext = p.slice(p.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "md") return "note";
  if (ext === "canvas") return "canvas";
  return ATTACHMENT_EXT.has(ext) ? "attachment" : "other";
}

const isHidden = (name: string) => name.startsWith(".") || IGNORED_DIRS.has(name);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Deep-merge plain objects; arrays and scalars in `over` replace those in `base`. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = deepMerge(out[k], v);
  }
  return out as T;
}

export class Vault {
  /** Set from the --allow-vault-plugins CLI flag. A vault's own config can never turn plugins on. */
  allowVaultPlugins = false;
  /** Real (symlink-resolved) absolute vault root. */
  root: string;
  name: string;
  index = new VaultIndex();
  config: StarbloomConfig = structuredClone(DEFAULT_CONFIG);
  private contents = new Map<string, string>();
  private folders = new Set<string>();
  private listeners = new Set<(e: ChangeEvent) => void>();
  private changeCallbacks: ((path: string) => void)[] = [];
  private watcher: fs.FSWatcher | null = null;
  private pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.root = fs.realpathSync.native(root);
    this.name = path.basename(this.root);
  }

  // ---------- lifecycle ----------

  async init() {
    await this.loadConfig();
    const notes: IndexedNote[] = [];
    const files: FileEntry[] = [];
    await this.scanDir("", notes, files);
    this.index.load(notes, files);
  }

  private async scanDir(rel: string, notes: IndexedNote[], files: FileEntry[]) {
    const abs = path.join(this.root, rel);
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return; }
    if (rel) this.folders.add(rel);
    for (const e of entries) {
      if (isHidden(e.name)) continue;
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) await this.scanDir(childRel, notes, files);
      else if (e.isFile() || e.isSymbolicLink()) {
        const loaded = await this.loadFile(childRel);
        if (!loaded) continue;
        files.push(loaded.file);
        if (loaded.note) notes.push(loaded.note);
      }
    }
  }

  /** Read one file into the cache; returns its entry (and parsed note). Null if unreadable or outside the vault. */
  private async loadFile(rel: string): Promise<{ file: FileEntry; note?: IndexedNote } | null> {
    const abs = path.join(this.root, rel);
    try {
      const st = await fsp.stat(abs);
      if (!st.isFile()) return null;
      if (!(await this.insideRoot(abs))) return null;
      const realTop = path.relative(this.root, await fsp.realpath(abs)).split(path.sep)[0].toLowerCase();
      if (PROTECTED.has(realTop) || UNREADABLE.has(realTop)) return null;
      const file: FileEntry = { path: rel, kind: kindOf(rel), size: st.size, mtime: Math.floor(st.mtimeMs) };
      if (file.kind !== "note" || st.size > MAX_NOTE_BYTES) return { file: { ...file, kind: file.kind === "note" ? "other" : file.kind } };
      const src = await fsp.readFile(abs, "utf8");
      this.contents.set(rel, src);
      const note: IndexedNote = { ...parseNote(rel, src), mtime: file.mtime, ctime: Math.floor(st.birthtimeMs || st.ctimeMs), size: st.size };
      return { file, note };
    } catch {
      return null;
    }
  }

  async loadConfig(): Promise<StarbloomConfig> {
    let stored: unknown = {};
    try { stored = JSON.parse(await fsp.readFile(path.join(this.root, ".starbloom", "config.json"), "utf8")); } catch { /* none yet */ }
    this.config = deepMerge(structuredClone(DEFAULT_CONFIG), stored);
    this.config.allowVaultPlugins = this.allowVaultPlugins;
    return this.config;
  }

  async updateConfig(partial: unknown): Promise<StarbloomConfig> {
    if (!isPlainObject(partial)) throw new HttpError(400, "config must be an object");
    return this.exclusive(async () => {
      let stored: unknown = {};
      try { stored = JSON.parse(await fsp.readFile(path.join(this.root, ".starbloom", "config.json"), "utf8")); } catch { /* none yet */ }
      const next = deepMerge(isPlainObject(stored) ? stored : {}, partial) as Record<string, unknown>;
      delete next.allowVaultPlugins; // runtime-only, from the CLI flag
      await fsp.mkdir(path.join(this.root, ".starbloom"), { recursive: true });
      await this.atomicWrite(path.join(this.root, ".starbloom", "config.json"), JSON.stringify(next, null, 2) + "\n");
      await this.loadConfig();
      this.emit({ type: "config", config: this.config });
      return this.config;
    });
  }

  snapshot(): VaultSnapshot {
    return {
      name: this.name,
      config: this.config,
      notes: this.index.allNotes(),
      files: [...this.index.files.values()].sort((a, b) => a.path.localeCompare(b.path)),
      folders: [...this.folders].sort(),
    };
  }

  content(rel: string): string | undefined {
    return this.contents.get(rel);
  }

  /** Run `fn` after all earlier exclusive operations: mutations never interleave. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---------- events ----------

  subscribe(cb: (e: ChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  onChange(cb: (path: string) => void) {
    this.changeCallbacks.push(cb);
  }

  private emit(e: ChangeEvent) {
    for (const l of this.listeners) { try { l(e); } catch { /* a dead client must not stop the rest */ } }
    if (e.type === "upsert" || e.type === "delete") {
      for (const cb of this.changeCallbacks) { try { cb(e.path); } catch { /* ignore */ } }
    }
  }

  // ---------- path safety ----------

  /**
   * Validate a vault-relative path from a request and return it normalised with its absolute location.
   * Rejects absolute paths, `..`, NUL, and (for writes) protected folders, with 400/403.
   * Symlinks are checked separately by `checkInside`.
   */
  safePath(input: unknown, opts: { write?: boolean; allowEmpty?: boolean } = {}): { rel: string; abs: string } {
    if (typeof input !== "string") throw new HttpError(400, "path required");
    if (input.includes("\0")) throw new HttpError(400, "invalid path");
    if (/^([\\/]|[a-zA-Z]:)/.test(input)) throw new HttpError(400, "absolute paths are not allowed");
    const segs = input.split(/[\\/]+/).filter((s) => s !== "");
    if (segs.some((s) => s === ".." || s === ".")) throw new HttpError(400, "invalid path");
    if (!segs.length && !opts.allowEmpty) throw new HttpError(400, "path required");
    const first = (segs[0] ?? "").toLowerCase();
    if (UNREADABLE.has(first)) throw new HttpError(403, "forbidden");
    if (opts.write && PROTECTED.has(first)) throw new HttpError(403, "writing to " + segs[0] + " is not allowed");
    const rel = segs.join("/");
    const abs = path.join(this.root, ...segs);
    return { rel, abs };
  }

  private async insideRoot(abs: string): Promise<boolean> {
    try {
      const real = await fsp.realpath(abs);
      return real === this.root || real.startsWith(this.root + path.sep);
    } catch {
      return false;
    }
  }

  /** Resolve symlinks on the deepest existing part of `abs`, make sure it is still inside the vault, and return the real location. */
  async checkInside(abs: string): Promise<string> {
    let probe = abs;
    for (;;) {
      try {
        const real = await fsp.realpath(probe);
        if (real === this.root || real.startsWith(this.root + path.sep)) return path.join(real, path.relative(probe, abs));
        throw new HttpError(403, "path escapes the vault");
      } catch (e) {
        if (e instanceof HttpError) throw e;
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw new HttpError(400, "invalid path");
        // A dangling symlink would also land here: never create through it.
        try {
          const l = await fsp.lstat(probe);
          if (l.isSymbolicLink()) throw new HttpError(403, "path escapes the vault");
        } catch (e2) { if (e2 instanceof HttpError) throw e2; }
        const parent = path.dirname(probe);
        if (parent === probe || probe === this.root) throw new HttpError(400, "invalid path");
        probe = parent;
      }
    }
  }

  /** safePath + symlink check in one call. */
  async resolveSafe(input: unknown, opts: { write?: boolean; allowEmpty?: boolean } = {}): Promise<{ rel: string; abs: string }> {
    const p = this.safePath(input, opts);
    const real = await this.checkInside(p.abs);
    // A symlink (or case variant) must not reach a protected folder that safePath only sees by name.
    const top = path.relative(this.root, real).split(path.sep)[0].toLowerCase();
    if (UNREADABLE.has(top)) throw new HttpError(403, "forbidden");
    if (opts.write && PROTECTED.has(top)) throw new HttpError(403, "writing to " + top + " is not allowed");
    return p;
  }

  // ---------- file operations ----------

  async stat(abs: string): Promise<fs.Stats | null> {
    try { return await fsp.stat(abs); } catch { return null; }
  }

  async atomicWrite(abs: string, data: string | Uint8Array) {
    let target = abs;
    try { target = await fsp.realpath(abs); } catch { /* new file */ }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await this.checkInside(path.dirname(target));
    const tmp = path.join(path.dirname(target), "." + path.basename(target) + ".starbloom-" + randomBytes(4).toString("hex"));
    try {
      await fsp.writeFile(tmp, data);
      await fsp.rename(tmp, target);
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw e;
    }
  }

  /** Write a note (or any text file) and update cache, index and subscribers. Returns the new mtime. */
  async writeText(rel: string, text: string): Promise<number> {
    const abs = path.join(this.root, rel);
    await this.atomicWrite(abs, text);
    const entry = await this.syncPath(rel, true);
    return entry ? entry.mtime : Date.now();
  }

  /** Compare disk to our index for one path and bring the index, cache and subscribers up to date. */
  async syncPath(rel: string, force = false): Promise<FileEntry | null> {
    const abs = path.join(this.root, rel);
    let lst: fs.Stats | null = null;
    try { lst = await fsp.lstat(abs); } catch { /* gone */ }
    if (!lst) return this.forget(rel);
    if (lst.isDirectory()) { if (!this.folders.has(rel)) await this.syncDir(rel); return null; }
    if (!lst.isFile() && !lst.isSymbolicLink()) return null;
    const known = this.index.files.get(rel);
    const st = await this.stat(abs);
    if (!st || !st.isFile()) return this.forget(rel);
    if (!force && known && known.mtime === Math.floor(st.mtimeMs) && known.size === st.size) return known;
    const loaded = await this.loadFile(rel);
    if (!loaded) return this.forget(rel);
    this.index.upsert(loaded.file, loaded.note);
    if (!loaded.note) this.contents.delete(rel);
    this.addParents(rel);
    this.emit({ type: "upsert", path: rel, note: loaded.note, file: loaded.file });
    return loaded.file;
  }

  private addParents(rel: string) {
    let added = false;
    for (let dir = path.posix.dirname(rel); dir && dir !== "."; dir = path.posix.dirname(dir)) {
      if (!this.folders.has(dir)) { this.folders.add(dir); added = true; }
    }
    if (added) this.emit({ type: "reload" });
  }

  /** Remove a path (file, or folder with everything below it) that no longer exists on disk. */
  forget(rel: string): null {
    if (this.index.files.has(rel)) {
      this.index.remove(rel);
      this.contents.delete(rel);
      this.emit({ type: "delete", path: rel });
    }
    const prefix = rel + "/";
    let foldersChanged = false;
    for (const f of [...this.folders]) {
      if (f === rel || f.startsWith(prefix)) { this.folders.delete(f); foldersChanged = true; }
    }
    for (const p of [...this.index.files.keys()]) {
      if (p.startsWith(prefix)) {
        this.index.remove(p);
        this.contents.delete(p);
        this.emit({ type: "delete", path: p });
        foldersChanged = true;
      }
    }
    if (foldersChanged) this.emit({ type: "reload" });
    return null;
  }

  /** A directory appeared or changed: pick up any files we don't know about, drop ones that vanished. */
  private async syncDir(rel: string) {
    const abs = path.join(this.root, rel);
    if (!(await this.insideRoot(abs))) return;
    const before = this.folders.has(rel);
    this.folders.add(rel);
    const seen = new Set<string>();
    const walk = async (dirRel: string) => {
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(path.join(this.root, dirRel), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (isHidden(e.name)) continue;
        const childRel = dirRel + "/" + e.name;
        if (e.isDirectory()) { this.folders.add(childRel); await walk(childRel); }
        else { seen.add(childRel); await this.syncPath(childRel); }
      }
    };
    await walk(rel);
    for (const p of [...this.index.files.keys()]) if (p.startsWith(rel + "/") && !seen.has(p)) await this.syncPath(p);
    if (!before) { this.addParents(rel); this.emit({ type: "reload" }); }
  }

  /** Walk the whole vault and bring index and cache up to date with disk (what the watcher would eventually do). */
  async rescan(force = false) {
    const seen = new Set<string>();
    const walk = async (dirRel: string) => {
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(path.join(this.root, dirRel), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (isHidden(e.name)) continue;
        const childRel = dirRel ? dirRel + "/" + e.name : e.name;
        if (e.isDirectory()) { if (dirRel) this.folders.add(dirRel); await walk(childRel); }
        else { seen.add(childRel); await this.syncPath(childRel, force && kindOf(childRel) === "note"); }
      }
    };
    await walk("");
    for (const p of [...this.index.files.keys()]) if (!seen.has(p)) await this.syncPath(p);
  }

  async mkdir(rel: string) {
    const abs = path.join(this.root, rel);
    await fsp.mkdir(abs, { recursive: true });
    await this.checkInside(abs);
    await this.syncDir(rel);
    this.emit({ type: "reload" });
  }

  // ---------- watcher ----------

  watch() {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const rel = String(filename).split(path.sep).join("/");
        const segs = rel.split("/");
        if (segs.some(isHidden)) return;
        this.pending.add(rel);
        if (!this.timer) this.timer = setTimeout(() => this.flush(), 120);
      });
      this.watcher.on("error", () => { /* keep serving what we have */ });
    } catch {
      this.watcher = null;
    }
  }

  private async flush() {
    this.timer = null;
    const paths = [...this.pending];
    this.pending.clear();
    await this.exclusive(async () => {
      for (const rel of paths) {
        try { await this.syncPath(rel); } catch { /* transient: next event will retry */ }
      }
    });
  }

  close() {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
  }
}
