import { setNav } from './nav.js';
import { T } from './texts.js';
import { api, esc, fmt, makeToast, mountSuggestions } from './suggestions.js';

const $ = (id) => document.getElementById(id);
const toast = makeToast($('toast'));
const MAX_BYTES = 200 * 1024;

for (const el of document.querySelectorAll('[data-t]')) {
  const v = T[el.dataset.t];
  if (typeof v === 'string') el.textContent = v;
}
for (const el of document.querySelectorAll('[data-html]')) el.innerHTML = T[el.dataset.html];

let sugg;

async function init() {
  const me = await api('/api/me');
  setNav(me.ok ? me.data : null, 'content');
  if (!me.ok) {
    $('denied').classList.remove('hidden');
    return;
  }
  $('panel').classList.remove('hidden');
  sugg = mountSuggestions({ list: $('list'), tabs: $('tabs'), base: '/api/content/suggestions', toast, onChange: loadMine });
  await Promise.all([loadMine(), sugg.load()]);
}

// ---------------------------------------------------------------- Prompt

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
let promptTemplate = null;
let idTouched = false;

/** Wie slugify auf dem Server: Umlaute ausschreiben, alles andere zu Bindestrichen. */
function slug(s) {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

async function template() {
  if (promptTemplate !== null) return promptTemplate;
  const res = await fetch('/api/content/prompt', { credentials: 'same-origin' });
  if (!res.ok) throw new Error('prompt');
  const full = await res.text();
  // Nur der eigentliche Prompt ab der ersten Linie, ohne die Anleitung darüber.
  const cut = full.search(/^---\s*$/m);
  promptTemplate = cut >= 0 ? full.slice(cut).replace(/^---\s*\n/, '').trimStart() : full;
  return promptTemplate;
}

/** "Semester 3 / ERP" oder "Semester 3 › ERP" -> ["Semester 3", "ERP"] (wie parseTopicInput auf dem Server). */
const parseTopic = (s) => s.split(/\s*[/›>]\s*/).map((x) => x.trim()).filter(Boolean);
const yamlScalar = (v) => (/^[\p{L}\p{N}][\p{L}\p{N} ._()&+-]*$/u.test(v) ? v : JSON.stringify(v));

function promptValues() {
  const title = $('p-title').value.trim();
  const id = $('p-id').value.trim();
  const topic = parseTopic($('p-topic').value);
  return { title, id, topic, ok: !!title && ID_RE.test(id) && topic.length <= 4 };
}

function updatePromptFields() {
  const { id, ok } = promptValues();
  const hint = $('p-id-hint');
  const existing = mine.find((p) => p.localId === id);
  hint.className = id && !ID_RE.test(id) ? 'error' : existing ? 'warning-text' : 'muted';
  hint.textContent = id && !ID_RE.test(id) ? T.c_fieldIdInvalid : existing ? T.c_fieldIdExists(existing.title) : T.c_fieldIdHint;
  $('copy-prompt').disabled = !ok;
  $('show-prompt').disabled = !ok;
  if (!$('prompt-text').classList.contains('hidden')) fillPrompt();
}

async function filledPrompt() {
  const { title, id, topic } = promptValues();
  let text = (await template()).replaceAll('title: <TITEL>', `title: ${yamlScalar(title)}`).replaceAll('<PAKET-ID>', id).replaceAll('<TITEL>', title);
  // Ohne Thema: beide Zeilen mit <THEMA> entfernen
  if (topic.length) text = text.replaceAll('topic: <THEMA>', `topic: [${topic.map(yamlScalar).join(', ')}]`).replaceAll('<THEMA>', topic.join(' › '));
  else text = text.replace(/^.*<THEMA>.*\n/gm, '');
  return text;
}

async function fillPrompt() {
  $('prompt-text').value = await filledPrompt();
}

$('p-title').addEventListener('input', () => {
  if (!idTouched) $('p-id').value = slug($('p-title').value);
  updatePromptFields();
});
$('p-topic').addEventListener('input', updatePromptFields);
$('p-id').addEventListener('input', () => {
  idTouched = $('p-id').value !== '';
  updatePromptFields();
});

$('show-prompt').addEventListener('click', async () => {
  const ta = $('prompt-text');
  const show = ta.classList.contains('hidden');
  if (show) await fillPrompt();
  ta.classList.toggle('hidden', !show);
  $('show-prompt').textContent = show ? T.c_hidePrompt : T.c_showPrompt;
});

$('copy-prompt').addEventListener('click', async () => {
  let text;
  try {
    text = await filledPrompt();
  } catch {
    return toast(T.sg_error);
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(T.c_promptCopied);
  } catch {
    // Ohne Clipboard-Rechte (z. B. HTTP ohne localhost): Prompt anzeigen und markieren
    const ta = $('prompt-text');
    ta.value = text;
    ta.classList.remove('hidden');
    $('show-prompt').textContent = T.c_hidePrompt;
    ta.select();
    toast(T.c_copyFailed);
  }
});

// ---------------------------------------------------------------- Upload

const zone = $('dropzone');
$('choose').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (f) uploadFile(f);
});
zone.addEventListener('dragover', (e) => {
  e.preventDefault();
  zone.classList.add('over');
});
zone.addEventListener('dragleave', () => zone.classList.remove('over'));
zone.addEventListener('drop', (e) => {
  e.preventDefault();
  zone.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) uploadFile(f);
});

