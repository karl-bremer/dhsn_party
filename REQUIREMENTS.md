# Lern-Party: Anforderungen (v3)

Ein Multiplayer-Lernspiel nach dem Vorbild von Potato Party (Minellion) und Puffer Party (Krillion).
Die Spieler geben reihum Antworten zu einer Frage und reichen ein Objekt weiter, bevor es platzt.
Der Inhalt ist austauschbar. Erster Einsatz: ERP-Prüfung. Danach beliebige Fächer in späteren Semestern.
Nutzer: eine Gruppe dualer Studenten, die sich kennen.

Jede Anforderung ist markiert:
- **[MVP]**: muss bis zur Prüfung laufen
- **[Eigene Inhalte]**: nächste Ausbaustufe nach dem MVP, wird jetzt umgesetzt (siehe Abschnitt 7a und `PLAN.md`)
- **[Später]**: nach der Prüfung. Die Architektur soll es nicht verbauen.

---

## 0. MVP-Umfang (Überblick)

**[MVP]**
- Zugang mit gemeinsamem Passwort und Benutzername
- Räume per Code oder Link, Host-Einstellungen, Start
- Komplette Spiellogik: verdeckter Timer, Herzen, Platzer-Limit mit Nachlauf, Fragetypen `set` und `ordered`, optionale Antworten
- Host kann eine abgelehnte Eingabe mit "Zählt doch" annehmen. Die Eingabe wird als Vorschlag gespeichert.
- **Admin-Accounts** mit Passwort: Vorschläge prüfen und in die Antwortliste übernehmen
- Ausgeschiedene und spät beigetretene Spieler schauen zu
- Auflösung nach jeder Frage, automatischer Übergang, Pause durch Host
- Content als YAML-Dateien, Validator, **Prompt für die KI-gestützte Fragenerstellung**
- **Ereignisprotokoll** in SQLite (jeder Zug, jede Eingabe)
- Schlichtes, responsives Frontend
- Deployment auf der VM (HTTPS)

**[Eigene Inhalte]**
- Jeder Nutzer kann auf der Website eigene Themenpakete (YAML) hochladen, ersetzen, herunterladen und löschen
- Zwei Pools: **Allgemein** (kuratiert, von Admins gepflegt) und **Community** (Uploads der Nutzer)
- Hochgeladene Pakete sind sofort für alle spielbar, ohne Freigabe und ohne Serverneustart
- Allgemeiner Pool mit Historie im Git-Branch `content`, Admin-Änderungen werden automatisch committet und gepusht
- Themen mit beliebig tiefen Unterthemen (`topic` im Paket), Auswahl in der Lobby als Themenbaum

**[Später]**
- Spielerprofil mit Schwachstellen, Stats-Report und Schwierigkeitsberechnung (aus dem Ereignisprotokoll, ohne Datenverlust)
- XP-Leiste und Extra-Herzen
- Übungsmodus aus der Schwachstellenliste
- Öffentliche Raumliste, Quick Play, Chat
- CSV-Import
- Änderungsvorschläge für fremde Community-Pakete, Übernahme von Community-Paketen in den allgemeinen Pool
- Themes, Sprachdatei, Sounds
- Weitere Fragetypen

---

## 1. Spielidee [MVP]

- Eine Runde besteht aus **einer Frage** mit einer Menge gültiger Antworten.
- Ein **Pass-Objekt** wandert im Kreis. Wer es hält, muss eine gültige Antwort eingeben und weitergeben, bevor es platzt.
- Platzt es beim Halter, verliert dieser **ein Herz**.
- Wer keine Herzen mehr hat, scheidet aus. **Der letzte überlebende Spieler gewinnt.**
- Sobald **alle nötigen (nicht optionalen) Antworten** genannt wurden, endet die Runde sofort.

## 2. Fragetypen [MVP]

| Typ | Beschreibung | Gültige Eingabe |
|---|---|---|
| `set` (Menge) | "Nenne Elemente aus der Menge X", Reihenfolge egal | Jede noch nicht genannte Antwort aus der Menge |
| `ordered` (Reihenfolge) | "Nenne die Schritte von X in der richtigen Reihenfolge" | Nur der **nächste** Schritt |

