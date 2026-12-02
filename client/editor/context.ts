import { Facet, StateEffect } from "@codemirror/state";
import type { AppInternal } from "../ui/internal.ts";

export interface EditorCtx { app: AppInternal; path: string }

export const starbloomCtx = Facet.define<EditorCtx, EditorCtx>({
  combine: (v) => v[0],
});

/** Dispatch to force link chips and widgets to re-resolve (index changed, renderer registered...). */
export const refreshEffect = StateEffect.define<null>();
