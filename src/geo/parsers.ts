import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { unzipSync, strFromU8 } from 'fflate';
// shpjs hat keine Typen (siehe vite-env.d.ts)
import { parseShp, parseDbf, combine } from 'shpjs';
import { crsFromName, detectCrs, makeTransform } from './crs';
import { parseGpkgGeometry } from './wkb';

export type ParsedGeo = {
  name: string;
  /** Koordinaten im Ursprungssystem `crs`. */
  fc: FeatureCollection;
  /** EPSG-Code, falls erkannt (aus Datei oder aus den Zahlenbereichen). */
  crs: number | null;
  /** Hinweise für die Oberfläche (z. B. "CRS aus Koordinaten geraten"). */
  note: string;
};

export type ParseOutcome = { results: ParsedGeo[]; errors: string[] };

const MAX_GPKG_FEATURES = 100_000;

// ---------------------------------------------------------------- Hilfen

export function firstCoordinate(fc: FeatureCollection): Position | null {
  const find = (g: Geometry | null | undefined): Position | null => {
    if (!g) return null;
    switch (g.type) {
      case 'Point': return g.coordinates;
      case 'MultiPoint': case 'LineString': return g.coordinates[0] ?? null;
      case 'MultiLineString': case 'Polygon': return g.coordinates[0]?.[0] ?? null;
      case 'MultiPolygon': return g.coordinates[0]?.[0]?.[0] ?? null;
      case 'GeometryCollection':
        for (const sub of g.geometries) { const c = find(sub); if (c) return c; }
        return null;
      default: return null;
    }
  };
  for (const f of fc.features) { const c = find(f.geometry); if (c) return c; }
  return null;
}

function guessCrs(fc: FeatureCollection, declared: number | null): { crs: number | null; note: string } {
  if (declared) return { crs: declared, note: '' };
  const c = firstCoordinate(fc);
  if (!c) return { crs: null, note: 'Keine Geometrie gefunden.' };
  const g = detectCrs(c[0], c[1]);
  return g
    ? { crs: g, note: 'Koordinatensystem aus den Zahlenwerten erkannt – bitte kontrollieren.' }
    : { crs: null, note: 'Koordinatensystem unbekannt – bitte wählen.' };
}

export function mapCoords(g: Geometry, fn: (c: Position) => Position): Geometry {
  switch (g.type) {
    case 'Point': return { type: 'Point', coordinates: fn(g.coordinates) };
    case 'MultiPoint': case 'LineString': return { type: g.type, coordinates: g.coordinates.map(fn) };
    case 'MultiLineString': case 'Polygon': return { type: g.type, coordinates: g.coordinates.map((r) => r.map(fn)) };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map((r) => r.map(fn))) };
    case 'GeometryCollection': return { type: 'GeometryCollection', geometries: g.geometries.map((s) => mapCoords(s, fn)) };
    default: return g;
  }
}

export function reprojectFc(fc: FeatureCollection, from: number, to: number): FeatureCollection {
  if (from === to) return fc;
  const t = makeTransform(from, to);
  const fn = (c: Position): Position => {
    const [x, y] = t(c[0], c[1]);
    return c.length > 2 ? [x, y, c[2]] : [x, y];
  };
  return {
    type: 'FeatureCollection',
    features: fc.features.map((f) => ({ ...f, geometry: f.geometry ? mapCoords(f.geometry, fn) : f.geometry })),
  };
}

export function swapXY(fc: FeatureCollection): FeatureCollection {
  const fn = (c: Position): Position => (c.length > 2 ? [c[1], c[0], c[2]] : [c[1], c[0]]);
  return {
    type: 'FeatureCollection',
    features: fc.features.map((f) => ({ ...f, geometry: f.geometry ? mapCoords(f.geometry, fn) : f.geometry })),
  };
}

export function fcBounds(fc: FeatureCollection): [number, number, number, number] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const visit = (c: Position) => {
    if (c[0] < minX) minX = c[0];
    if (c[0] > maxX) maxX = c[0];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxY) maxY = c[1];
    return c;
  };
  for (const f of fc.features) if (f.geometry) mapCoords(f.geometry, visit);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