- Jede Antwort hat ein Label und beliebig viele **Aliase**.
- `ordered`: Der erste Spieler nennt Schritt 1, der nächste Schritt 2 usw. Die Runde endet nach dem letzten Schritt.
  - Das ist **bewusst hart**: Wer den nächsten Schritt nicht kennt, hat keinen Ausweg.
  - Nennt jemand einen **richtigen Schritt außer der Reihe**, kommt nur eine Rückmeldung ("richtig, aber nicht als Nächstes"). Es gibt keine Strafe, der Timer läuft weiter, und der Schritt gilt **nicht** als genannt. Im Protokoll wird das als eigener Ergebnistyp gespeichert.
- **Optionale Antworten** (`optional: true`): Sie werden akzeptiert, sind aber für das Rundenende nicht nötig. Die Auflösung zeigt sie gesondert. Bei `ordered` gibt es keine optionalen Schritte.
- Fragetypen sind im Code als **austauschbare Module** umgesetzt (Prüfen, Fortschritt, Rundenende), damit sich weitere Typen ergänzen lassen. [Später: weitere Typen]

## 3. Antworten prüfen [MVP]

- Die Eingabe wird normalisiert: Groß-/Kleinschreibung, Umlaute (ä = ae, ß = ss), Leerzeichen, Bindestriche, Satzzeichen.
- **Tippfehler-Toleranz** (Levenshtein): **bis 5 Zeichen nur exakte Treffer** (Abkürzungen wie "PO", "EKORG", "VKORG"), bis 11 Zeichen 1 Fehler, ab 12 Zeichen 2 Fehler. Die Grenzen sind konfigurierbar. (Beim Testen hat "Lieferant" mit 2 erlaubten Fehlern als "Lieferung" gezählt, daher die strengeren Werte.)
- Bei ungültiger oder doppelter Eingabe kommt eine Rückmeldung. Der Spieler **bleibt dran**, und der Timer läuft weiter.
- Alle Spieler sehen die **Eingabe des Halters live**, so wie im Original.
- **"Zählt doch"**: Der Host kann die zuletzt abgelehnte Eingabe der aktuellen Frage annehmen.
  - Sie zählt dann **sofort** als genannte Antwort. Bei `set` ist das eine zusätzliche, optionale Antwort, bei `ordered` der aktuelle Schritt.
  - Die Annahme gilt im laufenden Spiel und ändert **nicht sofort** eine Content-Datei.
  - Sie wird als **Vorschlag** gespeichert und wartet auf die Prüfung durch einen Admin (siehe Abschnitt 7).
  - Beim Platzen kurz nach einer abgelehnten Eingabe bleibt das Herz verloren. Eine Rücknahme wäre für das MVP zu aufwendig. [Später: Herz zurückgeben]

## 4. Rundenablauf und Timer [MVP]

- **Der Timer ist verdeckt**, die Zündzeit zufällig (Bereich min/max).
- Der nächste Spieler erbt die **Restzeit**, mit einer **Mindestzeit pro Zug** (Standard: 8 s).
- **Normaler Ablauf ohne Begrenzung:** Solange das Objekt nicht platzt, wandert es im Kreis, nach dem letzten Spieler wieder zum ersten.
- **Beim Platzen** verliert der Halter ein Herz. Bereits genannte Antworten bleiben genannt, und es startet ein **neuer verdeckter Timer**. Das Objekt geht an den **nächsten Spieler**.
- **Platzer pro Frage (Standard 1):** Nach dem letzten erlaubten Platzer folgt ein **Nachlauf**. Jeder andere noch lebende Spieler kommt genau einmal dran (N-1 Züge), danach endet die Frage.
  - Platzt das Objekt **im Nachlauf** erneut, verliert der Halter ein Herz und sein Zug ist gespielt. Der Nachlauf läuft unverändert weiter.
  - Ausgeschiedene Spieler werden übersprungen.
  - Den Wert ändert **nur der Host**. Höhere Werte und "unbegrenzt" zeigen eine **Warnung**, weil die Frage dann sehr lang werden oder endlos laufen kann.
- Eine Frage endet **früher**, sobald alle nötigen Antworten genannt wurden.
- **Spielende:** Bleibt nur ein Spieler übrig, endet das Spiel sofort, auch mitten in einer Frage.
- **Start einer Frage:** Es beginnt der Spieler **nach dem letzten Halter** der vorherigen Frage, bzw. der nächste lebende Spieler.
- Fragen werden zufällig gezogen und **innerhalb eines Spiels nicht wiederholt**. Ist der Pool leer, wird neu gemischt.
- **Auflösung:** Alle sehen die vollständige Antwortliste, markiert nach genannten, nicht genannten und optionalen Antworten, mit Erklärung und Quelle, falls vorhanden.
- **Automatischer Übergang** nach der Anzeigedauer der Auflösung (Host-Einstellung, Standard 8 s).
- **Pause:** Der Host kann "Pause nach dieser Runde" aktivieren. Dann bleibt die Auflösung stehen, bis der Host "Weiter" drückt.

