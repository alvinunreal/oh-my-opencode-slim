export type PatchChunk = {
  old_lines: string[];
  new_lines: string[];
  context?: [oldIndex: number, newIndex: number][];
  change_context?: string;
  is_end_of_file?: boolean;
};

export type AddPatchHunk = {
  type: 'add';
  path: string;
  contents: string;
};

export type DeletePatchHunk = {
  type: 'delete';
  path: string;
};

export type UpdatePatchHunk = {
  type: 'update';
  path: string;
  move_path?: string;
  chunks: PatchChunk[];
};

export type PatchHunk = AddPatchHunk | DeletePatchHunk | UpdatePatchHunk;

export type ParsedPatch = {
  hunks: PatchHunk[];
  canonicalized?: boolean;
};

export type MatchHit = {
  start: number;
  del: number;
  add: string[];
};

export type SeekHit = {
  index: number;
  exact: boolean;
};

export type ResolvedChunk = {
  hit: MatchHit;
  canonical: PatchChunk;
  rewritten: boolean;
  // Half-open [start, end) range of the source lines
  // covered by the canonical representation. Used to keep serialized chunks
  // non-overlapping when rescue extends a chunk over shared context lines.
  start: number;
  end: number;
};

export type RescueResult =
  | { kind: 'miss' }
  | { kind: 'ambiguous'; phase: 'prefix_suffix' | 'lcs' }
  | { kind: 'match'; hit: MatchHit; edges?: [number, number] };

export type LineComparator = (a: string, b: string) => boolean;
