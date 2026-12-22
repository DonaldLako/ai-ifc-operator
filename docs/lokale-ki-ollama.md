# Lokale KI mit Ollama

Mit Ollama laufen die Modelle auf dem eigenen Rechner. Die Daten verlassen den Rechner nicht.

## Voraussetzungen

- Ollama installiert ([ollama.com/download](https://ollama.com/download)), Mac auch per `brew install ollama`
- Ein Modell mit der Fähigkeit **tools** (sonst kann der Chat keine Werkzeuge aufrufen)
- Genug Arbeitsspeicher: 48 GB tragen grössere Modelle als 32 GB

## Einrichten

```bash
ollama pull <modellname>
ollama list
```

Im Operator: Anbieter «Ollama / LM Studio», auf *Refresh* klicken, Modell wählen.

## Kontext auf 16k setzen

Standard-Kontext ist für Prüfungen und Dokumente zu klein. Variante mit 16k anlegen:

```bash
printf 'FROM <modellname>\nPARAMETER num_ctx 16384\n' > Modelfile
ollama create <modellname>-16k -f Modelfile
```

Unter Windows die Datei `Modelfile` mit Notepad anlegen (zwei Zeilen: `FROM <modellname>` und `PARAMETER num_ctx 16384`).

Alternativ global: Mac `launchctl setenv OLLAMA_CONTEXT_LENGTH 16384`, Windows `setx OLLAMA_CONTEXT_LENGTH 16384`, danach Ollama neu starten.

## Nach einem Neustart

Ollama-App öffnen oder `ollama serve` starten, mit `ollama list` prüfen, im Operator *Refresh* klicken. Die Modelle bleiben installiert.

## Update

Mac mit Homebrew: `brew upgrade ollama`, danach `brew services restart ollama`. Sonst die neue App von ollama.com laden. Prüfen mit `ollama -v`.

## Modelle ausprobieren

Getestet wurden zuletzt Modelle wie `qwen3:30b`, `gpt-oss:20b`, `llama3.1:8b` und `qwen3:8b` jeweils als 16k-Variante. Neuere Modelle (z. B. `qwen3.8:27b`, `gemma4:31b`) sind noch nicht mit dem Operator getestet. Jedes Modell sollte mit einer bekannten Frage geprüft werden, bevor man ihm Zahlen glaubt.

## Fehler «fetch failed»

Ollama läuft nicht oder der Port stimmt nicht. `ollama serve` starten und die Adresse `http://localhost:11434` prüfen.
