/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  extractGeoreferencing,
  getCoordinateSystemDescription,
  normalizeIfcTypeName,
  type GeoreferenceInfo,
} from '@ifc-lite/parser';
import { crsFromName, detectCrs, fromLonLat, isSupportedCrs, makeTransform } from './geo/crs.js';
import type { ManualGeoref } from './geo/placement.js';

/** Minimal STEP entity shape — structurally compatible with @ifc-lite/parser's
 *  IfcEntity, built without pulling in the full entity-scan/index pipeline. */
type MiniEntity = {
  expressId: number;
  type: string;
  attributes: unknown[];
};

// Only these entity types matter for extractGeoreferencing's full fallback
// chain (native IfcMapConversion, the ePSet_MapConversion IFC2x3 fallback,
// and the legacy IfcSite lat/long fallback) — scanning the whole file for
// only these keeps this cheap even on large models.
const TARGET_TYPES = new Set([
  'IfcMapConversion',
  'IfcProjectedCRS',
  'IfcSIUnit',
  'IfcPropertySet',
  'IfcPropertySingleValue',
  'IfcSite',
]);

/** Parse a STEP entity's parenthesized argument list into raw attribute
 *  values: numbers, unquoted strings, `#123` references (kept as strings —
 *  @ifc-lite/parser's getReference() accepts that form directly), `.ENUM.`
 *  tokens (kept as strings), `$` -> null, and nested `(...)` -> arrays.
 *  Handles STEP's `''` escaped-quote convention inside strings. */
function parseStepArgs(text: string): unknown[] {
  let i = 0;
  const n = text.length;

  const skipWs = () => {
    while (i < n && /\s/.test(text[i])) i++;
  };

  const parseValue = (): unknown => {
    skipWs();
    const c = text[i];
    if (c === undefined) return null;
    if (c === '$' || c === '*') {
      i++;
      return null;
    }
    if (c === "'") {
      i++;
      let s = '';
      while (i < n) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += text[i];
        i++;
      }
      return s;
    }
    if (c === '#') {
      let j = i + 1;
      while (j < n && /[0-9]/.test(text[j])) j++;
      const ref = text.slice(i, j);
      i = j;
      return ref;
    }
    if (c === '.') {
      let j = i + 1;
      while (j < n && text[j] !== '.') j++;
      const token = text.slice(i, j + 1);
      i = j + 1;
      return token;
    }
    if (c === '(') {
      i++;
      const arr: unknown[] = [];
      skipWs();
      if (text[i] === ')') {
        i++;
        return arr;
      }
      while (i < n) {
        arr.push(parseValue());
        skipWs();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ')') {
          i++;
        }
        break;
      }
      return arr;
    }
    let j = i;
    while (j < n && text[j] !== ',' && text[j] !== ')') j++;
    const token = text.slice(i, j).trim();
    i = j;
    if (token === '') return null;
    const num = Number(token);
    return Number.isNaN(num) ? token : num;
  };

  const result: unknown[] = [];
  skipWs();
  while (i < n) {
    result.push(parseValue());
    skipWs();
    if (text[i] === ',') {
      i++;
      continue;
    }
    break;
  }
  return result;
}

/** Regex-scan the raw IFC STEP text for just the handful of entity types
 *  extractGeoreferencing() needs.
 *
 *  Wichtig: Die Anweisung endet am ersten Strichpunkt AUSSERHALB von
 *  Anführungszeichen. Die frühere Version nutzte `[\s\S]*` (gierig) und hat
 *  dadurch beim ersten Treffer alle folgenden Zeilen verschluckt – IfcMapConversion
 *  wurde in echten Dateien nie gefunden. Mehrzeilige Anweisungen sind erlaubt. */
