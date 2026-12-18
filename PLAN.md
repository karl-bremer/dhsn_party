# Umsetzungsplan: Eigene Inhalte

Grundlage: `REQUIREMENTS.md`, Abschnitt 7a. Gearbeitet wird auf `develop`, ein Commit pro Schritt.
Jeder Schritt endet mit `npm run typecheck`, `npm test` und `npm run validate`.
Status: ☐ offen · ◐ in Arbeit · ☑ erledigt

## Phase 1: Inhalte nach Pools laden (Backend, ohne sichtbare Änderung)

☑ **1.1 Pool-Modell**
- `Pack` bekommt `pool: 'general' | 'custom'`, `owner?: string`, `localId` (ID wie in der Datei).
- `loadContent` liest `content/general/` und `content/custom/<benutzer>/` getrennt. In `custom` werden Paket- und Frage-IDs mit `<benutzer>/` versehen.
- Kollisionen werden pro Pool geprüft. Eine fehlerhafte Community-Datei überspringt nur dieses Paket.
- Tests: Präfix, Kollisionen, Fehler isoliert.

☑ **1.2 Zurückschreiben mit Präfix**
- `applyChangeToFile` sucht die Frage über die lokale ID (Präfix entfernen).
- Tests in `test/edit.test.ts`.

☑ **1.3 Lobby-Logik**
- "Alle Pakete" (`settings.packs = []`) = alle Pakete aus `general`.
- `/api/packs` liefert `pool` und `owner`.
- Test für `questionsFor`.

☑ **1.4 Ordner umstellen**
- `content/custom/` per `.gitignore` ausschließen (`content/general/` folgt in 2.1).
- ERP-Pakete nach `content/general/`. `content/beispiel/erp-beispiel.yaml` bleibt als Vorlage liegen und wird vom Server nicht mehr geladen (nur `general/` und `custom/`). CI prüft Pools und Beispiel.
- CI-Job `validate` anpassen.

## Phase 2: Branch `content` für den allgemeinen Pool

☑ **2.1 Branch anlegen**
- Orphan-Branch `content` mit den ERP-Paketen (`erp-teil-1..3.yaml`), danach aus `main`/`develop` entfernen.
- Eigener Workflow auf `content`: checkt zusätzlich `main` aus und führt den Validator aus (kein Deploy).
- Branch ist lokal angelegt. ⚠️ Push nach GitHub braucht deine Freigabe.

☑ **2.2 Push nach Admin-Übernahme**
- Neue Option `CONTENT_GIT_PUSH=1`: nach dem Commit `git push`. Fehler werden geloggt und auf der Admin-Seite angezeigt.
- Commits nur für Pakete aus `general`.

☑ **2.3 "Inhalte aktualisieren"**
- `POST /api/admin/content/sync`: fetch + rebase (lokale Admin-Commits bleiben erhalten, bei Konflikt Abbruch ohne Änderung), ausstehende Commits pushen, danach Reload. Ergebnis (neue Commits, Fehler, Validator-Meldungen) wird angezeigt.
- Knopf auf der Admin-Seite: siehe 4.3.

☑ **2.4 Docker und Doku**
- `openssh-client` ins Image, Deploy-Key als Read-only-Volume, `GIT_SSH_COMMAND` in `docker-compose.yml`.
- README: Einrichtung auf der VM (siehe unten), lokales Arbeiten mit `git worktree`.

## Phase 3: Upload (Backend)

☑ **3.1 Datenbank**
- Tabellen `packs` (id, owner, pool, local_id, title, file, created_at, updated_at) und `pack_versions` (pack_id, source, by, at).
- Beim Start: Community-Dateien ohne Eintrag werden nachgetragen.

☑ **3.2 Service `CustomContent`**
- `upload(user, source)`: Größe prüfen, validieren, Limits (30 Pakete, 20 Uploads/h), atomar schreiben nach `content/custom/<user>/<pack-id>.yaml`, Version sichern, Reload.
- `replace` = Upload mit vorhandener ID (Client fragt vorher nach).
- `delete(user, packId)`, `download(packId)` (beide Pools).
- Alle Dateioperationen nacheinander (wie `AdminService.busy`).
- Tests ohne Netzwerk mit temporärem Ordner.

☑ **3.3 API**
- `POST /api/content/upload` (JSON `{ source, replace }`, kein Multipart nötig), Antwort mit Fehlern/Warnungen inkl. Zeile.
- `GET /api/content/mine`, `DELETE /api/content/packs/:id`, `GET /api/content/packs/:id/download` (`:id` URL-kodiert, z. B. `anna%2Ferp`).
- `GET /api/content/prompt`, `GET /api/content/example` (`?download` für Datei). Im Image liegen beide unter `/app/templates/`.

☑ **3.4 Vorschläge für Besitzer**
- Entscheidungslogik aus `AdminService` herauslösen, damit sie für Admins (`general`) und Besitzer (`custom`) gleich funktioniert.
- `GET /api/content/suggestions`, `POST /api/content/suggestions/:id` nur für den Besitzer des Pakets.
- Admin-Seite zeigt nur noch Vorschläge zu `general`.

## Phase 4: Frontend

