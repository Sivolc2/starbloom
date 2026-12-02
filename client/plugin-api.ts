// The plugin API. Built-in features (graph, query views, threads, clusters, GTD) use exactly this
// surface, so anything they do a third-party plugin can do too.
import type { Api } from "./api.ts";
import type { VaultIndex } from "../core/vault-index.ts";
import type { StarbloomConfig, ChangeEvent } from "../core/types.ts";

export interface Disposable { destroy?(): void }

export interface ViewHandle extends Disposable {
  /** Called when the vault changes or the view's state is replaced. */
  update?(state: Record<string, unknown>): void;
}

export interface ViewSpec {
  /** Unique id, e.g. "graph", "thread", "gtd-dashboard". */
  type: string;
  /** Tab title; may depend on state. */
  title(state: Record<string, unknown>): string;
  icon?: string; // a single emoji or short glyph
  mount(el: HTMLElement, state: Record<string, unknown>, app: StarbloomApp): ViewHandle;
}

export interface CommandSpec {
  id: string;
  name: string;
  /** e.g. "Mod-Shift-g" (Mod = Cmd on macOS, Ctrl elsewhere). */
  hotkey?: string;
  run(app: StarbloomApp): void | Promise<void>;
}

export interface CodeBlockContext {
  /** Path of the note containing the block. */
  path: string;
  app: StarbloomApp;
  /** True inside the live-preview editor, false in reading view / embeds. */
  inEditor: boolean;
}

/** Renders a fenced code block such as ```query, ```graph, ```thread, ```gtd. */
export type CodeBlockRenderer = (source: string, el: HTMLElement, ctx: CodeBlockContext) => Disposable | void;

export interface PanelSpec {
  id: string;
  title: string;
  side: "left" | "right";
  icon?: string;
  mount(el: HTMLElement, app: StarbloomApp): { destroy?(): void; /** active note changed */ refresh?(path: string | null): void };
}

export interface OpenOptions {
  line?: number;
  heading?: string;
  /** Open in a new tab instead of replacing the current one. */
  newTab?: boolean;
  /** Open in the other split pane (creates the split if needed). */
  split?: boolean;
}

export interface StarbloomApp {
  api: Api;
  /** The live, client-side index. Kept current from server events. */
  index: VaultIndex;
  config(): StarbloomConfig;
  /** Called after the index has applied a change. */
  onChange(cb: (e: ChangeEvent) => void): () => void;
  /** Called when the active note changes (null when a non-note view is active). */
  onActiveChange(cb: (path: string | null) => void): () => void;

  workspace: {
    openNote(path: string, opts?: OpenOptions): Promise<void>;
    openView(type: string, state?: Record<string, unknown>, opts?: OpenOptions): void;
    activePath(): string | null;
    /** 0-based line of the cursor in the active note's editor, or null when no note editor is active. */
    cursorLine(): number | null;
    /** Open or create today's daily note. */
    openDaily(date?: Date): Promise<void>;
    /** Resolve a link target from a note, then open it (creating the note if it does not exist). */
    followLink(target: string, fromPath: string, opts?: OpenOptions): Promise<void>;
  };

  ui: {
    notify(message: string, kind?: "info" | "error" | "success"): void;
    /** A single-line text prompt. Resolves null on Escape. */
    prompt(opts: { title: string; placeholder?: string; value?: string }): Promise<string | null>;
    /** Pick from a list with fuzzy filtering. Resolves null on Escape. */
    pick<T>(opts: { title: string; items: T[]; label(item: T): string; detail?(item: T): string }): Promise<T | null>;
    /** Render Markdown (with wikilinks, embeds, callouts, math and code blocks) into an element, as in reading view. */
    renderMarkdown(src: string, el: HTMLElement, sourcePath: string): Promise<Disposable>;
    /** Mount a small live-preview editor for a range of a note (used by threads). Saves back to the note. */
    mountEditor(el: HTMLElement, opts: { path: string; fromLine?: number; toLine?: number; minimal?: boolean }): Promise<Disposable>;
  };

  registerView(spec: ViewSpec): void;
  registerCommand(spec: CommandSpec): void;
  registerCodeBlock(lang: string, renderer: CodeBlockRenderer): void;
  registerPanel(spec: PanelSpec): void;
  /** Plugin settings from config.plugins[pluginId], with defaults. */
  settings<T extends Record<string, unknown>>(pluginId: string, defaults: T): T;
  saveSettings(pluginId: string, value: Record<string, unknown>): Promise<void>;
}

export interface StarbloomPlugin {
  id: string;
  name: string;
  description: string;
  /** Called once at startup. Return a cleanup function if needed. */
  load(app: StarbloomApp): void | (() => void);
}
