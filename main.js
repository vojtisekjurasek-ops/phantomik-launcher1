'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const { execFile } = require('child_process');
const { Client } = require('minecraft-launcher-core');

const UA = 'PhantomikLauncher/1.0 (hobby project)';
const TYPE_DIRS = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' };
const LOADER_NAMES = { fabric: 'Fabric', quilt: 'Quilt' };

let win = null;
let state = null;
const running = new Map(); // id -> { proc }
const logs = new Map(); // id -> string[]

/* ------------------------------------------------------------------ cesty */
const DATA = () => app.getPath('userData');
const P = {
  root: () => path.join(DATA(), 'minecraft'),
  instances: () => path.join(DATA(), 'instances'),
  skins: () => path.join(DATA(), 'skins'),
  java: () => path.join(DATA(), 'java'),
  state: () => path.join(DATA(), 'state.json'),
};
const instDir = (id) => path.join(P.instances(), id);

/* ------------------------------------------------------------------ stav */
const defaults = () => ({
  instances: [],
  account: null,
  skins: [],
  settings: { javaPath: '', maxRam: 4096, curseKey: '' },
});

async function loadState() {
  try {
    const raw = JSON.parse(await fsp.readFile(P.state(), 'utf8'));
    state = { ...defaults(), ...raw };
    state.settings = { ...defaults().settings, ...(raw.settings || {}) };
  } catch {
    state = defaults();
  }
}

async function saveState() {
  await fsp.mkdir(DATA(), { recursive: true });
  const tmp = P.state() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(state, null, 2));
  await fsp.rename(tmp, P.state());
}

function publicState() {
  const acc = state.account ? { type: state.account.type, name: state.account.name, uuid: state.account.uuid } : null;
  return {
    instances: state.instances,
    account: acc,
    settings: state.settings,
    skins: state.skins,
    running: [...running.keys()],
  };
}

const getInst = (id) => {
  const inst = state.instances.find((i) => i.id === id);
  if (!inst) throw new Error('Instance neexistuje.');
  return inst;
};

const safeName = (n) => {
  const b = path.basename(String(n));
  if (b !== n || !b) throw new Error('Neplatný název souboru.');
  return b;
};

function emit(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function addLog(id, line) {
  const arr = logs.get(id) || [];
  arr.push(String(line));
  if (arr.length > 600) arr.splice(0, arr.length - 600);
  logs.set(id, arr);
  emit('launch:log', { id, line: String(line) });
}

/* ------------------------------------------------------------------ HTTP */
async function getJson(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers } });
  if (!r.ok) throw new Error(`Chyba ${r.status} při načítání ${new URL(url).hostname}`);
  return r.json();
}

async function download(url, dest, onProgress) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok || !r.body) throw new Error(`Stahování selhalo (${r.status}): ${new URL(url).hostname}`);
  const total = Number(r.headers.get('content-length')) || 0;
  let got = 0;
  let last = 0;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  const src = Readable.fromWeb(r.body);
  src.on('data', (c) => {
    got += c.length;
    const now = Date.now();
    if (onProgress && now - last > 200) {
      last = now;
      onProgress(got, total);
    }
  });
  await pipeline(src, fs.createWriteStream(tmp));
  await fsp.rename(tmp, dest);
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1024 * 1024 * 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} selhal: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

/* ------------------------------------------------------------------ verze MC */
let manifestCache = null;
async function getManifest() {
  if (!manifestCache || Date.now() - manifestCache.at > 10 * 60 * 1000) {
    const data = await getJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    manifestCache = { at: Date.now(), data };
  }
  return manifestCache.data;
}

async function getJavaMajor(mc) {
  const m = await getManifest();
  const v = m.versions.find((x) => x.id === mc);
  if (!v) return 17;
  const j = await getJson(v.url);
  return (j.javaVersion && j.javaVersion.majorVersion) || 8;
}

/* ------------------------------------------------------------------ Java */
async function findJavaBin(dir) {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try {
      ents = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name === exe && path.basename(d) === 'bin') return p;
    }
  }
  return null;
}

