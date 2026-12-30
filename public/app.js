'use strict';
const app = document.getElementById('app');
let token = localStorage.getItem('assetatlas_token') || '';
let user = null, view = 'dashboard', meta = { categories: [], locations: [] };
let assetState = { q: '', category: '', location: '', status: '', page: 1 };
let depPage = 1, auditState = { result: '', page: 1 }, maintState = { status: 'scheduled', page: 1 };
let selectedAsset = null, toast = '';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n || 0).toLocaleString('en-US');
const idr = n => 'Rp' + num(n);
const idrShort = n => {
  const v = Number(n || 0), a = Math.abs(v);
  if (a >= 1e12) return 'Rp' + (v / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return 'Rp' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return 'Rp' + (v / 1e6).toFixed(1) + 'M';
  return idr(v);
};
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function showToast(msg, ok = true) {
  toast = `<div class="toast ${ok ? 'success' : 'error'}">${esc(msg)}</div>`;
  renderShellOnlyToast();
  setTimeout(() => { toast = ''; renderShellOnlyToast(); }, 4200);
}
function renderShellOnlyToast() {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  if (toast) document.body.insertAdjacentHTML('beforeend', toast);
}
const badge = s => `<span class="badge b-${esc(s)}">${esc(String(s).replace('_', ' '))}</span>`;
const barcodeHtml = code => `<span class="barcode"><i></i><b>${esc(code)}</b></span>`;

function loginView(error = '') {
  app.innerHTML = `<div class="login-wrap"><section class="login-card">
    <div class="login-hero"><div class="eyebrow">Fixed assets, mapped</div>
      <h1>Asset<br>Atlas</h1>
      <p>Every barcode, custodian, depreciation month and physical audit result in one register your finance and operations teams can trust.</p>
      <div class="login-stats"><span>3,500 assets</span><span>Straight-line ledger</span><span>Barcode audit</span></div>
    </div>
    <form class="login-form" id="login-form"><h2>Sign in</h2>
      ${error ? `<div class="error">${esc(error)}</div>` : ''}
      <label>Email<input name="email" value="admin@demo.example" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" value="admin123" autocomplete="current-password" required></label>
      <button class="btn">Open the atlas</button>
      <div class="demo-note"><b>Demo workspace.</b> Admin: admin@demo.example / admin123<br>
      Operator: operator@demo.example / operator123. All data is fictional.</div>
    </form></section></div>`;
  document.getElementById('login-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const data = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) });
      token = data.token; user = data.user;
      localStorage.setItem('assetatlas_token', token);
      meta = await api('/api/meta');
      render();
    } catch (err) { loginView(err.message); }
  };
}

const NAV = [['dashboard', 'Atlas Overview'], ['register', 'Asset Register'], ['depreciation', 'Depreciation'],
  ['audit', 'Physical Audit'], ['maintenance', 'Maintenance'], ['import', 'Import & Export'], ['activity', 'Activity Log']];
const TITLES = {
  dashboard: ['Atlas Overview', 'Book value, audit coverage and service queues at a glance.'],
  register: ['Asset Register', 'Search every barcode, custodian and location.'],
  depreciation: ['Depreciation Ledger', 'Straight-line monthly charges, accumulated depreciation and book value.'],
  audit: ['Physical Audit', 'Barcode scan results for cycle 2026-H2: found, damaged or missing.'],
  maintenance: ['Maintenance Schedule', 'Overdue and upcoming service jobs across all branches.'],
  import: ['Import & Export', 'Clean messy spreadsheets in, formula-safe files out.'],
  activity: ['Activity Log', 'Who changed what in the register.'],
};
function shell(content) {
  const [title, sub] = TITLES[view];
  app.innerHTML = `<div class="shell">
    <aside class="sidebar"><div class="brand"><div class="eyebrow">Fixed asset register</div>
      <h1>Asset Atlas</h1><p>Depreciation &amp; audit, mapped by barcode.</p></div>
      <nav class="nav">${NAV.map(([k, label]) => `<button data-view="${k}" class="${view === k ? 'active' : ''}">${label}</button>`).join('')}</nav>
      <div class="side-foot">${esc(user.name)}<br>${esc(user.email)} · ${esc(user.role)}<br><br>
      <button class="btn secondary small" id="logout">Sign out</button></div></aside>
    <main class="main"><div class="topbar"><div><h2>${title}</h2><p>${sub}</p></div>
      <span class="pill">Demo workspace · Dec 2026</span></div>${content}</main></div>`;
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { view = b.dataset.view; selectedAsset = null; render(); });
  document.getElementById('logout').onclick = () => { token = ''; user = null; localStorage.removeItem('assetatlas_token'); loginView(); };
  renderShellOnlyToast();
}
const loading = () => shell('<div class="card">Loading register…</div>');

