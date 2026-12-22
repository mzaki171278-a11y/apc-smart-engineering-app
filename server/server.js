/* =====================================================================
   APC Smart Engineering – local server
   Runs the application on this computer (http://localhost:8080).
   No extra packages: Node.js 22.13 or newer is enough.
     - the pages are served from the "app" folder
     - all data is kept in the "data" folder:
         data/apc.db       the database (SQLite)
         data/files/       uploaded files and photos
         data/backups/     backups (.tar.gz: database + files)
   Start:  node server/server.js          (or the start-… file)
   Options (environment): PORT=8080, HOST=127.0.0.1 (0.0.0.0 = other
   computers on the office network can open it too), NO_BROWSER=1
   ===================================================================== */
'use strict';
process.removeAllListeners('warning');
process.on('warning', w => { if (w.name !== 'ExperimentalWarning') console.warn(w); });

const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error(`\nNode.js ${process.versions.node} is too old. Install Node.js 22.13 or newer (LTS) from https://nodejs.org and start again.\n`);
  process.exit(1);
}

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.existsSync(path.join(ROOT, 'app', 'index.html')) ? path.join(ROOT, 'app') : ROOT;
const DATA = path.resolve(process.env.APC_DATA || path.join(ROOT, 'data'));
const FILES = path.join(DATA, 'files');
const BACKUPS = path.join(DATA, 'backups');
for (const d of [DATA, FILES, BACKUPS]) fs.mkdirSync(d, { recursive: true });

/* Restore:  node server/server.js --restore path/to/apc-backup-….tar.gz
   The current data is kept in data/before-restore-<date>/ first. */
