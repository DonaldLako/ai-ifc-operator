# Installation und Update

## Voraussetzungen

- Node.js 20 oder neuer (mit npm)
- Mac (Apple Silicon) oder Windows 10/11
- Für den Browser-Betrieb: ein Browser mit WebGPU (aktuelles Chrome oder Edge)

## Im Browser (Entwicklung)

```bash
npm install
npm run dev
```

Dann die angezeigte Adresse öffnen und IFC-Dateien auf die Ansicht ziehen.

## Desktop-App für den Mac

```bash
npm install && npm run dist
```

Ergebnis im Ordner `release/`: `AI-IFC Operator-0.1.0-arm64.dmg`, `…-mac.zip` und `release/mac-arm64/AI-IFC Operator.app`.

Installieren:

```bash
cp -R "release/mac-arm64/AI-IFC Operator.app" /Applications/
xattr -cr "/Applications/AI-IFC Operator.app"
open "/Applications/AI-IFC Operator.app"
```

Die App ist nicht signiert. `xattr -cr` verhindert die Gatekeeper-Sperre. Alternativ: Rechtsklick auf die App, «Öffnen».

Falls das Electron-Programm nach `npm install` fehlt:

```bash
npm run electron:setup
```

## Update auf dem Mac

1. App beenden.
2. Neue Version in einen frischen Ordner entpacken oder das Repository aktualisieren (`git pull`).
3. `npm install && npm run dist`
4. Alte App ersetzen:

```bash
rm -rf "/Applications/AI-IFC Operator.app"
cp -R "release/mac-arm64/AI-IFC Operator.app" /Applications/
xattr -cr "/Applications/AI-IFC Operator.app"
```

Einstellungen (KI-Anbieter, Schlüssel, GSZ-Auswahl) liegen im lokalen Speicher der App und sind nach einem Update meist noch da. Wenn nicht, einmal neu eingeben.

## Windows

Windows-Paket (entpackter Ordner) bauen, auf einem Windows-Rechner oder per Cross-Build:

```bash
npm install
npx electron-builder --win dir --x64
```

Ergebnis: `release/win-unpacked/`. Den Ordner auf den Zielrechner kopieren und `AI-IFC Operator.exe` starten. Für Installer oder portable Datei: `npm run dist` auf Windows (Ziele `nsis` und `portable` sind in `package.json` eingestellt).

## KI-Anbieter einrichten

Im Chat-Kopf den Anbieter wählen und den Schlüssel eintragen. Für lokale Modelle siehe [lokale-ki-ollama.md](lokale-ki-ollama.md).