export function describeFc(fc: FeatureCollection): string {
  const counts = new Map<string, number>();
  for (const f of fc.features) {
    const t = f.geometry?.type ?? 'ohne Geometrie';
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const names: Record<string, string> = {
    Point: 'Punkte', MultiPoint: 'Punkte', LineString: 'Linien', MultiLineString: 'Linien',
    Polygon: 'Flächen', MultiPolygon: 'Flächen', GeometryCollection: 'gemischt', 'ohne Geometrie': 'ohne Geometrie',
  };
  const agg = new Map<string, number>();
  for (const [t, n] of counts) agg.set(names[t] ?? t, (agg.get(names[t] ?? t) ?? 0) + n);
  return [...agg].map(([t, n]) => n + ' ' + t).join(', ') || 'leer';
}

function baseName(file: string) {
  return file.replace(/\.[^.]+$/, '');
}

function ext(file: string) {
  const m = /\.([^.]+)$/.exec(file);
  return m ? m[1].toLowerCase() : '';
}

// ---------------------------------------------------------------- GeoJSON

export function parseGeoJsonText(text: string, name: string): ParsedGeo {
  const j = JSON.parse(text);
  let fc: FeatureCollection;
  if (j && j.type === 'FeatureCollection' && Array.isArray(j.features)) fc = j as FeatureCollection;
  else if (j && j.type === 'Feature') fc = { type: 'FeatureCollection', features: [j as Feature] };
  else if (j && typeof j.type === 'string' && (j.coordinates !== undefined || j.geometries !== undefined)) {
    fc = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: j as Geometry, properties: {} }] };
  } else {
    throw new Error('Die Datei ist kein GeoJSON.');
  }
  const declared = crsFromName(j?.crs?.properties?.name);
  const { crs, note } = guessCrs(fc, declared);
  return { name, fc, crs, note };
}

// ---------------------------------------------------------------- KML / KMZ

function childText(el: Element, local: string): string {
  for (const c of Array.from(el.children)) if (c.localName === local) return (c.textContent ?? '').trim();
  return '';
}

function parseKmlCoords(text: string): Position[] {
  const out: Position[] = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (!tok) continue;
    const p = tok.split(',').map(Number);
    if (p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
      out.push(p.length >= 3 && Number.isFinite(p[2]) ? [p[0], p[1], p[2]] : [p[0], p[1]]);
    }
  }
  return out;
}

function kmlGeometry(el: Element): Geometry | null {
  const parts: Geometry[] = [];
  const handle = (g: Element) => {
    switch (g.localName) {
      case 'Point': {
        const c = parseKmlCoords(g.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent ?? '');
        if (c[0]) parts.push({ type: 'Point', coordinates: c[0] });
        break;
      }
      case 'LineString': case 'LinearRing': {
        const c = parseKmlCoords(g.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent ?? '');
        if (c.length > 1) parts.push({ type: 'LineString', coordinates: c });
        break;
      }
      case 'Polygon': {
        const rings: Position[][] = [];
        for (const b of Array.from(g.children)) {
          if (b.localName === 'outerBoundaryIs' || b.localName === 'innerBoundaryIs') {
            const c = parseKmlCoords(b.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent ?? '');
            if (c.length > 2) {
              // Ringe schließen
              const f = c[0], l = c[c.length - 1];
              if (f[0] !== l[0] || f[1] !== l[1]) c.push([f[0], f[1]]);
              if (b.localName === 'outerBoundaryIs') rings.unshift(c); else rings.push(c);
            }
          }
        }
        if (rings.length) parts.push({ type: 'Polygon', coordinates: rings });
        break;
      }
      case 'MultiGeometry':
        for (const sub of Array.from(g.children)) handle(sub);
        break;
      default:
        break;
    }
  };
  for (const c of Array.from(el.children)) handle(c);
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  return { type: 'GeometryCollection', geometries: parts };
}

