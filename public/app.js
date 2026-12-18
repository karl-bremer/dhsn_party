import { ICONS, T } from './texts.js';
import { onLogout, setNav } from './nav.js';
import { allPacks, applyFilter, applyIndeterminate, buildTree, compress, renderTree, selectedSet } from './topictree.js';

// ------------------------------------------------------------------ Hilfen
const $ = (id) => document.getElementById(id);
const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SCREENS = ['login', 'disclaimer', 'menu', 'lobby', 'game', 'message'];
function screen(name) {
  for (const s of SCREENS) show(`screen-${s}`, s === name);
}
for (const el of document.querySelectorAll('[data-t]')) {
  const v = T[el.dataset.t];
  if (typeof v === 'string') el.textContent = v;
}
$('disclaimer-text').innerHTML = T.disclaimerHtml;

let toastTimer;
function toast(text, ms = 2500) {
  const el = $('toast');
  el.textContent = text;
  show(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show(el, false), ms);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// Raumcode aus Einladungslink /r/ABCD
const inviteMatch = location.pathname.match(/^\/r\/([A-Za-z]{4})\/?$/);
let pendingJoin = inviteMatch ? inviteMatch[1].toUpperCase() : null;

// ------------------------------------------------------------------ Zustand
let me = null; // { name, displayName, isAdmin }
let state = null; // letzter Raumzustand vom Server
let packs = [];
let ws = null;
let wsRetry = 0;
let replaced = false;
let lastHolder = null;
let lastQuestionKey = null;
const typingByPlayer = {};

// ------------------------------------------------------------------ Anmeldung
async function init() {
  const r = await api('/api/me');
  if (!r.ok) return showLogin();
  me = r.data;
  afterLogin(r.data.needsDisclaimer);
}

// Zugangspasswort aus Schritt 1, nur im Speicher bis zur Anmeldung
let accessPassword = '';

function showLogin() {
  screen('login');
  setNav(null);
  loginStep(1);
}

function loginStep(n) {
  show('access-form', n === 1);
  show('login-form', n === 2);
  $('access-error').textContent = '';
  $('login-error').textContent = '';
  if (n === 1) {
    $('login-access').focus();
  } else {
    const saved = localStorage.getItem('lp:name');
    if (saved && !$('login-name').value) $('login-name').value = saved;
    show('login-admin-row', false);
    $('login-admin').value = '';
    $('login-name').focus();
    $('login-name').select();
  }
}

$('access-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('login-access').value;
  const r = await api('/api/check-access', { accessPassword: pw });
  if (!r.ok) {
    $('access-error').textContent = r.data.error || 'Zugangspasswort falsch.';
    $('login-access').select();
    return;
  }
  accessPassword = pw;
  $('login-access').value = '';
  loginStep(2);
});

$('login-back').addEventListener('click', () => loginStep(1));

// Neuer Name -> Admin-Feld wieder ausblenden, bis der Server es verlangt
$('login-name').addEventListener('input', () => {
  if (!$('login-admin-row').classList.contains('hidden')) {
    show('login-admin-row', false);
    $('login-admin').value = '';
    $('login-error').textContent = '';
  }
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  const body = {
    accessPassword,
    name: $('login-name').value.trim(),
    adminPassword: $('login-admin').value || undefined,
  };
  const r = await api('/api/login', body);
  if (!r.ok) {
    if (r.data.needAdminPassword) {
      const firstAsk = $('login-admin-row').classList.contains('hidden');
      show('login-admin-row');
      $('login-admin').focus();
      // Beim ersten Mal kein roter Fehler, nur das Feld zeigen
      $('login-error').textContent = firstAsk ? '' : r.data.error;
      return;
    }
    $('login-error').textContent = r.data.error || 'Anmeldung fehlgeschlagen.';
    // Zugangspasswort inzwischen geändert o. Ä.
    if (r.status === 401 || r.status === 429) setTimeout(() => loginStep(1), 1500);
    return;
  }
  accessPassword = '';
  localStorage.setItem('lp:name', body.name);
  $('login-admin').value = '';
  me = r.data;
  afterLogin(r.data.needsDisclaimer);
});

function afterLogin(needsDisclaimer) {
  setNav(me, 'play');
  loadPacks().then(() => state && render());
  if (needsDisclaimer) return screen('disclaimer');
  connect();
}

