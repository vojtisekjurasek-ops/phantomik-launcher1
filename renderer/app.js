'use strict';

/* ------------------------------------------------------------ pomocné */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOADERS = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt' };
const TYPES = { mod: 'Mody', resourcepack: 'Resource packy', shader: 'Shadery' };
const fmtNum = (n) => new Intl.NumberFormat('cs', { notation: 'compact' }).format(n);
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' kB');

const S = {
  view: 'library', instId: null, tab: 'mod',
  data: { instances: [], account: null, settings: {}, skins: [] },
  status: {}, progress: {}, logs: {}, versions: null, currentSkin: null, content: [], skinLib: [],
};
const D = { instId: null, source: 'modrinth', type: 'mod', query: '', index: 'relevance', timer: null, seq: 0 };

async function call(channel, ...args) {
  const r = await window.api.invoke(channel, ...args);
  if (!r.ok) {
    toast(r.error, true);
    throw new Error(r.error);
  }
  return r.data;
}
const safe = (fn) => async (...a) => { try { return await fn(...a); } catch { /* toast už je zobrazen */ } };

function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 7000 : 4000);
}

function openModal(title, body, okText, onOk) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="overlay"><div class="modal" id="modal"><h2>${esc(title)}</h2>${body}
    <div class="row"><button class="btn" data-act="closeModal">Zrušit</button>
    <button class="btn primary" data-act="okModal">${esc(okText)}</button></div></div></div>`;
  modalOk = onOk;
  const first = $('#modal input, #modal select');
  if (first) first.focus();
}
let modalOk = null;
const closeModal = () => { $('#modal-root').innerHTML = ''; modalOk = null; };

const inst = (id) => S.data.instances.find((i) => i.id === id);
async function reload() { S.data = await call('state:get'); }

/* ------------------------------------------------------------ vykreslení skinu */
function drawSkin(canvas, src, slim, scale = 6) {
  const img = new Image();
  img.onload = () => {
    const ctx = canvas.getContext('2d');
    canvas.width = 16 * scale;
    canvas.height = 32 * scale;
    ctx.imageSmoothingEnabled = false;
    const old = img.height === 32;
    const aw = slim ? 3 : 4;
    const part = (sx, sy, w, h, dx, dy, flip) => {
      if (flip) {
        ctx.save();
        ctx.translate((dx + w) * scale, dy * scale);
        ctx.scale(-1, 1);
        ctx.drawImage(img, sx, sy, w, h, 0, 0, w * scale, h * scale);
        ctx.restore();
      } else {
        ctx.drawImage(img, sx, sy, w, h, dx * scale, dy * scale, w * scale, h * scale);
      }
    };
    part(8, 8, 8, 8, 4, 0);                               // hlava
    part(20, 20, 8, 12, 4, 8);                            // tělo
    part(44, 20, aw, 12, 4 - aw, 8);                      // pravá ruka
    old ? part(44, 20, aw, 12, 12, 8, true) : part(36, 52, aw, 12, 12, 8);
    part(4, 20, 4, 12, 4, 20);                            // pravá noha
    old ? part(4, 20, 4, 12, 8, 20, true) : part(20, 52, 4, 12, 8, 20);
    part(40, 8, 8, 8, 4, 0);                              // klobouk
    if (!old) {
      part(20, 36, 8, 12, 4, 8);
      part(44, 36, aw, 12, 4 - aw, 8);
      part(52, 52, aw, 12, 12, 8);
      part(4, 36, 4, 12, 4, 20);
      part(4, 52, 4, 12, 8, 20);
    }
  };
  img.src = src;
}

/* ------------------------------------------------------------ pohledy */
function render() {
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view || (S.view === 'instance' && b.dataset.view === 'library')));
  const a = S.data.account;
  $('#who').textContent = a ? `${a.name} · ${a.type === 'microsoft' ? 'Microsoft' : 'Offline'}` : 'Nepřihlášen';
  const v = $('#view');
  ({ library: viewLibrary, instance: viewInstance, discover: viewDiscover, skins: viewSkins, account: viewAccount })[S.view](v);
  renderStatus();
}

function playButton(id, cls = 'btn primary') {
  const st = S.status[id];
  if (st === 'running') return `<button class="btn danger" data-act="stop" data-id="${id}">■ Ukončit</button>`;
  if (st === 'starting') return `<button class="btn" disabled>Spouštím…</button>`;
  return `<button class="${cls}" data-act="play" data-id="${id}">▶ Hrát</button>`;
}

function viewLibrary(v) {
  const list = S.data.instances;
  v.innerHTML = `<div class="head"><h1>Knihovna</h1><button class="btn primary" data-act="newInstance">+ Nová instance</button></div>` +
    (list.length
      ? `<div class="grid">${list.map((i) => `
        <div class="card inst">
          <div class="top"><div class="avatar">${esc(i.name.charAt(0).toUpperCase())}</div>
            <div style="min-width:0"><div class="name">${esc(i.name)}</div>
            <div class="muted small">Minecraft ${esc(i.mc)} · ${LOADERS[i.loader]}</div></div></div>
          <div class="row">${playButton(i.id)}<button class="btn" data-act="openInst" data-id="${i.id}">Spravovat</button></div>
        </div>`).join('')}</div>`
      : `<div class="empty"><p>Zatím tu nemáš žádnou instanci.</p><button class="btn primary" data-act="newInstance">Vytvořit první instanci</button></div>`);
}

async function viewInstance(v) {
  const i = inst(S.instId);
  if (!i) { S.view = 'library'; return render(); }
  const tabs = [['mod', 'Mody'], ['resourcepack', 'Resource packy'], ['shader', 'Shadery'], ['log', 'Log']];
  let body = '';
  if (S.tab === 'log') {
    body = `<pre class="log" id="logbox">${esc((S.logs[i.id] || []).join('\n')) || 'Log je zatím prázdný.'}</pre>`;
  } else {
    const items = S.content.filter((c) => c.type === S.tab);
    const noMods = S.tab === 'mod' && i.loader === 'vanilla';
    body = (noMods ? `<p class="muted">Vanilla instance nepodporuje mody. Vytvoř si novou instanci s Fabricem nebo Quiltem.</p>` : `
      <div class="row" style="margin-bottom:14px">
        <button class="btn primary" data-act="findOnModrinth">⌕ Najít mody</button>
        <button class="btn" data-act="addLocal">+ Přidat soubor z počítače</button>
      </div>` +
      (items.length ? `<div class="list">${items.map((c) => `
        <div class="item ${c.enabled ? '' : 'off'}">
          <input type="checkbox" ${c.enabled ? 'checked' : ''} data-change="toggle" data-file="${esc(c.file)}" title="Zapnout / vypnout">
          <div class="grow"><div>${esc(c.title || c.file.replace(/\.disabled$/, ''))}</div>
            <div class="muted small">${esc(c.file.replace(/\.disabled$/, ''))} · ${fmtSize(c.size)}</div></div>
          <button class="btn sm danger" data-act="removeContent" data-file="${esc(c.file)}">Odebrat</button>
        </div>`).join('')}</div>` : `<div class="empty">Nic tu zatím není.</div>`));
  }
  v.innerHTML = `
    <div class="head"><div><button class="btn sm" data-act="nav" data-view="library">← Zpět</button></div>
      <div class="row">${playButton(i.id)}
        <button class="btn" data-act="folder">Otevřít složku</button>
        <button class="btn danger" data-act="deleteInst">Smazat</button></div></div>
    <div class="row" style="margin-bottom:18px"><div class="avatar">${esc(i.name.charAt(0).toUpperCase())}</div>
      <div><h1>${esc(i.name)}</h1><div class="muted">Minecraft ${esc(i.mc)} · ${LOADERS[i.loader]}</div></div></div>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${S.tab === k ? 'active' : ''}" data-act="tab" data-tab="${k}">${n}</button>`).join('')}</div>
    ${body}`;
  const lb = $('#logbox');
  if (lb) lb.scrollTop = lb.scrollHeight;
}

function viewDiscover(v) {
  const list = S.data.instances;
  if (!list.length) {
    v.innerHTML = `<div class="head"><h1>Objevit</h1></div><div class="empty"><p>Nejdřív vytvoř instanci, do které se budou mody instalovat.</p>
      <button class="btn primary" data-act="newInstance">+ Nová instance</button></div>`;
    return;
  }
  if (!inst(D.instId)) D.instId = list[0].id;
  v.innerHTML = `<div class="head"><h1>Objevit mody</h1>
      <div class="row"><button class="btn ${D.source === 'modrinth' ? 'primary' : ''}" data-act="dSource" data-source="modrinth">Modrinth</button>
      <button class="btn ${D.source === 'curseforge' ? 'primary' : ''}" data-act="dSource" data-source="curseforge">CurseForge</button></div></div>
    <div class="controls">
      <select data-change="dInst" title="Cílová instance">${list.map((i) => `<option value="${i.id}" ${i.id === D.instId ? 'selected' : ''}>${esc(i.name)} (${esc(i.mc)}, ${LOADERS[i.loader]})</option>`).join('')}</select>
      <select data-change="dIndex"><option value="relevance">Relevance</option><option value="downloads">Stažení</option><option value="newest">Nejnovější</option><option value="updated">Aktualizované</option></select>
    </div>
    <div class="tabs">${Object.entries(TYPES).map(([k, n]) => `<button class="tab ${D.type === k ? 'active' : ''}" data-act="dType" data-type="${k}">${n}</button>`).join('')}</div>
    <div class="controls"><input type="search" id="dq" placeholder="Hledat…" value="${esc(D.query)}"></div>
    <div class="results" id="results"></div>`;
  $('[data-change=dIndex]').value = D.index;
  $('#dq').addEventListener('input', (e) => {
    D.query = e.target.value;
    clearTimeout(D.timer);
    D.timer = setTimeout(runSearch, 350);
  });
  runSearch();
}

const runSearch = safe(async () => {
  const box = $('#results');
  if (!box) return;
  const seq = ++D.seq;
  box.innerHTML = `<p class="muted">Hledám…</p>`;
  let res;
  try {
    res = await call(D.source === 'curseforge' ? 'curse:search' : 'modrinth:search', { query: D.query, type: D.type, instanceId: D.instId, index: D.index });
  } catch { if (seq === D.seq && $('#results')) $('#results').innerHTML = `<p class="muted">Vyhledávání se nezdařilo.</p>`; return; }
  if (seq !== D.seq || !$('#results')) return;
  box.innerHTML = res.hits.length ? res.hits.map((h) => `
    <div class="res">
      ${h.icon ? `<img class="icon" src="${esc(h.icon)}" alt="" loading="lazy">` : `<div class="icon"></div>`}
      <div class="grow" style="flex:1;min-width:0"><div><b>${esc(h.title)}</b> <span class="muted small">od ${esc(h.author)} · ${fmtNum(h.downloads)} stažení</span></div>
        <div class="muted">${esc(h.description)}</div></div>
      ${h.installed ? `<button class="btn" disabled>Nainstalováno</button>` : `<button class="btn primary" data-act="install" data-pid="${esc(h.id)}">Instalovat</button>`}
    </div>`).join('') : `<p class="muted">Nic nenalezeno pro tuto verzi Minecraftu a loader.</p>`;
});

async function viewSkins(v) {
  v.innerHTML = `<div class="head"><h1>Skiny</h1>
    <div class="row"><button class="btn" data-act="importNick">Importovat podle nicku</button>
    <button class="btn primary" data-act="addSkin">+ Nahrát PNG</button></div></div>
    <div class="card preview" id="curCard"><canvas id="curSkin" width="96" height="192"></canvas>
      <div><h2>Aktuální skin</h2><div id="curInfo" class="muted">Načítám…</div></div></div>
    <h2 style="margin-top:26px">Moje skiny</h2>
    <div class="skin-grid" id="skinGrid"></div>`;
  S.skinLib = await call('skin:list').catch(() => []);
  const grid = $('#skinGrid');
  if (!grid) return;
  grid.innerHTML = S.skinLib.length ? S.skinLib.map((s) => `
    <div class="card skin"><canvas data-skin="${s.id}"></canvas>
      <div><b>${esc(s.name)}</b></div>
      <select data-change="skinVariant" data-id="${s.id}"><option value="classic" ${s.variant === 'classic' ? 'selected' : ''}>Classic (Steve)</option><option value="slim" ${s.variant === 'slim' ? 'selected' : ''}>Slim (Alex)</option></select>
      <div class="row"><button class="btn primary sm" data-act="applySkin" data-id="${s.id}">Použít</button>
      <button class="btn danger sm" data-act="deleteSkin" data-id="${s.id}">Smazat</button></div>
    </div>`).join('') : `<div class="empty" style="grid-column:1/-1">Zatím žádné skiny. Nahraj PNG (64×64) nebo importuj skin podle nicku.</div>`;
  S.skinLib.forEach((s) => {
    const c = $(`canvas[data-skin="${s.id}"]`);
    if (c && s.dataUrl) drawSkin(c, s.dataUrl, s.variant === 'slim', 5);
  });
  call('skin:current').then((cur) => {
    if (S.view !== 'skins') return;
    S.currentSkin = cur;
    const info = $('#curInfo');
    if (!info) return;
    if (cur.offline) info.innerHTML = 'Používáš offline účet, takže změna skinu na serverech není možná. Pro změnu skinu se přihlas Microsoft účtem v záložce Účet.';
    else {
      info.innerHTML = `${esc(cur.name)} · ${cur.variant === 'slim' ? 'Slim' : 'Classic'}`;
      if (cur.url) drawSkin($('#curSkin'), cur.url, cur.variant === 'slim', 6);
    }
  }).catch(() => { const i = $('#curInfo'); if (i) i.textContent = 'Aktuální skin se nepodařilo načíst.'; });
}

function viewAccount(v) {
  const a = S.data.account;
  const s = S.data.settings;
  v.innerHTML = `<div class="head"><h1>Účet a nastavení</h1></div>
    <div class="card" style="max-width:560px;margin-bottom:18px">
      <h2>Účet</h2>
      ${a ? `<p><b>${esc(a.name)}</b> <span class="tag">${a.type === 'microsoft' ? 'Microsoft' : 'Offline'}</span></p>
        <button class="btn danger" data-act="logout">Odhlásit</button>`
        : `<p class="muted">Pro hraní na online serverech a změnu skinu potřebuješ Microsoft účet s Minecraftem. Offline režim funguje na singleplayer a offline servery.</p>
        <div class="row"><button class="btn primary" data-act="msLogin">Přihlásit přes Microsoft</button></div>
        <label>Nebo offline nick</label>
        <div class="row"><input id="offName" placeholder="Steve" maxlength="16"><button class="btn" data-act="offLogin">Použít offline</button></div>`}
    </div>
    <div class="card" style="max-width:560px">
      <h2>Nastavení hry</h2>
      <label>Maximální paměť: <b id="ramVal">${(s.maxRam / 1024).toFixed(1)} GB</b></label>
      <input type="range" id="ram" min="1024" max="16384" step="512" value="${s.maxRam}">
      <label>Cesta k Javě (prázdné = automaticky stáhne správnou verzi)</label>
      <input id="java" placeholder="např. C:\\Program Files\\Java\\bin\\javaw.exe" value="${esc(s.javaPath)}" style="width:100%">
      <label>CurseForge API klíč (zdarma na console.curseforge.com, potřebný jen pro CurseForge)</label>
      <input id="cfkey" type="password" placeholder="$2a$10$..." value="${esc(s.curseKey || '')}" style="width:100%">
      <div class="row" style="margin-top:16px"><button class="btn primary" data-act="saveSettings">Uložit</button></div>
    </div>`;
  $('#ram').addEventListener('input', (e) => { $('#ramVal').textContent = (e.target.value / 1024).toFixed(1) + ' GB'; });
}

function renderStatus() {
  const bar = $('#statusbar');
  const parts = [];
  for (const [id, st] of Object.entries(S.status)) {
    const i = inst(id);
    if (!i) continue;
    if (st === 'starting') {
      const p = S.progress[id] || { text: 'Připravuji…', pct: null };
      parts.push(`<span><b>${esc(i.name)}</b>: ${esc(p.text)}</span><div class="bar ${p.pct == null ? 'ind' : ''}"><i data-w="${p.pct ?? 40}"></i></div>`);
    } else if (st === 'running') {
      parts.push(`<span><span class="dot"></span>${esc(i.name)} běží</span>`);
    }
  }
  bar.innerHTML = parts.length ? parts.join('') : `<span>Připraveno</span>`;
  $$('[data-w]', bar).forEach((el) => { el.style.width = el.dataset.w + '%'; });
}

/* ------------------------------------------------------------ akce */
const actions = {
  nav: safe(async (d) => {
    S.view = d.view;
    render();
  }),
  closeModal,
  okModal: () => modalOk && modalOk(),

  newInstance: safe(async () => {
    if (!S.versions) S.versions = await call('versions:list');
    openModal('Nová instance', `
      <label>Název</label><input id="n-name" placeholder="Moje survival" maxlength="40">
      <label>Verze Minecraftu</label><select id="n-mc">${S.versions.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
      <label>Loader</label><select id="n-loader"><option value="fabric">Fabric (mody)</option><option value="quilt">Quilt (mody)</option><option value="vanilla">Vanilla (bez modů)</option></select>`,
      'Vytvořit', safe(async () => {
        const i = await call('instance:create', { name: $('#n-name').value, mc: $('#n-mc').value, loader: $('#n-loader').value });
        closeModal();
        await reload();
        S.instId = i.id; S.tab = 'mod'; S.content = [];
        S.view = 'instance';
        render();
        toast('Instance vytvořena.');
      }));
  }),

  openInst: safe(async (d) => {
    S.instId = d.id; S.tab = 'mod';
    S.logs[d.id] = await call('instance:log', d.id);
    S.content = await call('content:list', d.id);
    S.view = 'instance';
    render();
  }),

  play: safe(async (d) => {
    S.status[d.id] = 'starting';
    S.progress[d.id] = { text: 'Připravuji…', pct: null };
    render();
    try { await call('instance:launch', d.id); } catch { /* stav aktualizuje událost */ }
  }),
  stop: safe(async (d) => { await call('instance:stop', d.id); }),
  folder: safe(async () => { await call('instance:folder', S.instId); }),

  deleteInst: () => {
    const i = inst(S.instId);
    openModal('Smazat instanci?', `<p class="muted">Instance „${esc(i.name)}“ včetně světů a modů bude trvale smazána.</p>`, 'Smazat', safe(async () => {
      await call('instance:delete', S.instId);
      closeModal(); await reload(); S.view = 'library'; render();
    }));
  },

  tab: safe(async (d) => {
    S.tab = d.tab;
    if (d.tab === 'log') S.logs[S.instId] = await call('instance:log', S.instId);
    render();
  }),

  addLocal: safe(async () => {
    const n = await call('content:addLocal', { id: S.instId, type: S.tab });
    if (n) toast(`Přidáno souborů: ${n}`);
    S.content = await call('content:list', S.instId); render();
  }),

  removeContent: safe(async (d) => {
    await call('content:remove', { id: S.instId, type: S.tab, file: d.file });
    await reload();
    S.content = await call('content:list', S.instId); render();
  }),

  findOnModrinth: () => { D.instId = S.instId; D.type = S.tab === 'log' ? 'mod' : S.tab; S.view = 'discover'; render(); },

  dType: (d) => { D.type = d.type; render(); },
  dSource: (d) => { D.source = d.source; render(); },

  install: safe(async (d, el) => {
    el.disabled = true; el.textContent = 'Instaluji…';
    try {
      const names = await call(D.source === 'curseforge' ? 'curse:install' : 'modrinth:install', { instanceId: D.instId, projectId: d.pid });
      toast('Nainstalováno: ' + names.join(', '));
      el.textContent = 'Nainstalováno';
      await reload();
    } catch { el.disabled = false; el.textContent = 'Instalovat'; }
  }),

  msLogin: safe(async (d, el) => {
    el.disabled = true; el.textContent = 'Čekám na přihlášení…';
    try { await call('account:microsoft'); await reload(); toast('Přihlášeno.'); } finally { render(); }
  }),
  offLogin: safe(async () => { await call('account:offline', $('#offName').value); await reload(); render(); }),
  logout: safe(async () => { await call('account:logout'); await reload(); render(); }),
  saveSettings: safe(async () => {
    await call('settings:save', { maxRam: $('#ram').value, javaPath: $('#java').value, curseKey: $('#cfkey').value });
    await reload(); toast('Nastavení uloženo.');
  }),

  addSkin: safe(async () => { const s = await call('skin:add'); if (s) { toast('Skin přidán.'); render(); } }),
  importNick: () => openModal('Importovat skin', `<label>Nick hráče</label><input id="i-nick" maxlength="16" placeholder="Notch">`, 'Importovat', safe(async () => {
    await call('skin:importName', $('#i-nick').value); closeModal(); toast('Skin importován.'); render();
  })),
  applySkin: safe(async (d, el) => {
    el.disabled = true; el.textContent = 'Nahrávám…';
    try { await call('skin:apply', d.id); toast('Skin byl změněn. Ve hře se projeví po novém připojení.'); render(); }
    catch { el.disabled = false; el.textContent = 'Použít'; }
  }),
  deleteSkin: safe(async (d) => { await call('skin:delete', d.id); render(); }),
};

const changes = {
  toggle: safe(async (d) => {
    await call('content:toggle', { id: S.instId, type: S.tab, file: d.file });
    S.content = await call('content:list', S.instId); render();
  }),
  dInst: (d, el) => { D.instId = el.value; runSearch(); },
  dIndex: (d, el) => { D.index = el.value; runSearch(); },
  skinVariant: safe(async (d, el) => {
    await call('skin:update', { id: d.id, variant: el.value });
    const s = S.skinLib.find((x) => x.id === d.id);
    if (s) { s.variant = el.value; const c = $(`canvas[data-skin="${s.id}"]`); if (c && s.dataUrl) drawSkin(c, s.dataUrl, el.value === 'slim', 5); }
  }),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (fn) fn(el.dataset, el);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el.dataset, el);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && $('#modal') && e.target.tagName === 'INPUT') modalOk && modalOk();
  if (e.key === 'Escape') closeModal();
});

/* ------------------------------------------------------------ události z main procesu */
window.api.on('launch:progress', ({ id, text, pct }) => {
  S.progress[id] = { text, pct };
  renderStatus();
});
window.api.on('launch:state', ({ id, status, code }) => {
  if (status === 'stopped') {
    delete S.status[id]; delete S.progress[id];
    if (code && code !== 0) toast('Hra skončila s chybou (kód ' + code + '). Podívej se do logu instance.', true);
  } else S.status[id] = status;
  if (S.view === 'library' || S.view === 'instance') {
    if (!(S.view === 'instance' && S.tab === 'log')) render(); else renderStatus();
  } else renderStatus();
});
window.api.on('launch:log', ({ id, line }) => {
  (S.logs[id] = S.logs[id] || []).push(line);
  if (S.logs[id].length > 600) S.logs[id].shift();
  if (S.view === 'instance' && S.instId === id && S.tab === 'log') {
    const lb = $('#logbox');
    if (lb) { lb.textContent += (lb.textContent === 'Log je zatím prázdný.' ? '' : '\n') + line; lb.scrollTop = lb.scrollHeight; }
  }
});

(async function init() {
  await reload().catch(() => {});
  (S.data.running || []).forEach((id) => { S.status[id] = 'running'; });
  render();
})();