## 5. Ausgeschiedene Spieler [MVP]

- Ausgeschiedene Spieler **schauen nur zu**. Sie sehen die Frage, die Eingaben des Halters und die Auflösung, können aber **nichts eingeben**.
- Dasselbe gilt für Spieler, die nach dem Start beitreten. Sie spielen ab der nächsten Partie mit.

## 6. Zugang, Räume und Lobby

### Zugang [MVP]
- **Gemeinsames Passwort** für alle. Es steht **nicht im Code und nicht im Repository**, sondern wird beim Deployment als Umgebungsvariable (`ACCESS_PASSWORD`) gesetzt.
- Danach meldet man sich mit einem **Benutzernamen ohne eigenes Passwort** an. Das Risiko, dass jemand einen fremden Namen nutzt, ist bewusst akzeptiert.
  - Der Name ist eindeutig: 3 bis 16 Zeichen, Buchstaben, Zahlen und Unterstrich, Groß-/Kleinschreibung egal. Er ist die **Identität** für alle Statistiken.
  - Ein unbekannter Name legt ein Profil an, ein bekannter Name meldet diesen Spieler wieder an.
  - **Eine aktive Sitzung pro Name.** Eine neue Anmeldung übernimmt die alte Sitzung, z. B. nach einem Verbindungsabbruch.
  - Den Namen kann man im Spiel nicht ändern.
  - **Admin-Accounts** sind die Ausnahme: Ihr Benutzername ist **mit einem eigenen Passwort geschützt**. Wer sich mit einem Admin-Namen anmeldet, muss das Admin-Passwort eingeben. Admins spielen ganz normal mit und haben zusätzlich Zugriff auf die Admin-Seite.
    - Admins werden per Kommandozeile angelegt (`npm run admin:add <name>`). Das Passwort wird nur als Hash gespeichert (scrypt bzw. bcrypt).
    - Admin-Rechte gibt es nur über diesen Befehl, nicht aus dem Spiel heraus.
  - Die Anmeldung ist gekapselt, damit später eigene Passwörter für alle oder SSO dazukommen können. [Später]
- Die Sitzung wird im Browser gespeichert (Cookie), damit man sich nicht bei jedem Neuladen neu anmelden muss.
- **Disclaimer** beim ersten Login: was gespeichert wird (Name, Eingaben, Ergebnisse), wofür (eigene Lernstatistik), und dass jeder nur seine eigene Statistik sieht. Es gibt keine Rangliste.

### Räume [MVP]
- **Raum hosten:** Raumcode (4 Zeichen) und Einladungslink ("Link kopieren").
- **Raum beitreten** per Code oder Link.
- **2 bis 16 Spieler** pro Raum. Die Farbe bzw. das Symbol jedes Spielers wird automatisch vergeben.
- Nur der **Host** sieht die Einstellungen und den Start-Button. Verlässt der Host den Raum, wird ein neuer bestimmt.
- Der Host kann den Raum **löschen** (Knopf "Raum löschen" statt "Verlassen", mit Rückfrage). Alle Mitglieder landen im Menü mit einem Hinweis. Die anderen Spieler sehen weiterhin "Verlassen". [Eigene Inhalte]
- Host-Einstellungen:
  - Zündzeit min/max, Mindestzeit pro Zug
  - Startherzen
  - Platzer pro Frage (Standard 1, mit Warnung)
  - Anzeigedauer der Auflösung
  - Themenpakete (Auswahl aus den vorhandenen Dateien, ab [Eigene Inhalte] als Themenbaum, siehe Abschnitt 7b)
  - Fragetypen an oder aus
- Während des Spiels kann der Host: pausieren und weiter, "Zählt doch".
- Wer nach dem Start beitritt, **schaut zu** (siehe Abschnitt 5) und spielt ab der nächsten Partie mit.
- **Verbindungsabbruch:** Der Spieler bleibt im Kreis, sein Zug läuft normal ab (Platzen = Herzverlust). Ein Wiedereinstieg mit demselben Namen ist jederzeit möglich.
- Nach dem Spiel: "Nochmal" (gleicher Raum, gleiche Einstellungen) oder "Menü".

### [Später]
- Öffentliche Raumliste, Quick Play, Chat, eigene Farbe oder Symbol wählen, Max-Herzen und Extra-Herzen

