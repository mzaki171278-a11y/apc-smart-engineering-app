/* ===================================================================
   APC Smart Engineering · Quick search (Ctrl+K / ⌘K) on every page.
   Searches projects, testing equipment, people and files at once.

   GET /api/search?q=<text> -> {
     projects:  [ { id, reference, name, client, url } ],
     equipment: [ { id, name, model, serialNumber, url } ],
     people:    [ { id, name, jobTitle, url } ],
     files:     [ { name, projectName, url, downloadUrl } ]
   }
   Nothing here is hardcoded: results come only from the API.
   An input with data-global-search opens this search as you type.
   =================================================================== */
(() => {
  const API = '/api/search';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const S = p => `<svg viewBox="0 0 24 24">${p}</svg>`;
  const I = {
    q:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    projects:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    equipment:'<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M6 14l3-4 3 3 3-5 3 4M8 21h8"/>',
    people:'<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4.2-7 8-7s7 2.5 8 7"/>',
    files:'<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
    enter:'<path d="M9 10 4 15l5 5"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>'
  };
  const GROUPS = [
    ['projects','Projects', r => [r.reference, r.name].filter(Boolean).join(' · '), r => r.client, r => r.url || (r.id != null ? 'project.html?id=' + encodeURIComponent(r.id) : '')],
    ['equipment','Testing Equipment', r => r.name, r => [r.model, r.serialNumber ? 'SN ' + r.serialNumber : ''].filter(Boolean).join(' · '), r => r.url || (r.id != null ? 'equipment.html?id=' + encodeURIComponent(r.id) : '')],
    ['people','Team', r => r.name, r => r.jobTitle, r => r.url || (r.id != null ? 'person.html?id=' + encodeURIComponent(r.id) : '')],
    ['files','Files', r => r.name, r => r.projectName, r => r.url || r.downloadUrl || '']
  ];
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  const css = `
  .qs-k{position:absolute;right:8px;top:50%;translate:0 -50%;z-index:1;height:26px;padding:0 8px;border:1px solid #c9d9f3;border-radius:8px;background:#fff;color:#30476f;font:600 12px/24px Inter,system-ui,sans-serif;cursor:pointer}
  .qs-k:hover{background:#eef5ff}
  .search input{padding-right:70px!important}
  @media (max-width:860px){.qs-k{display:none}.search input{padding-right:14px!important}}
  dialog.qs{width:min(640px,calc(100% - 24px));max-height:min(620px,calc(100% - 80px));margin:8vh auto auto;padding:0;border:0;border-radius:20px;background:#fbfdff;color:#1b2a4a;box-shadow:0 30px 80px -20px rgba(8,30,90,.65);overflow:hidden;font-family:Inter,"Segoe UI",Arial,sans-serif}
  dialog.qs[open]{display:flex;flex-direction:column}
  dialog.qs::backdrop{background:rgba(6,22,60,.55);backdrop-filter:blur(3px)}
  .qs-h{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #dce7f7}
  .qs-h svg{width:22px;height:22px;flex:none;stroke:#0d3d9e;fill:none;stroke-width:2.4}
  .qs-h input{flex:1;min-width:0;height:44px;border:0;background:none;outline:none;font:18px Inter,system-ui,sans-serif;color:#1b2a4a}
  .qs-h input::-webkit-search-cancel-button{display:none}
  .qs-h kbd,.qs-f kbd{font:600 11px Inter,system-ui,sans-serif;padding:3px 7px;border-radius:6px;border:1px solid #c9d9f3;background:#fff;color:#5a6b8c}
  .qs-h button{border:0;background:none;cursor:pointer;padding:0}
  .qs-r{overflow-y:auto;padding:6px 10px 10px;flex:1}
  .qs-g{margin:10px 8px 4px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#5a6b8c}
  .qs-i{display:flex;align-items:center;gap:12px;padding:10px;border-radius:12px;color:#0c2461;text-decoration:none}
  .qs-i .ic{width:36px;height:36px;flex:none;border-radius:10px;display:grid;place-items:center;background:#e1ecfd}
  .qs-i .ic svg{width:18px;height:18px;stroke:#0d3d9e;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  .qs-i .t{flex:1;min-width:0}
  .qs-i b{display:block;font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .qs-i small{display:block;color:#5a6b8c;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .qs-i mark{background:#fff1b8;color:inherit;border-radius:3px}
  .qs-i .go{width:18px;height:18px;flex:none;stroke:#0d3d9e;fill:none;stroke-width:2;opacity:0}
  .qs-i[aria-selected=true]{background:linear-gradient(180deg,#eaf2ff,#dbe9ff);box-shadow:inset 0 0 0 1px rgba(26,95,214,.25)}
  .qs-i[aria-selected=true] .go{opacity:1}
  .qs-m{padding:34px 20px;text-align:center;color:#5a6b8c;font-size:14px}
  .qs-m b{display:block;color:#0c2461;font-size:15px;margin-bottom:4px}
  .qs-f{display:flex;gap:16px;padding:10px 18px;border-top:1px solid #dce7f7;font-size:12px;color:#5a6b8c}
  .qs-f span{display:flex;align-items:center;gap:6px}
  @media (max-width:600px){dialog.qs{margin-top:12px;max-height:calc(100% - 24px)}.qs-f{display:none}}`;
  document.head.insertAdjacentHTML('beforeend', `<style>${css}</style>`);

  const dlg = document.createElement('dialog');
  dlg.className = 'qs'; dlg.setAttribute('aria-label', 'Quick search');
  dlg.innerHTML = `<div class="qs-h">${S(I.q)}<input type="search" id="qsIn" placeholder="Search projects, equipment, people, files..." autocomplete="off"
      role="combobox" aria-expanded="true" aria-controls="qsList" aria-autocomplete="list" aria-label="Quick search">
      <button type="button" id="qsX" aria-label="Close"><kbd>Esc</kbd></button></div>
    <div class="qs-r" id="qsList" role="listbox" aria-label="Results"></div>
    <div class="qs-f"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>`;
  document.body.appendChild(dlg);
  const input = dlg.querySelector('#qsIn'), box = dlg.querySelector('#qsList');
  let timer = 0, ctrl = null, items = [], sel = -1, last = '';

  const hl = (text, t) => { const s = esc(text); if (!t) return s;
    const i = String(text ?? '').toLowerCase().indexOf(t.toLowerCase()); if (i < 0) return s;
    const raw = String(text); return esc(raw.slice(0,i)) + '<mark>' + esc(raw.slice(i, i + t.length)) + '</mark>' + esc(raw.slice(i + t.length)); };
  const msg = (title, text='') => { box.innerHTML = `<div class="qs-m"><b>${esc(title)}</b>${esc(text)}</div>`; items = []; sel = -1; };
  function select(i){
    items.forEach((el,k) => el.setAttribute('aria-selected', k === i));
    sel = i; if (items[i]){ items[i].scrollIntoView({block:'nearest'}); input.setAttribute('aria-activedescendant', items[i].id); }
  }
  function render(data, t){
    let n = 0;
    const html = GROUPS.map(([k, label, title, sub, href]) => {
      const rows = (Array.isArray(data?.[k]) ? data[k] : []).slice(0, 6).filter(r => href(r));
      if (!rows.length) return '';
      return `<div class="qs-g">${label}</div>` + rows.map(r => `<a class="qs-i" role="option" id="qs-${n++}" href="${esc(href(r))}" aria-selected="false">
        <span class="ic">${S(I[k])}</span><span class="t"><b>${hl(title(r), t)}</b>${sub(r) ? `<small>${hl(sub(r), t)}</small>` : ''}</span>${S(I.enter).replace('<svg','<svg class="go"')}</a>`).join('');
    }).join('');
    if (!n) return msg(`No results for “${t}”`, 'Try a project reference, a serial number or part of a name.');
    box.innerHTML = html; items = [...box.querySelectorAll('.qs-i')]; select(0);
  }
  function search(){
    const t = input.value.trim(); if (t === last) return; last = t;
    clearTimeout(timer); if (ctrl) ctrl.abort();
    if (t.length < 2) return msg('Search everything', 'Type at least 2 letters: a project, a serial number, a person or a file name.');
    timer = setTimeout(() => {
      ctrl = new AbortController();
      box.setAttribute('aria-busy', 'true');
      fetch(`${API}?q=${encodeURIComponent(t)}`, { credentials:'same-origin', headers:{ Accept:'application/json' }, signal: ctrl.signal })
        .then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(d => { if (input.value.trim() === t) render(d, t); })
        .catch(e => { if (e?.name !== 'AbortError') msg('Search is not available right now', 'Please try again in a moment.'); })
        .finally(() => box.removeAttribute('aria-busy'));
    }, 200);
  }
  function open(text){
    if (!dlg.open) dlg.showModal();
    if (typeof text === 'string'){ input.value = text; }
    last = null; search(); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  window.apcQuickSearch = open;

  input.addEventListener('input', search);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && items.length){ e.preventDefault(); select((sel + 1) % items.length); }
    else if (e.key === 'ArrowUp' && items.length){ e.preventDefault(); select((sel - 1 + items.length) % items.length); }
    else if (e.key === 'Enter' && items[sel]){ e.preventDefault(); items[sel].click(); }
    else if (e.key === 'Escape'){ e.preventDefault(); dlg.close(); }
  });
  box.addEventListener('mousemove', e => { const a = e.target.closest('.qs-i'); if (a) select(items.indexOf(a)); });
  dlg.querySelector('#qsX').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k'){ e.preventDefault(); dlg.open ? input.select() : open(); }
  });
  /* hint in the page search box */
  document.querySelectorAll('.search').forEach(l => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'qs-k';
    b.textContent = mac ? '⌘ K' : 'Ctrl K'; b.title = 'Search everything'; b.setAttribute('aria-label', 'Search everything');
    b.addEventListener('click', e => { e.preventDefault(); open(); }); l.appendChild(b);
  });
  /* inputs that search everything as you type (e.g. on the Dashboard) */
  document.querySelectorAll('input[data-global-search]').forEach(inp => {
    inp.addEventListener('input', () => { const v = inp.value; inp.value = ''; open(v); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); open(inp.value); inp.value = ''; } });
  });
})();
