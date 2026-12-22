# Karte und Geodaten

Ribbon: Analyze, «Karte & GIS».

## Lage eines Modells

Quelle in dieser Reihenfolge:

1. manuell gesetzt (Karte angeklickt oder Koordinaten eingegeben)
2. `IfcMapConversion` mit `IfcProjectedCRS` (IFC4) bzw. `ePSet_MapConversion` (IFC2x3): Rechtswert, Hochwert, Höhe, Drehung
3. `IfcSite`-Breite/Länge (ungenau, nur Notlösung)
4. Rohkoordinaten, wenn das Modell schon in Landeskoordinaten liegt

## Koordinatensysteme

LV95 (EPSG:2056, Standard), LV03 (21781), WGS84 (4326), Web-Mercator (3857), ETRS89/WGS84-UTM 32 und 33 (25832/25833, 32632/32633). Die Umrechnung der Schweizer Systeme ist eine Näherung (etwa 1 m).

## Position setzen

- **Auf Karte setzen**: Mittelpunkt des Modells auf den Klickpunkt
- **Koordinaten…**: E, N, H und Drehung eintippen

Die Position wird auch für die Ausrichtung im 3D-Viewer verwendet.

## Import

KML/KMZ (Google Earth), GeoJSON, Shapefile (ZIP oder `.shp` + `.dbf` + `.prj`), GeoPackage. Das Koordinatensystem wird aus der Datei oder den Zahlenwerten erkannt und lässt sich pro Ebene korrigieren.

## Dienste

WMS (Kartenbild) und WFS (Objekte im Kartenausschnitt, als GeoJSON, EPSG:2056). Adresse einfügen, Ebenen abfragen, auswählen. Vorschläge: Stadt Zürich Baumkataster (WFS/WMS), geo.admin.ch (WMS). Die Ebenennamen werden immer vom Dienst abgefragt.

WMS/WFS-Abfragen funktionieren in der Desktop-App. Im Browser blockieren viele Server den Abruf (CORS).

## Hintergrund

swisstopo Luftbild (SWISSIMAGE), Landeskarte farbig und grau, OpenStreetMap.

## Grenzen

- GIS-Ebenen erscheinen nur auf der Karte, nicht im 3D-Viewer.
- Die 3D-Ausrichtung berücksichtigt die Verschiebung, nicht die Drehung zwischen Modellen.
- Importierte Ebenen bleiben nur bis zum Schliessen der App erhalten. WMS-Ebenen und Hintergrund werden gemerkt.
- Die Ebenennamen der Stadt-Zürich-Dienste wurden mit echten Diensten noch nicht durchgespielt.
