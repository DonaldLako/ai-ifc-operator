import type { FeatureCollection } from 'geojson';
import { parseGeoJsonText, swapXY, type ParsedGeo } from './parsers';
import { detectCrs } from './crs';

/**
 * Anbindung an OGC-Dienste (WMS = Kartenbild, WFS = Vektordaten).
 *
 * Im Browser gilt CORS: viele Behörden-Server erlauben keinen direkten Abruf.
 * In der Desktop-App läuft der Abruf über den Hauptprozess (window.desktop.fetch)
 * und hat diese Einschränkung nicht.
 */

export async function httpGetText(url: string): Promise<string> {
  if (typeof window !== 'undefined' && window.desktop?.fetch) {
    const r = await window.desktop.fetch({ url, method: 'GET', headers: {} });
    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (r.text || '').slice(0, 200));
    return r.text;
  }
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(
      'Der Dienst ist im Browser nicht erreichbar (vermutlich CORS-Sperre). In der Desktop-App funktioniert der Abruf.',
    );
  }
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText);
  return res.text();
}

export type ServiceKind = 'wms' | 'wfs';

export type ServiceLayer = { name: string; title: string; defaultCrs?: string };

export type Capabilities = {
  kind: ServiceKind;
  title: string;
  /** Basis-URL ohne OGC-Parameter. */
  baseUrl: string;
  version: string;
  layers: ServiceLayer[];
  /** WFS: bevorzugtes JSON-Ausgabeformat des Dienstes (falls angeboten). */
  jsonFormat?: string;
};

/** Entfernt OGC-Parameter (SERVICE, REQUEST, VERSION …) aus einer eingegebenen URL. */
export function cleanServiceUrl(input: string): string {
  const u = new URL(input.trim());
  for (const k of Array.from(u.searchParams.keys())) {
    if (/^(service|request|version|layers|layer|typename|typenames|format|crs|srs|srsname|bbox|width|height|styles|outputformat|maxfeatures|count)$/i.test(k)) {
      u.searchParams.delete(k);
    }
  }
  return u.toString().replace(/\?$/, '');
}

function withParams(base: string, params: Record<string, string>): string {
  const sep = base.includes('?') ? (/[?&]$/.test(base) ? '' : '&') : '?';
  return (
    base +
    sep +
    Object.entries(params)
      .map(([k, v]) => k + '=' + encodeURIComponent(v).replace(/%2C/g, ',').replace(/%3A/g, ':'))
      .join('&')
  );
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').trim();
}

function childrenByName(el: Element, local: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === local);
}

export function parseCapabilities(xml: string, baseUrl: string): Capabilities {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Die Antwort des Dienstes ist kein gültiges XML.');
  const root = doc.documentElement;
  const rn = root.localName;

  if (/WMS_Capabilities|WMT_MS_Capabilities/.test(rn)) {
    const version = root.getAttribute('version') ?? '1.3.0';
    const service = childrenByName(root, 'Service')[0];
    const layers: ServiceLayer[] = [];
    const walk = (layer: Element) => {
      const name = text(childrenByName(layer, 'Name')[0]);
      const title = text(childrenByName(layer, 'Title')[0]);
      if (name) layers.push({ name, title: title || name });
      for (const sub of childrenByName(layer, 'Layer')) walk(sub);
    };
    const cap = childrenByName(root, 'Capability')[0];
    if (cap) for (const l of childrenByName(cap, 'Layer')) walk(l);
    if (!layers.length) throw new Error('Der WMS enthält keine abrufbaren Ebenen.');
    return { kind: 'wms', title: text(service && childrenByName(service, 'Title')[0]) || 'WMS', baseUrl, version, layers };
  }

  if (/WFS_Capabilities/.test(rn)) {
    const version = root.getAttribute('version') ?? '1.1.0';
    const ident = Array.from(root.getElementsByTagNameNS('*', 'Title'))[0];
    const layers: ServiceLayer[] = [];
    for (const ft of Array.from(root.getElementsByTagNameNS('*', 'FeatureType'))) {
      const name = text(childrenByName(ft, 'Name')[0]);
      if (!name) continue;
      layers.push({
        name,
        title: text(childrenByName(ft, 'Title')[0]) || name,
        defaultCrs: text(childrenByName(ft, 'DefaultSRS')[0] ?? childrenByName(ft, 'DefaultCRS')[0]) || undefined,
      });
    }
    if (!layers.length) throw new Error('Der WFS enthält keine Objektarten (FeatureType).');
    // JSON-Ausgabeformat suchen (GeoServer: application/json; MapServer: GEOJSON; QGIS: GeoJSON)
    let jsonFormat: string | undefined;
    for (const v of Array.from(root.getElementsByTagNameNS('*', 'Value'))) {
      const t = text(v);
      if (/json/i.test(t) && !/topojson/i.test(t)) { jsonFormat = t; break; }
    }
    if (!jsonFormat) {
      for (const f of Array.from(root.getElementsByTagNameNS('*', 'Format'))) {
        const t = text(f);
        if (/json/i.test(t) && !/topojson/i.test(t)) { jsonFormat = t; break; }
      }
    }
    return { kind: 'wfs', title: text(ident) || 'WFS', baseUrl, version, layers, jsonFormat };
  }

  throw new Error('Unbekannte Antwort (weder WMS- noch WFS-Capabilities).');
}