/** Optional: replaceTarget = Paket, das über "Ersetzen" gezielt ausgewählt wurde. */
async function uploadFile(file, replaceTarget = null) {
  const out = $('upload-result');
  out.className = 'upload-result';
  if (!/\.ya?ml$/i.test(file.name)) {
    out.textContent = T.c_notYaml;
    return;
  }
  if (file.size > MAX_BYTES) {
    out.textContent = `Die Datei ist zu groß (höchstens ${MAX_BYTES / 1024} KB).`;
    return;
  }
  const source = await file.text();
  out.textContent = T.c_uploading;
  const topic = $('u-topic').value.trim();
  let r = await api('/api/content/upload', { source, replace: false, topic });
  if (r.status === 409 && r.data.exists) {
    // Gezieltes "Ersetzen" beim gleichen Paket braucht keine zweite Rückfrage.
    if (replaceTarget !== r.data.id && !confirm(T.c_confirmReplace(r.data.error))) {
      out.textContent = '';
      return;
    }
    r = await api('/api/content/upload', { source, replace: true, topic });
  }
  if (!r.ok) {
    out.innerHTML = `<strong>${esc(r.data.error || T.sg_error)}</strong>${issueList(r.data.issues)}`;
    if (r.data.issues?.length) out.firstElementChild.insertAdjacentHTML('afterend', `<br><span class="muted">${T.c_errors}</span>`);
    return;
  }
  if (replaceTarget && replaceTarget !== r.data.pack.id) {
    // Andere pack-ID in der Datei: wurde als neues Paket gespeichert. Hinweis statt stillem Doppel.
    toast(`Die Datei hat eine andere „pack“-ID (${r.data.pack.localId}) und wurde als neues Paket gespeichert.`);
  }
  out.className = 'upload-result ok';
  const p = r.data.pack;
  const warnings = (r.data.issues ?? []).filter((i) => i.level === 'warning');
  out.innerHTML = esc(r.data.replaced ? T.c_replaced(p.title, p.questions) : T.c_uploaded(p.title, p.questions)) +
    (warnings.length ? `<div class="muted">${T.c_warnings}</div>${issueList(warnings)}` : '');
  await loadMine();
}

function issueList(issues) {
  if (!issues?.length) return '';
  return `<ul class="issue-list">${issues
    .map((i) => `<li>${i.level === 'error' ? '❌' : '⚠️'} ${i.line ? `<span class="line">${T.c_line(i.line)}</span> ` : ''}${esc(i.message)}</li>`)
    .join('')}</ul>`;
}

// ---------------------------------------------------------------- Eigene Pakete

let mine = [];

async function loadMine() {
  const r = await api('/api/content/mine');
  mine = r.data.packs ?? [];
  $('topic-list').innerHTML = (r.data.topics ?? []).map((t) => `<option value="${esc(t.replaceAll(' › ', ' / '))}"></option>`).join('');
  updatePromptFields();
  const n = r.data.openSuggestions ?? 0;
  $('sugg-count').innerHTML = n ? `<span class="badge">${n}</span>` : '';
  $('mine').innerHTML = mine.length
    ? mine
        .map(
          (p) => `<div class="pack-row" data-id="${esc(p.id)}">
        <div class="info"><strong>${esc(p.title)}</strong> <span class="muted">· ${esc(p.localId)}</span>
          <small class="muted">${p.topic.length ? esc(p.topic.join(' › ')) : T.c_topicNone} · ${T.c_questions(p.questions, p.set, p.ordered)} · ${T.c_updated(fmt(p.updatedAt))}</small>
          ${p.loaded ? '' : `<small class="error">${T.c_notLoaded}</small>${issueList(p.issues)}`}
        </div>
        <div class="actions">
          <a class="button" href="/api/content/packs/${encodeURIComponent(p.id)}/download">${T.c_download}</a>
          <button type="button" data-act="replace">${T.c_replace}</button>
          <button type="button" data-act="delete">${T.c_delete}</button>
        </div>
      </div>`,
        )
        .join('')
    : `<p class="muted">${T.c_mineEmpty}</p>`;
}

$('mine').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.closest('.pack-row').dataset.id;
  const p = mine.find((x) => x.id === id);
  if (btn.dataset.act === 'replace') {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.yaml,.yml';
    input.addEventListener('change', () => input.files[0] && uploadFile(input.files[0], id));
    input.click();
    return;
  }
  if (btn.dataset.act === 'delete') {
    if (!confirm(T.c_confirmDelete(p?.title ?? id))) return;
    btn.disabled = true;
    const r = await api(`/api/content/packs/${encodeURIComponent(id)}`, undefined, 'DELETE');
    btn.disabled = false;
    if (!r.ok) return toast(r.data.error || T.sg_error);
    toast(T.c_deleted);
    await loadMine();
  }
});

init();
