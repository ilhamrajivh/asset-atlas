'use strict';
// Asset Atlas — Fixed Asset Register, Depreciation & Audit (local demo, fictional data)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { writeXlsx, readXlsx } = require('./xlsx');

const PORT = process.env.PORT || 4185;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'assetatlas.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, role TEXT, pass TEXT);
CREATE TABLE IF NOT EXISTS assets(id INTEGER PRIMARY KEY, code TEXT UNIQUE, barcode TEXT UNIQUE, name TEXT,
  category TEXT, brand TEXT, model TEXT, serial TEXT, location TEXT, room TEXT, custodian TEXT,
  acquired TEXT, cost INTEGER, residual INTEGER, life_months INTEGER, status TEXT DEFAULT 'active',
  condition TEXT DEFAULT 'good', disposed_at TEXT, disposal_proceeds INTEGER DEFAULT 0, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS depreciation(id INTEGER PRIMARY KEY, asset_id INTEGER, period TEXT,
  amount INTEGER, accumulated INTEGER, book_value INTEGER, UNIQUE(asset_id, period));
CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY, asset_id INTEGER, from_location TEXT,
  to_location TEXT, from_custodian TEXT, to_custodian TEXT, moved_at TEXT, reason TEXT, moved_by TEXT);
CREATE TABLE IF NOT EXISTS maintenance(id INTEGER PRIMARY KEY, asset_id INTEGER, due_date TEXT,
  completed_at TEXT, type TEXT, vendor TEXT, cost INTEGER DEFAULT 0, status TEXT DEFAULT 'scheduled');
CREATE TABLE IF NOT EXISTS asset_audits(id INTEGER PRIMARY KEY, asset_id INTEGER, cycle TEXT,
  scanned_at TEXT, result TEXT, location_seen TEXT, note TEXT, UNIQUE(asset_id, cycle));
CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, detail TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_asset_cat ON assets(category, location, status);
CREATE INDEX IF NOT EXISTS idx_dep_period ON depreciation(period);
CREATE INDEX IF NOT EXISTS idx_dep_asset ON depreciation(asset_id, period);
CREATE INDEX IF NOT EXISTS idx_maint_due ON maintenance(status, due_date);
CREATE INDEX IF NOT EXISTS idx_audit_cycle ON asset_audits(cycle, result);`);

const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();
const TODAY = '2026-12-26'; // demo "today" so seeded queues stay meaningful
const CURRENT_PERIOD = '2026-12';
function audit(email, action, detail) {
  db.prepare('INSERT INTO audit_logs(user_email,action,detail,created_at) VALUES(?,?,?,?)').run(email || '-', action, detail, now());
}

// ---------- parsing / normalization ----------
function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}
function parseMoney(raw) {
  if (typeof raw === 'number') return Math.round(raw);
  let s = String(raw ?? '').trim().replace(/rp\.?/i, '').replace(/\s/g, '');
  if (!s) return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 12.500.000
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ''); // 12,500,000
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
}
const normCode = raw => String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
const addMonths = (period, n) => {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const monthsBetween = (a, b) => { // inclusive count a..b, periods YYYY-MM
  const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number);
  return (by - ay) * 12 + (bm - am) + 1;
};
function depreciationSchedule(asset, throughPeriod = CURRENT_PERIOD) {
  const start = asset.acquired.slice(0, 7);
  const endByLife = addMonths(start, asset.life_months - 1);
  let end = throughPeriod < endByLife ? throughPeriod : endByLife;
  if (asset.disposed_at) {
    const disp = asset.disposed_at.slice(0, 7);
    if (disp < end) end = disp;
  }
  if (end < start) return [];
  const monthly = Math.round((asset.cost - asset.residual) / asset.life_months);
  const rows = [];
  let accumulated = 0;
  const count = monthsBetween(start, end);
  for (let i = 0; i < count; i++) {
    let amount = monthly;
    if (accumulated + amount > asset.cost - asset.residual) amount = asset.cost - asset.residual - accumulated;
    accumulated += amount;
    rows.push({ period: addMonths(start, i), amount, accumulated, book_value: asset.cost - accumulated });
  }
  return rows;
}
function rebuildDepreciation(assetId) {
  const asset = db.prepare('SELECT * FROM assets WHERE id=?').get(assetId);
  if (!asset) return 0;
  db.prepare('DELETE FROM depreciation WHERE asset_id=?').run(assetId);
  const ins = db.prepare('INSERT INTO depreciation(asset_id,period,amount,accumulated,book_value) VALUES(?,?,?,?,?)');
  const rows = depreciationSchedule(asset);
  for (const r of rows) ins.run(assetId, r.period, r.amount, r.accumulated, r.book_value);
  return rows.length;
}

// ---------- deterministic seed ----------
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ a >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const CATALOG = [
  { category: 'Laptops & Computers', prefix: 'IT', life: 48, cost: [6500000, 28000000], items: [['Lenovo', 'ThinkPad T14'], ['HP', 'EliteBook 840'], ['Dell', 'Latitude 5440'], ['Apple', 'MacBook Air M2'], ['ASUS', 'ExpertBook B5'], ['Acer', 'TravelMate P4']] },
  { category: 'Servers & Network', prefix: 'NW', life: 60, cost: [18000000, 145000000], items: [['Dell', 'PowerEdge R450'], ['HPE', 'ProLiant DL360'], ['Cisco', 'Catalyst 9300'], ['Ubiquiti', 'UniFi Dream Machine'], ['Synology', 'RS1221+ NAS'], ['MikroTik', 'CCR2004 Router']] },
  { category: 'Office Furniture', prefix: 'FN', life: 96, cost: [850000, 12500000], items: [['Indachi', 'Ergonomic Chair'], ['Chitose', 'Meeting Table 240'], ['Brother', 'Steel Filing Cabinet'], ['IKEA', 'BEKANT Desk'], ['Fantoni', 'Manager Desk'], ['Donati', 'Visitor Chair']] },
  { category: 'Vehicles', prefix: 'VH', life: 96, cost: [165000000, 485000000], items: [['Toyota', 'Avanza 1.5 G'], ['Toyota', 'Innova Zenix'], ['Daihatsu', 'Gran Max Pickup'], ['Isuzu', 'Traga Box'], ['Honda', 'Beat CBS'], ['Mitsubishi', 'Xpander Ultimate']] },
  { category: 'Machinery & Tools', prefix: 'MC', life: 120, cost: [4500000, 210000000], items: [['Makita', 'Cordless Drill Set'], ['Bosch', 'Rotary Hammer'], ['Krisbow', 'Air Compressor 100L'], ['Miller', 'Welding Machine'], ['Honda', 'Generator 5kVA'], ['Karcher', 'Pressure Washer']] },
  { category: 'HVAC & Electrical', prefix: 'EL', life: 84, cost: [3800000, 68000000], items: [['Daikin', 'Split AC 1.5 PK'], ['Panasonic', 'Split AC 2 PK'], ['APC', 'Smart-UPS 3000VA'], ['Schneider', 'Panel Board 3 Phase'], ['Mitsubishi', 'Ceiling Cassette AC'], ['Legrand', 'Floor Box Outlet']] },
  { category: 'Audio Visual', prefix: 'AV', life: 60, cost: [2400000, 42000000], items: [['Epson', 'Projector EB-X51'], ['Samsung', 'Display 55 inch'], ['LG', 'Smart TV 65 inch'], ['Logitech', 'MeetUp Conference Cam'], ['JBL', 'Ceiling Speaker Pair'], ['BenQ', 'Interactive Flat Panel']] },
  { category: 'Warehouse Equipment', prefix: 'WH', life: 96, cost: [3200000, 185000000], items: [['Toyota', 'Forklift 2.5 Ton'], ['Krisbow', 'Hand Pallet 2 Ton'], ['Zebra', 'Barcode Printer ZT230'], ['Honeywell', 'Handheld Scanner'], ['Brother', 'Label Printer QL-820'], ['Avery', 'Platform Scale 300kg']] },
];
const LOCATIONS = ['Jakarta HQ', 'Surabaya Branch', 'Bandung Branch', 'Medan Branch', 'Makassar Hub', 'Semarang Depot'];
const ROOMS = ['Finance Room', 'Operations Floor', 'IT Server Room', 'Meeting Room A', 'Meeting Room B', 'Warehouse Bay 1', 'Warehouse Bay 2', 'Reception', 'Training Room', 'Manager Office', 'Archive Room', 'Workshop'];
const FIRST = ['Adi','Aditya','Agung','Ahmad','Aisyah','Akbar','Alina','Amalia','Andi','Angela','Angga','Ani','Anton','Arief','Arum','Ayu','Bagas','Bayu','Bella','Bima','Bram','Cahya','Chandra','Citra','Clara','Dani','Daniel','Dara','David','Dewi','Dian','Dimas','Dina','Dita','Dodi','Eka','Eko','Elina','Endah','Eric','Eva','Fajar','Farhan','Fauzi','Firman','Fitri','Gabriel','Galih','Gilang','Gita','Grace','Hadi','Hafiz','Hana','Hendra','Heni','Heru','Ian','Ibrahim','Icha','Ida','Ihsan','Imam','Indah','Indra','Intan','Jaka','James','Jan','Kadek','Kartika','Krisna','Laras','Made','Maya','Nadia','Oscar','Putri','Rian','Sari','Tono','Utami','Vina','Wahyu','Yoga','Zahra','Raka','Rani','Rudi','Rina','Sinta','Tania','Umar','Vera','Wulan','Yusuf','Zaki','Lukman','Mira','Nanda','Oki','Pandu','Qori','Ratna','Satria','Tegar'];
const LAST = ['Saputra','Wijaya','Pratama','Nugraha','Hidayat','Kusuma','Santoso','Purnama','Firmansyah','Laksmana','Nugroho','Permana','Ramadhan','Setiawan','Utama','Wibowo','Ananda','Budiman','Darmadi','Effendi','Gunawan','Hartono','Irawan','Handoko','Kurniawan','Pramudya','Salim','Halim','Suryana','Wardana','Pangestu','Maulana','Hakim','Mulyadi','Akbar','Rizki','Aritonang','Ginting','Harahap','Hasibuan','Manurung','Marpaung','Nainggolan','Nasution','Panggabean','Pardede','Pasaribu','Purba','Samosir','Saragih','Sibarani','Sihombing','Silaban','Silalahi','Simanjuntak','Simbolon','Sinaga','Batubara','Caniago','Jambak','Koto','Piliang','Adiwijaya','Suharto','Kusnadi','Syahputra'];
const VENDORS = ['PT Servis Prima', 'CV Teknik Mandiri', 'PT Sarana Komputer', 'Bengkel Resmi Cabang', 'PT Elektro Nusantara', 'CV Perawatan Gedung'];
const MAINT_TYPES = ['Preventive service', 'Calibration', 'Safety inspection', 'Deep cleaning', 'Firmware update', 'Part replacement'];
const MOVE_REASONS = ['Team relocation', 'Branch transfer', 'Project assignment', 'Room renovation', 'Custodian change', 'Warehouse consolidation'];

function seed() {
  db.exec(`DELETE FROM asset_audits; DELETE FROM maintenance; DELETE FROM movements;
    DELETE FROM depreciation; DELETE FROM assets; DELETE FROM audit_logs; DELETE FROM users;`);
  const insU = db.prepare('INSERT INTO users(email,name,role,pass) VALUES(?,?,?,?)');
  insU.run('admin@demo.example', 'Admin Demo', 'admin', hash('admin123'));
  insU.run('operator@demo.example', 'Operator Demo', 'operator', hash('operator123'));
  const rnd = mulberry32(20261226);
  const pick = arr => arr[Math.floor(rnd() * arr.length)];
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const custodians = [];
  for (let i = 0; i < 240; i++) custodians.push(`${FIRST[(i * 37) % FIRST.length]} ${LAST[(i * 53) % LAST.length]}`);
  const TOTAL = 3500;
  db.exec('BEGIN');
  try {
    const insA = db.prepare(`INSERT INTO assets(code,barcode,name,category,brand,model,serial,location,room,custodian,
      acquired,cost,residual,life_months,status,condition,disposed_at,disposal_proceeds) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const assets = [];
    for (let i = 0; i < TOTAL; i++) {
      const cat = CATALOG[i % CATALOG.length === 0 ? ri(0, CATALOG.length - 1) : Math.floor(Math.pow(rnd(), 1.25) * CATALOG.length)];
      const [brand, model] = pick(cat.items);
      const year = 2019 + Math.floor(Math.pow(rnd(), 0.72) * 8); // weighted recent, 2019..2026
      const month = ri(1, 12), day = ri(1, 28);
      const acquired = `${Math.min(year, 2026)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cost = Math.round((cat.cost[0] + rnd() * (cat.cost[1] - cat.cost[0])) / 1000) * 1000;
      const residual = Math.round(cost * (0.03 + rnd() * 0.07) / 1000) * 1000;
      const roll = rnd();
      const status = roll < 0.84 ? 'active' : roll < 0.89 ? 'maintenance' : roll < 0.94 ? 'idle' : 'disposed';
      const condition = status === 'disposed' ? 'retired' : rnd() < 0.82 ? 'good' : rnd() < 0.7 ? 'fair' : 'damaged';
      const disposedAt = status === 'disposed' ? `2026-${String(ri(1, 11)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}` : null;
      if (disposedAt && disposedAt < acquired) { /* keep register honest: disposal after acquisition */ }
      const code = `${cat.prefix}-${String(i + 1).padStart(5, '0')}`;
      const barcode = `899${String(100000000 + i * 7919).slice(0, 9)}`;
      const info = insA.run(code, barcode, `${brand} ${model}`, cat.category, brand, model,
        `SN${String(700000 + i * 104729 % 899999)}`, pick(LOCATIONS), pick(ROOMS), pick(custodians),
        acquired, cost, residual, cat.life, status, condition,
        disposedAt && disposedAt > acquired ? disposedAt : (status === 'disposed' ? '2026-11-15' : null),
        status === 'disposed' ? Math.round(cost * rnd() * 0.18 / 1000) * 1000 : 0);
      assets.push({ id: Number(info.lastInsertRowid), code, category: cat.category, acquired, cost, residual,
        life_months: cat.life, status, disposed_at: disposedAt && disposedAt > acquired ? disposedAt : (status === 'disposed' ? '2026-11-15' : null) });
    }
    // depreciation ledger: one row per asset per month, straight line
    const insD = db.prepare('INSERT INTO depreciation(asset_id,period,amount,accumulated,book_value) VALUES(?,?,?,?,?)');
    for (const a of assets) for (const r of depreciationSchedule(a)) insD.run(a.id, r.period, r.amount, r.accumulated, r.book_value);
    // movements
    const insM = db.prepare('INSERT INTO movements(asset_id,from_location,to_location,from_custodian,to_custodian,moved_at,reason,moved_by) VALUES(?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 5200; i++) {
      const a = assets[ri(0, assets.length - 1)];
      insM.run(a.id, pick(LOCATIONS), pick(LOCATIONS), pick(custodians), pick(custodians),
        `202${ri(3, 6)}-${String(ri(1, 12)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}`,
        pick(MOVE_REASONS), 'operator@demo.example');
    }
    // maintenance schedule: past completed + upcoming/overdue queue
    const insMt = db.prepare('INSERT INTO maintenance(asset_id,due_date,completed_at,type,vendor,cost,status) VALUES(?,?,?,?,?,?,?)');
    for (let i = 0; i < 4400; i++) {
      const a = assets[ri(0, assets.length - 1)];
      const past = rnd() < 0.72;
      const due = past ? `2026-${String(ri(1, 12)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}`
        : (rnd() < 0.45 ? `2026-12-${String(ri(27, 31)).padStart(2, '0')}` : `2027-${String(ri(1, 6)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}`);
      const done = past && due <= TODAY && rnd() < 0.965;
      insMt.run(a.id, due, done ? due : null, pick(MAINT_TYPES), pick(VENDORS),
        done ? Math.round((150000 + rnd() * 4500000) / 1000) * 1000 : 0, done ? 'completed' : 'scheduled');
    }
    // physical audits: two cycles, barcode scan results
    const insAu = db.prepare('INSERT INTO asset_audits(asset_id,cycle,scanned_at,result,location_seen,note) VALUES(?,?,?,?,?,?)');
    const live = assets.filter(a => a.status !== 'disposed');
    const auditCycle = (cycle, count, datePrefix) => {
      const shuffled = [...live].sort(() => rnd() - 0.5).slice(0, count);
      for (const a of shuffled) {
        const roll = rnd();
        const result = roll < 0.93 ? 'found' : roll < 0.965 ? 'damaged' : 'missing';
        insAu.run(a.id, cycle, `${datePrefix}-${String(ri(1, 28)).padStart(2, '0')}`, result,
          result === 'missing' ? '' : pick(LOCATIONS),
          result === 'found' ? 'Barcode scanned, matches register' : result === 'damaged' ? 'Found with visible damage, photo attached' : 'Not found at registered location');
      }
    };
    auditCycle('2026-H1', 2900, '2026-06');
    auditCycle('2026-H2', 3200, '2026-12');
    audit('admin@demo.example', 'seed', `Demo workspace seeded with ${TOTAL} assets`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
if (!db.prepare('SELECT COUNT(*) c FROM assets').get().c) seed();

// ---------- http helpers ----------
const sessions = new Map();
const send = (res, code, body, type = 'application/json') => {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
};
const readBody = req => new Promise(resolve => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
});
async function readJson(req) {
  const buf = await readBody(req);
  try { return JSON.parse(buf.toString() || '{}'); } catch { return {}; }
}
function auth(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  return sessions.get(token) || null;
}
const escCsv = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // formula-injection safe
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === ';') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}
const HEADER_ALIASES = {
  code: ['code', 'asset code', 'kode aset', 'kode', 'asset id'],
  barcode: ['barcode', 'bar code', 'kode batang'],
  name: ['name', 'asset name', 'nama aset', 'nama', 'description', 'deskripsi'],
  category: ['category', 'kategori', 'asset category'],
  brand: ['brand', 'merk', 'merek'], model: ['model', 'tipe', 'type'],
  serial: ['serial', 'serial number', 'nomor seri', 'sn'],
  location: ['location', 'lokasi', 'branch', 'cabang'], room: ['room', 'ruangan', 'ruang'],
  custodian: ['custodian', 'penanggung jawab', 'pic', 'holder', 'pemegang'],
  acquired: ['acquired', 'acquisition date', 'tanggal perolehan', 'purchase date', 'tanggal beli', 'date'],
  cost: ['cost', 'acquisition cost', 'harga perolehan', 'harga', 'price', 'nilai perolehan'],
  residual: ['residual', 'residual value', 'nilai residu', 'nilai sisa'],
  life_months: ['life months', 'useful life', 'masa manfaat', 'life', 'umur ekonomis'],
  status: ['status'], condition: ['condition', 'kondisi'],
};
function mapHeaders(headerRow) {
  const map = {};
  headerRow.forEach((h, idx) => {
    const key = String(h || '').trim().toLowerCase();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key) && map[field] === undefined) map[field] = idx;
    }
  });
  return map;
}

function dashboard() {
  const q = sql => db.prepare(sql).get();
  const totals = q(`SELECT COUNT(*) assets,
    SUM(CASE WHEN status!='disposed' THEN 1 ELSE 0 END) live,
    SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) active,
    SUM(CASE WHEN status='maintenance' THEN 1 ELSE 0 END) maintenance,
    SUM(CASE WHEN status='idle' THEN 1 ELSE 0 END) idle,
    SUM(CASE WHEN status='disposed' THEN 1 ELSE 0 END) disposed,
    SUM(CASE WHEN status!='disposed' THEN cost ELSE 0 END) gross_cost
    FROM assets WHERE deleted_at IS NULL`);
  const book = q(`SELECT COALESCE(SUM(d.book_value),0) book_value, COALESCE(SUM(d.accumulated),0) accumulated
    FROM depreciation d JOIN assets a ON a.id=d.asset_id
    WHERE a.deleted_at IS NULL AND a.status!='disposed'
    AND d.period=(SELECT MAX(period) FROM depreciation WHERE asset_id=a.id)`);
  const depMonth = q(`SELECT COALESCE(SUM(amount),0) amount, COUNT(*) rows FROM depreciation WHERE period='${CURRENT_PERIOD}'`);
  const depRows = q('SELECT COUNT(*) c FROM depreciation').c;
  const auditH2 = db.prepare(`SELECT result, COUNT(*) c FROM asset_audits WHERE cycle='2026-H2' GROUP BY result`).all();
  const auditTotal = auditH2.reduce((s, r) => s + r.c, 0);
  const maint = q(`SELECT SUM(CASE WHEN status='scheduled' AND due_date<'${TODAY}' THEN 1 ELSE 0 END) overdue,
    SUM(CASE WHEN status='scheduled' AND due_date>='${TODAY}' THEN 1 ELSE 0 END) upcoming,
    SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) completed FROM maintenance`);
  const byCategory = db.prepare(`SELECT category, COUNT(*) assets, SUM(cost) cost FROM assets
    WHERE deleted_at IS NULL AND status!='disposed' GROUP BY category ORDER BY cost DESC`).all();
  const byLocation = db.prepare(`SELECT location, COUNT(*) assets, SUM(cost) cost FROM assets
    WHERE deleted_at IS NULL AND status!='disposed' GROUP BY location ORDER BY assets DESC`).all();
  const depTrend = db.prepare(`SELECT period, SUM(amount) amount FROM depreciation
    WHERE period>='2026-01' GROUP BY period ORDER BY period`).all();
  const recent = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 8').all();
  return { today: TODAY, period: CURRENT_PERIOD, totals, book, depMonth, depRows,
    audit: { cycle: '2026-H2', total: auditTotal, byResult: Object.fromEntries(auditH2.map(r => [r.result, r.c])) },
    maintenance: maint, byCategory, byLocation, depTrend, recent };
}

const EXPORTS = {
  assets: () => db.prepare(`SELECT code,barcode,name,category,brand,model,serial,location,room,custodian,
    acquired,cost,residual,life_months,status,condition FROM assets WHERE deleted_at IS NULL ORDER BY code`).all(),
  depreciation: () => db.prepare(`SELECT a.code,d.period,d.amount,d.accumulated,d.book_value
    FROM depreciation d JOIN assets a ON a.id=d.asset_id WHERE d.period='${CURRENT_PERIOD}' ORDER BY a.code`).all(),
  audit: () => db.prepare(`SELECT a.code,a.barcode,a.name,au.cycle,au.scanned_at,au.result,au.location_seen,au.note
    FROM asset_audits au JOIN assets a ON a.id=au.asset_id WHERE au.cycle='2026-H2' ORDER BY a.code`).all(),
  maintenance: () => db.prepare(`SELECT a.code,a.name,m.due_date,m.completed_at,m.type,m.vendor,m.cost,m.status
    FROM maintenance m JOIN assets a ON a.id=m.asset_id ORDER BY m.due_date DESC LIMIT 5000`).all(),
};

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/login' && req.method === 'POST') {
    const { email, password } = await readJson(req);
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(email || '').trim().toLowerCase());
    if (!user || user.pass !== hash(String(password || ''))) return send(res, 401, { error: 'Invalid email or password' });
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { email: user.email, name: user.name, role: user.role });
    audit(user.email, 'login', `${user.role} signed in`);
    return send(res, 200, { token, user: { email: user.email, name: user.name, role: user.role } });
  }
  const user = auth(req);
  if (!user) return send(res, 401, { error: 'Please sign in' });
  const adminOnly = () => user.role !== 'admin' ? (send(res, 403, { error: 'Admin role required' }), true) : false;

  if (p === '/api/me') return send(res, 200, { user });
  if (p === '/api/dashboard') return send(res, 200, dashboard());
  if (p === '/api/meta') return send(res, 200, {
    categories: CATALOG.map(c => c.category), locations: LOCATIONS,
    statuses: ['active', 'maintenance', 'idle', 'disposed'], conditions: ['good', 'fair', 'damaged', 'retired'],
  });

  if (p === '/api/assets' && req.method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const category = url.searchParams.get('category') || '';
    const location = url.searchParams.get('location') || '';
    const status = url.searchParams.get('status') || '';
    const page = Math.max(1, +url.searchParams.get('page') || 1);
    const per = Math.min(100, Math.max(5, +url.searchParams.get('per') || 25));
    const where = ['a.deleted_at IS NULL'], args = [];
    if (q) { where.push('(a.code LIKE ? OR a.barcode LIKE ? OR a.name LIKE ? OR a.serial LIKE ? OR a.custodian LIKE ?)'); const like = `%${q}%`; args.push(like, like, like, like, like); }
    if (category) { where.push('a.category=?'); args.push(category); }
    if (location) { where.push('a.location=?'); args.push(location); }
    if (status) { where.push('a.status=?'); args.push(status); }
    const total = db.prepare(`SELECT COUNT(*) c FROM assets a WHERE ${where.join(' AND ')}`).get(...args).c;
    const rows = db.prepare(`SELECT a.*,
      (SELECT book_value FROM depreciation WHERE asset_id=a.id ORDER BY period DESC LIMIT 1) book_value,
      (SELECT accumulated FROM depreciation WHERE asset_id=a.id ORDER BY period DESC LIMIT 1) accumulated
      FROM assets a WHERE ${where.join(' AND ')} ORDER BY a.code LIMIT ? OFFSET ?`).all(...args, per, (page - 1) * per);
    return send(res, 200, { rows, total, page, pages: Math.max(1, Math.ceil(total / per)) });
  }
  if (p === '/api/assets' && req.method === 'POST') {
    const b = await readJson(req);
    const code = normCode(b.code), barcode = normCode(b.barcode);
    const cost = parseMoney(b.cost), acquired = parseDate(b.acquired);
    if (!code || !barcode || !b.name || !acquired || !cost || cost <= 0)
      return send(res, 400, { error: 'Code, barcode, name, acquisition date and a positive cost are required' });
    if (db.prepare('SELECT id FROM assets WHERE code=? OR barcode=?').get(code, barcode))
      return send(res, 409, { error: 'Asset code or barcode already exists' });
    const info = db.prepare(`INSERT INTO assets(code,barcode,name,category,brand,model,serial,location,room,custodian,
      acquired,cost,residual,life_months,status,condition) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      code, barcode, String(b.name).trim(), b.category || 'Office Furniture', b.brand || '', b.model || '',
      b.serial || '', b.location || LOCATIONS[0], b.room || '', b.custodian || '', acquired, cost,
      parseMoney(b.residual) || 0, Math.max(1, +b.life_months || 60), b.status || 'active', b.condition || 'good');
    rebuildDepreciation(Number(info.lastInsertRowid));
    audit(user.email, 'asset.create', `${code} ${b.name}`);
    return send(res, 201, { id: Number(info.lastInsertRowid), code });
  }
  const assetMatch = p.match(/^\/api\/assets\/(\d+)(\/(transfer|dispose))?$/);
  if (assetMatch) {
    const id = +assetMatch[1];
    const asset = db.prepare('SELECT * FROM assets WHERE id=? AND deleted_at IS NULL').get(id);
    if (!asset) return send(res, 404, { error: 'Asset not found' });
    if (req.method === 'GET') {
      const depreciation = db.prepare('SELECT * FROM depreciation WHERE asset_id=? ORDER BY period DESC LIMIT 24').all(id);
      const movements = db.prepare('SELECT * FROM movements WHERE asset_id=? ORDER BY moved_at DESC LIMIT 20').all(id);
      const maintenance = db.prepare('SELECT * FROM maintenance WHERE asset_id=? ORDER BY due_date DESC LIMIT 20').all(id);
      const audits = db.prepare('SELECT * FROM asset_audits WHERE asset_id=? ORDER BY cycle DESC').all(id);
      const latest = depreciation[0] || null;
      return send(res, 200, { asset, latest, depreciation, movements, maintenance, audits });
    }
    if (req.method === 'PUT') {
      const b = await readJson(req);
      db.prepare(`UPDATE assets SET name=?,category=?,location=?,room=?,custodian=?,status=?,condition=? WHERE id=?`)
        .run(b.name || asset.name, b.category || asset.category, b.location || asset.location,
          b.room ?? asset.room, b.custodian ?? asset.custodian, b.status || asset.status, b.condition || asset.condition, id);
      audit(user.email, 'asset.update', asset.code);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      if (adminOnly()) return;
      db.prepare('UPDATE assets SET deleted_at=? WHERE id=?').run(now(), id);
      audit(user.email, 'asset.delete', asset.code);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && assetMatch[3] === 'transfer') {
      const b = await readJson(req);
      const toLocation = b.to_location || asset.location, toCustodian = b.to_custodian || asset.custodian;
      db.prepare('INSERT INTO movements(asset_id,from_location,to_location,from_custodian,to_custodian,moved_at,reason,moved_by) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, asset.location, toLocation, asset.custodian, toCustodian, TODAY, b.reason || 'Transfer', user.email);
      db.prepare('UPDATE assets SET location=?,room=?,custodian=? WHERE id=?').run(toLocation, b.to_room ?? asset.room, toCustodian, id);
      audit(user.email, 'asset.transfer', `${asset.code} ${asset.location} -> ${toLocation}`);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && assetMatch[3] === 'dispose') {
      if (adminOnly()) return;
      const b = await readJson(req);
      db.prepare("UPDATE assets SET status='disposed',condition='retired',disposed_at=?,disposal_proceeds=? WHERE id=?")
        .run(parseDate(b.disposed_at) || TODAY, parseMoney(b.proceeds) || 0, id);
      rebuildDepreciation(id);
      audit(user.email, 'asset.dispose', asset.code);
      return send(res, 200, { ok: true });
    }
  }

  if (p === '/api/depreciation' && req.method === 'GET') {
    const period = url.searchParams.get('period') || CURRENT_PERIOD;
    const page = Math.max(1, +url.searchParams.get('page') || 1), per = 25;
    const summary = db.prepare(`SELECT COUNT(*) rows, COALESCE(SUM(amount),0) amount,
      COALESCE(SUM(accumulated),0) accumulated, COALESCE(SUM(book_value),0) book_value
      FROM depreciation WHERE period=?`).get(period);
    const rows = db.prepare(`SELECT a.code,a.name,a.category,a.cost,d.period,d.amount,d.accumulated,d.book_value
      FROM depreciation d JOIN assets a ON a.id=d.asset_id WHERE d.period=? ORDER BY a.code LIMIT ? OFFSET ?`)
      .all(period, per, (page - 1) * per);
    const byCategory = db.prepare(`SELECT a.category, COUNT(*) rows, SUM(d.amount) amount, SUM(d.book_value) book_value
      FROM depreciation d JOIN assets a ON a.id=d.asset_id WHERE d.period=? GROUP BY a.category ORDER BY amount DESC`).all(period);
    return send(res, 200, { period, summary, rows, byCategory, page, pages: Math.max(1, Math.ceil(summary.rows / per)) });
  }

  if (p === '/api/audit' && req.method === 'GET') {
    const cycle = url.searchParams.get('cycle') || '2026-H2';
    const result = url.searchParams.get('result') || '';
    const page = Math.max(1, +url.searchParams.get('page') || 1), per = 25;
    const counts = db.prepare('SELECT result, COUNT(*) c FROM asset_audits WHERE cycle=? GROUP BY result').all(cycle);
    const total = counts.reduce((s, r) => s + r.c, 0);
    const where = ['au.cycle=?'], args = [cycle];
    if (result) { where.push('au.result=?'); args.push(result); }
    const filtered = db.prepare(`SELECT COUNT(*) c FROM asset_audits au WHERE ${where.join(' AND ')}`).get(...args).c;
    const rows = db.prepare(`SELECT au.*,a.code,a.barcode,a.name,a.location,a.custodian FROM asset_audits au
      JOIN assets a ON a.id=au.asset_id WHERE ${where.join(' AND ')} ORDER BY au.result, a.code LIMIT ? OFFSET ?`)
      .all(...args, per, (page - 1) * per);
    const live = db.prepare("SELECT COUNT(*) c FROM assets WHERE deleted_at IS NULL AND status!='disposed'").get().c;
    return send(res, 200, { cycle, total, live, coverage: live ? Math.round(total / live * 1000) / 10 : 0,
      byResult: Object.fromEntries(counts.map(r => [r.result, r.c])), rows, page, pages: Math.max(1, Math.ceil(filtered / per)) });
  }
  if (p === '/api/audit/scan' && req.method === 'POST') {
    const b = await readJson(req);
    const asset = db.prepare('SELECT * FROM assets WHERE barcode=? OR code=?').get(normCode(b.barcode), normCode(b.barcode));
    if (!asset) return send(res, 404, { error: 'Barcode not found in register' });
    const result = ['found', 'missing', 'damaged'].includes(b.result) ? b.result : 'found';
    db.prepare(`INSERT INTO asset_audits(asset_id,cycle,scanned_at,result,location_seen,note) VALUES(?,?,?,?,?,?)
      ON CONFLICT(asset_id,cycle) DO UPDATE SET scanned_at=excluded.scanned_at,result=excluded.result,
      location_seen=excluded.location_seen,note=excluded.note`)
      .run(asset.id, b.cycle || '2026-H2', TODAY, result, b.location_seen || asset.location, b.note || 'Scanned in Asset Atlas');
    if (result === 'damaged') db.prepare("UPDATE assets SET condition='damaged' WHERE id=?").run(asset.id);
    audit(user.email, 'audit.scan', `${asset.code} ${result}`);
    return send(res, 200, { ok: true, code: asset.code, name: asset.name, result });
  }

  if (p === '/api/maintenance' && req.method === 'GET') {
    const status = url.searchParams.get('status') || 'scheduled';
    const page = Math.max(1, +url.searchParams.get('page') || 1), per = 25;
    const total = db.prepare('SELECT COUNT(*) c FROM maintenance WHERE status=?').get(status).c;
    const rows = db.prepare(`SELECT m.*,a.code,a.name,a.location FROM maintenance m JOIN assets a ON a.id=m.asset_id
      WHERE m.status=? ORDER BY m.due_date ASC LIMIT ? OFFSET ?`).all(status, per, (page - 1) * per);
    const summary = db.prepare(`SELECT SUM(CASE WHEN status='scheduled' AND due_date<'${TODAY}' THEN 1 ELSE 0 END) overdue,
      SUM(CASE WHEN status='scheduled' AND due_date>='${TODAY}' THEN 1 ELSE 0 END) upcoming,
      SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) completed,
      COALESCE(SUM(CASE WHEN status='completed' THEN cost ELSE 0 END),0) completed_cost FROM maintenance`).get();
    return send(res, 200, { rows, total, page, pages: Math.max(1, Math.ceil(total / per)), summary });
  }
  const maintMatch = p.match(/^\/api\/maintenance\/(\d+)\/complete$/);
  if (maintMatch && req.method === 'POST') {
    const b = await readJson(req);
    const row = db.prepare('SELECT * FROM maintenance WHERE id=?').get(+maintMatch[1]);
    if (!row) return send(res, 404, { error: 'Maintenance job not found' });
    db.prepare("UPDATE maintenance SET status='completed',completed_at=?,cost=? WHERE id=?")
      .run(TODAY, parseMoney(b.cost) || row.cost || 0, row.id);
    audit(user.email, 'maintenance.complete', `job ${row.id}`);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/maintenance' && req.method === 'POST') {
    const b = await readJson(req);
    const asset = db.prepare('SELECT * FROM assets WHERE code=? OR barcode=? OR id=?').get(normCode(b.code), normCode(b.code), +b.asset_id || 0);
    if (!asset || !parseDate(b.due_date)) return send(res, 400, { error: 'Valid asset code and due date are required' });
    const info = db.prepare('INSERT INTO maintenance(asset_id,due_date,type,vendor,cost,status) VALUES(?,?,?,?,?,?)')
      .run(asset.id, parseDate(b.due_date), b.type || 'Preventive service', b.vendor || '', parseMoney(b.cost) || 0, 'scheduled');
    audit(user.email, 'maintenance.schedule', asset.code);
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }

  if (p === '/api/import' && req.method === 'POST') {
    const b = await readJson(req);
    let rows;
    try {
      rows = b.format === 'xlsx' ? readXlsx(Buffer.from(b.data || '', 'base64')) : parseCsv(String(b.data || ''));
    } catch { return send(res, 400, { error: 'Could not read the uploaded file' }); }
    if (!rows.length) return send(res, 400, { error: 'File is empty' });
    const map = mapHeaders(rows[0]);
    if (map.code === undefined || map.name === undefined || map.cost === undefined)
      return send(res, 400, { error: 'Header must include asset code, name and cost (Indonesian aliases accepted)' });
    const get = (row, field) => map[field] === undefined ? '' : String(row[map[field]] ?? '').trim();
    let success = 0, failed = 0, duplicate = 0;
    const errors = [];
    const seen = new Set();
    db.exec('BEGIN');
    try {
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i], line = i + 1;
        const code = normCode(get(row, 'code'));
        const barcode = normCode(get(row, 'barcode')) || code;
        const name = get(row, 'name');
        const cost = parseMoney(get(row, 'cost'));
        const acquired = parseDate(get(row, 'acquired')) || TODAY;
        if (!code || !name || !cost || cost <= 0) {
          failed++; if (errors.length < 30) errors.push(`Line ${line}: missing code/name or invalid cost`); continue;
        }
        if (seen.has(code) || seen.has(barcode) ||
            db.prepare('SELECT id FROM assets WHERE code=? OR barcode=?').get(code, barcode)) {
          duplicate++; if (errors.length < 30) errors.push(`Line ${line}: duplicate code/barcode ${code}`); continue;
        }
        seen.add(code); seen.add(barcode);
        const info = db.prepare(`INSERT INTO assets(code,barcode,name,category,brand,model,serial,location,room,custodian,
          acquired,cost,residual,life_months,status,condition) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          code, barcode, name, get(row, 'category') || 'Office Furniture', get(row, 'brand'), get(row, 'model'),
          get(row, 'serial'), get(row, 'location') || LOCATIONS[0], get(row, 'room'), get(row, 'custodian'),
          acquired, cost, parseMoney(get(row, 'residual')) || 0,
          Math.max(1, parseInt(get(row, 'life_months'), 10) || 60),
          ['active', 'maintenance', 'idle', 'disposed'].includes(get(row, 'status').toLowerCase()) ? get(row, 'status').toLowerCase() : 'active',
          ['good', 'fair', 'damaged'].includes(get(row, 'condition').toLowerCase()) ? get(row, 'condition').toLowerCase() : 'good');
        rebuildDepreciation(Number(info.lastInsertRowid));
        success++;
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const total = rows.length - 1;
    audit(user.email, 'asset.import', `${total} in = ${success} ok + ${failed} failed + ${duplicate} duplicate`);
    return send(res, 200, { total, success, failed, duplicate, errors });
  }

  if (p === '/api/export' && req.method === 'GET') {
    const type = url.searchParams.get('type') || 'assets';
    const format = url.searchParams.get('format') || 'csv';
    if (!EXPORTS[type]) return send(res, 400, { error: 'Unknown export type' });
    const rows = EXPORTS[type]();
    const headers = rows.length ? Object.keys(rows[0]) : ['empty'];
    audit(user.email, 'export', `${type}.${format} ${rows.length} rows`);
    if (format === 'xlsx') {
      const buf = writeXlsx([headers, ...rows.map(r => headers.map(h => typeof r[h] === 'string' && /^[=+\-@]/.test(r[h]) ? "'" + r[h] : r[h]))], 'Asset Atlas');
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="asset-atlas-${type}.xlsx"` });
      return res.end(buf);
    }
    const csv = [headers.join(','), ...rows.map(r => headers.map(h => escCsv(r[h])).join(','))].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="asset-atlas-${type}.csv"` });
    return res.end(csv);
  }

  if (p === '/api/audit-logs') return send(res, 200, { rows: db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all() });
  if (p === '/api/reset' && req.method === 'POST') {
    if (adminOnly()) return;
    seed();
    audit(user.email, 'workspace.reset', 'Demo workspace reset');
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(__dirname, '..', 'public', file);
    if (!full.startsWith(path.join(__dirname, '..', 'public')) || !fs.existsSync(full)) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Server error' });
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Asset Atlas listening on http://127.0.0.1:${PORT}`));
module.exports = { server, db, seed, depreciationSchedule, parseMoney, parseDate, parseCsv };
