import proj4 from 'proj4';

/**
 * Koordinatensysteme, die die App kennt. Alles andere wird nicht geraten,
 * sondern muss in der Oberfläche gewählt werden.
 *
 * Genauigkeit: Die Schweizer Systeme laufen über eine Helmert-Näherung
 * (proj4, towgs84). Sie ist auf ca. 1 m genau. Das genügt für Karte und
 * Lageplan, ersetzt aber keine amtliche Umrechnung (swisstopo REFRAME).
 */
const DEFS: Record<number, string> = {
  2056:
    '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs',
  21781:
    '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=600000 +y_0=200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs',
  32632: '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs',
  32633: '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs',
  25832: '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  25833: '+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
};

for (const [code, def] of Object.entries(DEFS)) proj4.defs('EPSG:' + code, def);

export const SUPPORTED_CRS: { code: number; label: string }[] = [
  { code: 2056, label: 'CH1903+ / LV95 (EPSG:2056)' },
  { code: 21781, label: 'CH1903 / LV03 (EPSG:21781)' },
  { code: 4326, label: 'WGS84 Länge/Breite (EPSG:4326)' },
  { code: 3857, label: 'Web-Mercator (EPSG:3857)' },
  { code: 25832, label: 'ETRS89 / UTM 32N (EPSG:25832)' },
  { code: 32632, label: 'WGS84 / UTM 32N (EPSG:32632)' },
];

export function isSupportedCrs(code: number | null | undefined): code is number {
  return code === 4326 || code === 3857 || (typeof code === 'number' && code in DEFS);
}

export function crsLabel(code: number | null | undefined): string {
  if (!code) return 'unbekannt';
  return SUPPORTED_CRS.find((c) => c.code === code)?.label ?? 'EPSG:' + code;
}

/** Liest einen EPSG-Code aus einem Namen: "EPSG:2056", "urn:ogc:def:crs:EPSG::2056",
 *  "CH1903+ / LV95", "CH1903_LV03", "WGS 84", WKT-.prj-Text usw. */
export function crsFromName(name: string | null | undefined): number | null {
  if (!name) return null;
  const s = String(name);
  const epsg = /EPSG["']?\s*[:,]+\s*["']?(\d{4,6})/i.exec(s) ?? /AUTHORITY\["EPSG","(\d{4,6})"\]\s*\]\s*$/i.exec(s);
  if (epsg) return Number(epsg[1]);
  if (/LV95|CH1903\+|CH1903_LV95/i.test(s)) return 2056;
  if (/LV03|CH1903/i.test(s)) return 21781;
  const utm = /(WGS[_ ]?(?:19)?84|ETRS[_ ]?(?:19)?89)[^"]*UTM[_ ]zone[_ ](\d{2})N/i.exec(s);
  if (utm) {
    const zone = Number(utm[2]);
    const etrs = /ETRS/i.test(utm[1]);
    if (zone === 32) return etrs ? 25832 : 32632;
    if (zone === 33) return etrs ? 25833 : 32633;
  }
  if (/GEOGCS\["?GCS_WGS_1984|GEOGCS\["?WGS 84/i.test(s) && !/PROJCS/i.test(s)) return 4326;
  if (/^\s*WGS\s?-?84\s*$/i.test(s)) return 4326;
  return null;
}

/** Rät das System anhand der Zahlenbereiche (für die Schweiz). */
export function detectCrs(x: number, y: number): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) <= 180 && Math.abs(y) <= 90) return 4326;
  if (x > 2_400_000 && x < 2_900_000 && y > 1_000_000 && y < 1_400_000) return 2056;
  if (x > 450_000 && x < 850_000 && y > 50_000 && y < 320_000) return 21781;
  if (Math.abs(x) <= 20_037_508 && Math.abs(y) <= 20_037_508 && x > 600_000 && x < 1_300_000 && y > 5_700_000 && y < 6_100_000) {
    return 3857;
  }
  return null;
}

function name(code: number) {
  return 'EPSG:' + code;
}

export type Xform = (x: number, y: number) => [number, number];

export function makeTransform(from: number, to: number): Xform {
  if (from === to) return (x, y) => [x, y];
  const conv = proj4(name(from), name(to));
  return (x, y) => {
    const out = conv.forward([x, y]);
    return [out[0], out[1]];
  };
}

/** [lat, lon] für Leaflet. */
export function toLatLon(code: number, x: number, y: number): [number, number] {
  const [lon, lat] = makeTransform(code, 4326)(x, y);
  return [lat, lon];
}

export function fromLonLat(code: number, lon: number, lat: number): [number, number] {
  return makeTransform(4326, code)(lon, lat);
}