function extractEntitiesForGeoref(ifcText: string): {
  entities: Map<number, MiniEntity>;
  entitiesByType: Map<string, number[]>;
} {
  const entities = new Map<number, MiniEntity>();
  const entitiesByType = new Map<string, number[]>();
  // Property-Sets nur lesen, wenn die IFC2x3-Ersatzlösung überhaupt vorkommt.
  const wantPsets = /ePSet_MapConversion/i.test(ifcText);
  const names = ['IFCMAPCONVERSION', 'IFCPROJECTEDCRS', 'IFCSIUNIT', 'IFCSITE'];
  if (wantPsets) names.push('IFCPROPERTYSET', 'IFCPROPERTYSINGLEVALUE');
  const re = new RegExp(
    "^#(\\d+)\\s*=\\s*(" + names.join('|') + ")\\s*\\(((?:[^';]|'(?:[^']|'')*')*)\\)\\s*;",
    'gim',
  );
  let match: RegExpExecArray | null;

  while ((match = re.exec(ifcText))) {
    const type = normalizeIfcTypeName(match[2]);
    if (!TARGET_TYPES.has(type)) continue;
    const expressId = Number(match[1]);
    const attributes = parseStepArgs(match[3]);
    entities.set(expressId, { expressId, type, attributes });
    const list = entitiesByType.get(type);
    if (list) list.push(expressId);
    else entitiesByType.set(type, [expressId]);
  }

  return { entities, entitiesByType };
}

/**
 * buildingSMART schema versions this scanner is known to work with. IFC's
 * STEP encoding (entity syntax, GUID format, attribute-list structure) hasn't
 * changed across these — only which entity types/attributes exist per
 * schema — so the GUID/express-id/georef scanners above are schema-agnostic
 * by construction: they operate on raw STEP syntax, not on schema-specific
 * attribute positions. `normalizeIfcTypeName` + `extractGeoreferencing`
 * (used above) come from @ifc-lite/parser, whose own schema registry spans
 * IFC2X3, IFC4, and IFC4X3 natively (see its `getAttributeNamesAcrossSchemas`).
 */
const KNOWN_SCHEMA_PREFIXES = ['IFC2X3', 'IFC4X3', 'IFC4X2', 'IFC4X1', 'IFC4'];

export type SchemaInfo = {
  /** Raw schema identifier as declared in the file, e.g. "IFC4X3_ADD2". */
  raw: string | null;
  /** Whether it matches a buildingSMART-published schema this app expects. */
  recognized: boolean;
};

/** Read the STEP header's FILE_SCHEMA entry, e.g. `FILE_SCHEMA(('IFC4'));`
 *  or `FILE_SCHEMA(('IFC4X3_ADD2'));`. This is the authoritative, standard
 *  place buildingSMART/ISO-10303-21 STEP files declare their IFC schema.
 *
 *  Everything else in this app (GUID/expressId scanning, georeferencing,
 *  geometry streaming, property/quantity reads) is already schema-position
 *  invariant — GlobalId is always attribute 0 of any IfcRoot subtype, and
 *  IfcMapConversion/IfcProjectedCRS are unchanged between IFC4 and IFC4X3 —
 *  so no schema-specific branching was needed there. This just surfaces what
 *  schema each loaded file actually declares. */
export function parseIfcSchema(ifcText: string): SchemaInfo {
  const match = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(ifcText);
  if (!match) return { raw: null, recognized: false };
  const raw = match[1].toUpperCase();
  const recognized = KNOWN_SCHEMA_PREFIXES.some((prefix) => raw.startsWith(prefix));
  return { raw: match[1], recognized };
}

/** e.g. "IFC2X3" -> "IFC 2X3", "IFC4X3_ADD2" -> "IFC 4X3 (ADD2)". */
export function formatSchemaLabel(schema: SchemaInfo): string {
  if (!schema.raw) return 'Unknown IFC schema';
  const m = /^IFC(\d[A-Z0-9]*?)(?:_([A-Z0-9]+))?$/i.exec(schema.raw);
  if (!m) return schema.raw;
  const [, version, addendum] = m;
  return 'IFC ' + version.toUpperCase() + (addendum ? ' (' + addendum.toUpperCase() + ')' : '');
}

