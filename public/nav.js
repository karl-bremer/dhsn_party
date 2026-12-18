// Obere Leiste (Menü), gleich auf allen Seiten.
import { T } from './texts.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let beforeLogout = null;

/** Optional: wird vor dem Abmelden aufgerufen (z. B. WebSocket schließen). */
export function onLogout(fn) {
  beforeLogout = fn;
}

/**
 * @param {{ displayName: string, isAdmin: boolean } | null} me  null = nicht angemeldet (nur Logo)
 * @param {'play' | 'content' | 'admin'} active
 */
export function setNav(me, active) {
  const bar = document.getElementById('topbar');
  const link = (key, href, label) => `<a href="${href}" class="${key === active ? 'active' : ''}"${key === active ? ' aria-current="page"' : ''}>${esc(label)}</a>`;
  bar.innerHTML = `<a class="brand" href="/">${esc(T.appName)}</a>
    ${me
      ? `<nav class="nav">
          ${link('play', '/', T.navPlay)}
          ${link('content', '/inhalte', T.contentLink)}
          ${me.isAdmin ? link('admin', '/admin', T.adminLink) : ''}
        </nav>
        <span class="spacer"></span>
        <span class="muted nav-me">${esc(me.displayName)}</span>
        <button type="button" class="link" id="nav-logout">${esc(T.logout)}</button>`
      : '<span class="spacer"></span>'}`;
  document.getElementById('nav-logout')?.addEventListener('click', async () => {
    beforeLogout?.();
    await fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' });
    location.href = '/';
  });
}
