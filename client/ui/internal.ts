// Internal app surface shared by UI modules (a superset of the public StarbloomApp).
import type { StarbloomApp, CodeBlockRenderer, ViewSpec } from "../plugin-api.ts";
import type { Workspace } from "./workspace.ts";
import type { IndexedNote } from "../../core/types.ts";

export interface FileOpsLike {
  newNote(folder?: string): Promise<void>;
  newFolder(folder?: string): Promise<void>;
  rename(path: string): Promise<void>;
  move(path: string, toFolder: string): Promise<void>;
  remove(path: string): Promise<void>;
  moveTo(path: string): Promise<void>;
}

export interface AppInternal extends StarbloomApp {
  workspace: Workspace;
  codeBlocks: Map<string, CodeBlockRenderer>;
  views: Map<string, ViewSpec>;
  folders: Set<string>;
  vaultName: string;
  fileOps: FileOpsLike;
  /** Apply the result of a save to the live index right away (the SSE event confirms it later). */
  applyWrite(path: string, res: { mtime: number; note?: IndexedNote }): void;
  /** File text, cached by the index mtime. */
  readCached(path: string): Promise<string>;
  /** Show the search pane, optionally running a query. */
  openSearch(query?: string): void;
  reloadVault(): Promise<void>;
  runCommand(id: string): Promise<void>;
  toggleTheme(): void;
  /** Fired when the editor/reader should re-resolve links (index changed). */
  onIndexChange(cb: () => void): () => void;
}

export function errMsg(e: unknown): string { return e instanceof Error ? e.message : String(e); }
