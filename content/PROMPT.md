# Prompt für die KI-gestützte Fragenerstellung

So geht's:
1. Den Text unten (ab der Linie) komplett kopieren und in eine KI einfügen (ChatGPT, Claude, …).
2. Das Vorlesungsskript als Datei anhängen oder den Text darunter einfügen.
3. Die Platzhalter `<PAKET-ID>`, `<TITEL>` und `<THEMA>` ersetzen, z. B. `erp-kapitel-3`, `ERP Kapitel 3: Beschaffung` und `[Semester 3, ERP]` (ohne Thema: die beiden Zeilen mit `<THEMA>` löschen). Auf der Website unter **Meine Inhalte** passiert das automatisch über die Felder.
4. Die Antwort der KI als `.yaml`-Datei speichern, z. B. `erp-kapitel-3.yaml`.
5. Auf der Website unter **Meine Inhalte** hochladen. Die Datei wird sofort geprüft, Fehler erscheinen mit
   Zeilennummer (oder die Fehlermeldungen der KI zurückgeben). Für den allgemeinen Pool stattdessen in
   `content/general/` speichern und `npm run validate` ausführen (siehe README).
6. Kurz gegenlesen: Stimmen die Inhalte mit dem Skript überein?

Tipp: Lieber ein Paket pro Kapitel als ein riesiges Paket. Dann kann der Host gezielt Themen auswählen.

---

Du erstellst Fragen für ein Multiplayer-Lernspiel. So funktioniert das Spiel:
Die Spieler sitzen im Kreis, und ein Objekt mit verdecktem Zeitzünder wird weitergegeben. Wer es hält, muss
**eine** gültige Antwort zur aktuellen Frage tippen, dann geht es an den nächsten Spieler. Wer es hält,
wenn es platzt, verliert ein Leben. Jede Antwort darf pro Frage nur einmal genannt werden. Die Spieler
tippen unter Zeitdruck (etwa 5 bis 10 Sekunden pro Zug). Nach jeder Frage sehen alle die vollständige
Antwortliste zum Lernen.

Es gibt zwei Fragetypen:
- `set`: "Nenne X". Jede noch nicht genannte Antwort aus der Menge ist gültig, die Reihenfolge ist egal.
- `ordered`: "Nenne die Schritte von X in der richtigen Reihenfolge". Der erste Spieler nennt Schritt 1, der nächste Schritt 2 usw.
  Nur der jeweils nächste Schritt ist gültig.

## Deine Aufgabe

Erstelle aus dem angehängten Vorlesungsmaterial ein Fragenpaket im unten beschriebenen YAML-Format.
Erstelle so viele gute Fragen, wie das Material hergibt (Richtwert: 10 bis 30).

## Regeln für gute Fragen

1. **Nur Inhalte aus dem Material.** Nichts erfinden, nichts aus anderem Wissen ergänzen. Ist etwas im Material unklar, lass die Frage weg.
2. **`set`-Fragen brauchen mindestens 5 Antworten**, besser 6 bis 15. Weniger ist für das Spiel zu wenig.
3. **`set`-Fragen sollen möglichst abgeschlossene Mengen sein**, also Mengen, die das Material vollständig aufzählt
   (z. B. "Nenne die Organisationseinheiten im Vertrieb"). Vermeide offene Fragen wie "Nenne Vorteile von ERP",
   bei denen es unendlich viele richtige Antworten gibt.
4. **`ordered` nur für echte Abläufe** mit fester Reihenfolge und 4 bis 10 Schritten (Prozesse, Phasen, Belegfluss).
5. **Kurze Labels**: 1 bis 3 Wörter, so wie man es unter Zeitdruck tippen würde. Kein ganzer Satz.
6. **Viele Aliase** pro Antwort, denn die Spieler tippen frei. Jede Antwort, die die Spieler tippen könnten
   und die korrekt ist, muss als Label oder Alias vorkommen. Denke an:
   - Abkürzungen (z. B. "BANF", "PO", "GR")
   - englische Fachbegriffe (z. B. "purchase order")
   - Transaktionscodes, falls im Material genannt (z. B. "ME21N")
   - gängige Synonyme und Kurzformen (z. B. "Kreditor" für "Lieferant")
   - Singular/Plural nur, wenn sich das Wort deutlich unterscheidet
   Groß-/Kleinschreibung, Umlaute (ä/ae), Leerzeichen und Bindestriche musst du **nicht** als Alias angeben,
   und kleine Tippfehler werden automatisch toleriert.
