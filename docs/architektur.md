# Architektur

## Überblick

```
IFC-Dateien ──► IFC-Lite (Parser, Geometrie, WASM) ──► föderierte 3D-Szene (WebGPU)
                                   │                            ▲
                                   ▼                            │
                          Datenabfrage (SQL, Eigenschaften)     │
                                   ▲                            │
   KI-Chat ──(Werkzeuge)───────────┴────► Prüf-Engine (GSZ) ────┘  Treffer markieren/isolieren
      │
      └── KI-Anbieter (Cloud oder lokal)

   Karte & GIS ◄── Georeferenz aus IFC, GIS-Dateien, WMS/WFS
```

Alles läuft im Browser bzw. im Electron-Fenster. Es gibt keinen eigenen Server. Die KI-Aufrufe gehen direkt an den gewählten Anbieter (in der Desktop-App über den Hauptprozess, damit keine CORS-Sperren greifen).

## Module (`src/`)

| Datei | Aufgabe |
|---|---|
| `App.tsx` | Hauptkomponente: Laden der Modelle, Szene (`rebuildScene`), Ausrichtung, Ribbon, Inspector mit GSZ-Dock, Karte |
| `ChatPanel.tsx` | KI-Chat, Werkzeug-Definitionen und Werkzeug-Schleife, Dokument-Anhang |
| `llm.ts` | Anbieter-Presets (Anthropic, OpenAI, xAI, Gemini, Mistral, Groq, DeepSeek, OpenRouter, Ollama/LM Studio, Custom), Anfragen |
| `docText.ts` | Text aus PDF (pdfjs), Word (mammoth) und Textdateien |
| `georef.ts` | Georeferenz lesen (IfcMapConversion, ePSet_MapConversion, IfcSite), Ausrichtungs-Deltas der Modelle |
| `geo/crs.ts` | Koordinatensysteme (proj4): LV95, LV03, WGS84, Web-Mercator, ETRS89/UTM, Erkennung |
| `geo/placement.ts` | Platzierung eines Modells in der Welt, Umriss (konvexe Hülle) |
| `geo/parsers.ts`, `geo/wkb.ts` | Import von GeoJSON, KML/KMZ, Shapefile, GeoPackage |
| `geo/ogc.ts` | WMS/WFS: Capabilities, GetFeature |
| `geo/layers.ts` | Ebenentypen, Hintergrundkarten, Dienst-Vorschläge |
| `GeoPanel.tsx` | Karte (Leaflet) mit Reitern Modelle, Ebenen, Dienste, Hintergrund |
| `rules/engine.ts` | Prüf-Engine: Standardfragen q1 bis q9, eigene Regeln |
| `rules/defaultRules.ts` | Kategorien (Baum, Werkleitung, Substrat, …) als JSON-Bedingungen |
| `rules/geometry2d.ts`, `rules/geometryIndex.ts` | Grundriss-Geometrie: Polygone, Abstände, Überlappungen, Volumen |
| `rules/questions.ts` | Die neun Standardfragen mit Anzeigetext |
| `GszPanel.tsx`, `GszQuestionEditor.tsx` | Oberfläche der Prüfung: Fragen, Ergebnisse, Parameter, Regeln, Inventar |
| `HierarchyPanel.tsx`, `InspectorPanel.tsx`, `BcfCreatePanel.tsx`, `ClashPanel.tsx` | Baumstruktur, Eigenschaften, BCF, Kollisionen |
| `electron/main.cjs`, `electron/preload.cjs` | Desktop-Hülle, lokaler Server mit COOP/COEP, `desktop.fetch` für Netzaufrufe |

## Datenfluss einer Chat-Frage

1. Die Frage geht mit den Werkzeug-Definitionen an den KI-Anbieter.
2. Die KI antwortet mit einem Werkzeug-Aufruf, z. B. `find_elements`, `gsz_check`, `query_model`, `filter_elements`, `set_custom_rules`, `gsz_inventory`, `reset_view`.
3. Die App führt den Aufruf im geladenen Modell aus (Abfrage, Suche, Prüfung) und gibt das Ergebnis an die KI zurück.
4. Die KI formuliert die Antwort. Treffer werden im 3D markiert oder isoliert.

Die Zahlen kommen aus den Werkzeugen, nicht aus der KI selbst.

## Prüf-Engine

- Jedes Element wird zu einem `CheckElement` (Klasse, Name, Beschreibung, Eigenschaften, Bounding-Box, Rolle).
- Kategorien (z. B. «Baum», «Werkleitung bestehend») werden über JSON-Bedingungen (`Cond`: `ifc`, `text`, `prop`, `model`, `role`, `cat`, `not`, `any`, `all`) zugewiesen.
- Rolle je Modell: **Projekt** (Planzustand) oder **Grundlage** (Bestand, Umgebung).
- Gerechnet wird im Grundriss auf den Dreiecken der 3D-Geometrie (Abstände, Überlappungen, Volumen von geschlossenen Körpern).
- Parameter (`CheckParams`): Wurzelradius 2 m, Leitungsabstand 2,5 m, Substrat 12 m³ je Baum, Schutz-Puffer 0 m, Baum-Zusammenfassung 0 m.
- Eigene Regeln (`CustomRule`): `count`, `distance`, `overlap`, `attribute`. Sie werden in `localStorage` gespeichert.

## Koordinaten

- IFC ist Z-oben, der Viewer Y-oben: `(X, Y, Z)_IFC → (X, Z, −Y)_Render`.
- Globale ExpressIDs: lokale ID plus Versatz des Modells (`federationRegistry`), damit Modelle nicht kollidieren.
- Ausrichtung ist eine reine Verschiebung (keine Drehung). Die Rohkoordinaten grosser Modelle werden mit einem RTC-Versatz (IFC-Achsen) verwaltet.
- Zielsystem der Ausrichtung ist das System des Referenzmodells, meist LV95 (EPSG:2056). Umrechnung der Schweizer Systeme über proj4 mit etwa 1 m Genauigkeit.

## Gespeicherte Einstellungen (localStorage)

| Schlüssel | Inhalt |
|---|---|
| `ifc-lite-viewer:gsz-enabled` | gewählte GSZ-Fragen |
| `ifc-lite-viewer:gsz-titles` | geänderte Fragetexte |
| `ifc-lite-viewer:gsz-custom-rules` | eigene Regeln |
| `ifc-lite-viewer:geo-base`, `geo-wms`, `geo-urls` | Hintergrundkarte, WMS-Ebenen, Dienst-Adressen |
| KI-Konfiguration | Anbieter, Modell, Schlüssel je Anbieter (nur lokal im Gerät) |

## Sicherheit und Daten

- IFC-Dateien werden nur lokal gelesen. Sie verlassen den Rechner nicht.
- An den KI-Anbieter gehen die Frage, die Werkzeug-Ergebnisse (Zahlen, Elementnamen) und angehängte Dokumente. Bei lokalen Modellen (Ollama) bleibt alles auf dem Rechner.
- API-Schlüssel liegen im lokalen Speicher der App.
- Die Desktop-App ist nicht signiert (Mac: `xattr -cr` oder Rechtsklick, Öffnen).