## 7. Inhalte: einfache Erweiterbarkeit (Kernanforderung)

Neue Fragen hinzufügen darf **keinen Code anfassen**.

### Format [MVP]
- Ein **Themenpaket pro YAML-Datei**. Unterordner sind möglich, z. B. pro Semester.
- Ablage auf dem Server [Eigene Inhalte]: `content/general/` (allgemeiner Pool) und `content/custom/<benutzer>/` (Community-Pool). Details in Abschnitt 7a.
- Pakete werden beim **Serverstart** geladen, außerdem nach jedem Upload, jeder Admin-Übernahme und nach "Inhalte aktualisieren" (Abschnitt 7a). Ein laufendes Spiel behält den Fragenstand, den es beim Start hatte.
- **Validator** (`npm run validate`): meldet Schemafehler, doppelte IDs, leere Antwortlisten, doppelte Aliase innerhalb einer Frage, Aliase die nach Normalisierung gleich sind und `optional` bei `ordered`. Mit klaren Fehlermeldungen samt Datei und Zeile.
- **Stabile IDs** für Fragen und Antworten, damit die Statistik nach Textänderungen erhalten bleibt. Fehlt eine Antwort-ID, wird sie aus dem Label abgeleitet.
- Pflichtfelder: `id`, `type`, `prompt`, `answers[].label`.
- Optionale Felder: `aliases`, `difficulty` (1 bis 5, Standard 3), `optional`, `explanation`, `source`, `tags`.

Beispiel:

```yaml
pack: erp-grundlagen
title: ERP Grundlagen
questions:
  - id: erp-p2p-schritte
    type: ordered
    prompt: Nenne die Schritte von Procure-to-Pay in der richtigen Reihenfolge
    source: Skript Kap. 3, Folie 12
    answers:
      - { label: Bedarfsanforderung, aliases: [Bestellanforderung, BANF, purchase requisition], difficulty: 2 }
      - { label: Bestellung, aliases: [purchase order, PO], difficulty: 1 }
      - { label: Wareneingang, aliases: [goods receipt, GR], difficulty: 2 }
      - { label: Rechnungsprüfung, aliases: [invoice verification, Rechnungseingang], difficulty: 3 }
      - { label: Zahlung, aliases: [payment, Zahlungslauf], difficulty: 1 }
  - id: erp-stammdaten
    type: set
    prompt: Nenne Stammdatenobjekte
    explanation: Stammdaten ändern sich selten und werden in vielen Prozessen genutzt.
    answers:
      - { label: Kunde, aliases: [Debitor, customer], difficulty: 1 }
      - { label: Lieferant, aliases: [Kreditor, vendor], difficulty: 1 }
      - { label: Material, aliases: [Artikel], difficulty: 1 }
      - { label: Sachkonto, aliases: [GL account], difficulty: 3, optional: true }
```

### KI-gestützte Fragenerstellung [MVP]
- Im Repository liegt eine Datei **`content/PROMPT.md`**, ein fertiger Prompt für eine beliebige KI.
- Man gibt der KI den Prompt und das Vorlesungsskript. Sie liefert eine gültige YAML-Datei zurück.
- Der Prompt enthält:
  - das vollständige Format mit allen Feldern und einem Beispiel
  - Regeln für **gute Spielfragen**:
    - `set`-Fragen mit **mindestens 5** Antworten, damit ein Umlauf möglich ist, und möglichst **abgeschlossenen** Mengen
    - `ordered` nur für echte Abläufe mit etwa 4 bis 10 Schritten
    - Kurze Labels von 1 bis 3 Wörtern, die man schnell tippen kann
    - **Viele Aliase**: Abkürzungen, englische Begriffe, Transaktionscodes, gängige Schreibweisen
    - Randfälle als `optional` markieren
    - `difficulty` als ehrliche Schätzung
    - `source` mit Kapitel bzw. Folie aus dem Skript
    - `explanation` mit einem Satz zum Verständnis
    - nur Inhalte aus dem Skript, nichts erfinden
  - die Anweisung, **nur YAML** auszugeben
- Danach prüft man die Datei mit `npm run validate` und liest sie kurz gegen.