export function parseKmlText(text: string, name: string): ParsedGeo {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Die KML-Datei ist kein gültiges XML.');
  const features: Feature[] = [];
  for (const pm of Array.from(doc.getElementsByTagNameNS('*', 'Placemark'))) {
    const geometry = kmlGeometry(pm);
    if (!geometry) continue;
    const properties: Record<string, unknown> = {};
    const nm = childText(pm, 'name');
    if (nm) properties.name = nm;
    const desc = childText(pm, 'description');
    if (desc) properties.description = desc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    for (const d of Array.from(pm.getElementsByTagNameNS('*', 'Data'))) {
      const k = d.getAttribute('name');
      if (k) properties[k] = childText(d, 'value');
    }
    for (const d of Array.from(pm.getElementsByTagNameNS('*', 'SimpleData'))) {
      const k = d.getAttribute('name');
      if (k) properties[k] = (d.textContent ?? '').trim();
    }
    let p: Node | null = pm.parentNode;
    while (p && p.nodeType === 1) {
      const e = p as Element;
      if (e.localName === 'Folder' || e.localName === 'Document') {
        const fn = childText(e, 'name');
        if (fn) { properties.folder = fn; break; }
      }
      p = p.parentNode;
    }
    features.push({ type: 'Feature', geometry, properties });
  }
  if (!features.length) {
    const overlays = doc.getElementsByTagNameNS('*', 'GroundOverlay').length;
    throw new Error(
      overlays
        ? 'Die KML enthält nur Bild-Overlays (GroundOverlay). Das wird nicht unterstützt – bitte Vektordaten exportieren.'
        : 'In der KML wurden keine Objekte (Placemark) gefunden.',
    );
  }
  // KML ist laut Standard immer WGS84 (Länge, Breite).
  return { name, fc: { type: 'FeatureCollection', features }, crs: 4326, note: '' };
}

export function parseKmzBytes(bytes: Uint8Array, name: string): ParsedGeo {
  const files = unzipSync(bytes);
  const keys = Object.keys(files);
  const key = keys.find((k) => /(^|\/)doc\.kml$/i.test(k)) ?? keys.find((k) => /\.kml$/i.test(k));
  if (!key) throw new Error('Die KMZ-Datei enthält keine KML.');
  return parseKmlText(strFromU8(files[key]), name);
}

// ---------------------------------------------------------------- Shapefile

export function parseShapefileBuffers(
  shp: ArrayBuffer | Uint8Array,
  dbf: ArrayBuffer | Uint8Array | undefined,
  prj: string | undefined,
  cpg: string | undefined,
  name: string,
): ParsedGeo {
  const toAb = (b: ArrayBuffer | Uint8Array): ArrayBuffer =>
    b instanceof Uint8Array ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : b;
  const geoms = parseShp(toAb(shp), undefined);
  let rows: Record<string, unknown>[] = [];
  if (dbf) {
    try {
      rows = parseDbf(toAb(dbf), cpg ?? 'windows-1252');
    } catch {
      rows = parseDbf(toAb(dbf), undefined);
    }
  }
  const fc = combine([geoms, rows]) as FeatureCollection;
  const declared = crsFromName(prj);
  const { crs, note } = guessCrs(fc, declared);
  return { name, fc, crs, note };
}