if (process.argv[2] === '--restore') {
  const src = process.argv[3];
  if (!src || !fs.existsSync(src)) { console.error('\nGive the backup file: node server/server.js --restore apc-backup-….tar.gz\n'); process.exit(1); }
  let tar; try { tar = zlib.gunzipSync(fs.readFileSync(src)); } catch { console.error('\nThis is not an APC backup file.\n'); process.exit(1); }
  const entries = [];
  for (let o = 0; o + 512 <= tar.length;) {
    const h = tar.subarray(o, o + 512); if (h.every(b => b === 0)) break;
    const cut = b => b.toString('utf8').replace(/\0.*$/s, '');
    const prefix = cut(h.subarray(345, 500)), name = (prefix ? prefix + '/' : '') + cut(h.subarray(0, 100));
    const size = parseInt(cut(h.subarray(124, 136)).trim() || '0', 8);
    entries.push({ name, data: tar.subarray(o + 512, o + 512 + size) }); o += 512 + Math.ceil(size / 512) * 512;
  }
  if (!entries.some(e => e.name === 'apc.db')) { console.error('\nThis is not an APC backup file.\n'); process.exit(1); }
  const keep = path.join(DATA, 'before-restore-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
  fs.mkdirSync(keep);
  for (const f of ['apc.db', 'apc.db-wal', 'apc.db-shm', 'files']) if (fs.existsSync(path.join(DATA, f))) fs.renameSync(path.join(DATA, f), path.join(keep, f));
  fs.mkdirSync(FILES, { recursive: true });
  for (const e of entries) {
    const out = path.resolve(DATA, e.name);
    if (!(e.name === 'apc.db' || out.startsWith(FILES + path.sep))) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, e.data);
  }
  console.log(`\nBackup restored. The data you had before is kept in:\n  ${keep}\nStart the application again.\n`);
  process.exit(0);
}

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8080;
/* Behind a web server on the internet (TRUST_PROXY=1): read the visitor's address from it and send the sign-in cookie over https only. */
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const clientIp = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress || '';
const cookieFlags = req => 'HttpOnly; SameSite=Lax; Path=/' + (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');
const DUE_SOON_DAYS = 30;
const KEEP_BACKUPS = 14;

/* ------------------------------------------------------------------ database */
const db = new DatabaseSync(path.join(DATA, 'apc.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, reference TEXT, name TEXT NOT NULL, status TEXT DEFAULT 'active',
  client TEXT, siteName TEXT, location TEXT, voltage TEXT, switchgear TEXT, type TEXT, clientPO TEXT, startDate TEXT,
  plannedEnd TEXT, projectManager TEXT, progress INTEGER, image TEXT, completedAt TEXT, createdAt TEXT, updatedAt TEXT);
CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, pos INTEGER);
CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  folderId INTEGER REFERENCES folders(id) ON DELETE SET NULL, name TEXT, stored TEXT, size INTEGER, version INTEGER, uploadedBy TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS people(id INTEGER PRIMARY KEY, name TEXT NOT NULL, jobTitle TEXT, department TEXT, discipline TEXT,
  experienceYears INTEGER, specialties TEXT, email TEXT, phone TEXT, photo TEXT, cv TEXT, cvUpdatedAt TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS qualifications(id INTEGER PRIMARY KEY, personId INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  name TEXT, issuer TEXT, issuedOn TEXT, expiresOn TEXT, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS equipment(id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT, type TEXT, manufacturer TEXT, model TEXT,
  origin TEXT, unit TEXT, serialNumber TEXT, assetTag TEXT, status TEXT, calibrationDue TEXT, image TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS calibrations(id INTEGER PRIMARY KEY, equipmentId INTEGER NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  certificateNo TEXT, laboratory TEXT, calibratedOn TEXT, dueOn TEXT, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS equipment_documents(id INTEGER PRIMARY KEY, equipmentId INTEGER NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  name TEXT, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS project_team(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  personId INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, role TEXT, fromDate TEXT, toDate TEXT);
CREATE TABLE IF NOT EXISTS project_equipment(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  equipmentId INTEGER NOT NULL REFERENCES equipment(id) ON DELETE CASCADE, fromDate TEXT, toDate TEXT);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, status TEXT DEFAULT 'todo', progress INTEGER, assigneeId INTEGER REFERENCES people(id) ON DELETE SET NULL, dueDate TEXT);
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, who TEXT, what TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS test_templates(id INTEGER PRIMARY KEY, name TEXT, equipmentType TEXT, testType TEXT, version INTEGER, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS company_documents(id INTEGER PRIMARY KEY, name TEXT, category TEXT, version INTEGER, expiresOn TEXT, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, jobTitle TEXT,
  role TEXT DEFAULT 'user', passHash TEXT, tempPassword TEXT, mustChange INTEGER DEFAULT 1, photo TEXT, createdAt TEXT, lastLoginAt TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, createdAt TEXT, lastSeen TEXT);
CREATE TABLE IF NOT EXISTS quotations(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, number TEXT,
  date TEXT, validUntil TEXT, clientName TEXT, clientContact TEXT, clientAddress TEXT, subject TEXT, currency TEXT, vat REAL, discount REAL,
  items TEXT, terms TEXT, notes TEXT, status TEXT DEFAULT 'draft', preparedBy TEXT, createdAt TEXT, updatedAt TEXT);
CREATE TABLE IF NOT EXISTS contracts(id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, number TEXT,
  title TEXT, signedOn TEXT, startDate TEXT, endDate TEXT, value REAL, currency TEXT, status TEXT, stored TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS quotation_files(id INTEGER PRIMARY KEY, quotationId INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  name TEXT, stored TEXT, size INTEGER, uploadedBy TEXT, createdAt TEXT);
`);

const now = () => new Date().toISOString();
const all = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const setting = (k, d = '') => one('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v ?? ''));
const tx = fn => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

/* First start: load the APC equipment register (27 instruments, 30 units). */
if (setting('seeded') !== '1') {
  const seed = path.join(__dirname, 'equipment-seed.json');
  if (fs.existsSync(seed) && !one('SELECT 1 FROM equipment LIMIT 1')) {
    const st = db.prepare('INSERT INTO equipment(name,category,type,manufacturer,model,origin,unit,status,createdAt) VALUES(?,?,?,?,?,?,?,?,?)');
    tx(() => JSON.parse(fs.readFileSync(seed, 'utf8')).forEach(e =>
      st.run(e.name, e.category ?? null, e.type ?? null, e.manufacturer ?? null, e.model ?? null, e.origin ?? null, e.unit ?? null, 'Available', now())));
  }
  setSetting('seeded', '1');
}

/* ------------------------------------------------------------------ users */
const hashPass = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
const checkPass = (pw, stored) => { if (!stored) return false; const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pw), salt, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const tempPass = () => { const A = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (const b of crypto.randomBytes(8)) s += A[b % A.length]; return s.slice(0, 4) + '-' + s.slice(4); };
function createUser({ name, username, role = 'user', jobTitle = null, photo = null, temp = null }) {
  const t = temp || tempPass();
  const id = Number(run('INSERT INTO users(name,username,jobTitle,role,passHash,tempPassword,mustChange,photo,createdAt) VALUES(?,?,?,?,?,?,1,?,?)',
    name, username, jobTitle, role, hashPass(t), t, photo, now()).lastInsertRowid);
  return { id, tempPassword: t };
}
/* First start with users: the three people who use the application. */
if (!one('SELECT 1 FROM users LIMIT 1')) {
  let photo = null; const seedPhoto = path.join(__dirname, 'seed', 'mohamed-zaki.jpg');
  if (fs.existsSync(seedPhoto)) { const dir = crypto.randomBytes(8).toString('hex'); fs.mkdirSync(path.join(FILES, dir)); fs.copyFileSync(seedPhoto, path.join(FILES, dir, 'mohamed-zaki.jpg')); photo = dir + '/mohamed-zaki.jpg'; }
  tx(() => {
    const first = String(process.env.APC_FIRST_PASSWORD || '').trim(); // set by the cloud install, so the first sign-in needs no console
    createUser({ name: 'Mohamed Zaki', username: 'mohamed', role: 'admin', jobTitle: setting('userRole') || null, photo, temp: first.length >= 8 ? first : null });
    createUser({ name: 'Yehia Ghonemy', username: 'yehia' });
    createUser({ name: 'Ahmed Fathy', username: 'ahmed' });
  });
}
const userOut = u => u && { id: u.id, name: u.name, username: u.username, jobTitle: u.jobTitle, role: u.role, photoUrl: fileUrl(u.photo),
  mustChange: !!u.mustChange, lastLoginAt: u.lastLoginAt };
const SESSION_DAYS = 30;
const tokenHash = t => crypto.createHash('sha256').update(t).digest('hex');
function sessionUser(req) {
  const m = /(?:^|;\s*)apc_s=([a-f0-9]{64})/.exec(req.headers.cookie || ''); if (!m) return null;
  const h = tokenHash(m[1]);
  const s = one('SELECT s.lastSeen, u.* FROM sessions s JOIN users u ON u.id=s.userId WHERE s.token=?', h); if (!s) return null;
  if (Date.now() - Date.parse(s.lastSeen) > SESSION_DAYS * 864e5) { run('DELETE FROM sessions WHERE token=?', h); return null; }
  if (Date.now() - Date.parse(s.lastSeen) > 3600e3) run('UPDATE sessions SET lastSeen=? WHERE token=?', now(), h);
  s.token = h; return s;
}
const failed = new Map(); // ip -> [times]

/* ------------------------------------------------------------------ helpers */
const v = x => (x === undefined || x === '' ? null : x);
const day0 = () => new Date(new Date().toDateString());
const daysLeft = d => { if (!d) return null; const t = new Date(d); return isNaN(t) ? null : Math.ceil((new Date(t.toDateString()) - day0()) / 864e5); };
const expiry = d => { const n = daysLeft(d); return n === null ? '' : n < 0 ? 'bad' : n <= DUE_SOON_DAYS ? 'soon' : 'ok'; };
const fileUrl = stored => stored ? '/files/' + stored.split('/').map(encodeURIComponent).join('/') : '';
const dlUrl = stored => stored ? fileUrl(stored) + '?download=1' : '';
const extOf = n => (String(n).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const { AsyncLocalStorage } = require('node:async_hooks');
const als = new AsyncLocalStorage();
const currentUser = () => als.getStore()?.user || null;
const userName = () => currentUser()?.name || '';
const isAdmin = () => currentUser()?.role === 'admin';
const needAdmin = () => isAdmin() || bad('Only an administrator can do this.', 403);

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, s = 400) => { throw new HttpError(s, msg); };

const DOC_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx'];
const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp'];
const PROJECT_EXT = [...DOC_EXT, ...IMG_EXT, 'dwg'];

async function saveUpload(file, allowed, maxMb) {
  if (!file || typeof file === 'string' || !file.size) bad('No file was sent.');
  const ext = extOf(file.name);
  if (!allowed.includes(ext)) bad(`This type of file is not accepted (${ext || 'no extension'}).`);
  if (file.size > maxMb * 1048576) bad(`The file is larger than ${maxMb} MB.`);
  const safe = path.basename(String(file.name)).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(-120) || 'file.' + ext;
  const dir = crypto.randomBytes(8).toString('hex');
  fs.mkdirSync(path.join(FILES, dir));
  fs.writeFileSync(path.join(FILES, dir, safe), Buffer.from(await file.arrayBuffer()));
  return dir + '/' + safe;
}
const removeStored = stored => { if (!stored) return; try { fs.rmSync(path.join(FILES, path.dirname(stored)), { recursive: true, force: true }); } catch {} };

function logHistory(projectId, what) { run('INSERT INTO history(projectId,who,what,at) VALUES(?,?,?,?)', projectId, userName() || 'User', what, now()); }

/* ------------------------------------------------------------------ shapes */
const projectOut = p => p && {
  id: p.id, reference: p.reference, name: p.name, status: p.status, client: p.client, siteName: p.siteName,
  location: p.location, voltage: p.voltage, switchgear: p.switchgear, type: p.type, clientPO: p.clientPO,
  startDate: p.startDate, plannedEnd: p.plannedEnd, projectManager: p.projectManager,
  progress: p.progress ?? taskProgress(p.id), manualProgress: p.progress, imageUrl: fileUrl(p.image), url: `project.html?id=${p.id}`,
  editUrl: `edit.html?type=project&id=${p.id}`, updatedAt: p.updatedAt
};
function taskProgress(projectId) {
  const t = all('SELECT status, progress FROM tasks WHERE projectId=?', projectId);
  if (!t.length) return null;
  return Math.round(t.reduce((s, x) => s + (x.status === 'done' ? 100 : Number(x.progress) || 0), 0) / t.length);
}
function currentProjectOf(equipmentId) {
  return one(`SELECT p.reference, p.name, p.id FROM project_equipment pe JOIN projects p ON p.id=pe.projectId
    WHERE pe.equipmentId=? AND (pe.toDate IS NULL OR pe.toDate >= date('now')) AND (pe.fromDate IS NULL OR pe.fromDate <= date('now'))
    ORDER BY pe.fromDate DESC LIMIT 1`, equipmentId) || null;
}
/* while an instrument is on a project's site it shows "On site" instead of Available (a repair or calibration status stays) */
const ONSITE = 'On site', siteStatus = (st, cp) => cp && (!st || /^(available|on site)$/i.test(st)) ? ONSITE : (st === ONSITE ? 'Available' : st);
const equipmentOut = e => e && (cp => ({
  id: e.id, name: e.name, category: e.category, type: e.type, manufacturer: e.manufacturer, model: e.model, origin: e.origin,
  unit: e.unit, serialNumber: e.serialNumber, assetTag: e.assetTag, status: siteStatus(e.status, cp), calibrationDue: e.calibrationDue,
  imageUrl: fileUrl(e.image), url: `equipment.html?id=${e.id}`, editUrl: `edit.html?type=equipment&id=${e.id}`,
  currentProject: cp
}))(currentProjectOf(e.id));
function personAlert(id) {
  const q = all('SELECT name, expiresOn FROM qualifications WHERE personId=? AND expiresOn IS NOT NULL', id)
    .map(x => ({ ...x, n: daysLeft(x.expiresOn) })).filter(x => x.n !== null && x.n <= DUE_SOON_DAYS).sort((a, b) => a.n - b.n);
  if (!q.length) return undefined;
  const x = q[0];
  return { text: x.n < 0 ? `${x.name} expired` : `${x.name} expires in ${x.n} day${x.n === 1 ? '' : 's'}`, level: x.n < 0 ? 'bad' : 'soon' };
}
const personOut = p => p && {
  id: p.id, name: p.name, jobTitle: p.jobTitle, department: p.department, discipline: p.discipline,
  experienceYears: p.experienceYears, specialties: p.specialties ? JSON.parse(p.specialties) : [],
  email: p.email, phone: p.phone, photoUrl: fileUrl(p.photo), url: `person.html?id=${p.id}`,
  cvUrl: fileUrl(p.cv), cvDownloadUrl: dlUrl(p.cv), cvUpdatedAt: p.cvUpdatedAt,
  editUrl: `edit.html?type=person&id=${p.id}`, alert: personAlert(p.id)
};

/* ------------------------------------------------------------------ alerts / dashboard */
function alerts() {
  const out = [];
  for (const e of all('SELECT id,name,model,serialNumber,calibrationDue FROM equipment WHERE calibrationDue IS NOT NULL')) {
    const n = daysLeft(e.calibrationDue); if (n === null || n > DUE_SOON_DAYS) continue;
    out.push({ kind: 'calibration', title: e.name, subject: [e.model, e.serialNumber && 'SN ' + e.serialNumber].filter(Boolean).join(' · '), dueOn: e.calibrationDue, url: `equipment.html?id=${e.id}`, n });
  }
  for (const q of all('SELECT q.name, q.expiresOn, p.name AS person, p.id FROM qualifications q JOIN people p ON p.id=q.personId WHERE q.expiresOn IS NOT NULL')) {
    const n = daysLeft(q.expiresOn); if (n === null || n > DUE_SOON_DAYS) continue;
    out.push({ kind: 'qualification', title: q.name, subject: q.person, dueOn: q.expiresOn, url: `person.html?id=${q.id}`, n });
  }
  for (const d of all('SELECT name, category, expiresOn FROM company_documents WHERE expiresOn IS NOT NULL')) {
    const n = daysLeft(d.expiresOn); if (n === null || n > DUE_SOON_DAYS) continue;
    out.push({ kind: 'other', title: d.name, subject: d.category || 'Company document', dueOn: d.expiresOn, url: 'test-templates.html#documents', n });
  }
  return out.sort((a, b) => a.n - b.n).map(({ n, ...a }) => a);
}
function dashboard() {
  const year = String(new Date().getFullYear());
  const calibrationFollowUp = all('SELECT calibrationDue FROM equipment').filter(e => ['bad', 'soon'].includes(expiry(e.calibrationDue))).length;
  const al = alerts();
  return {
    stats: {
      activeProjects: one("SELECT count(*) n FROM projects WHERE status='active'").n,
      openTenders: one("SELECT count(*) n FROM projects WHERE status='tender'").n,
      completedThisYear: one("SELECT count(*) n FROM projects WHERE status='completed' AND substr(coalesce(completedAt,updatedAt),1,4)=?", year).n,
      calibrationFollowUp
    },
    unreadNotifications: al.length,
    activeProjects: all("SELECT * FROM projects WHERE status='active' ORDER BY coalesce(plannedEnd,'9999') LIMIT 6").map(projectOut),
    recentFiles: all(`SELECT f.*, p.name AS projectName FROM files f JOIN projects p ON p.id=f.projectId
      WHERE f.version = (SELECT max(version) FROM files g WHERE g.projectId=f.projectId AND g.name=f.name AND coalesce(g.folderId,0)=coalesce(f.folderId,0))
      ORDER BY f.createdAt DESC LIMIT 8`)
      .map(f => ({ name: f.name, projectName: f.projectName, modifiedAt: f.createdAt, url: `project.html?id=${f.projectId}#files`, downloadUrl: dlUrl(f.stored) })),
    myTasks: myTasks()
      .map(t => ({ title: t.title, projectName: t.projectName, dueDate: t.dueDate, status: t.status, url: `project.html?id=${t.projectId}#tasks` })),
    alerts: al.slice(0, 8)
  };
}
/* "My tasks": tasks of the team member with the same name as the signed-in user; all open tasks if there is none. */
function myTasks() {
  const person = one('SELECT id FROM people WHERE name = ? COLLATE NOCASE', userName());
  return all(`SELECT t.*, p.name AS projectName FROM tasks t JOIN projects p ON p.id=t.projectId
      WHERE t.status!='done' ${person ? 'AND t.assigneeId=?' : ''} ORDER BY coalesce(t.dueDate,'9999') LIMIT 8`, ...(person ? [person.id] : []));
}
const me = () => { const u = currentUser() || {};
  return { name: u.name || '', role: u.jobTitle || (u.role === 'admin' ? 'Administrator' : ''), username: u.username, photoUrl: fileUrl(u.photo),
    isAdmin: u.role === 'admin', mustChange: !!u.mustChange, unreadNotifications: alerts().length }; };

/* ------------------------------------------------------------------ search */
function search(qs) {
  const t = String(qs || '').trim(); if (t.length < 2) return { projects: [], equipment: [], people: [], files: [] };
  const like = '%' + t.replace(/[%_\\]/g, m => '\\' + m) + '%';
  const L = c => `${c} LIKE ? ESCAPE '\\'`;
  const w = (...cols) => cols.map(L).join(' OR ');
  const n = k => Array(k).fill(like);
  return {
    projects: all(`SELECT * FROM projects WHERE ${w('name', 'reference', 'client', 'location', 'siteName')} LIMIT 6`, ...n(5))
      .map(p => ({ id: p.id, reference: p.reference, name: p.name, client: p.client, url: `project.html?id=${p.id}` })),
    equipment: all(`SELECT * FROM equipment WHERE ${w('name', 'model', 'serialNumber', 'manufacturer', 'assetTag', 'type')} LIMIT 6`, ...n(6))
      .map(e => ({ id: e.id, name: e.name, model: e.model, serialNumber: e.serialNumber, url: `equipment.html?id=${e.id}` })),
    people: all(`SELECT * FROM people WHERE ${w('name', 'jobTitle', 'department', 'email')} LIMIT 6`, ...n(4))
      .map(p => ({ id: p.id, name: p.name, jobTitle: p.jobTitle, url: `person.html?id=${p.id}` })),
    files: [
      ...all(`SELECT f.*, p.name AS projectName FROM files f JOIN projects p ON p.id=f.projectId WHERE ${L('f.name')} GROUP BY f.projectId, f.name ORDER BY max(f.createdAt) DESC LIMIT 6`, like)
        .map(f => ({ name: f.name, projectName: f.projectName, url: `project.html?id=${f.projectId}#files` })),
      ...all(`SELECT * FROM test_templates WHERE ${L('name')} GROUP BY name LIMIT 3`, like).map(x => ({ name: x.name, projectName: 'Library · Test templates', url: 'test-templates.html#templates' })),
      ...all(`SELECT * FROM company_documents WHERE ${L('name')} GROUP BY name LIMIT 3`, like).map(x => ({ name: x.name, projectName: 'Library · Company documents', url: 'test-templates.html#documents' }))
    ].slice(0, 8)
  };
}

/* ------------------------------------------------------------------ backups (.tar.gz) */
function tarEntry(name, data) {
  const h = Buffer.alloc(512);
  const nm = Buffer.from(name, 'utf8');
  if (nm.length > 100) { // long names: store the tail in name, the head in prefix (ustar)
    const cut = name.lastIndexOf('/', 154);
    h.write(name.slice(cut + 1), 0, 100, 'utf8'); h.write(name.slice(0, cut), 345, 155, 'utf8');
  } else nm.copy(h, 0);
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return [h, data, pad];
}
function takeBackup(kind) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmp = path.join(BACKUPS, `.snapshot-${stamp}.db`);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const parts = [...tarEntry('apc.db', fs.readFileSync(tmp))];
  fs.rmSync(tmp, { force: true });
  const walk = (dir, rel) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name), r = rel + '/' + f.name;
    if (f.isDirectory()) walk(p, r); else parts.push(...tarEntry(r, fs.readFileSync(p)));
  } };
  walk(FILES, 'files');
  parts.push(Buffer.alloc(1024));
  const name = `apc-backup-${stamp}-${kind}.tar.gz`;
  fs.writeFileSync(path.join(BACKUPS, name), zlib.gzipSync(Buffer.concat(parts)));
  setSetting('lastBackupAt', now());
  const list = backupFiles();
  list.slice(KEEP_BACKUPS).forEach(b => fs.rmSync(path.join(BACKUPS, b.file), { force: true }));
  return name;
}
function backupFiles() {
  return fs.readdirSync(BACKUPS).filter(f => /^apc-backup-.*\.tar\.gz$/.test(f)).map(f => {
    const s = fs.statSync(path.join(BACKUPS, f));
    return { file: f, createdAt: s.mtime.toISOString(), size: s.size, kind: f.includes('-manual') ? 'manual' : 'auto' };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function autoBackup() {
  const last = Date.parse(setting('lastBackupAt')) || 0;
  if (Date.now() - last > 864e5 && (one('SELECT 1 FROM projects LIMIT 1') || one('SELECT 1 FROM people LIMIT 1') || fs.readdirSync(FILES).length)) {
    try { takeBackup('auto'); console.log('Automatic backup taken.'); } catch (e) { console.error('Automatic backup failed:', e.message); }
  }
}

/* ------------------------------------------------------------------ settings */
const COMPANY = { companyName: 'Advanced Power Company (APC)', companyAddress: '85 El Montazah St., Heliopolis, Cairo, Egypt',
  companyPhone: '+2 01100058184 · +2 01064577553', companyEmail: 'info@apc-eg.com', companyWebsite: 'www.apc-eg.com', companyTaxNo: '', companyCR: '' };
const QUOTE = { quotePrefix: 'APC-Q', quoteCurrency: 'EGP', quoteVat: '14', quoteValidityDays: '30', quoteSignName: '', quoteSignTitle: '',
  quoteTerms: [
    'Prices are in the currency stated above and exclude VAT unless shown.',
    'Payment: 50% advance with the purchase order, 50% on completion of the works and submission of the test reports.',
    'This offer is valid until the date shown above.',
    'Execution time is agreed with the client according to site readiness.',
    'The client provides site access, work permits, auxiliary power and the required safety arrangements.',
    'Any work outside this scope will be quoted separately.'].join('\n') };
const company = () => Object.fromEntries(Object.entries({ ...COMPANY, ...QUOTE }).map(([k, d]) => [k, setting(k, d)]));
function settingsSections() {
  const u = currentUser(), c = company();
  const out = [
    { id: 'profile', title: 'Profile', description: 'Your name and photo are shown at the top of every page and in the history of each project.',
      fields: [
        { key: 'photo', label: 'Photo', type: 'photo', value: fileUrl(u.photo), uploadUrl: '/api/me/photo', name: u.name },
        { key: 'name', label: 'Your name', type: 'text', value: u.name },
        { key: 'jobTitle', label: 'Job title', type: 'text', value: u.jobTitle || '' },
        { key: 'username', label: 'User name', help: 'Used to sign in.', type: 'text', value: u.username, readonly: true }
      ] },
    { id: 'password', title: 'Password', description: 'Use at least 8 characters.',
      fields: [
        { key: 'current', label: 'Current password', type: 'password', value: '' },
        { key: 'next', label: 'New password', type: 'password', value: '' },
        { key: 'confirm', label: 'Repeat the new password', type: 'password', value: '' }
      ] }
  ];
  if (u.role === 'admin') out.push(
    { id: 'company', title: 'Company', description: 'Printed at the top and bottom of every quotation.',
      fields: [['companyName', 'Company name'], ['companyAddress', 'Address'], ['companyPhone', 'Phone'], ['companyEmail', 'Email', 'email'],
        ['companyWebsite', 'Website'], ['companyTaxNo', 'Tax registration no.'], ['companyCR', 'Commercial registry no.']]
        .map(([key, label, type]) => ({ key, label, type: type || 'text', value: c[key] })) },
    { id: 'quotations', title: 'Quotations', description: 'The fixed form used for every new quotation. Each quotation can still be changed on its own.',
      fields: [
        { key: 'quotePrefix', label: 'Number prefix', help: 'For example APC-Q gives APC-Q-2026-001.', type: 'text', value: c.quotePrefix },
        { key: 'quoteCurrency', label: 'Currency', type: 'select', value: c.quoteCurrency, options: ['EGP', 'USD', 'EUR', 'SAR', 'AED'].map(x => ({ value: x, label: x })) },
        { key: 'quoteVat', label: 'VAT %', type: 'number', value: c.quoteVat },
        { key: 'quoteValidityDays', label: 'Valid for (days)', type: 'number', value: c.quoteValidityDays },
        { key: 'quoteSignName', label: 'Signed by', help: 'Name printed under the signature.', type: 'text', value: c.quoteSignName },
        { key: 'quoteSignTitle', label: 'Signatory title', type: 'text', value: c.quoteSignTitle },
        { key: 'quoteTerms', label: 'Terms and conditions', help: 'One term per line.', type: 'textarea', value: c.quoteTerms }
      ] });
  return out;
}

/* ------------------------------------------------------------------ request helpers */
async function body(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 260 * 1048576) bad('The upload is too large.', 413); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readForm(req) {
  const buf = await body(req);
  const r = new Request('http://local/', { method: 'POST', headers: { 'content-type': req.headers['content-type'] || '' }, body: buf });
  try { return await r.formData(); } catch { bad('The form could not be read.'); }
}
async function readJson(req) { const b = await body(req); try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { bad('Invalid data.'); } }
const str = (f, k) => { const x = f.get(k); return typeof x === 'string' && x.trim() ? x.trim() : null; };

function send(res, status, data) {
  const b = Buffer.from(JSON.stringify(data ?? null));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length, 'Cache-Control': 'no-store' });
  res.end(b);
}
const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', gif: 'image/gif',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', dwg: 'application/acad',
  gz: 'application/gzip', woff2: 'font/woff2' };

function sendFile(req, res, file, { download = false, name } = {}) {
  let st; try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'Not found' }); }
  if (!st.isFile()) return send(res, 404, { error: 'Not found' });
  const ext = extOf(file);
  const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff' };
  if (download || !['pdf', 'png', 'jpg', 'jpeg', 'webp', 'html', 'js', 'css', 'svg', 'ico', 'gif', 'woff2', 'json'].includes(ext))
    h['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name || path.basename(file))}`;
  if (file.startsWith(APP)) h['Cache-Control'] = 'no-cache';
  res.writeHead(200, h);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

/* ------------------------------------------------------------------ routes */
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:id/g, '(\\d+)') + '$'), fn });
const need = (row, what = 'Item') => row || bad(`${what} not found.`, 404);