async function render() {
  if (!user) return loginView();
  loading();
  try {
    if (view === 'dashboard') return dashboardView(await api('/api/dashboard'));
    if (view === 'register') return selectedAsset ? assetDetailView(await api('/api/assets/' + selectedAsset)) : registerView();
    if (view === 'depreciation') return depreciationView(await api('/api/depreciation?page=' + depPage));
    if (view === 'audit') return auditView(await api(`/api/audit?result=${auditState.result}&page=${auditState.page}`));
    if (view === 'maintenance') return maintenanceView(await api(`/api/maintenance?status=${maintState.status}&page=${maintState.page}`));
    if (view === 'import') return importView();
    if (view === 'activity') return activityView(await api('/api/audit-logs'));
  } catch (e) { shell(`<div class="error">${esc(e.message)}</div>`); }
}

function dashboardView(d) {
  const maxCat = Math.max(...d.byCategory.map(r => r.cost), 1);
  const maxLoc = Math.max(...d.byLocation.map(r => r.assets), 1);
  const maxTrend = Math.max(...d.depTrend.map(r => r.amount), 1);
  shell(`
  <section class="grid kpis">
    <article class="card kpi"><small>Live assets</small><strong>${num(d.totals.live)}</strong><span>${num(d.totals.active)} active · ${num(d.totals.disposed)} disposed</span></article>
    <article class="card kpi"><small>Book value</small><strong>${idrShort(d.book.book_value)}</strong><span>Gross cost ${idrShort(d.totals.gross_cost)}</span></article>
    <article class="card kpi"><small>Depreciation Dec 2026</small><strong>${idrShort(d.depMonth.amount)}</strong><span>${num(d.depRows)} monthly ledger rows</span></article>
    <article class="card kpi"><small>Audit 2026-H2</small><strong>${num(d.audit.total)} scanned</strong><span>${num(d.audit.byResult.found || 0)} found · ${num(d.audit.byResult.missing || 0)} missing · ${num(d.audit.byResult.damaged || 0)} damaged</span></article>
  </section>
  <section class="grid two" style="margin-top:16px">
    <article class="card"><h3>Gross cost by category</h3>
      ${d.byCategory.map(r => `<div class="bar-row"><span>${esc(r.category)}</span><span class="bar"><i style="width:${Math.round(r.cost / maxCat * 100)}%"></i></span><b>${idrShort(r.cost)}</b></div>`).join('')}
    </article>
    <article class="card"><h3>Assets by location</h3>
      ${d.byLocation.map(r => `<div class="bar-row"><span>${esc(r.location)}</span><span class="bar teal"><i style="width:${Math.round(r.assets / maxLoc * 100)}%"></i></span><b>${num(r.assets)}</b></div>`).join('')}
      <p class="muted">Maintenance queue: <b>${num(d.maintenance.overdue)} overdue</b>, ${num(d.maintenance.upcoming)} upcoming, ${num(d.maintenance.completed)} completed.</p>
    </article>
  </section>
  <section class="grid two" style="margin-top:16px">
    <article class="card"><h3>Monthly depreciation charge, 2026</h3>
      ${d.depTrend.map(r => `<div class="bar-row"><span class="mono">${esc(r.period)}</span><span class="bar"><i style="width:${Math.round(r.amount / maxTrend * 100)}%"></i></span><b>${idrShort(r.amount)}</b></div>`).join('')}
    </article>
    <article class="card"><h3>Recent activity</h3><div class="timeline">
      ${d.recent.map(r => `<div><b>${esc(r.action)}</b> — ${esc(r.detail)}<br><span class="muted">${esc(r.user_email)}</span></div>`).join('') || '<p class="muted">No activity yet.</p>'}
    </div></article>
  </section>`);
}

