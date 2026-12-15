# Lern-Party

Multiplayer-Lernspiel nach dem Vorbild von Potato Party und Puffer Party: Ein Objekt mit verdecktem Zeitzünder
wandert im Kreis, wer es hält, muss eine passende Antwort zur Frage tippen. Die Inhalte (Fragen und Antworten)
sind YAML-Dateien und damit fachneutral erweiterbar.

Anforderungen und Entscheidungen: [REQUIREMENTS.md](REQUIREMENTS.md)

## Schnellstart (lokal)

Voraussetzung: Node.js ≥ 24 (TypeScript läuft direkt, kein Build-Schritt, keine nativen Module).

```bash
npm install
ACCESS_PASSWORD=geheim SECURE_COOKIES=0 npm start
# → http://localhost:3000
```

Admin anlegen (Name mit eigenem Passwort, darf Vorschläge übernehmen):

```bash
npm run admin:add -- <name>      # fragt das Passwort ab
```

## Fragen hinzufügen

1. `content/PROMPT.md` öffnen und den Prompt zusammen mit dem Vorlesungsskript in eine KI geben.
2. Die Antwort als `.yaml` unter `content/` speichern (ein Paket pro Datei, Unterordner erlaubt).
3. `npm run validate` ausführen. Fehler werden mit Datei und Zeile gemeldet.
4. Server neu starten, damit neue Pakete geladen werden. Laufende Spiele behalten ihren Stand.

Format und alle Felder erklärt das Beispiel `content/beispiel/erp-beispiel.yaml`.

## Befehle

| Befehl | Zweck |
|---|---|
| `npm start` | Server starten |
| `npm run dev` | Server mit automatischem Neustart bei Codeänderungen |
| `npm test` | Unit-Tests (Spiellogik, Abgleich, Validator, YAML-Bearbeitung) |
| `npm run typecheck` | TypeScript-Prüfung |
| `npm run validate [dir]` | Inhalte prüfen |
| `npm run admin:add -- <name>` | Admin anlegen bzw. Passwort neu setzen |
| `npm run backup [dir]` | Konsistente Kopie der Datenbank (Standard `data/backups/`, behält 30) |
| `npm run export [dir]` | Alle Tabellen als CSV und JSON (ohne Passwort-Hashes) |
| `node scripts/smoke.ts` | End-to-End-Test gegen laufenden Server (siehe Kopf der Datei) |

## Deployment auf der VM

### Variante A: Docker Compose

```bash
git clone <repo> /opt/lern-party && cd /opt/lern-party
cp .env.example .env && nano .env          # ACCESS_PASSWORD setzen
docker compose up -d --build
docker compose exec lern-party node src/cli/admin-add.ts <name>
```

### Variante B: ohne Docker (systemd)

```bash
# Node.js ≥ 24 installieren, dann:
git clone <repo> /opt/lern-party && cd /opt/lern-party
npm ci --omit=dev
cp .env.example .env && nano .env
sudo tee /etc/systemd/system/lern-party.service >/dev/null <<'UNIT'
[Unit]
Description=Lern-Party
After=network.target

[Service]
WorkingDirectory=/opt/lern-party
EnvironmentFile=/opt/lern-party/.env
Environment=NODE_ENV=production PORT=3000 HOST=127.0.0.1
ExecStart=/usr/bin/node src/server/main.ts
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
UNIT
sudo chown -R www-data /opt/lern-party/data /opt/lern-party/content
sudo systemctl enable --now lern-party
```

### HTTPS

Der Server lauscht nur lokal auf Port 3000. Davor gehört ein Reverse Proxy mit TLS:
`deploy/Caddyfile` (einfachste Variante) oder `deploy/nginx.conf`. Bei nginx ist die WebSocket-Weiterleitung wichtig.

### Backups

`deploy/backup.cron` enthält eine Zeile für ein tägliches Backup. Die Datenbank liegt in `data/lern-party.db`.
Das Verzeichnis `data/` niemals löschen, dort steckt die gesamte Statistik.

### Inhalte als Git-Repository (empfohlen)

Wenn Admins Vorschläge übernehmen, schreibt der Server in die YAML-Dateien. Damit dabei nichts verloren geht:

```bash
cd /opt/lern-party/content && git init && git add . && git commit -m "Start"
# in .env: CONTENT_GIT_COMMIT=1
```

Jede Admin-Änderung wird dann automatisch committet. Neue Pakete kommen per `git pull` bzw. Kopieren dazu,
danach den Server neu starten.

## Aufbau

```
src/content/   Format, Validator, Normalisierung, Tippfehler-Abgleich, YAML-Bearbeitung
src/game/      Spiellogik als reiner Zustandsautomat (ohne Netzwerk, mit steuerbarer Uhr testbar)
src/server/    HTTP, WebSocket, Räume, Zugang, Ereignisprotokoll (SQLite), Admin-API
src/cli/       validate, admin-add, backup, export
public/        Frontend ohne Build (texts.js = alle Texte, style.css = Theme-Variablen)
content/       Fragenpakete und KI-Prompt
test/          Unit-Tests
```

Neue Fragetypen: Handler in `src/game/questionTypes.ts` ergänzen und den Typ in `src/content/types.ts` eintragen.

## Ereignisprotokoll

Alle Eingaben (auch falsche), Platzer, Fragen und Spiele landen in SQLite (`data/lern-party.db`). Daraus werden
später Lernprofil, Schwachstellen und Schwierigkeitswerte berechnet. Tabellen: `inputs`, `explosions`,
`questions_played`, `games`, `suggestions`, `suggestion_events`, `admin_log`, `players`.
