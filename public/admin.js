const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });

let status = 'open';

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

async function init() {
  const me = await api('/api/me');
  if (!me.ok || !me.data.isAdmin) {
    $('denied').classList.remove('hidden');
    return;
  }
  $('me').textContent = me.data.displayName;
  $('panel').classList.remove('hidden');
  await Promise.all([load(), loadIssues()]);
}

async function loadIssues() {
  const r = await api('/api/admin/content-issues');
  const issues = r.data.issues ?? [];
  $('issues').innerHTML = issues.length
    ? issues.map((i) => `<li>${i.level === 'error' ? '❌' : '⚠️'} ${esc(i.file)}${i.line ? ':' + i.line : ''} ${esc(i.message)}</li>`).join('')
    : '<li class="muted">Keine.</li>';
}

async function load() {
  const r = await api(`/api/admin/suggestions?status=${status}`);
  const list = r.data.suggestions ?? [];
  if (!list.length) {
    $('list').innerHTML = '<p class="muted">Keine Einträge.</p>';
    return;
  }
  $('list').innerHTML = list.map(renderItem).join('');
}

function renderItem(s) {
  const q = s.question;
  const head = `<div class="raw">„${esc(s.raw)}“ <span class="muted">${s.count}×</span> ${s.alreadyKnown ? '<span class="known">schon in den Inhalten</span>' : ''}</div>`;
  if (!q) return `<div class="sugg">${head}<p class="error">Frage ${esc(s.questionId)} gibt es nicht mehr.</p>${actions(s, null)}</div>`;
  const answers = q.answers.map((a, i) => `${q.type === 'ordered' ? i + 1 + '. ' : ''}${esc(a.label)}${a.aliases.length ? ` (${esc(a.aliases.join(', '))})` : ''}`).join(' · ');
  const who = s.events.map((e) => `${esc(e.player)} (Host ${esc(e.host)}, ${fmt(e.at)})`).join(', ');
  return `<div class="sugg" data-id="${s.id}">
    ${head}
    <div class="q"><strong>${esc(q.prompt)}</strong> <span class="muted">· ${esc(q.pack)} · ${q.type === 'ordered' ? 'Reihenfolge' : 'Menge'}</span></div>
    <div class="answers">${answers}</div>
    <div class="answers">Genannt von: ${who}</div>
    ${s.status === 'open' ? actions(s, q) : `<p class="muted">${esc(s.status)} von ${esc(s.decidedBy)} am ${s.decidedAt ? fmt(s.decidedAt) : '?'} <button data-act="reopen">Wieder öffnen</button></p>`}
  </div>`;
}

function actions(s, q) {
  if (!q) return `<div class="actions"><button data-act="reject">Ablehnen</button></div>`;
  const options = q.answers
    .map((a, i) => `<option value="${esc(a.id)}" ${a.id === s.stepAnswerId ? 'selected' : ''}>${q.type === 'ordered' ? i + 1 + '. ' : ''}${esc(a.label)}</option>`)
    .join('');
  return `<div class="actions">
    <input type="text" name="text" value="${esc(s.raw)}" title="Schreibweise, die übernommen wird">
    <span>als Alias von</span>
    <select name="answerId"><option value="">– Antwort wählen –</option>${options}</select>
    <button data-act="alias" class="primary">Alias übernehmen</button>
    ${q.type === 'set'
      ? `<span class="muted">oder</span>
    <label class="inline"><input type="checkbox" name="optional" checked> <span>optional</span></label>
    <label class="inline"><span>Schwierigkeit</span> <input type="number" name="difficulty" min="1" max="5" value="3"></label>
    <button data-act="new_answer">Als neue Antwort</button>`
      : ''}
    <button data-act="reject">Ablehnen</button>
  </div>`;
}

$('list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const item = btn.closest('.sugg');
  const id = item.dataset.id;
  const act = btn.dataset.act;
  const get = (n) => item.querySelector(`[name=${n}]`);
  const body = { action: act };
  if (get('text')) body.text = get('text').value;
  if (act === 'alias') {
    body.answerId = get('answerId').value;
    if (!body.answerId) return toast('Bitte eine Antwort auswählen.');
  }
  if (act === 'new_answer') {
    body.optional = get('optional').checked;
    body.difficulty = Number(get('difficulty').value);
  }
  btn.disabled = true;
  const r = await api(`/api/admin/suggestions/${id}`, body);
  btn.disabled = false;
  if (!r.ok) return toast(r.data.error || 'Fehler');
  toast('Gespeichert.');
  await Promise.all([load(), loadIssues()]);
});

$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-status]');
  if (!b) return;
  status = b.dataset.status;
  for (const x of $('tabs').children) x.classList.toggle('active', x === b);
  load();
});

init();