async function registerView() {
  const qs = new URLSearchParams(assetState).toString();
  const d = await api('/api/assets?' + qs);
  shell(`
  <form class="toolbar" id="asset-filter">
    <label class="wide">Search code, barcode, name, serial, custodian<input name="q" value="${esc(assetState.q)}" placeholder="e.g. IT-00123 or ThinkPad"></label>
    <label>Category<select name="category"><option value="">All categories</option>${meta.categories.map(c => `<option ${assetState.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label>Location<select name="location"><option value="">All locations</option>${meta.locations.map(c => `<option ${assetState.location === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label>Status<select name="status"><option value="">All statuses</option>${['active', 'maintenance', 'idle', 'disposed'].map(c => `<option ${assetState.status === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <button class="btn">Filter</button><button type="button" class="btn teal" id="new-asset">+ New asset</button>
  </form>
  <div id="asset-form"></div>
  <p class="muted">${num(d.total)} assets match. Click a row code for barcode label, depreciation, movements and audit history.</p>
  <div class="table-wrap"><table><thead><tr><th>Code</th><th>Asset</th><th>Category</th><th>Location</th><th>Custodian</th><th>Cost</th><th>Book value</th><th>Status</th></tr></thead>
  <tbody>${d.rows.map(r => `<tr><td><button class="btn secondary small" data-asset="${r.id}">${esc(r.code)}</button><br><span class="mono muted">${esc(r.barcode)}</span></td>
    <td><b>${esc(r.name)}</b><br><span class="muted">${esc(r.serial)}</span></td><td>${esc(r.category)}</td>
    <td>${esc(r.location)}<br><span class="muted">${esc(r.room)}</span></td><td>${esc(r.custodian)}</td>
    <td>${idrShort(r.cost)}</td><td>${idrShort(r.book_value)}</td><td>${badge(r.status)}<br>${badge(r.condition)}</td></tr>`).join('')}</tbody></table></div>
  <div class="pager"><button class="btn secondary small" id="prev" ${d.page <= 1 ? 'disabled' : ''}>Previous</button>
    <span>Page ${d.page} of ${d.pages}</span>
    <button class="btn secondary small" id="next" ${d.page >= d.pages ? 'disabled' : ''}>Next</button></div>`);
  document.getElementById('asset-filter').onsubmit = e => {
    e.preventDefault(); const fd = new FormData(e.target);
    assetState = { q: fd.get('q'), category: fd.get('category'), location: fd.get('location'), status: fd.get('status'), page: 1 }; render();
  };
  document.querySelectorAll('[data-asset]').forEach(b => b.onclick = () => { selectedAsset = b.dataset.asset; render(); });
  document.getElementById('prev').onclick = () => { assetState.page--; render(); };
  document.getElementById('next').onclick = () => { assetState.page++; render(); };
  document.getElementById('new-asset').onclick = () => {
    document.getElementById('asset-form').innerHTML = `<form class="card" id="create-asset" style="margin-bottom:16px"><h3>Register a new asset</h3>
      <div class="form-grid">
      <label>Asset code<input name="code" required placeholder="IT-03501"></label>
      <label>Barcode<input name="barcode" required placeholder="899123456789"></label>
      <label>Name<input name="name" required placeholder="Lenovo ThinkPad T14"></label>
      <label>Category<select name="category">${meta.categories.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label>Location<select name="location">${meta.locations.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label>Custodian<input name="custodian" placeholder="Full name"></label>
      <label>Acquisition date<input name="acquired" type="date" value="2026-12-01" required></label>
      <label>Acquisition cost (Rp)<input name="cost" type="number" min="1" required placeholder="12500000"></label>
      <label>Useful life (months)<input name="life_months" type="number" min="1" value="48"></label></div>
      <div class="actions"><button class="btn">Save asset</button></div></form>`;
    document.getElementById('create-asset').onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/api/assets', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
        showToast('Asset registered and depreciation schedule created.'); render();
      } catch (err) { showToast(err.message, false); }
    };
  };
}

function assetDetailView(d) {
  const a = d.asset;
  shell(`
  <button class="btn secondary small" id="back">← Back to register</button>
  <section class="card" style="margin-top:14px"><div class="detail-head">
    <div><div class="eyebrow" style="color:var(--copper)">${esc(a.category)}</div><h3>${esc(a.name)}</h3>
    <p class="muted">${esc(a.code)} · Serial ${esc(a.serial)} · ${esc(a.location)}, ${esc(a.room)} · Custodian ${esc(a.custodian)}</p>
    ${badge(a.status)} ${badge(a.condition)}</div>${barcodeHtml(a.barcode)}</div>
    <div class="grid kpis" style="margin-top:18px">
      <article class="card kpi"><small>Acquisition cost</small><strong>${idrShort(a.cost)}</strong><span>${esc(a.acquired)} · life ${a.life_months} months</span></article>
      <article class="card kpi"><small>Accumulated depreciation</small><strong>${idrShort(d.latest?.accumulated)}</strong><span>Through ${esc(d.latest?.period || '-')}</span></article>
      <article class="card kpi"><small>Book value</small><strong>${idrShort(d.latest?.book_value)}</strong><span>Cost − accumulated, reconciled</span></article>
      <article class="card kpi"><small>Residual value</small><strong>${idrShort(a.residual)}</strong><span>Straight-line floor</span></article>
    </div>
    <form id="transfer-form" style="margin-top:18px"><h3>Transfer asset</h3><div class="form-grid">
      <label>To location<select name="to_location">${meta.locations.map(c => `<option ${a.location === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>To room<input name="to_room" value="${esc(a.room)}"></label>
      <label>To custodian<input name="to_custodian" value="${esc(a.custodian)}"></label></div>
      <div class="actions"><button class="btn">Record transfer</button>
      ${user.role === 'admin' && a.status !== 'disposed' ? '<button type="button" class="btn secondary" id="dispose">Dispose asset (admin)</button>' : ''}</div></form>
  </section>
  <section class="grid three" style="margin-top:16px">
    <article class="card"><h3>Depreciation, latest months</h3>
      ${d.depreciation.slice(0, 8).map(r => `<p><span class="mono">${esc(r.period)}</span> · charge <b>${idrShort(r.amount)}</b><br><span class="muted">Book value ${idrShort(r.book_value)}</span></p>`).join('') || '<p class="muted">No charges yet.</p>'}</article>
    <article class="card"><h3>Movement history</h3>
      ${d.movements.slice(0, 8).map(r => `<p><b>${esc(r.from_location)} → ${esc(r.to_location)}</b><br><span class="muted">${esc(r.moved_at)} · ${esc(r.reason)}</span></p>`).join('') || '<p class="muted">No movements recorded.</p>'}</article>
    <article class="card"><h3>Audit &amp; maintenance</h3>
      ${d.audits.map(r => `<p>${badge(r.result)} <span class="mono">${esc(r.cycle)}</span><br><span class="muted">${esc(r.note)}</span></p>`).join('')}
      ${d.maintenance.slice(0, 5).map(r => `<p><b>${esc(r.type)}</b> · ${esc(r.due_date)}<br><span class="muted">${esc(r.vendor)} · ${esc(r.status)}</span></p>`).join('')}</article>
  </section>`);
  document.getElementById('back').onclick = () => { selectedAsset = null; render(); };
  document.getElementById('transfer-form').onsubmit = async e => {
    e.preventDefault();
    try {
      await api(`/api/assets/${a.id}/transfer`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
      showToast('Transfer recorded in movement history.'); render();
    } catch (err) { showToast(err.message, false); }
  };
  const dispose = document.getElementById('dispose');
  if (dispose) dispose.onclick = async () => {
    if (!confirm('Dispose this asset? Depreciation stops at disposal month.')) return;
    try { await api(`/api/assets/${a.id}/dispose`, { method: 'POST', body: JSON.stringify({ proceeds: 0 }) }); showToast('Asset disposed.'); render(); }
    catch (err) { showToast(err.message, false); }
  };
}

function depreciationView(d) {
  shell(`
  <section class="grid kpis">
    <article class="card kpi"><small>Period</small><strong>${esc(d.period)}</strong><span>${num(d.summary.rows)} assets charged</span></article>
    <article class="card kpi"><small>Monthly charge</small><strong>${idrShort(d.summary.amount)}</strong><span>Straight-line method</span></article>
    <article class="card kpi"><small>Accumulated</small><strong>${idrShort(d.summary.accumulated)}</strong><span>All charged assets</span></article>
    <article class="card kpi"><small>Book value</small><strong>${idrShort(d.summary.book_value)}</strong><span>Cost − accumulated</span></article>
  </section>
  <section class="card" style="margin-top:16px"><h3>Charge by category</h3>
    ${d.byCategory.map(r => `<div class="bar-row"><span>${esc(r.category)}</span><span class="bar"><i style="width:${Math.round(r.amount / Math.max(...d.byCategory.map(x => x.amount), 1) * 100)}%"></i></span><b>${idrShort(r.amount)}</b></div>`).join('')}
  </section>
  <div class="table-wrap" style="margin-top:16px"><table><thead><tr><th>Code</th><th>Asset</th><th>Category</th><th>Cost</th><th>Charge</th><th>Accumulated</th><th>Book value</th></tr></thead>
  <tbody>${d.rows.map(r => `<tr><td class="mono"><b>${esc(r.code)}</b></td><td>${esc(r.name)}</td><td>${esc(r.category)}</td>
    <td>${idr(r.cost)}</td><td>${idr(r.amount)}</td><td>${idr(r.accumulated)}</td><td><b>${idr(r.book_value)}</b></td></tr>`).join('')}</tbody></table></div>
  <div class="pager"><button class="btn secondary small" id="prev" ${d.page <= 1 ? 'disabled' : ''}>Previous</button>
  <span>Page ${d.page} of ${d.pages}</span><button class="btn secondary small" id="next" ${d.page >= d.pages ? 'disabled' : ''}>Next</button></div>`);
  document.getElementById('prev').onclick = () => { depPage--; render(); };
  document.getElementById('next').onclick = () => { depPage++; render(); };
}

function auditView(d) {
  shell(`
  <section class="grid kpis">
    <article class="card kpi"><small>Cycle ${esc(d.cycle)} coverage</small><strong>${d.coverage}%</strong><span>${num(d.total)} of ${num(d.live)} live assets scanned</span></article>
    <article class="card kpi"><small>Found</small><strong>${num(d.byResult.found || 0)}</strong><span>Barcode matches register</span></article>
    <article class="card kpi"><small>Damaged</small><strong>${num(d.byResult.damaged || 0)}</strong><span>Found with visible damage</span></article>
    <article class="card kpi"><small>Missing</small><strong>${num(d.byResult.missing || 0)}</strong><span>Not at registered location</span></article>
  </section>
  <form class="card" id="scan-form" style="margin-top:16px"><h3>Scan a barcode</h3>
    <div class="form-grid"><label>Barcode or asset code<input name="barcode" required placeholder="899… or IT-00123"></label>
    <label>Result<select name="result"><option value="found">Found</option><option value="damaged">Damaged</option><option value="missing">Missing</option></select></label>
    <label>Location seen<select name="location_seen">${meta.locations.map(c => `<option>${esc(c)}</option>`).join('')}</select></label></div>
    <div class="actions"><button class="btn teal">Record scan</button></div><div id="scan-result"></div></form>
  <form class="toolbar" id="audit-filter" style="margin-top:16px">
    <label>Filter result<select name="result"><option value="">All results</option>
    ${['found', 'damaged', 'missing'].map(r => `<option ${auditState.result === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <button class="btn">Filter</button></form>
  <div class="table-wrap"><table><thead><tr><th>Code</th><th>Asset</th><th>Registered location</th><th>Custodian</th><th>Result</th><th>Note</th></tr></thead>
  <tbody>${d.rows.map(r => `<tr><td class="mono"><b>${esc(r.code)}</b><br><span class="muted">${esc(r.barcode)}</span></td>
    <td>${esc(r.name)}</td><td>${esc(r.location)}</td><td>${esc(r.custodian)}</td><td>${badge(r.result)}</td><td>${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>
  <div class="pager"><button class="btn secondary small" id="prev" ${d.page <= 1 ? 'disabled' : ''}>Previous</button>
  <span>Page ${d.page} of ${d.pages}</span><button class="btn secondary small" id="next" ${d.page >= d.pages ? 'disabled' : ''}>Next</button></div>`);
  document.getElementById('scan-form').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('/api/audit/scan', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
      showToast(`Scan recorded: ${r.code} ${r.result}.`); render();
    } catch (err) { showToast(err.message, false); }
  };
  document.getElementById('audit-filter').onsubmit = e => {
    e.preventDefault(); auditState = { result: new FormData(e.target).get('result'), page: 1 }; render();
  };
  document.getElementById('prev').onclick = () => { auditState.page--; render(); };
  document.getElementById('next').onclick = () => { auditState.page++; render(); };
}

function maintenanceView(d) {
  shell(`
  <section class="grid kpis">
    <article class="card kpi"><small>Overdue</small><strong>${num(d.summary.overdue)}</strong><span>Past due date, still scheduled</span></article>
    <article class="card kpi"><small>Upcoming</small><strong>${num(d.summary.upcoming)}</strong><span>Scheduled from today</span></article>
    <article class="card kpi"><small>Completed</small><strong>${num(d.summary.completed)}</strong><span>Service jobs closed</span></article>
    <article class="card kpi"><small>Completed cost</small><strong>${idrShort(d.summary.completed_cost)}</strong><span>Recorded vendor cost</span></article>
  </section>
  <form class="toolbar" id="maint-filter" style="margin-top:16px">
    <label>Status<select name="status"><option value="scheduled" ${maintState.status === 'scheduled' ? 'selected' : ''}>Scheduled</option>
    <option value="completed" ${maintState.status === 'completed' ? 'selected' : ''}>Completed</option></select></label>
    <button class="btn">Filter</button></form>
  <div class="table-wrap"><table><thead><tr><th>Due</th><th>Asset</th><th>Location</th><th>Job</th><th>Vendor</th><th>Cost</th><th>Status</th><th></th></tr></thead>
  <tbody>${d.rows.map(r => `<tr><td class="mono">${esc(r.due_date)}</td><td><b>${esc(r.code)}</b><br>${esc(r.name)}</td>
    <td>${esc(r.location)}</td><td>${esc(r.type)}</td><td>${esc(r.vendor)}</td><td>${r.cost ? idrShort(r.cost) : '-'}</td>
    <td>${badge(r.status)}</td><td>${r.status === 'scheduled' ? `<button class="btn teal small" data-complete="${r.id}">Complete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
  <div class="pager"><button class="btn secondary small" id="prev" ${d.page <= 1 ? 'disabled' : ''}>Previous</button>
  <span>Page ${d.page} of ${d.pages}</span><button class="btn secondary small" id="next" ${d.page >= d.pages ? 'disabled' : ''}>Next</button></div>`);
  document.getElementById('maint-filter').onsubmit = e => {
    e.preventDefault(); maintState = { status: new FormData(e.target).get('status'), page: 1 }; render();
  };
  document.querySelectorAll('[data-complete]').forEach(b => b.onclick = async () => {
    try { await api(`/api/maintenance/${b.dataset.complete}/complete`, { method: 'POST', body: '{}' }); showToast('Maintenance job completed.'); render(); }
    catch (err) { showToast(err.message, false); }
  });
  document.getElementById('prev').onclick = () => { maintState.page--; render(); };
  document.getElementById('next').onclick = () => { maintState.page++; render(); };
}

function importView(result = '') {
  shell(`
  <section class="grid two">
    <article class="card"><h3>Import assets from CSV or XLSX</h3>
      <p class="muted">Messy files welcome: Indonesian headers (kode aset, nama aset, harga perolehan, tanggal perolehan), Rp amounts with thousand separators, and mixed date formats are normalized. Duplicates and invalid rows are reported, never silently dropped.</p>
      <label>Choose file<input type="file" id="import-file" accept=".csv,.xlsx"></label>
      <label style="margin-top:12px">…or paste CSV<textarea id="import-text" rows="7" placeholder="kode aset,nama aset,kategori,lokasi,harga perolehan,tanggal perolehan&#10;IT-90001,Lenovo ThinkPad T14,Laptops &amp; Computers,Jakarta HQ,Rp14.500.000,01/12/2026"></textarea></label>
      <div class="actions"><button class="btn" id="do-import">Import and reconcile</button></div>
      <div id="import-result" style="margin-top:14px">${result}</div></article>
    <article class="card"><h3>Export, formula-safe</h3>
      <p class="muted">Exports neutralize spreadsheet formulas in text cells, so a custodian named “=SUM(...)” cannot execute in Excel.</p>
      ${['assets', 'depreciation', 'audit', 'maintenance'].map(t => `<p><b style="text-transform:capitalize">${t}</b><br>
        <button class="btn secondary small" data-export="${t}:csv">CSV</button>
        <button class="btn secondary small" data-export="${t}:xlsx">XLSX</button></p>`).join('')}
      ${user.role === 'admin' ? `<hr><h3>Demo workspace</h3><p class="muted">Restore the seeded 3,500-asset register.</p>
      <button class="btn secondary" id="reset">Reset demo data</button>` : ''}
    </article>
  </section>`);
  document.getElementById('do-import').onclick = async () => {
    const file = document.getElementById('import-file').files[0];
    const text = document.getElementById('import-text').value.trim();
    try {
      let payload;
      if (file && file.name.toLowerCase().endsWith('.xlsx')) {
        const buf = await file.arrayBuffer();
        let bin = ''; const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
        payload = { format: 'xlsx', data: btoa(bin) };
      } else if (file) payload = { format: 'csv', data: await file.text() };
      else if (text) payload = { format: 'csv', data: text };
      else return showToast('Choose a file or paste CSV first.', false);
      const r = await api('/api/import', { method: 'POST', body: JSON.stringify(payload) });
      importView(`<div class="success"><b>Reconciled:</b> ${r.total} rows in = ${r.success} imported + ${r.failed} failed + ${r.duplicate} duplicates.</div>
        ${r.errors.length ? `<div class="error" style="margin-top:10px">${r.errors.map(esc).join('<br>')}</div>` : ''}`);
    } catch (err) { showToast(err.message, false); }
  };
  document.querySelectorAll('[data-export]').forEach(b => b.onclick = async () => {
    const [type, format] = b.dataset.export.split(':');
    const res = await fetch(`/api/export?type=${type}&format=${format}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return showToast('Export failed.', false);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = `asset-atlas-${type}.${format}`; a.click();
    URL.revokeObjectURL(url);
  });
  const reset = document.getElementById('reset');
  if (reset) reset.onclick = async () => {
    if (!confirm('Reset the demo workspace to the seeded register?')) return;
    try { await api('/api/reset', { method: 'POST', body: '{}' }); showToast('Demo workspace reset.'); view = 'dashboard'; render(); }
    catch (err) { showToast(err.message, false); }
  };
}

function activityView(d) {
  shell(`<div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Detail</th></tr></thead>
  <tbody>${d.rows.map(r => `<tr><td class="mono">${esc(String(r.created_at).slice(0, 19).replace('T', ' '))}</td>
    <td>${esc(r.user_email)}</td><td><b>${esc(r.action)}</b></td><td>${esc(r.detail)}</td></tr>`).join('')}</tbody></table></div>`);
}

(async () => {
  if (!token) return loginView();
  try {
    user = (await api('/api/me')).user;
    meta = await api('/api/meta');
    render();
  } catch { token = ''; loginView(); }
})();
