// Shared types for server, client and plugins. This file is the contract: change it only deliberately.
import type { NoteMeta, LinkRef, Task, Heading, InlineField } from "./parse.ts";
export type { NoteMeta, LinkRef, Task, Heading, InlineField };

/** A parsed note as held by the index: metadata plus file stats (ms since epoch). */
export interface IndexedNote extends NoteMeta {
  mtime: number;
  ctime: number;
  size: number;
}

export type FileKind = "note" | "attachment" | "canvas" | "other";

export interface FileEntry {
  path: string; // vault-relative, forward slashes, no leading slash
  kind: FileKind;
  size: number;
  mtime: number;
}

export interface StarbloomConfig {
  /** Folder for daily notes ("" = vault root). */
  dailyFolder: string;
  /** Date format for daily note file names. Tokens: YYYY MM DD ddd. */
  dailyFormat: string;
  /** Optional template note path for new daily notes. */
  dailyTemplate: string;
  templatesFolder: string;
  /** Where new notes and attachments go ("" = root). */
  newNoteFolder: string;
  attachmentFolder: string;
  /** Built-in plugin ids that are switched off. */
  disabledPlugins: string[];
  /** Load JS plugins from .starbloom/plugins/<id>/main.js. Read-only: set by the server's --allow-vault-plugins flag, never by the vault's config file. */
  allowVaultPlugins: boolean;
  /** Per-plugin settings, keyed by plugin id. */
  plugins: Record<string, Record<string, unknown>>;
  ai: AiConfig;
}

export interface AiConfig {
  /** "local" = built-in TF-IDF only; nothing leaves the machine. */
  embeddings: { provider: "local" | "openai-compatible"; baseUrl?: string; model?: string; apiKeyEnv?: string };
  /** Optional LLM for naming clusters and summarising threads (OpenAI-compatible chat API, e.g. OpenRouter, Ollama, Jev). */
  chat: { provider: "none" | "openai-compatible"; baseUrl?: string; model?: string; apiKeyEnv?: string };
  /** Label vocabulary for block classification, per field. e.g. { kind: ["idea","decision","question","feeling","action"] }. */
  labels: Record<string, string[]>;
}

export const DEFAULT_CONFIG: StarbloomConfig = {
  dailyFolder: "Daily",
  dailyFormat: "YYYY-MM-DD",
  dailyTemplate: "",
  templatesFolder: "Templates",
  newNoteFolder: "",
  attachmentFolder: "attachments",
  disabledPlugins: [],
  allowVaultPlugins: false,
  plugins: {},
  ai: {
    embeddings: { provider: "local" },
    chat: { provider: "none" },
    labels: { kind: ["idea", "decision", "question", "insight", "feeling", "action", "reference", "log"] },
  },
};

export interface VaultSnapshot {
  name: string;
  config: StarbloomConfig;
  notes: IndexedNote[];
  files: FileEntry[];
  folders: string[];
}

export interface SearchMatch { line: number; text: string; ranges: [number, number][] }
export interface SearchResult { path: string; title: string; score: number; matches: SearchMatch[] }

export interface Mention { path: string; line: number; text: string; from: number; to: number }

/** Server-sent change event on /api/events. */
export type ChangeEvent =
  | { type: "upsert"; path: string; note?: IndexedNote; file: FileEntry }
  | { type: "delete"; path: string }
  | { type: "config"; config: StarbloomConfig }
  | { type: "reload" };

/**
 * A block: one paragraph, list item, task, quote, callout, code block or table of a note.
 * The unit for labels, clustering, retrieval and threads. Text stays plain Markdown; a block is a lens over it.
 */
export interface Block {
  /** Stable id: the explicit `^anchor` if the block has one, else `h:` + short hash of normalised text. */
  id: string;
  path: string;
  type: "paragraph" | "heading" | "list" | "task" | "quote" | "callout" | "code" | "table";
  /** Heading trail, e.g. ["2026-11-30", "Evening"]. */
  headings: string[];
  startLine: number;
  endLine: number; // exclusive
  text: string;
  /** Explicit `^anchor`, if any. */
  anchor?: string;
  /** Date the block belongs to (daily-note filename, dated heading, or frontmatter date). ISO YYYY-MM-DD. */
  date?: string;
  /** Labels the user wrote: inline #tags plus inline fields like `[kind:: decision]` or `kind:: decision`. */
  tags: string[];
  fields: Record<string, string>;
  /** Labels suggested by a classifier (sidecar .starbloom/labels.json), not yet accepted into the text. */
  suggested?: { label: string; field: string; score: number; by: string }[];
}

/** A day-marked entry inside a note (see `noteEntries` in core/blocks.ts); lines are 0-based, endLine exclusive. */
export interface DatedEntry { path: string; date: string; startLine: number; endLine: number; heading: string; preview: string }

/** Kept for API compatibility: a Segment is a Block. */
export type Segment = Block;

export interface Cluster {
  id: string;
  label: string; // top terms, or an LLM-written name
  terms: string[];
  segments: { id: string; path: string; heading: string; startLine: number; date?: string; score: number; preview: string }[];
}

export interface RelatedHit { path: string; segmentId: string; heading: string; startLine: number; score: number; preview: string }
