// Themenbaum für die Paketauswahl in der Lobby (reine Logik + HTML, ohne Zustand).
//
// Auswahl in den Einstellungen: { topics: [Schlüssel], packs: [IDs], includeCommunity }.
// Beides leer = alle Pakete des allgemeinen Pools. Ein Thema umfasst alle Unterthemen und
// (mit includeCommunity) auch die Community-Pakete darin.

export const NO_TOPIC = '_';

const keysOf = (p) => (p.topicPath?.length ? p.topicPath.map((t) => t.key) : [NO_TOPIC]);

/**
 * @returns {{ key: string, label: string, depth: number, children: Node[], packs: Pack[] }} Wurzel (key '')
 */
export function buildTree(packs, { includeCommunity, noTopicLabel }) {
  const root = { key: '', label: '', depth: -1, children: [], packs: [] };
  const byKey = new Map([['', root]]);
  const visible = packs.filter((p) => p.pool === 'general' || includeCommunity);
  for (const p of visible) {
    const path = p.topicPath?.length ? p.topicPath : [{ key: NO_TOPIC, label: noTopicLabel }];
    let parent = root;
    for (const t of path) {
      let node = byKey.get(t.key);
      if (!node) {
        node = { key: t.key, label: t.label, depth: parent.depth + 1, children: [], packs: [] };
        byKey.set(t.key, node);
        parent.children.push(node);
      }
      parent = node;
    }
    parent.packs.push(p);
  }
  const sort = (n) => {
    n.children.sort((a, b) => (a.key === NO_TOPIC) - (b.key === NO_TOPIC) || a.label.localeCompare(b.label, 'de', { numeric: true }));
    n.packs.sort((a, b) => (a.pool === 'custom') - (b.pool === 'custom') || a.title.localeCompare(b.title, 'de', { numeric: true }));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

export function allPacks(node) {
  return [...node.packs, ...node.children.flatMap(allPacks)];
}

/** Menge der gewählten (sichtbaren) Paket-IDs. */
export function selectedSet(settings, tree) {
  const visible = allPacks(tree);
  if (!settings.topics.length && !settings.packs.length) return new Set(visible.filter((p) => p.pool === 'general').map((p) => p.id));
  const topics = new Set(settings.topics);
  const picked = new Set(settings.packs);
  return new Set(visible.filter((p) => picked.has(p.id) || keysOf(p).some((k) => topics.has(k))).map((p) => p.id));
}

/** Verdichtet eine Paketmenge zu ganzen Themen, wo möglich. Genau der allgemeine Pool = leere Auswahl. */
export function compress(tree, sel) {
  const visible = allPacks(tree);
  const general = visible.filter((p) => p.pool === 'general');
  const onlyGeneral = general.length > 0 && general.every((p) => sel.has(p.id)) && visible.every((p) => p.pool === 'general' || !sel.has(p.id));
  if (onlyGeneral) return { topics: [], packs: [] };
  const out = { topics: [], packs: [] };
  const walk = (node) => {
    const all = allPacks(node);
    if (node.key && all.length && all.every((p) => sel.has(p.id))) {
      out.topics.push(node.key);
      return;
    }
    node.children.forEach(walk);
    for (const p of node.packs) if (sel.has(p.id)) out.packs.push(p.id);
  };
  walk(tree);
  return out;
}

/** Anzahl der Fragen mit den gewählten Fragetypen. */
export function questionCount(packs, types) {
  return packs.reduce((n, p) => n + (types.includes('set') ? p.set : 0) + (types.includes('ordered') ? p.ordered : 0), 0);
}

/**
 * HTML des Baums.
 * @param {{ sel: Set<string>, expanded: Set<string>, disabled: boolean, types: string[], esc: Function, T: object }} o
 */
export function renderTree(tree, o) {
  const { esc, T } = o;
  const dis = o.disabled ? 'disabled' : '';
  const node = (n) => {
    const all = allPacks(n);
    const chosen = all.filter((p) => o.sel.has(p.id)).length;
    const state = chosen === 0 ? '' : chosen === all.length ? 'checked' : 'data-indeterminate="1"';
    const open = o.expanded.has(n.key);
    return `<li class="tnode ${open ? 'open' : ''}" data-key="${esc(n.key)}" data-label="${esc(n.label.toLowerCase())}">
      <div class="trow">
        <button type="button" class="twisty" data-toggle="${esc(n.key)}" aria-expanded="${open}" aria-label="${esc(open ? T.s_collapse : T.s_expand)}">${open ? '▾' : '▸'}</button>
        <label><input type="checkbox" data-topic="${esc(n.key)}" ${state} ${dis}>
          <span class="tlabel">${esc(n.label)}</span> <span class="muted">(${questionCount(all, o.types)})</span></label>
      </div>
      <ul class="tchildren">${n.children.map(node).join('')}${n.packs.map(leaf).join('')}</ul>
    </li>`;
  };
  const leaf = (p) => {
    const by = p.pool === 'custom' ? ` <span class="community">${esc(T.s_community(p.ownerName ?? p.owner))}</span>` : '';
    const label = [p.title, p.ownerName ?? p.owner ?? ''].join(' ').toLowerCase();
    return `<li class="tleaf" data-label="${esc(label)}">
      <div class="trow">
        <span class="twisty-space"></span>
        <label><input type="checkbox" data-pack="${esc(p.id)}" ${o.sel.has(p.id) ? 'checked' : ''} ${dis}>
          <span class="tlabel">${esc(p.title)}</span>${by} <span class="muted">(${questionCount([p], o.types)})</span></label>
        <a class="dl" href="/api/content/packs/${encodeURIComponent(p.id)}/download" title="${esc(T.s_download)}" aria-label="${esc(T.s_download)}">⬇︎</a>
      </div>
    </li>`;
  };
  return `<ul class="tree">${tree.children.map(node).join('')}${tree.packs.map(leaf).join('')}</ul>`;
}

/**
 * Filtert den gerenderten Baum nach Suchtext. Passt ein Thema, bleibt alles darunter sichtbar;
 * passt ein Paket, bleiben seine Themen sichtbar und werden aufgeklappt.
 */
export function applyFilter(container, term) {
  const q = term.trim().toLowerCase();
  const visit = (li, forced) => {
    const self = forced || !q || li.dataset.label.includes(q);
    let childHit = false;
    for (const c of li.querySelectorAll(':scope > .tchildren > li')) childHit = visit(c, self) || childHit;
    const visible = self || childHit;
    li.classList.toggle('filtered', !visible);
    li.classList.toggle('search-open', !!q && childHit);
    return visible;
  };
  let any = false;
  for (const li of container.querySelectorAll(':scope .tree > li')) any = visit(li, false) || any;
  return any;
}

/** Setzt den Teilauswahl-Strich (geht nur per JavaScript). */
export function applyIndeterminate(container) {
  for (const el of container.querySelectorAll('input[data-indeterminate]')) el.indeterminate = true;
}
