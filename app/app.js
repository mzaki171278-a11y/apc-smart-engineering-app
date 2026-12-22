/* ===================================================================
   APC Smart Engineering – shared page helpers (loaded on every page).
   - Sends the person to the sign-in page when the session has ended.
   - Shows the signed-in person's photo and an account menu
     (Settings, Sign out) on the user button in the header.
   - Delete buttons: any element with data-del="<api url>" asks for
     confirmation, sends DELETE, then reloads the page (or goes to
     data-after="<page>"). Optional data-what="the file name" names
     the thing in the question.
   =================================================================== */
(() => {
  if (/\/login\.html$/.test(location.pathname)) return;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const here = () => (location.pathname.split('/').pop() || 'index.html') + location.search + location.hash;

  /* ---------- session ended -> sign in ---------- */
  const _fetch = window.fetch.bind(window);
  window.fetch = (input, init) => _fetch(input, init).then(r => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (/^\/?api\//.test(url.replace(location.origin, '')) && (r.status === 401 || r.status === 403)) {
      r.clone().json().then(d => {
        if (d?.signIn) location.replace('login.html?next=' + encodeURIComponent(here()));
        else if (d?.changePassword) location.replace('login.html?change=1&next=' + encodeURIComponent(here()));
      }).catch(() => {});
    }
    return r;
  });

  /* ---------- styles ---------- */
  const css = document.createElement('style');
  css.textContent = `
.av.ph{background-size:cover!important;background-position:center!important;color:transparent!important}
.apc-menu{position:fixed;z-index:60;min-width:230px;padding:8px;border-radius:14px;background:#fff;border:1px solid #dce7f7;box-shadow:0 24px 50px -16px rgba(10,40,120,.45);font:14px/1.4 "Inter","Segoe UI",Arial,sans-serif}
.apc-menu .who{display:flex;align-items:center;gap:10px;padding:8px 10px 12px;border-bottom:1px solid #eef3fb;margin-bottom:6px}
.apc-menu .who .av{width:40px;height:40px;border-radius:12px;flex:none;display:grid;place-items:center;font:700 14px "Inter",sans-serif;color:#fff;background:linear-gradient(135deg,#3b8cff,#0d3d9e)}
.apc-menu .who b{display:block;color:#0c2461}.apc-menu .who small{color:#5a6b8c}
.apc-menu a,.apc-menu button{display:flex;align-items:center;gap:10px;width:100%;padding:10px;border:0;border-radius:10px;background:none;color:#0c2461;font:500 14px "Inter",sans-serif;text-decoration:none;cursor:pointer;text-align:left}
.apc-menu a:hover,.apc-menu button:hover{background:#eef4ff}
.apc-menu svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.apc-menu .out{color:#b4171e}
.apc-ask{border:0;padding:0;border-radius:18px;width:min(420px,calc(100vw - 32px));box-shadow:0 30px 70px -20px rgba(5,25,80,.6);font:15px/1.5 "Inter","Segoe UI",Arial,sans-serif;color:#1b2a4a}
.apc-ask::backdrop{background:rgba(8,24,70,.45);backdrop-filter:blur(3px)}
.apc-ask form{padding:24px}
.apc-ask .ic{width:48px;height:48px;border-radius:14px;display:grid;place-items:center;background:#fdeceb;margin-bottom:12px}
.apc-ask .ic svg{width:24px;height:24px;fill:none;stroke:#d8232a;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.apc-ask h3{margin:0;color:#0c2461;font-size:18px}.apc-ask p{margin:6px 0 0;color:#5a6b8c;overflow-wrap:anywhere}
.apc-ask .row{display:flex;gap:10px;justify-content:flex-end;margin-top:22px}
.apc-ask button{height:44px;padding:0 18px;border-radius:12px;font:600 15px "Inter",sans-serif;cursor:pointer}
.apc-ask .no{border:1px solid #dce7f7;background:#fff;color:#0c2461}
.apc-ask .yes{border:0;color:#fff;background:linear-gradient(180deg,#e5484f,#b4171e)}
.apc-ask .yes:disabled{opacity:.6}
.apc-toast{position:fixed;right:24px;bottom:24px;z-index:70;display:flex;align-items:center;gap:10px;padding:14px 18px;border-radius:14px;background:#fff;color:#0c2461;font:600 15px "Inter",sans-serif;box-shadow:0 18px 40px -12px rgba(12,60,160,.5);transition:translate .3s,opacity .3s}
.apc-toast.off{translate:0 30px;opacity:0;pointer-events:none}
.apc-toast svg{width:22px;height:22px;flex:none}
.del-btn{display:inline-grid;place-items:center;width:36px;height:36px;border:1px solid #f3d0d2;border-radius:10px;background:#fff;color:#c4252c;cursor:pointer;flex:none}
.del-btn:hover{background:#fdeceb}
.dl.del{border:0;background:none;color:#c4252c;cursor:pointer}
.dl.del svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.dl.del:hover{background:#fdeceb}
.del-btn svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
@media (max-width:560px){.apc-toast{left:16px;right:16px;bottom:16px}}`;
  document.head.appendChild(css);

  const ICON = {
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    users: '<svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/></svg>',
    out: '<svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/></svg>',
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="#1f9d55" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/></svg>',
    bad: '<svg viewBox="0 0 24 24" fill="none" stroke="#d8232a" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 17h.01"/></svg>'
  };
  window.APC_TRASH = ICON.trash;
  /* trash button html for page renderers: APC_DEL(url, name, cls) */
  window.APC_DEL = (url, what, cls = 'dl del') => url ? `<button type="button" class="${cls}" data-del="${esc(url)}" data-what="${esc(what || '')}" aria-label="Delete ${esc(what || '')}" title="Delete">${ICON.trash}</button>` : '';

  /* ---------- toast (also survives a reload) ---------- */
  let toastEl;
  const toast = (ok, msg) => {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'apc-toast off'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl); }
    toastEl.innerHTML = (ok ? ICON.ok : ICON.bad) + esc(msg);
    requestAnimationFrame(() => toastEl.classList.remove('off'));
    clearTimeout(toastEl._h); toastEl._h = setTimeout(() => toastEl.classList.add('off'), 3200);
  };
  window.APC_TOAST = toast;
  const later = sessionStorage.getItem('apc-toast');
  if (later) { sessionStorage.removeItem('apc-toast'); addEventListener('DOMContentLoaded', () => toast(true, later)); if (document.readyState !== 'loading') toast(true, later); }

  /* ---------- confirm ---------- */
  function ask(title, text, yes = 'Delete') {
    return new Promise(done => {
      const d = document.createElement('dialog'); d.className = 'apc-ask';
      d.innerHTML = `<form method="dialog"><div class="ic">${ICON.trash}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>
        <div class="row"><button class="no" value="no">Cancel</button><button class="yes" value="yes">${esc(yes)}</button></div></form>`;
      document.body.appendChild(d);
      d.addEventListener('close', () => { done(d.returnValue === 'yes'); d.remove(); });
      d.showModal(); d.querySelector('.no').focus();
    });
  }
  window.APC_ASK = ask;

  /* ---------- delete buttons ---------- */
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const what = b.dataset.what ? `“${b.dataset.what}”` : 'this item';
    const ok = await ask(b.dataset.title || 'Delete?', b.dataset.confirm || `${what} will be deleted for everyone. This cannot be undone.`);
    if (!ok) return;
    b.disabled = true;
    try {
      const r = await fetch(b.dataset.del, { method: 'DELETE', credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw d.error || 'Could not delete. Please try again.';
      sessionStorage.setItem('apc-toast', b.dataset.done || 'Deleted');
      if (b.dataset.after) location.href = b.dataset.after; else location.reload();
    } catch (m) { b.disabled = false; toast(false, typeof m === 'string' ? m : 'Could not delete. Please try again.'); }
  }, true);

  /* ---------- account: photo + menu ---------- */
  let me = null, menu = null;
  const initials = n => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  function paint() {
    const av = document.getElementById('av'); if (!av || !me) return;
    if (me.photoUrl) { av.classList.add('ph'); av.style.backgroundImage = `url("${me.photoUrl}")`; }
    else { av.classList.remove('ph'); av.style.backgroundImage = ''; }
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; document.getElementById('user')?.setAttribute('aria-expanded', 'false'); } }
  function openMenu(btn) {
    closeMenu(); if (!me) return;
    menu = document.createElement('div'); menu.className = 'apc-menu'; menu.setAttribute('role', 'menu');
    const pic = me.photoUrl ? ` ph" style="background-image:url('${esc(me.photoUrl)}')` : '';
    menu.innerHTML = `<div class="who"><span class="av${pic}">${esc(initials(me.name))}</span><div><b>${esc(me.name)}</b><small>${esc(me.username ? '@' + me.username : me.role)}</small></div></div>
      <a href="settings.html" role="menuitem">${ICON.gear}My profile &amp; settings</a>
      ${me.isAdmin ? `<a href="settings.html#__users" role="menuitem">${ICON.users}Users</a>` : ''}
      <button class="out" role="menuitem">${ICON.out}Sign out</button>`;
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.top = (r.bottom + 8) + 'px';
    menu.style.left = Math.max(8, Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8)) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    menu.querySelector('.out').addEventListener('click', () => {
      fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .finally(() => location.replace('login.html'));
    });
    menu.querySelector('a').focus();
  }
  function wire() {
    const btn = document.getElementById('user'); if (!btn || btn._apc) return; btn._apc = 1;
    btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', e => { e.stopPropagation(); menu ? closeMenu() : openMenu(btn); });
    document.addEventListener('click', e => { if (menu && !menu.contains(e.target)) closeMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
    addEventListener('resize', closeMenu); addEventListener('scroll', closeMenu, true);
  }
  const start = () => {
    wire();
    _fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(r => r.ok ? r.json() : null).then(d => { if (d) { me = d; paint(); setTimeout(paint, 400); } }).catch(() => {});
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
  addEventListener('apc:me', e => { me = { ...me, ...e.detail }; paint(); });
})();

/* Back button at the top of every page except the dashboard */
(() => {
  const page = location.pathname.split('/').pop() || 'index.html';
  if (/^(index|login|quote-print)\.html$|^$/.test(page)) return;
  const add = () => {
    const hero = document.querySelector('.hero'); if (!hero || hero.querySelector('.apc-back')) return;
    const st = document.createElement('style');
    st.textContent = `.apc-back{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 14px 0 10px;margin:0 0 12px;border-radius:999px;
      border:1px solid rgba(255,255,255,.45);background:rgba(255,255,255,.16);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
      color:#fff;font:600 14.5px/1 var(--font,inherit);cursor:pointer;text-shadow:0 1px 4px rgba(0,20,70,.35);transition:background .15s}
      .apc-back:hover{background:rgba(255,255,255,.28)}.apc-back:focus-visible{outline:2px solid #fff;outline-offset:2px}
      .apc-back svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
      @media print{.apc-back{display:none}}`;
    document.head.appendChild(st);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'apc-back'; b.setAttribute('aria-label', 'Back');
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>Back';
    /* where to go when there is no page to go back to: the breadcrumb's last link, else the dashboard */
    const fallback = () => { const l = [...hero.querySelectorAll('.crumb a[href]')].pop(); return l ? l.href : 'index.html'; };
    b.addEventListener('click', () => {
      let same = false; try { same = document.referrer && new URL(document.referrer).origin === location.origin && !/login\.html/.test(document.referrer); } catch {}
      if (same && history.length > 1) history.back(); else location.href = fallback();
    });
    hero.insertBefore(b, hero.firstChild);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add); else add();
})();