### Vorschläge prüfen (Admin) [MVP]
- Jede Host-Annahme ("Zählt doch") landet als **Vorschlag** in der Datenbank: Frage-ID, Eingabe, Raum, Host, Zeitpunkt, bei `ordered` der Schritt.
- Gleiche Vorschläge (gleiche Frage, gleicher normalisierter Text) werden **zusammengefasst** und gezählt.
- Die **Admin-Seite** (schlicht, nur für Admins) listet offene Vorschläge mit Fragetext und aktueller Antwortliste. Pro Vorschlag hat der Admin drei Möglichkeiten:
  - **Als Alias** einer bestehenden Antwort übernehmen (Antwort auswählen; bei `ordered` vorausgewählt: der Schritt)
  - **Als neue Antwort** übernehmen (nur `set`), wahlweise optional, mit Schwierigkeit
  - **Ablehnen**
- Eine Übernahme schreibt **direkt in die YAML-Datei** des Pakets. Kommentare und Formatierung bleiben erhalten. Die Content-Dateien bleiben damit die einzige Quelle.
- Danach lädt der Server die Inhalte neu. **Neue Spiele** nutzen den neuen Stand, laufende nicht.
- Jede Entscheidung wird mit Admin-Name und Zeitpunkt protokolliert.
- Bei Paketen des allgemeinen Pools wird jede Übernahme im Branch `content` committet und gepusht (Abschnitt 7a).
- Vorschläge zu **Community-Paketen** entscheidet der **Besitzer** des Pakets, nicht die Admins [Eigene Inhalte]. Er sieht sie auf seiner Seite "Meine Inhalte" mit denselben drei Möglichkeiten.
- Zusätzlich zu Host-Annahmen zeigt die Admin-Seite die **häufigsten falschen Eingaben** pro Frage als mögliche fehlende Aliase. [Später]

### [Später]
- CSV-Import, Rückschreiben berechneter Schwierigkeitswerte

## 7a. Eigene Inhalte hochladen [Eigene Inhalte]

Ziel: Neuen Content zu erstellen soll **so einfach wie möglich** sein, ohne Git, SSH oder Admin.
Ablauf für Nutzer: Prompt auf der Website kopieren, mit dem Skript in eine KI geben, YAML-Datei hochladen, fertig.

### Pools
- **Allgemein:** kuratierte Pakete, gepflegt von Admins. Quelle ist der Git-Branch `content`.
- **Community:** Pakete, die Nutzer über die Website hochladen. Sie sind **sofort für alle spielbar**, eine Freigabe durch Admins gibt es nicht (alle Nutzer sind bekannt).
- In der Lobby wählt der Host Pakete aus beiden Pools im Themenbaum (Abschnitt 7b). Community-Pakete sind mit Besitzer markiert.
- "Alle Pakete" in den Host-Einstellungen meint **alle Pakete des allgemeinen Pools**. Community-Pakete wählt der Host gezielt aus.

### Seite "Meine Inhalte"
- Erreichbar für jeden angemeldeten Nutzer.
- **Hochladen** einer YAML-Datei (Dateiauswahl oder Drag & Drop).
  - Der Server prüft die Datei mit dem bestehenden Validator. Fehler und Warnungen erscheinen **direkt auf der Seite mit Zeilennummer**. Dateien mit Fehlern werden nicht gespeichert.
  - Lädt ein Nutzer ein Paket mit einer `pack`-ID hoch, die er schon besitzt, wird es **ersetzt** (nach Rückfrage). Die vorige Version wird aufbewahrt.
- Liste der eigenen Pakete mit Titel, Anzahl Fragen, Datum, Aktionen **Herunterladen**, **Ersetzen** und **Löschen** (mit Rückfrage).
- Offene **Vorschläge** ("Zählt doch") zu den eigenen Paketen, mit denselben Aktionen wie auf der Admin-Seite.
- **Prompt erzeugen ohne Anfassen:** Der Nutzer füllt Felder aus, **Titel**, **Paket-ID** (wird aus dem Titel vorgeschlagen, änderbar) und **Thema** (Abschnitt 7b, Auswahl aus vorhandenen Themen oder neu). "Prompt kopieren" setzt die Werte in den Prompt ein. Den Prompt selbst muss niemand bearbeiten.
- Der Prompt ist **selbsterklärend**: Er enthält das vollständige Format mit einem vollständigen Beispiel, die KI braucht keine weitere Datei.
- Jedes spielbare Paket (beide Pools) kann von jedem heruntergeladen werden, z. B. als Vorlage.