$('disclaimer-ok').addEventListener('click', async () => {
  await api('/api/disclaimer', {});
  connect();
});

onLogout(() => {
  if (ws) {
    replaced = true;
    ws.close();
  }
});

// ------------------------------------------------------------------ WebSocket
function connect() {
  if (ws && ws.readyState <= 1) return;
  replaced = false;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    wsRetry = 0;
    show('conn-banner', false);
  };
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data));
  ws.onclose = (ev) => {
    if (replaced || ev.code === 4000) return;
    if (ev.code === 1006 && wsRetry > 2) {
      // evtl. Sitzung abgelaufen
      api('/api/me').then((r) => {
        if (!r.ok) location.href = '/';
      });
    }
    show('conn-banner');
    setTimeout(connect, Math.min(5000, 500 * 2 ** wsRetry++));
  };
}

function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

setInterval(() => send({ t: 'ping' }), 25_000);

function onMessage(m) {
  switch (m.t) {
    case 'hello':
      return;
    case 'menu':
      state = null;
      if (pendingJoin) {
        send({ t: 'join', code: pendingJoin });
        pendingJoin = null;
        return;
      }
      history.replaceState(null, '', '/');
      screen('menu');
      $('menu-error').textContent = m.notice ?? '';
      return;
    case 'room':
      if (pendingJoin && pendingJoin !== m.code) {
        // per Einladungslink in einen anderen Raum
        const code = pendingJoin;
        pendingJoin = null;
        send({ t: 'join', code });
      } else pendingJoin = null;
      if (state?.code !== m.code) {
        customFuse = null;
        treeExpanded = null;
        treeSearch = '';
      }
      state = m;
      if (location.pathname !== `/r/${m.code}`) history.replaceState(null, '', `/r/${m.code}`);
      return render();
    case 'input':
      return onInput(m);
    case 'explode':
      return onExplode(m);
    case 'typing':
      typingByPlayer[m.player] = m.text;
      return renderTyping();
    case 'error':
      if (m.code === 'no_room' || m.code === 'full') {
        history.replaceState(null, '', '/');
        screen('menu');
        $('menu-error').textContent = m.message;
        return;
      }
      if (state?.phase === 'lobby') $('lobby-error').textContent = m.message;
      else toast(m.message);
      return;
    case 'replaced':
      replaced = true;
      screen('message');
      $('message-text').textContent = T.replaced;
      return;
    default:
      return;
  }
}

// ------------------------------------------------------------------ Menü
$('create-room').addEventListener('click', () => {
  $('menu-error').textContent = '';
  send({ t: 'create' });
});
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  $('menu-error').textContent = '';
  send({ t: 'join', code: $('join-code').value.trim().toUpperCase() });
});
$('lobby-leave').addEventListener('click', () => {
  if (!isHost()) return send({ t: 'leave' });
  if (confirm(T.closeRoomConfirm)) send({ t: 'close' });
});
$('ended-leave').addEventListener('click', () => send({ t: 'leave' }));
$('copy-link').addEventListener('click', async () => {
  const link = `${location.origin}/r/${state.code}`;
  try {
    await navigator.clipboard.writeText(link);
    toast(T.linkCopied);
  } catch {
    prompt(T.copyLink, link);
  }
});
$('message-reload').addEventListener('click', () => location.reload());

// ------------------------------------------------------------------ Render
const name = (n) => state?.names?.[n] ?? n;
const isHost = () => state && me && state.host === me.name;

function render() {
  if (!state) return;
  if (state.phase === 'lobby') {
    screen('lobby');
    renderLobby();
  } else {
    screen('game');
    renderGame();
  }
}

// ---------------- Lobby
function renderLobby() {
  $('lobby-code').textContent = state.code;
  $('lobby-count').textContent = `(${state.members.length}/16)`;
  $('lobby-members').innerHTML = state.members
    .map(
      (m) =>
        `<li class="${m.connected ? '' : 'offline'}">${esc(m.displayName)}${m.name === state.host ? `<span class="tag">${T.hostBadge}</span>` : ''}${m.connected ? '' : `<span class="tag">${T.offline}</span>`}</li>`,
    )
    .join('');
  renderSettings();
  const connected = state.members.filter((m) => m.connected).length;
  const host = isHost();
  show('start-game', host);
  show('wait-host', !host);
  $('lobby-leave').textContent = host ? T.closeRoom : T.leave;
  $('start-game').disabled = connected < 2 || state.availableQuestions === 0;
  $('lobby-info').textContent = `${T.questionsAvailable(state.availableQuestions)}${connected < 2 ? ' · ' + T.needPlayers : ''}`;
}

