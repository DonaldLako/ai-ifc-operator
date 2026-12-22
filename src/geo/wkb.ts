import type { Geometry, Position } from 'geojson';

/**
 * WKB-/EWKB-Leser (Punkt, Linie, Polygon, Multi*, GeometryCollection) und
 * GeoPackage-Geometrie-Header. Kurven (CircularString usw.) werden nicht
 * unterstützt und führen zu einem Fehler mit klarer Meldung.
 */
export function parseWkb(buf: Uint8Array, start = 0): { geometry: Geometry; end: number } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = start;

  function readGeom(): Geometry {
    const little = dv.getUint8(p) === 1;
    p += 1;
    let type = dv.getUint32(p, little);
    p += 4;
    let hasZ = false;
    let hasM = false;
    // EWKB-Flags
    if (type & 0x80000000) hasZ = true;
    if (type & 0x40000000) hasM = true;
    if (type & 0x20000000) p += 4; // SRID überspringen
    type &= 0x0fffffff;
    // ISO-WKB: 1000 = Z, 2000 = M, 3000 = ZM
    if (type >= 3000) { hasZ = true; hasM = true; type -= 3000; }
    else if (type >= 2000) { hasM = true; type -= 2000; }
    else if (type >= 1000) { hasZ = true; type -= 1000; }

    const readPoint = (): Position => {
      const x = dv.getFloat64(p, little); p += 8;
      const y = dv.getFloat64(p, little); p += 8;
      let z: number | undefined;
      if (hasZ) { z = dv.getFloat64(p, little); p += 8; }
      if (hasM) p += 8;
      return z === undefined || Number.isNaN(z) ? [x, y] : [x, y, z];
    };
    const readPoints = (): Position[] => {
      const n = dv.getUint32(p, little); p += 4;
      const out: Position[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = readPoint();
      return out;
    };
    const readRings = (): Position[][] => {
      const n = dv.getUint32(p, little); p += 4;
      const out: Position[][] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = readPoints();
      return out;
    };

    switch (type) {
      case 1: {
        const c = readPoint();
        // leerer Punkt wird als NaN geschrieben
        if (Number.isNaN(c[0])) return { type: 'MultiPoint', coordinates: [] };
        return { type: 'Point', coordinates: c };
      }
      case 2: return { type: 'LineString', coordinates: readPoints() };
      case 3: return { type: 'Polygon', coordinates: readRings() };
      case 4: case 5: case 6: case 7: {
        const n = dv.getUint32(p, little); p += 4;
        const parts: Geometry[] = [];
        for (let i = 0; i < n; i++) parts.push(readGeom());
        if (type === 4) return { type: 'MultiPoint', coordinates: parts.map((g) => (g as { coordinates: Position }).coordinates) };
        if (type === 5) return { type: 'MultiLineString', coordinates: parts.map((g) => (g as { coordinates: Position[] }).coordinates) };
        if (type === 6) return { type: 'MultiPolygon', coordinates: parts.map((g) => (g as { coordinates: Position[][] }).coordinates) };
        return { type: 'GeometryCollection', geometries: parts };
      }
      default:
        throw new Error('WKB-Geometrietyp ' + type + ' wird nicht unterstützt (z. B. Kurven). Bitte in GIS zu Linien/Polygonen umwandeln.');
    }
  }

  const geometry = readGeom();
  return { geometry, end: p };
}

/** GeoPackage-Geometrie-Blob: Header 'GP' + Version + Flags + SRS-ID (+ Envelope) + WKB. */
export function parseGpkgGeometry(blob: Uint8Array): { geometry: Geometry | null; srsId: number } {
  if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) {
    throw new Error('Keine gültige GeoPackage-Geometrie.');
  }
  const flags = blob[3];
  const little = (flags & 1) === 1;
  const envelope = (flags >> 1) & 7;
  const empty = ((flags >> 4) & 1) === 1;
  const srsId = new DataView(blob.buffer, blob.byteOffset, blob.byteLength).getInt32(4, little);
  const envSize = [0, 32, 48, 48, 64][envelope] ?? 0;
  if (empty) return { geometry: null, srsId };
  return { geometry: parseWkb(blob, 8 + envSize).geometry, srsId };
}
