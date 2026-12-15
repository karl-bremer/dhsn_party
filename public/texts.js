// Alle Texte der Oberfläche an einer Stelle (Vorbereitung für weitere Sprachen).
export const T = {
  appName: 'Lern-Party',
  adminLink: 'Admin',
  logout: 'Abmelden',

  loginTitle: 'Anmelden',
  accessPassword: 'Zugangspasswort',
  username: 'Benutzername',
  usernameHint: '3 bis 16 Zeichen: Buchstaben, Ziffern, _. Unter diesem Namen wird deine Lernstatistik gespeichert.',
  adminPassword: 'Admin-Passwort',
  loginButton: 'Los geht’s',
  accessHint: 'Bitte das gemeinsame Zugangspasswort eingeben.',
  next: 'Weiter',
  back: 'Zurück',

  disclaimerTitle: 'Kurzer Hinweis',
  disclaimerHtml: `
    <p>Dieses Spiel ist ein privates Lernprojekt von Studierenden und hat nichts mit eurem Arbeitgeber zu tun.</p>
    <p>Gespeichert werden:</p>
    <ul>
      <li>dein Benutzername,</li>
      <li>alle Eingaben im Spiel (auch falsche) und wann du sie gemacht hast,</li>
      <li>wann du ein Leben verloren hast und Spielergebnisse.</li>
    </ul>
    <p>Wozu: damit du später deine eigenen Schwachstellen sehen kannst und wir die Fragen verbessern können.
    Jeder sieht nur seine eigene Statistik, es gibt keine Rangliste.</p>
    <p>Es gibt keine Passwörter pro Person. Wer deinen Namen kennt, kann sich als du anmelden.
    Wenn deine Daten gelöscht werden sollen, sag einem Admin Bescheid.</p>`,
  disclaimerOk: 'Verstanden',

  menuTitle: 'Spielen',
  createRoom: 'Raum erstellen',
  or: 'oder Code eingeben',
  joinRoom: 'Beitreten',

  room: 'Raum',
  copyLink: 'Link kopieren',
  linkCopied: 'Einladungslink kopiert',
  leave: 'Verlassen',
  players: 'Spieler',
  settings: 'Einstellungen',
  start: 'Spiel starten',
  waitForHost: 'Warte, bis der Host das Spiel startet …',
  hostBadge: 'Host',
  offline: 'getrennt',
  spectatorBadge: 'schaut zu',

  g_content: 'Was wird gefragt?',
  g_rules: 'Spielregeln',
  g_times: 'Zeiten',
  s_defaultFuse: 'Standard-Zündzeiten verwenden',
  s_defaultFuseValues: (min, max, turn) => `(${min} bis ${max} s, mindestens ${turn} s pro Zug)`,
  s_packs: 'Themenpakete',
  s_packsAll: 'Alle Pakete',
  s_types: 'Fragetypen',
  s_type_set: 'Mengen (Reihenfolge egal)',
  s_type_ordered: 'Reihenfolge',
  s_hearts: 'Leben',
  s_fuseMin: 'Zündzeit mindestens (s)',
  s_fuseMax: 'Zündzeit höchstens (s)',
  s_minTurn: 'Mindestzeit pro Zug (s)',
  s_explosions: 'Platzer pro Frage',
  s_explosionsHint: 'Nach dem letzten Platzer kommt jeder andere noch einmal dran, dann folgt die nächste Frage. 0 = unbegrenzt.',
  s_reveal: 'Auflösung anzeigen (s)',
  s_explosionsWarning: 'Achtung: Mit mehr als 1 Platzer pro Frage (oder unbegrenzt) kann eine Frage sehr lange dauern oder nie enden, wenn niemand die letzten Antworten weiß.',
  questionsAvailable: (n) => `${n} Fragen verfügbar`,
  needPlayers: 'Mindestens 2 Spieler nötig.',

  typeSet: 'Menge',
  typeOrdered: 'Reihenfolge',
  question: (n) => `Frage ${n}`,
  progressSet: (named, total) => `${named} / ${total} genannt`,
  progressOrdered: (named, total) => `Schritt ${named + 1} von ${total}`,
  yourTurn: 'Du bist dran!',
  turnOf: (name) => `${name} ist dran`,
  submit: 'Senden',
  answerPlaceholderTurn: 'Deine Antwort …',
  answerPlaceholderWait: 'Schon mal vortippen …',
  spectating: 'Du schaust zu.',
  eliminatedSpectating: 'Du bist ausgeschieden und schaust zu.',
  lateJoin: 'Das Spiel läuft schon. Du schaust zu und spielst in der nächsten Partie mit.',
  tail: (n) => `Nachlauf: noch ${n} ${n === 1 ? 'Spieler' : 'Spieler'}, dann nächste Frage`,
  explosionsCount: (n, max) => (max > 0 ? `Platzer ${n} / ${max}` : `Platzer: ${n}`),

  result_correct: 'Richtig',
  result_duplicate: 'Schon genannt',
  result_wrong: 'Nicht in der Liste',
  result_out_of_order: 'Richtig, aber nicht der nächste Schritt',
  result_accepted_by_host: 'Vom Host angenommen',
  exploded: (name) => `💥 Bei ${name} geplatzt!`,
  eliminated: (name) => `${name} ist ausgeschieden`,

  acceptButton: (raw) => `Zählt doch: „${raw}“`,
  pauseAfterRound: 'Pause nach dieser Runde',
  paused: 'Pause',
  resume: 'Weiter',

  revealTitle: 'Auflösung',
  reason_complete: 'Alle Antworten genannt',
  reason_explosions: 'Runde vorbei',
  reason_game_end: 'Spiel vorbei',
  optional: 'optional',
  extraAnswer: 'vom Host angenommen',
  notNamed: 'nicht genannt',
  source: 'Quelle',

  winner: (name) => `🏆 ${name} gewinnt!`,
  noWinner: 'Spiel beendet',
  again: 'Nochmal',
  toMenu: 'Zum Menü',
  waitForHostAgain: 'Der Host kann eine neue Runde starten.',

  reconnecting: 'Verbindung verloren, verbinde neu …',
  replaced: 'Du hast dich in einem anderen Fenster oder Gerät angemeldet. Dieses Fenster ist jetzt inaktiv.',
  reload: 'Neu laden',
};

// Symbole (ohne Codeänderung austauschbar)
export const ICONS = {
  holder: '💣',
  heart: '❤️',
  heartLost: '🤍',
  out: '💀',
};