// Einstellungen, nach Wichtigkeit gruppiert. Zeiten in Sekunden anzeigen, intern Millisekunden.
const RULE_FIELDS = [
  ['startHearts', 's_hearts', 1],
  ['explosionsPerQuestion', 's_explosions', 1],
];
const FUSE_FIELDS = [
  ['fuseMinMs', 's_fuseMin', 1000],
  ['fuseMaxMs', 's_fuseMax', 1000],
  ['minTurnMs', 's_minTurn', 1000],
];
const OTHER_TIME_FIELDS = [['revealMs', 's_reveal', 1000]];
const ALL_NUMBER_FIELDS = [...RULE_FIELDS, ...FUSE_FIELDS, ...OTHER_TIME_FIELDS];

/** true, solange der Host die Zündzeiten bewusst selbst einstellt (Checkbox aus). */
let customFuse = null;
/** Aufgeklappte Themen (null = Standard: oberste Ebene offen) und Suchtext im Themenbaum. */
let treeExpanded = null;
let treeSearch = '';

function currentTree(s) {
  return buildTree(packs, { includeCommunity: s.includeCommunity, noTopicLabel: T.s_noTopic });
}
const fuseIsDefault = (s, d) => FUSE_FIELDS.every(([f]) => s[f] === d[f]);
const sec = (ms) => Math.round(ms / 1000);

function numberField([field, label, factor], s, disabled, extra = '') {
  return `<label><span>${T[label]}</span><input type="number" name="${field}" min="0" step="1" value="${Math.round(s[field] / factor)}" ${disabled ? 'disabled' : ''}>${extra}</label>`;
}

let settingsKey = '';
function renderSettings() {
  const s = state.settings;
  const d = state.defaults;
  const host = isHost();
  const custom = customFuse ?? !fuseIsDefault(s, d);
  const key = JSON.stringify({ s, host, custom, packs });
  show('settings-warning', false);
  if (key === settingsKey) return;
  settingsKey = key;
  const dis = !host;
  const attr = (on) => (on ? 'disabled' : '');
  const tree = currentTree(s);
  if (!treeExpanded) treeExpanded = new Set(tree.children.map((n) => n.key));
  const hasCommunity = packs.some((p) => p.pool === 'custom');

  // 1. Inhalte
  let html = `<div class="sgroup"><h3>${T.g_content}</h3>
    <div class="tree-tools">
      <input type="search" id="tree-search" placeholder="${esc(T.s_search)}" value="${esc(treeSearch)}" autocomplete="off">
      <label class="check"><input type="checkbox" name="includeCommunity" ${s.includeCommunity ? 'checked' : ''} ${attr(dis)}> ${T.s_includeCommunity}</label>
    </div>
    ${s.includeCommunity && !hasCommunity ? `<small class="muted">${T.s_noCustom}</small>` : ''}
    <small class="muted">${!s.topics.length && !s.packs.length ? T.s_allGeneralHint : ''}</small>
    <div id="tree-box">${renderTree(tree, { sel: selectedSet(s, tree), expanded: treeExpanded, disabled: dis, types: s.types, esc, T })}</div>
    <p id="tree-empty" class="muted hidden">${T.s_noMatch}</p>
    <div class="sgrid">
    <div class="checklist"><div class="sublabel">${T.s_types}</div>
      <label><input type="checkbox" name="type" value="set" ${s.types.includes('set') ? 'checked' : ''} ${attr(dis)}> ${T.s_type_set}</label>
      <label><input type="checkbox" name="type" value="ordered" ${s.types.includes('ordered') ? 'checked' : ''} ${attr(dis)}> ${T.s_type_ordered}</label>
    </div>
  </div></div>`;

  // 2. Spielregeln
  const warn = s.explosionsPerQuestion !== 1 ? `<small class="warning">${T.s_explosionsWarning}</small>` : `<small>${T.s_explosionsHint}</small>`;
  html += `<div class="sgroup"><h3>${T.g_rules}</h3><div class="sgrid">
    ${numberField(RULE_FIELDS[0], s, dis)}
    ${numberField(RULE_FIELDS[1], s, dis, warn)}
  </div></div>`;

  // 3. Zeiten
  html += `<div class="sgroup"><h3>${T.g_times}</h3>
    <label class="check"><input type="checkbox" name="defaultFuse" ${custom ? '' : 'checked'} ${attr(dis)}>
      ${T.s_defaultFuse} <span class="muted">${T.s_defaultFuseValues(sec(d.fuseMinMs), sec(d.fuseMaxMs), sec(d.minTurnMs))}</span></label>
    <div class="sgrid ${custom ? '' : 'dimmed'}">${FUSE_FIELDS.map((f) => numberField(f, s, dis || !custom)).join('')}</div>
    <div class="sgrid">${OTHER_TIME_FIELDS.map((f) => numberField(f, s, dis)).join('')}</div>
  </div>`;

  $('settings-form').innerHTML = html;
  applyIndeterminate($('tree-box'));
  if (treeSearch) $('tree-empty').classList.toggle('hidden', applyFilter($('tree-box'), treeSearch));
}

