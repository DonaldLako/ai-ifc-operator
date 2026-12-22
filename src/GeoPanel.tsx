import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { FeatureCollection } from 'geojson';
import { SUPPORTED_CRS, crsLabel, makeTransform, isSupportedCrs } from './geo/crs.js';
import { describeFc, fcBounds, parseGeoFiles, reprojectFc } from './geo/parsers.js';
import {
  loadCapabilities,
  loadWfsFeatures,
  type Capabilities,
  type ServiceKind,
} from './geo/ogc.js';
import {
  hullToLatLng,
  localToWorld,
  originLatLng,
  type ManualGeoref,
  type Placement,
} from './geo/placement.js';
import {
  BASE_MAPS,
  LAYER_COLORS,
  SERVICE_PRESETS,
  newLayerId,
  type BaseMapId,
  type GeoLayer,
  type VectorLayer,
  type WmsLayer,
} from './geo/layers.js';

export type GeoModel = {
  modelId: string;
  fileName: string;
  placement: Placement;
  /** Umriss in lokalen IFC-Koordinaten (Meter), null wenn (noch) keine Geometrie da ist. */
  hull: [number, number][] | null;
  /** Manuelle Verschiebung im Viewer in Ost/Nord-Metern (wird zur Georeferenz addiert). */
  nudgeEN: [number, number];
};

const MODEL_COLORS = ['#f5a623', '#38bdf8', '#34d399', '#f87171', '#c084fc', '#fbbf24', '#2dd4bf', '#fb7185'];
const MAX_DISPLAY_FEATURES = 20000;
const LS_BASE = 'ifc-lite-viewer:geo-base';
const LS_WMS = 'ifc-lite-viewer:geo-wms';
const LS_URLS = 'ifc-lite-viewer:geo-urls';

function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function lsSet(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ohne Speicher weiterarbeiten */
  }
}

export function loadSavedWmsLayers(): WmsLayer[] {
  return lsGet<WmsLayer[]>(LS_WMS, []).filter((l) => l && l.kind === 'wms' && l.url && l.layerName);
}

function fmt(n: number, d = 2) {
  return n.toLocaleString('de-CH', { minimumFractionDigits: d, maximumFractionDigits: d });
}