/**
 * Detect whether a model's raw geometry coordinates are already survey/
 * projected-CRS scale (hundreds of thousands to millions of units) rather
 * than small local-engineering-scale numbers. This is the common signature
 * of a terrain/site model exported straight from GIS/survey tooling with
 * real-world coordinates baked directly into the geometry, no formal
 * IfcMapConversion needed — paired with a separately georeferenced building
 * model using small local coordinates + a real IfcMapConversion. Scans a
 * bounded number of IfcCartesianPoint entities for performance on large files.
 */
export function scanHasLargeCoordinates(ifcText: string, threshold = 50_000, maxSamples = 4000): boolean {
  const re = /IFCCARTESIANPOINT\(\(([^)]*)\)\)/g;
  let match: RegExpExecArray | null;
  let samples = 0;
  while (samples < maxSamples && (match = re.exec(ifcText))) {
    samples++;
    const parts = match[1].split(',');
    for (const part of parts) {
      const n = Number(part.trim());
      if (!Number.isNaN(n) && Math.abs(n) > threshold) return true;
    }
  }
  return false;
}

export type ModelGeoreference = {
  info: GeoreferenceInfo;
  description: string;
};

/** Extract georeferencing info for one model's raw IFC text. Cheap — only
 *  scans for a handful of entity types, not a full parse. */
export function extractModelGeoreference(ifcText: string): ModelGeoreference {
  // extractGeoreferencing's declared parameter type expects the parser
  // package's own IfcEntity map; our MiniEntity is structurally identical
  // (expressId/type/attributes), so this is a safe, deliberate cast.
  const { entities, entitiesByType } = extractEntitiesForGeoref(ifcText);
  const info = extractGeoreferencing(
    entities as unknown as Map<number, import('@ifc-lite/parser').IfcEntity>,
    entitiesByType,
  );
  return { info, description: getCoordinateSystemDescription(info) };
}

/** Upgrade the plain "Local Engineering Coordinates" label when the model
 *  has no formal georeferencing but its raw coordinates look survey-scale —
 *  so the person can see why it's being used as the alignment reference. */
export function describeCoordSystem(georef: ModelGeoreference, hasLargeCoordinates: boolean): string {
  if (georef.info.hasGeoreference) return georef.description;
  if (hasLargeCoordinates) return 'Large raw coordinates (assumed already real-world scale)';
  return georef.description;
}


type AlignEntry = {
  georef: ModelGeoreference;
  hasLargeCoordinates: boolean;
  /** Vom Nutzer auf der Karte gesetzte Position; hat Vorrang vor der IFC-Georeferenz. */
  manual?: ManualGeoref | null;
  /** Vom Nutzer gewähltes Koordinatensystem, wenn die Datei keines nennt. */
  epsgOverride?: number | null;
};

function ownCrs(info: GeoreferenceInfo, override?: number | null): number | null {
  const mc = info.mapConversion;
  if (!mc) return null;
  const unit = info.projectedCRS?.mapUnitScale ?? 1;
  return override ?? crsFromName(info.projectedCRS?.name) ?? detectCrs(mc.eastings * unit, mc.northings * unit);
}

/** Projektsystem für IfcSite-Länge/Breite: Schweiz → LV95, sonst unbekannt. */
function siteTargetCrs(lon: number, lat: number): number | null {
  return lon > 5.8 && lon < 10.7 && lat > 45.7 && lat < 47.9 ? 2056 : null;
}

/** Das System, in dem die Ausrichtung gerechnet wird (das des Referenzmodells). */
function targetCrsOf(entry: AlignEntry): number | null {
  if (entry.manual) return entry.manual.epsg;
  const mc = entry.georef.info.mapConversion;
  if (!mc) return null;
  if (entry.georef.info.source === 'siteLocation') return siteTargetCrs(mc.eastings, mc.northings);
  const c = ownCrs(entry.georef.info, entry.epsgOverride);
  return c && c !== 4326 ? c : null;
}

/** A model's local origin (0,0,0) in the renderer's Y-up convention
 *  (X,Y,Z)_ifc -> (X,Z,-Y)_render — the same swap @ifc-lite/renderer uses —
 *  expressed in metres of `targetEpsg`.
 *
 *  Nicht jede Quelle liefert Meter: IfcSite speichert Länge/Breite in Grad.
 *  Diese Werte dürfen nie als Meter verrechnet werden (früher passierte das
 *  und verschob Modelle um Millionen Meter). Sie werden stattdessen ins
 *  Zielsystem umgerechnet. Ebenso Modelle mit anderem Koordinatensystem
 *  (z. B. LV03 neben LV95). */