route('GET', '/api/me', () => me());
route('GET', '/api/dashboard', () => dashboard());
route('GET', '/api/search', (req, u) => search(u.searchParams.get('q')));

/* settings + backups */
route('GET', '/api/settings', () => settingsSections());
route('PUT', '/api/settings/profile', async req => { const b = await readJson(req), u = currentUser();
  const name = String(b.name ?? u.name).trim(); if (!name) bad('Your name is required.');
  run('UPDATE users SET name=?, jobTitle=? WHERE id=?', name, v(String(b.jobTitle ?? u.jobTitle ?? '').trim()), u.id); return { ok: true }; });
route('PUT', '/api/settings/password', async req => { const b = await readJson(req), u = currentUser();
  if (!checkPass(b.current || '', u.passHash)) bad('The current password is not correct.');
  setPassword(u.id, b.next, b.confirm); return { ok: true }; });
function setPassword(id, next, confirm) {
  next = String(next || '');
  if (next.length < 8) bad('The new password must have at least 8 characters.');
  if (confirm !== undefined && next !== confirm) bad('The two new passwords are not the same.');
  run('UPDATE users SET passHash=?, tempPassword=NULL, mustChange=0 WHERE id=?', hashPass(next), id);
}
const saveKeys = defaults => async req => { needAdmin(); const b = await readJson(req);
  Object.keys(defaults).forEach(k => { if (k in b) setSetting(k, String(b[k] ?? '').trim()); }); return { ok: true }; };
