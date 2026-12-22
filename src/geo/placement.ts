import type { GeoreferenceInfo } from '@ifc-lite/parser';
import { crsFromName, detectCrs, fromLonLat, isSupportedCrs, makeTransform } from './crs';

/**
 * Wo steht ein IFC-Modell in der Welt?
 *
 * Quelle in dieser Reihenfolge:
 *  1. manuell gesetzt (Karte angeklickt / Koordinaten eingegeben)
 *  2. IfcMapConversion bzw. ePSet_MapConversion (Rechtswerte/Hochwerte + Drehung)
 *  3. IfcSite Breite/Länge (ungenau, nur als Notlösung)
 *  4. Rohkoordinaten (Modell liegt schon in Landeskoordinaten, ohne Metadaten)
 */

export type PlacementKind = 'manual' | 'mapConversion' | 'site' | 'raw' | 'none';

export type Placement = {
  kind: PlacementKind;
  /** System der Werte e/n. null = nicht erkannt, in der Oberfläche wählen. */
  epsg: number | null;
  /** Weltkoordinaten des lokalen Modell-Ursprungs (0,0,0). */
  e: number;
  n: number;
  h: number;
  /** Winkel der lokalen X-Achse gegen Ost, in Grad, gegen den Uhrzeigersinn. */
  rotationDeg: number;
  /** Massstab lokal → Karte (fast immer 1). */
  scale: number;
  note: string;
};

export type ManualGeoref = {
  epsg: number;
  e: number;
  n: number;
  h: number;
  rotationDeg: number;
};

export const NO_PLACEMENT: Placement = {
  kind: 'none', epsg: null, e: 0, n: 0, h: 0, rotationDeg: 0, scale: 1,
  note: 'Keine Georeferenz im Modell.',
};

const SWISS_LON = [5.8, 10.7];
const SWISS_LAT = [45.7, 47.9];

function utmEpsgFor(lon: number): number | null {
  const zone = Math.floor((lon + 180) / 6) + 1;
  if (zone === 32) return 32632;
  if (zone === 33) return 32633;
  return null;
}

/** IfcMapConversion.Scale ist meist 1; 0.001 steht für mm-Dateien – dort sind unsere Meter-Koordinaten schon korrekt. */
function effectiveScale(scale: number | undefined): number {
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return 1;
  if (Math.abs(scale - 1) < 0.01) return scale;
  if (Math.abs(scale - 0.001) < 0.0001 || Math.abs(scale - 1000) < 0.1) return 1;
  return scale;
}

export function placementFromManual(m: ManualGeoref): Placement {
  return { kind: 'manual', epsg: m.epsg, e: m.e, n: m.n, h: m.h, rotationDeg: m.rotationDeg, scale: 1, note: 'Manuell gesetzt.' };
}

/**
 * @param info        Georeferenz aus der IFC-Datei
 * @param opts.manual vom Nutzer gesetzte Position (hat Vorrang)
 * @param opts.epsgOverride vom Nutzer gewähltes System, wenn die Datei keines nennt
 * @param opts.rawSample ein Punkt der Rohkoordinaten (für Modelle ohne Metadaten)
 */
export function placementFromGeoref(
  info: GeoreferenceInfo,
  opts: {
    hasLargeCoordinates: boolean;
    manual?: ManualGeoref | null;
    epsgOverride?: number | null;
    rawSample?: [number, number] | null;
  },
): Placement {
  if (opts.manual) return placementFromManual(opts.manual);
  const mc = info.mapConversion;

  if (mc && info.source === 'siteLocation') {
    const lon = mc.eastings;
    const lat = mc.northings;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return NO_PLACEMENT;
    const inCH = lon > SWISS_LON[0] && lon < SWISS_LON[1] && lat > SWISS_LAT[0] && lat < SWISS_LAT[1];
    const epsg = opts.epsgOverride ?? (inCH ? 2056 : utmEpsgFor(lon));
    if (!epsg || !isSupportedCrs(epsg)) {
      return { ...NO_PLACEMENT, note: 'IfcSite hat Länge/Breite, aber dafür ist kein Projektsystem bekannt.' };
    }
    const [e, n] = fromLonLat(epsg, lon, lat);
    return {
      kind: 'site', epsg, e, n, h: mc.orthogonalHeight, rotationDeg: 0, scale: 1,
      note: 'Nur aus IfcSite-Länge/Breite (ungenau, oft mehrere Meter bis Hunderte Meter daneben).',
    };
  }

  if (mc) {
    const unit = info.projectedCRS?.mapUnitScale ?? 1;
    const e = mc.eastings * unit;
    const n = mc.northings * unit;
    const epsg = opts.epsgOverride ?? crsFromName(info.projectedCRS?.name) ?? detectCrs(e, n);
    const a = mc.xAxisAbscissa ?? 1;
    const b = mc.xAxisOrdinate ?? 0;
    const rot = Math.abs(a) < 1e-12 && Math.abs(b) < 1e-12 ? 0 : (Math.atan2(b, a) * 180) / Math.PI;
    const known = epsg && isSupportedCrs(epsg) && epsg !== 4326;
    return {
      kind: 'mapConversion',
      epsg: known ? epsg : null,
      e, n, h: mc.orthogonalHeight * unit,
      rotationDeg: rot,
      scale: effectiveScale(mc.scale),
      note: known
        ? 'IfcMapConversion' + (info.projectedCRS?.name ? ' (' + info.projectedCRS.name + ')' : '')
        : 'IfcMapConversion vorhanden, aber das Koordinatensystem' +
          (info.projectedCRS?.name ? ' «' + info.projectedCRS.name + '»' : '') + ' ist unbekannt – bitte wählen.',
    };
  }

  if (opts.hasLargeCoordinates) {
    const s = opts.rawSample;
    const epsg = opts.epsgOverride ?? (s ? detectCrs(s[0], s[1]) : null);
    return {
      kind: 'raw',
      epsg: epsg && isSupportedCrs(epsg) && epsg !== 4326 ? epsg : null,
      e: 0, n: 0, h: 0, rotationDeg: 0, scale: 1,
      note: 'Keine IfcMapConversion; die Rohkoordinaten sehen nach Landeskoordinaten aus und werden so gelesen.',
    };
  }

  return NO_PLACEMENT;
}