async function ensureJava(major, onProgress) {
  const dir = path.join(P.java(), String(major));
  let bin = await findJavaBin(dir);
  if (bin) return bin;

  const osName = { win32: 'windows', linux: 'linux', darwin: 'mac' }[process.platform];
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  if (!osName) throw new Error('Tento systém nepodporuje automatické stažení Javy. Nastav cestu k Javě v Účtu.');

  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/${osName}/${arch}/jre/hotspot/normal/eclipse`;
  const archive = path.join(P.java(), `jre-${major}.${osName === 'windows' ? 'zip' : 'tar.gz'}`);
  await download(url, archive, onProgress);
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  await run('tar', ['-xf', archive, '-C', dir]);
  await fsp.rm(archive, { force: true });
  bin = await findJavaBin(dir);
  if (!bin) throw new Error('Java se po rozbalení nepodařilo najít.');
  if (process.platform !== 'win32') await fsp.chmod(bin, 0o755).catch(() => {});
  return bin;
}

/* ------------------------------------------------------------------ Fabric / Quilt */
const loadersFor = (loader) => (loader === 'quilt' ? ['quilt', 'fabric'] : [loader]);

async function ensureLoaderProfile(inst) {
  const base = inst.loader === 'fabric' ? 'https://meta.fabricmc.net/v2/versions/loader' : 'https://meta.quiltmc.org/v3/versions/loader';
  if (inst.loaderId) {
    const f = path.join(P.root(), 'versions', inst.loaderId, inst.loaderId + '.json');
    if (fs.existsSync(f)) return inst.loaderId;
  }
  const list = await getJson(`${base}/${inst.mc}`);
  if (!Array.isArray(list) || !list.length) {
    throw new Error(`${LOADER_NAMES[inst.loader]} nepodporuje Minecraft ${inst.mc}.`);
  }
  const pick = list.find((x) => x.loader && !/-/.test(x.loader.version) && (x.loader.stable !== false)) || list[0];
  const lv = pick.loader.version;
  const profile = await getJson(`${base}/${inst.mc}/${lv}/profile/json`);
  const id = profile.id;
  const dir = path.join(P.root(), 'versions', id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, id + '.json'), JSON.stringify(profile));
  inst.loaderId = id;
  await saveState();
  return id;
}

/* ------------------------------------------------------------------ účty */
function offlineUuid(name) {
  const h = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = h.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const errText = (e) => (e && e.message) || (typeof e === 'string' ? e : JSON.stringify(e));

async function msSession() {
  if (!state.account || state.account.type !== 'microsoft') throw new Error('Potřebuješ Microsoft účet.');
  try {
    const { Auth } = require('msmc');
    const am = new Auth('select_account');
    const xbox = await am.refresh(state.account.refresh);
    const mc = await xbox.getMinecraft();
    try {
      state.account.refresh = xbox.save();
      await saveState();
    } catch { /* ignore */ }
    const mclc = mc.mclc();
    return { mclc, token: mclc.access_token };
  } catch (e) {
    throw new Error('Přihlášení k Microsoft účtu vypršelo, přihlas se znovu v záložce Účet. (' + errText(e) + ')');
  }
}

async function getAuthorization() {
  const a = state.account;
  if (a.type === 'offline') {
    return { access_token: a.uuid, client_token: a.uuid, uuid: a.uuid, name: a.name, user_properties: '{}', meta: { type: 'mojang', demo: false } };
  }
  return (await msSession()).mclc;
}

/* ------------------------------------------------------------------ spuštění hry */
async function launchInstance(id) {
  const inst = getInst(id);
  if (running.has(id)) throw new Error('Instance už běží.');
  if (!state.account) throw new Error('Nejdřív se přihlas v záložce Účet.');

  running.set(id, { proc: null });
  logs.set(id, []);
  emit('launch:state', { id, status: 'starting' });
  const stage = (text, pct) => emit('launch:progress', { id, text, pct: pct == null ? null : Math.max(0, Math.min(100, pct)) });

  try {
    stage('Přihlašování…');
    const authorization = await getAuthorization();

    let custom;
    if (inst.loader !== 'vanilla') {
      stage(`Instaluji ${LOADER_NAMES[inst.loader]}…`);
      custom = await ensureLoaderProfile(inst);
    }

    stage('Kontroluji Javu…');
    let javaPath = (state.settings.javaPath || '').trim();
    if (!javaPath) {
      const major = await getJavaMajor(inst.mc);
      javaPath = await ensureJava(major, (g, t) => stage(`Stahuji Javu ${major}…`, t ? (g / t) * 100 : null));
    }

    const dir = instDir(id);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.mkdir(P.root(), { recursive: true });

    const launcher = new Client();
    launcher.on('debug', (m) => addLog(id, m));
    launcher.on('data', (m) => addLog(id, m));
    launcher.on('progress', (e) => stage(`Stahuji ${e.type}…`, e.total ? (e.task / e.total) * 100 : null));
    launcher.on('close', (code) => {
      running.delete(id);
      addLog(id, `Hra skončila (kód ${code}).`);
      emit('launch:state', { id, status: 'stopped', code });
    });

    stage('Spouštím Minecraft…');
    const proc = await launcher.launch({
      authorization,
      root: P.root(),
      javaPath,
      version: { number: inst.mc, type: 'release', ...(custom ? { custom } : {}) },
      memory: { max: `${state.settings.maxRam || 4096}M`, min: '512M' },
      overrides: { gameDirectory: dir },
    });
    if (!proc) throw new Error('Hru se nepodařilo spustit, podívej se do logu instance.');

    running.set(id, { proc });
    inst.lastPlayed = Date.now();
    await saveState();
    proc.on('error', (e) => addLog(id, 'Chyba procesu: ' + e.message));
    emit('launch:state', { id, status: 'running' });
  } catch (e) {
    running.delete(id);
    addLog(id, 'Chyba: ' + errText(e));
    emit('launch:state', { id, status: 'stopped' });
    throw e;
  }
}

/* ------------------------------------------------------------------ obsah instancí */
async function listContent(id) {
  const inst = getInst(id);
  const out = [];
  for (const [type, dirName] of Object.entries(TYPE_DIRS)) {
    const dir = path.join(instDir(id), dirName);
    let files = [];
    try {
      files = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile()) continue;
      const base = f.name.replace(/\.disabled$/, '');
      if (!/\.(jar|zip)$/i.test(base)) continue;
      const st = await fsp.stat(path.join(dir, f.name));
      const meta = (inst.content || {})[base];
      out.push({ type, file: f.name, enabled: !f.name.endsWith('.disabled'), title: meta ? meta.title : null, size: st.size });
    }
  }
  return out.sort((a, b) => (a.title || a.file).localeCompare(b.title || b.file));
}

/* ------------------------------------------------------------------ Modrinth */
const MR = 'https://api.modrinth.com/v2';

async function installProject(instId, projectId, done = new Map()) {
  if (done.has(projectId)) return done;
  done.set(projectId, null);
  const inst = getInst(instId);
  const project = await getJson(`${MR}/project/${projectId}`);
  const type = project.project_type;
  if (!TYPE_DIRS[type]) throw new Error(`Typ „${type}“ zatím nepodporuji.`);
  if (type === 'mod' && inst.loader === 'vanilla') throw new Error('Vanilla instance nepodporuje mody. Vytvoř instanci s Fabricem nebo Quiltem.');

  const params = new URLSearchParams({ game_versions: JSON.stringify([inst.mc]) });
  if (type === 'mod') params.set('loaders', JSON.stringify(loadersFor(inst.loader)));
  const versions = await getJson(`${MR}/project/${projectId}/version?${params}`);
  if (!versions.length) throw new Error(`„${project.title}“ nemá verzi pro Minecraft ${inst.mc}${type === 'mod' ? ' / ' + LOADER_NAMES[inst.loader] : ''}.`);
  const v = versions.find((x) => x.version_type === 'release') || versions[0];
  const file = v.files.find((f) => f.primary) || v.files[0];
  const name = safeName(file.filename);
  const dest = path.join(instDir(instId), TYPE_DIRS[type], name);

  await download(file.url, dest);
  if (file.hashes && file.hashes.sha1) {
    const sha = crypto.createHash('sha1').update(await fsp.readFile(dest)).digest('hex');
    if (sha !== file.hashes.sha1) {
      await fsp.rm(dest, { force: true });
      throw new Error(`Kontrolní součet souboru „${name}“ nesedí, stahování zrušeno.`);
    }
  }
  inst.content = inst.content || {};
  inst.content[name] = { title: project.title, project_id: projectId, type };
  await saveState();
  done.set(projectId, project.title);

  if (type === 'mod') {
    for (const dep of v.dependencies || []) {
      if (dep.dependency_type === 'required' && dep.project_id) {
        await installProject(instId, dep.project_id, done);
      }
    }
  }
  return done;
}


/* ------------------------------------------------------------------ CurseForge */
const CF = 'https://api.curseforge.com/v1';
const CF_CLASS = { mod: 6, resourcepack: 12, shader: 6552 };
const CF_LOADER = { fabric: 4, quilt: 5 };

function cfHeaders() {
  const key = (state.settings.curseKey || '').trim();
  if (!key) throw new Error('Pro CurseForge vlož svůj API klíč v záložce Účet a nastavení (zdarma na console.curseforge.com).');
  return { 'x-api-key': key, Accept: 'application/json' };
}

async function cfGet(pathname, params) {
  const url = `${CF}${pathname}${params ? '?' + new URLSearchParams(params) : ''}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...cfHeaders() } });
  if (r.status === 401 || r.status === 403) throw new Error('CurseForge odmítl API klíč. Zkontroluj ho v nastavení.');
  if (!r.ok) throw new Error(`CurseForge vrátil chybu ${r.status}.`);
  return (await r.json()).data;
}