/** Holt GetCapabilities. Probiert zuerst WMS, dann WFS (je nach Pfad der URL). */
export async function loadCapabilities(input: string, prefer?: ServiceKind): Promise<Capabilities> {
  const base = cleanServiceUrl(input);
  const order: ServiceKind[] = prefer ? [prefer] : /wfs/i.test(base) ? ['wfs', 'wms'] : ['wms', 'wfs'];
  let lastErr: unknown;
  for (const kind of order) {
    const url = withParams(base, {
      SERVICE: kind.toUpperCase(),
      REQUEST: 'GetCapabilities',
      VERSION: kind === 'wms' ? '1.3.0' : '1.1.0',
    });
    try {
      return parseCapabilities(await httpGetText(url), base);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** WFS-GetFeature-URL; BBOX in LV95 (EPSG:2056). */
export function wfsGetFeatureUrl(
  caps: Pick<Capabilities, 'baseUrl' | 'version' | 'jsonFormat'>,
  typeName: string,
  bboxLv95: [number, number, number, number] | null,
  maxFeatures = 5000,
): string {
  const params: Record<string, string> = {
    SERVICE: 'WFS',
    VERSION: caps.version || '1.1.0',
    REQUEST: 'GetFeature',
    TYPENAME: typeName,
    OUTPUTFORMAT: caps.jsonFormat ?? 'application/json',
    SRSNAME: 'EPSG:2056',
    MAXFEATURES: String(maxFeatures),
  };
  if (bboxLv95) params.BBOX = bboxLv95.map((n) => n.toFixed(1)).join(',') + ',EPSG:2056';
  return withParams(caps.baseUrl, params);
}

/** Lädt Objekte eines WFS und bringt sie in ein bekanntes System. */
export async function loadWfsFeatures(
  caps: Pick<Capabilities, 'baseUrl' | 'version' | 'jsonFormat'>,
  typeName: string,
  bboxLv95: [number, number, number, number] | null,
  maxFeatures = 5000,
): Promise<ParsedGeo> {
  const body = await httpGetText(wfsGetFeatureUrl(caps, typeName, bboxLv95, maxFeatures));
  if (/^\s*</.test(body)) {
    // XML-Fehlermeldung (ExceptionReport) oder GML statt JSON
    const msg = /<(?:ows:)?ExceptionText[^>]*>([\s\S]*?)<\/(?:ows:)?ExceptionText>/i.exec(body)?.[1];
    throw new Error(msg ? 'Der Dienst meldet: ' + msg.trim() : 'Der Dienst liefert kein GeoJSON. Das gewählte Ausgabeformat wird nicht unterstützt.');
  }
  const parsed = parseGeoJsonText(body, typeName);
  return fixAxisOrder(parsed);
}

/** Manche Dienste liefern trotz Anfrage Breite/Länge statt Länge/Breite, oder WGS84 statt LV95. */
export function fixAxisOrder(p: ParsedGeo): ParsedGeo {
  if (p.crs === 4326 || p.crs === null) {
    const c = firstXY(p.fc);
    // Schweiz: Breite ≈ 45–48, Länge ≈ 5–11 → wenn x im Breitenbereich und y im Längenbereich liegt, vertauschen
    if (c && c[0] > 44 && c[0] < 49 && c[1] > 5 && c[1] < 12) {
      return { ...p, fc: swapXY(p.fc), crs: 4326, note: 'Achsenreihenfolge (Breite/Länge) korrigiert.' };
    }
  }
  if (p.crs === null && p.fc.features.length) {
    const c = firstXY(p.fc);
    const g = c ? detectCrs(c[0], c[1]) : null;
    if (g) return { ...p, crs: g };
  }
  return p;
}

function firstXY(fc: FeatureCollection): [number, number] | null {
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const walk = (a: unknown): [number, number] | null => {
      if (Array.isArray(a)) {
        if (typeof a[0] === 'number' && typeof a[1] === 'number') return [a[0], a[1]];
        for (const s of a) { const r = walk(s); if (r) return r; }
      }
      return null;
    };
    const r = walk('coordinates' in g ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.map((s) => ('coordinates' in s ? s.coordinates : null)) : null);
    if (r) return r;
  }
  return null;
}