// Themenbaum: Auf- und Zuklappen und Suche ändern nur die Anzeige, nicht die Einstellungen.
$('settings-form').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-toggle]');
  if (!btn) return;
  const li = btn.closest('.tnode');
  const open = !li.classList.contains('open');
  li.classList.toggle('open', open);
  btn.textContent = open ? '▾' : '▸';
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', open ? T.s_collapse : T.s_expand);
  if (open) treeExpanded.add(btn.dataset.toggle);
  else treeExpanded.delete(btn.dataset.toggle);
});
$('settings-form').addEventListener('input', (e) => {
  if (e.target.id !== 'tree-search') return;
  treeSearch = e.target.value;
  $('tree-empty').classList.toggle('hidden', applyFilter($('tree-box'), treeSearch));
});

$('settings-form').addEventListener('change', (e) => {
  if (!isHost()) return;
  const f = $('settings-form');
  const target = e.target;
  if (target.id === 'tree-search') return;
  const s = { ...state.settings };

  if (target.name === 'defaultFuse') {
    if (!target.checked) {
      // Nur freischalten, Werte bleiben, bis der Host sie ändert
      customFuse = true;
      settingsKey = '';
      return renderSettings();
    }
    customFuse = false;
    for (const [field] of FUSE_FIELDS) s[field] = state.defaults[field];
    return send({ t: 'settings', settings: s });
  }

  if (target.name === 'explosionsPerQuestion' && Number(target.value) !== 1 && !confirm(T.s_explosionsWarning)) {
    target.value = state.settings.explosionsPerQuestion;
    return;
  }
  for (const [field, , factor] of ALL_NUMBER_FIELDS) {
    const el = f.elements[field];
    if (el.disabled) continue;
    const v = Number(el.value);
    if (Number.isFinite(v)) s[field] = v * factor;
  }
  // Themenbaum: gewählte Pakete ändern, dann wieder zu ganzen Themen verdichten.
  if (target.dataset.topic !== undefined || target.dataset.pack !== undefined) {
    const tree = currentTree(s);
    const sel = selectedSet(s, tree);
    const node = target.dataset.topic !== undefined ? findNode(tree, target.dataset.topic) : null;
    const ids = node ? allPacks(node).map((p) => p.id) : [target.dataset.pack];
    for (const id of ids) target.checked ? sel.add(id) : sel.delete(id);
    if (!sel.size) {
      toast(T.s_needOne);
      settingsKey = '';
      return renderSettings();
    }
    Object.assign(s, compress(tree, sel));
  }
  if (target.name === 'includeCommunity') s.includeCommunity = target.checked;
  s.types = [...f.querySelectorAll('input[name=type]:checked')].map((x) => x.value);
  if (!s.types.length) s.types = state.settings.types;
  send({ t: 'settings', settings: s });
});

function findNode(node, key) {
  if (node.key === key) return node;
  for (const c of node.children) {
    const hit = findNode(c, key);
    if (hit) return hit;
  }
  return null;
}

$('start-game').addEventListener('click', () => {
  $('lobby-error').textContent = '';
  send({ t: 'start' });
});

