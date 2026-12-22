# AI-IFC Operator

React + Vite multi-model IFC viewer built on [IFC-Lite](https://github.com/LTplus-AG/ifc-lite), with BCF review, a spatial hierarchy + element inspector, and an AI chat panel that queries the loaded model(s) directly.

## Quick Start

```bash
npm install
npm run dev
```

Open the app in your browser and drop one or more IFC files onto the viewport.

## Desktop app (standalone)

```bash
npm install
npm run app        # build + open as a desktop window
npm run dist       # build an installer into ./release (macOS: .dmg + .zip)
```

If Electron's binary is missing after `npm install` (newer npm blocks install scripts), run `npm run electron:setup` once.
The app is unsigned: on macOS, right-click the app → Open the first time.
In the desktop app, AI calls go through the main process, so no provider is blocked by browser CORS.

## GSZ-Prüfung (Bäume & Grünelemente)

Die GSZ-Prüfung sitzt fest im unteren Teil des Inspectors (Höhe per Griff verschiebbar, einklappbar, auf Wunsch als eigenes Fenster). Im Reiter **Fragen** wählst du per Haken, welche der neun Standardfragen für das Projekt relevant sind, passt deren Text an und ergänzt **eigene Fragen** (Anzahl, Abstand, Überlappung, Eigenschaft). Geprüft wird nur die Auswahl; sie bleibt gespeichert. Die Rechenlogik der Standardfragen ist fest, nur ihr Anzeigetext ist änderbar.

Analyze → **GSZ-Prüfung**. Rule-based check of all loaded models, computed on the 3D geometry (plan view), for the nine GSZ questions: new trees, trees removed, existing utilities under/in tree pits, new utilities near trees, substrate volume per new tree, GSZ areas used as construction-installation areas, and nature/landscape protection, ecologically valuable areas and GDP objects touched.

1. Give each model a role (Projekt = planned state, Grundlage = existing/surroundings).
2. Check the categories found (list at the bottom of the "Prüfung" tab). If something is missing, open "Inventar" to see how elements are named and adapt the keywords in "Regeln".
3. Click a result to highlight the elements in 3D; export all findings as CSV.

The AI chat can run the same checks ("Wie viele Bäume werden gefällt?", "Zeig mir neue Leitungen im Nahbereich von Bäumen"). Defaults (12 m³ substrate per tree, 2.5 m utility distance, …) are assumptions — adjust under "Modelle & Parameter".

### Documents → check rules

In the AI chat, attach a PDF / Word / text document with the 📎 button and ask e.g. "Leite aus diesem Merkblatt Prüfregeln ab und prüfe sie". The AI picks the checkable requirements, adds them as custom rules (kinds: distance, overlap, count, attribute) and runs them on all models. The rules are listed under "Eigene Regeln" in the GSZ-Prüfung (with their source) and can be deleted there. Requirements that a 3D model cannot show are reported back as not checkable.

Local models (Ollama) need a larger context for documents: `launchctl setenv OLLAMA_CONTEXT_LENGTH 16384` (macOS), then restart Ollama.

## Karte & Geodaten (Ribbon → Analyze → «Karte & GIS»)

Zeigt die geladenen Modelle an ihrer Position auf einer Karte und legt GIS-Daten darüber.

- **Lage aus der IFC-Datei**: IfcMapConversion / IfcProjectedCRS (IFC4), ePSet_MapConversion (IFC2x3), ersatzweise IfcSite-Länge/Breite (ungenau). Standard-Koordinatensystem LV95 (EPSG:2056); auch LV03, WGS84, ETRS89/WGS84-UTM 32/33.
- **Position setzen**: «Auf Karte setzen» (Mittelpunkt des Modells auf den Klickpunkt) oder «Koordinaten…» (E/N/H/Drehung). Die Position wird auch für die Ausrichtung im 3D-Viewer verwendet.
- **Import**: KML/KMZ (Google Earth), GeoJSON, Shapefile (ZIP oder .shp+.dbf+.prj), GeoPackage. Koordinatensystem wird aus Datei bzw. Zahlenwerten erkannt und lässt sich pro Ebene korrigieren.
- **Dienste**: WMS (Kartenbild) und WFS (Objekte im Kartenausschnitt). Adresse einfügen, Ebenen abfragen, auswählen.
- **Hintergrund**: swisstopo Luftbild/Landeskarte, OpenStreetMap (live aus dem Internet).

Grenzen: Die Ebenen erscheinen auf der Karte, nicht im 3D-Viewer. Die 3D-Ausrichtung berücksichtigt die Verschiebung, nicht die Drehung zwischen Modellen. Die Umrechnung der Schweizer Systeme ist eine Näherung (ca. 1 m). Importierte Ebenen bleiben nur bis zum Schliessen der App erhalten; WMS-Ebenen und Hintergrund werden gemerkt. WMS/WFS-Abfragen funktionieren in der Desktop-App; im Browser blockieren viele Server den Abruf (CORS).

## AI providers

Pick a provider in the chat header: Anthropic, OpenAI, xAI (Grok), Google Gemini, Mistral, Groq, DeepSeek, OpenRouter, Ollama/LM Studio (local), or Custom (any OpenAI-compatible URL). Each provider keeps its own key and model. The model field accepts any model ID.

## Features

- Load multiple IFC models at once (add/remove/show-hide individually), federated into one 3D scene, with real IfcMapConversion-based real-world alignment when models declare compatible georeferencing
- Supports **IFC2X3 through IFC4X3** (and addenda) — see "Schema Compatibility" below
- WebGPU rendering via `@ifc-lite/renderer`, with orbit/pan/zoom, click and box multi-select (Ctrl/Cmd), and a navigation toolbar (home, preset views, section plane)
- BCF topic loading — jump the camera to a saved viewpoint and highlight referenced elements
- Spatial hierarchy tree + element Inspector (click in the tree or in 3D), reading each model's own Pset_/Qto_ property and quantity sets as authored
- AI chat panel — ask questions about a loaded model; Claude answers by running real SQL queries against it (`@ifc-lite/query`), using your own Anthropic API key

## Schema Compatibility

The underlying engine (`@ifc-lite/parser`'s schema registry) natively supports **IFC2X3, IFC4, and IFC4X3** (including addenda/RC releases). This app's own scanning code (GUID/express-ID lookup, georeferencing extraction) works directly against raw STEP syntax rather than schema-pinned attribute positions, so it doesn't need separate branches per schema version.

Each loaded model's declared schema (read from its STEP header's `FILE_SCHEMA` entry) is shown as a badge in the Models panel — grey if it's a recognized buildingSMART schema, amber if the header is missing or unrecognized.

All property sets, quantity sets, and BCF topics are read and displayed exactly as authored in the source file — this app doesn't reinterpret or rename buildingSMART-standard structures (`Pset_*`, `Qto_*`, IFC GUIDs, BCF topic/viewpoint/comment schema), it just surfaces them.

## Learn More

- [IFC-Lite Documentation](https://ltplus-ag.github.io/ifc-lite/)
- [Rendering Guide](https://ltplus-ag.github.io/ifc-lite/guide/rendering/)
- [Geometry Guide](https://ltplus-ag.github.io/ifc-lite/guide/geometry/)
- [buildingSMART IFC Schema Specifications](https://technical.buildingsmart.org/standards/ifc/ifc-schema-specifications/)
