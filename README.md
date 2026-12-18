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

## Inhalte

Es gibt zwei Pools:

| Pool | Ort auf dem Server | Wer pflegt |
|---|---|---|
| **Allgemein** | `content/general/` = Clone des Branches `content` | Admins und Entwickler per Git |
| **Community** | `content/custom/<benutzer>/` | jeder Nutzer über die Website |

Format und alle Felder erklärt das Beispiel `content/beispiel/erp-beispiel.yaml`, den KI-Prompt enthält `content/PROMPT.md`.

### Themen

Jedes Paket kann ein Thema mit beliebig tiefen Unterthemen haben (höchstens 4 Ebenen):

```yaml
pack: erp-teil-1
title: ERP Teil 1
topic: [Semester 3, ERP]
questions: ...
```

Gleich geschriebene Themen werden zusammengefasst ("Semester 3" = "semester 3"). In der Lobby wählt der Host im
Themenbaum ganze Themen oder einzelne Pakete. Ein gewähltes Thema schließt später hinzugekommene Pakete automatisch ein.
Community-Pakete erscheinen dort nur mit "Community-Pakete einbeziehen".

### Community-Pakete hochladen (für alle Nutzer)

Auf der Website oben **Meine Inhalte** (`/inhalte`):

1. Titel (und optional Thema) eintragen, **Prompt kopieren** und zusammen mit dem Vorlesungsskript in eine KI geben.
2. Die Antwort als `.yaml`-Datei speichern.
3. Hochladen. Die Datei wird sofort geprüft, Fehler erscheinen mit Zeilennummer. Gültige Pakete sind sofort spielbar
   (Lobby → „Community“), ohne Freigabe und ohne Neustart.

Nur der Besitzer kann sein Paket ersetzen oder löschen und entscheidet die „Zählt doch“-Vorschläge dazu.
Intern bekommen Paket- und Frage-IDs den Besitzer vorangestellt (`anna/erp-kapitel-3`), in der Datei stehen sie ohne.
Limits: 200 KB pro Datei, 30 Pakete pro Nutzer, 20 Uploads pro Stunde. Jede Fassung wird in der Tabelle
`pack_versions` aufbewahrt.

### Allgemeinen Pool lokal bearbeiten

Der Branch `content` enthält nur Pakete und hat keine gemeinsame Historie mit `main`. Lokal wird er als
Worktree eingebunden (der Ordner ist in `main` per `.gitignore` ausgeschlossen):

```bash
git fetch origin content
git worktree add content/general content       # einmalig
```

1. Prompt aus `content/PROMPT.md` zusammen mit dem Vorlesungsskript in eine KI geben.
2. Die Antwort als `.yaml` in `content/general/` speichern (ein Paket pro Datei, Unterordner erlaubt).
3. `npm run validate` ausführen. Fehler werden mit Datei und Zeile gemeldet.
4. In `content/general/` committen und pushen (`git -C content/general push`). Ein Push auf `content` löst **keinen** Deploy aus.
5. Auf der Admin-Seite **"Inhalte aktualisieren"** drücken. Der Server holt den Branch und lädt neu, laufende Spiele behalten ihren Stand.

## Befehle

| Befehl | Zweck |
|---|---|
| `npm start` | Server starten |
| `npm run dev` | Server mit automatischem Neustart bei Codeänderungen |
| `npm test` | Unit-Tests (Spiellogik, Abgleich, Validator, YAML-Bearbeitung) |
| `npm run typecheck` | TypeScript-Prüfung |
| `npm run validate [pfad ...]` | Inhalte prüfen (ohne Argument: `content/`, sonst Ordner oder Datei) |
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

### Allgemeiner Pool auf der VM (einmalig einrichten)

Admin-Übernahmen ("Zählt doch" → Alias/neue Antwort) committet der Server im Branch `content` und pusht sie.
Dafür braucht er einen Deploy-Key **mit Schreibrecht** (GitHub → Repo → Settings → Deploy keys).

```bash
cd /srv/dhsn-party
ssh-keygen -t ed25519 -N "" -C "lern-party content" -f content_key   # content_key.pub bei GitHub eintragen, "Allow write access"
sudo chown 1000:1000 content_key && sudo chmod 600 content_key          # UID des Container-Users "node"

# Bisherige Pakete aus content/ entfernen (sie liegen jetzt im Branch content), dann den Branch clonen:
mkdir -p content/old && mv content/*.yaml content/old/ 2>/dev/null || true
GIT_SSH_COMMAND="ssh -i $PWD/content_key -o IdentitiesOnly=yes" \
  git clone --single-branch --branch content git@github.com:<owner>/<repo>.git content/general
sudo chown -R 1000:1000 content

# in .env:
#   CONTENT_GIT_COMMIT=1
#   CONTENT_GIT_PUSH=1
```

In `/srv/dhsn-party/docker-compose.yml` (die Datei auf der VM, nicht die im Repo) unter `services.lern-party` ergänzen:

```yaml
    environment:
      GIT_CONFIG_COUNT: "1"
      GIT_CONFIG_KEY_0: safe.directory
      GIT_CONFIG_VALUE_0: "*"
      GIT_SSH_COMMAND: "ssh -i /run/secrets/content_key -o IdentitiesOnly=yes -o UserKnownHostsFile=/app/data/known_hosts -o StrictHostKeyChecking=accept-new"
    volumes:
      - ./content_key:/run/secrets/content_key:ro
```

Danach `docker compose up -d`. Schlägt ein Push fehl (z. B. Netzwerk), bleibt die Änderung lokal committet. Die Admin-Seite
zeigt den Fehler, "Inhalte aktualisieren" versucht es erneut. Bei einem echten Konflikt bricht der Server ab und
lässt den Stand unverändert, dann in `content/general` von Hand auflösen.

## Aufbau

```
src/content/   Format, Validator, Normalisierung, Tippfehler-Abgleich, YAML-Bearbeitung
src/game/      Spiellogik als reiner Zustandsautomat (ohne Netzwerk, mit steuerbarer Uhr testbar)
src/server/    HTTP, WebSocket, Räume, Zugang, Ereignisprotokoll (SQLite), Admin-API, Uploads (custom.ts), Vorschläge
src/cli/       validate, admin-add, backup, export
public/        Frontend ohne Build (texts.js = alle Texte, style.css = Theme-Variablen)
content/       KI-Prompt und Beispielpaket; general/ (Branch content) und custom/ sind nicht in main
test/          Unit-Tests
```

Neue Fragetypen: Handler in `src/game/questionTypes.ts` ergänzen und den Typ in `src/content/types.ts` eintragen.

## Ereignisprotokoll

Alle Eingaben (auch falsche), Platzer, Fragen und Spiele landen in SQLite (`data/lern-party.db`). Daraus werden
später Lernprofil, Schwachstellen und Schwierigkeitswerte berechnet. Tabellen: `inputs`, `explosions`,
`questions_played`, `games`, `suggestions`, `suggestion_events`, `admin_log`, `players`, `packs`, `pack_versions`.