☑ **4.1 Seite "Meine Inhalte"** (`/inhalte`)
- Anleitung in 3 Schritten, Prompt kopieren, Beispiel herunterladen.
- Upload per Dateiauswahl und Drag & Drop, Fehlerliste mit Zeilen, Rückfrage beim Ersetzen.
- Liste der eigenen Pakete mit Herunterladen, Ersetzen, Löschen.
- Vorschläge zu eigenen Paketen.
- Alle Texte in `public/texts.js`.

☑ **4.2 Lobby**
- Paketauswahl getrennt in "Allgemein" und "Community" (mit Besitzer), Download-Link pro Paket.
- Link zu "Meine Inhalte" im Menü.

☑ **4.3 Admin-Seite**
- Knopf "Inhalte aktualisieren", Anzeige von Push-Fehlern.

## Phase 5: Abschluss

☑ **5.1** Smoke-Test (`scripts/smoke.ts`) um Upload, Spiel mit Community-Paket, Löschen erweitern.
☑ **5.2** Im Browser durchspielen (Desktop und Handy-Breite).
☑ **5.3** README und `content/PROMPT.md` aktualisieren (Hinweis auf Upload).
☐ **5.4** PR `develop` → `main` (nur nach deiner Freigabe) → verschoben ans Ende, nach Phase 7.

## Phase 6: Feedback zur ersten Version

☑ **6.1 Prompt ohne Anfassen**
- Felder Titel, Paket-ID (aus dem Titel vorgeschlagen) und Thema (ab 7.x mit Vorschlägen) auf "Meine Inhalte". "Prompt kopieren" setzt sie ein, Knopf erst aktiv, wenn Titel und ID gültig sind.
- Prompt prüfen: vollständiges Beispiel, keine Abhängigkeit von der Beispieldatei. Schritt "Beispielpaket herunterladen" entfällt.

☑ **6.2 Einheitliche obere Leiste**
- Ein Modul `public/nav.js` rendert die Leiste auf allen Seiten: "Lern-Party" → Startseite, Spielen, Meine Inhalte, Admin (nur Admins), Name, Abmelden.

☑ **6.3 Raum löschen**
- Neue Nachricht `close` (nur Host): alle Mitglieder zurück ins Menü mit Hinweis, Raum wird entfernt. Host sieht "Raum löschen" (mit Rückfrage), andere "Verlassen".
- Test in der Raum-Logik.

## Phase 7: Themen und Unterthemen (REQUIREMENTS.md, Abschnitt 7b)

☑ **7.1 Format und Laden**
- Feld `topic` im Validator (Liste, 1 bis 4 Ebenen, je höchstens 40 Zeichen). `Pack.topic: string[]`.
- Themenbaum aus dem Store berechnen (Normalisierung, Anzeigename bevorzugt aus dem allgemeinen Pool). Tests.

☑ **7.2 Auswahl im Spiel**
- Einstellungen: `topics: string[]` (Pfad-Schlüssel) zusätzlich zu `packs`, `includeCommunity: boolean`. `questionsFor` vereinigt beides. Keine Auswahl = allgemeiner Pool. Tests.
- `/api/packs` liefert den Baum.

☑ **7.3 Lobby: Themenbaum**
- Aufklappbar, Häkchen mit Teilauswahl-Strich, Fragenzahl pro Knoten, Suchfeld, Schalter "Community-Pakete einbeziehen".

☑ **7.4 Thema beim Upload und im Prompt**
- Upload mit optionalem Thema (Vorschläge aus dem Baum): Server schreibt `topic` in die Datei. Prompt-Feld "Thema" setzt `topic` im Prompt.
- Bestehende ERP-Pakete im Branch `content` bekommen ein Thema (`[Semester 3, ERP]`, Commit im Branch `content`).

☑ **7.5** Smoke-Test, Browser-Test, Doku.

## Einmalige Einrichtung auf der VM (machst du, ich liefere die Befehle)

1. Deploy-Key erzeugen und im Repo mit **Schreibrecht** hinterlegen.
2. `content/general` als Clone des Branches `content` anlegen: `git clone --single-branch --branch content <repo> /srv/dhsn-party/content/general`.
3. In `.env`: `CONTENT_GIT_COMMIT=1`, `CONTENT_GIT_PUSH=1`.
4. Die bisherigen Pakete in `content/` entfernen bzw. nach `content/general` verschieben und `/srv/dhsn-party/docker-compose.yml` um Deploy-Key und `GIT_SSH_COMMAND` ergänzen (Befehle kommen mit Schritt 2.4).

## Geklärt

- Deploy-Skript `gh-deploy` auf der VM: setzt nur `IMAGE_TAG`, macht `docker compose pull` und `up -d` in `/srv/dhsn-party` und wartet auf den Healthcheck. `.env`, `content/` und `data/` fasst es nicht an. Die Compose-Datei auf der VM nutzt `image:` statt `build:`, Änderungen an Volumes oder Umgebung (Schritt 2.4) müssen dort von Hand nachgezogen werden.
- Branch-Protection gibt es nicht und wird vorerst nicht benötigt. Der Deploy-Key mit Schreibrecht kann damit theoretisch auch auf `main` pushen. Der Server pusht aber nur auf `content`.