route('PUT', '/api/settings/company', saveKeys(COMPANY));
route('PUT', '/api/settings/quotations', saveKeys(QUOTE));
route('POST', '/api/me/photo', async req => { const u = currentUser(); const f = await readForm(req);
  const s = await saveUpload(f.get('image'), IMG_EXT, 10); run('UPDATE users SET photo=? WHERE id=?', s, u.id); removeStored(u.photo); return { photoUrl: fileUrl(s) }; });
route('DELETE', '/api/me/photo', () => { const u = currentUser(); run('UPDATE users SET photo=NULL WHERE id=?', u.id); removeStored(u.photo); return { ok: true }; });

/* sign in */
route('POST', '/api/login', async req => {
  const ip = clientIp(req); const t = (failed.get(ip) || []).filter(x => Date.now() - x < 10 * 60e3);
  if (t.length >= 10) bad('Too many attempts. Please wait a few minutes and try again.', 429);
  const b = await readJson(req); const login = String(b.username || '').trim();
  const u = one('SELECT * FROM users WHERE username=? COLLATE NOCASE OR name=? COLLATE NOCASE', login, login);
  if (!u || !checkPass(b.password || '', u.passHash)) { t.push(Date.now()); failed.set(ip, t); bad('The user name or password is not correct.', 401); }
  failed.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token,userId,createdAt,lastSeen) VALUES(?,?,?,?)', tokenHash(token), u.id, now(), now());
  run('UPDATE users SET lastLoginAt=? WHERE id=?', now(), u.id);
  req.setCookie = `apc_s=${token}; ${cookieFlags(req)}; Max-Age=${SESSION_DAYS * 86400}`;
  return { ok: true, mustChange: !!u.mustChange, name: u.name };
});
route('POST', '/api/logout', req => { const u = currentUser(); if (u?.token) run('DELETE FROM sessions WHERE token=?', u.token);
  req.setCookie = `apc_s=; ${cookieFlags(req)}; Max-Age=0`; return { ok: true }; });
route('POST', '/api/first-password', async req => { const u = currentUser(); const b = await readJson(req);
  if (!u.mustChange) bad('Your password is already set.'); setPassword(u.id, b.next, b.confirm); return { ok: true }; });

/* users (administrator) */
route('GET', '/api/users', () => { needAdmin(); return all('SELECT * FROM users ORDER BY role=\'admin\' DESC, name COLLATE NOCASE').map(u => ({ ...userOut(u),
  tempPassword: u.mustChange ? u.tempPassword : null, isYou: u.id === currentUser().id })); });
route('POST', '/api/users', async req => { needAdmin(); const b = await readJson(req);
  const name = String(b.name || '').trim(), username = String(b.username || '').trim().toLowerCase();
  if (!name) bad('The name is required.'); if (!/^[a-z0-9._-]{2,30}$/.test(username)) bad('The user name may use letters, numbers, dot, dash and underscore (2 to 30).');
  if (one('SELECT 1 FROM users WHERE username=? COLLATE NOCASE', username)) bad('This user name is already used.');
  return createUser({ name, username, role: b.role === 'admin' ? 'admin' : 'user', jobTitle: v(String(b.jobTitle || '').trim()) }); });
route('PUT', '/api/users/:id', async (req, u, id) => { needAdmin(); const x = need(one('SELECT * FROM users WHERE id=?', id), 'User'); const b = await readJson(req);
  const role = b.role === 'admin' ? 'admin' : b.role === 'user' ? 'user' : x.role;
  if (x.role === 'admin' && role !== 'admin' && one("SELECT count(*) n FROM users WHERE role='admin'").n < 2) bad('At least one administrator is needed.');
  run('UPDATE users SET name=?, jobTitle=?, role=? WHERE id=?', String(b.name ?? x.name).trim() || x.name, v(String(b.jobTitle ?? x.jobTitle ?? '').trim()), role, id); return { ok: true }; });
route('POST', '/api/users/:id/reset', (req, u, id) => { needAdmin(); need(one('SELECT 1 FROM users WHERE id=?', id), 'User'); const t = tempPass();
  run('UPDATE users SET passHash=?, tempPassword=?, mustChange=1 WHERE id=?', hashPass(t), t, id); run('DELETE FROM sessions WHERE userId=?', id); return { tempPassword: t }; });
route('DELETE', '/api/users/:id', (req, u, id) => { needAdmin(); const x = need(one('SELECT * FROM users WHERE id=?', id), 'User');
  if (x.id === currentUser().id) bad('You cannot remove yourself.');
  if (x.role === 'admin' && one("SELECT count(*) n FROM users WHERE role='admin'").n < 2) bad('At least one administrator is needed.');
  run('DELETE FROM users WHERE id=?', id); removeStored(x.photo); return { ok: true }; });

route('GET', '/api/backups', () => { needAdmin();
  const items = backupFiles(); const last = setting('lastBackupAt') || items[0]?.createdAt || null;
  return { lastBackupAt: last, nextBackupAt: last ? new Date(Date.parse(last) + 864e5).toISOString() : null,
    items: items.slice(0, 10).map((b, i) => ({ id: i + 1, createdAt: b.createdAt, size: b.size, kind: b.kind, downloadUrl: '/backups/' + encodeURIComponent(b.file), deleteUrl: `/api/backups/${i + 1}` })) };
});
route('POST', '/api/backups', () => { needAdmin(); return { file: takeBackup('manual') }; });
route('DELETE', '/api/backups/:id', (req, u, id) => { needAdmin(); const b = backupFiles()[id - 1] || bad('Backup not found.', 404);
  fs.rmSync(path.join(BACKUPS, b.file), { force: true }); return { ok: true }; });

