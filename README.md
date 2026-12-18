# Lern-Party: allgemeiner Pool

Dieser Branch enthält nur die Fragenpakete des **allgemeinen Pools** (ein Paket pro YAML-Datei, Unterordner erlaubt).
Er hat keine gemeinsame Historie mit `main` und wird nie gemergt. Pushes hier lösen keinen App-Deploy aus.

- Format, Prompt und Beispiel: `content/PROMPT.md` und `content/beispiel/` im Branch `main`
- Der Server committet und pusht Admin-Übernahmen ("Zählt doch" → Alias/neue Antwort) automatisch hierher.
- Neue oder geänderte Pakete: lokal bearbeiten, `npm run validate -- content/general` im App-Ordner, committen, pushen.
  Auf der Admin-Seite danach **"Inhalte aktualisieren"** drücken.

Lokal einrichten (im App-Repository):

```bash
git worktree add content/general content
```
