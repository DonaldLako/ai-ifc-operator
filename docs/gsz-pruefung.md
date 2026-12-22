# GSZ-Prüfung (Bäume und Grünelemente)

Die Prüfung sitzt im unteren Teil des Inspectors (Höhe verschiebbar, einklappbar, auf Wunsch als eigenes Fenster). Ribbon: Analyze, GSZ-Prüfung.

## Ablauf

1. **Modelle laden** und jedem Modell eine Rolle geben: *Projekt* (Planzustand) oder *Grundlage* (Bestand, Umgebung).
2. **Fragen wählen** im Reiter *Fragen*: Haken setzen, was für das Projekt relevant ist. Die Auswahl bleibt gespeichert.
3. **Kategorien prüfen**: Im Reiter *Inventar* sieht man, wie Elemente benannt sind. Fehlt eine Kategorie, die Stichwörter unter *Regeln* anpassen.
4. **Prüfen**: «N Fragen prüfen». Ein Klick auf ein Ergebnis markiert die Elemente im 3D.
5. **Export**: alle Befunde als CSV.

## Die neun Standardfragen

| Nr. | Frage |
|---|---|
| 1 | Wie viele neue Bäume werden gepflanzt? |
| 2 | Wie viele Bäume werden gefällt? |
| 3 | Gibt es bestehende Werkleitungen unterhalb/innerhalb von Baumgruben? |
| 4 | Werden neue Werkleitungen unterhalb / im Nahbereich von bestehenden/neuen Bäumen projektiert? |
| 5 | Ist ausreichend Substrat bzw. Erweiterungen projektiert worden? |
| 6 | Werden GSZ-Flächen als Bauinstallationsflächen verwendet? |
| 7 | Werden Naturschutz- bzw. Landschaftsschutzobjekte tangiert? |
| 8 | Werden ökologisch wertvolle Flächen tangiert? |
| 9 | Werden GDP-Objekte tangiert? |

Die Rechenlogik der Standardfragen ist fest (`src/rules/engine.ts`). Der Anzeigetext ist änderbar. Gerechnet wird im Grundriss auf der 3D-Geometrie.

## Parameter (Reiter «Modelle & Parameter»)

| Parameter | Standard | Bedeutung |
|---|---|---|
| Wurzelradius | 2 m | Annahme für Bäume ohne modellierte Baumgrube |
| Leitungsabstand | 2,5 m | Frage 4: Nahbereich um Stamm oder Grube |
| Substrat je Baum | 12 m³ | Frage 5: Mindestvolumen |
| Schutz-Puffer | 0 m | Fragen 7 bis 9: zusätzlicher Abstand |
| Baum zusammenfassen | 0 m (aus) | Teile eines Baums als einen Baum zählen |

Die Standardwerte sind Annahmen und müssen mit den Fachstellen abgestimmt werden.

## Eigene Fragen

Im Reiter *Fragen* über «Neue Frage». Arten:

- **count**: Anzahl von Elementen einer Kategorie
- **distance**: Abstand zwischen zwei Kategorien
- **overlap**: Überlappung zweier Kategorien im Grundriss
- **attribute**: Eigenschaft mit bestimmtem Wert

Kategorie wählen, Stichwörter angeben oder IFC-Klasse. Es gibt auch einen JSON-Modus. Eigene Regeln werden geprüft (`validateCustomRules`) und lokal gespeichert.

## Regeln aus Dokumenten

Im KI-Chat ein PDF, Word oder eine Textdatei anhängen und fragen, z. B. «Leite aus diesem Merkblatt Prüfregeln ab und prüfe sie.» Die KI legt prüfbare Anforderungen als eigene Regeln an und führt sie aus. Nicht prüfbare Anforderungen werden gemeldet. Die Regeln erscheinen mit Quelle unter «Eigene Regeln» und lassen sich löschen.

## Per Chat

Beispiele: «Wie viele Bäume werden gefällt?», «Zeig mir neue Leitungen im Nahbereich von Bäumen.» Die KI ruft dazu `gsz_check`, `find_elements` und weitere Werkzeuge auf.