/* projects */
const PROJECT_FIELDS = ['reference', 'name', 'status', 'client', 'siteName', 'location', 'voltage', 'switchgear', 'type', 'clientPO', 'startDate', 'plannedEnd', 'projectManager', 'progress'];
route('GET', '/api/projects', () => all('SELECT * FROM projects ORDER BY updatedAt DESC').map(projectOut));
route('GET', '/api/projects/:id', (req, u, id) => projectOut(need(one('SELECT * FROM projects WHERE id=?', id), 'Project')));
function saveProjectLists(id, b) {
  if (Array.isArray(b.folders)) {
    const keep = b.folders.filter(f => String(f.name || '').trim());
    const ids = keep.filter(f => f.id).map(f => Number(f.id));
    all('SELECT id FROM folders WHERE projectId=?', id).forEach(f => { if (!ids.includes(f.id)) run('DELETE FROM folders WHERE id=?', f.id); });
    keep.forEach((f, i) => f.id && one('SELECT 1 FROM folders WHERE id=? AND projectId=?', f.id, id)
      ? run('UPDATE folders SET name=?, pos=? WHERE id=?', f.name.trim(), i, f.id)
      : run('INSERT INTO folders(projectId,name,pos) VALUES(?,?,?)', id, f.name.trim(), i));
  }
  if (Array.isArray(b.team)) {
    run('DELETE FROM project_team WHERE projectId=?', id);
    b.team.filter(t => t.personId).forEach(t => run('INSERT INTO project_team(projectId,personId,role,fromDate,toDate) VALUES(?,?,?,?,?)', id, Number(t.personId), v(t.role), v(t.from), v(t.to)));
  }
  if (Array.isArray(b.equipment)) {
    run('DELETE FROM project_equipment WHERE projectId=?', id);
    b.equipment.filter(t => t.equipmentId).forEach(t => run('INSERT INTO project_equipment(projectId,equipmentId,fromDate,toDate) VALUES(?,?,?,?)', id, Number(t.equipmentId), v(t.from), v(t.to)));
  }
  if (Array.isArray(b.tasks)) {
    const keep = b.tasks.filter(t => String(t.title || '').trim());
    const ids = keep.filter(t => t.id).map(t => Number(t.id));
    all('SELECT id FROM tasks WHERE projectId=?', id).forEach(t => { if (!ids.includes(t.id)) run('DELETE FROM tasks WHERE id=?', t.id); });
    keep.forEach(t => {
      const st = ['todo', 'in_progress', 'done'].includes(t.status) ? t.status : 'todo';
      const pr = t.progress === '' || t.progress == null ? null : Math.max(0, Math.min(100, Number(t.progress) || 0));
      const vals = [t.title.trim(), st, pr, t.assigneeId ? Number(t.assigneeId) : null, v(t.dueDate)];
      if (t.id && one('SELECT 1 FROM tasks WHERE id=? AND projectId=?', t.id, id)) run('UPDATE tasks SET title=?,status=?,progress=?,assigneeId=?,dueDate=? WHERE id=?', ...vals, t.id);
      else run('INSERT INTO tasks(title,status,progress,assigneeId,dueDate,projectId) VALUES(?,?,?,?,?,?)', ...vals, id);
    });
  }
}
function projectValues(b, old = {}) {
  const o = {}; for (const k of PROJECT_FIELDS) o[k] = k in b ? v(typeof b[k] === 'string' ? b[k].trim() : b[k]) : old[k] ?? null;
  if (!o.name) bad('The project name is required.');
  if (!['active', 'tender', 'completed'].includes(o.status)) o.status = 'active';
  o.progress = o.progress === null ? null : Math.max(0, Math.min(100, Math.round(Number(o.progress) || 0)));
  return o;
}
route('POST', '/api/projects', async req => {
  const b = await readJson(req); const o = projectValues(b);
  return tx(() => {
    const id = Number(run(`INSERT INTO projects(${PROJECT_FIELDS},completedAt,createdAt,updatedAt) VALUES(${PROJECT_FIELDS.map(() => '?')},?,?,?)`,
      ...PROJECT_FIELDS.map(k => o[k]), o.status === 'completed' ? now() : null, now(), now()).lastInsertRowid);
    saveProjectLists(id, b); logHistory(id, 'Created the project'); return { id, url: `project.html?id=${id}` };
  });
});
route('PUT', '/api/projects/:id', async (req, u, id) => {
  const old = need(one('SELECT * FROM projects WHERE id=?', id), 'Project'); const b = await readJson(req); const o = projectValues(b, old);
  return tx(() => {
    const completedAt = o.status === 'completed' ? (old.status === 'completed' ? old.completedAt : now()) : null;
    run(`UPDATE projects SET ${PROJECT_FIELDS.map(k => k + '=?')}, completedAt=?, updatedAt=? WHERE id=?`, ...PROJECT_FIELDS.map(k => o[k]), completedAt, now(), id);
    saveProjectLists(id, b);
    logHistory(id, old.status !== o.status ? `Changed the status to ${o.status}` : 'Updated the project details');
    return { id, url: `project.html?id=${id}` };
  });
});
route('DELETE', '/api/projects/:id', (req, u, id) => {
  const p = need(one('SELECT * FROM projects WHERE id=?', id), 'Project');
  const stored = [p.image, ...all('SELECT stored FROM files WHERE projectId=?', id).map(f => f.stored), ...all('SELECT stored FROM contracts WHERE projectId=?', id).map(f => f.stored),
    ...all('SELECT f.stored FROM quotation_files f JOIN quotations q ON q.id=f.quotationId WHERE q.projectId=?', id).map(f => f.stored)];
  run('DELETE FROM projects WHERE id=?', id); stored.forEach(removeStored); return { ok: true };
});
route('POST', '/api/projects/:id/image', async (req, u, id) => {
  const p = need(one('SELECT * FROM projects WHERE id=?', id), 'Project'); const f = await readForm(req);
  const s = await saveUpload(f.get('image'), IMG_EXT, 10); run('UPDATE projects SET image=?, updatedAt=? WHERE id=?', s, now(), id); removeStored(p.image);
  logHistory(id, 'Changed the project photo'); return { imageUrl: fileUrl(s) };
});
route('GET', '/api/projects/:id/files', (req, u, id) => {
  need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project');
  return { folders: all('SELECT id, name FROM folders WHERE projectId=? ORDER BY pos, id', id),
    files: all(`SELECT * FROM files f WHERE projectId=? AND version = (SELECT max(version) FROM files g WHERE g.projectId=f.projectId AND g.name=f.name AND coalesce(g.folderId,0)=coalesce(f.folderId,0))
      ORDER BY createdAt DESC`, id).map(f => ({ id: f.id, name: f.name, folderId: f.folderId, version: f.version, size: f.size, uploadedBy: f.uploadedBy,
      updatedAt: f.createdAt, downloadUrl: dlUrl(f.stored), previewUrl: ['pdf', 'jpg', 'jpeg', 'png', 'webp'].includes(extOf(f.name)) ? fileUrl(f.stored) : '', deleteUrl: `/api/files/${f.id}` })) };
});
route('POST', '/api/projects/:id/files', async (req, u, id) => {
  need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project'); const f = await readForm(req);
  let folderId = Number(str(f, 'folderId')) || null;
  if (folderId && !one('SELECT 1 FROM folders WHERE id=? AND projectId=?', folderId, id)) folderId = null;
  const list = f.getAll('files').filter(x => typeof x !== 'string');
  if (!list.length) bad('No file was sent.');
  list.forEach(x => { if (!PROJECT_EXT.includes(extOf(x.name))) bad(`${x.name}: this type of file is not accepted.`); if (x.size > 50 * 1048576) bad(`${x.name} is larger than 50 MB.`); });
  for (const x of list) {
    const s = await saveUpload(x, PROJECT_EXT, 50);
    const ver = (one('SELECT max(version) v FROM files WHERE projectId=? AND name=? AND coalesce(folderId,0)=?', id, x.name, folderId || 0)?.v || 0) + 1;
    run('INSERT INTO files(projectId,folderId,name,stored,size,version,uploadedBy,createdAt) VALUES(?,?,?,?,?,?,?,?)', id, folderId, x.name, s, x.size, ver, userName() || null, now());
  }
  run('UPDATE projects SET updatedAt=? WHERE id=?', now(), id);
  logHistory(id, list.length === 1 ? `Uploaded ${list[0].name}` : `Uploaded ${list.length} files`);
  return { ok: true };
});
route('DELETE', '/api/files/:id', (req, u, id) => { const f = need(one('SELECT * FROM files WHERE id=?', id), 'File');
  const rows = all('SELECT id, stored FROM files WHERE projectId=? AND name=? AND coalesce(folderId,0)=?', f.projectId, f.name, f.folderId || 0);
  rows.forEach(r => { run('DELETE FROM files WHERE id=?', r.id); removeStored(r.stored); });
  run('UPDATE projects SET updatedAt=? WHERE id=?', now(), f.projectId); logHistory(f.projectId, `Deleted ${f.name}`); return { ok: true }; });
route('DELETE', '/api/projects/:id/image', (req, u, id) => { const p = need(one('SELECT * FROM projects WHERE id=?', id), 'Project');
  run('UPDATE projects SET image=NULL WHERE id=?', id); removeStored(p.image); logHistory(id, 'Removed the project photo'); return { ok: true }; });
route('GET', '/api/projects/:id/team', (req, u, id) => all(`SELECT pt.*, p.name, p.photo FROM project_team pt JOIN people p ON p.id=pt.personId WHERE pt.projectId=? ORDER BY pt.id`, id)
  .map(t => ({ id: t.personId, name: t.name, role: t.role, photoUrl: fileUrl(t.photo), url: `person.html?id=${t.personId}`, from: t.fromDate, to: t.toDate, alert: personAlert(t.personId) })));
route('GET', '/api/projects/:id/equipment', (req, u, id) => all(`SELECT pe.*, e.* , pe.id AS link FROM project_equipment pe JOIN equipment e ON e.id=pe.equipmentId WHERE pe.projectId=? ORDER BY pe.id`, id)
  .map(e => ({ id: e.equipmentId, name: e.name, manufacturer: e.manufacturer, model: e.model, serialNumber: e.serialNumber, calibrationDue: e.calibrationDue,
    imageUrl: fileUrl(e.image), type: e.type, url: `equipment.html?id=${e.equipmentId}`, from: e.fromDate, to: e.toDate })));
route('GET', '/api/projects/:id/tasks', (req, u, id) => all(`SELECT t.*, p.name AS assignee FROM tasks t LEFT JOIN people p ON p.id=t.assigneeId WHERE t.projectId=? ORDER BY coalesce(t.dueDate,'9999'), t.id`, id)
  .map(t => ({ id: t.id, title: t.title, status: t.status, progress: t.progress, assignee: t.assignee, assigneeId: t.assigneeId, dueDate: t.dueDate })));
/* quotations: a fixed form, filled once per offer */
const QSTATUS = ['draft', 'sent', 'accepted', 'rejected'];
const num = x => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
function quoteItems(list) {
  return (Array.isArray(list) ? list : []).map(i => ({ description: String(i?.description || '').trim(), unit: String(i?.unit || '').trim(),
    qty: num(i?.qty), unitPrice: num(i?.unitPrice) })).filter(i => i.description || i.qty || i.unitPrice).slice(0, 200);
}
function quoteTotals(q) {
  const items = quoteItems(typeof q.items === 'string' ? JSON.parse(q.items || '[]') : q.items);
  const subtotal = items.reduce((a, i) => a + i.qty * i.unitPrice, 0);
  const discount = Math.min(Math.max(num(q.discount), 0), subtotal);
  const vatAmount = (subtotal - discount) * Math.max(num(q.vat), 0) / 100;
  return { items, subtotal, discount, vatAmount, total: subtotal - discount + vatAmount };
}
function quoteOut(q) {
  const t = quoteTotals(q);
  return { id: q.id, projectId: q.projectId, number: q.number, date: q.date, validUntil: q.validUntil, clientName: q.clientName, clientContact: q.clientContact,
    clientAddress: q.clientAddress, subject: q.subject, currency: q.currency, vat: q.vat, terms: q.terms, notes: q.notes, status: q.status || 'draft',
    preparedBy: q.preparedBy, createdAt: q.createdAt, updatedAt: q.updatedAt, ...t,
    fileCount: one('SELECT count(*) n FROM quotation_files WHERE quotationId=?', q.id).n,
    editUrl: `quote.html?id=${q.id}`, printUrl: `quote-print.html?id=${q.id}`, deleteUrl: `/api/quotations/${q.id}` };
}
function nextQuoteNumber() {
  const c = company(), y = new Date().getFullYear(), pre = `${c.quotePrefix || 'Q'}-${y}-`;
  const used = all('SELECT number FROM quotations WHERE number LIKE ?', pre + '%').map(r => parseInt(r.number.slice(pre.length), 10) || 0);
  return pre + String(Math.max(0, ...used) + 1).padStart(3, '0');
}
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function quoteValues(b, old = {}) {
  const pick = k => k in b ? v(typeof b[k] === 'string' ? b[k].trim() : b[k]) : old[k] ?? null;
  const o = {};
  for (const k of ['number', 'date', 'validUntil', 'clientName', 'clientContact', 'clientAddress', 'subject', 'currency', 'terms', 'notes']) o[k] = pick(k);
  o.vat = 'vat' in b ? Math.max(0, num(b.vat)) : old.vat ?? 0;
  o.discount = 'discount' in b ? Math.max(0, num(b.discount)) : old.discount ?? 0;
  o.items = 'items' in b ? JSON.stringify(quoteItems(b.items)) : old.items ?? '[]';
  o.status = QSTATUS.includes(b.status) ? b.status : old.status || 'draft';
  if (!o.number) bad('The quotation number is required.');
  if (o.date && !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) bad('The date is not valid.');
  return o;
}
const Q_FIELDS = ['number', 'date', 'validUntil', 'clientName', 'clientContact', 'clientAddress', 'subject', 'currency', 'vat', 'discount', 'items', 'terms', 'notes', 'status'];
route('GET', '/api/projects/:id/quotations', (req, u, id) => { need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project');
  return all('SELECT * FROM quotations WHERE projectId=? ORDER BY coalesce(date, createdAt) DESC, id DESC', id).map(quoteOut); });
