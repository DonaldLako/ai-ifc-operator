# AI-IFC Operator

Viewer für mehrere IFC-Modelle mit KI-Chat und regelbasierter Prüfung (GSZ-Fragen zu Bäumen und Grünelementen), Karte und GIS-Daten.
Läuft im Browser oder als Desktop-App (Mac, Windows).

*English: multi-model IFC viewer with an AI chat that queries the loaded models, a rule engine for the nine GSZ tree/green-element questions, and a map/GIS panel. Runs in the browser or as an Electron desktop app.*

## Was kann es?

| Bereich | Funktion |
|---|---|
| Viewer | Mehrere IFC-Modelle (IFC2x3 bis IFC4x3) in einer 3D-Szene, Hierarchie, Inspector, BCF, Schnittebene |
| Ausrichtung | Modelle über gemeinsame GlobalIds, Georeferenz oder manuell auf gleiche Lage und Höhe bringen |
| KI-Chat | Fragen in normaler Sprache werden zu Abfragen, Filtern und Prüfungen im Modell. Anbieter frei wählbar, auch lokal (Ollama) |
| GSZ-Prüfung | Neun Standardfragen, Fragen wählen, ändern, ergänzen. Treffer im 3D, CSV-Export |
| Regeln aus Dokumenten | PDF, Word oder Text anhängen, daraus Prüfregeln ableiten lassen |
| Karte & GIS | Lage der Modelle auf der Karte, KML/KMZ, GeoJSON, Shapefile, GeoPackage, WMS/WFS |

## Schnellstart

```bash
npm install
npm run dev          # im Browser (WebGPU-fähiger Browser nötig)
npm run app          # als Desktop-Fenster
npm run dist         # Installer in ./release (Mac: .dmg und .zip)
```

Details und Windows: [docs/installation.md](docs/installation.md)

## Dokumentation

| Dokument | Inhalt |
|---|---|
| [docs/architektur.md](docs/architektur.md) | Aufbau, Datenfluss, Module, Koordinaten |
| [docs/installation.md](docs/installation.md) | Mac und Windows installieren, aktualisieren |
| [docs/gsz-pruefung.md](docs/gsz-pruefung.md) | Die neun Fragen, Parameter, eigene Regeln |
| [docs/karte-und-geodaten.md](docs/karte-und-geodaten.md) | Georeferenz, Koordinatensysteme, GIS-Import |
| [docs/lokale-ki-ollama.md](docs/lokale-ki-ollama.md) | Lokale Modelle, 16k-Kontext |
| [docs/bekannte-grenzen.md](docs/bekannte-grenzen.md) | Grenzen, offene Punkte, Ausblick |
| [CHANGELOG.md](CHANGELOG.md) | Änderungen |

## Technik in Kürze

React 18, TypeScript, Vite 5, Electron 33, WebGPU, [IFC-Lite](https://github.com/LTplus-AG/ifc-lite) (`@ifc-lite/*`), Leaflet, proj4.

## Lizenz

Noch nicht festgelegt. Die Abhängigkeiten haben eigene Lizenzen (z. B. IFC-Lite: MPL-2.0).
