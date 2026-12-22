/* Rule-based model checks (GSZ tree/green review). Pure types — no DOM, no IFC libs. */

export type BBox = { min: [number, number, number]; max: [number, number, number] };

export type Role = 'project' | 'context';

export type TextField = 'name' | 'objectType' | 'description' | 'tag' | 'class' | 'props' | 'model';

/** JSON-serialisable condition tree. All regex strings are case-insensitive. */
export type Cond =
  | { ifc: string[] }
  | { text: string[]; fields?: TextField[] }
  | { prop: { key?: string; value?: string } }
  | { model: string }
  | { role: Role }
  | { cat: string }
  | { not: Cond }
  | { any: Cond[] }
  | { all: Cond[] };

export interface CategoryRule {
  id: string;
  label: string;
  when: Cond;
}

export interface CheckParams {
  /** Radius (m) of the assumed root zone for trees that have no modelled tree pit. */
  treeRootRadius: number;
  /** Q4: new utilities closer than this (m) to a tree trunk / pit count as "Nahbereich". */
  utilityBuffer: number;
  /** Q5: required substrate volume (m³) per new tree. */
  substrateMinPerTree: number;
  /** Q7-9: extra distance (m) around protected objects that still counts as "tangiert". */
  protectBuffer: number;
  /** Trees closer than this (m) are counted as one tree (several parts of one tree). 0 = off. */
  treeMergeDistance: number;
}

export const DEFAULT_PARAMS: CheckParams = {
  treeRootRadius: 2,
  utilityBuffer: 2.5,
  substrateMinPerTree: 12,
  protectBuffer: 0,
  treeMergeDistance: 0,
};

export interface CheckElement {
  /** GLOBAL expressId (what selection/isolation in the viewer uses). */
  id: number;
  modelId: string;
  modelName: string;
  role: Role;
  ifcClass: string;
  name: string;
  objectType: string;
  description: string;
  tag: string;
  /** "Pset.Prop=value" lines, used by text/prop conditions. */
  props: Record<string, string>;
  bbox: BBox;
}

/** Geometry access, supplied by the host app (lazy, cached). Footprint tris are
 *  flat [x1,z1,x2,z2,x3,z3, ...] in the viewer's Y-up space (X/Z = plan). */
export interface GeometryProvider {
  prefetch(ids: number[]): void;
  tris(id: number): Float32Array;
  /** Closed-mesh volume in m³, or null when unavailable. */
  volume(id: number): number | null;
}

export type Status = 'ok' | 'warn' | 'info' | 'unknown';

export interface CheckItem {
  label: string;
  /** GLOBAL expressIds to highlight when the row is clicked. */
  ids: number[];
  status?: Status;
}

export interface CheckResult {
  id: string;
  question: string;
  status: Status;
  headline: string;
  items: CheckItem[];
  notes: string[];
}

export interface Classification {
  /** category id → element ids */
  byCategory: Record<string, number[]>;
  errors: string[];
}

/** Extra checks, typically derived by the AI from an uploaded document. `a`/`b`
 *  are condition trees (see Cond) and may reference the standard categories
 *  with {"cat":"tree_new"} etc. */
export type CustomRule =
  | { id: string; title: string; source?: string; kind: 'count'; a: Cond }
  /** Violation when an A element is closer than `distance` m (plan view; 0 = touching/overlapping) to a B element. */
  | { id: string; title: string; source?: string; kind: 'distance'; a: Cond; b: Cond; distance: number }
  | { id: string; title: string; source?: string; kind: 'overlap'; a: Cond; b: Cond }
  /** Violation when an A element lacks a property whose name matches `key` (and value matches `value`, if given). */
  | { id: string; title: string; source?: string; kind: 'attribute'; a: Cond; key: string; value?: string };