/* a new, unsaved quotation filled from the fixed form */
route('GET', '/api/projects/:id/quotations/new', (req, u, id) => { const p = need(one('SELECT * FROM projects WHERE id=?', id), 'Project'); const c = company();
  const date = new Date().toISOString().slice(0, 10);
  return { projectId: p.id, projectName: p.name, projectReference: p.reference, number: nextQuoteNumber(), date, validUntil: addDays(date, Math.round(num(c.quoteValidityDays)) || 30),
    clientName: p.client || '', clientContact: '', clientAddress: p.location || '', subject: p.name ? `Testing and commissioning – ${p.name}` : '',
    currency: c.quoteCurrency, vat: num(c.quoteVat), discount: 0, items: [], terms: c.quoteTerms, notes: '', status: 'draft' }; });
route('POST', '/api/projects/:id/quotations', async (req, u, id) => { need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project'); const o = quoteValues(await readJson(req));
  if (one('SELECT 1 FROM quotations WHERE number=?', o.number)) o.number = nextQuoteNumber();
  const qid = Number(run(`INSERT INTO quotations(projectId,${Q_FIELDS},preparedBy,createdAt,updatedAt) VALUES(?,${Q_FIELDS.map(() => '?')},?,?,?)`,
    id, ...Q_FIELDS.map(k => o[k]), userName() || null, now(), now()).lastInsertRowid);
  logHistory(id, `Created quotation ${o.number}`); return quoteOut(one('SELECT * FROM quotations WHERE id=?', qid)); });
route('GET', '/api/quotations/:id', (req, u, id) => { const q = need(one('SELECT * FROM quotations WHERE id=?', id), 'Quotation');
  const p = one('SELECT name, reference FROM projects WHERE id=?', q.projectId) || {};
  return { ...quoteOut(q), projectName: p.name, projectReference: p.reference, company: company(), files: quoteFiles(id) }; });
route('PUT', '/api/quotations/:id', async (req, u, id) => { const old = need(one('SELECT * FROM quotations WHERE id=?', id), 'Quotation'); const o = quoteValues(await readJson(req), old);
  if (o.number !== old.number && one('SELECT 1 FROM quotations WHERE number=? AND id<>?', o.number, id)) bad('Another quotation already has this number.');
  run(`UPDATE quotations SET ${Q_FIELDS.map(k => k + '=?')}, updatedAt=? WHERE id=?`, ...Q_FIELDS.map(k => o[k]), now(), id);
  logHistory(old.projectId, o.status !== old.status ? `Quotation ${o.number} marked ${o.status}` : `Updated quotation ${o.number}`);
  return quoteOut(one('SELECT * FROM quotations WHERE id=?', id)); });
route('DELETE', '/api/quotations/:id', (req, u, id) => { const q = need(one('SELECT * FROM quotations WHERE id=?', id), 'Quotation');
  const stored = all('SELECT stored FROM quotation_files WHERE quotationId=?', id).map(f => f.stored);
  run('DELETE FROM quotations WHERE id=?', id); stored.forEach(removeStored); logHistory(q.projectId, `Deleted quotation ${q.number}`); return { ok: true }; });

/* files attached to a quotation: the client's request, a BOQ, a signed copy ... */
const QFILE_EXT = [...DOC_EXT, ...IMG_EXT, 'csv', 'dwg'];
const quoteFiles = qid => all('SELECT * FROM quotation_files WHERE quotationId=? ORDER BY id', qid).map(f => ({ id: f.id, name: f.name, size: f.size,
  type: extOf(f.stored), uploadedBy: f.uploadedBy, createdAt: f.createdAt, url: fileUrl(f.stored), downloadUrl: dlUrl(f.stored), deleteUrl: `/api/quotation-files/${f.id}` }));
route('POST', '/api/quotations/:id/files', async (req, u, id) => { const q = need(one('SELECT * FROM quotations WHERE id=?', id), 'Quotation'); const f = await readForm(req);
  const file = f.get('file'); const s = await saveUpload(file, QFILE_EXT, 50);
  run('INSERT INTO quotation_files(quotationId,name,stored,size,uploadedBy,createdAt) VALUES(?,?,?,?,?,?)', id, path.basename(s), s, file.size, userName() || null, now());
  logHistory(q.projectId, `Attached ${path.basename(s)} to quotation ${q.number}`); return quoteFiles(id); });
route('DELETE', '/api/quotation-files/:id', (req, u, id) => { const f = need(one('SELECT * FROM quotation_files WHERE id=?', id), 'File');
  const q = one('SELECT projectId, number FROM quotations WHERE id=?', f.quotationId);
  run('DELETE FROM quotation_files WHERE id=?', id); removeStored(f.stored); if (q) logHistory(q.projectId, `Removed ${f.name} from quotation ${q.number}`); return { ok: true }; });

/* contracts: the signed document and its key facts */
const contractOut = c => ({ id: c.id, number: c.number, title: c.title, signedOn: c.signedOn, startDate: c.startDate, endDate: c.endDate, value: c.value,
  currency: c.currency, status: c.status, createdAt: c.createdAt, fileType: c.stored ? extOf(c.stored) : '', fileUrl: fileUrl(c.stored), downloadUrl: dlUrl(c.stored),
  deleteUrl: `/api/contracts/${c.id}` });
route('GET', '/api/projects/:id/contracts', (req, u, id) => { need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project');
  return all('SELECT * FROM contracts WHERE projectId=? ORDER BY coalesce(signedOn, createdAt) DESC, id DESC', id).map(contractOut); });
