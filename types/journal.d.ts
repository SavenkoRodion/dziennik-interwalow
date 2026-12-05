// Typy domeny dziennika dla sprawdzania JSDoc (`tsc --noEmit`). Nie trafiają do przeglądarki.

export interface Entry {
  id: string;
  start: number;
  end: number;
  note: string;
  tag: string;
  blocked: boolean;
  revisionId?: string;
  previousRevisionId?: string | null;
  updatedAt?: number;
}

export interface Segment {
  clusterId: string;
  from: number;
  to: number;
}

export interface Assignment {
  id: string;
  revisionId: string;
  entryRevision: string;
  origin: 'manual' | 'ai';
  kind: 'single' | 'mixed' | 'unknown';
  clusterIds: string[];
  segments?: Segment[];
}

export interface Cluster {
  id: string;
  revisionId: string;
  name: string;
  color: string;
  parentId?: string | null;
  aliases?: string[];
}

export interface Collections {
  clusters?: Cluster[];
  classifications?: Assignment[];
  ai?: unknown[];
}

export interface Running {
  start: number;
}

export interface JournalState {
  entries: Entry[];
  current: Running | null;
  timeZone: string;
  collections: Collections;
}

/** Rodzaj odcinka osi dnia. `cluster` ma `clusterId`, pozostałe mają `null`. */
export type AxisKind = 'gap' | 'overlap' | 'running' | 'cluster' | 'mixed' | 'unknown';

export interface AxisPart {
  from: number;
  to: number;
  kind: AxisKind;
  clusterId: string | null;
  /** ID wpisów aktywnych w odcinku; `null` oznacza trwający pomiar. */
  ids: (string | null)[];
}

export interface AxisRange {
  start: number;
  end: number;
  /** Czas pokryty co najmniej jednym wpisem (unia, bez podwójnego liczenia). */
  covered: number;
  parts: AxisPart[];
}