async function loadPacks() {
  const r = await api('/api/packs');
  if (r.ok) packs = r.data.packs;
}

// ---------------- Spiel
function renderGame() {
  const g = state.game;
  const q = g.question;
  const host = isHost();
  const myPlayer = g.players.find((p) => p.name === me.name);
  const myTurn = g.holder === me.name;
  const inQuestion = g.phase === 'question';

  // neue Frage -> Eingaben zurücksetzen
  const qKey = `${g.number}`;
  if (qKey !== lastQuestionKey) {
    lastQuestionKey = qKey;
    for (const k of Object.keys(typingByPlayer)) delete typingByPlayer[k];
    $('feedback').textContent = '';
    if (inQuestion) $('answer').value = '';
  }

  // Frage
  if (q) {
    $('q-meta').textContent = `${T.question(g.number)} · ${q.type === 'ordered' ? T.typeOrdered : T.typeSet}`;
    $('q-prompt').textContent = q.prompt;
    $('q-progress').textContent = q.type === 'ordered' ? T.progressOrdered(Math.min(q.named.length, q.total - 1), q.total) : T.progressSet(q.requiredNamed, q.requiredTotal);
    $('q-named').className = `named ${q.type}`;
    $('q-named').innerHTML = inQuestion ? q.named.map((n) => `<li>${esc(n.label)}<small>${esc(name(n.by))}</small></li>`).join('') : '';
  }
  const statusParts = [];
  if (inQuestion && g.tailPending) statusParts.push(T.tail(g.tailPending.length));
  if (inQuestion && g.explosions > 0) statusParts.push(T.explosionsCount(g.explosions, g.explosionsLimit));
  $('q-status').textContent = statusParts.join(' · ');

  renderCircle(g);

  // Zug
  show('turn-card', inQuestion);
  const canPlay = myPlayer && myPlayer.alive;
  show('answer-form', !!canPlay);
  show('spectator-info', !canPlay);
  $('spectator-info').textContent = !myPlayer ? T.lateJoin : myPlayer.alive ? '' : T.eliminatedSpectating;
  $('turn-info').textContent = g.holder ? (myTurn ? T.yourTurn : T.turnOf(name(g.holder))) : '';
  $('turn-info').classList.toggle('mine', myTurn);
  $('answer').placeholder = myTurn ? T.answerPlaceholderTurn : T.answerPlaceholderWait;
  if (myTurn && lastHolder !== me.name) {
    // Zug beginnt: vorgetippten Text für alle sichtbar machen
    $('answer').focus();
    if ($('answer').value) send({ t: 'typing', text: $('answer').value });
  }
  lastHolder = g.holder;

  // Host
  show('host-controls', host && g.phase !== 'ended');
  const rej = g.rejected;
  show('accept-btn', !!(host && rej && inQuestion));
  if (rej) $('accept-btn').textContent = T.acceptButton(rej.raw);
  $('pause-toggle').checked = g.pauseRequested;

  // Auflösung
  const showReveal = !!g.reveal && g.phase !== 'question';
  show('reveal', showReveal);
  if (showReveal) renderReveal(g);
  show('paused-box', g.phase === 'paused');
  show('resume-btn', g.phase === 'paused' && host);
  show('reveal-bar', g.phase === 'reveal');

  // Ende
  show('ended', g.phase === 'ended');
  if (g.phase === 'ended') {
    $('winner').textContent = g.winner ? T.winner(name(g.winner)) : T.noWinner;
    show('again-btn', host);
    show('ended-wait', !host);
  }
}

function renderCircle(g) {
  const el = $('circle');
  const n = g.players.length;
  let html = '';
  let holderPos = null;
  g.players.forEach((p, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    const x = 50 + 40 * Math.cos(angle);
    const y = 50 + 36 * Math.sin(angle);
    const holder = p.name === g.holder;
    if (holder) holderPos = { x: 50 + 20 * Math.cos(angle), y: 50 + 16 * Math.sin(angle) };
    const member = state.members.find((m) => m.name === p.name);
    const cls = ['seat', holder && 'holder', !p.alive && 'out', p.name === me.name && 'you', member && !member.connected && 'offline'].filter(Boolean).join(' ');
    const hearts = p.alive ? ICONS.heart.repeat(p.hearts) : ICONS.out;
    html += `<div class="${cls}" data-player="${esc(p.name)}" style="left:${x}%;top:${y}%">
      <div class="name">${esc(name(p.name))}</div>
      <div class="hearts">${hearts}</div>
      <div class="typing"></div>
    </div>`;
  });
  const obj = holderPos && g.phase === 'question' ? `<div class="center-object pulse" style="left:${holderPos.x}%;top:${holderPos.y}%">${ICONS.holder}</div>` : '';
  el.innerHTML = html + obj;
  renderTyping();
}