function worldOriginInRenderSpace(entry: AlignEntry, targetEpsg: number | null): [number, number, number] | null {
  if (entry.manual) {
    const m = entry.manual;
    let [e, n] = [m.e, m.n];
    if (targetEpsg && m.epsg !== targetEpsg && isSupportedCrs(m.epsg) && isSupportedCrs(targetEpsg)) {
      [e, n] = makeTransform(m.epsg, targetEpsg)(e, n);
    }
    return [e, m.h, -n];
  }
  const info = entry.georef.info;
  const mc = info.mapConversion;
  if (!mc) return null;
  if (info.source === 'siteLocation') {
    const t = targetEpsg ?? siteTargetCrs(mc.eastings, mc.northings);
    if (!t || !isSupportedCrs(t)) return null;
    const [e, n] = fromLonLat(t, mc.eastings, mc.northings);
    return [e, mc.orthogonalHeight, -n];
  }
  const unit = info.projectedCRS?.mapUnitScale ?? 1;
  let e = mc.eastings * unit;
  let n = mc.northings * unit;
  const own = ownCrs(info, entry.epsgOverride);
  if (targetEpsg && own && own !== targetEpsg && isSupportedCrs(own) && isSupportedCrs(targetEpsg)) {
    [e, n] = makeTransform(own, targetEpsg)(e, n);
  }
  return [e, mc.orthogonalHeight * unit, -n];
}

/**
 * Compute a translation-only alignment offset for each model.
 *
 * Two data sources feed this, in priority order:
 *
 * 1. Real IfcMapConversion/ePSet georeferencing (or a position the person set
 *    on the map) — gives an exact real-world origin per model.
 * 2. A model with NO georeferencing but survey-scale raw coordinates
 *    (`hasLargeCoordinates`) — a very common pairing where a terrain/site
 *    model is exported straight from GIS tooling alongside a georeferenced
 *    building model using small local coordinates. When present, that model
 *    becomes the alignment reference at delta [0,0,0] (its raw coordinates
 *    are trusted as-is), and every georeferenced model is shifted to match
 *    its own declared real-world origin against that same frame.
 *
 * If no model has either signal, nothing can be computed automatically —
 * every delta is `null` (falls back to manual per-model nudging).
 *
 * Deliberately translation-only: it does not correct for models declaring
 * DIFFERENT axis rotations (IfcMapConversion's XAxisAbscissa/XAxisOrdinate).
 * Co-designed models from one project overwhelmingly share the same axis
 * orientation. The map panel does show each model's true rotation.
 */
export function computeAlignmentDeltas(entries: AlignEntry[]): Array<[number, number, number] | null> {
  const hasOrigin = (e: AlignEntry) => !!e.manual || !!e.georef.info.mapConversion;
  // Prefer an implicit-world reference: no formal georeferencing, but raw
  // coordinates that already look real-world scale.
  let referenceIndex = entries.findIndex((e) => !hasOrigin(e) && e.hasLargeCoordinates);
  if (referenceIndex === -1) referenceIndex = entries.findIndex(hasOrigin);
  if (referenceIndex === -1) return entries.map(() => null);

  const referenceEntry = entries[referenceIndex];
  const targetEpsg = targetCrsOf(referenceEntry);
  const referenceOrigin = hasOrigin(referenceEntry)
    ? worldOriginInRenderSpace(referenceEntry, targetEpsg)
    : ([0, 0, 0] as [number, number, number]);
  if (!referenceOrigin) return entries.map(() => null);

  return entries.map((entry, i) => {
    if (i === referenceIndex) return [0, 0, 0];
    const origin = worldOriginInRenderSpace(entry, targetEpsg);
    if (!origin) return null;
    return [origin[0] - referenceOrigin[0], origin[1] - referenceOrigin[1], origin[2] - referenceOrigin[2]];
  });
}