function cfTypeOf(mod) {
  return Object.keys(CF_CLASS).find((k) => CF_CLASS[k] === mod.classId) || null;
}

async function installCurse(instId, modId, done = new Map()) {
  modId = String(modId);
  if (done.has(modId)) return done;
  done.set(modId, null);
  const inst = getInst(instId);
  const mod = await cfGet(`/mods/${modId}`);
  const type = cfTypeOf(mod);
  if (!type) throw new Error(`Typ „${mod.name}“ zatím nepodporuji.`);
  if (type === 'mod' && inst.loader === 'vanilla') throw new Error('Vanilla instance nepodporuje mody. Vytvoř instanci s Fabricem nebo Quiltem.');

  const params = { gameVersion: inst.mc, pageSize: '10' };
  if (type === 'mod') params.modLoaderType = String(CF_LOADER[inst.loader]);
  let files = await cfGet(`/mods/${modId}/files`, params);
  files = files.filter((f) => f.releaseType === 1).concat(files.filter((f) => f.releaseType !== 1));
  if (!files.length) throw new Error(`„${mod.name}“ nemá verzi pro Minecraft ${inst.mc}${type === 'mod' ? ' / ' + LOADER_NAMES[inst.loader] : ''}.`);
  const f = files[0];
  if (!f.downloadUrl) throw new Error(`Autor „${mod.name}“ zakázal stahování mimo web CurseForge. Stáhni ho ručně a přidej přes „Přidat soubor z počítače“.`);
  const name = safeName(f.fileName);
  const dest = path.join(instDir(instId), TYPE_DIRS[type], name);
  await download(f.downloadUrl, dest);
  const sha = (f.hashes || []).find((h) => h.algo === 1);
  if (sha) {
    const got = crypto.createHash('sha1').update(await fsp.readFile(dest)).digest('hex');
    if (got !== sha.value) {
      await fsp.rm(dest, { force: true });
      throw new Error(`Kontrolní součet souboru „${name}“ nesedí, stahování zrušeno.`);
    }
  }
  inst.content = inst.content || {};
  inst.content[name] = { title: mod.name, project_id: modId, type, source: 'curseforge' };
  await saveState();
  done.set(modId, mod.name);

  if (type === 'mod') {
    for (const dep of f.dependencies || []) {
      if (dep.relationType === 3) await installCurse(instId, dep.modId, done);
    }
  }
  return done;
}

