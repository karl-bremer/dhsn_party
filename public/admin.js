import { setNav } from './nav.js';
import { api, esc, fmt, makeToast, mountSuggestions } from './suggestions.js';

const $ = (id) => document.getElementById(id);
const toast = makeToast($('toast'));

async function init() {
  const me = await api('/api/me');
  setNav(me.ok ? me.data : null, 'admin');
  if (!me.ok || !me.data.isAdmin) {
    $('denied').classList.remove('hidden');
    return;
  }
  $('panel').classList.remove('hidden');
  const sugg = mountSuggestions({ list: $('list'), tabs: $('tabs'), base: '/api/admin/suggestions', toast, onChange: loadIssues });
  await Promise.all([sugg.load(), loadIssues()]);
}

async function loadIssues() {
  const r = await api('/api/admin/content-issues');
  const issues = r.data.issues ?? [];
  $('issues').innerHTML = issues.length
    ? issues.map((i) => `<li>${i.level === 'error' ? '❌' : '⚠️'} ${esc(i.file)}${i.line ? ':' + i.line : ''} ${esc(i.message)}</li>`).join('')
    : '<li class="muted">Keine.</li>';
  const g = r.data.git;
  if (!g) return;
  const mode = !g.repo ? 'content/general ist kein Git-Repository: Änderungen werden nur gespeichert, nicht committet.'
    : !g.enabled ? 'Git-Commits sind aus (CONTENT_GIT_COMMIT=0).'
    : g.push ? 'Admin-Änderungen werden committet und gepusht (Branch content).'
    : 'Admin-Änderungen werden committet, aber nicht gepusht (CONTENT_GIT_PUSH=0).';
  $('git-mode').textContent = mode;
  $('git-error').innerHTML = g.lastError ? `❌ ${esc(g.lastError.message)} <span class="muted">(${fmt(g.lastError.at)})</span>` : '';
}

$('sync').addEventListener('click', async () => {
  const btn = $('sync');
  btn.disabled = true;
  $('sync-result').textContent = 'Wird aktualisiert …';
  const r = await api('/api/admin/content/sync', {});
  btn.disabled = false;
  const d = r.data;
  if (!r.ok) {
    $('sync-result').textContent = d.error || 'Fehler';
  } else if (!d.ok) {
    $('sync-result').textContent = d.error;
  } else {
    const parts = [d.pulled.length ? `${d.pulled.length} neue Commits geholt` : 'Keine neuen Commits', d.pushed ? `${d.pushed} nachgepusht` : null, 'Inhalte neu geladen'];
    if (d.errors) parts.push(`${d.errors} Fehler in den Inhalten (siehe unten)`);
    $('sync-result').innerHTML = esc(parts.filter(Boolean).join(' · ')) + (d.pulled.length ? `<ul>${d.pulled.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>` : '');
  }
  await loadIssues();
});

init();