### Rechte
- Nur der **Besitzer** kann sein Community-Paket ersetzen, löschen und dessen Vorschläge entscheiden. Admins haben auf Community-Pakete keine Sonderrechte.
- Den allgemeinen Pool ändern nur Admins (Vorschläge übernehmen, "Inhalte aktualisieren") bzw. Entwickler per Git.
- [Später] Andere Nutzer können zu fremden Community-Paketen **Änderungsvorschläge** machen (z. B. Alias, neue Antwort, Korrektur), die der Besitzer annimmt oder ablehnt.
- [Später] Admins können ein Community-Paket in den allgemeinen Pool **übernehmen**. Offen: Zustimmung des Besitzers, Umgang mit den Frage-IDs (Statistik soll erhalten bleiben) und mit der Community-Kopie.

### IDs und Statistik
- Paket- und Frage-IDs im Community-Pool werden vom Server intern mit dem Besitzer vorangestellt: `<benutzer>/<id>`. So gibt es keine Kollisionen zwischen Nutzern oder mit dem allgemeinen Pool (dessen IDs enthalten nie `/`).
- In der Datei selbst stehen die IDs **ohne** Präfix. Herunterladen, Bearbeiten und erneutes Hochladen funktioniert damit ohne Anpassung.
- Ersetzen mit gleichen Frage-IDs erhält die Statistik. Der Inhalts-Hash zeigt Textänderungen an.
- Löschen entfernt das Paket aus dem Spiel. Das Ereignisprotokoll bleibt vollständig erhalten.

### Speicherung
| Was | Wo |
|---|---|
| Fragen und Antworten | YAML-Dateien: `content/general/` bzw. `content/custom/<benutzer>/<pack-id>.yaml` (Dateiname vergibt der Server) |
| Besitzer, Pool, Titel, Upload- und Änderungszeit | SQLite, Tabelle `packs` |
| Vorige Versionen von Community-Paketen | SQLite, Tabelle `pack_versions` (Originaltext, Zeitpunkt, Benutzer) |
| Historie des allgemeinen Pools | Git: Orphan-Branch `content` im App-Repository |

### Allgemeiner Pool und Git
- `content/general/` auf dem Server ist ein Clone **nur** des Branches `content`. Dieser Branch hat keine gemeinsame Historie mit `main` und enthält nur Pakete.
- Admin-Übernahmen werden dort committet und **gepusht** (`CONTENT_GIT_COMMIT=1`, `CONTENT_GIT_PUSH=1`). Schlägt der Push fehl, bleibt die Änderung lokal gespeichert und committet, der Fehler wird auf der Admin-Seite angezeigt.
- Admin-Seite: Knopf **"Inhalte aktualisieren"** holt den Branch (lokale, noch nicht gepushte Admin-Commits werden per Rebase darauf gesetzt und nachgepusht; bei einem Konflikt passiert nichts) und lädt die Inhalte neu, ohne Neustart.
- Pushes auf `content` lösen **keinen** App-Deploy aus.
- Lokal bearbeitet man den Pool über `git worktree add content/general content`.
- `main` enthält nur `content/PROMPT.md` und das Beispielpaket als Vorlage.

### Schutz
- Maximale Dateigröße 200 KB, höchstens 30 Community-Pakete pro Nutzer, höchstens 20 Uploads pro Stunde und Nutzer.
- Dateiname und Ablageort bestimmt der Server, nie der Client.

## 7b. Themen und Unterthemen [Eigene Inhalte]

Es wird viele Pakete geben. Sie werden deshalb in **Themen** mit beliebig tiefen **Unterthemen** einsortiert,
z. B. `Semester 3 › ERP`, `Semester 3 › BWL › Kostenrechnung`.

### Im Paket
- Optionales Feld `topic` im Paket: Liste von Namen, von oben nach unten, z. B. `topic: [Semester 3, ERP]`. Höchstens 4 Ebenen, je höchstens 40 Zeichen.
- Gilt für **beide Pools**. Die Datei bleibt die einzige Quelle, eine eigene Themenverwaltung gibt es nicht. Ein Thema existiert, sobald ein Paket es nutzt.
- Gleich geschriebene Themen werden zusammengefasst (Vergleich nach Normalisierung, z. B. "Semester 3" = "semester 3"). Angezeigt wird die Schreibweise aus dem allgemeinen Pool, sonst die zuerst gefundene.
- Pakete ohne `topic` stehen unter "Ohne Thema".
- Ein Thema ändert keine Paket- oder Frage-IDs, die Statistik bleibt erhalten.
- Beim **Upload** kann der Nutzer ein Thema wählen (vorhandenes oder neues). Ist eines gewählt, trägt der Server es in die Datei ein (Formatierung und Kommentare bleiben erhalten), sonst gilt das Thema aus der Datei.

