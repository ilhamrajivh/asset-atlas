'use strict';
// Asset Atlas tests: spawn the real server on a scratch DB and exercise the API.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4595;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(os.tmpdir(), `assetatlas-test-${Date.now()}.db`);
let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log('PASS', name); }
  else { failed++; console.log('FAIL', name, extra); }
}
async function req(p, { method = 'GET', token = '', body } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, json, text, headers: res.headers };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbFile }, stdio: 'pipe',
  });
  let serverLog = '';
  server.stdout.on('data', d => { serverLog += d; });
  server.stderr.on('data', d => { serverLog += d; });
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE + '/'); if (r.ok) break; } catch { /* booting + seeding */ }
      await sleep(500);
    }
    const home = await req('/');
    check('home page serves Asset Atlas', home.status === 200 && home.text.includes('Asset Atlas'));
    check('unauthenticated API is rejected', (await req('/api/dashboard')).status === 401);
    check('wrong password is rejected', (await req('/api/login', { method: 'POST', body: { email: 'admin@demo.example', password: 'nope' } })).status === 401);
    const admin = (await req('/api/login', { method: 'POST', body: { email: 'admin@demo.example', password: 'admin123' } })).json;
    const operator = (await req('/api/login', { method: 'POST', body: { email: 'operator@demo.example', password: 'operator123' } })).json;
    check('admin login works', !!admin.token && admin.user.role === 'admin');
    check('operator login works', !!operator.token && operator.user.role === 'operator');
    const A = admin.token, O = operator.token;

    const d = (await req('/api/dashboard', { token: A })).json;
    check('seed has 3,500 assets', d.totals.assets === 3500, JSON.stringify(d.totals));
    check('status counts reconcile to total',
      d.totals.active + d.totals.maintenance + d.totals.idle + d.totals.disposed === d.totals.assets);
    check('live = total - disposed', d.totals.live === d.totals.assets - d.totals.disposed);
    check('book value is positive and below gross cost', d.book.book_value > 0 && d.book.book_value < d.totals.gross_cost);
    check('book value = gross cost - accumulated (live assets)',
      Math.abs(d.book.book_value - (d.totals.gross_cost - d.book.accumulated)) < 3500,
      `${d.book.book_value} vs ${d.totals.gross_cost - d.book.accumulated}`);
    check('depreciation ledger has tens of thousands of rows', d.depRows > 50000, String(d.depRows));
    check('December 2026 charge exists', d.depMonth.amount > 0 && d.depMonth.rows > 2500);
    check('audit H2 counts sum to scanned total',
      (d.audit.byResult.found || 0) + (d.audit.byResult.damaged || 0) + (d.audit.byResult.missing || 0) === d.audit.total && d.audit.total === 3200);
    check('category costs sum to gross cost',
      Math.abs(d.byCategory.reduce((s, r) => s + r.cost, 0) - d.totals.gross_cost) === 0);
    check('location counts sum to live assets',
      d.byLocation.reduce((s, r) => s + r.assets, 0) === d.totals.live);
    check('maintenance queue has overdue and upcoming', d.maintenance.overdue > 0 && d.maintenance.upcoming > 0);

    const list = (await req('/api/assets?per=5', { token: O })).json;
    check('register paginates', list.total === 3500 && list.rows.length === 5 && list.pages === 700);
    check('register rows carry book value', list.rows.every(r => r.book_value !== null && r.book_value <= r.cost));
    const search = (await req('/api/assets?q=ThinkPad', { token: O })).json;
    check('search finds ThinkPads', search.total > 0 && search.rows.every(r => r.name.includes('ThinkPad')));
    const filtered = (await req('/api/assets?category=Vehicles&status=active', { token: O })).json;
    check('category+status filter works', filtered.total > 0 && filtered.rows.every(r => r.category === 'Vehicles' && r.status === 'active'));

    const first = list.rows[0];
    const detail = (await req('/api/assets/' + first.id, { token: O })).json;
    check('asset detail has depreciation history', detail.depreciation.length > 0);
    check('detail book value = cost - accumulated',
      detail.latest.book_value === detail.asset.cost - detail.latest.accumulated);
    check('accumulated never exceeds depreciable amount',
      detail.latest.accumulated <= detail.asset.cost - detail.asset.residual);
    check('book value never below residual', detail.latest.book_value >= detail.asset.residual);

    const created = await req('/api/assets', { method: 'POST', token: O, body: {
      code: 'IT-99001', barcode: '899990000001', name: 'Dell Latitude 5440', category: 'Laptops & Computers',
      location: 'Jakarta HQ', custodian: 'Test Custodian', acquired: '2026-01-15', cost: 12000000, residual: 600000, life_months: 48 } });
    check('operator can register an asset', created.status === 201, JSON.stringify(created.json));
    const createdDetail = (await req('/api/assets/' + created.json.id, { token: O })).json;
    check('new asset gets 12 depreciation rows in 2026', createdDetail.depreciation.length === 12, String(createdDetail.depreciation.length));
    check('monthly charge is straight-line (cost-residual)/life',
      createdDetail.depreciation[0].amount === Math.round((12000000 - 600000) / 48));
    check('duplicate code is rejected with 409',
      (await req('/api/assets', { method: 'POST', token: O, body: { code: 'IT-99001', barcode: '899990000099', name: 'Dupe', acquired: '2026-01-01', cost: 1000 } })).status === 409);
    check('invalid asset is rejected with 400',
      (await req('/api/assets', { method: 'POST', token: O, body: { code: 'IT-99002' } })).status === 400);

    const transfer = await req(`/api/assets/${created.json.id}/transfer`, { method: 'POST', token: O,
      body: { to_location: 'Bandung Branch', to_room: 'Meeting Room A', to_custodian: 'New Custodian', reason: 'Project assignment' } });
    check('transfer works', transfer.status === 200);
    const afterTransfer = (await req('/api/assets/' + created.json.id, { token: O })).json;
    check('transfer updates location and writes movement history',
      afterTransfer.asset.location === 'Bandung Branch' && afterTransfer.movements.length === 1);

    check('operator cannot dispose (admin only)',
      (await req(`/api/assets/${created.json.id}/dispose`, { method: 'POST', token: O, body: {} })).status === 403);
    check('operator cannot delete (admin only)',
      (await req(`/api/assets/${created.json.id}`, { method: 'DELETE', token: O })).status === 403);
    check('operator cannot reset workspace',
      (await req('/api/reset', { method: 'POST', token: O, body: {} })).status === 403);
    const disposed = await req(`/api/assets/${created.json.id}/dispose`, { method: 'POST', token: A, body: { proceeds: 1500000 } });
    check('admin can dispose', disposed.status === 200);
    const afterDispose = (await req('/api/assets/' + created.json.id, { token: A })).json;
    check('disposed asset status and proceeds recorded',
      afterDispose.asset.status === 'disposed' && afterDispose.asset.disposal_proceeds === 1500000);

    const dep = (await req('/api/depreciation', { token: O })).json;
    check('depreciation summary reconciles book value',
      dep.summary.book_value > 0 && dep.rows.every(r => r.book_value === r.cost - r.accumulated));
    check('depreciation category rows sum to monthly charge',
      Math.abs(dep.byCategory.reduce((s, r) => s + r.amount, 0) - dep.summary.amount) === 0);

    const audit = (await req('/api/audit', { token: O })).json;
    check('audit coverage is computed', audit.total === 3200 && audit.coverage > 80 && audit.coverage <= 100);
    const missing = (await req('/api/audit?result=missing', { token: O })).json;
    check('audit missing filter works', missing.rows.length > 0 && missing.rows.every(r => r.result === 'missing'));
    const scanTarget = list.rows[1];
    const scan = await req('/api/audit/scan', { method: 'POST', token: O, body: { barcode: scanTarget.barcode, result: 'found' } });
    check('barcode scan records found', scan.status === 200 && scan.json.code === scanTarget.code);
    check('unknown barcode scan is 404',
      (await req('/api/audit/scan', { method: 'POST', token: O, body: { barcode: '000000000000' } })).status === 404);

    const maint = (await req('/api/maintenance?status=scheduled', { token: O })).json;
    check('maintenance schedule lists jobs', maint.total > 0 && maint.rows.length === 25);
    const complete = await req(`/api/maintenance/${maint.rows[0].id}/complete`, { method: 'POST', token: O, body: { cost: 750000 } });
    check('maintenance job can be completed', complete.status === 200);
    const scheduled = await req('/api/maintenance', { method: 'POST', token: O,
      body: { code: scanTarget.code, due_date: '2027-02-01', type: 'Preventive service', vendor: 'PT Servis Prima' } });
    check('maintenance job can be scheduled by asset code', scheduled.status === 201);

    const sample = fs.readFileSync(path.join(__dirname, '..', 'samples', 'messy-asset-import.csv'), 'utf8');
    const imp = (await req('/api/import', { method: 'POST', token: O, body: { format: 'csv', data: sample } })).json;
    check('messy import reconciles in = ok + failed + duplicate',
      imp.total === imp.success + imp.failed + imp.duplicate, JSON.stringify(imp));
    check('messy import counts are exact (4 ok, 2 failed, 1 duplicate)',
      imp.total === 7 && imp.success === 4 && imp.failed === 2 && imp.duplicate === 1, JSON.stringify(imp));
    const imported = (await req('/api/assets?q=IT-90001', { token: O })).json;
    check('Indonesian headers and Rp amounts normalized',
      imported.total === 1 && imported.rows[0].cost === 14500000 && imported.rows[0].acquired === '2026-12-01');
    const impAgain = (await req('/api/import', { method: 'POST', token: O, body: { format: 'csv', data: sample } })).json;
    check('re-import is idempotent via duplicates', impAgain.success === 0 && impAgain.duplicate === 5 && impAgain.failed === 2, JSON.stringify(impAgain));
    check('import without required headers is rejected',
      (await req('/api/import', { method: 'POST', token: O, body: { format: 'csv', data: 'a,b\n1,2' } })).status === 400);

    const { writeXlsx } = require('../src/xlsx');
    const xlsxBuf = writeXlsx([
      ['kode aset', 'nama aset', 'kategori', 'lokasi', 'harga perolehan', 'tanggal perolehan'],
      ['IT-91001', 'HP EliteBook 840', 'Laptops & Computers', 'Jakarta HQ', 'Rp16.750.000', '10/12/2026'],
      ['IT-91002', '=SUM(A1:A9) Evil Name', 'Laptops & Computers', 'Jakarta HQ', '10000000', '2026-12-10'],
    ], 'Assets');
    const impX = (await req('/api/import', { method: 'POST', token: O, body: { format: 'xlsx', data: xlsxBuf.toString('base64') } })).json;
    check('xlsx import works', impX.total === 2 && impX.success === 2, JSON.stringify(impX));

    const expCsv = await req('/api/export?type=assets&format=csv', { token: O });
    check('csv export downloads', expCsv.status === 200 && expCsv.text.startsWith('code,barcode,name'));
    check('csv export is formula-safe', expCsv.text.includes("'=SUM(A1:A9) Evil Name") && !expCsv.text.includes(',=SUM'));
    const expXlsx = await fetch(BASE + '/api/export?type=audit&format=xlsx', { headers: { Authorization: 'Bearer ' + O } });
    const expBuf = Buffer.from(await expXlsx.arrayBuffer());
    check('xlsx export downloads a real workbook', expXlsx.status === 200 && expBuf.slice(0, 2).toString() === 'PK' && expBuf.length > 10000);
    check('unknown export type is rejected', (await req('/api/export?type=nope', { token: O })).status === 400);

    const logs = (await req('/api/audit-logs', { token: A })).json;
    check('activity log records import and scan', logs.rows.some(r => r.action === 'asset.import') && logs.rows.some(r => r.action === 'audit.scan'));

    const reset = await req('/api/reset', { method: 'POST', token: A, body: {} });
    check('admin reset restores seed', reset.status === 200);
    const d2 = (await req('/api/dashboard', { token: A })).json;
    check('after reset register is back to 3,500', d2.totals.assets === 3500);
  } catch (e) {
    failed++;
    console.log('FAIL harness error', e && e.stack || e);
    console.log(serverLog.slice(-2000));
  } finally {
    server.kill();
    for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbFile + suffix); } catch { /* gone */ } }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
  console.log('ALL TESTS PASSED');
})();