function popupFor(props: Record<string, unknown> | null | undefined): HTMLElement | null {
  const entries = Object.entries(props ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .slice(0, 14);
  if (!entries.length) return null;
  const box = document.createElement('div');
  box.className = 'geoPopup';
  for (const [k, v] of entries) {
    const row = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = k + ': ';
    row.appendChild(b);
    row.appendChild(document.createTextNode(String(v).slice(0, 200)));
    box.appendChild(row);
  }
  return box;
}

type Tab = 'models' | 'layers' | 'services' | 'base';

export default function GeoPanel(props: {
  models: GeoModel[];
  layers: GeoLayer[];
  onLayers: (updater: (prev: GeoLayer[]) => GeoLayer[]) => void;
  onSetManual: (modelId: string, m: ManualGeoref | null) => void;
  onSetEpsg: (modelId: string, epsg: number | null) => void;
  hasManual: (modelId: string) => boolean;
  onClose: () => void;
}) {
  const { models, layers, onLayers } = props;
  const [tab, setTab] = useState<Tab>('models');
  const [base, setBase] = useState<BaseMapId>(() => lsGet<BaseMapId>(LS_BASE, 'swissimage'));
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [placingId, setPlacingId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [mouse, setMouse] = useState('');
  const [dropActive, setDropActive] = useState(false);

  const mapDiv = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const modelGroupRef = useRef<L.LayerGroup | null>(null);
  const vectorRefs = useRef(new Map<string, { key: string; layer: L.GeoJSON }>());
  const wmsRefs = useRef(new Map<string, { key: string; layer: L.TileLayer.WMS }>());
  const placingRef = useRef<string | null>(null);
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const onSetManualRef = useRef(props.onSetManual);
  onSetManualRef.current = props.onSetManual;
  const fittedRef = useRef(false);

  // ---------------------------------------------------------------- Karte anlegen
  useEffect(() => {
    if (!mapDiv.current) return;
    const map = L.map(mapDiv.current, { preferCanvas: true, zoomControl: true, worldCopyJump: false }).setView(
      [47.3769, 8.5417],
      12,
    );
    mapRef.current = map;
    modelGroupRef.current = L.layerGroup().addTo(map);

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      try {
        const [x, y] = makeTransform(4326, 2056)(e.latlng.lng, e.latlng.lat);
        setMouse('LV95  E ' + fmt(x, 0) + '  N ' + fmt(y, 0));
      } catch {
        setMouse('');
      }
    });
    map.on('click', (e: L.LeafletMouseEvent) => {
      const id = placingRef.current;
      if (!id) return;
      const m = modelsRef.current.find((x) => x.modelId === id);
      if (!m) return;
      const epsg = m.placement.epsg && isSupportedCrs(m.placement.epsg) && m.placement.epsg !== 4326 ? m.placement.epsg : 2056;
      const [ce, cn] = makeTransform(4326, epsg)(e.latlng.lng, e.latlng.lat);
      // Mittelpunkt des Modell-Umrisses auf den Klickpunkt legen
      let cx = 0;
      let cy = 0;
      if (m.hull && m.hull.length) {
        cx = m.hull.reduce((s, p) => s + p[0], 0) / m.hull.length;
        cy = m.hull.reduce((s, p) => s + p[1], 0) / m.hull.length;
      }
      const p0: Placement = { ...m.placement, epsg, e: 0, n: 0 };
      const [ox, oy] = localToWorld(p0, cx, cy);
      onSetManualRef.current(id, {
        epsg,
        e: ce - ox,
        n: cn - oy,
        h: m.placement.h,
        rotationDeg: m.placement.rotationDeg,
      });
      placingRef.current = null;
      setPlacingId(null);
      setStatus('Modell «' + m.fileName + '» auf den angeklickten Punkt gesetzt (Mittelpunkt des Modells).');
    });

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(mapDiv.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      modelGroupRef.current = null;
      vectorRefs.current.clear();
      wmsRefs.current.clear();
    };
  }, []);

  // ---------------------------------------------------------------- Hintergrundkarte
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    const def = BASE_MAPS.find((b) => b.id === base);
    if (def?.url) {
      const t = L.tileLayer(def.url, {
        attribution: def.attribution,
        maxZoom: 21,
        maxNativeZoom: 18,
        // bewusst ohne crossOrigin: die Desktop-App erlaubt fremde Bilder (COEP credentialless)
      });
      t.on('tileerror', () => setStatus((s) => s || 'Kartenkacheln konnten nicht geladen werden (Internetverbindung?).'));
      t.addTo(map).bringToBack();
      baseLayerRef.current = t;
    }
    lsSet(LS_BASE, base);
  }, [base]);

  // ---------------------------------------------------------------- Modelle zeichnen
  const modelDraw = useMemo(() => {
    return models.map((m, i) => ({
      m,
      color: MODEL_COLORS[i % MODEL_COLORS.length],
      poly: m.hull && m.hull.length > 2 ? hullToLatLng(m.placement, m.hull, m.nudgeEN) : null,
      origin: originLatLng(m.placement, m.nudgeEN),
    }));
  }, [models]);

  useEffect(() => {
    const map = mapRef.current;
    const group = modelGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();
    const all: L.LatLngExpression[] = [];
    for (const d of modelDraw) {
      if (d.poly) {
        L.polygon(d.poly, { color: d.color, weight: 2, fillColor: d.color, fillOpacity: 0.18 })
          .bindTooltip(d.m.fileName, { sticky: true })
          .addTo(group);
        all.push(...d.poly);
      }
      if (d.origin) {
        L.circleMarker(d.origin, { radius: 5, color: '#000', weight: 1, fillColor: d.color, fillOpacity: 1 })
          .bindTooltip('Ursprung ' + d.m.fileName)
          .addTo(group);
        if (!d.poly) all.push(d.origin);
      }
    }
    if (!fittedRef.current && all.length) {
      map.fitBounds(L.latLngBounds(all), { padding: [30, 30], maxZoom: 19 });
      fittedRef.current = true;
    }
  }, [modelDraw]);

  // ---------------------------------------------------------------- Ebenen
  const wgsOf = useCallback((l: VectorLayer): FeatureCollection | null => {
    if (!l.crs) return null;
    try {
      return reprojectFc(l.raw, l.crs, 4326);
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const wanted = new Set(layers.map((l) => l.id));

    for (const [id, ref] of vectorRefs.current) {
      if (!wanted.has(id)) { map.removeLayer(ref.layer); vectorRefs.current.delete(id); }
    }
    for (const [id, ref] of wmsRefs.current) {
      if (!wanted.has(id)) { map.removeLayer(ref.layer); wmsRefs.current.delete(id); }
    }

    for (const l of layers) {
      if (l.kind === 'vector') {
        const key = [l.visible, l.crs, l.color, l.raw.features.length].join('|');
        const existing = vectorRefs.current.get(l.id);
        if (existing && existing.key === key) continue;
        if (existing) { map.removeLayer(existing.layer); vectorRefs.current.delete(l.id); }
        if (!l.visible) continue;
        const wgs = wgsOf(l);
        if (!wgs) continue;
        const capped: FeatureCollection =
          wgs.features.length > MAX_DISPLAY_FEATURES
            ? { type: 'FeatureCollection', features: wgs.features.slice(0, MAX_DISPLAY_FEATURES) }
            : wgs;
        const g = L.geoJSON(capped, {
          style: () => ({ color: l.color, weight: 2, fillColor: l.color, fillOpacity: 0.2 }),
          pointToLayer: (_f, ll) => L.circleMarker(ll, { radius: 4, color: '#000', weight: 1, fillColor: l.color, fillOpacity: 0.95 }),
          onEachFeature: (f, lyr) => {
            const el = popupFor(f.properties as Record<string, unknown>);
            if (el) lyr.bindPopup(el, { maxWidth: 320 });
          },
        }).addTo(map);
        vectorRefs.current.set(l.id, { key, layer: g });
      } else {
        const key = [l.visible, l.opacity, l.layerName, l.url].join('|');
        const existing = wmsRefs.current.get(l.id);
        if (existing && existing.key === key) continue;
        if (existing) { map.removeLayer(existing.layer); wmsRefs.current.delete(l.id); }
        if (!l.visible) continue;
        const w = L.tileLayer.wms(l.url, {
          layers: l.layerName,
          format: 'image/png',
          transparent: true,
          version: '1.3.0',
          opacity: l.opacity,
          maxZoom: 21,
        });
        w.on('tileerror', () => setStatus((s) => s || 'WMS «' + l.name + '»: Kacheln konnten nicht geladen werden.'));
        w.addTo(map);
        wmsRefs.current.set(l.id, { key, layer: w });
      }
    }
    lsSet(LS_WMS, layers.filter((l): l is WmsLayer => l.kind === 'wms'));
  }, [layers, wgsOf]);

  // ---------------------------------------------------------------- Platzieren-Modus
  useEffect(() => {
    placingRef.current = placingId;
    const el = mapDiv.current;
    if (el) el.style.cursor = placingId ? 'crosshair' : '';
  }, [placingId]);

  // ---------------------------------------------------------------- Aktionen
  const zoomToBounds = useCallback((b: [number, number, number, number] | null) => {
    const map = mapRef.current;
    if (!map || !b) return;
    map.fitBounds([[b[1], b[0]], [b[3], b[2]]], { padding: [30, 30], maxZoom: 19 });
  }, []);

  const zoomToModel = useCallback((id: string) => {
    const d = modelDraw.find((x) => x.m.modelId === id);
    const map = mapRef.current;
    if (!d || !map) return;
    if (d.poly) map.fitBounds(L.latLngBounds(d.poly), { padding: [30, 30], maxZoom: 19 });
    else if (d.origin) map.setView(d.origin, 18);
  }, [modelDraw]);

  const addFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    setStatus('Lese ' + files.length + ' Datei(en)…');
    try {
      const { results, errors } = await parseGeoFiles(files);
      if (results.length) {
        onLayers((prev) => {
          let ci = prev.filter((l) => l.kind === 'vector').length;
          const added: VectorLayer[] = results.map((r) => ({
            id: newLayerId(),
            kind: 'vector',
            name: r.name,
            raw: r.fc,
            crs: r.crs,
            visible: true,
            color: LAYER_COLORS[ci++ % LAYER_COLORS.length],
            source: 'Datei',
            note: r.note,
          }));
          return [...prev, ...added];
        });
        const last = results[results.length - 1];
        if (last.crs) zoomToBounds(fcBounds(reprojectFc(last.fc, last.crs, 4326)));
      }
      const parts = [];
      if (results.length) parts.push(results.length + ' Ebene(n) geladen: ' + results.map((r) => r.name + ' (' + describeFc(r.fc) + ')').join('; '));
      if (errors.length) parts.push(errors.join(' | '));
      setStatus(parts.join(' — '));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [onLayers, zoomToBounds]);

  // ---------------------------------------------------------------- Dienste
  const [serviceUrl, setServiceUrl] = useState('');
  const [serviceKind, setServiceKind] = useState<ServiceKind | 'auto'>('auto');
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [capsFilter, setCapsFilter] = useState('');
  const [recentUrls, setRecentUrls] = useState<string[]>(() => lsGet<string[]>(LS_URLS, []));

  const queryService = useCallback(async () => {
    if (!serviceUrl.trim()) return;
    setBusy(true);
    setStatus('Frage Dienst ab…');
    setCaps(null);
    try {
      const c = await loadCapabilities(serviceUrl, serviceKind === 'auto' ? undefined : serviceKind);
      setCaps(c);
      setStatus(c.kind.toUpperCase() + ' «' + c.title + '»: ' + c.layers.length + ' Ebenen.');
      const next = [serviceUrl.trim(), ...recentUrls.filter((u) => u !== serviceUrl.trim())].slice(0, 8);
      setRecentUrls(next);
      lsSet(LS_URLS, next);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [serviceUrl, serviceKind, recentUrls]);

  const currentBboxLv95 = useCallback((): [number, number, number, number] | null => {
    const map = mapRef.current;
    if (!map) return null;
    const b = map.getBounds();
    const t = makeTransform(4326, 2056);
    const [x1, y1] = t(b.getWest(), b.getSouth());
    const [x2, y2] = t(b.getEast(), b.getNorth());
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  }, []);

  const addWms = (c: Capabilities, layerName: string, title: string) => {
    const l: WmsLayer = { id: newLayerId(), kind: 'wms', name: title, url: c.baseUrl, layerName, visible: true, opacity: 0.8 };
    onLayers((prev) => [...prev, l]);
    setStatus('WMS-Ebene «' + title + '» hinzugefügt.');
  };

  const loadWfs = async (c: Capabilities, typeName: string, title: string, replaceId?: string) => {
    setBusy(true);
    setStatus('Lade Objekte «' + title + '» für den sichtbaren Kartenausschnitt…');
    try {
      const r = await loadWfsFeatures(c, typeName, currentBboxLv95());
      const wfs = { baseUrl: c.baseUrl, version: c.version, jsonFormat: c.jsonFormat, typeName };
      onLayers((prev) => {
        if (replaceId) {
          return prev.map((x) => (x.id === replaceId && x.kind === 'vector' ? { ...x, raw: r.fc, crs: r.crs, note: r.note } : x));
        }
        const ci = prev.filter((l) => l.kind === 'vector').length;
        const nl: VectorLayer = {
          id: newLayerId(), kind: 'vector', name: title, raw: r.fc, crs: r.crs, visible: true,
          color: LAYER_COLORS[ci % LAYER_COLORS.length], source: 'WFS', note: r.note, wfs,
        };
        return [...prev, nl];
      });
      setStatus(r.fc.features.length + ' Objekte geladen (' + describeFc(r.fc) + ').' + (r.fc.features.length >= 5000 ? ' Obergrenze erreicht – näher heranzoomen und neu laden.' : ''));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const reloadWfs = async (l: VectorLayer) => {
    if (!l.wfs) return;
    await loadWfs({ ...l.wfs, kind: 'wfs', title: l.name, layers: [] }, l.wfs.typeName, l.name, l.id);
  };

  const filteredCaps = useMemo(() => {
    if (!caps) return [];
    const f = capsFilter.trim().toLowerCase();
    const list = f ? caps.layers.filter((l) => (l.name + ' ' + l.title).toLowerCase().includes(f)) : caps.layers;
    return list.slice(0, 200);
  }, [caps, capsFilter]);

  // ---------------------------------------------------------------- Oberfläche
  const tabs: [Tab, string][] = [['models', 'Modelle'], ['layers', 'Ebenen (' + layers.length + ')'], ['services', 'Dienste'], ['base', 'Hintergrund']];
  const unplaced = models.filter((m) => m.placement.kind === 'none' || !m.placement.epsg);

  return (
    <aside className="chatPanel geoPanel">
      <div className="chatHeader">
        <div>
          <p className="label">Karte &amp; Geodaten</p>
          <p className="chatSubtitle">{mouse || 'Modelle auf der Karte, GIS-Ebenen und Dienste'}</p>
        </div>
        <div className="chatHeaderActions">
          <button type="button" className="iconButton" onClick={props.onClose} aria-label="Schliessen">✕</button>
        </div>
      </div>

      <div className="geoMapWrap">
        <div ref={mapDiv} className="geoMap" />
        {placingId && (
          <div className="geoPlacingBanner">
            Auf die Karte klicken – der Mittelpunkt des Modells wird dorthin gesetzt.{' '}
            <button type="button" className="uploadButton" onClick={() => setPlacingId(null)}>Abbrechen</button>
          </div>
        )}
      </div>

      <div className="chatProviderRow" style={{ gap: '0.25rem' }}>
        {tabs.map(([k, l]) => (
          <button key={k} type="button" className={'uploadButton' + (tab === k ? ' uploadButtonPrimary' : '')} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      <div
        className={'chatMessages geoBody' + (dropActive ? ' geoDrop' : '')}
        onDragOver={(e) => { e.preventDefault(); setDropActive(true); }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropActive(false);
          void addFiles(Array.from(e.dataTransfer.files));
          setTab('layers');
        }}
      >
        {status && <p className="chatHint geoStatus">{status}</p>}

        {tab === 'models' && (
          <>
            {models.length === 0 && <p className="chatEmpty">Zuerst IFC-Modelle laden.</p>}
            {unplaced.length > 0 && models.length > 0 && (
              <p className="chatHint">
                {unplaced.length} Modell(e) ohne bekannte Lage. «Auf Karte setzen» klicken und die Stelle anklicken, oder «Koordinaten…» eingeben.
              </p>
            )}
            {models.map((m, i) => (
              <ModelRow
                key={m.modelId}
                m={m}
                color={MODEL_COLORS[i % MODEL_COLORS.length]}
                manual={props.hasManual(m.modelId)}
                editing={editId === m.modelId}
                placing={placingId === m.modelId}
                onZoom={() => zoomToModel(m.modelId)}
                onPlace={() => { setPlacingId(placingId === m.modelId ? null : m.modelId); setEditId(null); }}
                onEdit={() => setEditId(editId === m.modelId ? null : m.modelId)}
                onReset={() => props.onSetManual(m.modelId, null)}
                onApply={(v) => { props.onSetManual(m.modelId, v); setEditId(null); }}
                onEpsg={(c) => props.onSetEpsg(m.modelId, c)}
              />
            ))}
            <p className="chatHint">
              Die Karte zeigt die Lage laut IFC-Georeferenz (Rechtswert/Hochwert, Drehung). Im 3D-Viewer wird nur die Verschiebung
              ausgerichtet, nicht die Drehung. Umrechnung der Schweizer Systeme: ca. 1 m genau.
            </p>
          </>
        )}

        {tab === 'layers' && (
          <>
            <div className="offsetRow">
              <label className="uploadButton uploadButtonPrimary" style={{ cursor: 'pointer' }}>
                {busy ? 'Lese…' : 'Datei(en) importieren…'}
                <input
                  type="file"
                  multiple
                  hidden
                  accept=".kml,.kmz,.geojson,.json,.zip,.shp,.dbf,.prj,.cpg,.gpkg"
                  onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }}
                />
              </label>
            </div>
            <p className="chatHint">
              KML/KMZ (Google Earth), GeoJSON, Shapefile (ZIP oder .shp + .dbf + .prj zusammen auswählen), GeoPackage. Dateien auch hierher ziehen.
              Importierte Ebenen bleiben nur bis zum Schliessen der App erhalten.
            </p>
            {layers.length === 0 && <p className="chatEmpty">Noch keine Ebenen.</p>}
            {layers.map((l) => (
              <LayerRow
                key={l.id}
                l={l}
                onChange={(patch) => onLayers((prev) => prev.map((x) => (x.id === l.id ? ({ ...x, ...patch } as GeoLayer) : x)))}
                onRemove={() => onLayers((prev) => prev.filter((x) => x.id !== l.id))}
                onZoom={() => {
                  if (l.kind === 'vector' && l.crs) zoomToBounds(fcBounds(reprojectFc(l.raw, l.crs, 4326)));
                }}
                onReload={() => void reloadWfs(l as VectorLayer)}
              />
            ))}
          </>
        )}

        {tab === 'services' && (
          <>
            <p className="chatHint">
              Dienst-Adresse einfügen (WMS = Kartenbild, WFS = Objekte). Die Ebenen werden vom Dienst abgefragt.
              Im Browser blockieren viele Server den Abruf (CORS); in der Desktop-App funktioniert es.
            </p>
            <div className="chatProviderRow" style={{ flexWrap: 'wrap' }}>
              {SERVICE_PRESETS.map((p) => (
                <button key={p.url} type="button" className="uploadButton" onClick={() => setServiceUrl(p.url)}>{p.label}</button>
              ))}
            </div>
            <div className="offsetRow">
              <input
                className="chatInput"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="https://…/wms oder …/wfs"
                value={serviceUrl}
                list="geoRecentUrls"
                onChange={(e) => setServiceUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void queryService(); }}
              />
              <datalist id="geoRecentUrls">{recentUrls.map((u) => <option key={u} value={u} />)}</datalist>
              <select className="chatModelSelect" value={serviceKind} onChange={(e) => setServiceKind(e.target.value as ServiceKind | 'auto')}>
                <option value="auto">Auto</option>
                <option value="wms">WMS</option>
                <option value="wfs">WFS</option>
              </select>
              <button type="button" className="uploadButton uploadButtonPrimary" disabled={busy || !serviceUrl.trim()} onClick={() => void queryService()}>
                {busy ? '…' : 'Ebenen abfragen'}
              </button>
            </div>
            {caps && (
              <>
                <input className="chatInput" placeholder={'Filter in ' + caps.layers.length + ' Ebenen'} value={capsFilter} onChange={(e) => setCapsFilter(e.target.value)} />
                {filteredCaps.map((c) => (
                  <div key={c.name} className="geoCapRow">
                    <div className="geoCapName">
                      <strong>{c.title}</strong>
                      <small>{c.name}</small>
                    </div>
                    {caps.kind === 'wms' ? (
                      <button type="button" className="uploadButton" onClick={() => addWms(caps, c.name, c.title)}>Anzeigen</button>
                    ) : (
                      <button type="button" className="uploadButton" disabled={busy} onClick={() => void loadWfs(caps, c.name, c.title)}>Objekte laden</button>
                    )}
                  </div>
                ))}
                {caps.layers.length > filteredCaps.length && <p className="chatHint">Es werden nur die ersten 200 gezeigt – Filter nutzen.</p>}
                {caps.kind === 'wfs' && <p className="chatHint">WFS lädt die Objekte im sichtbaren Kartenausschnitt (max. 5000). Danach unter «Ebenen» mit «Neu laden» für einen anderen Ausschnitt.</p>}
              </>
            )}
          </>
        )}

        {tab === 'base' && (
          <>
            {BASE_MAPS.map((b) => (
              <label key={b.id} className="geoRadio">
                <input type="radio" name="geoBase" checked={base === b.id} onChange={() => setBase(b.id)} /> {b.label}
              </label>
            ))}
            <p className="chatHint">
              Hintergrundkarten werden live aus dem Internet geladen (swisstopo, OpenStreetMap). Ohne Verbindung bleibt die Karte leer, Modelle und Ebenen werden trotzdem gezeichnet.
            </p>
          </>
        )}
      </div>
    </aside>
  );
}

// -------------------------------------------------------------------- Unterkomponenten

const KIND_LABEL: Record<Placement['kind'], string> = {
  manual: 'manuell gesetzt',
  mapConversion: 'Georeferenz aus IFC',
  site: 'nur IfcSite (ungenau)',
  raw: 'Rohkoordinaten',
  none: 'keine Lage',
};

function ModelRow(props: {
  m: GeoModel;
  color: string;
  manual: boolean;
  editing: boolean;
  placing: boolean;
  onZoom: () => void;
  onPlace: () => void;
  onEdit: () => void;
  onReset: () => void;
  onApply: (v: ManualGeoref) => void;
  onEpsg: (c: number | null) => void;
}) {
  const { m } = props;
  const p = m.placement;
  const [form, setForm] = useState({ e: '', n: '', h: '', rot: '', epsg: 2056 });
  useEffect(() => {
    if (props.editing) {
      setForm({
        e: p.e ? p.e.toFixed(3) : '',
        n: p.n ? p.n.toFixed(3) : '',
        h: p.h ? p.h.toFixed(3) : '0',
        rot: p.rotationDeg ? p.rotationDeg.toFixed(4) : '0',
        epsg: p.epsg && isSupportedCrs(p.epsg) && p.epsg !== 4326 ? p.epsg : 2056,
      });
    }
  }, [props.editing, p.e, p.n, p.h, p.rotationDeg, p.epsg]);

  const ok = p.kind !== 'none' && !!p.epsg;
  const badgeClass = ok ? (p.kind === 'site' ? 'statusBadge statusBadgeProgress' : 'statusBadge statusBadgeResolved') : 'statusBadge statusBadgeOpen';
  const num = (s: string) => Number(s.replace(/[’' ]/g, '').replace(',', '.'));
  const valid = Number.isFinite(num(form.e)) && form.e !== '' && Number.isFinite(num(form.n)) && form.n !== '';

  return (
    <div className="geoModelRow">
      <div className="geoModelHead">
        <span className="geoSwatch" style={{ background: props.color }} />
        <strong title={m.fileName}>{m.fileName}</strong>
        <span className={badgeClass}>{ok ? KIND_LABEL[p.kind] : p.kind === 'none' ? 'keine Lage' : 'System unbekannt'}</span>
      </div>
      <small className="geoModelNote">{p.note}</small>
      {ok && (
        <small className="geoModelCoords">
          E {fmt(p.e + m.nudgeEN[0], 3)} · N {fmt(p.n + m.nudgeEN[1], 3)} · H {fmt(p.h, 2)} · Drehung {fmt(p.rotationDeg, 3)}° · {crsLabel(p.epsg)}
        </small>
      )}
      {p.kind !== 'none' && !p.epsg && (
        <div className="offsetRow">
          <span className="chatHint">Koordinatensystem wählen:</span>
          <select className="chatModelSelect" defaultValue="" onChange={(e) => props.onEpsg(e.target.value ? Number(e.target.value) : null)}>
            <option value="">–</option>
            {SUPPORTED_CRS.filter((c) => c.code !== 4326).map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
        </div>
      )}
      <div className="offsetRow">
        <button type="button" className="uploadButton" disabled={!ok} onClick={props.onZoom}>Zoom</button>
        <button type="button" className={'uploadButton' + (props.placing ? ' uploadButtonPrimary' : '')} onClick={props.onPlace}>Auf Karte setzen</button>
        <button type="button" className={'uploadButton' + (props.editing ? ' uploadButtonPrimary' : '')} onClick={props.onEdit}>Koordinaten…</button>
        {props.manual && <button type="button" className="uploadButton" onClick={props.onReset}>Zurück zur IFC-Lage</button>}
      </div>
      {props.editing && (
        <div className="geoForm">
          <label>Ost (E)<input className="chatInput" value={form.e} onChange={(e) => setForm({ ...form, e: e.target.value })} /></label>
          <label>Nord (N)<input className="chatInput" value={form.n} onChange={(e) => setForm({ ...form, n: e.target.value })} /></label>
          <label>Höhe (m)<input className="chatInput" value={form.h} onChange={(e) => setForm({ ...form, h: e.target.value })} /></label>
          <label>Drehung (°)<input className="chatInput" value={form.rot} onChange={(e) => setForm({ ...form, rot: e.target.value })} /></label>
          <label>System
            <select className="chatModelSelect" value={form.epsg} onChange={(e) => setForm({ ...form, epsg: Number(e.target.value) })}>
              {SUPPORTED_CRS.filter((c) => c.code !== 4326).map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="uploadButton uploadButtonPrimary"
            disabled={!valid}
            onClick={() => props.onApply({ epsg: form.epsg, e: num(form.e), n: num(form.n), h: Number.isFinite(num(form.h)) ? num(form.h) : 0, rotationDeg: Number.isFinite(num(form.rot)) ? num(form.rot) : 0 })}
          >
            Übernehmen
          </button>
        </div>
      )}
    </div>
  );
}

function LayerRow(props: {
  l: GeoLayer;
  onChange: (patch: Partial<VectorLayer> | Partial<WmsLayer>) => void;
  onRemove: () => void;
  onZoom: () => void;
  onReload: () => void;
}) {
  const { l } = props;
  return (
    <div className="geoLayerRow">
      <div className="geoModelHead">
        <input type="checkbox" checked={l.visible} onChange={(e) => props.onChange({ visible: e.target.checked })} title="Sichtbar" />
        {l.kind === 'vector' ? (
          <input type="color" value={l.color} onChange={(e) => props.onChange({ color: e.target.value })} title="Farbe" className="geoColor" />
        ) : (
          <input type="range" min={0.1} max={1} step={0.05} value={l.opacity} onChange={(e) => props.onChange({ opacity: Number(e.target.value) })} title="Deckkraft" className="geoOpacity" />
        )}
        <strong title={l.name}>{l.name}</strong>
        <button type="button" className="iconButton" onClick={props.onRemove} aria-label="Ebene entfernen" title="Entfernen">✕</button>
      </div>
      {l.kind === 'vector' ? (
        <>
          <small className="geoModelNote">
            {l.source} · {describeFc(l.raw)}
            {l.raw.features.length > MAX_DISPLAY_FEATURES ? ' · Anzeige auf ' + MAX_DISPLAY_FEATURES + ' Objekte begrenzt' : ''}
          </small>
          {l.note && <small className="geoModelNote">{l.note}</small>}
          <div className="offsetRow">
            <select
              className="chatModelSelect"
              value={l.crs ?? ''}
              onChange={(e) => props.onChange({ crs: e.target.value ? Number(e.target.value) : null })}
              title="Koordinatensystem der Datei"
            >
              <option value="">Koordinatensystem wählen…</option>
              {SUPPORTED_CRS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
            <button type="button" className="uploadButton" disabled={!l.crs} onClick={props.onZoom}>Zoom</button>
            {l.wfs && <button type="button" className="uploadButton" onClick={props.onReload}>Neu laden (Ausschnitt)</button>}
          </div>
          {!l.crs && <p className="chatError">Koordinatensystem unbekannt – ohne Auswahl kann die Ebene nicht gezeichnet werden.</p>}
        </>
      ) : (
        <small className="geoModelNote">WMS · {l.layerName}</small>
      )}
    </div>
  );
}