### Auswahl in der Lobby
- **Aufklappbarer Themenbaum** mit Häkchen auf jeder Ebene. Ein Häkchen an einem Thema wählt alles darunter. Teilweise gewählte Themen zeigen einen Strich.
- Pro Knoten die Anzahl der Fragen (mit den gewählten Fragetypen), Suchfeld zum Filtern nach Thema oder Paket, Download-Pfeil pro Paket.
- Schalter **"Community-Pakete einbeziehen"** (Standard aus). Ist er an, erscheinen Community-Pakete im selben Baum mit dem Hinweis "Community · von <Name>", und gewählte Themen schließen sie ein.
- Gespeichert wird die Auswahl als **Themen und Pakete**: Ist ein ganzes Thema gewählt, sind später hinzugekommene Pakete dieses Themas automatisch dabei.
- Keine Auswahl = alle Pakete des allgemeinen Pools (wie bisher).

## 8. Tracking und Statistik

### Ereignisprotokoll [MVP]
Jedes Ereignis wird als Zeile in **SQLite** gespeichert. Alle späteren Auswertungen werden daraus berechnet. Was hier fehlt, ist für immer verloren, deshalb wird lieber zu viel gespeichert.

- **Spiel:** Spiel-ID, Raum, Einstellungen, Start, Ende, Gewinner, Teilnehmer
- **Frage gestartet bzw. beendet:** Spiel-ID, Frage-ID, Paket, Inhalts-Hash der Frage, Startspieler, Ende-Grund (vollständig oder Platzer-Limit), Dauer, genannte und nicht genannte Antwort-IDs
- **Eingabe:** Spiel-ID, Frage-ID, Benutzername, Rohtext, normalisierter Text, Ergebnis (`correct`, `duplicate`, `wrong`, `out_of_order`, `accepted_by_host`), getroffene Antwort-ID, Position in der Frage, Zeit seit Zugbeginn, Zug im Nachlauf ja/nein
- **Platzer:** Spiel-ID, Frage-ID, Benutzername, Herzen danach, ob im Nachlauf
- **Host-Annahme:** Eingabe, Frage-ID (= Vorschlag, siehe Abschnitt 7)
- **Admin-Entscheidung:** Vorschlag, Entscheidung, Admin, Zeitpunkt

Betrieb:
- Die Datenbank liegt in einem **persistenten Verzeichnis außerhalb des Containers**.
- `npm run backup` legt eine Kopie mit Datum an. Ein täglicher Cronjob auf der VM wird empfohlen.
- `npm run export` schreibt die Daten als CSV bzw. JSON.

### Auswertung [Später]
- **Pro Spieler (Lernprofil):** Fragen mit vielen Platzern und falschen Eingaben, Trefferquote pro Paket bzw. Tag, falsche Eingaben, Verlauf. Daraus eine **Schwachstellenliste** mit Quelle zum Nachlernen. Jeder sieht **nur sein eigenes Profil**.
- **Global, Schwierigkeit pro Antwort:**
  - *Nicht* über die reine Trefferquote, denn leichte Antworten werden früh genannt und sind dann für andere weg.
  - Bessere Signale: an welcher Position die Antwort im Mittel genannt wird, wie oft sie in der Auflösung übrig bleibt und bei `ordered` an welchem Schritt es platzt.
  - Der Default-Wert bleibt, bis eine Mindestzahl an Beobachtungen erreicht ist.
- **Alias-Vorschläge:** häufige falsche Eingaben und Host-Annahmen pro Frage
- Zugriff zuerst per Kommandozeile (`npm run stats`), danach eine einfache Profilseite.

## 9. Nicht-funktionale Anforderungen [MVP]

- **Client:** Browser, Desktop und Handy (responsive). Keine Installation.
- **Echtzeit:** WebSockets. Der **Server** entscheidet über Timer, Reihenfolge und Prüfung. Die Antwortliste wird nie vorab an Clients gesendet, und die Zündzeit verlässt den Server nie.
- **Server:** Node.js mit TypeScript. Räume liegen im Speicher. Ein Neustart beendet laufende Spiele, das ist akzeptiert.
- **Betrieb:** Linux-VM mit HTTPS-Domain, Reverse Proxy (Caddy oder nginx) mit TLS, Start per Docker Compose.
- **Admin-Login:** Begrenzung der Fehlversuche, Admin-Sitzung läuft nach einer Weile ab.
- **Konfiguration:** Umgebungsvariablen (`ACCESS_PASSWORD`, `PORT`, `DATA_DIR`, `CONTENT_DIR`) und eine Datei mit Standardwerten für die Host-Einstellungen.
- **Missbrauch:** Rate-Limit für Eingaben **pro Sitzung**, nicht pro IP (im VPN teilen sich viele eine IP). Begrenzung der Login-Versuche beim gemeinsamen Passwort pro Sitzung bzw. global.
- **Last:** etwa 5 gleichzeitige Räume mit je bis zu 16 Spielern auf einer kleinen VM.
- **Tests:** Die Spiellogik ist **ohne Netzwerk und mit steuerbarer Uhr testbar**. Timer, Nachlauf, Spielende und Rundenende sind mit Unit-Tests abgedeckt.