route('POST', '/api/projects/:id/contracts', async (req, u, id) => { need(one('SELECT 1 FROM projects WHERE id=?', id), 'Project'); const f = await readForm(req);
  const title = str(f, 'title'); if (!title) bad('The contract title is required.');
  const file = f.get('file'); const s = file && typeof file !== 'string' && file.size ? await saveUpload(file, [...DOC_EXT, ...IMG_EXT], 50) : null;
  const value = str(f, 'value'); const st = ['draft', 'signed', 'active', 'completed', 'cancelled'].includes(str(f, 'status')) ? str(f, 'status') : 'signed';
  run('INSERT INTO contracts(projectId,number,title,signedOn,startDate,endDate,value,currency,status,stored,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    id, str(f, 'number'), title, str(f, 'signedOn'), str(f, 'startDate'), str(f, 'endDate'), value === null ? null : num(value.replace(/,/g, '')), str(f, 'currency') || company().quoteCurrency, st, s, now());
  run('UPDATE projects SET updatedAt=? WHERE id=?', now(), id); logHistory(id, `Added contract ${title}`); return { ok: true }; });
route('DELETE', '/api/contracts/:id', (req, u, id) => { const c = need(one('SELECT * FROM contracts WHERE id=?', id), 'Contract');
  run('DELETE FROM contracts WHERE id=?', id); removeStored(c.stored); logHistory(c.projectId, `Deleted contract ${c.title}`); return { ok: true }; });
route('GET', '/api/projects/:id/history', (req, u, id) => all('SELECT who, what, at FROM history WHERE projectId=? ORDER BY at DESC, id DESC LIMIT 200', id).map(h => ({ who: h.who, what: h.what, when: h.at })));

/* equipment */
const EQ_FIELDS = ['name', 'category', 'type', 'manufacturer', 'model', 'origin', 'unit', 'serialNumber', 'assetTag', 'status', 'calibrationDue'];
function eqValues(b, old = {}) {
  const o = {}; for (const k of EQ_FIELDS) o[k] = k in b ? v(typeof b[k] === 'string' ? b[k].trim() : b[k]) : old[k] ?? null;
  if (o.status && /^on site$/i.test(o.status)) o.status = 'Available'; /* "On site" comes from the project dates, not stored */
  if (!o.name) bad('The equipment name is required.'); return o;
}
route('GET', '/api/equipment', () => all('SELECT * FROM equipment ORDER BY id').map(equipmentOut));
route('GET', '/api/equipment/:id', (req, u, id) => equipmentOut(need(one('SELECT * FROM equipment WHERE id=?', id), 'Equipment')));
route('POST', '/api/equipment', async req => { const o = eqValues(await readJson(req));
  const id = Number(run(`INSERT INTO equipment(${EQ_FIELDS},createdAt) VALUES(${EQ_FIELDS.map(() => '?')},?)`, ...EQ_FIELDS.map(k => o[k]), now()).lastInsertRowid);
  return { id, url: `equipment.html?id=${id}` }; });
route('PUT', '/api/equipment/:id', async (req, u, id) => { const old = need(one('SELECT * FROM equipment WHERE id=?', id), 'Equipment'); const o = eqValues(await readJson(req), old);
  run(`UPDATE equipment SET ${EQ_FIELDS.map(k => k + '=?')} WHERE id=?`, ...EQ_FIELDS.map(k => o[k]), id); return { id, url: `equipment.html?id=${id}` }; });
route('DELETE', '/api/equipment/:id', (req, u, id) => { const e = need(one('SELECT * FROM equipment WHERE id=?', id), 'Equipment');
  const stored = [e.image, ...all('SELECT stored FROM calibrations WHERE equipmentId=?', id).map(x => x.stored), ...all('SELECT stored FROM equipment_documents WHERE equipmentId=?', id).map(x => x.stored)];
  run('DELETE FROM equipment WHERE id=?', id); stored.forEach(removeStored); return { ok: true }; });
route('POST', '/api/equipment/:id/image', async (req, u, id) => { const e = need(one('SELECT * FROM equipment WHERE id=?', id), 'Equipment'); const f = await readForm(req);
  const s = await saveUpload(f.get('image'), IMG_EXT, 10); run('UPDATE equipment SET image=? WHERE id=?', s, id); removeStored(e.image); return { imageUrl: fileUrl(s) }; });
route('GET', '/api/equipment/:id/calibrations', (req, u, id) => all('SELECT * FROM calibrations WHERE equipmentId=? ORDER BY coalesce(dueOn,calibratedOn) DESC, id DESC', id)
  .map(c => ({ id: c.id, certificateNo: c.certificateNo, laboratory: c.laboratory, calibratedOn: c.calibratedOn, dueOn: c.dueOn, fileUrl: fileUrl(c.stored), downloadUrl: dlUrl(c.stored), deleteUrl: `/api/calibrations/${c.id}` })));
route('POST', '/api/equipment/:id/calibrations', async (req, u, id) => { need(one('SELECT 1 FROM equipment WHERE id=?', id), 'Equipment'); const f = await readForm(req);
  const dueOn = str(f, 'dueOn'); if (!dueOn) bad('The next calibration date is required.');
  const s = await saveUpload(f.get('file'), ['pdf', ...IMG_EXT], 50);
  run('INSERT INTO calibrations(equipmentId,certificateNo,laboratory,calibratedOn,dueOn,stored,createdAt) VALUES(?,?,?,?,?,?,?)', id, str(f, 'certificateNo'), str(f, 'laboratory'), str(f, 'calibratedOn'), dueOn, s, now());
  run('UPDATE equipment SET calibrationDue=(SELECT max(dueOn) FROM calibrations WHERE equipmentId=?) WHERE id=?', id, id); return { ok: true }; });
route('GET', '/api/equipment/:id/documents', (req, u, id) => all('SELECT * FROM equipment_documents WHERE equipmentId=? ORDER BY createdAt DESC', id)
  .map(d => ({ id: d.id, name: d.name, fileType: extOf(d.stored), updatedAt: d.createdAt, url: fileUrl(d.stored), downloadUrl: dlUrl(d.stored), deleteUrl: `/api/equipment-documents/${d.id}` })));
route('POST', '/api/equipment/:id/documents', async (req, u, id) => { need(one('SELECT 1 FROM equipment WHERE id=?', id), 'Equipment'); const f = await readForm(req);
  const file = f.get('file'); const s = await saveUpload(file, [...DOC_EXT, ...IMG_EXT], 50);
  run('INSERT INTO equipment_documents(equipmentId,name,stored,createdAt) VALUES(?,?,?,?)', id, str(f, 'name') || file.name, s, now()); return { ok: true }; });
route('DELETE', '/api/calibrations/:id', (req, u, id) => { const c = need(one('SELECT * FROM calibrations WHERE id=?', id), 'Certificate');
  run('DELETE FROM calibrations WHERE id=?', id); removeStored(c.stored);
  run('UPDATE equipment SET calibrationDue=(SELECT max(dueOn) FROM calibrations WHERE equipmentId=?) WHERE id=?', c.equipmentId, c.equipmentId); return { ok: true }; });
route('DELETE', '/api/equipment-documents/:id', (req, u, id) => { const d = need(one('SELECT * FROM equipment_documents WHERE id=?', id), 'Document');
  run('DELETE FROM equipment_documents WHERE id=?', id); removeStored(d.stored); return { ok: true }; });
route('DELETE', '/api/equipment/:id/image', (req, u, id) => { const e = need(one('SELECT * FROM equipment WHERE id=?', id), 'Equipment');
  run('UPDATE equipment SET image=NULL WHERE id=?', id); removeStored(e.image); return { ok: true }; });
route('GET', '/api/equipment/:id/projects', (req, u, id) => all(`SELECT pe.id AS link, pe.fromDate, pe.toDate, p.id, p.reference, p.name FROM project_equipment pe JOIN projects p ON p.id=pe.projectId WHERE pe.equipmentId=? ORDER BY coalesce(pe.fromDate,'') DESC, pe.id DESC`, id)
  .map(p => ({ id: p.id, reference: p.reference, name: p.name, from: p.fromDate, to: p.toDate, url: `project.html?id=${p.id}`, deleteUrl: `/api/project-equipment/${p.link}` })));
/* send an instrument to a project from its own page; it leaves the site it was on that day */
route('POST', '/api/equipment/:id/projects', async (req, u, id) => {
  const e = need(one('SELECT * FROM equipment WHERE id=?', id), 'Instrument'); const b = await readJson(req);
  const p = need(one('SELECT * FROM projects WHERE id=?', Number(b.projectId)), 'Project');
  const day = x => { x = v(typeof x === 'string' ? x.trim() : x); if (x && !/^\d{4}-\d{2}-\d{2}$/.test(x)) bad('The date is not valid.'); return x || null; };
  const from = day(b.from) || new Date().toISOString().slice(0, 10), to = day(b.to);
  if (to && to < from) bad('The return date is before the start date.');
  if (one('SELECT 1 FROM project_equipment WHERE equipmentId=? AND projectId=? AND coalesce(toDate,\'9999\') >= ? AND coalesce(fromDate,\'0000\') <= coalesce(?,\'9999\')', id, p.id, from, to))
    bad('This instrument is already on this project for these dates.');
  tx(() => {
    for (const o of all('SELECT pe.id, pe.projectId FROM project_equipment pe WHERE pe.equipmentId=? AND pe.toDate IS NULL AND coalesce(pe.fromDate,\'0000\') <= ?', id, from)) {
      const prev = addDays(from, -1), f0 = one('SELECT fromDate FROM project_equipment WHERE id=?', o.id).fromDate;
      run('UPDATE project_equipment SET toDate=? WHERE id=?', f0 && f0 > prev ? from : prev, o.id); logHistory(o.projectId, `${e.name} left the site (moved to ${p.name})`); }
    run('INSERT INTO project_equipment(projectId,equipmentId,fromDate,toDate) VALUES(?,?,?,?)', p.id, id, from, to);
    run('UPDATE projects SET updatedAt=? WHERE id=?', now(), p.id); logHistory(p.id, `Added equipment ${e.name}`);
  });
  return { ok: true };
});
route('DELETE', '/api/project-equipment/:id', (req, u, id) => { const l = need(one('SELECT pe.*, e.name FROM project_equipment pe JOIN equipment e ON e.id=pe.equipmentId WHERE pe.id=?', id), 'Link');
  run('DELETE FROM project_equipment WHERE id=?', id); logHistory(l.projectId, `Removed equipment ${l.name}`); return { ok: true }; });

/* team */
const PERSON_FIELDS = ['name', 'jobTitle', 'department', 'discipline', 'experienceYears', 'specialties', 'email', 'phone'];
function personValues(b, old = {}) {
  const o = {}; for (const k of PERSON_FIELDS) o[k] = k in b ? v(typeof b[k] === 'string' ? b[k].trim() : b[k]) : old[k] ?? null;
  if (!o.name) bad('The name is required.');
  if ('specialties' in b) { const s = Array.isArray(b.specialties) ? b.specialties : String(b.specialties || '').split(/[,،\n]/); const c = s.map(x => String(x).trim()).filter(Boolean); o.specialties = c.length ? JSON.stringify(c) : null; }
  o.experienceYears = o.experienceYears === null ? null : Math.max(0, Math.round(Number(o.experienceYears) || 0));
  return o;
}
route('GET', '/api/team', () => all('SELECT * FROM people ORDER BY name COLLATE NOCASE').map(personOut));
route('GET', '/api/team/:id', (req, u, id) => personOut(need(one('SELECT * FROM people WHERE id=?', id), 'Team member')));
route('POST', '/api/team', async req => { const o = personValues(await readJson(req));
  const id = Number(run(`INSERT INTO people(${PERSON_FIELDS},createdAt) VALUES(${PERSON_FIELDS.map(() => '?')},?)`, ...PERSON_FIELDS.map(k => o[k]), now()).lastInsertRowid);
  return { id, url: `person.html?id=${id}` }; });
route('PUT', '/api/team/:id', async (req, u, id) => { const old = need(one('SELECT * FROM people WHERE id=?', id), 'Team member'); const o = personValues(await readJson(req), old);
  run(`UPDATE people SET ${PERSON_FIELDS.map(k => k + '=?')} WHERE id=?`, ...PERSON_FIELDS.map(k => o[k]), id); return { id, url: `person.html?id=${id}` }; });
route('DELETE', '/api/team/:id', (req, u, id) => { const p = need(one('SELECT * FROM people WHERE id=?', id), 'Team member');
  const stored = [p.photo, p.cv, ...all('SELECT stored FROM qualifications WHERE personId=?', id).map(x => x.stored)];
  run('DELETE FROM people WHERE id=?', id); stored.forEach(removeStored); return { ok: true }; });
route('POST', '/api/team/:id/photo', async (req, u, id) => { const p = need(one('SELECT * FROM people WHERE id=?', id), 'Team member'); const f = await readForm(req);
  const s = await saveUpload(f.get('image'), IMG_EXT, 10); run('UPDATE people SET photo=? WHERE id=?', s, id); removeStored(p.photo); return { photoUrl: fileUrl(s) }; });
route('POST', '/api/team/:id/cv', async (req, u, id) => { const p = need(one('SELECT * FROM people WHERE id=?', id), 'Team member'); const f = await readForm(req);
  const s = await saveUpload(f.get('file'), ['pdf', 'doc', 'docx'], 20); run('UPDATE people SET cv=?, cvUpdatedAt=? WHERE id=?', s, now(), id); removeStored(p.cv); return { ok: true }; });
route('GET', '/api/team/:id/qualifications', (req, u, id) => all('SELECT * FROM qualifications WHERE personId=? ORDER BY coalesce(expiresOn,\'9999\'), id', id)
  .map(q => ({ id: q.id, name: q.name, issuer: q.issuer, issuedOn: q.issuedOn, expiresOn: q.expiresOn, fileUrl: fileUrl(q.stored), downloadUrl: dlUrl(q.stored), deleteUrl: `/api/qualifications/${q.id}` })));
route('POST', '/api/team/:id/qualifications', async (req, u, id) => { need(one('SELECT 1 FROM people WHERE id=?', id), 'Team member'); const f = await readForm(req);
  const name = str(f, 'name'); if (!name) bad('The certificate name is required.');
  const file = f.get('file'); const s = file && typeof file !== 'string' && file.size ? await saveUpload(file, ['pdf', ...IMG_EXT], 20) : null;
  run('INSERT INTO qualifications(personId,name,issuer,issuedOn,expiresOn,stored,createdAt) VALUES(?,?,?,?,?,?,?)', id, name, str(f, 'issuer'), str(f, 'issuedOn'), str(f, 'expiresOn'), s, now()); return { ok: true }; });
route('DELETE', '/api/qualifications/:id', (req, u, id) => { const q = need(one('SELECT * FROM qualifications WHERE id=?', id), 'Certificate');
  run('DELETE FROM qualifications WHERE id=?', id); removeStored(q.stored); return { ok: true }; });
route('DELETE', '/api/team/:id/cv', (req, u, id) => { const p = need(one('SELECT * FROM people WHERE id=?', id), 'Team member');
  run('UPDATE people SET cv=NULL, cvUpdatedAt=NULL WHERE id=?', id); removeStored(p.cv); return { ok: true }; });
route('DELETE', '/api/team/:id/photo', (req, u, id) => { const p = need(one('SELECT * FROM people WHERE id=?', id), 'Team member');
  run('UPDATE people SET photo=NULL WHERE id=?', id); removeStored(p.photo); return { ok: true }; });
route('GET', '/api/team/:id/projects', (req, u, id) => all(`SELECT pt.role, pt.fromDate, pt.toDate, p.id, p.reference, p.name FROM project_team pt JOIN projects p ON p.id=pt.projectId WHERE pt.personId=? ORDER BY coalesce(pt.fromDate,'') DESC`, id)
  .map(p => ({ id: p.id, reference: p.reference, name: p.name, role: p.role, from: p.fromDate, to: p.toDate, url: `project.html?id=${p.id}` })));

/* library */
const TT_GROUP = `name=t.name AND coalesce(equipmentType,'')=coalesce(t.equipmentType,'') AND coalesce(testType,'')=coalesce(t.testType,'')`;
const CD_GROUP = `name=t.name AND coalesce(category,'')=coalesce(t.category,'')`;
route('GET', '/api/test-templates', () => all(`SELECT * FROM test_templates t WHERE version=(SELECT max(version) FROM test_templates WHERE ${TT_GROUP}) ORDER BY createdAt DESC`).map(t => ({ id: t.id, name: t.name, equipmentType: t.equipmentType, testType: t.testType,
  version: t.version, fileType: extOf(t.stored), updatedAt: t.createdAt, url: fileUrl(t.stored), downloadUrl: dlUrl(t.stored), deleteUrl: `/api/test-templates/${t.id}` })));
route('DELETE', '/api/test-templates/:id', (req, u, id) => { const t = need(one('SELECT * FROM test_templates WHERE id=?', id), 'Template');
  const rows = all(`SELECT id, stored FROM test_templates WHERE ${TT_GROUP.replace(/t\.(\w+)/g, '?')}`, t.name, t.equipmentType, t.testType);
  rows.forEach(r => { run('DELETE FROM test_templates WHERE id=?', r.id); removeStored(r.stored); }); return { ok: true, deleted: rows.length }; });
route('POST', '/api/test-templates', async req => { const f = await readForm(req); const name = str(f, 'name'); if (!name) bad('The name is required.');
  const s = await saveUpload(f.get('file'), DOC_EXT, 50); const et = str(f, 'equipmentType'), tt = str(f, 'testType');
  const ver = (one('SELECT max(version) v FROM test_templates WHERE name=? AND coalesce(equipmentType,\'\')=coalesce(?,\'\') AND coalesce(testType,\'\')=coalesce(?,\'\')', name, et, tt)?.v || 0) + 1;
  run('INSERT INTO test_templates(name,equipmentType,testType,version,stored,createdAt) VALUES(?,?,?,?,?,?)', name, et, tt, ver, s, now()); return { ok: true }; });
route('GET', '/api/company-documents', () => all(`SELECT * FROM company_documents t WHERE version=(SELECT max(version) FROM company_documents WHERE ${CD_GROUP}) ORDER BY createdAt DESC`).map(d => ({ id: d.id, name: d.name, category: d.category, version: d.version,
  fileType: extOf(d.stored), updatedAt: d.createdAt, expiresOn: d.expiresOn, url: fileUrl(d.stored), downloadUrl: dlUrl(d.stored), deleteUrl: `/api/company-documents/${d.id}` })));
route('DELETE', '/api/company-documents/:id', (req, u, id) => { const t = need(one('SELECT * FROM company_documents WHERE id=?', id), 'Document');
  const rows = all(`SELECT id, stored FROM company_documents WHERE ${CD_GROUP.replace(/t\.(\w+)/g, '?')}`, t.name, t.category);
  rows.forEach(r => { run('DELETE FROM company_documents WHERE id=?', r.id); removeStored(r.stored); }); return { ok: true, deleted: rows.length }; });
route('POST', '/api/company-documents', async req => { const f = await readForm(req); const name = str(f, 'name'); if (!name) bad('The name is required.');
  const s = await saveUpload(f.get('file'), DOC_EXT, 50); const cat = str(f, 'category');
  const ver = (one('SELECT max(version) v FROM company_documents WHERE name=? AND coalesce(category,\'\')=coalesce(?,\'\')', name, cat)?.v || 0) + 1;
  run('INSERT INTO company_documents(name,category,version,expiresOn,stored,createdAt) VALUES(?,?,?,?,?,?)', name, cat, ver, str(f, 'expiresOn'), s, now()); return { ok: true }; });

/* ------------------------------------------------------------------ server */
const OPEN_API = ['/api/login'];
const CHANGE_API = ['/api/me', '/api/first-password', '/api/logout'];
const server = http.createServer((req, res) => {
  let u; try { u = new URL(req.url, 'http://local'); } catch { return send(res, 400, { error: 'Bad request' }); }
  let p; try { p = decodeURIComponent(u.pathname); } catch { return send(res, 400, { error: 'Bad request' }); }
  const user = sessionUser(req);
  return als.run({ user }, () => handle(req, res, u, p, user));
});
async function handle(req, res, u, p, user) {
  const redirect = to => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  try {
    /* sign-in gate */
    if (p.startsWith('/api/')) {
      if (!user && !OPEN_API.includes(p)) return send(res, 401, { error: 'Please sign in.', signIn: true });
      if (user?.mustChange && !CHANGE_API.includes(p) && !OPEN_API.includes(p)) return send(res, 403, { error: 'Please choose your password first.', changePassword: true });
    } else if (p.startsWith('/files/') || p.startsWith('/backups/')) {
      if (!user) return send(res, 401, { error: 'Please sign in.' });
      if (p.startsWith('/backups/') && user.role !== 'admin') return send(res, 403, { error: 'Forbidden' });
    } else if (p === '/' || /\.html$/i.test(p)) {
      const page = p === '/' ? '/index.html' : p;
      if (page !== '/login.html') {
        if (!user) return redirect('/login.html?next=' + encodeURIComponent(page.slice(1) + u.search + ''));
        if (user.mustChange) return redirect('/login.html?change=1');
      }
    }
    if (p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { // only this site may change data
        const o = req.headers.origin; if (o && new URL(o).host !== req.headers.host) return send(res, 403, { error: 'Forbidden' });
      }
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
        const m = p.match(r.re); if (!m) continue;
        const out = await r.fn(req, u, ...m.slice(1).map(Number));
        if (req.setCookie) res.setHeader('Set-Cookie', req.setCookie);
        return send(res, req.method === 'POST' ? 201 : 200, out);
      }
      return send(res, routes.some(r => r.re.test(p)) ? 405 : 404, { error: 'Not found' });
    }
    if (p.startsWith('/files/')) {
      const f = path.resolve(FILES, '.' + p.slice(6));
      if (!f.startsWith(FILES + path.sep)) return send(res, 404, { error: 'Not found' });
      return sendFile(req, res, f, { download: u.searchParams.has('download') });
    }
    if (p.startsWith('/backups/')) {
      const name = path.basename(p); if (!/^apc-backup-.*\.tar\.gz$/.test(name)) return send(res, 404, { error: 'Not found' });
      return sendFile(req, res, path.join(BACKUPS, name), { download: true });
    }
    let f = path.resolve(APP, '.' + (p === '/' ? '/index.html' : p));
    if (!f.startsWith(APP + path.sep) || /[\\/](server|data|node_modules|\.git)([\\/]|$)/.test(f.slice(APP.length))) return send(res, 404, { error: 'Not found' });
    if (!/\.(html|js|css|png|jpe?g|webp|svg|ico|gif|woff2)$/i.test(f)) return send(res, 404, { error: 'Not found' });
    return sendFile(req, res, f);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e); return send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
}