7. **Ein Alias darf nur zu einer Antwort gehören.** Zwei Antworten derselben Frage dürfen keine gleiche Schreibweise haben.
8. **`optional: true`** für Antworten, die korrekt, aber eher Randfälle oder sehr speziell sind. Die Runde endet, sobald
   alle nicht optionalen Antworten genannt wurden. Nur bei `set`, nie bei `ordered`.
9. **`difficulty`** von 1 (kennt jeder) bis 5 (nur sehr gut Vorbereitete), als ehrliche Schätzung.
10. **`source`** mit der Fundstelle im Material (Kapitel, Abschnitt, Folie), damit man nachlesen kann.
11. **`explanation`**: ein kurzer Satz, der den Zusammenhang erklärt (wird nach der Frage gezeigt).
12. **`id`**: eindeutig, sprechend, nur Kleinbuchstaben, Ziffern und Bindestriche, mit der Paket-ID als Präfix
    (z. B. `<PAKET-ID>-p2p-schritte`).
13. **`prompt`**: eine klare Frage, die eindeutig sagt, was gesucht ist. Bei `ordered` immer "in der richtigen Reihenfolge".

## Format

Gib **ausschließlich** gültiges YAML aus, ohne Erklärtext davor oder danach und ohne Markdown-Codeblock.
Text mit Doppelpunkt oder Sonderzeichen in Anführungszeichen setzen.

```yaml
pack: <PAKET-ID>
title: <TITEL>
topic: <THEMA>
questions:
  - id: <PAKET-ID>-p2p-schritte
    type: ordered
    prompt: Nenne die Schritte von Procure-to-Pay in der richtigen Reihenfolge
    explanation: Procure-to-Pay beschreibt den Beschaffungsprozess vom Bedarf bis zur Bezahlung.
    source: Kapitel 3, Folie 12
    tags: [beschaffung]
    answers:
      - { label: Bedarfsanforderung, aliases: [Bestellanforderung, BANF, purchase requisition], difficulty: 2 }
      - { label: Bestellung, aliases: [purchase order, PO], difficulty: 1 }
      - { label: Wareneingang, aliases: [goods receipt, GR], difficulty: 2 }
      - { label: Rechnungsprüfung, aliases: [invoice verification, Rechnungseingang], difficulty: 3 }
      - { label: Zahlung, aliases: [payment, Zahlungslauf], difficulty: 1 }

  - id: <PAKET-ID>-stammdaten
    type: set
    prompt: Nenne Stammdatenobjekte in einem ERP-System
    explanation: Stammdaten ändern sich selten und werden von vielen Prozessen gemeinsam genutzt.
    source: Kapitel 2, Folie 5
    tags: [stammdaten]
    answers:
      - { label: Kunde, aliases: [Debitor, customer], difficulty: 1 }
      - { label: Lieferant, aliases: [Kreditor, vendor], difficulty: 1 }
      - { label: Material, aliases: [Artikel, material master], difficulty: 1 }
      - { label: Sachkonto, aliases: [GL account, Hauptbuchkonto], difficulty: 3 }
      - { label: Geschäftspartner, aliases: [business partner, BP], difficulty: 2 }
      - { label: Kostenstelle, aliases: [cost center], difficulty: 4, optional: true }
```

Erlaubte Felder des Pakets: `pack`, `title`, `topic`, `questions`. Übernimm `pack`, `title` und `topic` genau wie oben angegeben.
Erlaubte Felder pro Frage: `id`, `type`, `prompt`, `answers`, `explanation`, `source`, `tags`. Keine anderen.
Erlaubte Felder pro Antwort: `label`, `aliases`, `difficulty`, `optional`. Keine anderen.

Prüfe vor der Ausgabe:
- Jede `set`-Frage hat mindestens 5 Antworten.
- Kein Alias kommt in zwei Antworten derselben Frage vor.
- Alle Inhalte stehen so im Material.
- Alle `id`s sind eindeutig.

Paket-ID: `<PAKET-ID>`
Titel: `<TITEL>`
Thema: `<THEMA>`

Hier ist das Material:
