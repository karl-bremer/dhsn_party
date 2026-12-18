// Vorschlagsliste ("Zählt doch"), gemeinsam für Admin-Seite (allgemeiner Pool) und "Meine Inhalte" (eigene Pakete).
import { T } from './texts.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const fmt = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });

export async function api(path, body, method) {
  const res = await fetch(path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

export function makeToast(el) {
  let timer;
  return (text) => {
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.add('hidden'), 4000);
  };
}

/** Statuswechsel-Tabs als HTML. */
export function tabsHtml() {
  return ['open', 'alias', 'new_answer', 'rejected']
    .map((s) => `<button type="button" data-status="${s}" class="${s === 'open' ? 'active' : ''}">${T[`sg_tab_${s}`]}</button>`)
    .join('');
}

/**
 * @param {{ list: HTMLElement, tabs: HTMLElement, base: string, toast: (t: string) => void, onChange?: () => void, showPack?: boolean }} opts
 *   base: z. B. "/api/admin/suggestions" oder "/api/content/suggestions"
 */
export function mountSuggestions(opts) {
  let status = 'open';
  opts.tabs.innerHTML = tabsHtml();

  async function load() {
    const r = await api(`${opts.base}?status=${status}`);
    const list = r.data.suggestions ?? [];
    opts.list.innerHTML = list.length ? list.map(renderItem).join('') : `<p class="muted">${T.sg_empty}</p>`;
  }

  function renderItem(s) {
    const q = s.question;
    const head = `<div class="raw">„${esc(s.raw)}“ <span class="muted">${s.count}×</span> ${s.alreadyKnown ? `<span class="known">${T.sg_known}</span>` : ''}</div>`;
    if (!q) return `<div class="sugg" data-id="${s.id}">${head}<p class="error">${T.sg_questionGone(s.questionId)}</p>${s.status === 'open' ? actions(s, null) : decided(s)}</div>`;
    const answers = q.answers.map((a, i) => `${q.type === 'ordered' ? i + 1 + '. ' : ''}${esc(a.label)}${a.aliases.length ? ` (${esc(a.aliases.join(', '))})` : ''}`).join(' · ');
    const who = s.events.map((e) => T.sg_byPlayer(esc(e.player), esc(e.host), fmt(e.at))).join(', ');
    const pack = opts.showPack !== false ? ` · ${esc(s.packTitle ?? s.pack)}` : '';
    return `<div class="sugg" data-id="${s.id}">
      ${head}
      <div class="q"><strong>${esc(q.prompt)}</strong> <span class="muted">${pack} · ${q.type === 'ordered' ? T.typeOrdered : T.typeSet}</span></div>
      <div class="answers">${answers}</div>
      <div class="answers">${T.sg_namedBy} ${who}</div>
      ${s.status === 'open' ? actions(s, q) : decided(s)}
    </div>`;
  }

  function decided(s) {
    return `<p class="muted">${esc(T[`sg_tab_${s.status}`] ?? s.status)} · ${esc(s.decidedBy)} · ${s.decidedAt ? fmt(s.decidedAt) : '?'} <button type="button" data-act="reopen">${T.sg_reopen}</button></p>`;
  }

  function actions(s, q) {
    if (!q) return `<div class="actions"><button type="button" data-act="reject">${T.sg_reject}</button></div>`;
    const options = q.answers
      .map((a, i) => `<option value="${esc(a.id)}" ${a.id === s.stepAnswerId ? 'selected' : ''}>${q.type === 'ordered' ? i + 1 + '. ' : ''}${esc(a.label)}</option>`)
      .join('');
    return `<div class="actions">
      <input type="text" name="text" value="${esc(s.raw)}" title="${esc(T.sg_textTitle)}">
      <span>${T.sg_asAliasOf}</span>
      <select name="answerId"><option value="">${T.sg_chooseAnswer}</option>${options}</select>
      <button type="button" data-act="alias" class="primary">${T.sg_alias}</button>
      ${q.type === 'set'
        ? `<span class="muted">${T.sg_or}</span>
      <label class="inline"><input type="checkbox" name="optional" checked> <span>${T.optional}</span></label>
      <label class="inline"><span>${T.sg_difficulty}</span> <input type="number" name="difficulty" min="1" max="5" value="3"></label>
      <button type="button" data-act="new_answer">${T.sg_newAnswer}</button>`
        : ''}
      <button type="button" data-act="reject">${T.sg_reject}</button>
    </div>`;
  }

  opts.list.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const item = btn.closest('.sugg');
    const act = btn.dataset.act;
    const get = (n) => item.querySelector(`[name=${n}]`);
    const body = { action: act };
    if (get('text')) body.text = get('text').value;
    if (act === 'alias') {
      body.answerId = get('answerId').value;
      if (!body.answerId) return opts.toast(T.sg_chooseAnswerFirst);
    }
    if (act === 'new_answer') {
      body.optional = get('optional').checked;
      body.difficulty = Number(get('difficulty').value);
    }
    btn.disabled = true;
    const r = await api(`${opts.base}/${item.dataset.id}`, body);
    btn.disabled = false;
    if (!r.ok) return opts.toast(r.data.error || T.sg_error);
    opts.toast(r.data.warning ? `${T.sg_saved} ${r.data.warning}` : T.sg_saved);
    await load();
    opts.onChange?.();
  });

  opts.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    status = b.dataset.status;
    for (const x of opts.tabs.children) x.classList.toggle('active', x === b);
    load();
  });

  return { load };
}
