import type { FeatureCollection } from 'geojson';

export type WfsSource = { baseUrl: string; version: string; jsonFormat?: string; typeName: string };

/** Vektor-Ebene (importierte Datei oder WFS). Koordinaten in `raw` im System `crs`. */
export type VectorLayer = {
  id: string;
  kind: 'vector';
  name: string;
  raw: FeatureCollection;
  crs: number | null;
  visible: boolean;
  color: string;
  source: string;
  note: string;
  wfs?: WfsSource;
};

/** Kartenbild-Ebene aus einem WMS. */
export type WmsLayer = {
  id: string;
  kind: 'wms';
  name: string;
  url: string;
  layerName: string;
  visible: boolean;
  opacity: number;
};

export type GeoLayer = VectorLayer | WmsLayer;

export const LAYER_COLORS = ['#22d3ee', '#f472b6', '#a3e635', '#fb923c', '#c084fc', '#facc15', '#60a5fa', '#34d399'];

let counter = 0;
export function newLayerId(): string {
  counter += 1;
  return 'geo-' + Date.now().toString(36) + '-' + counter;
}

export type BaseMapId = 'swissimage' | 'pixelkarte' | 'pixelkarte-grau' | 'osm' | 'none';

export const BASE_MAPS: { id: BaseMapId; label: string; url: string | null; attribution: string }[] = [
  {
    id: 'swissimage',
    label: 'swisstopo Luftbild (SWISSIMAGE)',
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
    attribution: '© swisstopo',
  },
  {
    id: 'pixelkarte',
    label: 'swisstopo Landeskarte (farbig)',
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg',
    attribution: '© swisstopo',
  },
  {
    id: 'pixelkarte-grau',
    label: 'swisstopo Landeskarte (grau)',
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg',
    attribution: '© swisstopo',
  },
  {
    id: 'osm',
    label: 'OpenStreetMap',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap-Mitwirkende',
  },
  { id: 'none', label: 'Ohne Hintergrund', url: null, attribution: '' },
];

/** Vorschläge für den Dienste-Reiter. Die Ebenen-Namen werden immer vom Dienst selbst abgefragt. */
export const SERVICE_PRESETS: { label: string; url: string }[] = [
  { label: 'Stadt Zürich – Baumkataster (WFS)', url: 'https://www.ogd.stadt-zuerich.ch/wfs/geoportal/Baumkataster' },
  { label: 'Stadt Zürich – Baumkataster (WMS)', url: 'https://www.ogd.stadt-zuerich.ch/wms/geoportal/Baumkataster' },
  { label: 'Bund – geo.admin.ch (WMS)', url: 'https://wms.geo.admin.ch/' },
];
