// What the HTTP server gives the AI/blocks module. Owned by the server builder; the AI builder consumes it.
import type { VaultIndex } from "../../core/vault-index.ts";
import type { StarbloomConfig } from "../../core/types.ts";

export interface AiHost {
  /** Absolute vault root. The AI module may read/write only under <root>/.starbloom/. */
  root: string;
  index: VaultIndex;
  /** Current text of a note from the in-memory cache (undefined if not a note). */
  content(path: string): string | undefined;
  config(): StarbloomConfig;
  /** Write a note through the server (path-safety checks, cache + index update, SSE broadcast). Returns new mtime. */
  writeNote(path: string, content: string): Promise<number>;
  /** Subscribe to note changes (upserts and deletes) to invalidate caches. */
  onChange(cb: (path: string) => void): void;
}