function parseShapefileZip(bytes: Uint8Array, name: string): ParsedGeo[] {
  const files = unzipSync(bytes);
  const keys = Object.keys(files);
  const out: ParsedGeo[] = [];
  const dec = new TextDecoder();
  for (const k of keys.filter((x) => /\.shp$/i.test(x))) {
    const stem = k.slice(0, -4);
    const find = (e: string) => keys.find((x) => x.toLowerCase() === (stem + '.' + e).toLowerCase());
    const dbf = find('dbf');
    const prj = find('prj');
    const cpg = find('cpg');
    out.push(
      parseShapefileBuffers(
        files[k],
        dbf ? files[dbf] : undefined,
        prj ? dec.decode(files[prj]) : undefined,
        cpg ? dec.decode(files[cpg]).trim() : undefined,
        keys.filter((x) => /\.shp$/i.test(x)).length > 1 ? name + ' – ' + stem.split('/').pop() : name,
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------- GeoPackage

export async function parseGeoPackageBytes(bytes: Uint8Array, name: string): Promise<ParsedGeo[]> {
  const initSqlJs = (await import('sql.js')).default;
  const wasmUrl = (await import('sql.js/dist/sql-wasm.wasm?url')).default;
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new SQL.Database(bytes);
  const out: ParsedGeo[] = [];
  try {
    const tables: { table: string; srs: number }[] = [];
    {
      const st = db.prepare("SELECT table_name, srs_id FROM gpkg_contents WHERE data_type = 'features'");
      while (st.step()) {
        const r = st.getAsObject();
        tables.push({ table: String(r.table_name), srs: Number(r.srs_id) });
      }
      st.free();
    }
    if (!tables.length) throw new Error('Das GeoPackage enthält keine Vektor-Tabellen.');

    for (const { table, srs } of tables) {
      let geomCol = 'geom';
      {
        const st = db.prepare('SELECT column_name FROM gpkg_geometry_columns WHERE table_name = ?', [table]);
        if (st.step()) geomCol = String(st.getAsObject().column_name);
        st.free();
      }
      let epsg: number | null = null;
      {
        const st = db.prepare(
          'SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id = ?',
          [srs],
        );
        if (st.step()) {
          const r = st.getAsObject();
          if (String(r.organization).toUpperCase() === 'EPSG') epsg = Number(r.organization_coordsys_id);
          else epsg = crsFromName(String(r.definition ?? ''));
        }
        st.free();
      }
      if (epsg === null) {
        if (srs === 4326) epsg = 4326;
        else if (srs === 2056 || srs === 21781 || srs === 3857) epsg = srs;
      }
      const features: Feature[] = [];
      let truncated = false;
      const st = db.prepare('SELECT * FROM "' + table.replace(/"/g, '""') + '"');
      while (st.step()) {
        if (features.length >= MAX_GPKG_FEATURES) { truncated = true; break; }
        const row = st.getAsObject();
        const blob = row[geomCol] as Uint8Array | null | undefined;
        if (!blob || !(blob instanceof Uint8Array)) continue;
        let geometry: Geometry | null = null;
        try {
          geometry = parseGpkgGeometry(blob).geometry;
        } catch (e) {
          if (features.length === 0 && !out.length) throw e;
          continue;
        }
        if (!geometry) continue;
        const properties: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (k === geomCol) continue;
          properties[k] = v instanceof Uint8Array ? '[binär]' : v;
        }
        features.push({ type: 'Feature', geometry, properties });
      }
      st.free();
      const fc: FeatureCollection = { type: 'FeatureCollection', features };
      const guessed = guessCrs(fc, epsg);
      out.push({
        name: tables.length > 1 ? name + ' – ' + table : name,
        fc,
        crs: guessed.crs,
        note: [truncated ? 'Nur die ersten ' + MAX_GPKG_FEATURES + ' Objekte geladen.' : '', guessed.note].filter(Boolean).join(' '),
      });
    }
  } finally {
    db.close();
  }
  return out;
}

// ---------------------------------------------------------------- Einstieg

export async function parseGeoFiles(files: File[]): Promise<ParseOutcome> {
  const results: ParsedGeo[] = [];
  const errors: string[] = [];

  // lose Shapefile-Teile (.shp/.dbf/.prj/.cpg) nach Dateiname gruppieren
  const groups = new Map<string, { shp?: File; dbf?: File; prj?: File; cpg?: File }>();
  const singles: File[] = [];
  for (const f of files) {
    const e = ext(f.name);
    if (e === 'shp' || e === 'dbf' || e === 'prj' || e === 'cpg') {
      const key = baseName(f.name).toLowerCase();
      const g = groups.get(key) ?? {};
      (g as Record<string, File>)[e] = f;
      groups.set(key, g);
    } else {
      singles.push(f);
    }
  }

  for (const f of singles) {
    try {
      const e = ext(f.name);
      const nm = baseName(f.name);
      if (e === 'geojson' || e === 'json') results.push(parseGeoJsonText(await f.text(), nm));
      else if (e === 'kml') results.push(parseKmlText(await f.text(), nm));
      else if (e === 'kmz') results.push(parseKmzBytes(new Uint8Array(await f.arrayBuffer()), nm));
      else if (e === 'zip') {
        const r = parseShapefileZip(new Uint8Array(await f.arrayBuffer()), nm);
        if (!r.length) throw new Error('Die ZIP-Datei enthält kein Shapefile (.shp).');
        results.push(...r);
      } else if (e === 'gpkg') results.push(...(await parseGeoPackageBytes(new Uint8Array(await f.arrayBuffer()), nm)));
      else throw new Error('Dateityp ".' + e + '" wird nicht unterstützt (erlaubt: KML, KMZ, GeoJSON, Shapefile als ZIP oder .shp/.dbf/.prj, GeoPackage).');
    } catch (err) {
      errors.push(f.name + ': ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  for (const [key, g] of groups) {
    try {
      if (!g.shp) throw new Error('Zu ' + key + ' fehlt die .shp-Datei.');
      results.push(
        parseShapefileBuffers(
          await g.shp.arrayBuffer(),
          g.dbf ? await g.dbf.arrayBuffer() : undefined,
          g.prj ? await g.prj.text() : undefined,
          g.cpg ? (await g.cpg.text()).trim() : undefined,
          baseName(g.shp.name),
        ),
      );
    } catch (err) {
      errors.push(key + '.shp: ' + (err instanceof Error ? err.message : String(err)));
    }
  }
  return { results, errors };
}