function openBrowser(url) {
  if (process.env.NO_BROWSER) return;
  const { spawn } = require('node:child_process');
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
}
/* Is the application already running on this port? Then just open it instead of starting a second copy. */
const isApcRunning = port => new Promise(ok => {
  const r = http.get({ host: '127.0.0.1', port, path: '/api/me', timeout: 1500 }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { const j = JSON.parse(b); ok('unreadNotifications' in j || j.signIn === true); } catch { ok(false); } });
  });
  r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false); });
});
function start(port, tries = 0) {
  server.once('error', async e => {
    if (e.code === 'EADDRINUSE' && await isApcRunning(port)) {
      console.log(`\n  APC Smart Engineering is already running: http://localhost:${port}\n  Opening it in the browser. You can close this window.\n`);
      openBrowser(`http://localhost:${port}`); setTimeout(() => process.exit(0), 1500); return;
    }
    if (e.code === 'EADDRINUSE' && tries < 10 && !process.env.PORT) return start(port + 1, tries + 1);
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Close the other program or set PORT.` : e.message); process.exit(1);
  });
  server.listen(port, HOST, () => {
    const url = `http://localhost:${port}`;
    console.log(`\n  APC Smart Engineering is running:  ${url}\n  Data folder: ${DATA}\n  Keep this window open while you use the application. Close it to stop.\n`);
    if (HOST === '0.0.0.0') console.log('  Other computers on the network can open it with this computer\'s IP address and port ' + port + '.\n');
    const temp = all('SELECT name, username, tempPassword FROM users WHERE mustChange=1 AND tempPassword IS NOT NULL');
    if (temp.length) {
      console.log('  First sign-in (each person chooses a new password after signing in):');
      temp.forEach(t => console.log(`     ${t.name.padEnd(18)} user name: ${t.username.padEnd(10)} temporary password: ${t.tempPassword}`));
      console.log('');
    }
    autoBackup(); setInterval(autoBackup, 3600e3).unref();
    openBrowser(url);
  });
}
start(PORT);
const stop = () => { try { db.close(); } catch {} process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