## 10. Optik [MVP: neutral]

- Neutrales, schlichtes Design, kein Branding.
- Farben, Schriften und Abstände als **CSS-Variablen** an einer Stelle.
- Texte möglichst gesammelt an einer Stelle (Vorbereitung für eine Sprachdatei).
- Spiellogik und Darstellung sind strikt getrennt.
- **Einheitliche obere Leiste** auf allen Seiten als Menü: "Lern-Party" führt zur Startseite, dazu "Spielen", "Meine Inhalte", "Admin" (nur Admins), Name und "Abmelden". [Eigene Inhalte]
- Frontend ohne Framework und ohne Build-Schritt (Entscheidung 18). Das ausführliche Design folgt später.
- [Später: Themes, Sounds, eigenes Pass-Objekt, Animationen]

## 11. Entscheidungen

1. Spiel bis zum **letzten Überlebenden**.
2. **Verdeckter Timer**, im eigenen Raum einstellbar.
3. Jede Antwort hat einen **Default-Schwierigkeitswert**. Der echte Wert wird später aus dem Protokoll berechnet.
4. Fragetypen `set` und `ordered`. `ordered` ist **bewusst hart**.
5. Inhalte sind fachneutral und als YAML erweiterbar. Fragen werden per **KI-Prompt** aus Skripten erzeugt.
6. Bis zu 16 Spieler. VM mit HTTPS-Domain, Zugriff mit **gemeinsamem Passwort**.
7. Neutrales Design, leicht änderbar.
8. Normale Umläufe sind unbegrenzt. Begrenzt sind die **Platzer pro Frage** (Standard 1) mit Nachlauf von N-1 Zügen.
9. Start einer Frage: Spieler nach dem letzten Halter.
10. Optionale Antworten. `ordered` außer der Reihe: nur Rückmeldung.
11. Auflösung läuft automatisch weiter, der Host kann pausieren.
12. Login nur mit **Benutzername** (nach dem gemeinsamen Passwort).
13. Statistik global und pro Spieler, jeder sieht nur seine eigene. Disclaimer statt weiterer Schutzmaßnahmen.
14. Host kann Eingaben mit **"Zählt doch"** annehmen. Sie werden als Vorschlag gespeichert, und **Admins** (Name mit Passwort) übernehmen sie über eine Admin-Seite in die YAML-Dateien.
15. Ausgeschiedene und spät beigetretene Spieler **schauen nur zu**.
16. **MVP zuerst**, Auswertung später aus dem Ereignisprotokoll.
17. **Inhalte pflegen:** YAML-Dateien bleiben die Inhalte, Verwaltungsdaten liegen in SQLite. Nutzer laden Community-Pakete über die Website hoch (sofort spielbar, nur der Besitzer ändert sie). Der allgemeine Pool liegt im Git-Branch `content`, der Server committet und pusht Admin-Änderungen. Ein eigenes Content-Repository ist bei der Teamgröße nicht nötig. (Abschnitt 7a)
18. **Frontend bleibt ohne Framework** (kein React o. Ä.) und ohne Build-Schritt, solange die Oberfläche aus wenigen Seiten besteht. Neu bewertet wird beim Design-Umbau.

## 11a. Noch offen

- Keine.

## 12. Umsetzungsreihenfolge

1. Projektgerüst, Content-Format, Validator, Beispielpaket, `content/PROMPT.md`
   → Damit kann die Fragenerstellung **sofort parallel** beginnen.
2. Spiellogik als reiner Zustandsautomat mit Tests
3. Server: WebSockets, Zugang, Räume, Ereignisprotokoll
4. Frontend: Login, Lobby, Spielansicht, Auflösung
5. Admin-Seite: Vorschläge prüfen und übernehmen
6. Deployment auf der VM
7. Eigene Inhalte (Abschnitt 7a), Arbeitsschritte in `PLAN.md`