function renderTyping() {
  if (!state?.game) return;
  for (const seat of document.querySelectorAll('.seat')) {
    const p = seat.dataset.player;
    seat.querySelector('.typing').textContent = p === state.game.holder ? typingByPlayer[p] ?? '' : '';
  }
}

function renderReveal(g) {
  const r = g.reveal;
  $('reveal-title').textContent = T.revealTitle;
  $('reveal-reason').textContent = T[`reason_${r.reason}`] ?? '';
  const ordered = g.question?.type === 'ordered';
  $('reveal-answers').innerHTML = r.answers
    .map((a, i) => {
      const named = a.by !== undefined && a.by !== null;
      const cls = [named ? 'named' : 'missing', a.optional && 'optional'].filter(Boolean).join(' ');
      const meta = [named ? name(a.by) : T.notNamed, a.optional && !a.extra && T.optional, a.extra && T.extraAnswer, a.aliases.length && a.aliases.join(', ')].filter(Boolean).join(' · ');
      return `<li class="${cls}"><div class="label">${ordered ? `${i + 1}. ` : ''}${esc(a.label)}</div><div class="meta">${esc(meta)}</div></li>`;
    })
    .join('');
  $('reveal-explanation').textContent = r.explanation ?? '';
  $('reveal-source').textContent = r.source ? `${T.source}: ${r.source}` : '';
  if (g.phase === 'reveal') {
    const bar = $('reveal-bar').firstElementChild;
    bar.style.transition = 'none';
    bar.style.width = '0';
    requestAnimationFrame(() => {
      bar.style.transition = `width ${state.settings.revealMs}ms linear`;
      bar.style.width = '100%';
    });
  }
}

// ---------------- Ereignisse
function onInput(m) {
  const mine = m.player === me.name;
  const ok = m.result === 'correct' || m.result === 'accepted_by_host';
  if (mine) {
    const fb = $('feedback');
    fb.textContent = `${T[`result_${m.result}`]}: „${m.raw}“`;
    fb.className = `feedback ${ok ? 'ok' : m.result === 'out_of_order' || m.result === 'duplicate' ? 'warn' : 'bad'}`;
    if (ok) $('answer').value = '';
    else $('answer').select();
  } else {
    typingByPlayer[m.player] = ok ? '' : `${m.raw} ✗`;
    renderTyping();
  }
}

function onExplode(m) {
  toast(m.eliminated ? `${T.exploded(name(m.player))} ${T.eliminated(name(m.player))}` : T.exploded(name(m.player)));
  if (navigator.vibrate && m.player === me.name) navigator.vibrate(300);
  requestAnimationFrame(() => {
    const seat = document.querySelector(`.seat[data-player="${CSS.escape(m.player)}"]`);
    seat?.classList.add('boom');
  });
}

// ---------------- Eingabe
$('answer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('answer').value.trim();
  if (!text || !state?.game || state.game.holder !== me.name) return;
  send({ t: 'submit', text });
});

let typingTimer = null;
$('answer').addEventListener('input', () => {
  if (!state?.game || state.game.holder !== me.name) return;
  if (typingTimer) return;
  typingTimer = setTimeout(() => {
    typingTimer = null;
    send({ t: 'typing', text: $('answer').value });
  }, 120);
});

$('accept-btn').addEventListener('click', () => send({ t: 'accept' }));
$('pause-toggle').addEventListener('change', (e) => send({ t: 'pause', on: e.target.checked }));
$('resume-btn').addEventListener('click', () => send({ t: 'resume' }));
$('again-btn').addEventListener('click', () => send({ t: 'again' }));

// ------------------------------------------------------------------ Start
init();
// Pakete nachladen, falls sich Inhalte geändert haben (z. B. nach Admin-Übernahme)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && me) loadPacks().then(() => state?.phase === 'lobby' && render());
});