/* ------------------------------------------------------------------ skiny */
function validateSkinPng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) throw new Error('Soubor není platné PNG.');
  if (buf.length > 200 * 1024) throw new Error('Skin je příliš velký.');
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w !== 64 || (h !== 64 && h !== 32)) throw new Error(`Skin musí mít 64×64 (nebo 64×32) px, tenhle má ${w}×${h}.`);
}

const skinDataUrl = async (s) => {
  try {
    const b = await fsp.readFile(path.join(P.skins(), s.file));
    return 'data:image/png;base64,' + b.toString('base64');
  } catch {
    return null;
  }
};

async function addSkinBuffer(buf, name, variant) {
  validateSkinPng(buf);
  await fsp.mkdir(P.skins(), { recursive: true });
  const id = crypto.randomBytes(5).toString('hex');
  await fsp.writeFile(path.join(P.skins(), id + '.png'), buf);
  const s = { id, name: String(name).slice(0, 40) || 'Skin', variant: variant === 'slim' ? 'slim' : 'classic', file: id + '.png' };
  state.skins.push(s);
  await saveState();
  return s;
}

/* ------------------------------------------------------------------ IPC */
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      console.error(channel, e);
      return { ok: false, error: errText(e) };
    }
  });
}

function registerIpc() {
  handle('state:get', async () => publicState());

  handle('versions:list', async () => {
    const m = await getManifest();
    return m.versions.filter((v) => v.type === 'release').map((v) => v.id);
  });

  /* instance */
  handle('instance:create', async ({ name, mc, loader }) => {
    name = String(name || '').trim();
    if (!name) throw new Error('Zadej název instance.');
    if (!mc) throw new Error('Vyber verzi Minecraftu.');
    if (!['vanilla', 'fabric', 'quilt'].includes(loader)) throw new Error('Neznámý loader.');
    const inst = { id: crypto.randomBytes(4).toString('hex'), name: name.slice(0, 40), mc, loader, created: Date.now(), lastPlayed: null, content: {} };
    await fsp.mkdir(instDir(inst.id), { recursive: true });
    state.instances.push(inst);
    await saveState();
    return inst;
  });

  handle('instance:delete', async (id) => {
    getInst(id);
    if (running.has(id)) throw new Error('Instance právě běží.');
    await fsp.rm(instDir(id), { recursive: true, force: true });
    state.instances = state.instances.filter((i) => i.id !== id);
    await saveState();
  });

  handle('instance:folder', async (id) => {
    getInst(id);
    await fsp.mkdir(instDir(id), { recursive: true });
    await shell.openPath(instDir(id));
  });

  handle('instance:launch', (id) => launchInstance(id));

  handle('instance:stop', async (id) => {
    const r = running.get(id);
    if (r && r.proc) r.proc.kill();
  });

  handle('instance:log', async (id) => logs.get(id) || []);

  /* obsah */
  handle('content:list', (id) => listContent(id));

  handle('content:toggle', async ({ id, type, file }) => {
    getInst(id);
    if (!TYPE_DIRS[type]) throw new Error('Neplatný typ.');
    file = safeName(file);
    const dir = path.join(instDir(id), TYPE_DIRS[type]);
    const to = file.endsWith('.disabled') ? file.slice(0, -9) : file + '.disabled';
    await fsp.rename(path.join(dir, file), path.join(dir, to));
  });

  handle('content:remove', async ({ id, type, file }) => {
    const inst = getInst(id);
    if (!TYPE_DIRS[type]) throw new Error('Neplatný typ.');
    file = safeName(file);
    await fsp.rm(path.join(instDir(id), TYPE_DIRS[type], file), { force: true });
    if (inst.content) delete inst.content[file.replace(/\.disabled$/, '')];
    await saveState();
  });

  handle('content:addLocal', async ({ id, type }) => {
    getInst(id);
    if (!TYPE_DIRS[type]) throw new Error('Neplatný typ.');
    const res = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: type === 'mod' ? 'Mody (.jar)' : 'Balíčky (.zip)', extensions: [type === 'mod' ? 'jar' : 'zip'] }],
    });
    if (res.canceled) return 0;
    const dir = path.join(instDir(id), TYPE_DIRS[type]);
    await fsp.mkdir(dir, { recursive: true });
    for (const f of res.filePaths) await fsp.copyFile(f, path.join(dir, path.basename(f)));
    return res.filePaths.length;
  });

  /* Modrinth */
  handle('modrinth:search', async ({ query = '', type = 'mod', instanceId, offset = 0, index = 'relevance' }) => {
    const facets = [[`project_type:${type}`]];
    let inst = null;
    if (instanceId) {
      inst = getInst(instanceId);
      facets.push([`versions:${inst.mc}`]);
      if (type === 'mod' && inst.loader !== 'vanilla') facets.push(loadersFor(inst.loader).map((l) => `categories:${l}`));
    }
    const qs = new URLSearchParams({ query, facets: JSON.stringify(facets), limit: '20', offset: String(offset), index });
    const d = await getJson(`${MR}/search?${qs}`);
    const installed = new Set(Object.values((inst && inst.content) || {}).map((c) => c.project_id));
    return {
      total: d.total_hits,
      hits: d.hits.map((h) => ({
        id: h.project_id, title: h.title, description: h.description, icon: h.icon_url,
        downloads: h.downloads, author: h.author, type: h.project_type, installed: installed.has(h.project_id),
      })),
    };
  });


  handle('curse:search', async ({ query = '', type = 'mod', instanceId, index = 'relevance' }) => {
    const inst = instanceId ? getInst(instanceId) : null;
    const params = { gameId: '432', classId: String(CF_CLASS[type]), searchFilter: query, pageSize: '20', sortOrder: 'desc', sortField: { relevance: '1', downloads: '6', newest: '11', updated: '3' }[index] || '1' };
    if (inst) {
      params.gameVersion = inst.mc;
      if (type === 'mod' && inst.loader !== 'vanilla') params.modLoaderType = String(CF_LOADER[inst.loader]);
    }
    if (!query) params.sortField = params.sortField === '1' ? '2' : params.sortField;
    const data = await cfGet('/mods/search', params);
    const installed = new Set(Object.values((inst && inst.content) || {}).map((c) => String(c.project_id)));
    return {
      total: data.length,
      hits: data.map((m) => ({
        id: String(m.id), title: m.name, description: m.summary, icon: m.logo && m.logo.thumbnailUrl,
        downloads: m.downloadCount, author: (m.authors && m.authors[0] && m.authors[0].name) || '', type,
        installed: installed.has(String(m.id)),
      })),
    };
  });

  handle('curse:install', async ({ instanceId, projectId }) => {
    const done = await installCurse(instanceId, projectId);
    return [...done.values()].filter(Boolean);
  });

  handle('modrinth:install', async ({ instanceId, projectId }) => {
    const done = await installProject(instanceId, projectId);
    return [...done.values()].filter(Boolean);
  });

  /* účet */
  handle('account:offline', async (name) => {
    name = String(name || '').trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) throw new Error('Nick musí mít 3–16 znaků (písmena, čísla, podtržítko).');
    state.account = { type: 'offline', name, uuid: offlineUuid(name) };
    await saveState();
    return publicState().account;
  });

  handle('account:microsoft', async () => {
    try {
      const { Auth } = require('msmc');
      const am = new Auth('select_account');
      const xbox = await am.launch('electron');
      const mc = await xbox.getMinecraft();
      const a = mc.mclc();
      state.account = { type: 'microsoft', name: a.name, uuid: a.uuid, refresh: xbox.save() };
      await saveState();
      return publicState().account;
    } catch (e) {
      const t = errText(e);
      if (/cancel|closed/i.test(t)) throw new Error('Přihlášení bylo zrušeno.');
      if (/game|own|license/i.test(t)) throw new Error('Tento Microsoft účet nevlastní Minecraft Java Edition.');
      throw new Error('Přihlášení se nezdařilo: ' + t);
    }
  });

  handle('account:logout', async () => {
    state.account = null;
    await saveState();
  });

  handle('settings:save', async (s) => {
    state.settings = {
      javaPath: String(s.javaPath || '').trim(),
      maxRam: Math.max(1024, Math.min(32768, Number(s.maxRam) || 4096)),
      curseKey: String(s.curseKey || '').trim(),
    };
    await saveState();
    return state.settings;
  });

  /* skiny */
  handle('skin:list', async () => {
    const out = [];
    for (const s of state.skins) out.push({ ...s, dataUrl: await skinDataUrl(s) });
    return out;
  });

  handle('skin:add', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Skin (PNG)', extensions: ['png'] }] });
    if (res.canceled) return null;
    const f = res.filePaths[0];
    return addSkinBuffer(await fsp.readFile(f), path.basename(f, path.extname(f)), 'classic');
  });

  handle('skin:importName', async (nick) => {
    nick = String(nick || '').trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(nick)) throw new Error('Neplatný nick.');
    const prof = await getJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(nick)}`);
    const full = await getJson(`https://sessionserver.mojang.com/session/minecraft/profile/${prof.id}`);
    const prop = (full.properties || []).find((p) => p.name === 'textures');
    if (!prop) throw new Error('Hráč nemá skin.');
    const tex = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'));
    const sk = tex.textures && tex.textures.SKIN;
    if (!sk) throw new Error('Hráč nemá vlastní skin.');
    if (new URL(sk.url).hostname !== 'textures.minecraft.net') throw new Error('Neočekávaná adresa skinu.');
    const r = await fetch(sk.url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error('Skin se nepodařilo stáhnout.');
    const variant = sk.metadata && sk.metadata.model === 'slim' ? 'slim' : 'classic';
    return addSkinBuffer(Buffer.from(await r.arrayBuffer()), full.name, variant);
  });

  handle('skin:update', async ({ id, name, variant }) => {
    const s = state.skins.find((x) => x.id === id);
    if (!s) throw new Error('Skin neexistuje.');
    if (name != null) s.name = String(name).slice(0, 40) || s.name;
    if (variant) s.variant = variant === 'slim' ? 'slim' : 'classic';
    await saveState();
  });

  handle('skin:delete', async (id) => {
    const s = state.skins.find((x) => x.id === id);
    if (!s) return;
    await fsp.rm(path.join(P.skins(), s.file), { force: true });
    state.skins = state.skins.filter((x) => x.id !== id);
    await saveState();
  });

  handle('skin:current', async () => {
    if (!state.account || state.account.type !== 'microsoft') return { offline: true };
    const { token } = await msSession();
    const prof = await getJson('https://api.minecraftservices.com/minecraft/profile', { Authorization: `Bearer ${token}` });
    const sk = (prof.skins || []).find((s) => s.state === 'ACTIVE') || (prof.skins || [])[0];
    return { name: prof.name, url: sk ? sk.url : null, variant: sk && sk.variant === 'SLIM' ? 'slim' : 'classic' };
  });

  handle('skin:apply', async (id) => {
    if (!state.account || state.account.type !== 'microsoft') {
      throw new Error('Změna skinu funguje jen s přihlášeným Microsoft účtem. Offline účet nemá skin na serverech Mojangu.');
    }
    const s = state.skins.find((x) => x.id === id);
    if (!s) throw new Error('Skin neexistuje.');
    const { token } = await msSession();
    const buf = await fsp.readFile(path.join(P.skins(), s.file));
    const fd = new FormData();
    fd.append('variant', s.variant);
    fd.append('file', new Blob([buf], { type: 'image/png' }), 'skin.png');
    const r = await fetch('https://api.minecraftservices.com/minecraft/profile/skins', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA },
      body: fd,
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error(`Mojang odmítl skin (${r.status}). ${t.slice(0, 160)}`);
    }
  });
}

/* ------------------------------------------------------------------ okno */
function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 920,
    minHeight: 600,
    backgroundColor: '#16181c',
    title: 'Phantomíkův launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

app.whenReady().then(async () => {
  await loadState();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const r of running.values()) if (r.proc) r.proc.kill();
  if (process.platform !== 'darwin') app.quit();
});