/** Lokale Modell-Koordinaten (Meter, IFC-Achsen) → Weltkoordinaten des Systems p.epsg. */
export function localToWorld(p: Placement, x: number, y: number): [number, number] {
  const r = (p.rotationDeg * Math.PI) / 180;
  const a = Math.cos(r);
  const b = Math.sin(r);
  return [p.e + p.scale * (a * x - b * y), p.n + p.scale * (b * x + a * y)];
}

/** Umgekehrt: Weltkoordinaten → lokale Koordinaten (für «auf Karte klicken, Ursprung dorthin»). */
export function worldToLocal(p: Placement, e: number, n: number): [number, number] {
  const r = (p.rotationDeg * Math.PI) / 180;
  const a = Math.cos(r);
  const b = Math.sin(r);
  const dx = (e - p.e) / p.scale;
  const dy = (n - p.n) / p.scale;
  return [a * dx + b * dy, -b * dx + a * dy];
}

// ------------------------------------------------------------------ Umriss

type Pt = [number, number];

/** Konvexe Hülle (Monotone Chain). */
export function convexHull(points: Pt[]): Pt[] {
  if (points.length < 3) return points.slice();
  const pts = points.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/**
 * Umriss (konvexe Hülle) aus Mesh-Positionen im Render-Raum (Y oben).
 * Rückgabe in lokalen IFC-Koordinaten: X = rx, Y = -rz.
 *
 * @param shift   [dx, dz]: alles, was die App im Render-Raum auf das Modell addiert hat
 *                (Ausrichtungs-Delta + manuelle Verschiebung)
 * @param rtc     RTC-Verschiebung bei Rohkoordinaten (IFC-Achsen), sonst undefined
 */
export function hullFromPositions(
  arrays: ArrayLike<number>[],
  shift: [number, number],
  rtc?: { x: number; y: number },
  maxSamples = 60000,
): Pt[] {
  let total = 0;
  for (const a of arrays) total += a.length / 3;
  const stride = Math.max(1, Math.floor(total / maxSamples));
  const pts: Pt[] = [];
  let k = 0;
  for (const a of arrays) {
    for (let i = 0; i + 2 < a.length; i += 3) {
      if (k++ % stride !== 0) continue;
      const x = a[i] - shift[0];
      const z = a[i + 2] - shift[1];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      pts.push([x + (rtc?.x ?? 0), -z + (rtc?.y ?? 0)]);
    }
  }
  return convexHull(pts);
}

/** Hülle (lokal) → Länge/Breite für Leaflet. Gibt null zurück, wenn das System unbekannt ist. */
export function hullToLatLng(p: Placement, hull: Pt[], nudgeEN: [number, number] = [0, 0]): [number, number][] | null {
  if (!p.epsg || p.kind === 'none') return null;
  const toLL = makeTransform(p.epsg, 4326);
  return hull.map(([x, y]) => {
    const [e, n] = localToWorld(p, x, y);
    const [lon, lat] = toLL(e + nudgeEN[0], n + nudgeEN[1]);
    return [lat, lon] as [number, number];
  });
}

export function originLatLng(p: Placement, nudgeEN: [number, number] = [0, 0]): [number, number] | null {
  if (!p.epsg || p.kind === 'none') return null;
  const [lon, lat] = makeTransform(p.epsg, 4326)(p.e + nudgeEN[0], p.n + nudgeEN[1]);
  return [lat, lon];
}
