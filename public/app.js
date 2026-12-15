// Network Inventory & Management Platform — frontend SPA
let META = null, CURRENT_USER = null;
const $ = (s, r = document) => r.querySelector(s);
const view = () => $('#view');
const isPriv = () => CURRENT_USER && ['noc', 'admin'].includes(CURRENT_USER.role);
const isAdmin = () => CURRENT_USER && CURRENT_USER.role === 'admin';
const esc = (s) => (s == null ? '' : String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));

// ---------- Theme (auto = follow device, or force light/dark; saved per device) ----------
const THEMES = ['auto', 'light', 'dark'];
function getTheme() { try { const t = localStorage.getItem('theme'); return THEMES.includes(t) ? t : 'auto'; } catch { return 'auto'; } }
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  document.querySelectorAll('#themeSeg button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
}
function setTheme(t) {
  if (!THEMES.includes(t)) t = 'auto';
  try { localStorage.setItem('theme', t); } catch {}
  applyTheme(t);
}

async function api(path, opts = {}) {
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});

  // A plain object body gets serialised here rather than at every call site.
  //
  // Most of this file passes body: '{...}' already stringified, so passing an object — the obvious
  // thing to write — silently sent the string "[object Object]", which the server could not parse.
  // The user saw "Bad request" with nothing to go on, because a body that fails to parse never
  // reaches the route that would have explained itself. Two call sites were written that way and
  // both were broken. Fixing them individually would have left the next one to be written the same
  // way, so the helper accepts both now.
  const b = opts.body;
  const isRaw = b == null || typeof b === 'string'
    || (typeof FormData !== 'undefined' && b instanceof FormData)
    || (typeof Blob !== 'undefined' && b instanceof Blob)
    || (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams);
  if (!isRaw) opts.body = JSON.stringify(b);

  // A body implies POST. fetch defaults to GET, and a GET with a body is not merely ignored — the
  // browser throws "Request with GET/HEAD method cannot have body", so the call never leaves the
  // page and the user sees a raw DOM exception.
  //
  // This is the second bug of exactly this shape. The first was an object body being coerced to
  // "[object Object]". Both came from the same root cause: the test helpers in test/ default the
  // method and stringify, so every test passed while real calls written the obvious way failed.
  // The helper now behaves the way its callers already assume it does.
  if (opts.body != null && !opts.method) opts.method = 'POST';

  const r = await fetch('/api' + path, opts);
  if (r.status === 401) { CURRENT_USER = null; renderLogin('Your session expired — please sign in.'); throw new Error('auth'); }
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || r.statusText); }
  return r.json();
}

// ---------- Auth ----------
function renderLogin(msg) {
  $('#sidebar').style.display = 'none';
  $('#userMenu').innerHTML = '';
  $('#gsearch').style.display = 'none';   // nothing to search until they're signed in
  view().innerHTML = `<div class="login-wrap"><div class="login-card">
    <h1>Sign in</h1><div class="sec-muted small" style="margin-bottom:16px">Network Inventory &amp; Management</div>
    <div class="fld"><label class="fl">Email</label><input id="li-email" type="email" autocomplete="username"/></div>
    <div class="fld"><label class="fl">Password</label><input id="li-pass" type="password" autocomplete="current-password"/></div>
    <button class="btn primary" style="width:100%;justify-content:center" onclick="doLogin()"><i class="ti ti-login"></i> Sign in</button>
    <div class="login-err" id="li-err">${esc(msg || '')}</div>
    <div id="li-demo"></div>
  </div></div>`;
  $('#li-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  window.BUILD_INFO.then(b => {
    const box = $('#li-demo'); if (!b.demo || !box) return;
    box.innerHTML = `<div class="demo-login"><div class="small">Demo sign-in: <span class="mono">${esc(b.demo.email)}</span> / <span class="mono">${esc(b.demo.password)}</span></div>
      <button class="btn" style="width:100%;justify-content:center;margin-top:8px" onclick='fillDemoLogin(${JSON.stringify(b.demo.email)}, ${JSON.stringify(b.demo.password)})'><i class="ti ti-player-play"></i> Enter the demo</button></div>`;
  });
}
async function doLogin() {
  const email = $('#li-email').value, password = $('#li-pass').value;
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) { const e = await r.json().catch(() => ({})); $('#li-err').textContent = e.error || 'Login failed'; return; }
  CURRENT_USER = await r.json();
  $('#sidebar').style.display = '';
  setupHeader();
  META = await api('/meta');
  location.hash = '#/sites'; route();
}
async function logout() { try { await fetch('/api/logout', { method: 'POST' }); } catch {} CURRENT_USER = null; renderLogin('Signed out.'); }
function setupHeader() {
  $('#userMenu').innerHTML = `<div class="bellwrap"><button class="btn sm bellbtn" id="bellBtn" onclick="toggleBell(event)" title="Notifications" aria-label="Notifications"><i class="ti ti-bell"></i><span class="bellcount" id="bellCount" hidden></span></button><div class="bellpanel" id="bellPanel" hidden></div></div>
    <div class="who"><div class="nm">${esc(CURRENT_USER.name || CURRENT_USER.email)}</div><div class="rl">${esc(CURRENT_USER.role)}</div></div>
    <button class="btn sm" onclick="logout()"><i class="ti ti-logout"></i> Sign out</button>`;
  startBellPolling();
  $('#navModels').style.display = isPriv() ? '' : 'none';
  $('#navSettings').style.display = isPriv() ? '' : 'none';
  $('#navZt').style.display = isPriv() ? '' : 'none';
  $('#navWg').style.display = isPriv() ? '' : 'none';
  $('#navBlock').style.display = isPriv() ? '' : 'none';
  if ($('#navDiscovery')) $('#navDiscovery').style.display = isPriv() ? '' : 'none';
  $('#navBatch').style.display = isPriv() ? '' : 'none';
  $('#navAccess').style.display = isPriv() ? '' : 'none';
  $('#navBilling').style.display = isPriv() ? '' : 'none';
  $('#navDocs').style.display = isPriv() ? '' : 'none';
  $('#navPnl').style.display = isPriv() ? '' : 'none';
  $('#navVendors').style.display = isPriv() ? '' : 'none';
  $('#navSusp').style.display = isPriv() ? '' : 'none';
  $('#navTpl').style.display = isPriv() ? '' : 'none';
  $('#navTickets').style.display = isPriv() ? '' : 'none';
  $('#navPackages').style.display = isPriv() ? '' : 'none';
  $('#navUsers').style.display = isAdmin() ? '' : 'none';
  $('#navFiles').style.display = isAdmin() ? '' : 'none';
  $('#gsearch').style.display = '';
  setupSearch();
}
function toast(msg) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 1800);
}
function pillFor(status) {
  const s = (status || '').toLowerCase();
  if (['up', 'active', 'online', 'reachable'].includes(s)) return ['s-up', 'var(--success)'];
  if (['standby', 'on failover', 'prospect'].includes(s)) return ['s-warn', 'var(--warning)'];
  if (['down', 'offline', 'suspended', 'closed'].includes(s)) return ['s-down', 'var(--danger)'];
  return ['s-up', 'var(--success)'];
}
function statusPill(status) {
  const [c, col] = pillFor(status);
  return `<span class="pill ${c}"><span class="dot" style="background:${col}"></span>${esc(status)}</span>`;
}
function loc(s) {
  if (s.service_address) return `<a class="iplink" href="https://maps.google.com/?q=${encodeURIComponent(s.service_address)}" target="_blank">${esc(s.service_address)} <i class="ti ti-external-link" style="font-size:11px"></i></a>`;
  if (s.lat != null) return `<a class="iplink mono" href="https://maps.google.com/?q=${s.lat},${s.lng}" target="_blank">${s.lat}, ${s.lng}</a> <span class="muted small">· GPS</span>`;
  return '<span class="muted">—</span>';
}

// ---------- Router ----------
window.addEventListener('hashchange', route);
window.addEventListener('DOMContentLoaded', () => { applyTheme(getTheme()); init(); });

/**
 * Re-read the cached lookup lists (accounts, POPs, models…).
 *
 * META is fetched once at sign-in and every picker is built from it, so anything created later in
 * the session was invisible until a full page reload — a new account genuinely could not be
 * assigned to a site. Call this after creating or deleting one of those records.
 */
async function refreshMeta() {
  try { META = await api('/meta'); } catch {}
}

async function init() {
  try { CURRENT_USER = await api('/me'); }
  catch { return; } // 401 -> login screen already rendered
  setupHeader();
  try { META = await api('/meta'); } catch (e) { if (e.message !== 'auth') view().innerHTML = `<div class="card" style="padding:20px">Cannot reach API: ${esc(e.message)}</div>`; return; }
  if (!location.hash) location.hash = '#/sites';
  route();
}

function setNav(name) { document.querySelectorAll('.sidebar a').forEach(a => a.classList.toggle('active', a.dataset.nav === name)); }

/**
 * Which build is running, and telling the user when a newer one is waiting.
 *
 * The service worker dispatches app-update-ready when a new version has installed, but nothing was
 * listening to it — so an installed app could sit on old code indefinitely with no sign. This is
 * the listener, plus a build id that makes "what are you actually running" answerable.
 */
window.APP_BUILD = null;
// Also says whether this is the public demo, and if so which sign-in to offer.
window.BUILD_INFO = fetch('/api/build').then(r => r.json()).catch(() => ({}));
window.BUILD_INFO.then(b => { window.APP_BUILD = b.build || null; if (b.demo) showDemoBanner(); });

/**
 * The demo's banner: always visible, so nobody mistakes the demo for a live system, or the live
 * system for the demo.
 */
function showDemoBanner() {
  if (document.getElementById('demoBar')) return;
  const bar = document.createElement('div');
  bar.id = 'demoBar';
  bar.className = 'demo-bar';
  bar.innerHTML = '<i class="ti ti-flask"></i><span><b>Demo</b> — made-up customers and simulated traffic. Explore freely: nothing here reaches real equipment, and everything resets nightly.</span>';
  document.body.prepend(bar);
  document.body.classList.add('has-demo-bar');
}
function fillDemoLogin(email, password) {
  $('#li-email').value = email; $('#li-pass').value = password; doLogin();
}

window.addEventListener('app-update-ready', (e) => {
  if (document.getElementById('updateBar')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBar';
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:60;background:var(--info);color:#fff;'
    + 'padding:calc(12px + env(safe-area-inset-bottom)) 16px 12px;display:flex;gap:12px;align-items:center;font-size:14px';
  bar.innerHTML = '<span style="flex:1">A newer version is ready.</span>'
    + '<button class="btn sm" style="background:#fff;color:var(--info);border-color:#fff" id="updateNow">Reload</button>';
  document.body.appendChild(bar);
  document.getElementById('updateNow').onclick = () => {
    // Ask the waiting worker to take over, then reload into it.
    try { if (e.detail && e.detail.waiting) e.detail.waiting.postMessage('skip-waiting'); } catch {}
    location.reload();
  };
});

async function route() {
  if (!CURRENT_USER) return await renderLogin();
  const h = location.hash.replace(/^#/, '') || '/sites';
  // Navigating away from the scanner must release the camera. route() replaces the whole view, so
  // without this the video track keeps running: the indicator light stays on and the battery
  // drains in someone's pocket.
  stopScanner();
  const p = h.split('?')[0].split('/').filter(Boolean);
  const q = Object.fromEntries(new URLSearchParams(h.split('?')[1] || ''));
  view().innerHTML = '<div class="loading">Loading…</div>';
  try {
    if (p[0] === 'sites' && !p[1]) { setNav('sites'); return await renderSites(); }
    if (p[0] === 'site' && p[1] === 'new') { setNav('sites'); return await formSite(q); }
    if (p[0] === 'site' && p[2] === 'notes') { setNav('sites'); return await renderNotes(p[1]); }
    if (p[0] === 'site' && p[2] === 'edit') { setNav('sites'); return await formSite({ id: p[1] }); }
    if (p[0] === 'site' && p[2] === 'patch') { setNav('sites'); return await renderPatch('site', p[1]); }
    if (p[0] === 'site') { setNav('sites'); return await renderSite(p[1]); }
    if (p[0] === 'pops') { setNav('sites'); return await renderPops(); }
    if (p[0] === 'pop' && p[1] === 'new') { setNav('sites'); return await formPop({}); }
    if (p[0] === 'pop' && p[2] === 'edit') { setNav('sites'); return await formPop({ id: p[1] }); }
    if (p[0] === 'pop' && p[2] === 'notes') { setNav('sites'); return await renderPopNotes(p[1]); }
    // legacy POP-circuit links → the consolidated circuit form, Z-end pre-set to this POP
    if (p[0] === 'pop' && p[2] === 'circuit') { location.hash = '#/circuit/new?pop=' + p[1]; return; }
    if (p[0] === 'pop' && p[2] === 'patch') { setNav('sites'); return await renderPatch('pop', p[1]); }
    if (p[0] === 'pop') { setNav('sites'); return await renderPop(p[1]); }
    if (p[0] === 'circuits') { setNav('circuits'); return await renderCircuits(); }
    if (p[0] === 'fiber' && p[1] === 'import') { setNav('fiber'); return await renderFiberImport(); }
    if (p[0] === 'fiber' && p[1] === 'locate') { setNav('fiber'); return await renderLocate(q); }
    if (p[0] === 'files') { setNav('files'); return await renderFiles(q); }
    if (p[0] === 'fiber' && p[1] === 'cable' && p[2]) { setNav('fiber'); return await renderCable(p[2]); }
    if (p[0] === 'fiber' && p[1] === 'circuit' && p[2]) { setNav('fiber'); return await renderCircuit(p[2]); }
    if (p[0] === 'fiber' && p[1] === 'route' && p[2]) { setNav('fiber'); return await renderFiberRoute(p[2]); }
    if (p[0] === 'fiber' && p[1] === 'structure' && p[2]) { setNav('fiber'); return await renderStructure(p[2]); }
    if (p[0] === 'fiber') { setNav('fiber'); return await renderFiber(); }

    if (p[0] === 'circuit' && p[1] === 'new') { setNav('circuits'); return await formCircuit(q); }
    if (p[0] === 'circuit' && p[2] === 'edit') { setNav('circuits'); return await formCircuit({ id: p[1] }); }
    if (p[0] === 'circuit') { setNav('circuits'); return await renderCircuit(p[1]); }
    if (p[0] === 'accounts') { setNav('accounts'); return await renderCustomers(); }
    if (p[0] === 'customers') { setNav('customers'); return await renderCustomerList(); }
    if (p[0] === 'account' && p[1] === 'new') { setNav('accounts'); return await formCustomer({}); }
    if (p[0] === 'account' && p[2] === 'edit') { setNav('accounts'); return await formCustomer({ id: p[1] }); }
    if (p[0] === 'account') { setNav('accounts'); return await renderCustomer(p[1]); }
    if (p[0] === 'customer' && p[1] === 'new') { setNav('accounts'); return await formCust(q); }
    if (p[0] === 'customer' && p[2] === 'edit') { setNav('accounts'); return await formCust({ id: p[1] }); }
    if (p[0] === 'customer' && p[2] === 'messages') { setNav('customers'); return await renderCustComms(p[1]); }
    if (p[0] === 'customer') { setNav('accounts'); return await renderCust(p[1]); }
    if (p[0] === 'inventory') { setNav('inventory'); return await renderInventory(); }
    if (p[0] === 'alerts') { setNav('alerts'); return await renderAlerts(); }
    if (p[0] === 'topology') { setNav('topology'); return await renderTopology(); }
    if (p[0] === 'templates') { setNav('templates'); return await renderCfgTemplates(); }
    if (p[0] === 'suspensions') { setNav('suspensions'); return await renderSuspensions(); }
    if (p[0] === 'device' && p[1] === 'new') { setNav('inventory'); return await formDevice(q); }
    if (p[0] === 'device' && p[2] === 'edit') { setNav('inventory'); return await formDevice({ id: p[1] }); }
    if (p[0] === 'device' && p[2] === 'dhcp') { setNav('inventory'); return await renderDeviceDhcp(p[1]); }
    if (p[0] === 'device' && p[2] === 'wifi') { setNav('inventory'); return await renderDeviceWifi(p[1]); }
    if (p[0] === 'device' && p[2] === 'backups') { setNav('inventory'); return await renderDeviceBackups(p[1]); }
    if (p[0] === 'device') { setNav('inventory'); return await renderDevice(p[1]); }
    if (p[0] === 'billing' && p[1] === 'new') { setNav('billing'); return await formInvoice({}); }
    if (p[0] === 'billing' && p[1] === 'invoice' && p[3] === 'edit') { setNav('billing'); return await formInvoice({ id: p[2] }); }
    if (p[0] === 'billing' && p[1] === 'recurring' && p[2] === 'new') { setNav('billing'); return await formRecurring({}); }
    if (p[0] === 'billing' && p[1] === 'recurring' && p[3] === 'edit') { setNav('billing'); return await formRecurring({ id: p[2] }); }
    if (p[0] === 'billing' && p[1] === 'quote' && p[2] === 'new') { setNav('billing'); return await formQuote({}); }
    if (p[0] === 'billing' && p[1] === 'quote' && p[3] === 'edit') { setNav('billing'); return await formQuote({ id: p[2] }); }
    if (p[0] === 'billing') { setNav('billing'); return await renderBilling(); }
    if (p[0] === 'documents' && p[1] === 'templates') { setNav('documents'); return await renderDocTemplates(); }
    if (p[0] === 'documents' && p[1]) { setNav('documents'); return await renderDocument(p[1]); }
    if (p[0] === 'documents') { setNav('documents'); return await renderDocuments(); }
    if (p[0] === 'pnl') { setNav('pnl'); return await renderPnl(); }
    if (p[0] === 'vendors') { setNav('vendors'); return await renderVendors(); }
    if (p[0] === 'vendor' && p[1] === 'new') { setNav('vendors'); return await formVendor(q); }
    if (p[0] === 'vendor' && p[2] === 'edit') { setNav('vendors'); return await formVendor({ id: p[1] }); }
    if (p[0] === 'vendor' && p[1]) { setNav('vendors'); return await renderVendor(p[1]); }
    if (p[0] === 'expenses' && p[1] === 'recurring') { setNav('vendors'); return await renderExpenseRecurring(); }
    if (p[0] === 'expenses') { setNav('vendors'); return await renderExpenses(); }
    if (p[0] === 'expense' && p[1] === 'new') { setNav('vendors'); return await formExpense(q); }
    if (p[0] === 'expense' && p[2] === 'edit') { setNav('vendors'); return await formExpense({ id: p[1] }); }
    if (p[0] === 'expense-recurring' && p[1] === 'new') { setNav('vendors'); return await formExpenseRecurring(q); }
    if (p[0] === 'expense-recurring' && p[2] === 'edit') { setNav('vendors'); return await formExpenseRecurring({ id: p[1] }); }
    if (p[0] === 'import') { setNav('settings'); return await renderImport(); }
    if (p[0] === 'importwiz') { setNav('settings'); return await renderImportWiz(p[1]); }
    if (p[0] === 'scan') { setNav('scan'); return await renderScan(q); }
    if (p[0] === 'tickets' && p[1] === 'new') { setNav('tickets'); return await formTicket(); }
    if (p[0] === 'tickets' && p[1]) { setNav('tickets'); return await renderTicket(p[1]); }
    if (p[0] === 'tickets') { setNav('tickets'); return await renderTickets(); }
    if (p[0] === 'activity') { setNav('activity'); return await renderActivity(); }
    if (p[0] === 'users' && p[1] === 'new') { setNav('users'); return await formUser({}); }
    if (p[0] === 'users' && p[2] === 'edit') { setNav('users'); return await formUser({ id: p[1] }); }
    if (p[0] === 'users') { setNav('users'); return await renderUsers(); }
    if (p[0] === 'models' && p[1] === 'new') { setNav('models'); return await formModel({}); }
    if (p[0] === 'models' && p[2] === 'edit') { setNav('models'); return await formModel({ id: p[1] }); }
    if (p[0] === 'models') { setNav('models'); return await renderModels(); }
    if (p[0] === 'settings') { setNav('settings'); return await renderSettings(); }
    if (p[0] === 'zerotier') { setNav('zerotier'); return await renderZeroTier(); }
    if (p[0] === 'wireguard') { setNav('wireguard'); return await renderWireGuard(); }
    if (p[0] === 'blocklist') { setNav('blocklist'); return await renderBlocklist(); }
    if (p[0] === 'discovery') { setNav('discovery'); return await renderDiscovery(); }
    if (p[0] === 'batch' && p[1]) { setNav('batch'); return await renderBatchJob(p[1]); }
    if (p[0] === 'batch') { setNav('batch'); return await renderBatch(); }
    if (p[0] === 'packages') { setNav('packages'); return await renderPackages(); }
    if (p[0] === 'access' && p[1] === 'new') { setNav('access'); return await formAccessVisit(); }
    if (p[0] === 'access') { setNav('access'); return await renderAccessRequests(); }
    view().innerHTML = '<div class="card" style="padding:20px">Not found</div>';
  } catch (e) { if (e.message === 'auth') return; view().innerHTML = `<div class="card" style="padding:20px">Error: ${esc(e.message)}</div>`; }
}

// ---------- Showing deactivated records ----------
//
// Deactivated records are hidden from every list by default, which is the point — but a hidden
// thing you cannot choose to see is indistinguishable from a deleted one. So every list that can
// contain them gets the same switch, in the same place, with the same wording.
//
// The preference is deliberately NOT remembered across reloads. "Show deactivated" is something you
// turn on to answer one question; leaving it on silently would put closed customers back in the
// list that people read as their current book of business, which is the failure the archive exists
// to prevent.
let SHOW_ARCHIVED = false;
function toggleArchived() { SHOW_ARCHIVED = !SHOW_ARCHIVED; route(); }

/** Append to a list URL. `?archived=all` returns active and deactivated together. */
const archQ = (sep = '?') => (SHOW_ARCHIVED ? sep + 'archived=all' : '');

/** The switch itself. `noun` is plural — "customers", "sites". */
const archivedToggle = (noun) => `<label class="small sec-muted" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:12px">
  <input type="checkbox" ${SHOW_ARCHIVED ? 'checked' : ''} onchange="toggleArchived()"
    aria-label="Also show deactivated ${esc(noun)}">
  Show deactivated ${esc(noun)}</label>`;

/** The marker on a deactivated row, so it never reads as live at a glance. */
const archTag = (r) => (r && r.archived_at
  ? `<span class="tag" style="background:var(--surface2);color:var(--warning);margin-left:6px" title="Deactivated${r.archived_reason ? ' — ' + esc(r.archived_reason) : ''}">deactivated</span>`
  : '');

// ---------- Sites ----------
const sitesToggle = (active) => `<div class="seg" style="max-width:340px;margin-bottom:14px">
  <a class="segbtn ${active === 'customer' ? 'on' : ''}" href="#/sites"><i class="ti ti-home"></i> Customer sites</a>
  <a class="segbtn ${active === 'pop' ? 'on' : ''}" href="#/pops"><i class="ti ti-server-2"></i> POP sites</a></div>`;

async function renderSites() {
  const sites = await api('/sites' + archQ());
  const total = sites.length;
  const attention = sites.filter(s => s.needs_attention).length;
  const offline = sites.reduce((n, s) => n + (s.device_total - s.device_online), 0);
  const rows = sites.map(s => {
    const [, statCol] = pillFor(s.needs_attention ? (s.conn_status === 'Down' ? 'Down' : 'Standby') : 'Up');
    const hwCol = s.device_online < s.device_total ? 'color:var(--warning)' : '';
    return `<div class="row rowlink" onclick="location.hash='#/site/${s.id}'">
      <span class="dot" style="background:${statCol};flex:none"></span>
      <div style="flex:1;min-width:0">
        <div>${esc(s.name)}${archTag(s)}</div>
        <div class="small sec-muted">${esc(s.customer_name || s.account_name || '')}${s.customer_name && s.account_name ? ' · <span class="sec-muted">' + esc(s.account_name) + '</span>' : ''}${s.unit_count ? ` · <b>${s.unit_count} unit${s.unit_count > 1 ? 's' : ''}</b>` : ''}</div>
        <div class="small mono sec-muted">mgmt ${esc(s.current_mgmt_ip || '—')} · pub ${esc(s.current_public_ip || '—')}</div>
      </div>
      <div class="stat">${statusPill(s.conn_status)}<span class="small mono" style="${hwCol}">${s.device_online}/${s.device_total} online</span></div>
      <i class="ti ti-chevron-right muted"></i></div>`;
  }).join('');
  view().innerHTML = `
    <div class="head"><h1 style="flex:1">Sites</h1><a class="btn" href="#/site/new"><i class="ti ti-plus"></i> Add site</a></div>
    ${sitesToggle('customer')}
    ${archivedToggle('sites')}
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Total sites</div><div class="v">${total}</div></div>
      <div class="metric"><div class="l">Needs attention</div><div class="v" style="color:var(--warning)">${attention}</div></div>
      <div class="metric"><div class="l">Devices offline</div><div class="v" style="color:var(--danger)">${offline}</div></div>
    </div>
    <div class="card">${rows || '<div class="row muted">No sites yet</div>'}</div>`;
}

// ---------- Deletes (confirm → DELETE → navigate) ----------
async function doDelete(path, okMsg, goto) {
  try { await api(path, { method: 'DELETE' }); toast(okMsg); if (typeof goto === 'function') goto(); else location.hash = goto; }
  catch (e) { toast(e.message); }
}

// ---------- Deactivating a record ----------
//
// Business records are never destroyed. A customer who leaves, a site that disconnects, a router
// that comes out of the field — all of it stays, marked with who deactivated it, when, and why.
//
// The dialog says what will happen in the words of the thing being done, because "Delete" followed
// by a record that is still there is worse than either. It asks for a reason, and does not require
// one: making the reason mandatory only teaches people to type "x".
const ARCHIVABLE = {
  site:     { path: '/sites',     label: 'site',     back: '#/sites',     effect: 'Any hardware here is unassigned and returns to Inventory. Connections, notes, units and access history stay with the site.' },
  account:  { path: '/accounts',  label: 'account',  back: '#/accounts',  effect: 'Contacts and previous-ISP records stay attached. It stops appearing in pickers on new sites and customers.' },
  customer: { path: '/customers', label: 'customer', back: '#/customers', effect: 'Portal access ends immediately and recurring billing is paused. Invoices, quotes, tickets, messages, signed documents and their sites are all kept.' },
  pop:      { path: '/pops',      label: 'POP',      back: '#/pops',      effect: 'Its circuits, patch panels and documentation stay attached.' },
  device:   { path: '/devices',   label: 'device',   back: '#/inventory', effect: 'It is unassigned from its site, and the platform stops polling and backing it up. Its credentials, telemetry and backup history are kept for when it comes back out of the box.' },
  circuit:  { path: '/circuits',  label: 'circuit',  back: '#/circuits',  effect: 'Its endpoints, carrier details and history are kept — a billing dispute months from now arrives as a circuit ID.' }
};

function deactivate(kind, id, name) {
  const k = ARCHIVABLE[kind]; if (!k) return;
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Deactivate ${esc(k.label)}">
      <div class="hd" style="padding:12px 14px">
        <h2 style="min-width:0;overflow:hidden;text-overflow:ellipsis">Deactivate ${esc(k.label)}</h2>
        <button class="btn sm" data-act="cancel" aria-label="Close without deactivating"><i class="ti ti-x"></i></button>
      </div>
      <div class="sheet-body">
        <p style="margin:0 0 10px">Deactivate <b id="dact-name"></b>?</p>
        <p class="small" style="margin:0 0 4px">${esc(k.effect)}</p>
        <p class="small sec-muted" style="margin:0 0 14px">Nothing is deleted. It drops out of the lists and pickers, stays findable in search, and can be reactivated at any time.</p>
        <label class="lbl" for="dact-reason">Reason <span class="sec-muted">(optional)</span></label>
        <input id="dact-reason" class="inp" maxlength="200" placeholder="Moved out, disconnected, RMA'd…" autocomplete="off">
        <div style="display:flex;gap:8px;margin-top:16px">
          <button class="btn sm primary" data-act="go"><i class="ti ti-archive"></i> Deactivate</button>
          <button class="btn sm" data-act="cancel">Cancel</button>
        </div>
      </div>
    </div>`;
  // The name goes in as text: a customer called O'Brien & Sons must not be able to shape markup.
  back.querySelector('#dact-name').textContent = name || ('#' + id);

  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', async (e) => {
    if (e.target === back || e.target.closest('[data-act=cancel]')) return close();
    if (!e.target.closest('[data-act=go]')) return;
    const reason = back.querySelector('#dact-reason').value.trim();
    try {
      await api(`${k.path}/${id}`, { method: 'DELETE', body: { reason } });
      close();
      toast(`Deactivated — ${k.label} kept and can be reactivated`);
      location.hash = k.back;
    } catch (err) { toast(err.message); }
  });
  document.body.appendChild(back);
  back.querySelector('#dact-reason').focus();
}

async function reactivate(kind, id) {
  const k = ARCHIVABLE[kind]; if (!k) return;
  try { const r = await api(`${k.path}/${id}/restore`, { method: 'POST', body: {} }); toast(r && r.note ? 'Reactivated. ' + r.note : 'Reactivated'); route(); }
  catch (e) { toast(e.message); }
}

/**
 * A SQLite timestamp, shown in the reader's own timezone.
 *
 * SQLite writes `datetime('now')` as "2026-09-21 18:04:33" — UTC, but with nothing in the string
 * that says so. Handed to `new Date()` as-is, most browsers read it as LOCAL time, which in Phoenix
 * puts every archive seven hours in the future. The T and the Z are what make it unambiguous.
 */
function archivedWhen(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).includes('T') ? ts : String(ts).replace(' ', 'T') + 'Z');
  return isNaN(d) ? String(ts) : d.toLocaleString();
}

/** The banner on an archived record's own page, so nobody works on it by mistake. */
function archivedBanner(rec, kind) {
  if (!rec || !rec.archived_at) return '';
  const who = rec.archived_by ? ` by ${esc(rec.archived_by)}` : '';
  const why = rec.archived_reason ? ` — ${esc(rec.archived_reason)}` : '';
  return `<div class="card" style="border-left:3px solid var(--warning);margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <b><i class="ti ti-archive"></i> Deactivated</b>
        <div class="small sec-muted">${esc(archivedWhen(rec.archived_at))}${who}${why}</div>
      </div>
      ${isPriv() ? `<button class="btn sm" onclick="reactivate('${kind}', ${Number(rec.id)})" title="Put this ${esc(ARCHIVABLE[kind] ? ARCHIVABLE[kind].label : 'record')} back into the active lists"><i class="ti ti-arrow-back-up"></i> Reactivate</button>` : ''}
    </div>`;
}

/** The button that opens the dialog above. One definition, so every record page words it the same. */
function deactivateBtn(kind, rec) {
  if (!isPriv() || !rec || rec.archived_at) return '';
  const k = ARCHIVABLE[kind]; if (!k) return '';
  const name = rec.name || rec.label || rec.circuit_id || '';
  return `<button class="btn" onclick="deactivate('${kind}', ${Number(rec.id)}, ${esc(JSON.stringify(name))})"
    title="Deactivate this ${esc(k.label)} — the record is kept and can be reactivated"><i class="ti ti-archive"></i> Deactivate</button>`;
}
function delConn(id, siteId) {
  if (confirm('Delete this connection?')) doDelete('/connections/' + id, 'Connection deleted', () => renderSite(siteId));
}
function delSiteNote(id, siteId) {
  if (confirm('Delete this note and its attachments?')) doDelete('/site-notes/' + id, 'Note deleted', () => renderNotes(siteId));
}
function delPopNote(id, popId) {
  if (confirm('Delete this note and its attachments?')) doDelete('/pop-notes/' + id, 'Note deleted', () => renderPopNotes(popId));
}

function circuitMiniRows(circuits, selfType, selfId) {
  return circuits.map(c => {
    const farIsA = !(c.a_type === selfType && c.a_ref_id === Number(selfId));
    const farName = farIsA ? c.a_name : c.z_name, farType = farIsA ? c.a_type : c.z_type, farHref = farIsA ? c.a_href : c.z_href;
    const far = farHref ? `<a class="iplink" href="${farHref}">${esc(farName || '—')}</a>` : esc(farName || '—');
    return `<div class="row rowlink" onclick="location.hash='#/circuit/${c.id}'">
      <i class="ti ti-topology-star-3 sec-muted"></i>
      <div style="flex:1;min-width:0"><div>${c.label ? esc(c.label) + ' · ' : ''}<span class="muted">↔</span> ${far}</div>
        <div class="small sec-muted">${c.ctype ? esc(c.ctype) + ' · ' : ''}${c.bandwidth ? esc(c.bandwidth) + ' · ' : ''}${c.circuit_id ? 'ID ' + esc(c.circuit_id) : (c.provider_name ? esc(c.provider_name) : 'no circuit ID')}</div></div>
      ${statusPill(c.status)}<i class="ti ti-chevron-right muted"></i></div>`;
  }).join('');
}
async function renderSite(id) {
  const s = await api('/sites/' + id);
  const circuits = await api('/circuits?ref=site:' + id).catch(() => []);
  const connCards = s.connections.map(c => {
    const ipline = c.ip_type === 'Static' ? `Static · ${esc(c.static_ip || '')}` : `Dynamic · ${esc(c.current_ip || '')}`;
    return `<div class="metric" style="background:var(--surface);border:.5px solid var(--border)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <span class="small sec-muted">${esc(c.role)} ${c.wan_port ? '· <b>' + (c.role === 'Primary' ? 'WAN1' : 'WAN2') + '</b>' : ''}</span>
        <span style="display:flex;align-items:center;gap:6px">${statusPill(c.status)}${isPriv() ? `<button class="btn sm" onclick="delConn(${c.id}, ${s.id})" title="Delete this connection"><i class="ti ti-trash"></i> Delete</button>` : ''}</span></div>
      <div style="font-weight:500">${esc(c.served_label || '—')}</div>
      <div class="small sec-muted">${c.wan_port ? '<span class="wan"><i class="ti ti-plug"></i> ' + esc(c.wan_port) + '</span> &nbsp;' : ''}${ipline}</div>
      ${c.circuit ? `<div class="small sec-muted" style="margin-top:3px"><i class="ti ti-topology-star-3" style="font-size:12px"></i> <a class="iplink" href="#/circuit/${c.circuit.id}">${esc(c.circuit.label)}</a>${c.circuit.bandwidth ? ' · ' + esc(c.circuit.bandwidth) : ''}</div>` : ''}
    </div>`;
  }).join('') || '<div class="metric muted">No connections</div>';

  const hw = s.devices.map(d => {
    const overlay = d.mgmt_overlay ? `<span class="tag">${esc(d.mgmt_overlay)}</span>` : (d.management_mode === 'provider' ? '<span class="tag">Cox</span>' : '');
    const ip = d.mgmt_address ? `<a class="iplink" href="https://${esc(d.mgmt_address)}" target="_blank">${esc(d.mgmt_address)} <i class="ti ti-external-link" style="font-size:11px"></i></a>` : '<span class="muted">—</span>';
    return `<div class="row rowlink" onclick="location.hash='#/device/${d.id}'">
      <i class="ti ti-${iconFor(d.device_type)} sec-muted"></i>
      <div style="flex:1;min-width:0">
        <div>${esc(d.name)} · ${esc(d.manufacturer || '')} ${esc(d.model || '')}</div>
        <div class="small mono sec-muted">${esc(d.mac || '')} &nbsp;·&nbsp; ${ip}</div>
      </div>${overlay}
      <div class="stat">${statusPill(d.online ? 'Online' : 'Offline')}</div></div>`;
  }).join('') || '<div class="row muted">No hardware</div>';

  const note = s.notes[0];
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/sites'"><i class="ti ti-chevron-left"></i> Sites</div>
    ${archivedBanner(s, 'site')}
    <div class="head"><div class="t">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(s.name)}</h1>${statusPill(s.status)}</div>
      <div class="small sec-muted" style="margin-top:3px"><span id="custassign"><i class="ti ti-user"></i> ${s.customer ? `<a class="iplink" href="#/customer/${s.customer.id}">${esc(s.customer.name)}</a>` : '<span class="muted">no customer</span>'}${isPriv() ? ` <a class="iplink" style="cursor:pointer" onclick="assignCustomerUI(${s.id}, ${s.customer ? s.customer.id : 'null'})" title="Assign this site to a customer">(${s.customer ? 'change' : 'assign'})</a>` : ''}</span> &nbsp;·&nbsp; <i class="ti ti-building"></i> <a class="iplink" href="#/account/${s.account.id}">${esc(s.account.name)}</a>${s.subaccount ? ' &nbsp;·&nbsp; <i class="ti ti-list-tree"></i> ' + esc(s.subaccount.name) : ''} &nbsp;·&nbsp; <i class="ti ti-map-pin"></i> ${loc(s)}</div>
    </div><a class="btn" href="#/site/${s.id}/edit"><i class="ti ti-edit"></i> Edit</a>${deactivateBtn('site', s)}</div>

    <div class="grid2" style="margin:16px 0">
      <div class="metric"><div class="l"><i class="ti ti-shield-lock"></i> Management IP</div><div class="mono" style="font-size:15px;font-weight:500">${s.current_mgmt_ip ? `<a class="iplink" href="https://${esc(s.current_mgmt_ip)}" target="_blank">${esc(s.current_mgmt_ip)} <i class="ti ti-external-link" style="font-size:11px"></i></a>` : '—'}</div></div>
      <div class="metric"><div class="l"><i class="ti ti-world"></i> Public IP</div><div class="mono" style="font-size:15px;font-weight:500">${esc(s.current_public_ip || '—')}</div></div>
    </div>

    <div class="grid2" style="margin-bottom:18px">${connCards}</div>

    <div class="card">
      <div class="hd"><h2>Hardware · ${s.devices.length}</h2><a class="btn sm" href="#/device/new?site=${s.id}"><i class="ti ti-plus"></i> Add hardware</a></div>
      ${hw}
    </div>

    <div class="card"><div class="hd"><h2><i class="ti ti-topology-star-3"></i> Circuits · ${circuits.length}</h2>${isPriv() ? `<a class="btn sm" href="#/circuit/new?site=${s.id}"><i class="ti ti-plus"></i> Add circuit</a>` : ''}</div>
      ${circuits.length ? circuitMiniRows(circuits, 'site', s.id) : '<div class="row muted">No circuits reference this site. Add one from the Circuits menu or the button above.</div>'}</div>

    <div class="card"><div class="hd"><h2><i class="ti ti-building-community"></i> Units · ${(s.units || []).length}</h2>
      ${isPriv() ? `<button class="btn sm" onclick="addUnit(${s.id})"><i class="ti ti-plus"></i> Add unit</button>` : ''}</div>
      ${(s.units || []).length
        ? s.units.map(u => `<div class="row">
            <i class="ti ti-door sec-muted"></i>
            <div style="flex:1;min-width:0">
              <div><b>${esc(u.label)}</b> ${u.customer_name ? `<a href="#/customer/${u.customer_id}">${esc(u.customer_name)}</a>` : '<span class="muted">vacant</span>'}</div>
              ${u.notes ? `<div class="small sec-muted">${esc(u.notes)}</div>` : ''}
            </div>
            ${u.device_count ? `<span class="small sec-muted">${u.device_count} device${u.device_count > 1 ? 's' : ''}</span>` : ''}
            ${statusPill(u.status)}
            ${isPriv() ? `<button class="btn sm" onclick="editUnit(${u.id}, ${s.id})"><i class="ti ti-edit"></i> Edit</button>
              <button class="btn sm" onclick="delUnit(${u.id}, ${s.id}, '${esc(u.label).replace(/'/g, "\\'")}')"><i class="ti ti-trash"></i> Remove</button>` : ''}
          </div>`).join('')
        : `<div class="row muted">No units. Add them for an apartment block, strip mall or business park so the
             building stays one site instead of one per tenant.</div>`}</div>

    <div class="card"><div class="row rowlink" onclick="location.hash='#/site/${s.id}/patch'">
      <i class="ti ti-layout-grid sec-muted"></i>
      <div style="flex:1;min-width:0"><div>Patch panels</div><div class="small sec-muted">${s.patch_enabled ? 'Documented — ports labelled to devices &amp; circuits' : 'Not set up — click to enable'}</div></div>
      <i class="ti ti-chevron-right muted"></i></div></div>

    <div class="card">
      <div class="hd"><h2><i class="ti ti-notes"></i> Site notes · ${s.notes.length}</h2><a class="btn sm" href="#/site/${s.id}/notes"><i class="ti ti-arrows-diagonal"></i> Expand</a></div>
      ${note ? `<div class="note"><div class="av">${initials(note.author)}</div><div style="flex:1"><div class="small"><b>${esc(note.author)}</b> <span class="muted">· ${esc(note.created_at)}</span></div>${note.body ? `<div class="small sec-muted" style="margin-top:2px">${esc(note.body)}</div>` : ''}${attachmentsHtml(note.attachments, false)}</div></div>` : '<div class="row muted">No notes yet</div>'}
    </div>
    <div id="docsFor-site-${s.id}"></div>`;
  // A rooftop or access lease belongs to the site, not to whoever is served from it — the lease
  // outlives the customer.
  if (isPriv()) loadDocumentsFor('site', s.id);
}

function iconFor(t) { t = (t || '').toLowerCase(); if (t.includes('router')) return 'router'; if (t.includes('switch')) return 'switch-3'; if (t.includes('access')) return 'access-point'; if (t.includes('modem')) return 'device-desktop-analytics'; return 'device-desktop'; }
function initials(n) { return (n || '?').split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase(); }

// ---------- POP sites ----------
async function renderPops() {
  const pops = await api('/pops' + archQ());
  const rows = pops.map(p => `<div class="row rowlink" onclick="location.hash='#/pop/${p.id}'">
    <i class="ti ti-server-2 sec-muted"></i>
    <div style="flex:1;min-width:0"><div>${esc(p.name)} ${p.code ? `<span class="tag">${esc(p.code)}</span>` : ''}${archTag(p)}</div>
      <div class="small sec-muted">${p.address ? esc(p.address) : (p.lat != null ? `${p.lat}, ${p.lng} · GPS` : '—')}</div>
      <div class="small mono sec-muted">mgmt ${esc(p.current_mgmt_ip || '—')} · pub ${esc(p.current_public_ip || '—')}</div></div>
    <div class="stat">${statusPill(p.status)}<span class="small mono">${p.device_online}/${p.device_total} online</span></div>
    <i class="ti ti-chevron-right muted"></i></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Sites</h1>${isPriv() ? '<a class="btn" href="#/pop/new"><i class="ti ti-plus"></i> Add POP</a>' : ''}</div>
    ${sitesToggle('pop')}
    ${archivedToggle('POPs')}
    <div class="card">${rows || '<div class="row muted">No POP sites yet</div>'}</div>`;
}
async function renderPop(id) {
  const p = await api('/pops/' + id);
  const circuits = await api('/circuits?ref=pop:' + id).catch(() => []);
  const where = p.address ? `<a class="iplink" href="https://maps.google.com/?q=${encodeURIComponent(p.address)}" target="_blank">${esc(p.address)} <i class="ti ti-external-link" style="font-size:11px"></i></a>`
    : (p.lat != null ? `<a class="iplink mono" href="https://maps.google.com/?q=${p.lat},${p.lng}" target="_blank">${p.lat}, ${p.lng}</a> <span class="muted small">· GPS</span>` : '—');
  const hw = p.devices.map(d => `<div class="row rowlink" onclick="location.hash='#/device/${d.id}'">
    <i class="ti ti-${iconFor(d.device_type)} sec-muted"></i>
    <div style="flex:1;min-width:0"><div>${esc(d.name)} · ${esc(d.manufacturer || '')} ${esc(d.model || '')}</div>
      <div class="small mono sec-muted">${esc(d.mac || '')}${d.mgmt_address ? ' · ' + esc(d.mgmt_address) : ''}</div></div>
    ${statusPill(d.online ? 'Online' : 'Offline')}<i class="ti ti-chevron-right muted"></i></div>`).join('') || '<div class="row muted">No hardware</div>';
  const served = p.served_sites.map(s => `<a class="tag" href="#/site/${s.id}" style="margin:2px 4px 2px 0;display:inline-block">${esc(s.name)}</a>`).join('') || '<span class="muted small">No customer sites served</span>';
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/pops'"><i class="ti ti-chevron-left"></i> POP sites</div>
    ${archivedBanner(p, 'pop')}
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(p.name)}</h1>${p.code ? `<span class="tag">${esc(p.code)}</span>` : ''}${statusPill(p.status)}</div>
      <div class="small sec-muted" style="margin-top:3px"><i class="ti ti-map-pin"></i> ${where}</div></div>
      ${isPriv() ? `<a class="btn" href="#/pop/${p.id}/edit"><i class="ti ti-edit"></i> Edit</a>` : ''}${deactivateBtn('pop', p)}</div>
    <div class="grid2" style="margin:16px 0">
      <div class="metric"><div class="l"><i class="ti ti-shield-lock"></i> Management IP</div><div class="mono" style="font-size:15px;font-weight:500">${p.current_mgmt_ip ? `<a class="iplink" href="https://${esc(p.current_mgmt_ip)}" target="_blank">${esc(p.current_mgmt_ip)} <i class="ti ti-external-link" style="font-size:11px"></i></a>` : '—'}</div></div>
      <div class="metric"><div class="l"><i class="ti ti-world"></i> Public IP</div><div class="mono" style="font-size:15px;font-weight:500">${esc(p.current_public_ip || '—')}</div></div>
    </div>
    <div class="card"><div class="hd"><h2><i class="ti ti-topology-star-3"></i> Circuits &amp; upstream · ${circuits.length}</h2>${isPriv() ? `<a class="btn sm" href="#/circuit/new?pop=${p.id}"><i class="ti ti-plus"></i> Add circuit</a>` : ''}</div>
      ${circuits.length ? circuitMiniRows(circuits, 'pop', p.id) : '<div class="row muted">No circuits yet — add one to record where this POP gets bandwidth, or a link to another POP/site.</div>'}</div>
    <div class="card"><div class="hd"><h2>Hardware · ${p.devices.length}</h2><a class="btn sm" href="#/device/new?pop=${p.id}"><i class="ti ti-plus"></i> Add hardware</a></div>${hw}</div>
    <div class="card"><div class="row rowlink" onclick="location.hash='#/pop/${p.id}/patch'">
      <i class="ti ti-layout-grid sec-muted"></i>
      <div style="flex:1;min-width:0"><div>Patch panels</div><div class="small sec-muted">${p.patch_enabled ? 'Documented — ports labelled to devices &amp; circuits' : 'Not set up — click to enable'}</div></div>
      <i class="ti ti-chevron-right muted"></i></div></div>
    <div class="card"><div class="hd"><h2>Customer sites served</h2></div><div style="padding:0 14px 12px">${served}</div></div>
    <div class="card"><div class="hd"><h2><i class="ti ti-notes"></i> Notes · ${p.notes.length}</h2><a class="btn sm" href="#/pop/${p.id}/notes"><i class="ti ti-arrows-diagonal"></i> Expand</a></div>
      ${p.notes[0] ? `<div class="note"><div class="av">${initials(p.notes[0].author)}</div><div style="flex:1"><div class="small"><b>${esc(p.notes[0].author)}</b> <span class="muted">· ${esc(p.notes[0].created_at)}</span></div>${p.notes[0].body ? `<div class="small sec-muted" style="margin-top:2px">${esc(p.notes[0].body)}</div>` : ''}${attachmentsHtml(p.notes[0].attachments, false)}</div></div>` : '<div class="row muted">No notes yet</div>'}</div>`;
}
async function renderPopNotes(id) {
  const p = await api('/pops/' + id);
  let accessBody = null;
  if (isPriv()) { try { accessBody = (await api('/pops/' + id + '/access')).body || ''; } catch {} }
  const accessCard = isPriv() ? `
    <div class="card" style="border:2px solid var(--info)">
      <div class="hd"><h2><i class="ti ti-pin" style="color:var(--info)"></i> Access notes <span class="badge noc">NOC / Admin only</span></h2><button class="btn sm" onclick="editPopAccess(${id})"><i class="ti ti-edit"></i> Edit</button></div>
      <div style="padding:0 14px 12px" id="popacc">${accessBody ? `<pre style="white-space:pre-wrap;font-family:var(--mono);font-size:13px;margin:0;color:var(--text2)">${esc(accessBody)}</pre>` : '<span class="muted small">No access notes — click Edit to add gate codes, contacts, etc.</span>'}</div>
    </div>` : '<div class="card" style="padding:14px"><span class="muted">Access notes are NOC/Admin only.</span></div>';
  const notes = p.notes.map(n => `<div class="card" style="margin-bottom:12px"><div class="note" style="border:0">
    <div class="av">${initials(n.author)}</div>
    <div style="flex:1"><div class="small"><b>${esc(n.author)}</b> <span class="muted">· ${esc(n.created_at)} · ${esc(n.author_role || '')}</span></div>
    ${n.body ? `<div class="sec-muted" style="margin-top:4px">${esc(n.body)}</div>` : ''}${attachmentsHtml(n.attachments, true)}</div>
    ${isPriv() ? `<button class="btn sm" style="flex:none" onclick="delPopNote(${n.id}, ${id})" title="Delete this note and its attachments"><i class="ti ti-trash"></i> Delete</button>` : ''}</div></div>`).join('');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/pop/${id}'"><i class="ti ti-chevron-left"></i> ${esc(p.name)}</div>
    <h1>POP notes</h1><div class="small sec-muted" style="margin-bottom:14px">${esc(p.name)}${p.code ? ' · ' + esc(p.code) : ''}</div>
    ${accessCard}
    ${noteComposer('postPopNote', id)}
    ${notes || '<div class="muted">No notes yet</div>'}`;
  window._popAccessBody = accessBody || '';
}
function editPopAccess(id) {
  const el = $('#popacc');
  el.innerHTML = `<textarea id="popaccedit" rows="6" style="font-family:var(--mono);font-size:13px">${esc(window._popAccessBody || '')}</textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px"><button class="btn sm" onclick="renderPopNotes(${id})">Cancel</button>
    <button class="btn primary sm" onclick="savePopAccess(${id})"><i class="ti ti-check"></i> Save</button></div>`;
}
async function savePopAccess(id) {
  const body = $('#popaccedit').value;
  try { await api('/pops/' + id + '/access', { method: 'PUT', body: JSON.stringify({ body }) }); toast('Saved'); renderPopNotes(id); } catch (e) { toast(e.message); }
}
async function postPopNote(id) {
  const body = $('#noteBody').value.trim();
  const files = $('#noteFiles').files;
  if (!body && (!files || !files.length)) { toast('Add a note or attach a file'); return; }
  try {
    const r = await api('/pops/' + id + '/notes', { method: 'POST', body: JSON.stringify({ body }) });
    if (files && files.length) { toast('Uploading attachment(s)…'); await uploadAttachments('pop', id, r.id, files); }
    toast('Note posted'); renderPopNotes(id);
  } catch (e) { toast(e.message); }
}
async function formPop(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let p = { name: '', code: '', address: '', lat: '', lng: '', status: 'Active' };
  if (q.id) p = await api('/pops/' + q.id);
  view().innerHTML = `<div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit' : 'Add'} POP site</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">${field('POP name', 'name', p.name, { ph: 'e.g. Dallas 01' })}${field('Code', 'code', p.code, { mono: true, ph: 'e.g. POP-DAL01' })}</div>
      <div class="fld"><label class="fl">Address</label><div id="ss-paddr"></div></div>
      <div class="grid2">${field('Latitude', 'lat', p.lat || '', { mono: true })}${field('Longitude', 'lng', p.lng || '', { mono: true })}</div>
      ${field('Status', 'status', p.status, { type: 'select', options: ['Active', 'Planned', 'Decommissioned'] })}
      <div class="grid2">${field('Current management IP', 'current_mgmt_ip', p.current_mgmt_ip, { mono: true })}${field('Current public IP', 'current_public_ip', p.current_public_ip, { mono: true })}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="savePop(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
  attachAddressSearch($('#ss-paddr'), { name: 'address', value: p.address || '', latName: 'lat', lngName: 'lng', placeholder: 'Street, city, state (optional if GPS)' });
}
async function savePop(id) {
  const d = collect('#f');
  if (!d.name) { toast('Enter a POP name'); return; }
  try {
    if (id) { await api('/pops/' + id, { method: 'PUT', body: JSON.stringify(d) }); location.hash = '#/pop/' + id; }
    else { const r = await api('/pops', { method: 'POST', body: JSON.stringify(d) }); location.hash = '#/pop/' + r.id; }
    toast('Saved');
  } catch (e) { toast(e.message); }
}

// POP upstream feeds were merged into the single Circuits inventory (#/circuits).
// The old formPopCircuit/saveCircuit/delCircuit + /api/pops/:id/circuits endpoints are gone;
// legacy #/pop/:id/circuit/* links now redirect to the circuit form pre-set to that POP.

// ---------- Notes ----------
async function renderNotes(id) {
  const s = await api('/sites/' + id);
  let access = null;
  if (isPriv()) { try { access = await api('/sites/' + id + '/access'); } catch {} }
  window._siteAccess = access || {};
  const accessHtml = isPriv() ? `
    <div class="card" style="border:2px solid var(--info)">
      <div class="hd"><h2><i class="ti ti-pin" style="color:var(--info)"></i> Site access <span class="badge noc">NOC / Admin only</span></h2>
        <button class="btn sm" onclick="editSiteAccess(${id})"><i class="ti ti-edit"></i> Edit</button></div>
      <div style="padding:0 14px 12px" id="siteacc">${siteAccessView(window._siteAccess)}</div>
    </div>` : '<div class="card" style="padding:14px"><span class="muted">Site access codes are visible to NOC/Admin only.</span></div>';

  const notes = s.notes.map(n => `<div class="card" style="margin-bottom:12px"><div class="note" style="border:0">
    <div class="av">${initials(n.author)}</div>
    <div style="flex:1"><div class="small"><b>${esc(n.author)}</b> <span class="muted">· ${esc(n.created_at)} · ${esc(n.author_role || '')}</span></div>
    ${n.body ? `<div class="sec-muted" style="margin-top:4px">${esc(n.body)}</div>` : ''}${attachmentsHtml(n.attachments, true)}</div>
    ${isPriv() ? `<button class="btn sm" style="flex:none" onclick="delSiteNote(${n.id}, ${id})" title="Delete this note and its attachments"><i class="ti ti-trash"></i> Delete</button>` : ''}</div></div>`).join('');

  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/site/${id}'"><i class="ti ti-chevron-left"></i> ${esc(s.name)}</div>
    <h1>Site notes</h1><div class="small sec-muted" style="margin-bottom:14px">${esc(s.name)} · ${esc(s.account.name)}</div>
    ${accessHtml}
    ${noteComposer('postNote', id)}
    ${notes || '<div class="muted">No notes yet</div>'}`;
}
function kv(k, v, secret) {
  const val = secret ? `<span class="mono" style="cursor:pointer;filter:blur(5px)" onclick="this.style.filter='none'">${esc(v)}</span>` : `<span>${v}</span>`;
  return `<div class="kv"><span class="small sec-muted">${esc(k)}</span>${val}</div>`;
}
function siteAccessView(a) {
  a = a || {};
  const rows = [];
  if (a.gate_code) rows.push(kv('Gate code', a.gate_code, true));
  if (a.front_door) rows.push(kv('Front door', a.front_door, true));
  if (a.lockbox) rows.push(kv('Lockbox', a.lockbox, true));
  if (a.access_hours) rows.push(kv('Access hours', a.access_hours));
  (a.contacts || []).forEach(c => { if (c.name || c.phone) rows.push(kv(c.name || 'Contact', c.phone ? `<a class="iplink" href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '—')); });
  if (a.notes) rows.push(`<div class="kv" style="display:block"><div class="small sec-muted" style="margin-bottom:4px">Notes</div><div style="white-space:pre-wrap">${esc(a.notes)}</div></div>`);
  return rows.length ? rows.join('') : '<span class="muted small">No access info yet — click Edit to add gate codes, contacts, hours, etc.</span>';
}
function accessContactRow(c) {
  c = c || {};
  return `<div class="acrow" style="display:flex;gap:8px;margin-bottom:6px">
    <input class="acname" placeholder="Name / label" value="${esc(c.name || '')}" style="flex:1"/>
    <input class="acphone" placeholder="Phone" value="${esc(c.phone || '')}" style="flex:1"/>
    <button class="btn sm" onclick="this.closest('.acrow').remove()"><i class="ti ti-x"></i> Remove</button></div>`;
}
function addAccessContact() { $('#acontacts').insertAdjacentHTML('beforeend', accessContactRow({})); }
function editSiteAccess(id) {
  const a = window._siteAccess || {};
  const contacts = (a.contacts && a.contacts.length ? a.contacts : [{}]);
  $('#siteacc').innerHTML = `<div id="saf">
    <div class="grid2">${field('Gate code', 'gate_code', a.gate_code || '', { mono: true })}${field('Front door', 'front_door', a.front_door || '', { mono: true })}</div>
    <div class="grid2">${field('Lockbox', 'lockbox', a.lockbox || '', { mono: true })}${field('Access hours', 'access_hours', a.access_hours || '', { ph: 'e.g. Mon–Fri 8–5, call ahead' })}</div>
    <div class="fld"><label class="fl">Contacts</label><div id="acontacts">${contacts.map(accessContactRow).join('')}</div>
      <button class="btn sm" onclick="addAccessContact()"><i class="ti ti-plus"></i> Add contact</button></div>
    ${field('Notes', 'notes', a.notes || '', { type: 'textarea' })}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn sm" onclick="renderNotes(${id})">Cancel</button>
    <button class="btn sm primary" onclick="saveSiteAccess(${id})"><i class="ti ti-check"></i> Save</button></div></div>`;
}
async function saveSiteAccess(id) {
  const d = collect('#saf');
  d.contacts = Array.from(view().querySelectorAll('#acontacts .acrow')).map(r => ({ name: r.querySelector('.acname').value.trim(), phone: r.querySelector('.acphone').value.trim() })).filter(c => c.name || c.phone);
  try { await api('/sites/' + id + '/access', { method: 'PUT', body: JSON.stringify(d) }); toast('Site access saved'); renderNotes(id); }
  catch (e) { toast(e.message); }
}
// ---- note attachments (pictures + PDFs) ----
const ATT_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,application/pdf';
function fileToDataUrl(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }
async function uploadAttachments(parentType, parentId, noteId, files) {
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { toast(f.name + ' is over 25 MB — skipped'); continue; }
    try { const data = await fileToDataUrl(f); await api('/attachments', { method: 'POST', body: JSON.stringify({ parent_type: parentType, parent_id: parentId, note_id: noteId, filename: f.name, mime: f.type, data }) }); }
    catch (e) { toast('Upload failed (' + f.name + '): ' + e.message); }
  }
}
function showPicked(inputId, spanId) { const f = $('#' + inputId).files; const el = $('#' + spanId); el.textContent = f && f.length ? (f.length + ' file' + (f.length > 1 ? 's' : '') + ': ' + Array.from(f).map(x => x.name).join(', ')) : ''; }
function attachmentsHtml(atts, canDelete) {
  if (!atts || !atts.length) return '';
  return `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">` + atts.map(a => {
    const url = '/api/attachments/' + a.id;
    const del = canDelete ? `<i class="ti ti-x" title="Remove" style="position:absolute;top:2px;right:2px;background:var(--surface);border-radius:50%;cursor:pointer;font-size:13px;padding:2px" onclick="event.preventDefault();event.stopPropagation();delAttachment(${a.id})"></i>` : '';
    if ((a.mime || '').startsWith('image/')) return `<a href="${url}" target="_blank" style="position:relative;display:inline-block"><img src="${url}" loading="lazy" style="height:90px;width:90px;object-fit:cover;border-radius:8px;border:.5px solid var(--border)"/>${del}</a>`;
    return `<a href="${url}" target="_blank" class="tag" style="position:relative;display:inline-flex;align-items:center;gap:5px;padding:8px 24px 8px 10px"><i class="ti ti-file-type-pdf" style="color:var(--danger)"></i> ${esc(a.filename || 'PDF')}${del}</a>`;
  }).join('') + `</div>`;
}
function noteComposer(postFn, id) {
  return `<div class="box"><textarea id="noteBody" rows="2" placeholder="Add a note…"></textarea>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;gap:8px">
      <label class="btn sm" style="cursor:pointer;flex:none"><i class="ti ti-paperclip"></i> Attach<input type="file" id="noteFiles" accept="${ATT_ACCEPT}" multiple style="display:none" onchange="showPicked('noteFiles','pickedFiles')"></label>
      <span id="pickedFiles" class="small sec-muted" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
      <button class="btn primary" style="flex:none" onclick="${postFn}(${id})"><i class="ti ti-send"></i> Post note</button></div>
    <div class="help" style="padding:6px 2px 0">Attach pictures (PNG/JPG/GIF/WebP) or PDF · up to 25 MB each</div></div>`;
}
async function delAttachment(id) { if (!confirm('Remove this attachment?')) return; try { await api('/attachments/' + id, { method: 'DELETE' }); toast('Removed'); route(); } catch (e) { toast(e.message); } }
async function postNote(id) {
  const body = $('#noteBody').value.trim();
  const files = $('#noteFiles').files;
  if (!body && (!files || !files.length)) { toast('Add a note or attach a file'); return; }
  try {
    const r = await api('/sites/' + id + '/notes', { method: 'POST', body: JSON.stringify({ body }) });
    if (files && files.length) { toast('Uploading attachment(s)…'); await uploadAttachments('site', id, r.id, files); }
    toast('Note posted'); renderNotes(id);
  } catch (e) { toast(e.message); }
}

// ---------- Customers ----------
async function renderCustomers() {
  const list = await api('/accounts' + archQ());
  const carriers = await api('/carriers').catch(() => []);

  // Group under the carrier the account is with. Accounts with none collect at the bottom rather
  // than being hidden, so they're visible enough to get assigned.
  const groups = new Map();
  for (const a of list) {
    const key = a.carrier_name || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const named = [...groups.keys()].filter(Boolean).sort((x, y) => x.localeCompare(y));
  const ordered = [...named, ...(groups.has('') ? [''] : [])];

  const row = a => `<div class="row rowlink" onclick="location.hash='#/account/${a.id}'">
    <div class="av">${initials(a.name)}</div>
    <div style="flex:1;min-width:0"><div>${esc(a.name)}${archTag(a)}</div><div class="small mono sec-muted">${esc(a.account_number || '')}</div></div>
    <span class="small sec-muted">${a.site_count} site${a.site_count === 1 ? '' : 's'}</span>
    ${statusPill(a.status)}<i class="ti ti-chevron-right muted"></i></div>`;

  const body = list.length ? ordered.map(k => {
    const accts = groups.get(k);
    return `<div class="card"><div class="hd">
        <h2>${k ? `<i class="ti ti-building-broadcast-tower"></i> ${esc(k)}` : '<span class="sec-muted">No carrier set</span>'}
          <span class="small sec-muted" style="font-weight:400">· ${accts.length} account${accts.length === 1 ? '' : 's'}</span></h2></div>
      ${accts.map(row).join('')}</div>`;
  }).join('') : '<div class="card"><div class="row muted">No accounts yet</div></div>';

  // Carriers with nothing under them yet, so they can be renamed or removed without hunting.
  const empty = carriers.filter(c => !c.account_count);

  view().innerHTML = `<div class="head"><h1 style="flex:1">Accounts</h1>
      ${isPriv() ? `<button class="btn" onclick="manageCarriers()"><i class="ti ti-building-broadcast-tower"></i> Carriers</button>
        <a class="btn" href="#/account/new"><i class="ti ti-plus"></i> Add account</a>` : ''}</div>
    <div style="margin-top:12px">${archivedToggle('accounts')}</div>
    <div>${body}</div>
    ${empty.length ? `<div class="help">Carriers with no accounts yet: ${empty.map(c => esc(c.name)).join(', ')}.</div>` : ''}`;
}

/** Rename or remove carriers. Deliberately light — a carrier is just a name. */
async function manageCarriers() {
  const carriers = await api('/carriers');
  view().insertAdjacentHTML('afterbegin', `<div class="card" style="padding:16px;margin-bottom:12px;border:2px solid var(--info)" id="cf">
    <div class="hd" style="padding:0 0 10px"><h2>Carriers</h2>
      <button class="btn sm" onclick="$('#cf').remove()">Close</button></div>
    <div class="help">The companies your accounts are with. Shared with the circuits inventory, so a
      carrier named here is the same one a circuit can terminate on.</div>
    ${carriers.map(c => `<div class="row">
      <i class="ti ti-building-broadcast-tower sec-muted"></i>
      <input id="cn-${c.id}" value="${esc(c.name)}" style="flex:1" />
      <span class="small sec-muted">${c.account_count} account${c.account_count === 1 ? '' : 's'}</span>
      <button class="btn sm" onclick="saveCarrier(${c.id})"><i class="ti ti-check"></i> Save</button>
      <a class="btn sm" href="#/vendor/${c.id}"><i class="ti ti-building-store"></i> Vendor page</a>
      <button class="btn sm" onclick="delCarrier(${c.id}, ${esc(JSON.stringify(c.name))})"><i class="ti ti-archive"></i> Deactivate</button>
    </div>`).join('')}
    <div class="row">
      <i class="ti ti-plus sec-muted"></i>
      <input id="newCarrierField" placeholder="Add a carrier, e.g. T-Mobile" style="flex:1"
             onkeydown="if(event.key==='Enter')addCarrier()" />
      <button class="btn sm primary" onclick="addCarrier()"><i class="ti ti-plus"></i> Add</button>
    </div></div>`);
}
async function addCarrier() {
  const name = $('#newCarrierField').value.trim();
  if (!name) { toast('Enter a carrier name'); return; }
  try { await api('/carriers', { method: 'POST', body: JSON.stringify({ name }) }); toast('Added'); $('#cf').remove(); renderCustomers().then(manageCarriers); }
  catch (e) { toast(e.message); }
}
async function saveCarrier(id) {
  try { await api('/carriers/' + id, { method: 'PUT', body: JSON.stringify({ name: $('#cn-' + id).value.trim() }) }); toast('Saved'); }
  catch (e) { toast(e.message); }
}
async function delCarrier(id, name) {
  if (!confirm(`Deactivate carrier "${name}"?\n\nIt stops being offered for new accounts. Accounts, hardware and circuits on it keep it, and it can be reactivated from Vendors.`)) return;
  try { await api('/carriers/' + id, { method: 'DELETE' }); toast('Deactivated'); $('#cf').remove(); renderCustomers().then(manageCarriers); }
  catch (e) { toast(e.message); }
}

async function renderCustomer(id) {
  const a = await api('/accounts/' + id);
  const pnl = isPriv() ? await api('/accounts/' + id + '/pnl').catch(() => null) : null;
  const contacts = a.contacts.map(c => `<div class="kv"><div><div>${esc(c.name)}</div><div class="small sec-muted">${esc(c.role || '')}${c.is_primary ? ' · Primary' : ''}${c.is_billing ? ' · Billing' : ''}</div></div>
    <div style="text-align:right" class="small">${c.phone ? `<a class="iplink" href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}${c.email ? `<div><a class="iplink" href="mailto:${esc(c.email)}">${esc(c.email)}</a></div>` : ''}</div></div>`).join('');
  const prev = a.previous_isps.map(p => `<div class="kv" style="display:block">
    <div style="display:flex;justify-content:space-between"><span>${esc(p.provider)}</span><span class="small muted">${esc(p.until_label || '')}</span></div>
    <div class="small sec-muted" style="margin-top:3px"><span class="muted">Why they left:</span> ${esc(p.reason || '')}</div></div>`).join('');
  const det = [];
  // Carrier first, and always shown — including when it's missing. The point of surfacing it here
  // is to catch the ones that were never set, so an empty value has to be visible rather than an
  // absent row.
  det.push(`<div class="kv"><span class="small sec-muted">Carrier</span>${a.carrier
    ? `<span><i class="ti ti-building-broadcast-tower" style="font-size:12px"></i> ${esc(a.carrier.name)}</span>`
    : `<span style="color:var(--warning)">Not set${isPriv() ? ` · <a class="iplink" href="#/account/${a.id}/edit">set it</a>` : ''}</span>`}</div>`);
  if (isPriv() && a.has_pin) det.push(`<div class="kv"><span class="small sec-muted">PIN <span class="badge noc">NOC</span></span><span class="mono" style="cursor:pointer;filter:blur(5px)" title="click to reveal" onclick="this.style.filter='none'">${esc(a.pin)}</span></div>`);
  if (a.email) det.push(`<div class="kv"><span class="small sec-muted">Email</span><a class="iplink" href="mailto:${esc(a.email)}">${esc(a.email)}</a></div>`);
  if (a.portal_url) det.push(`<div class="kv"><span class="small sec-muted">Portal</span><a class="iplink" href="${esc(a.portal_url)}" target="_blank" rel="noopener">Open portal <i class="ti ti-external-link" style="font-size:11px"></i></a></div>`);
  if (isPriv() && a.has_portal_password) det.push(`<div class="kv"><span class="small sec-muted">Account password <span class="badge noc">NOC</span></span><span class="mono" style="cursor:pointer;filter:blur(5px)" title="click to reveal" onclick="this.style.filter='none'">${esc(a.portal_password)}</span></div>`);
  if (isPriv() && a.has_security_questions) det.push(`<div class="kv" style="display:block"><div class="small sec-muted" style="margin-bottom:4px">Security Q&amp;A <span class="badge noc">NOC</span></div><div style="cursor:pointer;filter:blur(5px);white-space:pre-wrap" title="click to reveal" onclick="this.style.filter='none'">${esc(a.security_questions)}</div></div>`);
  if (a.billing_address) det.push(kv('Billing', esc(a.billing_address)));
  const detCard = det.length ? `<div class="card"><div class="hd"><h2>Account details</h2></div><div style="padding:0 14px 10px">${det.join('')}</div></div>` : '';
  const custs = a.customers.map(c => `<div class="row rowlink" onclick="location.hash='#/customer/${c.id}'">
    <div class="av">${initials(c.name)}</div>
    <div style="flex:1;min-width:0"><div>${esc(c.name)}</div><div class="small sec-muted">${c.site_count} site${c.site_count == 1 ? '' : 's'}</div></div>
    ${statusPill(c.status)}<i class="ti ti-chevron-right muted"></i></div>`).join('');
  const sites = a.sites.map(s => `<div class="row rowlink" onclick="location.hash='#/site/${s.id}'">
    <span class="dot" style="flex:none;background:${pillFor(s.needs_attention ? 'Standby' : 'Up')[1]}"></span>
    <div style="flex:1;min-width:0"><div>${esc(s.name)}</div><div class="small sec-muted">${esc(s.customer_name || '')}</div></div>
    <div class="stat">${statusPill(s.conn_status)}<span class="small mono">${s.device_online}/${s.device_total} online</span></div>
    <i class="ti ti-chevron-right muted"></i></div>`).join('');
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/accounts'"><i class="ti ti-chevron-left"></i> Accounts</div>
    ${archivedBanner(a, 'account')}
    <div class="head"><div class="av" style="width:46px;height:46px;border-radius:8px;font-size:16px">${initials(a.name)}</div>
      <div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(a.name)}</h1>${statusPill(a.status)}</div>
      <div class="small mono sec-muted" style="margin-top:3px">${esc(a.account_number || '')}</div></div>
      ${isPriv() ? `<a class="btn" href="#/account/${a.id}/edit"><i class="ti ti-edit"></i> Edit</a>` : ''}${deactivateBtn('account', a)}</div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Customers</div><div class="v">${a.customers.length}</div></div>
      <div class="metric"><div class="l">Sites</div><div class="v">${a.sites.length}</div></div>
      <div class="metric"><div class="l">Devices</div><div class="v">${a.device_count}</div></div>
      <div class="metric"><div class="l">Needs attention</div><div class="v" style="color:var(--warning)">${a.needs_attention}</div></div>
    </div>
    ${detCard}
    ${pnlCard(pnl)}
    ${subacctCard(a)}
    ${contacts ? `<div class="card"><div class="hd"><h2>Contacts</h2></div><div style="padding:0 14px 10px">${contacts}</div></div>` : ''}
    ${prev ? `<div class="card"><div class="hd"><h2><i class="ti ti-history-toggle"></i> Previous ISP</h2></div><div style="padding:0 14px 10px">${prev}</div></div>` : ''}
    <div class="card"><div class="hd"><h2>Customers · ${a.customers.length}</h2>${isPriv() ? `<a class="btn sm" href="#/customer/new?account=${a.id}"><i class="ti ti-plus"></i> Add customer</a>` : ''}</div>${custs || '<div class="row muted">No customers yet</div>'}</div>
    ${a.sites.length ? `<div class="card"><div class="hd"><h2>All sites · ${a.sites.length}</h2></div>${sites}</div>` : ''}`;
}
const money0 = n => '$' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SUBACCT_STATUS = ['active', 'suspended', 'closed'];
function subacctCard(a) {
  const subs = a.subaccounts || [];
  const total = subs.reduce((s, x) => s + (Number(x.monthly_cost) || 0), 0);
  const rows = subs.map(s => `<div class="row" id="sarow-${s.id}">
    <i class="ti ti-file-invoice sec-muted"></i>
    <div style="flex:1;min-width:0"><div><b>${esc(s.name)}</b>${s.monthly_cost != null ? ' · ' + money0(s.monthly_cost) + '/mo' : ''}</div>
      <div class="small sec-muted">${esc(s.status || 'active')}${isPriv() && s.has_pin ? ' · PIN <span class="mono" style="cursor:pointer;filter:blur(4px)" title="click to reveal" onclick="this.style.filter=\'none\'">' + esc(s.pin || '') + '</span>' : ''}${s.notes ? ' · ' + esc(s.notes) : ''}</div></div>
    ${isPriv() ? `<button class="btn sm" onclick="editSubacct(${a.id},${s.id})"><i class="ti ti-edit"></i> Edit</button><button class="btn sm" onclick="delSubacct(${a.id},${s.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}</div>`).join('');
  return `<div class="card"><div class="hd"><h2><i class="ti ti-list-tree"></i> Sub-accounts · ${subs.length}${total ? ' · ' + money0(total) + '/mo' : ''}</h2>${isPriv() ? `<button class="btn sm" onclick="addSubacct(${a.id})"><i class="ti ti-plus"></i> Add sub-account</button>` : ''}</div>
    <div id="salist">${rows || '<div class="row muted">No sub-accounts yet</div>'}</div>
    <div id="saform"></div></div>`;
}
function subacctFormHtml(accountId, s) {
  s = s || {};
  return `<div class="box" id="saf" style="margin:10px 14px">
    <div class="grid2">${field('Sub-account number / name', 'name', s.name || '', { mono: true, ph: 'e.g. Sub 001' })}${field('Monthly cost', 'monthly_cost', s.monthly_cost != null ? s.monthly_cost : '', { ph: 'e.g. 89.99' })}</div>
    <div class="grid2">${field('Status', 'status', s.status || 'active', { type: 'select', options: SUBACCT_STATUS })}${field('PIN', 'pin', '', { mono: true, ph: s.has_pin ? 'unchanged' : 'optional · NOC/Admin' })}</div>
    ${field('Notes', 'notes', s.notes || '', { ph: 'optional' })}
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn sm" onclick="renderCustomer(${accountId})">Cancel</button>
    <button class="btn sm primary" onclick="saveSubacct(${accountId},${s.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
}
function addSubacct(accountId) { $('#saform').innerHTML = subacctFormHtml(accountId, null); $('#saform').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
async function editSubacct(accountId, sid) {
  const a = await api('/accounts/' + accountId); const s = (a.subaccounts || []).find(x => x.id === sid);
  $('#saform').innerHTML = subacctFormHtml(accountId, s || {});
  $('#saform').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function saveSubacct(accountId, sid) {
  const d = collect('#saf'); if (!d.name) { toast('Enter a sub-account number/name'); return; }
  if (!d.pin) delete d.pin; // blank = keep existing on edit
  try {
    if (sid) await api('/accounts/' + accountId + '/subaccounts/' + sid, { method: 'PUT', body: JSON.stringify(d) });
    else await api('/accounts/' + accountId + '/subaccounts', { method: 'POST', body: JSON.stringify(d) });
    toast('Saved'); renderCustomer(accountId);
  } catch (e) { toast(e.message); }
}
async function delSubacct(accountId, sid) {
  if (!confirm('Delete this sub-account? Sites/devices pointing to it will be cleared.')) return;
  try { await api('/accounts/' + accountId + '/subaccounts/' + sid, { method: 'DELETE' }); toast('Deleted'); renderCustomer(accountId); }
  catch (e) { toast(e.message); }
}

// ---------- Customers (end clients; served by one or more accounts) ----------
async function renderCustomerList() {
  // The server hides deactivated customers unless asked (archQ), the same as every other list —
  // filtering here instead would mean the "show closed" count was always zero once the server
  // stopped sending them, which is exactly what happened when the two versions of this met.
  const list = await api('/customers' + archQ());
  const rows = list.map(c => `<div class="row rowlink" onclick="location.hash='#/customer/${c.id}'" style="${c.archived_at ? 'opacity:.65' : ''}">
    <div class="av">${initials(c.name)}</div>
    <div style="flex:1;min-width:0"><div>${esc(c.name)}${archTag(c)}</div><div class="small sec-muted">${esc(c.account_names || 'no account')}</div></div>
    <span class="small sec-muted">${c.site_count} site${c.site_count == 1 ? '' : 's'}</span>
    ${statusPill(c.status)}<i class="ti ti-chevron-right muted"></i></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Customers</h1>${isPriv() ? '<a class="btn" href="#/customer/new"><i class="ti ti-plus"></i> Add customer</a>' : ''}</div>
    <div class="small sec-muted" style="margin:-6px 0 10px">End clients. A customer can be served by one or more accounts. Deactivated customers stay on record.</div>
    ${archivedToggle('customers')}
    <div class="card">${rows || '<div class="row muted">No customers yet</div>'}</div>`;
}
async function renderCust(id) {
  const c = await api('/customers/' + id);
  let bill = null;
  if (isPriv()) { try { bill = await api('/customers/' + id + '/billing'); } catch {} }
  const sites = c.sites.map(s => `<div class="row rowlink" onclick="location.hash='#/site/${s.id}'">
    <span class="dot" style="flex:none;background:${pillFor(s.needs_attention ? 'Standby' : 'Up')[1]}"></span>
    <div style="flex:1;min-width:0"><div>${esc(s.name)}</div><div class="small mono sec-muted">mgmt ${esc(s.current_mgmt_ip || '—')} · pub ${esc(s.current_public_ip || '—')}</div></div>
    <div class="stat">${statusPill(s.conn_status)}<span class="small mono">${s.device_online}/${s.device_total} online</span></div>
    <i class="ti ti-chevron-right muted"></i></div>`).join('');
  const acctLinks = (c.accounts || []).map(a => `<a class="tag" href="#/account/${a.id}" style="margin:0 4px 0 0">${esc(a.name)}${a.subaccount_name ? ' · ' + esc(a.subaccount_name) : ''}</a>`).join('') || '<span class="muted small">no accounts</span>';
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/accounts'"><i class="ti ti-chevron-left"></i> Accounts</div>
    ${archivedBanner(c, 'customer')}
    <div class="head"><div class="av" style="width:46px;height:46px;border-radius:8px;font-size:16px">${initials(c.name)}</div>
      <div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(c.name)}</h1>${statusPill(c.status)}</div>
      <div class="small sec-muted" style="margin-top:5px">Served by: ${acctLinks}</div></div>
      ${isPriv() ? `<a class="btn primary" href="#/customer/${c.id}/messages"><i class="ti ti-messages"></i> Messages</a><a class="btn" href="#/customer/${c.id}/edit"><i class="ti ti-edit"></i> Edit</a>` : ''}${deactivateBtn('customer', c)}</div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Sites</div><div class="v">${c.sites.length}</div></div>
      <div class="metric"><div class="l">Devices</div><div class="v">${c.device_count}</div></div>
      <div class="metric"><div class="l">Needs attention</div><div class="v" style="color:var(--warning)">${c.needs_attention}</div></div>
    </div>
    ${serviceCard(c)}
    <div id="suspCard"></div>
    ${c.notes ? `<div class="card" style="padding:12px 14px"><div class="small sec-muted">${esc(c.notes)}</div></div>` : ''}
    ${bill && bill.any ? `<div class="card"><div class="hd"><h2><i class="ti ti-file-invoice"></i> Billing</h2>
      <div style="display:flex;align-items:center;gap:10px">${bill.outstanding > 0 ? `<span class="mono" style="color:var(--warning)">${fmtMoney(bill.outstanding)} outstanding</span>` : '<span class="pill s-up">Settled</span>'}<a class="btn sm" href="#/billing">All billing</a></div></div>
      ${bill.invoices.map(i => `<div class="row"><i class="ti ti-file-invoice sec-muted"></i>
        <div style="flex:1;min-width:0"><div><b>${esc(i.number)}</b></div><div class="small sec-muted">${esc(i.date)}${i.due_date ? ' · due ' + esc(i.due_date) : ''}</div></div>
        <span class="mono">${fmtMoney(i.total)}</span>${invPill(i)}</div>`).join('')}</div>` : ''}
    <div class="card"><div class="hd"><h2>Sites · ${c.sites.length}</h2><div style="display:flex;gap:8px">
      ${isPriv() ? `<button class="btn sm" onclick="attachSiteUI(${c.id})" title="Move an existing site to this customer"><i class="ti ti-link"></i> Attach existing site</button>` : ''}
      <a class="btn sm" href="#/site/new?customer=${c.id}"><i class="ti ti-plus"></i> Add site</a></div></div>
      <div id="attachsite"></div>${sites || '<div class="row muted">No sites yet — attach an existing site or add a new one</div>'}</div>
    <div id="docsFor-customer-${c.id}"></div>`;
  if (isPriv()) loadDocumentsFor('customer', c.id);
  if (isPriv()) loadSuspensionCard(c.id);
}

// ---------- Suspension for nonpayment ----------
// Server: lib/suspension.js (policy), lib/suspendrouter.js (router rules), domains/suspension.js.
function standingText(st) {
  if (!st.balance) return 'Nothing owed';
  const bits = [`${fmtMoney(st.balance)} owed`];
  if (st.late) bits.push(`${st.daysLate} day${st.daysLate === 1 ? '' : 's'} past due`);
  if (st.exempt) bits.push('exempt from auto-suspension');
  else if (st.held) bits.push(`held on until ${st.holdUntil}`);
  else if (st.protectedBy) bits.push(st.protectedBy === 'extension' ? 'on an extension' : 'on a payment plan');
  if (st.suspendOn && !st.exempt && !st.held) bits.push((st.due ? 'due for suspension since ' : 'suspends on ') + st.suspendOn);
  return bits.join(' · ');
}
const ENF_LOOK = { applied: ['s-up', 'done'], pending: ['s-warn', 'retrying'], error: ['s-down', 'failed'], skipped: ['s-off', 'skipped'] };
async function loadSuspensionCard(id) {
  const box = $('#suspCard'); if (!box) return;
  let s; try { s = await api('/customers/' + id + '/suspension'); } catch { box.innerHTML = ''; return; }
  window._susp = s;
  const st = s.standing;
  if (!st.balance && !s.suspended_at && !s.arrangement && !s.exempt && !s.log.length) { box.innerHTML = ''; return; }
  const routers = s.routers.map(r => { const e = r.enforcement; const [c, l] = e ? (ENF_LOOK[e.state] || ENF_LOOK.pending) : ['s-off', 'untouched'];
    return `<div class="row small"><i class="ti ti-router sec-muted"></i><span style="flex:1"><a class="iplink" href="#/device/${r.id}">${esc(r.name)}</a> · ${esc(r.site)} · ${esc(r.platform)}${r.shared ? ' · <b>shared</b>' : ''}${e && e.detail ? `<br><span class="sec-muted">${esc(e.detail)}</span>` : ''}</span>${e ? `<span class="pill ${c}">${e.want === 'suspended' ? 'suspend' : 'restore'}: ${l}</span>` : ''}</div>`; }).join('');
  const arr = s.arrangement;
  const arrHtml = !arr ? '' : arr.kind === 'extension'
    ? `<div class="row small"><i class="ti ti-calendar-plus sec-muted"></i><span style="flex:1">Extension until <b>${esc(arr.extend_until)}</b>${arr.notes ? ' — ' + esc(arr.notes) : ''}</span><button class="btn sm" onclick="cancelArrangement(${arr.id},${id})">Cancel</button></div>`
    : `<div class="row small"><i class="ti ti-calendar-dollar sec-muted"></i><span style="flex:1">Payment plan · ${fmtMoney(arr.paid_since)} paid of ${fmtMoney(arr.balance_at_start)}${arr.notes ? ' — ' + esc(arr.notes) : ''}</span><button class="btn sm" onclick="cancelArrangement(${arr.id},${id})">Cancel</button></div>
       ${arr.progress.map(i => `<div class="row small" style="padding-left:40px"><span style="flex:1">${esc(i.due_date)} · ${fmtMoney(i.amount)}</span>${i.paid ? '<span class="pill s-up">paid</span>' : i.due_date < new Date().toISOString().slice(0, 10) ? '<span class="pill s-down">late</span>' : '<span class="pill s-off">upcoming</span>'}</div>`).join('')}`;
  box.innerHTML = `<div class="card"><div class="hd"><h2><i class="ti ti-plug-connected-x"></i> Service standing</h2>
      ${s.suspended_at ? '<span class="pill s-down"><span class="dot" style="background:var(--danger)"></span>Suspended</span>' : st.due ? '<span class="pill s-down">Due for suspension</span>' : st.warn ? '<span class="pill s-warn">Warning sent</span>' : ''}
      <span style="flex:1"></span>
      ${s.suspended_at ? `<button class="btn sm primary" onclick="restoreCustomer(${id})"><i class="ti ti-plug-connected"></i> Restore</button>` : `<button class="btn sm" onclick="suspendCustomer(${id})"><i class="ti ti-plug-connected-x"></i> Suspend</button>`}
      ${st.balance ? `<button class="btn sm" onclick="arrangementForm(${id})"><i class="ti ti-calendar-dollar"></i> Payment arrangement</button>` : ''}</div>
    <div style="padding:0 14px 8px"><div>${esc(standingText(st))}</div>
      ${s.suspended_at ? `<div class="small sec-muted">Suspended ${esc(s.suspended_at)} by ${esc(s.suspended_by === 'auto' ? 'the automatic policy' : s.suspended_by)}${s.suspended_reason ? ' — ' + esc(s.suspended_reason) : ''}${s.suspended_by === 'auto' ? ' · restores automatically when paid' : ' · a person must restore it'}</div>` : ''}
      ${s.landing_url ? `<div class="small sec-muted">Their payment page: <a class="iplink" href="${esc(s.landing_url)}" target="_blank">${esc(s.landing_url)}</a></div>` : '<div class="small" style="color:var(--warning)">Set the public URL in Settings so suspended customers can reach their payment page.</div>'}
      <label class="small" style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" ${s.exempt ? 'checked' : ''} onchange="setExempt(${id}, this.checked)"> Never suspend automatically${s.exempt_reason ? ' — ' + esc(s.exempt_reason) : ''}</label></div>
    <div id="arrForm"></div>
    ${arrHtml}
    ${routers ? `<div class="small sec-muted" style="padding:8px 14px 2px">Routers</div>${routers}${s.routers.some(r => r.enforcement && r.enforcement.state === 'pending') ? `<div style="padding:6px 14px"><button class="btn sm" onclick="retrySuspension(${id})"><i class="ti ti-refresh"></i> Retry routers now</button></div>` : ''}`
      : '<div class="help" style="padding:4px 14px 10px">No platform-managed router at this customer\'s sites — a suspension is recorded but nothing on the network changes.</div>'}
    ${s.log.length ? `<div class="small sec-muted" style="padding:8px 14px 2px">History</div>${s.log.slice(0, 8).map(l => `<div class="row small"><span style="flex:1"><b>${esc(l.action)}</b>${l.reason ? ' — ' + esc(l.reason) : ''}</span><span class="sec-muted">${esc(l.actor || '')} · ${esc(String(l.created_at).slice(0, 16))}</span></div>`).join('')}` : ''}
  </div>`;
}
async function suspendCustomer(id) {
  const reason = prompt('Reason for suspending (the customer is told their service is paused and given their payment link):', 'Nonpayment');
  if (reason === null) return;
  try { await api(`/customers/${id}/service/suspend`, { method: 'POST', body: JSON.stringify({ reason }) }); toast('Suspended'); loadSuspensionCard(id); } catch (e) { toast(e.message); }
}
async function restoreCustomer(id) {
  const s = window._susp || {};
  let hold = null;
  if (s.standing && s.standing.balance > 0 && !s.standing.protectedBy && !s.exempt) {
    // Without a hold (or an arrangement) the next hourly pass would suspend them again.
    const d = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    hold = prompt('They still owe money. Keep them on until what date? (After it, the normal policy applies again.)', d);
    if (hold === null) return;
  }
  const reason = prompt('Reason for restoring:', hold ? 'Promised to pay' : 'Paid') ;
  if (reason === null) return;
  try { await api(`/customers/${id}/service/restore`, { method: 'POST', body: JSON.stringify({ reason, hold_until: hold || undefined }) }); toast('Restored'); loadSuspensionCard(id); } catch (e) { toast(e.message); }
}
async function setExempt(id, on) {
  let exempt_reason = '';
  if (on) { exempt_reason = prompt('Why is this customer exempt? (e.g. hospital, school, partner)', '') ; if (exempt_reason === null) { loadSuspensionCard(id); return; } }
  try { await api(`/customers/${id}/suspension`, { method: 'PUT', body: JSON.stringify({ exempt: on, exempt_reason }) }); toast(on ? 'Exempt from auto-suspension' : 'Normal policy applies'); loadSuspensionCard(id); } catch (e) { toast(e.message); }
}
async function retrySuspension(id) {
  try { await api(`/customers/${id}/suspension/retry`, { method: 'POST', body: '{}' }); toast('Tried the routers again'); loadSuspensionCard(id); } catch (e) { toast(e.message); }
}
async function cancelArrangement(aid, cid) {
  if (!confirm('Cancel this payment arrangement? The normal suspension policy applies again.')) return;
  try { await api(`/arrangements/${aid}/cancel`, { method: 'POST', body: '{}' }); toast('Arrangement cancelled'); loadSuspensionCard(cid); } catch (e) { toast(e.message); }
}
function arrangementForm(id) {
  const box = $('#arrForm'); if (!box) return;
  const s = window._susp || {}; const bal = s.standing ? s.standing.balance : 0;
  const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  box.innerHTML = `<div class="box" style="margin:6px 14px 10px">
    <div class="small" style="margin-bottom:8px">Covers the <b>${fmtMoney(bal)}</b> owed now (${(s.open_invoices || []).map(i => esc(i.number)).join(', ')}). New bills that come due while it runs are judged separately.</div>
    <div class="seg" style="margin-bottom:10px"><button class="segbtn on" id="arrK-ext" onclick="arrKind('ext')">Extra time</button><button class="segbtn" id="arrK-inst" onclick="arrKind('inst')">Split into payments</button></div>
    <div id="arrExt"><label class="small">They have until <input type="date" id="arrUntil" value="${in7}"></label></div>
    <div id="arrInst" style="display:none"><label class="small">Split into <input type="number" id="arrCount" min="2" max="24" value="3" style="width:60px"> payments,</label>
      <label class="small">first one due <input type="date" id="arrFirst" value="${in7}"></label>, <label class="small">then every <input type="number" id="arrEvery" min="7" max="31" value="30" style="width:60px"> days</label>
      <div class="help" id="arrPreview"></div></div>
    <div style="margin-top:8px"><input id="arrNotes" placeholder="Notes (optional) — what was agreed, with whom" style="width:100%"></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn sm" onclick="$('#arrForm').innerHTML=''">Cancel</button><button class="btn sm primary" onclick="saveArrangement(${id})"><i class="ti ti-check"></i> Save arrangement</button></div></div>`;
  window._arrKind = 'ext';
  ['arrCount', 'arrFirst', 'arrEvery'].forEach(k => $('#' + k).addEventListener('input', arrPreview));
  arrPreview();
}
function arrKind(k) {
  window._arrKind = k;
  $('#arrK-ext').classList.toggle('on', k === 'ext'); $('#arrK-inst').classList.toggle('on', k === 'inst');
  $('#arrExt').style.display = k === 'ext' ? '' : 'none'; $('#arrInst').style.display = k === 'inst' ? '' : 'none';
}
function arrPreview() {
  const s = window._susp || {}; const bal = s.standing ? s.standing.balance : 0;
  const n = Math.max(1, Math.min(24, Number($('#arrCount').value) || 1)), every = Number($('#arrEvery').value) || 30, first = $('#arrFirst').value;
  if (!first) return;
  const cents = Math.round(bal * 100), each = Math.floor(cents / n);
  const rows = Array.from({ length: n }, (_, i) => { const d = new Date(Date.parse(first + 'T00:00:00Z') + i * every * 86400000).toISOString().slice(0, 10); return `${d}: ${fmtMoney((i === n - 1 ? cents - each * (n - 1) : each) / 100)}`; });
  $('#arrPreview').textContent = rows.join(' · ');
}
async function saveArrangement(id) {
  const body = window._arrKind === 'ext'
    ? { kind: 'extension', extend_until: $('#arrUntil').value, notes: $('#arrNotes').value }
    : { kind: 'installments', count: Number($('#arrCount').value), first_due: $('#arrFirst').value, every_days: Number($('#arrEvery').value), notes: $('#arrNotes').value };
  try { const r = await api(`/customers/${id}/arrangements`, { method: 'POST', body: JSON.stringify(body) }); toast(r.action === 'restore' ? 'Arrangement saved — service restored' : 'Arrangement saved'); loadSuspensionCard(id); }
  catch (e) { toast(e.message); }
}

// ---- the Suspensions report ----
async function renderSuspensions() {
  const [r, set] = await Promise.all([api('/suspension/report'), api('/suspension/settings')]);
  const custRow = (c, extra = '') => `<div class="row"><i class="ti ti-user sec-muted"></i>
    <div style="flex:1;min-width:0"><div><a class="iplink" href="#/customer/${c.id}"><b>${esc(c.name)}</b></a></div><div class="small sec-muted">${esc(standingText(c.standing))}</div>${extra}</div></div>`;
  const suspended = r.suspended.map(c => custRow(c, `<div class="small sec-muted">Suspended ${esc(String(c.suspended_at).slice(0, 16))} by ${esc(c.suspended_by === 'auto' ? 'policy' : c.suspended_by)}${c.suspended_reason ? ' — ' + esc(c.suspended_reason) : ''}
    ${c.routers.map(d => { const [cl, l] = ENF_LOOK[d.state] || ENF_LOOK.pending; return ` · ${esc(d.device_name || 'router')} <span class="pill ${cl}" style="padding:0 6px">${l}</span>`; }).join('')}</div>`)).join('');
  const due = r.due.map(c => custRow(c)).join('');
  const over = r.overrides.map(c => custRow(c)).join('');
  const arrs = r.arrangements.map(a => `<div class="row small"><i class="ti ti-calendar-dollar sec-muted"></i><span style="flex:1"><a class="iplink" href="#/customer/${a.customer_id}">${esc(a.customer_name)}</a> ·
    ${a.kind === 'extension' ? 'extension until ' + esc(a.extend_until) : a.installments.length + ' payments of ' + a.installments.map(i => fmtMoney(i.amount)).join(' / ')} · ${fmtMoney(a.balance_at_start)}${a.notes ? ' — ' + esc(a.notes) : ''}</span>
    <span class="pill ${a.status === 'active' ? 's-up' : a.status === 'broken' ? 's-down' : 's-off'}">${esc(a.status)}</span></div>`).join('');
  const hist = r.history.map(l => `<div class="row small"><span style="flex:1"><a class="iplink" href="#/customer/${l.customer_id}">${esc(l.customer_name || 'customer')}</a> · <b>${esc(l.action)}</b>${l.reason ? ' — ' + esc(l.reason) : ''}</span><span class="sec-muted">${esc(l.actor || '')} · ${esc(String(l.created_at).slice(0, 16))}</span></div>`).join('');
  view().innerHTML = `<div class="head"><div class="t"><h1>Suspensions</h1><div class="small sec-muted" style="margin-top:3px">Late payment, suspended service, payment arrangements and overrides</div></div>
      <button class="btn" onclick="runSuspensionPass()" title="Check every customer now instead of waiting for the hourly pass"><i class="ti ti-player-play"></i> Run now</button></div>
    <div class="box" style="margin-top:12px">${r.auto ? `<i class="ti ti-robot"></i> Automatic: customers are warned ${r.policy.warnDays} days before and suspended ${r.policy.graceDays} days after their oldest unpaid invoice was due, and restored the moment they pay.` : '<i class="ti ti-hand-stop"></i> Automatic suspension is <b>off</b> — only people suspend customers. Check the Late list below first (an old imported invoice can look late), then switch it on under Policy.'}</div>
    ${r.stuck.length ? `<div class="card"><div class="hd"><h2>Needs attention</h2></div>${r.stuck.map(d => `<div class="row small"><a href="#/customer/${d.customer_id}">${esc(d.customer_name)}</a> · ${esc(d.device_name)} · ${d.kind === 'restore' ? 'Restoration failed; still retrying' : 'Suspension not applied; retries stopped'} · ${esc(d.detail)}</div>`).join('')}</div>` : ''}
    <div class="card"><div class="hd"><h2><i class="ti ti-plug-connected-x"></i> Suspended now · ${r.suspended.length}</h2></div>${suspended || '<div class="row muted">Nobody is suspended.</div>'}</div>
    <div class="card"><div class="hd"><h2><i class="ti ti-clock-exclamation"></i> Late · ${r.due.length}</h2></div>${due || '<div class="row muted">Nobody is late.</div>'}</div>
    <div class="card"><div class="hd"><h2><i class="ti ti-calendar-dollar"></i> Payment arrangements</h2></div>${arrs || '<div class="row muted">None — set one up from a customer\'s page.</div>'}</div>
    <div class="card"><div class="hd"><h2><i class="ti ti-shield-check"></i> Overrides</h2></div>${over || '<div class="row muted">No exemptions or holds.</div>'}</div>
    <div class="card"><div class="hd"><h2><i class="ti ti-adjustments"></i> Policy</h2></div><div style="padding:6px 14px 12px" id="spol">
      <label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="sp-auto" ${set.auto ? 'checked' : ''}> Suspend automatically</label>
      <div class="grid3" style="margin-top:8px">${field('Days late before suspension', 'graceDays', set.graceDays)}${field('Warn this many days before', 'warnDays', set.warnDays)}${field('Payment-plan grace (days)', 'arrangementGraceDays', set.arrangementGraceDays)}</div>
      ${field('Walled garden — sites a suspended customer can still reach (payment processor). One per line; blank = the Stripe defaults.', 'garden', set.garden_setting || '', { type: 'textarea', ph: set.garden.join('\n') })}
      ${field('Captive redirect IP (only if routers cannot find this server on their management network)', 'captive_redirect_ip', set.captive_redirect_ip || '', { mono: true, ph: 'auto' })}
      <div class="help">Suspended routers send web traffic to port ${set.captive_port} on this server over the management network; the customer lands on ${esc(set.public_base_url || '(set the public URL in Settings)')}/suspended/…</div>
      <button class="btn sm primary" onclick="saveSuspPolicy()"><i class="ti ti-check"></i> Save policy</button></div></div>
    <div class="card"><div class="hd"><h2><i class="ti ti-history"></i> History</h2></div>${hist || '<div class="row muted">Nothing yet.</div>'}</div>`;
}
async function runSuspensionPass() {
  toast('Checking every customer…');
  try { await api('/suspension/run', { method: 'POST', body: '{}' }); toast('Done'); renderSuspensions(); } catch (e) { toast(e.message); }
}
async function saveSuspPolicy() {
  const d = collect('#spol');
  const body = { auto: $('#sp-auto').checked, graceDays: Number(d.graceDays), warnDays: Number(d.warnDays), arrangementGraceDays: Number(d.arrangementGraceDays), garden: d.garden, captive_redirect_ip: d.captive_redirect_ip };
  try { await api('/suspension/settings', { method: 'PUT', body: JSON.stringify(body) }); toast('Policy saved'); renderSuspensions(); } catch (e) { toast(e.message); }
}

/**
 * Signed documents on the record they belong to.
 *
 * Filed here rather than only on a Documents page because this is where someone looks when a
 * customer disputes a term — from the customer, not from a list of every document the company has
 * ever sent. Rendered after the page so a slow query never delays the record itself.
 */
async function loadDocumentsFor(parentType, parentId) {
  const el = document.getElementById(`docsFor-${parentType}-${parentId}`);
  if (!el) return;
  let docs = [];
  try { docs = await api(`/documents?parent_type=${parentType}&parent_id=${parentId}`); }
  catch { return; }                      // a missing documents feature must not break the record page
  if (!docs.length) {
    el.innerHTML = `<div class="card"><div class="hd"><h2><i class="ti ti-file-certificate"></i> Documents</h2>
      <button class="btn sm" onclick="newDocumentFor('${parentType}', ${parentId})"><i class="ti ti-plus"></i> New document</button></div>
      <div class="row muted">Nothing on file.</div></div>`;
    return;
  }
  el.innerHTML = `<div class="card"><div class="hd"><h2><i class="ti ti-file-certificate"></i> Documents · ${docs.length}</h2>
      <button class="btn sm" onclick="newDocumentFor('${parentType}', ${parentId})"><i class="ti ti-plus"></i> New document</button></div>
    ${docs.map(d => `<div class="row rowlink" onclick="location.hash='#/documents/${d.id}'">
      <div style="flex:1;min-width:0"><div>${esc(d.title)} ${docBadge(d.status)}</div>
        <div class="small sec-muted">${esc((d.completed_at || d.sent_at || d.created_at || '').slice(0, 16))}</div></div>
      ${d.status === 'signed' ? `<a class="btn sm" href="/api/documents/${d.id}/pdf?signed=1" target="_blank" rel="noopener"
         onclick="event.stopPropagation()"><i class="ti ti-download"></i> Signed PDF</a>` : ''}
    </div>`).join('')}</div>`;
}

function newDocumentFor(parentType, parentId) {
  newDocument({ parent_type: parentType, parent_id: parentId });
}
const COMM_CHANS = [
  { v: 'email', l: 'Email' },
  { v: 'sms', l: 'SMS / RCS' },
  { v: 'whatsapp', l: 'WhatsApp' },
  { v: 'imessage', l: 'iMessage' }
];
function commDest(c, ch) {
  if (ch === 'email') return c.billing_email || 'no billing email';
  if (ch === 'whatsapp') return c.whatsapp_number || c.sms_number || 'no WhatsApp number';
  return c.sms_number || c.whatsapp_number || 'no phone number';
}
function fromSelect(id, senders) {
  if (!senders || !senders.length) return '';
  const remembered = window._commFrom;
  const dflt = senders.find(s => s.address === remembered)
    || senders.find(s => s.preferred && s.purpose === 'customer')
    || senders.find(s => s.preferred)
    || senders[0];
  return `<label class="fl" style="margin:0">From</label><select id="${id}" style="width:auto;max-width:320px" onchange="window._commFrom=this.value">${
    senders.map(s => `<option value="${esc(s.address)}" ${s.address === dflt.address ? 'selected' : ''}>${esc(s.address)}${s.label ? ' · ' + esc(s.label) : ''}</option>`).join('')
  }</select>`;
}
async function renderCustComms(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const data = await api('/customers/' + id + '/messages');
  const c = data.customer;
  const dflt = COMM_CHANS.some(x => x.v === c.preferred_channel) ? c.preferred_channel : 'email';
  const msgs = (data.messages || []).map(m => {
    const failed = m.delivery_status === 'failed';
    return `<div class="card" style="margin-bottom:10px;padding:12px 14px;${m.direction === 'out' ? 'border-left:3px solid var(--accent)' : ''}">
      <div class="small sec-muted" style="margin-bottom:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><b>${m.direction === 'out' ? 'Staff' : 'Customer'}</b>${m.author ? '· ' + esc(m.author) : ''} · ${esc(m.created_at)} ${chanBadge(m.channel)}${m.from_addr ? ' · from ' + esc(m.from_addr) : ''}${m.ticket_id ? `<a class="small" href="#/tickets/${m.ticket_id}">${esc(m.ticket_number || 'ticket')}</a>` : ''}${failed ? '<span class="pill s-down" style="padding:1px 8px;font-size:11px">not delivered</span>' : ''}</div>
      ${m.subject ? `<div class="small" style="margin-bottom:4px">${esc(m.subject)}</div>` : ''}
      <div style="white-space:pre-wrap">${esc(m.body)}</div></div>`;
  }).join('');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/customer/${c.id}'"><i class="ti ti-chevron-left"></i> ${esc(c.name)}</div>
    <div class="head"><div class="t"><h1>Messages</h1>
      <div class="small sec-muted" style="margin-top:3px">${esc(c.name)} · one history. Switching the channel only changes how the next message is sent.</div></div></div>
    <div style="margin-top:14px">${msgs || '<div class="card muted" style="padding:14px">No messages yet. Send the first one below.</div>'}</div>
    <div class="box" style="margin-top:14px" id="commbox">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
        <label class="fl" style="margin:0">Send via</label>
        <select id="commchan" style="width:auto" onchange="commChanHint(${c.id})">${COMM_CHANS.map(x => `<option value="${x.v}" ${x.v === dflt ? 'selected' : ''}>${x.l}</option>`).join('')}</select>
        <span id="commfromwrap" style="display:flex;gap:8px;align-items:center">${fromSelect('commfrom', data.senders || [])}</span>
        <span class="small sec-muted" id="commhint"></span>
      </div>
      <input id="commsubj" placeholder="Email subject (optional)" style="margin-bottom:8px"/>
      <textarea id="commbody" rows="3" placeholder="Message to ${esc(c.name)}…"></textarea>
      <div style="display:flex;justify-content:flex-end;margin-top:8px"><button class="btn primary" onclick="sendCustComm(${c.id})"><i class="ti ti-send"></i> Send</button></div>
    </div>`;
  window._commCust = c;
  commChanHint();
}
function commChanHint() {
  const c = window._commCust; if (!c || !$('#commchan')) return;
  const ch = $('#commchan').value;
  const subj = $('#commsubj');
  if (subj) subj.style.display = ch === 'email' ? '' : 'none';
  const fromWrap = $('#commfromwrap');
  if (fromWrap) fromWrap.style.display = ch === 'email' ? 'flex' : 'none';
  const el = $('#commhint');
  if (el) el.textContent = 'To ' + commDest(c, ch);
}
async function sendCustComm(id) {
  const body = $('#commbody').value.trim();
  if (!body) { toast('Enter a message'); return; }
  const channel = $('#commchan').value;
  const subject = channel === 'email' && $('#commsubj') ? $('#commsubj').value.trim() : '';
  const from = channel === 'email' && $('#commfrom') ? $('#commfrom').value : '';
  if (from) window._commFrom = from;
  try {
    const r = await api('/customers/' + id + '/messages', { method: 'POST', body: JSON.stringify({ body, channel, subject, from }) });
    const via = r.transport === 'rcs' ? 'RCS' : ((COMM_CHANS.find(x => x.v === r.channel) || {}).l || r.channel);
    toast(r.delivered === false ? ('Saved, but delivery failed: ' + (r.error || '')) : ('Sent via ' + via + (r.from ? ' as ' + r.from : '')));
    renderCustComms(id);
  } catch (e) { toast(e.message); }
}
// Inline pickers: assign a site to a customer (from either end)
async function assignCustomerUI(siteId, currentId) {
  const custs = await api('/customers');
  if (!custs.length) { toast('No customers yet — create one first'); return; }
  $('#custassign').innerHTML = `<select id="custsel" style="width:auto;display:inline-block;padding:4px 8px">${custs.map(c => `<option value="${c.id}" ${c.id === currentId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <button class="btn sm" onclick="saveAssignCustomer(${siteId})"><i class="ti ti-check"></i> Save</button>
    <button class="btn sm" onclick="renderSite(${siteId})">Cancel</button>`;
}
async function saveAssignCustomer(siteId) {
  try {
    await api('/sites/' + siteId, { method: 'PUT', body: JSON.stringify({ customer_id: Number($('#custsel').value) }) });
    toast('Customer assigned'); renderSite(siteId);
  } catch (e) { toast(e.message); }
}
async function attachSiteUI(custId) {
  const sites = await api('/sites');
  const others = sites.filter(s => s.customer_id !== custId);
  if (!others.length) { toast('Every site already belongs to this customer'); return; }
  $('#attachsite').innerHTML = `<div class="row" style="gap:8px">
    <select id="attachsel" style="flex:1">${others.map(s => `<option value="${s.id}">${esc(s.name)}${s.customer_name ? ' — currently ' + esc(s.customer_name) : ' — no customer'}</option>`).join('')}</select>
    <button class="btn sm primary" onclick="saveAttachSite(${custId})"><i class="ti ti-check"></i> Attach</button>
    <button class="btn sm" onclick="this.closest('#attachsite').innerHTML=''">Cancel</button></div>`;
}
async function saveAttachSite(custId) {
  try {
    await api('/sites/' + $('#attachsel').value, { method: 'PUT', body: JSON.stringify({ customer_id: custId }) });
    toast('Site attached'); renderCust(custId);
  } catch (e) { toast(e.message); }
}
async function formCust(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let c = { name: '', status: 'Active', notes: '', accounts: [] };
  if (q.id) c = await api('/customers/' + q.id);
  window._custAcctSel = new Set((c.accounts || []).map(a => a.id));
  // Which sub-account of each account, keyed by account id.
  window._custAcctSub = {};
  for (const a of (c.accounts || [])) if (a.subaccount_id) window._custAcctSub[a.id] = a.subaccount_id;
  if (q.account) window._custAcctSel.add(Number(q.account));
  // Sub-accounts are fetched per account, once, the first time one is ticked.
  window._subCache = {};
  await refreshMeta();
  window._custAccts = META.accounts;
  view().innerHTML = `<div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit' : 'Add'} customer</h1>
    <div class="card" style="margin-top:14px;padding:16px;overflow:visible" id="f">
      ${field('Customer name', 'name', c.name, { ph: 'e.g. Unit 1072 / Acme West' })}
      <div class="fld"><label class="fl">Served by accounts</label>
        <input id="acctFilter" placeholder="Filter accounts…" oninput="renderCustAccts()" style="margin-bottom:6px"/>
        <div id="custAccts" style="max-height:200px;overflow:auto;border:.5px solid var(--border);border-radius:8px"></div>
        <div class="help">A customer can be served by more than one account. Pick all that apply.</div></div>
      ${field('Status', 'status', c.status, { type: 'select', options: ['Active', 'Prospect', 'Suspended', 'Closed'] })}
      ${field('Billing email (invoices + portal login)', 'billing_email', c.billing_email || '', { mono: true, ph: 'billing@customer.com' })}
      <div class="grid2">${field('SMS number', 'sms_number', c.sms_number || '', { mono: true, ph: '+15551234567' })}${field('WhatsApp number', 'whatsapp_number', c.whatsapp_number || '', { mono: true, ph: '+15551234567' })}</div>
      <div class="help">Used to send &amp; receive ticket messages by text. Include the country code (E.164).</div>
      ${field('Preferred channel (staff-started messages)', 'preferred_channel', c.preferred_channel || '', { type: 'select', options: [{ v: '', l: 'Auto (reply on their channel)' }, { v: 'email', l: 'Email' }, { v: 'sms', l: 'SMS' }, { v: 'whatsapp', l: 'WhatsApp' }, { v: 'imessage', l: 'iMessage' }] })}
      <div class="help">The Messages page remembers this as the default. Staff can switch email, SMS/RCS, WhatsApp, or iMessage on any send; the history stays one thread.</div>
      ${field('Notes', 'notes', c.notes, { type: 'textarea' })}
      ${q.id ? `<div class="fld" style="border-top:.5px solid var(--border);padding-top:12px;margin-top:6px">
        <label class="row" style="cursor:pointer;padding:0"><input type="checkbox" id="portalEnabled" ${c.portal_enabled ? 'checked' : ''} style="width:auto"/>
          <div style="flex:1"><div>Enable customer portal login</div><div class="small sec-muted">Customer signs in at <span class="mono">/portal</span> with their billing email — to view invoices, quotes &amp; account.</div></div></label>
        ${field('Set portal password', 'portal_password', '', { mono: true, ph: c.has_portal_password ? 'unchanged (or type to reset)' : 'optional — they can also use an email login link' })}
      </div>` : '<div class="help">Save the customer first, then edit it to enable portal login.</div>'}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveCust(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
  // Preload for the accounts already ticked, so their pickers render on first paint.
  Promise.all([...window._custAcctSel].map(async id => {
    try { window._subCache[id] = await api('/accounts/' + id + '/subaccounts'); } catch { window._subCache[id] = []; }
  })).then(renderCustAccts);
  renderCustAccts();
}
function renderCustAccts() {
  const box = $('#custAccts'); if (!box) return;
  const sel = window._custAcctSel, q = ($('#acctFilter').value || '').toLowerCase();
  const items = (window._custAccts || []).filter(a => !q || a.name.toLowerCase().includes(q));
  box.innerHTML = items.map(a => {
    const on = sel.has(a.id);
    const subs = window._subCache[a.id];
    // The sub-account picker only appears for a ticked account that actually has any — otherwise
    // it's a dead control on every row.
    const picker = on && subs && subs.length ? `<div style="padding:0 12px 10px 40px">
        <select onchange="setCustAcctSub(${a.id}, this.value)" style="max-width:280px">
          <option value="">— no specific sub-account —</option>
          ${subs.map(sb => `<option value="${sb.id}" ${String(window._custAcctSub[a.id]) === String(sb.id) ? 'selected' : ''}>${esc(sb.name)}${sb.status && sb.status !== 'active' ? ' (' + esc(sb.status) + ')' : ''}</option>`).join('')}
        </select></div>`
      : (on && subs && !subs.length ? '<div class="small sec-muted" style="padding:0 12px 10px 40px">No sub-accounts on this account.</div>' : '');
    return `<div><label class="row" style="cursor:pointer">
      <input type="checkbox" ${on ? 'checked' : ''} onchange="toggleCustAcct(${a.id},this.checked)" style="width:auto"/>
      <div style="flex:1;min-width:0">${esc(a.name)}</div></label>${picker}</div>`;
  }).join('') || '<div class="row muted">No matching accounts</div>';
}

async function toggleCustAcct(id, on) {
  if (on) {
    window._custAcctSel.add(id);
    if (!window._subCache[id]) {
      try { window._subCache[id] = await api('/accounts/' + id + '/subaccounts'); }
      catch { window._subCache[id] = []; }
    }
  } else {
    window._custAcctSel.delete(id);
    delete window._custAcctSub[id];     // don't keep a sub-account for an account no longer served
  }
  renderCustAccts();
}
function setCustAcctSub(acctId, subId) {
  if (subId) window._custAcctSub[acctId] = Number(subId);
  else delete window._custAcctSub[acctId];
}
async function saveCust(id) {
  const d = collect('#f');
  d.account_ids = Array.from(window._custAcctSel || []);
  d.account_subaccounts = window._custAcctSub || {};
  if (!d.account_ids.length) { toast('Pick at least one account'); return; }
  if (!d.name) { toast('Enter a customer name'); return; }
  if ($('#portalEnabled')) d.portal_enabled = $('#portalEnabled').checked;
  if (!d.portal_password) delete d.portal_password;
  try {
    if (id) { await api('/customers/' + id, { method: 'PUT', body: JSON.stringify(d) }); location.hash = '#/customer/' + id; }
    else { const r = await api('/customers', { method: 'POST', body: JSON.stringify(d) }); location.hash = '#/customer/' + r.id; }
    toast('Saved');
  } catch (e) { toast(e.message); }
}

// ---------- Inventory ----------
async function renderInventory() {
  const [devs, health] = await Promise.all([api('/devices' + archQ()), api('/health/status').catch(() => ({}))]);
  let pending = []; if (isPriv()) { try { pending = await api('/enrollments'); } catch {} }
  const pendCard = pending.length ? `<div class="card" style="margin-top:14px;border:1px solid var(--info)">
    <div class="hd"><h2><i class="ti ti-sparkles" style="color:var(--info)"></i> Pending enrollments · ${pending.length}</h2></div>
    ${pending.map(d => `<div class="row">
      <i class="ti ti-router sec-muted"></i>
      <div style="flex:1;min-width:0"><div>${esc(d.name)} ${d.manufacturer || d.model ? `· ${esc(d.manufacturer || '')} ${esc(d.model || '')}` : ''}</div>
        <div class="small mono sec-muted">SN ${esc(d.serial || '—')}${d.mac ? ' · ' + esc(d.mac) : ''} · enrolled ${esc(d.enrolled_at || '')}</div></div>
      <a class="btn sm" href="#/device/${d.id}/edit"><i class="ti ti-settings"></i> Set up</a>
      <button class="btn sm" onclick="clearEnroll(${d.id})" title="Remove from this pending list (device stays in inventory)"><i class="ti ti-check"></i> Mark set up</button></div>`).join('')}
    <div class="help" style="padding:8px 14px">Auto-enrolled from the provisioning bench. Assign each to a site/POP and set its details; assigning (or clicking ✓) clears it from this list.</div></div>` : '';
  const rows = devs.map(d => `<div class="row rowlink" onclick="location.hash='#/device/${d.id}'">
    <i class="ti ti-${iconFor(d.device_type)} sec-muted"></i>
    <div style="flex:1;min-width:0"><div>${esc(d.name)} · ${esc(d.manufacturer || '')} ${esc(d.model || '')} ${d.enroll_pending ? '<span class="tag" style="background:var(--info-bg);color:var(--info)">new</span>' : ''}${archTag(d)}</div>
      <div class="small sec-muted">${esc(d.management_mode === 'provider' ? 'Provider-managed' : 'Platform-managed')} · owned by ${esc(d.ownership)}</div></div>
    <span class="tag">${esc(d.status)}</span>${healthPill(health[d.id]) || statusPill(d.online ? 'Online' : 'Offline')}<i class="ti ti-chevron-right muted"></i></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Inventory</h1><a class="btn" href="#/device/new"><i class="ti ti-plus"></i> Add hardware</a></div>
    ${pendCard}
    <div style="margin-top:14px">${archivedToggle('hardware')}</div>
    <div class="card">${rows || '<div class="row muted">No devices</div>'}</div>`;
}
async function clearEnroll(id) {
  try { await api('/devices/' + id + '/enroll-clear', { method: 'POST' }); toast('Marked set up'); renderInventory(); } catch (e) { toast(e.message); }
}

// ---------- Device detail ----------
async function renderDevice(id) {
  const d = await api('/devices/' + id);
  const credFields = [];
  if (d.has_admin_password) credFields.push(['Admin password', 'admin_password', 'noc']);
  if (d.has_factory_password) credFields.push(['Factory password', 'factory_password', 'noc']);
  if (d.has_factory_wifi_password) credFields.push(['Factory WiFi password', 'factory_wifi_password', 'noc']);
  if (d.has_tech_username) credFields.push(['Tech username', 'tech_username', 'tech']);
  if (d.has_tech_password) credFields.push(['Tech password', 'tech_password', 'tech']);
  if (d.has_acct_pin) credFields.push(['Account PIN', 'acct_pin', 'noc']);
  if (d.has_acct_portal_username) credFields.push(['Portal username', 'acct_portal_username', 'noc']);
  if (d.has_acct_portal_password) credFields.push(['Portal password', 'acct_portal_password', 'noc']);
  if (d.has_acct_passphrase) credFields.push(['Security passphrase', 'acct_passphrase', 'noc']);
  const visibleCreds = credFields.filter(f => f[2] === 'tech' || isPriv());
  const credRows = visibleCreds.map(f => `<div class="kv"><span class="small sec-muted">${f[0]} ${f[2] === 'noc' ? '<span class="badge noc">NOC</span>' : '<span class="badge tech">Field/Support</span>'}</span>
    <span class="mono" id="cred-${f[1]}">••••••</span></div>`).join('');

  const info = [];
  info.push(['Status', d.status]);
  info.push(['Assigned to', d.assigned_label || '—']);
  info.push(['Management', d.management_mode === 'provider' ? 'Provider-managed (carrier provisions)' : 'Platform-managed']);
  // Shown for every device, not only the non-MikroTik ones. In a mixed fleet "which OS is this?" is
  // the first question behind half the others, and leaving it implicit for RouterOS would mean the
  // field only appears on the devices someone is already unsure about.
  if (d.management_mode !== 'provider') info.push(['Operating system', d.platform_label || 'MikroTik RouterOS']);
  if (d.mgmt_overlay) info.push(['Overlay', d.mgmt_overlay]);
  if (d.mgmt_address) info.push(['Mgmt IP', `<a class="iplink" href="https://${esc(d.mgmt_address)}" target="_blank">${esc(d.mgmt_address)}</a>`]);
  info.push(['Serial', d.serial || '—']);
  info.push(['MAC', d.mac || '—']);
  if (d.hfc_mac) info.push(['HFC MAC', d.hfc_mac]);
  info.push(['Ownership', d.ownership + (d.carrier_name ? ' · ' + d.carrier_name : (d.owner_org ? ' · ' + d.owner_org : ''))]);
  if (d.account_number) info.push(['Account #', d.account_number]);
  if (d.owner_subaccount_name) info.push(['Sub-account', d.owner_subaccount_name + (d.owner_subaccount_account ? ' · ' + d.owner_subaccount_account : '')]);
  else if (d.owner_sub_account) info.push(['Sub-account', d.owner_sub_account]);
  if (d.carrier_observation) {
    const o = JSON.parse(d.carrier_observation);
    info.push(['Polled SIM billing account', esc(o.account ? o.carrier+' · '+o.account+(o.cached ? ' (last verified '+(o.verifiedAt || 'previously')+'; Finance unavailable)' : '') : 'No verified match')],
              ['Polled service number', esc(o.phone)], ['Polled SIM/ICCID', esc(o.iccid)]);
  }
  if (d.cell_carrier || d.cell_phone || d.cell_imei || d.cell_sim || d.cell_imsi || d.modem_model) {
    info.push(['Cellular carrier', d.cell_carrier || '—']);
    info.push(['Service number', d.cell_phone || '—']);
    info.push(['IMEI', d.cell_imei || '—']);
    info.push(['SIM/ICCID', d.cell_sim || '—']);
    if (d.cell_imsi) info.push(['IMSI', d.cell_imsi]);
    if (d.modem_model) info.push(['Modem', d.modem_model]);
  }

  let ifaces = [];
  try { ifaces = d.interfaces_json ? JSON.parse(d.interfaces_json) : []; } catch {}
  let roles = {};
  try { roles = d.iface_roles_json ? JSON.parse(d.iface_roles_json) : {}; } catch {}
  // What this device's OS actually supports. Absent on older cached responses, so it falls back to
  // the full RouterOS set rather than hiding every card.
  const caps = d.caps || {};
  const capable = (c) => caps[c] !== false;

  const portsCard = (d.management_mode === 'provider' || !capable('interfaces')) ? '' : `
    <div class="card"><div class="hd"><h2><i class="ti ti-plug"></i> Ports / interfaces${ifaces.length ? ` · ${ifaces.length}` : ''} <span class="small muted" style="font-weight:400">· tap to graph</span></h2>${isPriv() ? `<button class="btn sm" onclick="pollDevice(${d.id})" title="Contact the router and refresh its live ports, IPs and version info"><i class="ti ti-refresh"></i> Poll now</button><button class="btn sm" onclick="probeDevice(${d.id})" title="Ask this device what it is and which management interfaces it exposes"><i class="ti ti-search"></i> Identify</button>` : ''}</div>
      <div id="probeOut"></div>
      ${ifaces.length ? ifaces.map((i, idx) => { const role = roles[i.name] || ''; return `
        <div class="row rowlink" onclick="togglePort(${idx})">
          <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${i.running ? 'var(--success)' : 'var(--text3)'};flex:none"></span>
          <div style="flex:1;min-width:0"><div><span class="mono">${esc(i.name)}</span> ${role ? `<span class="tag" style="background:var(--info-bg);color:var(--info)">${esc(role)}</span>` : ''} ${i.type ? `<span class="tag">${esc(i.type)}</span>` : ''}${i.speed ? ` <span class="tag" style="background:var(--info-bg);color:var(--info)">${esc(i.speed)}</span>` : ''}${i.disabled ? ' <span class="small muted">(disabled)</span>' : ''}</div>
            <div class="small mono sec-muted">${(i.ips && i.ips.length) ? esc(i.ips.join(', ')) : ''}${i.mac ? ((i.ips && i.ips.length) ? ' · ' : '') + esc(i.mac) : ''}</div></div>
          <i class="ti ti-chevron-down chev" id="cv${idx}"></i></div>
        <div id="pp${idx}" style="display:none;padding:8px 14px 14px;background:var(--surface2)">
          ${isPriv() ? `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><span class="small sec-muted">Role</span><select onchange="setIfaceRole(${idx},this.value)" style="width:auto">${['', 'WAN1', 'WAN2', 'LAN', 'MGMT'].map(o => `<option value="${o}" ${o === role ? 'selected' : ''}>${o || '—'}</option>`).join('')}</select></div>` : ''}
          <div class="seg" id="prng${idx}" style="max-width:260px;margin-bottom:8px">
            <button class="segbtn on" data-r="1h" onclick="setPortRange(${idx},'1h')">1h</button>
            <button class="segbtn" data-r="24h" onclick="setPortRange(${idx},'24h')">24h</button>
            <button class="segbtn" data-r="7d" onclick="setPortRange(${idx},'7d')">7d</button></div>
          <div style="position:relative;height:160px"><canvas id="pc${idx}"></canvas></div></div>`; }).join('')
        : `<div class="row muted">Not polled yet. Add an admin login and a management IP, then press Poll now.${d.platform && d.platform !== 'routeros' ? ` This device is set to ${esc(d.platform_label || d.platform)} — press Identify first if you are not sure that is right.` : ''}</div>`}
      ${d.last_polled ? `<div class="help" style="padding:8px 14px">Last polled ${esc(d.last_polled)} · traffic sampled every minute</div>` : ''}
    </div>`;

  const overlayCard = (d.management_mode === 'provider') ? '' : `
    <div class="card"><div class="hd"><h2><i class="ti ti-router"></i> Management overlay</h2><span class="tag">${esc(d.mgmt_overlay || 'none')}</span></div>
      <div style="padding:0 14px 14px">
        <div class="kv"><span class="small sec-muted">Overlay IP</span><span class="mono">${esc(d.mgmt_address || '—')}</span></div>
        <div class="kv"><span class="small sec-muted">ZeroTier node ID</span><span class="mono">${esc(d.zt_node_id || '—')}</span></div>
        ${isPriv() ? `<div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap">
          ${d.wg_provisioned
            ? `${capable('wireguardPush') ? `<button class="btn sm" onclick="wgPush(${d.id})" title="Configure WireGuard on the router itself over its API — no file to copy"><i class="ti ti-upload"></i> Push to router</button>` : ''}<button class="btn sm" onclick="showWg(${d.id})" title="Show/download this device's WireGuard config (contains its private key — logged)"><i class="ti ti-shield-lock"></i> WireGuard config</button><button class="btn sm" onclick="provisionWg(${d.id})" title="Keep or re-assign this device's WireGuard key and management IP"><i class="ti ti-refresh"></i> Re-provision</button>`
            : `<button class="btn sm" onclick="provisionWg(${d.id})" title="Generate a WireGuard key and assign a free management IP for this device"><i class="ti ti-shield-lock"></i> Provision on WireGuard</button>`}
          ${d.zt_node_id ? `<button class="btn sm" onclick="ztSyncDevice(${d.id})" title="Pull this device's assigned IP from ZeroTier Central"><i class="ti ti-refresh"></i> Sync ZeroTier</button>` : ''}
        </div><div id="wgout"></div>` : '<div class="help">Overlay provisioning is NOC/Admin only.</div>'}
      </div></div>`;

  const dhcpCard = (d.management_mode === 'provider' || !isPriv() || !capable('dhcpRead')) ? '' : `
    <div class="card"><a class="row rowlink" href="#/device/${d.id}/dhcp">
      <i class="ti ti-address-book sec-muted"></i>
      <div style="flex:1;min-width:0"><div>DHCP leases</div><div class="small sec-muted">View and manage live DHCP leases on this router</div></div>
      <i class="ti ti-chevron-right muted"></i></a></div>`;

  const maintCard = (d.management_mode === 'provider' || !isPriv() || !(capable('reboot') || capable('firmware') || capable('packages'))) ? '' : `
    <div class="card"><div class="hd"><h2><i class="ti ti-tool"></i> Maintenance</h2>
      ${capable('reboot') ? `<button class="btn sm" onclick="rebootDevice(${d.id}, ${esc(JSON.stringify(d.name))})"><i class="ti ti-power"></i> Reboot</button>` : ''}</div>
      <div id="maintBody"><div class="row muted small">${capable('firmware') ? '<button class="btn sm" onclick="loadMaintenance(' + d.id + ')"><i class="ti ti-cpu"></i> Show firmware' + (capable('packages') ? ' &amp; packages' : '') + '</button>' : ''}</div></div></div>`;
  const backupCard = (d.management_mode === 'provider' || !isPriv() || !capable('configBackup')) ? '' : `
    <div class="card"><a class="row rowlink" href="#/device/${d.id}/backups">
      <i class="ti ti-archive sec-muted"></i>
      <div style="flex:1;min-width:0"><div>Config backups</div><div class="small sec-muted">Weekly auto-backups (kept 6 months) · download or back up now</div></div>
      <i class="ti ti-chevron-right muted"></i></a></div>`;

  // Cellular signal, for 5G/LTE CPE. Drawn from stored history rather than a live read, so it still
  // says something useful about a device that is currently unreachable — which is exactly when
  // somebody is looking at this page.
  const signalCard = (d.management_mode === 'provider' || !isPriv() || !ifaces.some(i => i.type === 'cellular')) ? '' : `
    <div class="card"><div class="hd"><h2><i class="ti ti-antenna-bars-5"></i> Cellular signal</h2>
      <div class="seg" id="sigrng" style="max-width:220px">
        <button class="segbtn on" data-r="1h" onclick="setSignalRange(${d.id},'1h')">1h</button>
        <button class="segbtn" data-r="24h" onclick="setSignalRange(${d.id},'24h')">24h</button>
        <button class="segbtn" data-r="7d" onclick="setSignalRange(${d.id},'7d')">7d</button>
      </div></div>
      <div id="sigbody"><div class="row muted">Loading…</div></div>
    </div>`;

  let wifi = null; try { wifi = d.wifi_json ? JSON.parse(d.wifi_json) : null; } catch {}
  const wifiCard = (d.management_mode === 'provider' || !isPriv() || !capable('wifiRead') || !wifi || !wifi.radios || !wifi.radios.length) ? '' : `
    <div class="card"><a class="row rowlink" href="#/device/${d.id}/wifi">
      <i class="ti ti-wifi sec-muted"></i>
      <div style="flex:1;min-width:0"><div>WiFi${(() => {
        // Count what is ON THE AIR, not what the driver happens to expose. This hardware creates a
        // virtual AP per radio whether or not it is used, so "4 SSIDs" on a device broadcasting two
        // was a true statement about the driver and a false one about the customer's house.
        const live = wifi.radios.filter(r => r.broadcasting !== false);
        const off = wifi.radios.length - live.length;
        return (live.length > 1 ? ' · ' + live.length + ' SSIDs' : '') + (off ? ` <span class="tag">${off} off air</span>` : '');
      })()}</div>
        <div class="small sec-muted">${esc(wifi.radios.filter(r => r.broadcasting !== false).map(r => r.ssid || '(no SSID)').join(', ')) || 'nothing broadcasting'} · clients, signal &amp; settings</div></div>
      <i class="ti ti-chevron-right muted"></i></a></div>`;

  view().innerHTML = `
    <div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    ${archivedBanner(d, 'device')}
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(d.name)}</h1>${statusPill(d.online ? 'Online' : 'Offline')}</div>
      <div class="small sec-muted" style="margin-top:3px">${esc(d.manufacturer || '')} ${esc(d.model || '')} · ${esc(d.assigned_label || 'unassigned')}</div></div>
      ${d.mgmt_address ? `<a class="btn" href="https://${esc(d.mgmt_address)}" target="_blank"><i class="ti ti-external-link"></i> Console</a>` : ''}
      <a class="btn" href="#/device/${d.id}/edit"><i class="ti ti-edit"></i> Edit</a>${deactivateBtn('device', d)}</div>

    <div id="healthCard"></div>

    ${d.management_mode === 'provider' ? '' : `
    <div class="card"><div class="hd"><h2><i class="ti ti-arrows-up-down"></i> WAN traffic</h2><div class="seg" style="flex:none" id="wanrng">
      <button class="segbtn on" data-r="1h" onclick="setWanRange('1h')">1h</button><button class="segbtn" data-r="24h" onclick="setWanRange('24h')">24h</button><button class="segbtn" data-r="7d" onclick="setWanRange('7d')">7d</button></div></div>
      <div style="padding:0 14px 14px"><div style="position:relative;height:180px"><canvas id="wanchart"></canvas></div>
      <div class="help" id="wanhelp">Sum of interfaces tagged WAN1/WAN2 · sampled every minute</div></div>
    <div class="card"><div class="hd"><h2><i class="ti ti-activity"></i> WAN latency</h2><div class="seg" style="flex:none" id="latrng">
      <button class="segbtn on" data-r="1h" onclick="setLatRange('1h')">1h</button><button class="segbtn" data-r="24h" onclick="setLatRange('24h')">24h</button><button class="segbtn" data-r="7d" onclick="setLatRange('7d')">7d</button></div></div>
      <div style="padding:0 14px 14px"><div style="position:relative;height:180px"><canvas id="latchart"></canvas></div>
      <div class="help">Ping to 8.8.8.8 from the device · sampled every minute · <a class="iplink" href="/api/devices/${d.id}/export/latency.csv?range=7d">CSV</a> · <a class="iplink" href="/api/devices/${d.id}/export/traffic.csv?range=7d">traffic CSV</a></div></div></div>
    <div id="monCards"></div>`}

    ${isPriv() && d.platform==='openwrt' && d.management_mode==='platform' && !d.archived_at ? `<div class="card"><div class="hd"><h2>GPS location</h2><button class="btn sm" onclick="pollDeviceGps(${d.id},this)">Poll GPS location</button></div><div class="row muted" role="status" id="gps-fix-${d.id}">Not polled yet · manual check only</div></div>` : ''}
    <div class="card"><div class="hd"><h2>Details</h2></div><div style="padding:0 14px 10px">${info.map(([k, v]) => `<div class="kv"><span class="small sec-muted">${esc(k)}</span><span class="mono small">${v}</span></div>`).join('')}</div></div>

    ${portsCard}

    ${signalCard}

    ${wifiCard}

    ${dhcpCard}

    ${backupCard}

    ${maintCard}

    ${overlayCard}

    ${visibleCreds.length ? `<div class="card"><div class="hd"><h2><i class="ti ti-key"></i> Credentials</h2><button class="btn sm" onclick="revealCreds(${d.id})" title="Show the masked passwords (each reveal is written to the activity log)"><i class="ti ti-eye"></i> Reveal</button></div><div style="padding:0 14px 10px">${credRows}<div class="help"><i class="ti ti-lock"></i> Masked · reveal is logged${isPriv() ? '' : ' · NOC-only fields hidden for your role'}</div></div></div>` : ''}`;

  window._devId = d.id; window._devPorts = ifaces.map(i => i.name);
  if (d.management_mode !== 'provider') { setWanRange('1h'); setLatRange('1h'); }
  if (signalCard) setSignalRange(d.id, '1h');
  loadDeviceHealth(d.id);
  if (d.management_mode !== 'provider') loadMonitoringCards(d, capable);
}

// ---------- Resources, speed test, configuration templates ----------
let _resChart = null;
function loadMonitoringCards(d, capable) {
  const box = $('#monCards'); if (!box) return;
  box.innerHTML = `
    <div class="card"><div class="hd"><h2><i class="ti ti-cpu"></i> CPU, memory &amp; storage</h2><div class="seg" style="flex:none" id="resrng">
      <button class="segbtn" data-r="1h" onclick="setResRange('1h')">1h</button><button class="segbtn on" data-r="24h" onclick="setResRange('24h')">24h</button><button class="segbtn" data-r="7d" onclick="setResRange('7d')">7d</button></div></div>
      <div style="padding:0 14px 14px"><div style="position:relative;height:170px"><canvas id="reschart"></canvas></div>
      <div class="help" id="reshelp">Read every five minutes · <a class="iplink" href="/api/devices/${d.id}/export/resources.csv?range=7d">CSV</a>${isPriv() ? ` · <a class="iplink" href="#" onclick="resNow(${d.id});return false">read now</a>` : ''}</div></div></div>
    ${isPriv() ? `<div class="card"><div class="hd"><h2><i class="ti ti-gauge"></i> Speed test</h2><button class="btn sm" onclick="runSpeedTest(${d.id})"><i class="ti ti-player-play"></i> Run now</button></div><div id="stests"></div></div>` : ''}
    ${isPriv() ? `<div class="card"><div class="hd"><h2><i class="ti ti-template"></i> Configuration templates</h2><span id="cfgPill"></span></div><div id="cfgBody"><div class="loading" style="padding:10px">Loading…</div></div></div>` : ''}`;
  window._resDev = d.id;
  setResRange('24h');
  if (isPriv()) { loadSpeedTests(d.id); loadDeviceConfig(d.id); }
}
async function setResRange(range) {
  document.querySelectorAll('#resrng .segbtn').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  let rows = []; try { rows = await api(`/devices/${window._resDev}/resources?range=${range}`); } catch {}
  const cv = $('#reschart'); if (!cv) return;
  if (_resChart) _resChart.destroy();
  const ds = (label, key, col) => ({ label, data: rows.map(r => r[key]), borderColor: col, backgroundColor: 'transparent', tension: .3, pointRadius: 0, borderWidth: 2, spanGaps: true });
  _resChart = new Chart(cv, { type: 'line', data: { labels: rows.map(r => fmtTs(r.ts, range)), datasets: [ds('CPU', 'cpu', '#378ADD'), ds('Memory', 'mem_pct', '#7F77DD'), ds('Storage', 'disk_pct', '#D85A30')] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { boxWidth: 10 } }, tooltip: { callbacks: { label: c => c.dataset.label + ': ' + c.parsed.y + '%' } } }, scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } } } } });
  const last = rows[rows.length - 1];
  const help = $('#reshelp');
  if (help && last && last.uptime_s != null && !help.dataset.up) { help.dataset.up = 1; help.insertAdjacentHTML('afterbegin', `Up ${fmtDuration(last.uptime_s)} · `); }
  if (!rows.length && cv.parentElement) cv.parentElement.insertAdjacentHTML('afterend', '<div class="help" style="padding:4px 0">No readings yet — they start with the next five-minute sample.</div>');
}
function fmtDuration(s) { s = Number(s) || 0; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; }
async function resNow(id) { try { const r = await api(`/devices/${id}/resources/now`, { method: 'POST', body: '{}' }); toast(`CPU ${r.cpu ?? '?'}% · memory ${r.mem_pct ?? '?'}% · storage ${r.disk_pct ?? '?'}%`); setResRange('24h'); } catch (e) { toast(e.message); } }
async function loadWifiSessions(id) {
  const box = $('#wsess'); if (!box) return;
  let rows = []; try { rows = await api(`/devices/${id}/wifi-sessions?range=7d`); } catch (e) { box.innerHTML = `<div class="row muted small">${esc(e.message)}</div>`; return; }
  if (!rows.length) { box.innerHTML = '<div class="row muted small">No sessions yet — recorded every five minutes.</div>'; return; }
  const dur = (a, b) => fmtDuration((Date.parse(b) - Date.parse(a)) / 1000);
  box.innerHTML = rows.slice(0, 80).map(w => `<div class="row small">
    <span class="dot" style="width:8px;height:8px;border-radius:50%;flex:none;background:${w.ended_at ? 'var(--text3)' : 'var(--success)'}"></span>
    <div style="flex:1;min-width:0"><div><span class="mono">${esc(w.mac)}</span> <span class="sec-muted">${esc(w.vendor || 'unknown vendor')}</span></div>
      <div class="sec-muted">${esc(w.ssid || w.iface || '')} · ${w.ended_at ? `${esc(String(w.started_at).slice(5, 16).replace('T', ' '))} → ${esc(String(w.ended_at).slice(11, 16))} (${dur(w.started_at, w.ended_at)})` : `connected ${dur(w.started_at, new Date().toISOString())}`}${w.signal_last != null ? ` · ${w.signal_last} dBm${w.signal_min != null && w.signal_min < w.signal_last ? ` (worst ${w.signal_min})` : ''}` : ''}</div></div>
    <a class="iplink" href="#" onclick="findMac('${esc(w.mac)}');return false">where else?</a></div>`).join('');
}
async function findMac(mac) {
  try {
    const r = await api('/wifi-sessions?mac=' + encodeURIComponent(mac));
    const aps = [...new Set(r.map(x => x.device_name))];
    toast(`${mac}: seen on ${aps.length} access point(s) — ${aps.slice(0, 4).join(', ')}${aps.length > 4 ? '…' : ''}`);
  } catch (e) { toast(e.message); }
}
async function loadSpeedTests(id) {
  const box = $('#stests'); if (!box) return;
  let rows = []; try { rows = await api(`/devices/${id}/speedtests`); } catch {}
  box.innerHTML = rows.length ? rows.slice(0, 10).map(t => `<div class="row small"><span style="flex:1">${esc(String(t.created_at).slice(0, 16))}</span>${t.error ? `<span style="color:var(--danger)">${esc(t.error)}</span>` : `<b>${t.mbps} Mbps</b> <span class="sec-muted">${Math.round((t.bytes || 0) / 1e6)} MB in ${t.seconds}s</span>`}</div>`).join('') + `<div class="help" style="padding:6px 14px"><a class="iplink" href="/api/devices/${id}/export/speedtests.csv">CSV</a> · downloads a test file on the router itself, so it measures the customer's line</div>`
    : '<div class="help" style="padding:8px 14px">Downloads a 25 MB test file on the router itself and times it — the speed of the customer\'s line, not of this server.</div>';
}
async function runSpeedTest(id) {
  toast('Running the speed test on the router (up to a minute)…');
  try { const r = await api(`/devices/${id}/speedtest`, { method: 'POST', body: '{}' }); toast(`${r.mbps} Mbps download`); } catch (e) { toast(e.message); }
  loadSpeedTests(id);
}
const CFG_LOOK = { 'in-sync': ['s-up', 'In sync'], drifted: ['s-warn', 'Drifted'], error: ['s-down', 'Error'] };
async function loadDeviceConfig(id) {
  const box = $('#cfgBody'); if (!box) return;
  let c; try { c = await api(`/devices/${id}/config`); } catch (e) { box.innerHTML = `<div class="row muted small">${esc(e.message)}</div>`; return; }
  window._cfg = { id, ...c };
  const st = c.status;
  $('#cfgPill').innerHTML = st ? `<span class="pill ${(CFG_LOOK[st.status] || CFG_LOOK.error)[0]}">${(CFG_LOOK[st.status] || CFG_LOOK.error)[1]}</span>` : '';
  const rows = c.assigned.map((t, i) => `<div class="row small" style="flex-wrap:wrap;gap:8px"><b style="flex:1">${esc(t.name)}${t.matches_platform ? '' : ' <span class="tag">other platform — ignored</span>'}</b>
      <button class="btn sm" onclick="cfgRemove(${i})">Remove</button>
      <textarea id="cfgv${i}" rows="2" placeholder="variables for this device: key=value, one per line" style="width:100%;font-family:var(--mono);font-size:12px">${esc(Object.entries(t.vars).map(([k, v]) => k + '=' + v).join('\n'))}</textarea></div>`).join('');
  const diff = st && st.diff && st.diff.length ? `<div class="small sec-muted" style="padding:8px 14px 2px">Differences (checked ${esc(String(st.checked_at || '').slice(0, 16))})</div>${st.diff.map(x => `<div class="row small" style="${x.error ? 'color:var(--danger)' : ''}">${x.template ? '<span class="tag">' + esc(x.template) + '</span> ' : ''}${esc(x.what)}</div>`).join('')}` : '';
  box.innerHTML = `${rows || '<div class="row muted small">No templates on this device.</div>'}
    ${c.problems.length ? `<div class="row small" style="color:var(--danger)">${c.problems.map(esc).join('<br>')}</div>` : ''}
    ${st && st.error ? `<div class="row small" style="color:var(--danger)">${esc(st.error)}</div>` : ''}
    ${diff}
    <div style="display:flex;gap:8px;padding:8px 14px 12px;flex-wrap:wrap;align-items:center">
      <select id="cfgAdd" style="width:auto"><option value="">Add a template…</option>${c.available.filter(a => !c.assigned.some(t => t.id === a.id)).map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select>
      <button class="btn sm" onclick="cfgSave()"><i class="ti ti-device-floppy"></i> Save</button>
      <button class="btn sm" onclick="cfgCheck()"><i class="ti ti-zoom-check"></i> Check now</button>
      <button class="btn sm primary" onclick="cfgApply()"><i class="ti ti-upload"></i> Apply to router</button>
      <a class="iplink small" href="#/templates">Manage templates</a></div>`;
}
function cfgCollect() {
  const c = window._cfg; const list = c.assigned.map((t, i) => ({ id: t.id, vars: $('#cfgv' + i) ? $('#cfgv' + i).value : '' }));
  const add = $('#cfgAdd') && $('#cfgAdd').value; if (add) list.push({ id: Number(add), vars: '' });
  return list;
}
function cfgRemove(i) { window._cfg.assigned.splice(i, 1); cfgSave(true); }
async function cfgSave(quiet) {
  try { await api(`/devices/${window._cfg.id}/config`, { method: 'PUT', body: JSON.stringify({ templates: cfgCollect() }) }); if (!quiet) toast('Saved'); loadDeviceConfig(window._cfg.id); } catch (e) { toast(e.message); }
}
async function cfgCheck() {
  await cfgSave(true);
  toast('Comparing with the router…');
  try { const r = await api(`/devices/${window._cfg.id}/config/check`, { method: 'POST', body: '{}' }); toast(r.status === 'in-sync' ? 'The router matches' : r.status === 'drifted' ? `${r.diff.length} difference(s)` : (r.error || 'Could not check')); } catch (e) { toast(e.message); }
  loadDeviceConfig(window._cfg.id);
}
async function cfgApply() {
  await cfgSave(true);
  if (!confirm('Apply the templates to this router now? Only the differences are changed.')) return;
  toast('Applying…');
  try { const r = await api(`/devices/${window._cfg.id}/config/apply`, { method: 'POST', body: '{}' }); toast(r.changed ? `Applied ${r.changed} change(s) · ${r.status}` : 'Nothing to change — already in sync'); }
  catch (e) { toast(e.message); }
  loadDeviceConfig(window._cfg.id);
}

// ---- the Templates page ----
async function renderCfgTemplates() {
  const [list, vars] = await Promise.all([api('/config-templates'), api('/config-vars')]);
  view().innerHTML = `<div class="head"><div class="t"><h1>Configuration templates</h1><div class="small sec-muted" style="margin-top:3px">Write a setting once, apply it to many routers, and see when a router drifts</div></div>
      <button class="btn primary" onclick="editCfgTemplate()"><i class="ti ti-plus"></i> New template</button></div>
    <div class="card" style="margin-top:14px">${list.map(t => `<div class="row rowlink" onclick="editCfgTemplate(${t.id})"><i class="ti ti-template sec-muted"></i>
      <div style="flex:1"><div><b>${esc(t.name)}</b> <span class="tag">${t.platform === 'routeros' ? 'MikroTik' : 'OpenWrt'}</span></div><div class="small sec-muted">${esc(t.description || '')} · on ${t.devices} device(s)</div></div><i class="ti ti-chevron-right muted"></i></div>`).join('') || '<div class="row muted">No templates yet.</div>'}</div>
    <div class="card"><div class="hd"><h2>Global variables</h2></div><div style="padding:6px 14px 12px">
      <textarea id="gvars" rows="4" style="width:100%;font-family:var(--mono)" placeholder="dns=1.1.1.1,8.8.8.8">${esc(Object.entries(vars).map(([k, v]) => k + '=' + v).join('\n'))}</textarea>
      <div class="help">Available in every template as {{name}}. A device's own variables override these; each device also has {{name}}, {{mgmt_address}}, {{site}}, {{customer}}, {{pop}}, {{company}}.</div>
      <button class="btn sm primary" onclick="saveGlobalVars()"><i class="ti ti-check"></i> Save</button></div></div>
    <div id="tplEdit"></div>`;
}
async function saveGlobalVars() { try { await api('/config-vars', { method: 'PUT', body: JSON.stringify({ text: $('#gvars').value }) }); toast('Saved'); } catch (e) { toast(e.message); } }
const TPL_EXAMPLE = {
  routeros: '# MikroTik: one setting per line\n/ip/dns set servers={{dns}}\n/system/ntp/client set enabled=yes servers=time.cloudflare.com\n/ip/service[name=telnet] set disabled=yes\n/ip/firewall/filter add chain=input action=drop protocol=tcp dst-port=23 comment="netinv: no telnet"',
  openwrt: '# OpenWrt (UCI): one setting per line\nset system.@system[0].hostname={{name}}\nset system.ntp.enabled=1\nset firewall.netinv_no_telnet=rule\nset firewall.netinv_no_telnet.src=wan\nset firewall.netinv_no_telnet.dest_port=23\nset firewall.netinv_no_telnet.target=DROP'
};
async function editCfgTemplate(id) {
  const list = await api('/config-templates');
  const t = id ? list.find(x => x.id === id) : { name: '', platform: 'routeros', description: '', body: TPL_EXAMPLE.routeros, defaults: {} };
  const box = $('#tplEdit');
  box.innerHTML = `<div class="card" style="padding:14px" id="tf"><h2 style="margin-top:0">${id ? 'Edit' : 'New'} template</h2>
    <div class="grid2">${field('Name', 'name', t.name)}${field('Platform', 'platform', t.platform, { type: 'select', options: [{ v: 'routeros', l: 'MikroTik (RouterOS)' }, { v: 'openwrt', l: 'OpenWrt' }] })}</div>
    ${field('Description', 'description', t.description || '')}
    <div class="fld"><label class="fl">Settings</label><textarea name="body" rows="10" style="width:100%;font-family:var(--mono);font-size:12.5px">${esc(t.body)}</textarea></div>
    <div class="fld"><label class="fl">Default variable values (key=value per line)</label><textarea name="defaults" rows="3" style="width:100%;font-family:var(--mono)">${esc(Object.entries(t.defaults || {}).map(([k, v]) => k + '=' + v).join('\n'))}</textarea></div>
    <div class="help">MikroTik lines: <span class="mono">/menu/path set key=value</span> · <span class="mono">/menu/path[name=x] set key=value</span> · <span class="mono">/menu/path add … comment="unique"</span>. OpenWrt lines: <span class="mono">set config.section.option=value</span> · <span class="mono">set config.section=type</span> · <span class="mono">add_list …</span> · <span class="mono">delete …</span>. Each line says how things should BE, so applying twice changes nothing and the hourly check can spot drift.</div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">${id ? `<button class="btn" onclick="deleteCfgTemplate(${id})">Delete</button>` : ''}<button class="btn" onclick="$('#tplEdit').innerHTML=''">Cancel</button><button class="btn primary" onclick="saveCfgTemplate(${id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
  box.scrollIntoView({ behavior: 'smooth' });
}
async function saveCfgTemplate(id) {
  const d = collect('#tf');
  try { await api('/config-templates' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body: JSON.stringify(d) }); toast('Saved'); renderCfgTemplates(); } catch (e) { toast(e.message); }
}
async function deleteCfgTemplate(id) { if (!confirm('Delete this template?')) return; try { await api('/config-templates/' + id, { method: 'DELETE' }); toast('Deleted'); renderCfgTemplates(); } catch (e) { toast(e.message); } }

// ---- the Topology page ----
async function renderTopology() {
  const t = await api('/topology');
  const col = { critical: 'var(--danger)', problem: 'var(--warning)', ok: 'var(--success)', unknown: 'var(--text3)', unmonitored: 'var(--text3)', deactivated: 'var(--text3)' };
  const W = 1000, colX = [60, 330, 640], rowH = 34;
  const left = [...t.pops, ...t.carriers];
  const H = Math.max(left.length, t.sites.length, 1) * rowH + 80;
  const pos = { hub: { x: colX[0], y: H / 2 } };
  left.forEach((n, i) => { pos[n.id] = { x: colX[1], y: 50 + i * (H - 80) / Math.max(1, left.length - 1 || 1) }; });
  if (left.length === 1) pos[left[0].id].y = H / 2;
  t.sites.forEach((n, i) => { pos[n.id] = { x: colX[2], y: 40 + i * rowH }; });
  const stroke = { up: 'var(--success)', down: 'var(--danger)', standby: 'var(--warning)', unknown: 'var(--text3)' };
  const edges = t.edges.filter(e => pos[e.from] && pos[e.to]).map(e => { const a = pos[e.from], b = pos[e.to];
    return `<path d="M${a.x + 70},${a.y} C${(a.x + b.x) / 2},${a.y} ${(a.x + b.x) / 2},${b.y} ${b.x - 8},${b.y}" fill="none" stroke="${stroke[e.status] || stroke.unknown}" stroke-width="1.6" ${e.status === 'standby' ? 'stroke-dasharray="4 4"' : ''} opacity=".85"><title>${esc(e.label || '')} · ${esc(e.status)}</title></path>`; }).join('');
  const node = (n, x, y, w, href) => `<a href="${href}"><g transform="translate(${x},${y})"><rect x="-8" y="-13" width="${w}" height="26" rx="6" fill="var(--surface)" stroke="${col[n.health] || col.unknown}" stroke-width="1.6"/>
    <circle cx="4" cy="0" r="4" fill="${col[n.health] || col.unknown}"/><text x="14" y="4" font-size="12" fill="var(--text)">${esc(String(n.name).slice(0, 34))}</text>
    ${(n.routers || []).length ? `<text x="${w - 14}" y="4" font-size="10" fill="var(--text3)" text-anchor="end">${n.routers.map(r => r.overlay === 'WireGuard' ? (r.handshake_s != null && r.handshake_s < 180 ? 'WG●' : 'WG○') : r.overlay === 'ZeroTier' ? 'ZT' : '').filter(Boolean).join(' ')}</text>` : ''}
    <title>${esc(n.full || n.name)} — ${esc(n.health)}${(n.routers || []).map(r => `\n${r.name}: ${r.health}${r.overlay ? ' · ' + r.overlay : ''}${r.handshake_s != null ? ' · handshake ' + r.handshake_s + 's ago' : ''}`).join('')}</title></g></a>`;
  const svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:760px;height:auto;font-family:inherit">${edges}
    ${node(t.hub, colX[0] - 40, pos.hub.y, 150, '#/wireguard')}
    ${left.map(n => node(n, colX[1], pos[n.id].y, 200, n.kind === 'pop' ? '#/pop/' + n.pop_id : '#/vendors')).join('')}
    ${t.sites.map(n => node(n, colX[2], pos[n.id].y, 330, '#/site/' + n.site_id)).join('')}</svg>`;
  const count = (h) => [...t.pops, ...t.sites].filter(n => n.health === h).length;
  view().innerHTML = `<div class="head"><div class="t"><h1>Network map</h1><div class="small sec-muted" style="margin-top:3px">This server → POPs and carriers → customer sites, coloured by health · ${count('critical')} critical · ${count('problem')} with problems</div></div>
      <button class="btn" onclick="renderTopology()"><i class="ti ti-refresh"></i> Refresh</button></div>
    <div class="card" style="margin-top:14px;overflow:auto;padding:10px">${svg}</div>
    <div class="small sec-muted" style="margin:6px 2px">Lines: <span style="color:var(--success)">━</span> up · <span style="color:var(--warning)">┅</span> standby · <span style="color:var(--danger)">━</span> down. WG● = WireGuard handshake in the last 3 minutes, WG○ = none; ZT = managed over ZeroTier. Hover a box for its routers.</div>`;
}

// ---------- Maintenance: reboot, firmware, packages ----------
async function rebootDevice(id, name) {
  if (!confirm(`Reboot ${name}? Everyone behind it loses service for a minute or two.`)) return;
  try { const r = await api(`/devices/${id}/reboot`, { method: 'POST', body: JSON.stringify({ reason: 'from device page' }) }); toast(r.message || 'Rebooting'); } catch (e) { toast(e.message); }
}
async function loadMaintenance(id) {
  const box = $('#maintBody'); if (!box) return;
  box.innerHTML = '<div class="loading" style="padding:10px">Asking the router…</div>';
  let fw = null, pk = null;
  try { fw = await api(`/devices/${id}/firmware`); } catch (e) { fw = { error: e.message }; }
  if (fw && fw.platform === 'openwrt') { try { pk = await api(`/devices/${id}/opkg`); } catch (e) { pk = { error: e.message }; } }
  window._maint = { id, fw, pk };
  const fwHtml = fw.error ? `<div class="row small" style="color:var(--danger)">${esc(fw.error)}</div>`
    : fw.platform === 'routeros'
      ? `<div class="row small"><span style="flex:1">RouterOS <b>${esc(fw.running || '?')}</b>${fw.latest && fw.latest !== fw.running ? ` · <b style="color:var(--warning)">${esc(fw.latest)} available</b>` : fw.latest ? ' · up to date' : ''}${fw.channel ? ' · ' + esc(fw.channel) + ' channel' : ''} · RouterBOOT ${esc((fw.routerboot || {}).current || '?')}${(fw.routerboot || {}).upgrade && fw.routerboot.upgrade !== fw.routerboot.current ? ' → ' + esc(fw.routerboot.upgrade) : ''}</span><a class="btn sm" href="#/batch">Batch update</a></div>`
      : `<div class="row small"><span style="flex:1">${esc(fw.distribution || 'OpenWrt')} <b>${esc(fw.running || '?')}</b>${fw.kernel ? ' · kernel ' + esc(fw.kernel) : ''}</span></div>
         <div class="row small" style="flex-wrap:wrap;gap:8px"><span>Upgrade from an image file (.bin, sysupgrade):</span><input type="file" id="fwFile" accept=".bin,.img,.itb">
           <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="fwKeep" checked> keep settings</label>
           <button class="btn sm" onclick="uploadFirmware(${id})"><i class="ti ti-upload"></i> Upgrade</button></div>
         <div class="help" style="padding:0 14px 8px">A configuration backup is taken first, the router checks the image fits this hardware, and only then does it flash. Untick "keep settings" only if you mean to reset it — the management tunnel is in those settings.</div>`;
  let pkHtml = '';
  if (pk) {
    const names = pk.packages ? Object.keys(pk.packages).sort() : [];
    pkHtml = pk.error || pk.available === false ? `<div class="row small sec-muted">Packages: ${esc(pk.error || pk.reason || 'unavailable')}</div>`
      : `<div class="row small" style="gap:8px;flex-wrap:wrap"><b style="flex:1">Packages · ${names.length}</b>
           <input id="pkName" placeholder="package name" style="width:180px"><button class="btn sm" onclick="pkgAction(${id},'install')"><i class="ti ti-download"></i> Install</button>
           <button class="btn sm" onclick="pkgAction(${id},'update')" title="Refresh the package lists (opkg update)"><i class="ti ti-refresh"></i> Update lists</button></div>
         <div style="max-height:260px;overflow:auto">${names.map(n => `<div class="row small"><span class="mono" style="flex:1">${esc(n)} <span class="sec-muted">${esc(pk.packages[n])}</span></span><button class="btn sm" onclick="pkgAction(${id},'remove',${esc(JSON.stringify(n))})" title="Remove">✕</button></div>`).join('')}</div>`;
  }
  box.innerHTML = fwHtml + pkHtml;
}
async function uploadFirmware(id) {
  const f = $('#fwFile').files[0]; if (!f) { toast('Choose the image file first'); return; }
  const m = window._maint || {}; const keep = $('#fwKeep').checked;
  const name = prompt(`This flashes ${f.name} (${(f.size / 1048576).toFixed(1)} MB) onto the router${keep ? '' : ' AND RESETS ITS SETTINGS'}. It will be offline for a few minutes.\n\nType the device name to confirm:`);
  if (!name) return;
  toast('Uploading and checking the image…');
  try {
    const r = await fetch(`/api/devices/${id}/firmware/upgrade?keep=${keep ? 1 : 0}&confirm=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': f.name }, body: f });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Upgrade refused'); return; }
    toast(j.message || 'Flashing');
  } catch (e) { toast(e.message); }
}
async function pkgAction(id, action, name) {
  name = name || ($('#pkName') ? $('#pkName').value.trim() : '');
  if (action !== 'update' && !name) { toast('Type a package name'); return; }
  if (action === 'remove' && !confirm(`Remove ${name} from the router?`)) return;
  toast(action === 'update' ? 'Updating package lists…' : `${action === 'install' ? 'Installing' : 'Removing'} ${name}…`);
  try { await api(`/devices/${id}/opkg`, { method: 'POST', body: JSON.stringify({ action, name }) }); toast('Done'); loadMaintenance(id); } catch (e) { toast(e.message); }
}

// ---------- Health & alerts ----------
// Server side: lib/health.js (rules, tolerance, status) and domains/health.js (storage, notify).
const HEALTH_LOOK = {
  critical: ['s-down', 'var(--danger)', 'Critical'], problem: ['s-warn', 'var(--warning)', 'Problem'],
  ok: ['s-up', 'var(--success)', 'OK'], unknown: ['s-off', 'var(--text3)', 'Unknown'],
  unmonitored: ['s-off', 'var(--text3)', 'Not monitored'], deactivated: ['s-off', 'var(--text3)', 'Deactivated']
};
/** A health pill, or '' for a device nothing checks (the caller then falls back to Online/Offline). */
function healthPill(status, { always = false } = {}) {
  if (!status || (!always && (status === 'unmonitored' || status === 'deactivated'))) return '';
  const [c, col, label] = HEALTH_LOOK[status] || HEALTH_LOOK.unknown;
  return `<span class="pill ${c}" title="Health"><span class="dot" style="background:${col}"></span>${label}</span>`;
}
const fmtRule = (r, unit) => `alert when ${r.op === '<' && unit === '' && r.threshold === 1 ? 'failing' : (r.op === '>' ? 'above ' : 'below ') + r.threshold + (unit || '')}${r.tolerance_min ? ` for ${r.tolerance_min} min` : ''}`;
const whenMs = (s) => (s ? Date.parse(s) : null);
function durationSince(s) { const t = whenMs(s); return t ? timeAgo(t).replace(' ago', '') : ''; }

async function loadDeviceHealth(id) {
  const box = $('#healthCard'); if (!box) return;
  let h; try { h = await api('/devices/' + id + '/health'); } catch { box.innerHTML = ''; return; }
  window._devHealth = h;
  if (!h.monitored && !h.events.length) {
    box.innerHTML = `<div class="card"><div class="hd"><h2><i class="ti ti-heartbeat"></i> Health</h2>${healthPill(h.status, { always: true })}</div>
      <div class="help" style="padding:0 14px 12px">Not monitored — health checks run on deployed, platform-managed devices with a management address and admin password.</div></div>`;
    return;
  }
  const checkRow = (c) => {
    const val = c.value == null ? '—' : c.bool ? (c.value >= 1 ? 'yes' : 'no') : Math.round(c.value * 10) / 10 + c.unit;
    const state = !c.rule.enabled ? '<span class="muted">off</span>'
      : c.firing ? `<b style="color:var(--${c.critical ? 'danger' : 'warning'})">Alert · ${durationSince(c.fired_at)}</b>`
      : c.breaching_since ? `<span style="color:var(--warning)">failing ${durationSince(c.breaching_since)} · alerts after ${c.rule.tolerance_min} min</span>`
      : c.observed_at ? '<span style="color:var(--success)">OK</span>' : '<span class="muted">no data yet</span>';
    const dot = !c.rule.enabled || !c.observed_at ? 'var(--text3)' : c.firing ? (c.critical ? 'var(--danger)' : 'var(--warning)') : c.breaching_since ? 'var(--warning)' : 'var(--success)';
    return `<div class="row" id="hc-${c.metric}"><span class="dot" style="background:${dot};width:9px;height:9px;border-radius:50%;flex:none"></span>
      <div style="flex:1;min-width:0"><div>${esc(c.label)} <span class="mono small sec-muted">${esc(val)}</span></div>
        <div class="small sec-muted" title="${esc(c.help)}">${state} · ${esc(fmtRule(c.rule, c.unit))}${c.override ? ' <span class="tag">this device</span>' : ''}</div></div>
      ${isPriv() ? `<button class="btn sm" onclick="editHealthRule(${id},'${c.metric}')" title="Change when this check alerts, for this device only"><i class="ti ti-adjustments"></i> Rule</button>` : ''}</div>`;
  };
  const muted = h.muted_until ? `<div class="box" style="margin:0 14px 10px"><i class="ti ti-bell-off"></i> Alerts muted until ${esc(new Date(h.muted_until).toLocaleString())}${h.mute_reason ? ' — ' + esc(h.mute_reason) : ''}. Checks still run and are recorded.</div>` : '';
  const muteBtn = !isPriv() ? '' : h.muted_until
    ? `<button class="btn sm" onclick="unmuteDevice(${id})"><i class="ti ti-bell"></i> Unmute</button>`
    : `<button class="btn sm" onclick="muteDevice(${id})" title="Maintenance: keep checking, stop notifying"><i class="ti ti-bell-off"></i> Mute</button>`;
  box.innerHTML = `<div class="card"><div class="hd"><h2><i class="ti ti-heartbeat"></i> Health</h2>${healthPill(h.status, { always: true })}<span style="flex:1"></span>${muteBtn}</div>
    ${muted}${h.checks.map(checkRow).join('')}
    ${h.events.length ? `<div class="small sec-muted" style="padding:10px 14px 4px">Recent</div>${h.events.slice(0, 6).map(e => `<div class="row small"><i class="ti ${e.kind === 'alert' ? 'ti-alert-triangle' : 'ti-circle-check'}" style="color:var(--${e.kind === 'alert' ? 'warning' : 'success'})"></i><span style="flex:1">${esc(e.message)}${e.suppressed ? ' <span class="tag">muted</span>' : ''}</span><span class="sec-muted">${timeAgo(whenMs(e.created_at.replace(' ', 'T') + (e.created_at.includes('T') ? '' : 'Z')))}</span></div>`).join('')}` : ''}
  </div>`;
}
function editHealthRule(id, metric) {
  const c = (window._devHealth.checks || []).find(x => x.metric === metric); if (!c) return;
  const row = $('#hc-' + metric); if (!row) return;
  row.insertAdjacentHTML('afterend', `<div class="row" id="hce-${metric}" style="gap:8px;flex-wrap:wrap;background:var(--surface2)">
    <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="hr-en" ${c.rule.enabled ? 'checked' : ''}> On</label>
    <span class="small">alert when</span>
    <select id="hr-op" style="width:auto"><option value="<" ${c.rule.op === '<' ? 'selected' : ''}>below</option><option value=">" ${c.rule.op === '>' ? 'selected' : ''}>above</option></select>
    <input id="hr-th" type="number" step="any" value="${c.rule.threshold}" style="width:90px"> <span class="small">${esc(c.unit || (c.bool ? '(1 = yes)' : ''))}</span>
    <span class="small">for</span><input id="hr-tol" type="number" min="0" max="1440" value="${c.rule.tolerance_min}" style="width:70px"><span class="small">min</span>
    <span style="flex:1"></span>
    ${c.override ? `<button class="btn sm" onclick="resetHealthRule(${id},'${metric}')">Use default</button>` : ''}
    <button class="btn sm" onclick="$('#hce-${metric}').remove()">Cancel</button>
    <button class="btn sm primary" onclick="saveHealthRule(${id},'${metric}')"><i class="ti ti-check"></i> Save</button></div>`);
}
async function saveHealthRule(id, metric) {
  const body = { enabled: $('#hr-en').checked, op: $('#hr-op').value, threshold: Number($('#hr-th').value), tolerance_min: Number($('#hr-tol').value) };
  try { await api(`/devices/${id}/health/rules/${metric}`, { method: 'PUT', body: JSON.stringify(body) }); toast('Rule saved for this device'); loadDeviceHealth(id); }
  catch (e) { toast(e.message); }
}
async function resetHealthRule(id, metric) {
  try { await api(`/devices/${id}/health/rules/${metric}`, { method: 'DELETE' }); toast('Back to the default rule'); loadDeviceHealth(id); } catch (e) { toast(e.message); }
}
async function muteDevice(id) {
  const hours = prompt('Mute alerts for how many hours? (checks keep running)', '4'); if (!hours) return;
  const reason = prompt('Reason (optional) — e.g. scheduled maintenance', '') || '';
  try { await api(`/devices/${id}/health/mute`, { method: 'POST', body: JSON.stringify({ hours: Number(hours), reason }) }); toast('Alerts muted'); loadDeviceHealth(id); }
  catch (e) { toast(e.message); }
}
async function unmuteDevice(id) {
  try { await api(`/devices/${id}/health/mute`, { method: 'DELETE' }); toast('Alerts unmuted'); loadDeviceHealth(id); } catch (e) { toast(e.message); }
}

// ---- the Alerts page ----
async function renderAlerts() {
  const [sum, events, rules, prefs] = await Promise.all([api('/health/summary'), api('/health/events?limit=100'), api('/health/rules'), api('/notifications/prefs')]);
  const tile = (k, label, col) => `<div class="metric"><div class="l">${label}</div><div class="v" style="color:${col}">${sum.counts[k] || 0}</div></div>`;
  const firing = sum.firing.map(f => `<div class="row rowlink" onclick="location.hash='#/device/${f.device_id}'">
    <i class="ti ti-alert-triangle" style="color:var(--${f.critical ? 'danger' : 'warning'})"></i>
    <div style="flex:1;min-width:0"><div><b>${esc(f.name)}</b> · ${esc(f.label)}${f.muted ? ' <span class="tag">muted</span>' : ''}</div>
      <div class="small sec-muted">${esc(f.site || f.pop || 'unassigned')} · for ${durationSince(f.fired_at)}</div></div><i class="ti ti-chevron-right muted"></i></div>`).join('');
  const ev = events.map(e => `<div class="row rowlink small" onclick="location.hash='#/device/${e.device_id}'">
    <i class="ti ${e.kind === 'alert' ? 'ti-alert-triangle' : 'ti-circle-check'}" style="color:var(--${e.kind === 'alert' ? 'warning' : 'success'})"></i>
    <span style="flex:1">${esc(e.message)}${e.suppressed ? ' <span class="tag">muted</span>' : ''}</span>
    <span class="sec-muted">${esc(String(e.created_at).replace('T', ' ').slice(0, 16))}</span></div>`).join('');
  const ruleRow = (r) => `<div class="row" style="gap:8px;flex-wrap:wrap">
    <div style="flex:1;min-width:180px"><div>${esc(r.label)}${r.critical ? ' <span class="tag">critical</span>' : ''}</div><div class="small sec-muted">${esc(r.help)}</div></div>
    ${isPriv() ? `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="gr-en-${r.metric}" ${r.enabled ? 'checked' : ''}> On</label>
      <select id="gr-op-${r.metric}" style="width:auto"><option value="<" ${r.op === '<' ? 'selected' : ''}>below</option><option value=">" ${r.op === '>' ? 'selected' : ''}>above</option></select>
      <input id="gr-th-${r.metric}" type="number" step="any" value="${r.threshold}" style="width:80px"><span class="small">${esc(r.unit)}</span>
      <span class="small">for</span><input id="gr-tol-${r.metric}" type="number" min="0" max="1440" value="${r.tolerance_min}" style="width:64px"><span class="small">min</span>
      <button class="btn sm" onclick="saveGlobalRule('${r.metric}')"><i class="ti ti-check"></i> Save</button>`
      : `<span class="small">${esc(fmtRule(r, r.unit))}</span>`}</div>`;
  view().innerHTML = `<div class="head"><div class="t"><h1>Alerts</h1><div class="small sec-muted" style="margin-top:3px">Device health, what is alerting now, and how you are told</div></div></div>
    ${sum.sampler ? '' : '<div class="box" style="margin-top:12px;color:var(--warning)"><i class="ti ti-alert-triangle"></i> The sampler is off on this server (SAMPLER=off), so no checks are running.</div>'}
    <div class="grid3" style="margin:14px 0">
      ${tile('critical', 'Critical', 'var(--danger)')}${tile('problem', 'Problem', 'var(--warning)')}${tile('ok', 'OK', 'var(--success)')}
      ${tile('unknown', 'Unknown', 'var(--text3)')}${tile('unmonitored', 'Not monitored', 'var(--text3)')}${tile('deactivated', 'Deactivated', 'var(--text3)')}
    </div>
    <div class="card"><div class="hd"><h2><i class="ti ti-alert-triangle"></i> Alerting now · ${sum.firing.length}</h2></div>${firing || '<div class="row muted">Nothing is alerting.</div>'}</div>
    <div class="card"><div class="hd"><h2><i class="ti ti-bell-ringing"></i> How I'm notified</h2></div>
      <div style="padding:4px 14px 12px" id="np">
        <label class="small" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="np-web" ${prefs.web ? 'checked' : ''}> In the app (the bell)</label>
        <label class="small" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="np-email" ${prefs.email ? 'checked' : ''}> Email to ${esc(CURRENT_USER.email)} — one message per check round, however many devices</label>
        <label class="small" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="np-sms" ${prefs.sms ? 'checked' : ''}> Text message to <input id="np-phone" value="${esc(prefs.phone || '')}" placeholder="mobile number" style="width:160px"></label>
        <label class="small" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="np-rec" ${prefs.recoveries ? 'checked' : ''}> Also tell me when things recover</label>
        <button class="btn sm primary" onclick="saveNotifyPrefs()"><i class="ti ti-check"></i> Save</button></div></div>
    <div class="card"><div class="hd"><h2><i class="ti ti-adjustments"></i> Alert rules</h2></div>
      ${rules.map(ruleRow).join('')}
      <div class="help" style="padding:8px 14px">These apply to every device. A device's own page can override a rule for that device. The "for … min" tolerance is how long a check must keep failing before anyone is told.</div></div>
    <div class="card"><div class="hd"><h2><i class="ti ti-history"></i> History</h2><a class="btn sm" href="/api/export/alerts.csv?range=30d">CSV (30 days)</a></div>${ev || '<div class="row muted">No alerts yet.</div>'}</div>`;
}
async function saveGlobalRule(metric) {
  const body = { enabled: $('#gr-en-' + metric).checked, op: $('#gr-op-' + metric).value, threshold: Number($('#gr-th-' + metric).value), tolerance_min: Number($('#gr-tol-' + metric).value) };
  try { await api('/health/rules/' + metric, { method: 'PUT', body: JSON.stringify(body) }); toast('Rule saved'); } catch (e) { toast(e.message); }
}
async function saveNotifyPrefs() {
  const body = { web: $('#np-web').checked, email: $('#np-email').checked, sms: $('#np-sms').checked, phone: $('#np-phone').value, recoveries: $('#np-rec').checked };
  try { await api('/notifications/prefs', { method: 'PUT', body: JSON.stringify(body) }); toast('Saved'); } catch (e) { toast(e.message); }
}

// ---- the bell ----
let _bellTimer = null;
function startBellPolling() {
  refreshBell();
  if (!_bellTimer) _bellTimer = setInterval(() => { if (CURRENT_USER && !document.hidden) refreshBell(); }, 60000);
}
async function refreshBell() {
  let n = 0; try { n = (await api('/notifications/count')).unread; } catch { return; }
  const b = $('#bellCount'); if (b) { b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n); }
  // The sidebar badge counts what is alerting now, not what you have read.
  try {
    const f = (await api('/health/summary')).firing.length;
    const nb = $('#navAlertCount'); if (nb) { nb.hidden = !f; nb.textContent = String(f); }
  } catch {}
}
async function toggleBell(ev) {
  if (ev) ev.stopPropagation();
  const p = $('#bellPanel'); if (!p) return;
  if (!p.hidden) { p.hidden = true; return; }
  p.hidden = false;
  p.innerHTML = '<div class="loading" style="padding:12px">Loading…</div>';
  let r; try { r = await api('/notifications?limit=25'); } catch (e) { p.innerHTML = `<div style="padding:12px">${esc(e.message)}</div>`; return; }
  const icon = { critical: ['ti-alert-octagon', 'danger'], problem: ['ti-alert-triangle', 'warning'], recovery: ['ti-circle-check', 'success'] };
  p.innerHTML = `<div class="bellhd"><b>Notifications</b><span style="flex:1"></span>${r.unread ? '<button class="btn sm" onclick="bellReadAll()">Mark all read</button>' : ''}</div>
    ${r.items.map(n => { const [ic, col] = icon[n.level] || ['ti-bell', 'text2']; return `<a class="bellitem${n.read_at ? '' : ' unread'}" href="${esc(n.href || '#/alerts')}" onclick="bellOpen(${n.id})">
      <i class="ti ${ic}" style="color:var(--${col})"></i><span style="flex:1;min-width:0">${esc(n.title)}<br><span class="small sec-muted">${esc(String(n.created_at).replace('T', ' ').slice(0, 16))}</span></span></a>`; }).join('') || '<div style="padding:12px" class="muted">Nothing yet.</div>'}
    <a class="bellfoot" href="#/alerts" onclick="$('#bellPanel').hidden=true">All alerts &amp; notification settings</a>`;
}
async function bellOpen(id) { $('#bellPanel').hidden = true; try { await api('/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [id] }) }); } catch {} refreshBell(); }
async function bellReadAll() { try { await api('/notifications/read', { method: 'POST', body: JSON.stringify({}) }); } catch {} refreshBell(); toggleBell(); }
document.addEventListener('click', (e) => { const p = document.getElementById('bellPanel'); if (p && !p.hidden && !e.target.closest('.bellwrap')) p.hidden = true; });

/**
 * Cellular signal history.
 *
 * Numbers first, chart second. A technician deciding whether to reposition an antenna needs the
 * RSRP value and whether it is trending down; the graph is for seeing WHEN it changed, which is the
 * second question, not the first.
 */
async function setSignalRange(id, range) {
  const box = $('#sigbody'); if (!box) return;
  const seg = $('#sigrng');
  if (seg) seg.querySelectorAll('.segbtn').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  try {
    const r = await api(`/devices/${id}/signal?range=${encodeURIComponent(range)}`);
    if (!r.total) {
      box.innerHTML = '<div class="row muted">No signal history yet. It is recorded on each poll — press Poll now on the ports card.</div>';
      return;
    }
    const L = r.latest || {};
    // Thresholds mirror lib/drivers/openwrt.js. Kept in sync by the test that checks both agree.
    const grade = (m, v) => {
      if (v == null) return ['—', 'var(--text3)'];
      const t = m === 'rsrp' ? [[-80,'excellent'],[-90,'good'],[-100,'fair'],[-110,'poor'],[-1e9,'very poor']]
              : m === 'sinr' ? [[20,'excellent'],[13,'good'],[0,'fair'],[-1e9,'poor']]
                             : [[-10,'excellent'],[-15,'good'],[-20,'fair'],[-1e9,'poor']];
      const label = (t.find(([x]) => v >= x) || [,'—'])[1];
      const colour = { excellent: 'var(--success)', good: 'var(--success)', fair: 'var(--warn)', poor: 'var(--danger)', 'very poor': 'var(--danger)' }[label] || 'var(--text3)';
      return [label, colour];
    };
    const metric = (name, key, unit) => {
      const v = L[key], [label, colour] = grade(key, v);
      const st = r.stats[key];
      return `<div style="flex:1;min-width:110px">
        <div class="small sec-muted">${name}</div>
        <div class="mono" style="font-size:19px;color:${colour}">${v == null ? '—' : v + unit}</div>
        <div class="small sec-muted">${label}${st ? ` · ${st.min}–${st.max}` : ''}</div></div>`;
    };
    box.innerHTML = `<div style="padding:12px 14px;display:flex;gap:14px;flex-wrap:wrap">
        ${metric('RSRP', 'rsrp', ' dBm')}${metric('SINR', 'sinr', ' dB')}${metric('RSRQ', 'rsrq', ' dB')}${metric('RSSI', 'rssi', ' dBm')}
        <div style="flex:1;min-width:110px"><div class="small sec-muted">Network</div>
          <div class="mono" style="font-size:19px">${esc(L.network_type || '—')}</div>
          <div class="small sec-muted">${L.bars != null ? L.bars + ' of 5 bars' : ''}</div></div>
      </div>
      <div style="position:relative;height:170px;padding:0 14px 12px"><canvas id="sigchart"></canvas></div>
      <div class="help" style="padding:0 14px 10px">${r.total.toLocaleString()} samples${r.downsampled ? ` (showing ${r.returned})` : ''} · the modem is read at 10-second resolution on every poll</div>`;
    drawSignalChart(r.points);
  } catch (e) { box.innerHTML = `<div class="row muted">Could not load signal history: ${esc(e.message)}</div>`; }
}

let _sigChart = null;
function drawSignalChart(points) {
  const el = $('#sigchart'); if (!el || typeof Chart === 'undefined') return;
  if (_sigChart) { _sigChart.destroy(); _sigChart = null; }
  const labels = points.map(p => new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  _sigChart = new Chart(el, {
    type: 'line',
    data: { labels, datasets: [
      // Two y-axes on purpose: RSRP sits around -100 dBm and SINR around +10 dB, so a shared scale
      // flattens SINR into a straight line at the bottom and hides the metric that explains most
      // slow-speed complaints.
      { label: 'RSRP (dBm)', data: points.map(p => p.rsrp), borderColor: '#4f8ef7', pointRadius: 0, borderWidth: 2, tension: 0.2, yAxisID: 'y' },
      { label: 'SINR (dB)', data: points.map(p => p.sinr), borderColor: '#f7a84f', pointRadius: 0, borderWidth: 2, tension: 0.2, yAxisID: 'y1' }
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { ticks: { maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } },
        y: { position: 'left', title: { display: true, text: 'RSRP dBm' }, ticks: { font: { size: 10 } } },
        y1: { position: 'right', title: { display: true, text: 'SINR dB' }, grid: { drawOnChartArea: false }, ticks: { font: { size: 10 } } }
      },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } }
    }
  });
}
let _wanChart = null;
async function setWanRange(range) {
  document.querySelectorAll('#wanrng .segbtn').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  let rows = []; try { rows = await api('/devices/' + window._devId + '/wan-traffic?range=' + range); } catch {}
  const cv = $('#wanchart'); if (!cv) return;
  const mbps = v => Math.round(v / 1e4) / 100;
  if (_wanChart) _wanChart.destroy();
  _wanChart = new Chart(cv, { type: 'line', data: { labels: rows.map(r => fmtTs(r.ts, range)), datasets: [
    { label: 'Download', data: rows.map(r => mbps(r.rx_bps)), borderColor: '#378ADD', backgroundColor: 'rgba(55,138,221,.12)', fill: true, tension: .35, pointRadius: 0, borderWidth: 2 },
    { label: 'Upload', data: rows.map(r => mbps(r.tx_bps)), borderColor: '#1D9E75', backgroundColor: 'rgba(29,158,117,.12)', fill: true, tension: .35, pointRadius: 0, borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.dataset.label + ': ' + c.parsed.y + ' Mbps' } } }, scales: { y: { beginAtZero: true, ticks: { callback: v => v + 'M' } } } } });
  const h = $('#wanhelp');
  if (!h) return;
  if (rows.length) { h.textContent = 'Sum of interfaces tagged WAN1/WAN2 · sampled every minute'; return; }

  // An empty graph has several causes and they need different actions. The old message named only
  // one of them — "tag a port as WAN1/WAN2" — and kept saying it on devices where a port WAS
  // tagged and the sampler was failing every minute, which sent people to fix the wrong thing.
  h.textContent = 'No WAN traffic yet — checking why…';
  try {
    const s = await api('/devices/' + window._devId + '/sampler');
    if (!s.enabled) h.innerHTML = 'The telemetry sampler is switched off on this server (SAMPLER=off).';
    else if (!s.wan_tagged.length) h.innerHTML = 'No port is tagged as WAN — expand a port above and set its Role to WAN1.';
    else if (s.last && !s.last.ok) h.innerHTML = `<span style="color:var(--danger)">Sampling is failing:</span> ${esc(s.last.error)}
      <span class="sec-muted">· last tried ${esc(s.last.at)}</span>`;
    else if (!s.last) h.innerHTML = 'This device has not been sampled yet — the sampler runs once a minute.';
    else if (s.note) h.innerHTML = esc(s.note);
    else h.innerHTML = `Sampled ${esc(s.last.at)} across ${s.last.ifaces} interface(s), but none of them is tagged
      ${esc(s.wan_tagged.join(' or '))}. Check the port name on the tagged role.`;
  } catch { h.textContent = 'No WAN traffic yet.'; }
}
function fmtTs(ts, range) { const d = new Date(ts); return (range === '7d' || range === '60d') ? (d.getMonth() + 1) + '/' + d.getDate() : ('' + d.getHours()).padStart(2, '0') + ':' + ('' + d.getMinutes()).padStart(2, '0'); }
let _latChart = null;
async function setLatRange(range) {
  document.querySelectorAll('#latrng .segbtn').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  let rows = []; try { rows = await api('/devices/' + window._devId + '/latency?range=' + range); } catch {}
  const cv = $('#latchart'); if (!cv) return;
  if (_latChart) _latChart.destroy();
  _latChart = new Chart(cv, { type: 'line', data: { labels: rows.map(r => fmtTs(r.ts, range)), datasets: [{ label: 'ms', data: rows.map(r => r.ms), borderColor: '#7F77DD', backgroundColor: 'rgba(127,119,221,.12)', fill: true, tension: .35, pointRadius: 0, borderWidth: 2 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.parsed.y + ' ms' } } }, scales: { y: { beginAtZero: true, ticks: { callback: v => v + 'ms' } } } } });
}
const _portCharts = {};
async function togglePort(idx) {
  const panel = $('#pp' + idx), cv = $('#cv' + idx);
  const open = panel.style.display !== 'block';
  panel.style.display = open ? 'block' : 'none';
  if (cv) cv.classList.toggle('open', open);
  if (open && !panel.dataset.loaded) { panel.dataset.loaded = '1'; setPortRange(idx, '1h'); }
}
async function setPortRange(idx, range) {
  const name = window._devPorts[idx];
  document.querySelectorAll('#prng' + idx + ' .segbtn').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  let rows = []; try { rows = await api('/devices/' + window._devId + '/traffic?iface=' + encodeURIComponent(name) + '&range=' + range); } catch {}
  const cv = $('#pc' + idx); if (!cv) return;
  const mbps = v => Math.round(v / 1e4) / 100;
  if (_portCharts[idx]) _portCharts[idx].destroy();
  _portCharts[idx] = new Chart(cv, { type: 'line', data: { labels: rows.map(r => fmtTs(r.ts, range)), datasets: [
    { label: 'Download', data: rows.map(r => mbps(r.rx_bps)), borderColor: '#378ADD', backgroundColor: 'rgba(55,138,221,.12)', fill: true, tension: .35, pointRadius: 0, borderWidth: 2 },
    { label: 'Upload', data: rows.map(r => mbps(r.tx_bps)), borderColor: '#1D9E75', backgroundColor: 'rgba(29,158,117,.12)', fill: true, tension: .35, pointRadius: 0, borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.dataset.label + ': ' + c.parsed.y + ' Mbps' } } }, scales: { y: { beginAtZero: true, ticks: { callback: v => v + 'M' } } } } });
}
async function revealCreds(id) {
  const res = await api('/devices/' + id + '/reveal', { method: 'POST' });
  for (const [k, v] of Object.entries(res.credentials)) { const el = $('#cred-' + k); if (el) el.textContent = v; }
  toast('Revealed · logged to activity');
}

// ---------- Activity ----------
async function renderActivity() {
  const rows = await api('/audit');
  view().innerHTML = `<h1>Activity</h1><div class="card" style="margin-top:14px">${rows.map(r => `<div class="row">
    <i class="ti ti-${actIcon(r.action)} sec-muted"></i>
    <div style="flex:1;min-width:0"><div class="small"><b>${esc(r.actor)}</b> <span class="muted">(${esc(r.role)})</span> ${esc(r.action)} <span class="mono">${esc(r.target || '')}</span></div>
    ${r.details ? `<div class="small sec-muted">${esc(r.details)}</div>` : ''}</div><span class="small muted">${esc(r.ts)}</span></div>`).join('') || '<div class="row muted">No activity</div>'}</div>`;
}
function actIcon(a) { a = a || ''; if (a.includes('credential') || a.includes('access')) return 'key'; if (a === 'create') return 'plus'; if (a === 'edit') return 'edit'; if (a === 'delete') return 'trash'; if (a === 'note') return 'notes'; return 'point'; }

// ---------- Forms ----------
function field(label, name, val = '', opts = {}) {
  const t = opts.type || 'text';
  if (t === 'select') return `<div class="fld"><label class="fl">${label}</label><select name="${name}">${opts.options.map(o => `<option value="${esc(o.v ?? o)}" ${(o.v ?? o) == val ? 'selected' : ''}>${esc(o.l ?? o)}</option>`).join('')}</select></div>`;
  if (t === 'textarea') return `<div class="fld"><label class="fl">${label}</label><textarea name="${name}" rows="2">${esc(val)}</textarea></div>`;
  return `<div class="fld"><label class="fl">${label}</label><input name="${name}" type="${t}" value="${esc(val)}" placeholder="${esc(opts.ph || '')}" ${opts.mono ? 'style="font-family:var(--mono)"' : ''}/></div>`;
}
function collect(formSel) {
  const data = {}; view().querySelectorAll(formSel + ' [name]').forEach(el => { data[el.name] = el.value; });
  return data;
}

// Type-to-search dropdown. host = element to fill; items = [{v,l}]; writes a hidden input[name].
function attachSearch(host, items, name, value, placeholder, onChange) {
  if (!host) return;
  host.classList.add('ss');
  const cur = items.find(i => String(i.v) === String(value == null ? '' : value));
  host.innerHTML = `<input type="text" class="ss-input" placeholder="${esc(placeholder || 'Search…')}" value="${cur ? esc(cur.l) : ''}" autocomplete="off"/>
    <input type="hidden" name="${name}" value="${cur ? esc(String(cur.v)) : ''}"/>
    <div class="ss-list" style="display:none"></div>`;
  const input = host.querySelector('.ss-input'), hidden = host.querySelector('input[type=hidden]'), list = host.querySelector('.ss-list');
  const draw = (f) => {
    const q = (f || '').toLowerCase();
    const m = items.filter(i => i.l.toLowerCase().includes(q)).slice(0, 80);
    list.innerHTML = m.length ? m.map(i => `<div class="ss-opt" data-v="${esc(String(i.v))}">${esc(i.l)}</div>`).join('') : '<div class="ss-opt muted">No matches</div>';
  };
  input.addEventListener('focus', () => { draw(''); list.style.display = 'block'; });
  input.addEventListener('input', () => { hidden.value = ''; draw(input.value); list.style.display = 'block'; });
  list.addEventListener('mousedown', (e) => { const o = e.target.closest('.ss-opt'); if (!o || !o.dataset.v) return; hidden.value = o.dataset.v; input.value = o.textContent; list.style.display = 'none'; if (onChange) onChange(o.dataset.v); });
  input.addEventListener('blur', () => setTimeout(() => { list.style.display = 'none'; }, 150));
}

// Address autocomplete (OpenStreetMap via /api/geocode). Fills the address input + optional lat/lng fields.
function attachAddressSearch(host, opts) {
  if (!host) return;
  const { name, value = '', placeholder = 'Start typing an address…', latName, lngName } = opts;
  host.classList.add('ss');
  host.innerHTML = `<input type="text" class="ss-input" name="${name}" placeholder="${esc(placeholder)}" value="${esc(value)}" autocomplete="off"/>
    <div class="ss-list" style="display:none"></div>`;
  const input = host.querySelector('.ss-input'), list = host.querySelector('.ss-list');
  let timer = null, seq = 0;
  const setField = (n, v) => { if (!n) return; const el = view().querySelector('#f [name="' + n + '"]'); if (el && v != null) el.value = v; };
  const run = async (q) => {
    const my = ++seq;
    try {
      const r = await api('/geocode?q=' + encodeURIComponent(q));
      if (my !== seq) return;
      list._data = r;
      list.innerHTML = r.length ? r.map((i, idx) => `<div class="ss-opt" data-idx="${idx}">${esc(i.label)}</div>`).join('') : '<div class="ss-opt muted">No matches</div>';
      list.style.display = 'block';
    } catch { if (my === seq) { list.innerHTML = '<div class="ss-opt muted">Lookup failed</div>'; list.style.display = 'block'; } }
  };
  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearTimeout(timer);
    if (q.length < 3) { list.style.display = 'none'; return; }
    list.innerHTML = '<div class="ss-opt muted">Searching…</div>'; list.style.display = 'block';
    timer = setTimeout(() => run(q), 350);
  });
  list.addEventListener('mousedown', (e) => {
    const o = e.target.closest('.ss-opt'); if (!o || o.dataset.idx == null) return;
    const item = (list._data || [])[+o.dataset.idx]; if (!item) return;
    input.value = item.label;
    setField(latName, item.lat); setField(lngName, item.lon);
    list.style.display = 'none';
  });
  input.addEventListener('blur', () => setTimeout(() => { list.style.display = 'none'; }, 150));
}

async function formCustomer(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let a = { name: '', account_number: '', status: 'Active', billing_address: '', notes: '' };
  if (q.id) a = await api('/accounts/' + q.id);
  window._carriers = await api('/carriers').catch(() => []);
  view().innerHTML = `<div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit' : 'Add'} account</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="fld">
        <label class="fl" style="display:flex;justify-content:space-between;align-items:center">Carrier
          <label class="small sec-muted" style="font-weight:400;cursor:pointer"><input type="checkbox" id="newCarrier" onchange="toggleNewCarrier()" style="width:auto"> New carrier</label></label>
        <select id="acctCarrier" name="carrier_id">
          <option value="">— none —</option>
          ${(window._carriers || []).map(c => `<option value="${c.id}" ${String(a.carrier_id) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <input id="newCarrierName" style="display:none;margin-top:6px" placeholder="Carrier name, e.g. T-Mobile" />
        <div class="help">The company this account is with — Cox, Verizon, AT&amp;T. One carrier, many accounts.</div>
      </div>
      ${field('Account name', 'name', a.name, { ph: 'e.g. Acme Logistics' })}
      <div class="grid2">${field('Account number', 'account_number', a.account_number, { mono: true })}
      ${field('Status', 'status', a.status, { type: 'select', options: ['Active', 'Prospect', 'Suspended', 'Closed'] })}</div>
      ${field('Account base monthly cost (P&L)', 'monthly_cost', a.monthly_cost != null ? a.monthly_cost : '', { ph: 'what this account costs you /mo (excl. sub-accounts)' })}
      ${field('Account PIN', 'pin', '', { mono: true, ph: q.id ? 'unchanged' : 'NOC/Admin only' })}
      ${q.id ? '<div class="help">Add sub-accounts (each with its own PIN, status &amp; monthly cost) from the account page after saving.</div>' : '<div class="help">Save the account first, then add its sub-accounts from the account page.</div>'}
      <div class="grid2">${field('Account email', 'email', a.email, { type: 'email', ph: 'login email / contact' })}
      ${field('Portal login URL', 'portal_url', a.portal_url, { ph: 'https://portal.carrier.com/login' })}</div>
      ${field('Account / portal password', 'portal_password', '', { mono: true, ph: q.id ? 'unchanged · NOC/Admin only' : 'NOC/Admin only' })}
      ${field('Security questions & answers', 'security_questions', a.security_questions || '', { type: 'textarea', ph: q.id && a.has_security_questions ? 'unchanged — type to replace' : 'e.g. First pet? Fluffy · City born? Dallas' })}
      <div class="fld"><label class="fl">Billing address</label><div id="ss-baddr"></div></div>
      ${field('Notes', 'notes', a.notes, { type: 'textarea' })}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveCustomer(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
  attachAddressSearch($('#ss-baddr'), { name: 'billing_address', value: a.billing_address || '', placeholder: 'Start typing an address…' });
}
async function saveCustomer(id) {
  const d = collect('#f');
  try { d.carrier_id = await resolveCarrier(); } catch (e) { toast(e.message); return; }
  if (id) { await api('/accounts/' + id, { method: 'PUT', body: JSON.stringify(d) }); await refreshMeta(); location.hash = '#/account/' + id; }
  else { const r = await api('/accounts', { method: 'POST', body: JSON.stringify(d) }); await refreshMeta(); location.hash = '#/account/' + r.id; }
  toast('Saved');
}

async function formSite(q) {
  let s = { name: '', service_address: '', status: 'Active', current_mgmt_ip: '', current_public_ip: '' };
  if (q.id) s = await api('/sites/' + q.id);
  const custs = await api('/customers');
  const custOpts = custs.map(c => ({ v: c.id, l: c.name + (c.account_names ? ' · ' + c.account_names : '') }));
  await refreshMeta();          // a picker must never be built from a list cached at sign-in
  const accOpts = META.accounts.map(a => ({ v: a.id, l: a.name }));
  const preCust = q.customer || (s.customer && s.customer.id) || s.customer_id || '';
  view().innerHTML = `<div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit' : 'Add'} site</h1>
    <div class="card" style="margin-top:14px;padding:16px;overflow:visible" id="f">
      ${custChainHtml({ allowNew: isPriv() && !q.id })}
      <div class="fld"><label class="fl">Served by account <span class="small sec-muted" style="font-weight:400">· optional, defaults to the customer's primary</span></label><div id="ss-siteacct"></div></div>
      <div class="fld"><label class="fl">Sub-account <span class="small sec-muted" style="font-weight:400">· optional</span></label><select id="ss-subacct" name="subaccount_id"><option value="">— none —</option></select></div>
      ${field('Site name', 'name', s.name, { ph: 'e.g. Riverside Office' })}
      <div class="fld"><label class="fl">Service address</label><div id="ss-saddr"></div><div id="ss-addrmatch"></div></div>
      <div class="grid2">${field('Latitude', 'lat', s.lat || '', { mono: true })}${field('Longitude', 'lng', s.lng || '', { mono: true })}</div>
      <div class="grid2">${field('Status', 'status', s.status, { type: 'select', options: ['Active', 'Provisioning', 'Suspended', 'Cancelled'] })}
      ${field('Current public IP', 'current_public_ip', s.current_public_ip, { mono: true })}</div>
      ${field('Current management IP', 'current_mgmt_ip', s.current_mgmt_ip, { mono: true })}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveSite(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
  attachCustChain(custOpts, accOpts, preCust, onSiteCustomerPick);
  attachSearch($('#ss-siteacct'), accOpts, 'site_account_id', (s.account && s.account.id) || '', 'Search account…', () => loadSiteSubaccounts());
  attachAddressSearch($('#ss-saddr'), { name: 'service_address', value: s.service_address || '', latName: 'lat', lngName: 'lng', placeholder: 'Street, city, state (optional if GPS)' });
  // Warn about an existing site at this address before a duplicate is created, not after.
  {
    const addrInput = $('#ss-saddr').querySelector('input');
    const check = debounce(() => siteAddrCheck(addrInput.value, 'ss-addrmatch'), 400);
    addrInput.addEventListener('input', check);
    addrInput.addEventListener('change', check);
    if (!q.id && s.service_address) check();
  }
  window._siteDefaultAcct = (s.account && s.account.id) || '';
  window._sitePreSub = s.subaccount_id || '';
  if (preCust && !window._siteDefaultAcct) onSiteCustomerPick(preCust); else loadSiteSubaccounts();
}
async function onSiteCustomerPick(customerId) {
  try { const c = await api('/customers/' + customerId); window._siteDefaultAcct = (c.accounts && c.accounts[0] && c.accounts[0].id) || ''; }
  catch { window._siteDefaultAcct = ''; }
  loadSiteSubaccounts();
}
async function loadSiteSubaccounts() {
  const sel = $('#ss-subacct'); if (!sel) return;
  const explicit = (view().querySelector('#f [name=site_account_id]') || {}).value;
  const acctId = explicit || window._siteDefaultAcct;
  if (!acctId) { sel.innerHTML = '<option value="">— none —</option>'; return; }
  let subs = []; try { subs = await api('/accounts/' + acctId + '/subaccounts'); } catch {}
  const pre = window._sitePreSub;
  sel.innerHTML = '<option value="">— none —</option>' + subs.map(s => `<option value="${s.id}" ${String(pre) === String(s.id) ? 'selected' : ''}>${esc(s.name)}${s.status && s.status !== 'active' ? ' (' + esc(s.status) + ')' : ''}</option>`).join('');
}
/**
 * The "pick a customer, or make one" control, shared by the site form and the device form.
 *
 * A site cannot exist without a customer, and a customer cannot exist without an account — so
 * anyone creating a site for someone new has to walk three levels back. The site form grew that
 * chain; the device form did not, which left a dead end: adding a router straight from ZeroTier
 * to a brand-new customer was impossible without abandoning the form and starting elsewhere.
 *
 * One implementation, used by both, so they cannot drift apart again. The ids are fixed rather
 * than prefixed because only one form is ever on screen at a time.
 */
function custChainHtml({ label = 'Customer', allowNew = true } = {}) {
  return `<div class="fld">
    <label class="fl" style="display:flex;justify-content:space-between;align-items:center">${label}
      ${allowNew
        ? `<label class="small sec-muted" style="font-weight:400;cursor:pointer"><input type="checkbox" id="newCust" onchange="toggleNewCust()" style="width:auto"> New customer</label>`
        : ''}</label>
    <div id="ss-customer"></div>
    ${allowNew ? '' : '<div class="help">Only NOC and admin can create a customer.</div>'}
    <div id="newCustBox" style="display:none;margin-top:10px;padding:12px;border:.5px solid var(--border);border-radius:8px;background:var(--surface)">
      ${field('Customer name', 'nc_name', '', { ph: 'e.g. Riverside Logistics' })}
      <div class="fld">
        <label class="fl" style="display:flex;justify-content:space-between;align-items:center">Account
          <label class="small sec-muted" style="font-weight:400;cursor:pointer"><input type="checkbox" id="newAcct" onchange="toggleNewAccount()" style="width:auto"> New account</label></label>
        <div id="ss-account"></div>
        <div id="newAcctBox" style="display:none">
          ${field('Account name', 'na_name', '', { ph: 'e.g. Acme Brokerage' })}
          <div class="grid2">${field('Account number', 'na_account_number', '', { mono: true })}${field('Status', 'na_status', 'Active', { type: 'select', options: ['Active', 'Prospect', 'Suspended', 'Closed'] })}</div>
        </div>
      </div>
    </div>
  </div>`;
}

/** Wire the two pickers inside custChainHtml. Call after the markup is in the DOM. */
function attachCustChain(custOpts, accOpts, preCust = '', onPick = null) {
  attachSearch($('#ss-customer'), custOpts, 'customer_id', preCust, 'Search customer…', onPick);
  attachSearch($('#ss-account'), accOpts, 'account_id', '', 'Search account…');
}

/**
 * Turn whatever the chain control holds into a customer id, creating what is missing.
 *
 * Returns the id, or throws with a message meant for a toast. Creates the account first, because
 * a customer with no account cannot own a site and the server will refuse it.
 */
async function resolveCustomerChain(d) {
  const newCust = $('#newCust') && $('#newCust').checked;
  if (!newCust) {
    if (!d.customer_id) throw new Error('Pick a customer');
    return d.customer_id;
  }
  if (!d.nc_name) throw new Error('Enter the new customer name');

  let accountId = d.account_id;
  if ($('#newAcct') && $('#newAcct').checked) {
    if (!d.na_name) throw new Error('Enter the new account name');
    try {
      const a = await api('/accounts', { method: 'POST', body: JSON.stringify({ name: d.na_name, account_number: d.na_account_number, status: d.na_status }) });
      accountId = a.id;
    } catch (e) { throw new Error('Account: ' + e.message); }
  }
  if (!accountId) throw new Error('Pick an account for the new customer, or tick "New account"');

  try {
    const c = await api('/customers', { method: 'POST', body: JSON.stringify({ account_ids: [accountId], name: d.nc_name }) });
    await refreshMeta();     // the new account must appear in pickers built later in this session
    return c.id;
  } catch (e) { throw new Error('Customer: ' + e.message); }
}

/** Field names the chain uses internally; strip them before the payload goes to the server. */
const CUST_CHAIN_FIELDS = ['nc_name', 'na_name', 'na_account_number', 'na_status'];

function toggleNewCust() {
  const on = $('#newCust').checked;
  $('#newCustBox').style.display = on ? 'block' : 'none';
  $('#ss-customer').style.display = on ? 'none' : 'block';
}
function toggleNewAccount() {
  const on = $('#newAcct').checked;
  $('#newAcctBox').style.display = on ? 'block' : 'none';
  $('#ss-account').style.display = on ? 'none' : 'block';
}
async function saveSite(id) {
  const d = collect('#f');
  const newCust = $('#newCust') && $('#newCust').checked;
  try { d.customer_id = await resolveCustomerChain(d); } catch (e) { toast(e.message); return; }
  if (!d.name) { toast('Enter a site name'); return; }
  // serving account: the new-customer flow already set d.account_id; otherwise use the optional
  // override (the server defaults to the customer's primary account).
  if (!newCust) d.account_id = d.site_account_id || '';
  if (!d.account_id) delete d.account_id;
  [...CUST_CHAIN_FIELDS, 'site_account_id'].forEach(k => delete d[k]);
  try {
    if (id) { await api('/sites/' + id, { method: 'PUT', body: JSON.stringify(d) }); location.hash = '#/site/' + id; }
    else { const r = await api('/sites', { method: 'POST', body: JSON.stringify(d) }); location.hash = '#/site/' + r.id; }
    toast('Saved');
  } catch (e) { toast(e.message); }
}

async function formDevice(q) {
  let d = { name: '', status: 'Deployed', management_mode: 'platform', mgmt_overlay: 'WireGuard', ownership: 'us', account_status: 'active', online: 1 };
  if (q.id) d = await api('/devices/' + q.id);
  if (!q.id) { // prefill from a ZeroTier member ("Add to site")
    if (q.zt) { d.zt_node_id = q.zt; d.mgmt_overlay = 'ZeroTier'; }
    if (q.name) d.name = q.name;
    if (q.ip) d.mgmt_address = q.ip;
  }
  window._carriers = await api('/carriers').catch(() => []);
  // Kept as its own list rather than reusing META.models, because the platform lookup below needs
  // the full row and this one carries only the label.
  const modelRows = await api('/models');
  const modelOpts = modelRows.map(m => ({ v: m.id, l: m.manufacturer + ' ' + m.model }));
  const siteOpts = (await api('/sites')).map(s => ({ v: s.id, l: s.name }));
  const popOpts = (await api('/pops')).map(p => ({ v: p.id, l: 'POP · ' + p.name }));
  const custOpts = (await api('/customers')).map(c => ({ v: c.id, l: c.name + (c.account_names ? ' · ' + c.account_names : '') }));
  await refreshMeta();          // a picker must never be built from a list cached at sign-in
  const accOpts = META.accounts.map(a => ({ v: a.id, l: a.name }));
  const subAll = await api('/subaccounts').catch(() => []);
  const subGroups = {}; subAll.forEach(s => { (subGroups[s.account_name] = subGroups[s.account_name] || []).push(s); });
  const subOptsHtml = '<option value="">— none —</option>' + Object.keys(subGroups).map(acc => `<optgroup label="${esc(acc)}">${subGroups[acc].map(s => `<option value="${s.id}" ${String(d.owner_subaccount_id) === String(s.id) ? 'selected' : ''}>${esc(s.name)}${s.status && s.status !== 'active' ? ' (' + esc(s.status) + ')' : ''}</option>`).join('')}</optgroup>`).join('');
  view().innerHTML = `<div class="crumb" onclick="history.back()"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit' : 'Add'} hardware</h1>
    <div class="card" style="margin-top:14px;padding:16px;overflow:visible" id="f">
      ${field('Device name', 'name', d.name, { ph: 'e.g. Edge Router' })}
      <div class="fld"><label class="fl">Management mode</label><div class="seg">
        <button type="button" class="segbtn ${d.management_mode !== 'provider' ? 'on' : ''}" id="mm-plat" onclick="setMM('platform')"><i class="ti ti-settings-automation"></i> Platform-managed</button>
        <button type="button" class="segbtn ${d.management_mode === 'provider' ? 'on' : ''}" id="mm-prov" onclick="setMM('provider')"><i class="ti ti-building-broadcast-tower"></i> Provider-managed</button>
      </div><input type="hidden" name="management_mode" value="${d.management_mode}"/></div>
      <div class="grid2"><div class="fld"><label class="fl">Model</label><div id="ss-model"></div></div>
      ${field('Status', 'status', d.status, { type: 'select', options: ['Deployed', 'In stock', 'Spare', 'RMA', 'Retired'] })}</div>
      <div class="grid2">${field('Serial number', 'serial', d.serial, { mono: true })}${field('MAC address', 'mac', d.mac, { mono: true })}</div>

      <div id="provExtra" style="display:${d.management_mode === 'provider' ? 'block' : 'none'}">
        <div class="grid2">${field('HFC MAC', 'hfc_mac', d.hfc_mac, { mono: true })}${field('Purchased from', 'purchased_from', d.purchased_from)}</div>
      </div>

      <div class="box"><label class="fl">Ownership</label><div class="seg" style="margin-bottom:10px">
        <button type="button" class="segbtn ${d.ownership === 'us' ? 'on' : ''}" id="ow-us" onclick="setOwn('us')">Us</button>
        <button type="button" class="segbtn ${d.ownership === 'carrier' ? 'on' : ''}" id="ow-carrier" onclick="setOwn('carrier')">Carrier</button>
        <button type="button" class="segbtn ${d.ownership === 'distributor' ? 'on' : ''}" id="ow-distributor" onclick="setOwn('distributor')">Distributor</button>
      </div><input type="hidden" name="ownership" value="${d.ownership}"/>
      <div class="grid2">
        <div class="fld">
          <label class="fl" style="display:flex;justify-content:space-between;align-items:center">Carrier / distributor
            <label class="small sec-muted" style="font-weight:400;cursor:pointer"><input type="checkbox" id="devNewCarrier" onchange="toggleDevCarrier()" style="width:auto"> New</label></label>
          <select id="devCarrier" name="carrier_id">
            <option value="">— none —</option>
            ${(window._carriers || []).map(c => `<option value="${c.id}" ${String(d.carrier_id) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          <input id="devNewCarrierName" style="display:none;margin-top:6px" placeholder="Carrier name, e.g. Granite" />
          ${d.owner_org && !d.carrier_id ? `<div class="help" style="color:var(--warning)">Previously typed as “${esc(d.owner_org)}” — pick it from the list so it links to the carrier.</div>` : ''}
        </div>
        ${field('Account number', 'account_number', d.account_number, { mono: true })}</div>
      <div class="fld"><label class="fl">Sub-account <span class="small sec-muted" style="font-weight:400">· pick from an account's sub-accounts</span></label>
        <select name="owner_subaccount_id">${subOptsHtml}</select></div>
      <div class="grid2">${field('Account (free text)', 'owner_account', d.owner_account, { mono: true, ph: 'if not linked above' })}${field('Sub-account (free text)', 'owner_sub_account', d.owner_sub_account, { mono: true, ph: 'if not linked above' })}</div>
      <div class="help">This is the carrier/distributor account the hardware sits on — not the customer. Link to a managed sub-account above, or type the account/sub-account free-text. Always recorded, even for gear we own.</div>
      </div>

      <div id="platExtra" style="display:${d.management_mode === 'provider' ? 'none' : 'block'}">
        <div class="fld"><label class="fl">Operating system</label>
          <select class="inp" name="platform" id="platformSel" onchange="platformChanged()">
            ${(META.platforms || []).map(p => `<option value="${esc(p.key)}" ${(d.platform || 'routeros') === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
          </select>
          <div class="help" id="platformHelp"></div>
        </div>
        <div class="fld"><label class="fl">Management overlay</label><div class="seg" style="max-width:360px">
          <button type="button" class="segbtn ${d.mgmt_overlay !== 'ZeroTier' ? 'on' : ''}" id="ov-WireGuard" onclick="setOv('WireGuard')"><i class="ti ti-shield-lock"></i> WireGuard</button>
          <button type="button" class="segbtn ${d.mgmt_overlay === 'ZeroTier' ? 'on' : ''}" id="ov-ZeroTier" onclick="setOv('ZeroTier')"><i class="ti ti-network"></i> ZeroTier</button>
        </div><input type="hidden" name="mgmt_overlay" value="${d.mgmt_overlay || 'WireGuard'}"/></div>
        ${field('Management IP', 'mgmt_address', d.mgmt_address, { mono: true, ph: 'auto-set when provisioned' })}
        ${field('ZeroTier node ID (if using ZeroTier)', 'zt_node_id', d.zt_node_id, { mono: true, ph: '10-hex node id' })}
        <div class="box"><div class="small" style="font-weight:500;margin-bottom:8px"><i class="ti ti-key"></i> Credentials</div>
        <div class="grid2">${field('Admin username', 'admin_username', d.admin_username || 'admin', { mono: true })}${isPriv() ? field('Admin password', 'admin_password', '', { ph: q.id ? 'unchanged' : '' }) : ''}</div>
        <div class="grid2">${field('Tech username', 'tech_username', d.tech_username)}${field('Tech password', 'tech_password', '', { ph: q.id ? 'unchanged' : '' })}</div>
        ${field('Factory password', 'factory_password', '', { ph: q.id ? 'unchanged' : '' })}
        <div class="help" id="credHelp">The admin login is what polls the device for its live ports.</div></div>
      </div>

      <div id="deployBox" class="box" style="display:${d.status === 'Deployed' ? 'block' : 'none'}">
        <label class="fl"><i class="ti ti-map-pin"></i> Deploy to</label>
        <div class="seg" style="margin-bottom:10px">
          <button type="button" class="segbtn ${d.assigned_type !== 'pop' ? 'on' : ''}" id="dt-site" onclick="setDest('site')"><i class="ti ti-home"></i> Client site</button>
          <button type="button" class="segbtn ${d.assigned_type === 'pop' ? 'on' : ''}" id="dt-pop" onclick="setDest('pop')"><i class="ti ti-server-2"></i> POP site</button>
        </div>
        <input type="hidden" name="assigned_type" value="${d.assigned_type || 'site'}"/>
        <div id="destSite" style="display:${d.assigned_type === 'pop' ? 'none' : 'block'}">
          <div style="display:flex;justify-content:space-between;align-items:center"><label class="fl">Client site</label>
            <label class="small sec-muted" style="font-weight:400;cursor:pointer"><input type="checkbox" id="newSite" onchange="toggleNewSite()" style="width:auto"> New site</label></div>
          <div id="ss-site"></div>
          <div id="newSiteBox" style="display:none;margin-top:8px;padding:12px;border:.5px solid var(--border);border-radius:8px;background:var(--surface)">
            ${field('Site name', 'ns_name', '', { ph: 'e.g. Riverside Office' })}
            <!-- An address, not just a name. A site created without one never appears on the map,
                 never matches an existing building when a second tenant is added, and cannot be
                 found by address search — which quietly undoes the MDU handling everywhere else. -->
            <div class="fld"><label class="fl">Service address</label><div id="ss-nsaddr"></div><div id="ss-nsmatch"></div></div>
            ${custChainHtml({ allowNew: isPriv() })}
          </div>
        </div>
        <div id="destPop" style="display:${d.assigned_type === 'pop' ? 'block' : 'none'}"><label class="fl">POP site</label><div id="ss-pop"></div></div>
      </div>

      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveDevice(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  $('select[name=status]').addEventListener('change', e => { $('#deployBox').style.display = e.target.value === 'Deployed' ? 'block' : 'none'; });
  platformChanged();   // describe the selected OS straight away, not only after it is changed

  // Picking a model sets the operating system, because the model usually determines it — a Katalyst
  // Spark is OpenWrt, a hEX S is RouterOS. Without this the field is correct but nobody fills it in,
  // and the device silently gets polled as a MikroTik.
  //
  // Only ever a default: an explicit choice is never overwritten (`_platformTouched`), and neither
  // is the existing value on a device being edited. Hardware that ships stock firmware carries no
  // hint at all, because a Linksys WRT chassis runs three different operating systems depending on
  // what somebody flashed onto it, and a confident wrong answer is worse than none.
  // An existing device already has an answer — somebody set it, or Identify confirmed it — so
  // changing the model on an edit must not quietly reassign how it is polled.
  window._platformTouched = !!q.id;
  const sel = $('#platformSel');
  if (sel) sel.addEventListener('change', () => { window._platformTouched = true; });
  attachSearch($('#ss-model'), modelOpts, 'model_id', d.model_id, 'Search manufacturer / model…', (id) => {
    if (window._platformTouched || !sel) return;
    const m = modelRows.find(x => String(x.id) === String(id));
    if (!m || !m.default_platform) return;
    sel.value = m.default_platform;
    platformChanged();
    const hint = $('#platformHelp');
    if (hint) hint.innerHTML = `<b>Set from the model.</b> ` + hint.innerHTML;
  });
  attachSearch($('#ss-site'), siteOpts, 'assigned_site_id', d.assigned_site_id, 'Search client site…');
  attachSearch($('#ss-pop'), popOpts, 'assigned_pop_id', d.assigned_pop_id, 'Search POP…');
  attachCustChain(custOpts, accOpts, '');
  attachAddressSearch($('#ss-nsaddr'), { name: 'ns_service_address', latName: 'ns_lat', lngName: 'ns_lng',
    placeholder: 'Street, city, state' });
  {
    // Same duplicate warning the site form gives: catching "this building already exists" before
    // the second tenant creates a second site is the whole point of address matching.
    const addrInput = $('#ss-nsaddr').querySelector('input');
    const check = debounce(() => siteAddrCheck(addrInput.value, 'ss-nsmatch'), 400);
    addrInput.addEventListener('input', check);
    addrInput.addEventListener('change', check);
  }
}
function toggleNewSite() {
  const on = $('#newSite').checked;
  $('#newSiteBox').style.display = on ? 'block' : 'none';
  $('#ss-site').style.display = on ? 'none' : 'block';
}
/**
 * Say what the messaging settings will ACTUALLY do, not whether the fields are filled in.
 *
 * RCS carrier approval runs 8–16 weeks, and throughout it everything falls back to SMS. That is
 * the system working, not failing, and the settings page has to say so — otherwise somebody spends
 * a month believing the integration is broken.
 */
function describeRcs(s) {
  const el = document.getElementById('rcsHelp'); if (!el) return;
  if (!s.twilio_messaging_service_sid && !s.twilio_sms_from) {
    el.textContent = 'No SMS sender configured — texts cannot be sent.';
  } else if (!s.twilio_messaging_service_sid) {
    el.innerHTML = `Sending plain SMS from <span class="mono">${esc(s.twilio_sms_from)}</span>. For branded, verified
      messages on iPhone and Android, create a Twilio Messaging Service with an RCS sender and put its SID above.`;
  } else {
    const fb = s.twilio_rcs_fallback_from || s.twilio_sms_from;
    el.innerHTML = `<b>RCS enabled.</b> Twilio will use RCS where the recipient supports it and fall back to SMS
      ${fb ? `from <span class="mono">${esc(fb)}</span>` : 'automatically'} where they do not.
      <span class="sec-muted">Until carrier approval completes everything falls back to SMS — that is working, not broken.</span>`;
  }
}

function setMM(m) { $('input[name=management_mode]').value = m; $('#mm-plat').classList.toggle('on', m === 'platform'); $('#mm-prov').classList.toggle('on', m === 'provider'); $('#provExtra').style.display = m === 'provider' ? 'block' : 'none'; $('#platExtra').style.display = m === 'provider' ? 'none' : 'block'; }
function setOwn(o) { $('input[name=ownership]').value = o; ['us', 'carrier', 'distributor'].forEach(x => $('#ow-' + x).classList.toggle('on', x === o)); }
function setOv(o) { $('input[name=mgmt_overlay]').value = o; ['WireGuard', 'ZeroTier'].forEach(x => $('#ov-' + x).classList.toggle('on', x === o)); }

/**
 * Say, on the form itself, what choosing this operating system will mean.
 *
 * The alternative is that someone picks DD-WRT, saves, and only then discovers the WiFi card has
 * vanished from the device page — with nothing to explain why. Stating it here turns a surprise
 * into a decision.
 */
function platformChanged() {
  const sel = $('#platformSel'); if (!sel) return;
  const p = (META.platforms || []).find(x => x.key === sel.value);
  const help = $('#platformHelp'), cred = $('#credHelp');
  if (!p) return;
  const nice = {
    identity: 'model and version', interfaces: 'ports and addresses', traffic: 'traffic graphs',
    dhcpRead: 'DHCP leases', dhcpWrite: 'lease editing', wifiRead: 'WiFi status',
    wifiWrite: 'WiFi editing', wifiClients: 'WiFi clients', logRead: 'system log',
    blocklistPush: 'threat blocklist', configBackup: 'config backups', firmware: 'firmware upgrades',
    reboot: 'reboot', wireguardPush: 'WireGuard provisioning'
  };
  if (!p.caps.length) {
    help.innerHTML = `<span class="sec-muted">Inventory only — this device will not be polled, and none of the live cards will appear on its page.</span>`;
  } else {
    help.innerHTML = `Reached over <b>${esc(p.transport)}</b>. Available: ${p.caps.map(c => esc(nice[c] || c)).join(', ')}.`;
  }
  if (cred) {
    cred.textContent = p.key === 'openwrt'
      ? 'OpenWrt logs in as root. The admin username and password are what the ubus or SSH session uses.'
      : p.key === 'ddwrt'
        ? 'DD-WRT is reached over SSH, which is off by default — enable it under Services → Secure Shell before this will work.'
        : 'The admin login is what polls the device for its live ports.';
  }

  // Move the admin username to this platform's account, unless somebody has typed their own.
  //
  // The form used to pre-fill "admin" for everything, which is right for RouterOS and wrong for
  // OpenWrt, where it is root. The result was the worst kind of failure: Identify logged in as root
  // and reported the device correctly, then every poll authenticated as admin and was rejected — two
  // parts of the same screen disagreeing about who to be.
  const u = view().querySelector('#f [name=admin_username]');
  if (u) {
    const DEFAULTS = { routeros: 'admin', openwrt: 'root', ddwrt: 'root' };
    const isUntouched = Object.values(DEFAULTS).includes(u.value) || !u.value.trim();
    if (isUntouched && DEFAULTS[p.key]) u.value = DEFAULTS[p.key];
  }
}
function setDest(t) { $('input[name=assigned_type]').value = t; $('#dt-site').classList.toggle('on', t === 'site'); $('#dt-pop').classList.toggle('on', t === 'pop'); $('#destSite').style.display = t === 'site' ? 'block' : 'none'; $('#destPop').style.display = t === 'pop' ? 'block' : 'none'; }
async function saveDevice(id) {
  const d = collect('#f');
  d.online = 1;
  if (!d.name) { toast('Enter a device name'); return; }
  // Carrier: either an existing one or a new one typed inline. owner_org is kept in step so the
  // older free-text field and reports built on it still read correctly.
  try {
    d.carrier_id = await resolveDevCarrier();
    const c = (window._carriers || []).find(x => String(x.id) === String(d.carrier_id));
    if (c) d.owner_org = c.name;
  } catch (e) { toast(e.message); return; }
  // Inline "New site": create the site (under a customer) first, then assign this device to it
  const newSite = $('#newSite') && $('#newSite').checked;
  if (d.status === 'Deployed' && d.assigned_type === 'site' && newSite) {
    if (!d.ns_name) { toast('Enter the new site name'); return; }
    // The whole chain, in dependency order: account, then customer, then site. Any of the three
    // can be brand new — which is the case that used to dead-end when adding a router straight
    // from ZeroTier for someone not yet in the system.
    let customerId;
    try { customerId = await resolveCustomerChain(d); } catch (e) { toast(e.message); return; }
    try {
      const site = await api('/sites', { method: 'POST', body: JSON.stringify({
        name: d.ns_name, customer_id: customerId,
        service_address: d.ns_service_address || null,
        lat: d.ns_lat || null, lng: d.ns_lng || null
      }) });
      d.assigned_site_id = site.id;
    } catch (e) { toast('Site: ' + e.message); return; }
  }
  ['ns_name', 'ns_service_address', 'ns_lat', 'ns_lng', 'customer_id', 'account_id', ...CUST_CHAIN_FIELDS]
    .forEach(k => delete d[k]);
  // Normalize empty optional/FK fields so SQLite doesn't choke
  ['model_id', 'assigned_site_id', 'assigned_pop_id', 'controller_id'].forEach(k => { if (d[k] === '') d[k] = null; });
  if (d.status !== 'Deployed') { d.assigned_type = null; d.assigned_site_id = null; d.assigned_pop_id = null; }
  else if (d.assigned_type === 'site') d.assigned_pop_id = null;
  else if (d.assigned_type === 'pop') d.assigned_site_id = null;
  try {
    if (id) { await api('/devices/' + id, { method: 'PUT', body: JSON.stringify(d) }); location.hash = '#/device/' + id; }
    else { const r = await api('/devices', { method: 'POST', body: JSON.stringify(d) }); location.hash = '#/device/' + r.id; }
    toast('Saved');
  } catch (e) { toast(e.message); }
}

// ---------- Users (admin) ----------
async function renderUsers() {
  if (!isAdmin()) { view().innerHTML = '<div class="card" style="padding:20px">Admin only.</div>'; return; }
  const users = await api('/users');
  // Active people first; deactivated accounts stay listed (their names are on the history) but last.
  users.sort((a, b) => (b.active - a.active) || String(a.name || a.email).localeCompare(String(b.name || b.email)));
  const rows = users.map(u => `<div class="row" style="${u.active ? '' : 'opacity:.6'}">
    <div class="av">${initials(u.name || u.email)}</div>
    <div style="flex:1;min-width:0"><div>${esc(u.name || '—')} ${u.id === CURRENT_USER.id ? '<span class="muted small">(you)</span>' : ''}</div><div class="small sec-muted">${esc(u.email)}</div></div>
    <span class="roletag">${esc(u.role)}</span>
    ${u.active ? '' : '<span class="pill s-down"><span class="dot" style="background:var(--danger)"></span>deactivated</span>'}
    <a class="btn sm" href="#/users/${u.id}/edit" title="Edit name, email, role or password"><i class="ti ti-edit"></i> Edit</a>
    ${u.id === CURRENT_USER.id ? '' : (u.active
      ? `<button class="btn sm" onclick="setUserActive(${u.id}, 0, ${esc(JSON.stringify(u.email))})" title="Stop this person signing in. Their history stays."><i class="ti ti-user-off"></i> Deactivate</button>`
      : `<button class="btn sm" onclick="setUserActive(${u.id}, 1, ${esc(JSON.stringify(u.email))})" title="Let this person sign in again"><i class="ti ti-user-check"></i> Reactivate</button>`)}
  </div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Users</h1><a class="btn" href="#/users/new"><i class="ti ti-plus"></i> Add user</a></div>
    <div class="card" style="margin-top:14px">${rows}</div>
    <div class="help">Roles — <b>admin</b>: manage users + everything; <b>noc</b>: full detail incl. credentials; <b>field</b>/<b>support</b>: simplified, tech account only.</div>`;
}
async function formUser(q) {
  if (!isAdmin()) { view().innerHTML = '<div class="card" style="padding:20px">Admin only.</div>'; return; }
  let u = { name: '', email: '', role: 'support', active: 1 };
  if (q.id) u = (await api('/users')).find(x => x.id == q.id) || u;
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/users'"><i class="ti ti-chevron-left"></i> Users</div>
    <h1>${q.id ? 'Edit' : 'Add'} user</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      ${field('Name', 'name', u.name, { ph: 'Full name' })}
      ${field('Email (used to sign in)', 'email', u.email, { type: 'email' })}
      ${field('Role', 'role', u.role, { type: 'select', options: [{ v: 'admin', l: 'Admin' }, { v: 'noc', l: 'NOC' }, { v: 'field', l: 'Field tech' }, { v: 'support', l: 'Support tech' }] })}
      ${field(q.id ? 'New password (leave blank to keep)' : 'Password', 'password', '', { type: 'password' })}
      ${q.id && u.id !== CURRENT_USER.id ? `<div class="fld"><label class="fl">Can sign in</label>${selBool('active', u.active)}</div>` : ''}
      ${q.id && u.id === CURRENT_USER.id ? '<div class="help">This is your account. If you change the email, sign in with the new one next time.</div>' : ''}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveUser(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
}
function selBool(name, val) { return `<select name="${name}"><option value="1" ${val ? 'selected' : ''}>Active</option><option value="0" ${val ? '' : 'selected'}>Deactivated — cannot sign in</option></select>`; }
async function saveUser(id) {
  const d = collect('#f');
  if (d.active !== undefined) d.active = Number(d.active);
  try {
    if (id) { await api('/users/' + id, { method: 'PUT', body: JSON.stringify(d) }); }
    else { await api('/users', { method: 'POST', body: JSON.stringify(d) }); }
    toast('Saved'); location.hash = '#/users';
  } catch (e) { toast(e.message); }
}
async function setUserActive(id, active, email) {
  if (!active && !confirm(`Deactivate ${email}?\n\nThey are signed out now and cannot sign in again. Everything they did stays on record, and you can reactivate them later.`)) return;
  try { await api('/users/' + id, { method: 'PUT', body: { active } }); toast(active ? 'Reactivated' : 'Deactivated'); renderUsers(); } catch (e) { toast(e.message); }
}

// ---------- Device model catalog (NOC/Admin) ----------
function selYesNo(name, val) { return `<select name="${name}"><option value="1" ${val ? 'selected' : ''}>Yes</option><option value="0" ${val ? '' : 'selected'}>No</option></select>`; }
async function renderModels() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const models = await api('/models');
  const rows = models.map(m => `<div class="row">
    <i class="ti ti-${iconFor(m.device_type)} sec-muted"></i>
    <div style="flex:1;min-width:0"><div>${esc(m.manufacturer)} ${esc(m.model)}</div>
      <div class="small sec-muted">${esc(m.device_type || '—')}${m.has_wifi ? ' · WiFi' : ''}${m.has_cellular ? ' · Cellular' : ''}</div></div>
    <a class="btn sm" href="#/models/${m.id}/edit" title="Edit this model's details"><i class="ti ti-edit"></i> Edit</a>
    <button class="btn sm" onclick="delModel(${m.id})" title="Delete this model"><i class="ti ti-trash"></i> Delete</button></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Models</h1><a class="btn" href="#/models/new"><i class="ti ti-plus"></i> Add model</a></div>
    <input id="mfilter" placeholder="Filter ${models.length} models — try 'hAP', 'USW', 'LTU'…" style="margin-top:12px"/>
    <div class="card" id="mlist" style="margin-top:12px">${rows || '<div class="row muted">No models yet</div>'}</div>
    <div class="help">The hardware catalog — what shows up in the Model picker when adding devices. NOC/Admin only.</div>`;
  $('#mfilter').addEventListener('input', () => {
    const q = $('#mfilter').value.trim().toLowerCase();
    for (const r of document.querySelectorAll('#mlist .row')) r.style.display = (!q || r.textContent.toLowerCase().includes(q)) ? '' : 'none';
  });
}
async function formModel(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let m = { manufacturer: '', model: '', device_type: 'Router', has_wifi: 0, has_cellular: 0 };
  if (q.id) m = (await api('/models')).find(x => x.id == q.id) || m;
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/models'"><i class="ti ti-chevron-left"></i> Models</div>
    <h1>${q.id ? 'Edit' : 'Add'} model</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">${field('Manufacturer', 'manufacturer', m.manufacturer, { ph: 'e.g. MikroTik' })}${field('Model', 'model', m.model, { ph: 'e.g. CCR2004' })}</div>
      ${field('Device type', 'device_type', m.device_type, { type: 'select', options: ['Router', 'Switch', 'Access point', 'Modem', 'Other'] })}
      <div class="grid2"><div class="fld"><label class="fl">Has WiFi</label>${selYesNo('has_wifi', m.has_wifi)}</div>
      <div class="fld"><label class="fl">Has cellular (5G/LTE)</label>${selYesNo('has_cellular', m.has_cellular)}</div></div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveModel(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div></div>`;
}
async function saveModel(id) {
  const d = collect('#f');
  if (!d.manufacturer || !d.model) { toast('Manufacturer and model required'); return; }
  d.has_wifi = Number(d.has_wifi); d.has_cellular = Number(d.has_cellular);
  try {
    if (id) { await api('/models/' + id, { method: 'PUT', body: JSON.stringify(d) }); }
    else { await api('/models', { method: 'POST', body: JSON.stringify(d) }); }
    toast('Saved'); location.hash = '#/models';
  } catch (e) { toast(e.message); }
}
async function delModel(id) {
  if (!confirm('Delete this model?')) return;
  try { await api('/models/' + id, { method: 'DELETE' }); toast('Deleted'); renderModels(); } catch (e) { toast(e.message); }
}

// ---------- Batch config (fleet-wide changes) ----------
async function renderBatch() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [targets, jobs] = await Promise.all([api('/batch/targets'), api('/batch')]);
  window._batchTargets = targets; window._batchSel = new Set();
  const jobRows = jobs.map(j => `<div class="row rowlink" onclick="location.hash='#/batch/${j.id}'">
    <i class="ti ti-${j.fail ? 'alert-triangle' : 'circle-check'}" style="color:${j.fail ? 'var(--warning)' : 'var(--success)'}"></i>
    <div style="flex:1;min-width:0"><div>${esc(j.summary || j.op)}</div><div class="small sec-muted">${esc(j.created_at)} · ${esc(j.actor || '')}</div></div>
    <span class="small mono"><span style="color:var(--success)">${j.ok}✓</span>${j.fail ? ' · <span style="color:var(--danger)">' + j.fail + '✗</span>' : ''} / ${j.total}</span>
    <i class="ti ti-chevron-right muted"></i></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Batch config</h1></div>
    <div class="small sec-muted" style="margin:-6px 0 14px">Push a change to many MikroTik routers at once · runs over the management overlay.</div>
    <div class="card" style="padding:16px;overflow:visible" id="f">
      <div class="fld"><label class="fl">Operation</label>
        <select name="op" onchange="batchOpChange()">
          <option value="change-password">Change user password</option>
          <option value="add-user">Add user account</option>
          <option value="remove-user">Remove user account</option>
          <option value="set-wifi">Set WiFi (SSID / password)</option>
          <option value="add-firewall">Add firewall rule</option>
          <option value="update-packages">Update packages (RouterOS)</option>
          <option value="update-firmware">Update RouterBOOT firmware</option>
          <option value="reboot">Reboot</option>
        </select></div>
      <div id="opFields"></div>
      <div class="hd" style="padding:8px 0 4px"><h2>Target routers</h2>
        <div style="display:flex;gap:8px"><input id="tfilter" placeholder="Filter…" oninput="renderTargets()" style="width:130px"/>
        <button class="btn sm" onclick="pollAllTargets()" title="Refresh versions/info from every router"><i class="ti ti-refresh"></i> Poll all</button>
        <button class="btn sm" onclick="selAllTargets(true)">Select all</button><button class="btn sm" onclick="selAllTargets(false)">None</button></div></div>
      <div id="targetList" style="max-height:320px;overflow:auto;border:.5px solid var(--border);border-radius:8px"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px">
        <span class="small sec-muted" id="selCount"></span>
        <button class="btn primary" onclick="runBatchOp()" title="Apply this operation to every selected router now"><i class="ti ti-player-play"></i> Run on selected</button></div>
    </div>
    <div id="batchResults"></div>
    <div class="hd" style="margin-top:18px"><h2>Recent batch jobs</h2></div>
    <div class="card">${jobRows || '<div class="row muted">No batch jobs yet</div>'}</div>`;
  batchOpChange(); renderTargets();
}
function batchOpChange() {
  const op = $('#f [name=op]').value, F = $('#opFields'); if (!F) return;
  if (op === 'add-user') F.innerHTML = `<div class="grid2">${field('Username', 'name', '', { mono: true })}${field('Password', 'password', '', { mono: true })}</div>${field('Group', 'group', 'full', { type: 'select', options: ['full', 'write', 'read'] })}`;
  else if (op === 'change-password') F.innerHTML = `<div class="grid2">${field('Username', 'name', '', { mono: true, ph: 'e.g. admin' })}${field('New password', 'password', '', { mono: true })}</div>`;
  else if (op === 'remove-user') F.innerHTML = `${field('Username', 'name', '', { mono: true, ph: 'user to remove' })}<div class="help">Each router's own admin user is protected and will be skipped. Removing a user that isn't present is treated as success.</div>`;
  else if (op === 'set-wifi') F.innerHTML = `<div class="grid2">${field('New SSID', 'ssid', '', { ph: 'leave blank to keep' })}${field('New WiFi password', 'password', '', { mono: true, ph: 'leave blank to keep' })}</div><div class="help">Applies to all WiFi radios on each router (e.g. 2.4 &amp; 5 GHz). Leave a field blank to leave it unchanged.</div>`;
  else if (op === 'add-firewall') F.innerHTML = `<div class="grid2">${field('Chain', 'chain', 'input', { type: 'select', options: ['input', 'forward', 'output'] })}${field('Action', 'action', 'drop', { type: 'select', options: ['accept', 'drop', 'reject'] })}</div>
    <div class="grid2">${field('Protocol', 'protocol', 'any', { type: 'select', options: ['any', 'tcp', 'udp', 'icmp'] })}${field('Dst. port', 'dst_port', '', { mono: true, ph: 'e.g. 23 or 8291' })}</div>
    <div class="grid2">${field('Src. address', 'src_address', '', { mono: true, ph: 'e.g. 203.0.113.0/24' })}${field('Dst. address', 'dst_address', '', { mono: true })}</div>
    <div class="grid2">${field('In-interface', 'in_interface', '', { mono: true, ph: 'optional, e.g. ether1' })}${field('Comment', 'comment', 'netinv batch')}</div>
    <div class="help">Rule is appended to the chain. Order matters in RouterOS — put specific drops above any broad accept. Use a comment so you can find/manage it later.</div>`;
  else if (op === 'update-packages') F.innerHTML = `${field('Channel', 'channel', '', { type: 'select', options: ['', 'stable', 'long-term', 'testing'] })}
    <div class="help" style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> Checks MikroTik for updates and, if a newer version exists, downloads it and <b>reboots</b> each selected router. Leave channel blank to keep each router's current channel. Routers need internet access.</div>`;
  else if (op === 'update-firmware') F.innerHTML = `<div class="help" style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> Upgrades the RouterBOOT firmware to match the installed RouterOS and <b>reboots</b> each selected router to apply. Do this after a packages update.</div>`;
  else if (op === 'reboot') F.innerHTML = `<div class="help" style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> <b>Reboots</b> every selected router (MikroTik and OpenWrt). Everyone behind them loses service for a minute or two.</div>`;
  // OpenWrt routers take Set WiFi, Add firewall rule and Reboot; the MikroTik-only operations say so per router.
}
function batchVisible() { const q = ($('#tfilter').value || '').toLowerCase(); return (window._batchTargets || []).filter(t => !q || (t.name || '').toLowerCase().includes(q) || (t.group || '').toLowerCase().includes(q)); }
function renderTargets() {
  const list = $('#targetList'); if (!list) return;
  const sel = window._batchSel || (window._batchSel = new Set());
  const items = batchVisible();
  list.innerHTML = items.map(t => {
    const ver = t.ros_version ? `<span class="tag" title="RouterOS version">v${esc(String(t.ros_version).split(' ')[0])}</span>` : '<span class="small muted">v?</span>';
    const fw = t.fw_needs_update ? `<span class="tag" style="background:rgba(245,166,35,.16);color:var(--warning)" title="RouterBOOT ${esc(t.fw_version)} → ${esc(t.fw_upgrade)}">FW↑ ${esc(t.fw_upgrade)}</span>` : (t.fw_version ? `<span class="small sec-muted" title="RouterBOOT firmware">FW ${esc(t.fw_version)}</span>` : '');
    return `<label class="row" style="cursor:${t.eligible ? 'pointer' : 'not-allowed'};opacity:${t.eligible ? 1 : .5}">
    <input type="checkbox" ${sel.has(t.id) ? 'checked' : ''} ${t.eligible ? '' : 'disabled'} onchange="toggleTarget(${t.id},this.checked)" style="width:auto"/>
    <div style="flex:1;min-width:0"><div>${esc(t.name)} ${ver} ${fw}</div><div class="small mono sec-muted">${esc(t.group || '')}${t.mgmt_address ? ' · ' + esc(t.mgmt_address) : ''}${t.eligible ? '' : ' · ' + esc(t.reason)}${t.last_polled ? ' · polled ' + esc(t.last_polled) : ' · never polled'}</div></div></label>`;
  }).join('') || '<div class="row muted">No matching devices</div>';
  updateSelCount();
}
function toggleTarget(id, on) { const sel = window._batchSel; if (on) sel.add(id); else sel.delete(id); updateSelCount(); }
async function pollAllTargets() {
  toast('Polling all routers… this can take a moment');
  try {
    const r = await api('/devices/poll-all', { method: 'POST' });
    window._batchTargets = await api('/batch/targets'); // refresh versions
    renderTargets();
    toast(`Polled ${r.ok}/${r.total} router(s)${r.fail ? ' · ' + r.fail + ' unreachable' : ''}`);
  } catch (e) { toast(e.message); }
}
function selAllTargets(on) { const sel = window._batchSel = new Set(); if (on) for (const t of batchVisible()) if (t.eligible) sel.add(t.id); renderTargets(); }
function updateSelCount() { const el = $('#selCount'); if (el) el.textContent = (window._batchSel || new Set()).size + ' selected'; }
function batchResultCard(r) {
  const rows = r.results.map(x => `<div class="row"><i class="ti ti-${x.status === 'ok' ? 'circle-check' : 'alert-triangle'}" style="color:${x.status === 'ok' ? 'var(--success)' : 'var(--danger)'}"></i>
    <div style="flex:1;min-width:0"><div>${esc(x.device_name || ('device#' + x.device_id))}</div><div class="small sec-muted">${esc(x.detail || '')}</div></div></div>`).join('');
  return `<div class="card" style="margin-top:14px"><div class="hd"><h2>${esc(r.summary || r.op)}</h2><span class="small mono"><span style="color:var(--success)">${r.ok}✓</span> · <span style="color:var(--danger)">${r.fail}✗</span> / ${r.total}</span></div>${rows}</div>`;
}
const BATCH_LABELS = { 'add-user': 'Add user', 'change-password': 'Change password', 'remove-user': 'Remove user', 'set-wifi': 'Set WiFi', 'add-firewall': 'Add firewall rule', 'update-packages': 'Update packages', 'update-firmware': 'Update RouterBOOT firmware', 'reboot': 'Reboot' };
async function runBatchOp() {
  const op = $('#f [name=op]').value;
  const params = collect('#opFields');
  if (params.name) params.name = params.name.trim();
  const ids = Array.from(window._batchSel || []);
  if ((op === 'add-user' || op === 'change-password') && (!params.name || !params.password)) { toast('Enter username and password'); return; }
  if (op === 'remove-user' && !params.name) { toast('Enter a username'); return; }
  if (op === 'set-wifi' && !params.ssid && !params.password) { toast('Enter an SSID and/or password'); return; }
  if (op === 'add-firewall' && (!params.chain || !params.action)) { toast('Pick a chain and action'); return; }
  if (!ids.length) { toast('Select at least one router'); return; }
  const reboots = op === 'update-packages' || op === 'update-firmware' || op === 'reboot';
  const extra = op === 'remove-user' ? ' — this removes the account' : (reboots ? ' — this DOWNLOADS updates and REBOOTS each router' : '');
  if (!confirm(`Run "${BATCH_LABELS[op]}" on ${ids.length} router(s)?${extra}`)) return;
  const out = $('#batchResults'); out.innerHTML = `<div class="card" style="margin-top:14px;padding:14px"><span class="muted">Running on ${ids.length} router(s)…</span></div>`;
  try {
    const r = await api('/batch', { method: 'POST', body: JSON.stringify({ op, params, device_ids: ids }) });
    out.innerHTML = batchResultCard(r);
    toast(`Done · ${r.ok}/${r.total} ok`);
  } catch (e) { out.innerHTML = ''; toast(e.message); }
}
async function renderBatchJob(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const j = await api('/batch/' + id);
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/batch'"><i class="ti ti-chevron-left"></i> Batch config</div>
    <h1>${esc(j.summary || j.op)}</h1><div class="small sec-muted" style="margin-bottom:14px">${esc(j.created_at)} · ${esc(j.actor || '')}</div>
    ${batchResultCard(j)}`;
}

// ---------- Packages library (RouterOS .npk) ----------
async function renderPackages() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const list = await api('/packages');
  const rows = list.map(p => `<div class="row">
    <i class="ti ti-package sec-muted"></i>
    <div style="flex:1;min-width:0"><div>${esc(p.name || p.filename)} ${p.arch ? `<span class="tag">${esc(p.arch)}</span>` : ''}${p.version ? ` <span class="small sec-muted">${esc(p.version)}</span>` : ''}</div>
      <div class="small mono sec-muted">${esc(p.filename)} · ${fmtSize(p.size)}${p.notes ? ' · ' + esc(p.notes) : ''}</div></div>
    <button class="btn sm" onclick="delPackage(${p.id})" title="Delete this package file"><i class="ti ti-trash"></i> Delete</button></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Packages</h1></div>
    <div class="small sec-muted" style="margin:-6px 0 14px">RouterOS <span class="mono">.npk</span> packages routers can auto-install during zero-touch provisioning.</div>
    <div class="card" style="padding:16px" id="pf">
      <div class="grid2">${field('Package name', 'name', '', { mono: true, ph: 'e.g. wifiwave2 (RouterOS package name)' })}${field('Architecture', 'arch', '', { mono: true, ph: 'e.g. arm, arm64, mipsbe' })}</div>
      <div class="grid2">${field('Version (optional)', 'version', '', { mono: true, ph: 'e.g. 7.15' })}${field('Notes (optional)', 'notes', '')}</div>
      <div class="fld"><label class="fl">.npk file</label>
        <label class="btn sm" style="cursor:pointer;display:inline-flex"><i class="ti ti-upload"></i> Choose .npk<input type="file" id="npkFile" accept=".npk" style="display:none" onchange="document.getElementById('npkName').textContent=this.files[0]?this.files[0].name:''"></label>
        <span id="npkName" class="small sec-muted" style="margin-left:8px"></span></div>
      <div style="display:flex;justify-content:flex-end"><button class="btn primary" onclick="uploadPackage()"><i class="ti ti-check"></i> Upload</button></div>
    </div>
    <div class="card" style="margin-top:14px">${rows || '<div class="row muted">No packages yet — upload a .npk above.</div>'}</div>
    <div class="help">The package <b>name</b> must match the RouterOS package name (it's used to check if the router already has it). Assign packages to a device on its Config backups page.</div>`;
}
async function uploadPackage() {
  const f = $('#npkFile').files[0];
  if (!f) { toast('Choose a .npk file'); return; }
  if (!/\.npk$/i.test(f.name)) { toast('Must be a .npk file'); return; }
  const d = collect('#pf');
  toast('Uploading package…');
  try {
    const data = await fileToDataUrl(f);
    await api('/packages', { method: 'POST', body: JSON.stringify({ filename: f.name, name: d.name, arch: d.arch, version: d.version, notes: d.notes, data }) });
    toast('Uploaded'); renderPackages();
  } catch (e) { toast(e.message); }
}
async function delPackage(id) {
  if (!confirm('Delete this package? It will be unassigned from all devices.')) return;
  try { await api('/packages/' + id, { method: 'DELETE' }); toast('Deleted'); renderPackages(); } catch (e) { toast(e.message); }
}

// ---------- Site Access requests (visitor check-in review) ----------
function accessStatusPill(s) {
  const m = { pending: ['var(--warning)', 'pending'], approved: ['var(--success)', 'approved'], denied: ['var(--danger)', 'denied'] };
  const [col, lbl] = m[s] || m.pending;
  return `<span class="pill" style="border-color:${col}"><span class="dot" style="background:${col}"></span>${lbl}</span>`;
}
async function renderAccessRequests() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const list = await api('/access');
  window._accessAll = list;
  const pending = list.filter(r => r.status === 'pending').length;
  const onSite = list.filter(r => r.on_site).length;
  view().innerHTML = `<div class="head"><h1 style="flex:1">Site Access</h1><a class="btn" href="#/access/new"><i class="ti ti-user-plus"></i> Add visitor</a></div>
    <div class="small sec-muted" style="margin:-6px 0 14px">Visitor check-in requests. Public form: <a class="iplink" href="/access" target="_blank">/access</a> — share the link or a QR code.</div>
    <div class="grid2" style="margin-bottom:14px">
      <div class="metric"><div class="l"><i class="ti ti-user-check"></i> On site now</div><div class="v" style="color:var(--success)">${onSite}</div></div>
      <div class="metric"><div class="l">Pending review</div><div class="v" style="color:var(--warning)">${pending}</div></div>
    </div>
    <div class="box"><div style="display:flex;gap:8px;align-items:center"><i class="ti ti-search sec-muted"></i>
      <input id="accessSearch" placeholder="Search a returning visitor by name, email, or phone…" oninput="renderAccessRows()" style="flex:1"/>
      <label class="small sec-muted" style="cursor:pointer;white-space:nowrap"><input type="checkbox" id="accessOnSiteOnly" onchange="renderAccessRows()" style="width:auto"> On site only</label></div></div>
    <div id="visitHist"></div>
    <div class="card" id="accessRows"></div>`;
  renderAccessRows();
}
function accessRow(r) {
  const siteNames = (r.sites || []).map(s => esc(s.name)).join(', ') || '—';
  const contact = [r.email ? `<a class="iplink" href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : '', r.phone ? `<a class="iplink" href="tel:${esc(r.phone)}">${esc(r.phone)}</a>` : ''].filter(Boolean).join(' · ');
  const photo = r.has_photo ? `<a href="/api/access/${r.id}/photo" target="_blank" title="View ID"><img src="/api/access/${r.id}/photo" loading="lazy" style="height:54px;width:54px;object-fit:cover;border-radius:8px;border:.5px solid var(--border)"/></a>` : '<span class="small muted" style="width:54px;text-align:center">no ID</span>';
  const onSiteBadge = r.on_site ? `<span class="pill" style="border-color:var(--success)"><span class="dot" style="background:var(--success)"></span>on site</span>` : '';
  const visitLine = r.on_site ? `<div class="small" style="color:var(--success)"><i class="ti ti-login"></i> On site since ${esc(r.checkin_at)}</div>`
    : (r.last_visit && r.last_visit.check_out_at ? `<div class="small sec-muted"><i class="ti ti-logout"></i> Last out ${esc(r.last_visit.check_out_at)}</div>` : '');
  return `<div class="row" style="align-items:flex-start">
    ${photo}
    <div style="flex:1;min-width:0">
      <div>${esc(r.first_name)} ${esc(r.last_name)} ${accessStatusPill(r.status)} ${onSiteBadge}</div>
      <div class="small sec-muted">${contact || 'no contact'}</div>
      <div class="small sec-muted"><i class="ti ti-map-pin"></i> ${siteNames} · <span class="muted">${esc(r.created_at)}</span>${r.reviewed_by ? ' · by ' + esc(r.reviewed_by) : ''}${r.visit_count ? ` · ${r.visit_count} visit${r.visit_count == 1 ? '' : 's'}` : ''}</div>
      ${visitLine}
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
      ${r.on_site
        ? `<button class="btn sm" style="color:var(--warning)" onclick="checkVisit(${r.id},'checkout')"><i class="ti ti-logout"></i> Check out</button>`
        : `<button class="btn sm" style="color:var(--success)" onclick="checkVisit(${r.id},'checkin')"><i class="ti ti-login"></i> Check in</button>`}
      ${r.visit_count ? `<button class="btn sm" onclick="visitHistory(${r.id})" title="Show every past check-in/out for this visitor"><i class="ti ti-history"></i> History</button>` : ''}
      ${r.status !== 'approved' ? `<button class="btn sm" style="color:var(--success)" onclick="setAccess(${r.id},'approved')"><i class="ti ti-check"></i> Approve</button>` : ''}
      ${r.status !== 'denied' ? `<button class="btn sm" style="color:var(--danger)" onclick="setAccess(${r.id},'denied')"><i class="ti ti-x"></i> Deny</button>` : ''}
      <button class="btn sm" onclick="delAccess(${r.id})" title="Delete this visitor record (and ID photo)"><i class="ti ti-trash"></i> Delete</button>
    </div></div>`;
}
function renderAccessRows() {
  const box = $('#accessRows'); if (!box) return;
  const q = ($('#accessSearch') && $('#accessSearch').value || '').toLowerCase().trim();
  const onlyOnSite = $('#accessOnSiteOnly') && $('#accessOnSiteOnly').checked;
  let items = window._accessAll || [];
  if (onlyOnSite) items = items.filter(r => r.on_site);
  if (q) items = items.filter(r => [r.first_name, r.last_name, r.first_name + ' ' + r.last_name, r.email, r.phone].some(v => (v || '').toLowerCase().includes(q)));
  box.innerHTML = items.map(accessRow).join('') || `<div class="row muted">${q || onlyOnSite ? 'No matching visitors' : 'No access requests yet'}</div>`;
}
async function checkVisit(id, action) {
  try { await api('/access/' + id + '/' + action, { method: 'POST' }); toast(action === 'checkin' ? 'Checked in' : 'Checked out'); renderAccessRequests(); } catch (e) { toast(e.message); }
}
async function visitHistory(id) {
  try {
    const v = await api('/access/' + id + '/visits');
    const box = $('#visitHist'); if (!box) return;
    box.innerHTML = `<div class="card" style="margin-bottom:14px;border:1px solid var(--info)"><div class="hd"><h2><i class="ti ti-history"></i> Visit history</h2><button class="btn sm" onclick="document.getElementById('visitHist').innerHTML=''">Close</button></div>
      ${v.map(x => `<div class="row"><i class="ti ti-arrow-right sec-muted"></i><div style="flex:1"><div class="small">In: ${esc(x.check_in_at || '—')} ${x.check_in_by ? '· ' + esc(x.check_in_by) : ''}</div><div class="small sec-muted">Out: ${esc(x.check_out_at || 'still on site')} ${x.check_out_by ? '· ' + esc(x.check_out_by) : ''}</div></div></div>`).join('') || '<div class="row muted">No visits</div>'}</div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { toast(e.message); }
}
async function formAccessVisit() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  window._maPeople = await api('/access');
  window._maSites = []; window._reusePhoto = null; window._maPhoto = null; window._maSiteResults = [];
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/access'"><i class="ti ti-chevron-left"></i> Site Access</div>
    <h1>Add visitor</h1><div class="small sec-muted" style="margin-bottom:14px">Register + check in a visitor without the public form. Look up a returning visitor to reuse their details and ID photo.</div>
    <div class="card" style="padding:16px;overflow:visible" id="f">
      <div class="fld"><label class="fl">Returning visitor? (optional)</label>
        <div style="position:relative"><input id="maReturn" placeholder="Search a previous visitor…" autocomplete="off" oninput="maReturnSearch()"/>
          <div id="maReturnList" class="ss-list" style="display:none"></div></div>
        <div id="maReuseNote" class="help"></div></div>
      <div class="grid2">${field('First name', 'ma_fn', '', {})}${field('Last name', 'ma_ln', '', {})}</div>
      <div class="grid2">${field('Email', 'ma_email', '', { type: 'email' })}${field('Phone', 'ma_phone', '', { type: 'tel' })}</div>
      <div class="fld"><label class="fl">Site(s)</label>
        <div style="position:relative"><input id="maSiteQ" placeholder="Search a site to add…" autocomplete="off" oninput="maSiteSearch()"/>
          <div id="maSiteList" class="ss-list" style="display:none"></div></div>
        <div id="maChips" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px"></div></div>
      <div class="fld"><label class="fl">ID photo</label>
        <label class="btn sm" style="cursor:pointer;display:inline-flex"><i class="ti ti-camera"></i> Choose photo / PDF<input type="file" id="maPhoto" accept="image/*,application/pdf,.pdf" style="display:none" onchange="maPhotoPick()"></label>
        <span id="maPhotoName" class="small sec-muted" style="margin-left:8px"></span></div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveAccessVisit()"><i class="ti ti-login"></i> Add &amp; check in</button></div></div>`;
}
function maReturnSearch() {
  const q = ($('#maReturn').value || '').toLowerCase().trim(); const box = $('#maReturnList');
  if (!q) { box.style.display = 'none'; return; }
  const m = (window._maPeople || []).filter(p => [p.first_name, p.last_name, p.first_name + ' ' + p.last_name, p.email, p.phone].some(v => (v || '').toLowerCase().includes(q))).slice(0, 8);
  box.innerHTML = m.length ? m.map(p => `<div class="ss-opt" onmousedown="maReturnPick(${p.id})">${esc(p.first_name)} ${esc(p.last_name)}${p.email ? ' · ' + esc(p.email) : ''}${p.has_photo ? ' · 📷' : ''}</div>`).join('') : '<div class="ss-opt muted">No matches</div>';
  box.style.display = 'block';
}
function maReturnPick(id) {
  const p = (window._maPeople || []).find(x => x.id === id); if (!p) return;
  $('#f [name=ma_fn]').value = p.first_name || ''; $('#f [name=ma_ln]').value = p.last_name || '';
  $('#f [name=ma_email]').value = p.email || ''; $('#f [name=ma_phone]').value = p.phone || '';
  window._reusePhoto = p.has_photo ? p.id : null; window._maPhoto = null; $('#maPhotoName').textContent = '';
  window._maSites = (p.sites || []).map(s => ({ id: s.id, name: s.name })); maRenderChips();
  $('#maReturn').value = p.first_name + ' ' + p.last_name; $('#maReturnList').style.display = 'none';
  $('#maReuseNote').innerHTML = p.has_photo ? '<span style="color:var(--success)"><i class="ti ti-photo"></i> Reusing ID photo from their previous visit — no re-scan needed.</span>' : 'No prior ID photo on file — capture one below.';
}
async function maSiteSearch() {
  const q = ($('#maSiteQ').value || '').trim(); const box = $('#maSiteList');
  if (!q) { box.style.display = 'none'; return; }
  try {
    const r = await fetch('/access/sites?q=' + encodeURIComponent(q)); window._maSiteResults = await r.json();
    box.innerHTML = window._maSiteResults.length ? window._maSiteResults.map((s, i) => `<div class="ss-opt" onmousedown="maSiteAdd(${i})">${esc(s.name)}</div>`).join('') : '<div class="ss-opt muted">No matches</div>';
    box.style.display = 'block';
  } catch {}
}
function maSiteAdd(i) { const s = (window._maSiteResults || [])[i]; if (!s) return; if (!window._maSites.find(x => x.id === s.id)) window._maSites.push({ id: s.id, name: s.name }); $('#maSiteQ').value = ''; $('#maSiteList').style.display = 'none'; maRenderChips(); }
function maRenderChips() { $('#maChips').innerHTML = (window._maSites || []).map((s, i) => `<span class="tag">${esc(s.name)} <b style="cursor:pointer" onclick="maRmSite(${i})">✕</b></span>`).join(''); }
function maRmSite(i) { window._maSites.splice(i, 1); maRenderChips(); }
async function maPhotoPick() {
  const f = $('#maPhoto').files[0]; if (!f) return;
  window._reusePhoto = null; $('#maReuseNote').innerHTML = '';
  try { window._maPhoto = await fileToDataUrl(f); $('#maPhotoName').textContent = f.name; } catch { toast('Could not read file'); }
}
async function saveAccessVisit() {
  const d = collect('#f');
  if (!d.ma_fn || !d.ma_ln) { toast('Enter first and last name'); return; }
  const body = { first_name: d.ma_fn, last_name: d.ma_ln, email: d.ma_email, phone: d.ma_phone, site_ids: (window._maSites || []).map(s => s.id) };
  if (window._reusePhoto) body.reuse_photo_from = window._reusePhoto;
  else if (window._maPhoto) body.id_photo = window._maPhoto;
  try { await api('/access/manual', { method: 'POST', body: JSON.stringify(body) }); toast('Added & checked in'); location.hash = '#/access'; } catch (e) { toast(e.message); }
}
async function setAccess(id, status) {
  try { await api('/access/' + id, { method: 'PUT', body: JSON.stringify({ status }) }); toast(status); renderAccessRequests(); } catch (e) { toast(e.message); }
}
async function delAccess(id) {
  if (!confirm('Delete this access request and its ID photo?')) return;
  try { await api('/access/' + id, { method: 'DELETE' }); toast('Deleted'); renderAccessRequests(); } catch (e) { toast(e.message); }
}

// ---------- Settings: management overlays (NOC/Admin) ----------
async function renderSettings() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const s = await api('/settings');
  let nodes = []; try { nodes = await api('/nodes'); } catch {}
  view().innerHTML = `<h1>Settings</h1><div class="small sec-muted" style="margin:4px 0 14px">Management network &amp; overlays</div>
    <div class="card" style="padding:16px" id="zt">
      <h2 style="margin-bottom:12px"><i class="ti ti-network"></i> ZeroTier</h2>
      ${field('Network ID', 'zt_network_id', s.zt_network_id, { mono: true, ph: '16-hex network id' })}
      ${field('API token', 'zt_api_token', '', { mono: true, ph: s.has_zt_api_token ? 'unchanged' : 'ZeroTier Central API token' })}
      <div class="help">Used to read members' assigned IPs from ZeroTier Central. Token is NOC/Admin-only and stored server-side.</div>
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveSettings()"><i class="ti ti-check"></i> Save</button>
      <button class="btn" onclick="ztSync()" title="Pull every linked device's assigned IP from ZeroTier Central into its management IP"><i class="ti ti-refresh"></i> Sync ZeroTier now</button></div>
    </div>
    <div class="card" style="padding:16px" id="wg">
      <h2 style="margin-bottom:12px"><i class="ti ti-shield-lock"></i> WireGuard</h2>
      <div class="grid2">${field('Hub endpoint', 'wg_endpoint', s.wg_endpoint, { mono: true, ph: 'mgmt.host:51820' })}
      ${field('Subnet (managed range)', 'wg_subnet', s.wg_subnet, { mono: true, ph: '10.200.0.0/16' })}</div>
      ${field('DNS (optional)', 'wg_dns', s.wg_dns, { mono: true })}
      <div class="fld"><label class="fl">Hub public key</label>
        <input value="${esc(s.wg_server_pub || '(generated on save)')}" readonly style="font-family:var(--mono);background:var(--surface2)"/>
        <div class="help">Devices use this as the [Peer] PublicKey. Private key stays server-side. ${s.has_wg_server_priv ? '' : 'Save once to generate the hub keypair.'}</div></div>
      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap"><button class="btn primary" onclick="saveSettings()"><i class="ti ti-check"></i> Save</button>
      <button class="btn" onclick="wgPlan()" title="Read the ZeroTier range and propose a WireGuard range that cannot collide with it"><i class="ti ti-route"></i> Plan from ZeroTier</button>
      <button class="btn" onclick="wgSync()" title="Apply the devices in this database to the running hub"><i class="ti ti-refresh"></i> Sync hub</button>
      <button class="btn" onclick="dlHub()" title="Full hub config with all device peers (contains the hub private key; download is logged)"><i class="ti ti-download"></i> Download wg0.conf</button>
      <button class="btn" onclick="regenWg()" title="Replace the hub keypair — every device must then be re-provisioned"><i class="ti ti-refresh"></i> Regenerate hub key</button></div>
      <div id="wgStatus" class="small sec-muted" style="margin-top:12px">Checking the hub…</div>
      <div id="hubout"></div>
    </div>
    <div class="card" style="padding:16px" id="bak">
      <h2 style="margin-bottom:12px"><i class="ti ti-archive"></i> Router backups</h2>
      ${field('Backup upload URL', 'backup_upload_base', s.backup_upload_base, { mono: true, ph: 'http://<server-overlay-ip>:3000' })}
      <div class="help">Optional legacy fallback. The platform pulls config exports from routers over <b>SFTP (SSH)</b>, falling back to FTP; leave this blank unless your routers can only push over HTTP.</div>
      <label class="row" style="cursor:pointer;padding:8px 0;border-top:.5px solid var(--border);margin-top:10px"><input type="checkbox" id="backupSsh" ${s.backup_enable_ssh ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Auto-enable SSH for backups</div><div class="small sec-muted">If a router has SSH turned off, enable it via the REST API before pulling the config (scoped to the overlay range below). Backups need SSH or FTP to retrieve the export.</div></div></label>
      ${field('Management overlay range (scopes auto-enabled SSH)', 'mgmt_overlay_cidr', s.mgmt_overlay_cidr, { mono: true, ph: 'e.g. 10.241.0.0/16 — blank = derive /16 from the device IP' })}
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveSettings()"><i class="ti ti-check"></i> Save</button></div>
    </div>
    <div class="card" style="padding:16px" id="compliance">
      <h2 style="margin-bottom:12px"><i class="ti ti-shield-check"></i> Router setting compliance</h2>
      <div class="help">Baseline device settings verified once per router reboot (tracked via a volatile boot stamp in <span class="mono">/tmp/run</span>).</div>
      <label class="row" style="cursor:pointer;padding:8px 0;border-top:.5px solid var(--border);margin-top:10px"><input type="checkbox" id="gnssBoot" ${s.gnss_enable_on_boot !== false ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Enable cellular GNSS / GPS once per reboot</div><div class="small sec-muted">On managed OpenWrt cellular routers, ensure the modem's GNSS engine (<span class="mono">AT+QGPS=1</span>) is turned on once per boot so on-demand GPS polling has a satellite fix ready.</div></div></label>
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveSettings()"><i class="ti ti-check"></i> Save</button></div>
    </div>
    <div class="card" style="padding:16px" id="prov">
      <h2 style="margin-bottom:12px"><i class="ti ti-rocket"></i> Zero-touch provisioning</h2>
      ${field('Public server URL', 'public_base_url', s.public_base_url, { mono: true, ph: 'https://management.geekitek.com' })}
      <div class="grid2">${field('LAN address', 'prov_lan_address', s.prov_lan_address, { mono: true, ph: '192.168.8.1/24 — blank = work it out per device' })}${field('DNS servers for clients', 'prov_dns_servers', s.prov_dns_servers, { mono: true, ph: '1.1.1.1,8.8.8.8' })}</div>
      ${field('Ethernet ports on the LAN', 'prov_lan_ports', s.prov_lan_ports, { mono: true, ph: 'eth0,eth1 — cellular-only units have no wired WAN' })}
      <div class="help">On a cellular-only unit every Ethernet port belongs on the LAN, so a technician plugging into any socket gets a DHCP lease. Leave blank to keep the vendor's port layout.</div>
      <div class="fld"><label class="fl">Provision token</label>
        <input value="${s.has_provision_token ? '•••••••• (set)' : '(generated on save)'}" readonly style="font-family:var(--mono);background:var(--surface2)"/>
        <div class="help">Shared secret embedded in the phone-home/enroll scripts. Routers present it (with their serial) to enroll and fetch their config.</div></div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="autoEnroll" ${s.allow_auto_enroll ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Allow auto-enroll</div><div class="small sec-muted">Newly netinstalled routers that phone home (valid token) get added to inventory automatically.</div></div></label>
      <div class="grid2">${field('Bench WiFi SSID', 'prov_wifi_ssid', s.prov_wifi_ssid, { ph: 'optional, for generic config' })}${field('Bench WiFi password', 'prov_wifi_password', '', { mono: true, ph: s.has_prov_wifi_password ? 'unchanged' : 'optional' })}</div>
      <h3 style="margin:18px 0 8px;font-size:14px"><i class="ti ti-network"></i> LAN side of a default config</h3>
      <div class="help">Leave blank to use what the fleet reports. A device being configured keeps its own subnet if we already know it, so a reset unit always comes back where it was.</div>
      <div class="grid2">${field('LAN address', 'prov_lan_address', s.prov_lan_address, { mono: true, ph: (s.prov_lan_suggested && s.prov_lan_suggested.value) ? s.prov_lan_suggested.value + ' (from fleet)' : '192.168.88.1/24' })}${field('DNS servers', 'prov_dns_servers', s.prov_dns_servers, { mono: true, ph: (s.prov_dns_suggested && s.prov_dns_suggested.value) ? s.prov_dns_suggested.value + ' (from fleet)' : '1.1.1.1,8.8.8.8' })}</div>
      ${(s.prov_lan_suggested && s.prov_lan_suggested.count) || (s.prov_dns_suggested && s.prov_dns_suggested.count) ? `<div class="help">
        ${s.prov_lan_suggested && s.prov_lan_suggested.usable === false && s.prov_lan_suggested.total > 1
          ? `No single LAN subnet is common enough to suggest — the fleet reports ${s.prov_lan_suggested.total} routers across different subnets${s.prov_lan_suggested.tied ? ' (an even split)' : ''}. Each device still keeps its own subnet when it is configured; set a value here only if you want a house default for new units.`
          : `Fleet reports: <span class="mono">${esc((s.prov_lan_suggested && s.prov_lan_suggested.value) || '—')}</span> on ${s.prov_lan_suggested ? s.prov_lan_suggested.count : 0} of ${s.prov_lan_suggested ? s.prov_lan_suggested.total : 0} router(s),
        DNS <span class="mono">${esc((s.prov_dns_suggested && s.prov_dns_suggested.value) || '—')}</span> on ${s.prov_dns_suggested ? s.prov_dns_suggested.count : 0}.`}
        ${(s.prov_lan_suggested && s.prov_lan_suggested.usable) || (s.prov_dns_suggested && s.prov_dns_suggested.usable) ? `<button class="btn" style="margin-left:8px" onclick="fillLanFromFleet()"><i class="ti ti-wand"></i> Use fleet values</button>` : ''}</div>` : `<div class="help">No router has reported a LAN address yet — the documented defaults apply until one does.</div>`}
      ${field('Default admin / root password', 'prov_admin_password', '', { mono: true, ph: s.has_prov_admin_password ? 'unchanged' : 'used for any unit with no password of its own' })}
      <div class="help">Set on every router that has no admin password of its own (its stage-2 config sets it), and tried by the server whenever a router rejects its stored password.</div>
      <h3 style="margin:18px 0 8px;font-size:14px"><i class="ti ti-key"></i> Management SSH key</h3>
      <div class="help">The server's own root key. It is baked into every new firmware image and installed by every configuration, so the server can still get in when no password works. The private half stays on the server's disk.</div>
      ${s.mgmt_ssh_pubkey
        ? `<div class="fld"><label class="fl">Public key (safe to share)</label><textarea readonly rows="2" style="font-family:var(--mono);font-size:12px;background:var(--surface2)">${esc(s.mgmt_ssh_pubkey)}</textarea></div>
           <div class="small sec-muted">Fallbacks active: key ${s.mgmt_ssh_fallbacks && s.mgmt_ssh_fallbacks.key ? 'yes' : 'NO'}, default password ${s.mgmt_ssh_fallbacks && s.mgmt_ssh_fallbacks.password ? 'yes' : 'no'}</div>`
        : `<div class="small" style="color:var(--warn,#b45309)">No management key yet.</div>`}
      <div style="display:flex;gap:10px;margin-top:8px;flex-wrap:wrap">
        <button class="btn" onclick="genMgmtKey(${s.mgmt_ssh_pubkey ? 'true' : 'false'})"><i class="ti ti-key"></i> ${s.mgmt_ssh_pubkey ? 'Replace key…' : 'Generate key'}</button>
        ${s.mgmt_ssh_pubkey ? `<button class="btn" onclick="pushMgmtKey()" title="Install the key on every reachable OpenWrt router that is not archived"><i class="ti ti-send"></i> Install on deployed OpenWrt routers</button>` : ''}
      </div>
      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap"><button class="btn primary" onclick="saveProv()"><i class="ti ti-check"></i> Save</button>
      <button class="btn" onclick="regenProv()" title="Replace the provisioning token — configs already on routers keep the old token and will stop phoning home until re-loaded"><i class="ti ti-refresh"></i> Regenerate token</button></div>
      <div class="help">Set the public URL (reachable from devices' WAN over HTTPS). Per-device default configs are on each device's Config backups page; the provisioning node uses the generic config + these bench WiFi/admin defaults.</div>
    </div>
    <div class="card" style="padding:16px" id="billcfg">
      <h2 style="margin-bottom:12px"><i class="ti ti-file-invoice"></i> Billing &amp; Stripe</h2>
      <div class="grid2">${field('Company name (on invoices/emails)', 'bill_company', s.bill_company, { ph: 'GeekFi WiFi' })}${field('Invoice number prefix', 'bill_prefix', s.bill_prefix, { mono: true })}</div>
      ${field('Next invoice number', 'bill_next', s.bill_next, { mono: true })}
      ${field('Business time zone', 'time_zone', s.time_zone, { mono: true, ph: 'e.g. America/Phoenix — blank = UTC' })}
      <div class="help">What "today" means for invoice dates and the suspension clock (days late, holds, warnings). The same name is written onto every OpenWrt router when its default config is applied, so a factory reset comes back on this clock. Blank still means America/Phoenix on the routers.</div>
      ${field('Stripe secret key', 'stripe_secret', '', { mono: true, ph: s.has_stripe_secret ? 'unchanged' : 'sk_live_… (Stripe → Developers → API keys)' })}
      ${field('Stripe webhook signing secret', 'stripe_webhook_secret', '', { mono: true, ph: s.has_stripe_webhook_secret ? 'unchanged' : 'whsec_… (add the endpoint first, see below)' })}
      <div class="help">Invoices live in this platform; Stripe only processes card &amp; ACH payments — card data never touches this server. In Stripe → Developers → Webhooks, add endpoint <span class="mono">${esc((s.public_base_url || 'https://your-domain') + '/stripe/webhook')}</span> with events <span class="mono">checkout.session.completed</span>, <span class="mono">checkout.session.async_payment_succeeded</span>, <span class="mono">checkout.session.async_payment_failed</span>, then paste its signing secret above so online payments mark invoices paid automatically.</div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
        <button class="btn primary" onclick="saveBillingCfg()"><i class="ti ti-check"></i> Save</button>
        <button class="btn" onclick="testStripe()" title="Verify the secret key against the Stripe API">Test Stripe</button>
        <a class="btn" href="/api/billing/backup" title="Download all invoices, payments, products and schedules as one JSON file"><i class="ti ti-download"></i> Download backup</a>
        <button class="btn" onclick="$('#billRestoreFile').click()" title="Load a billing backup file (replaces current billing data)"><i class="ti ti-upload"></i> Restore backup</button>
        <input type="file" id="billRestoreFile" accept="application/json,.json" style="display:none" onchange="restoreBilling(this)"/>
      </div>
      <div id="billout"></div>
    </div>
    <div class="card" style="padding:16px" id="gws">
      <h2 style="margin-bottom:12px"><i class="ti ti-brand-google"></i> Google Workspace mail</h2>
      <div id="gwsBody" class="small sec-muted">Loading…</div>
    </div>
    <div class="card" style="padding:16px" id="mail">
      <h2 style="margin-bottom:12px"><i class="ti ti-mail"></i> Email notifications (SMTP)</h2>
      <div class="help" style="margin-bottom:10px"><i class="ti ti-info-circle"></i> This is for system notifications only — access requests and the like.
        Customer and vendor correspondence goes through Google Workspace above.
        <b>Google switched off username-and-password SMTP for Workspace accounts in March 2025</b>, so these fields
        will not work against a Workspace mailbox unless the password here is an App Password.</div>
      <div class="grid2">${field('SMTP host', 'smtp_host', s.smtp_host, { mono: true, ph: 'smtp.example.com' })}${field('SMTP port', 'smtp_port', s.smtp_port, { mono: true, ph: '587' })}</div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="smtpSecure" ${s.smtp_secure ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Use TLS/SSL (port 465)</div><div class="small sec-muted">Leave off for STARTTLS on 587.</div></div></label>
      <div class="grid2">${field('SMTP username', 'smtp_user', s.smtp_user, { mono: true })}${field('SMTP password', 'smtp_pass', '', { mono: true, ph: s.has_smtp_pass ? 'unchanged' : '' })}</div>
      <div class="grid2">${field('From address', 'mail_from', s.mail_from, { mono: true, ph: 'noreply@geekitek.com' })}${field('Access requests → notify', 'access_notify_email', s.access_notify_email, { mono: true, ph: 'access@geekitek.com' })}</div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center"><button class="btn primary" onclick="saveMail()"><i class="ti ti-check"></i> Save</button>
        <input id="mailTestTo" placeholder="test recipient (optional)" style="flex:1;min-width:160px;font-family:var(--mono)"/>
        <button class="btn" onclick="sendTestMail()"><i class="ti ti-send"></i> Send test</button></div>
      <div class="help">New site-access requests email the "notify" address; approving/denying a request emails the requester. Requires a working SMTP server + From address. Save before sending a test.</div>
    </div>
    <div class="card" style="padding:16px" id="messaging">
      <h2 style="margin-bottom:12px"><i class="ti ti-messages"></i> Ticket messaging (SMS · WhatsApp · iMessage · FaceTime)</h2>
      <div class="small sec-muted" style="margin:-6px 0 12px">Two-way ticket messaging. Outbound email uses the SMTP settings above; SMS/WhatsApp use Twilio or Telnyx; iMessage and FaceTime go through the Mac signed into 602-456-5656.</div>
      <div class="grid2">${field('SMS provider', 'sms_provider', s.sms_provider, { type: 'select', options: [{ v: 'twilio', l: 'Twilio' }, { v: 'telnyx', l: 'Telnyx' }] })}${field('WhatsApp provider', 'whatsapp_provider', s.whatsapp_provider, { type: 'select', options: [{ v: 'twilio', l: 'Twilio' }, { v: 'telnyx', l: 'Telnyx' }] })}</div>
      <div style="border-top:.5px solid var(--border);margin:10px 0;padding-top:10px"><b class="small">Twilio</b></div>
      ${field('Account SID', 'twilio_sid', s.twilio_sid, { mono: true, ph: 'ACxxxx…' })}
      ${field('Auth token', 'twilio_token', '', { mono: true, ph: s.has_twilio_token ? 'unchanged' : 'Twilio auth token' })}
      <div class="grid2">${field('SMS from number', 'twilio_sms_from', s.twilio_sms_from, { mono: true, ph: '+1555…' })}${field('WhatsApp sender', 'twilio_wa_from', s.twilio_wa_from, { mono: true, ph: '+1555… (WA-enabled)' })}</div>
      <div class="grid2">${field('Messaging Service SID (enables RCS)', 'twilio_messaging_service_sid', s.twilio_messaging_service_sid, { mono: true, ph: 'MG…' })}${field('RCS fallback SMS number', 'twilio_rcs_fallback_from', s.twilio_rcs_fallback_from, { mono: true, ph: '+1555… (optional)' })}</div>
      <div class="help" id="rcsHelp"></div>
      <div style="border-top:.5px solid var(--border);margin:10px 0;padding-top:10px"><b class="small">Telnyx</b></div>
      ${field('API key', 'telnyx_key', '', { mono: true, ph: s.has_telnyx_key ? 'unchanged' : 'KEYxxxx…' })}
      <div class="grid2">${field('SMS from number', 'telnyx_sms_from', s.telnyx_sms_from, { mono: true, ph: '+1555…' })}${field('WhatsApp sender', 'telnyx_wa_from', s.telnyx_wa_from, { mono: true, ph: '+1555…' })}</div>
      ${field('Messaging profile ID (optional)', 'telnyx_profile', s.telnyx_profile, { mono: true })}
      <div style="border-top:.5px solid var(--border);margin:10px 0;padding-top:10px"><b class="small">Inbound email</b></div>
      ${field('Receive replies via', 'email_inbound_method', s.email_inbound_method, { type: 'select', options: [{ v: 'imap', l: 'IMAP mailbox polling' }, { v: 'webhook', l: 'Provider webhook (Mailgun/Postmark/SendGrid)' }] })}
      <div class="grid2">${field('IMAP host', 'imap_host', s.imap_host, { mono: true, ph: 'imap.gmail.com' })}${field('IMAP port', 'imap_port', s.imap_port, { mono: true, ph: '993' })}</div>
      <div class="grid2">${field('IMAP username', 'imap_user', s.imap_user, { mono: true, ph: 'support@geekitek.com' })}${field('IMAP password', 'imap_pass', '', { mono: true, ph: s.has_imap_pass ? 'unchanged' : 'mailbox / app password' })}</div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="imapTls" ${s.imap_tls ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Use TLS (port 993)</div><div class="small sec-muted">The mailbox is polled about once a minute for unseen mail.</div></div></label>
      <div style="border-top:.5px solid var(--border);margin:10px 0;padding-top:10px"><b class="small">Mac iMessage / FaceTime bridge</b></div>
      <div class="small sec-muted" style="margin:0 0 10px">Runs on the Mac that stays signed into Messages as +1 (602) 456-5656. Put that Mac on the same ZeroTier network or WireGuard overlay as this server, and use its overlay address. Do not expose it on the public internet.</div>
      <div class="grid2">${field('Bridge URL', 'imessage_bridge_url', s.imessage_bridge_url, { mono: true, ph: 'http://10.20.1.50:8787' })}${field('Bridge token', 'imessage_bridge_token', '', { mono: true, ph: s.has_imessage_bridge_token ? 'unchanged' : 'from the Mac config.json' })}</div>
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveMessaging()"><i class="ti ti-check"></i> Save</button></div>
      <div class="box" style="margin-top:12px"><div class="small" style="margin-bottom:6px"><b>Inbound webhook URLs</b> — paste these into your provider consoles${s.inbound_secret ? '' : ' (save once to generate the secret)'}:</div>
        ${s.inbound_secret && s.public_base_url_effective ? `
        <div class="fld"><label class="fl">Twilio (SMS + WhatsApp)</label><input readonly value="${esc(s.public_base_url_effective + '/inbound/twilio/' + s.inbound_secret)}" style="font-family:var(--mono);background:var(--surface2)"/></div>
        <div class="fld"><label class="fl">Telnyx (SMS + WhatsApp)</label><input readonly value="${esc(s.public_base_url_effective + '/inbound/telnyx/' + s.inbound_secret)}" style="font-family:var(--mono);background:var(--surface2)"/></div>
        <div class="fld"><label class="fl">Email (Mailgun / Postmark / SendGrid parse)</label><input readonly value="${esc(s.public_base_url_effective + '/inbound/email/' + s.inbound_secret)}" style="font-family:var(--mono);background:var(--surface2)"/></div>
        <div class="fld"><label class="fl">Mac bridge (iMessage · FaceTime · RCS/SMS from Messages.app)</label><input readonly value="${esc(s.public_base_url_effective + '/inbound/imessage/' + s.inbound_secret)}" style="font-family:var(--mono);background:var(--surface2)"/></div>` : '<div class="small sec-muted">Set the Public server URL (in Zero-touch provisioning) and save this section to generate your webhook URLs.</div>'}
        <div class="help">For email replies to thread automatically, keep the <span class="mono">[TKT-####]</span> subject tag and the <span class="mono">Reply-To</span> address intact (both are set on outgoing mail). A connected Google mailbox is checked about once a minute; IMAP is only needed when mail is not in Workspace. On the Mac, set <span class="mono">webhookUrl</span> to this server’s ZeroTier or WireGuard address plus <span class="mono">/inbound/imessage/…</span>, so that traffic stays on the management overlay.</div></div>
    </div>
    <div class="card"><div class="row rowlink" onclick="location.hash='#/importwiz'">
      <i class="ti ti-table-import sec-muted"></i>
      <div style="flex:1;min-width:0"><div>Import a spreadsheet</div><div class="small sec-muted">Upload a CSV or Excel file, check how it's been read, then approve it</div></div>
      <i class="ti ti-chevron-right muted"></i></div>
      <div class="row rowlink" onclick="location.hash='#/import'">
      <i class="ti ti-file-import sec-muted"></i>
      <div style="flex:1;min-width:0"><div>Import from Invoice Ninja</div><div class="small sec-muted">Bring clients, invoices &amp; payments across from a JSON export</div></div>
      <i class="ti ti-chevron-right muted"></i></div></div>
    <div class="card" style="padding:16px" id="devicetokens">
      <h2 style="margin-bottom:4px"><i class="ti ti-device-mobile"></i> Phone &amp; tablet access</h2>
      <div class="small sec-muted" style="margin-bottom:12px">Each device gets its own key, so a lost
        phone can be shut off on its own without touching anyone else's. A key is shown once when
        it is created and never again — if it is lost, revoke it and issue another.</div>
      <div id="tokenList" class="muted small">Loading…</div>
      <div class="help" style="margin-top:8px">This browser is running build
        <span class="mono" id="buildId">${esc(window.APP_BUILD || '…')}</span>. If a device is
        behaving differently from what you expect, check its build matches.</div>
      <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;align-items:flex-end">
        <div class="fld" style="margin:0;flex:1;min-width:180px"><label class="fl">Device name</label>
          <input id="tokName" placeholder="e.g. Jon's iPhone"/></div>
        <div class="fld" style="margin:0;width:130px"><label class="fl">Type</label>
          <select id="tokPlatform"><option value="ios">iPhone</option><option value="ipados">iPad</option><option value="other">Other</option></select></div>
        <button class="btn primary" onclick="addToken()"><i class="ti ti-plus"></i> Add device</button></div>
    </div>
    <div class="card" style="padding:16px" id="accesscfg">
      <h2 style="margin-bottom:12px"><i class="ti ti-id-badge-2"></i> Site access</h2>
      ${field('Auto check-out time (HH:MM, blank = off)', 'auto_checkout_at', s.auto_checkout_at, { mono: true, ph: 'e.g. 18:00' })}
      <div class="help">Any visitor still checked in at this time each day is automatically checked out (uses the server's local time). Manual check-out emails the visitor; auto check-out does not.</div>
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveAccessCfg()"><i class="ti ti-check"></i> Save</button></div>
    </div>
    <div class="card" style="padding:16px" id="billing">
      <h2 style="margin-bottom:12px"><i class="ti ti-file-invoice"></i> Billing agreements</h2>
      <div class="fld"><label class="fl">Invoice terms / billing agreement</label>
        <textarea name="invoice_terms" rows="6" placeholder="Terms &amp; billing agreement attached to one-time invoices…">${esc(s.invoice_terms || '')}</textarea></div>
      <div class="fld"><label class="fl">Recurring invoice terms / billing agreement</label>
        <textarea name="recurring_invoice_terms" rows="6" placeholder="Terms &amp; billing agreement attached to recurring / subscription invoices…">${esc(s.recurring_invoice_terms || '')}</textarea></div>
      <div class="help">These are attached to the corresponding invoices (one-time vs recurring). Plain text — line breaks are preserved.</div>
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" onclick="saveBilling()"><i class="ti ti-check"></i> Save</button></div>
    </div>
    <div class="card" style="padding:16px" id="nodes">
      <h2 style="margin-bottom:12px"><i class="ti ti-server-cog"></i> Provisioning nodes (Netinstall benches)</h2>
      ${nodes.map(n => `<div class="row"><i class="ti ti-server-2 sec-muted"></i>
        <div style="flex:1;min-width:0"><div>${esc(n.name)}</div><div class="small sec-muted">${esc(n.location || '')}${n.last_seen ? ' · last seen ' + esc(n.last_seen) : ' · never connected'}</div></div>
        <button class="btn sm" onclick="delNode(${n.id})" title="Delete this provisioning node (its token stops working)"><i class="ti ti-trash"></i> Delete</button></div>`).join('') || '<div class="row muted">No provisioning nodes yet</div>'}
      <div class="box" style="margin-top:10px"><div class="grid2">${field('Node name', 'nodename', '', { ph: 'e.g. Bench-1' })}${field('Location', 'nodeloc', '', { ph: 'optional' })}</div>
        <div style="display:flex;justify-content:flex-end"><button class="btn" onclick="addNode()"><i class="ti ti-plus"></i> Add node</button></div></div>
      <div id="nodeTok"></div>
      <div class="help">Each bench node uses its token to pull packages + the generic config and to enroll devices. The token is shown once when created.</div>
    </div>`;
  loadTokens();   // fills the phone & tablet card once the page is on screen
  describeRcs(s); // says what the messaging settings will actually do, not just that they are set
  wgStatus();
  loadWorkspace();
}

// ---------- Google Workspace mail ----------
//
// The setup this drives has several ways to be almost-right, and Google reports most of them
// identically, so the card is built around telling you which one you have rather than showing a
// green tick. The two-address distinction is surfaced in the form itself for the same reason: on a
// Workspace carrying several domains, the address you sign in with and the address customers see
// are different things, and one field for both works until it silently does not.
async function loadWorkspace() {
  const el = $('#gwsBody'); if (!el) return;
  let cred, boxes;
  try { [cred, boxes] = await Promise.all([api('/mail/credential'), api('/mail/mailboxes')]); }
  catch (e) { el.innerHTML = `<div class="small">Could not load: ${esc(e.message)}</div>`; return; }

  const admin = isAdmin();

  if (!cred.configured || !cred.valid) {
    el.innerHTML = `
      ${cred.configured && !cred.valid ? `<div class="banner-warn small" style="margin-bottom:10px;color:var(--danger)">The saved key is not usable: ${esc(cred.error || '')}</div>` : ''}
      <div class="small sec-muted" style="margin-bottom:10px">
        Connects customer and vendor mail through the Gmail API using a service account, so no
        mailbox password is stored anywhere and nothing depends on one person's account.
        The full walkthrough is in <span class="mono">docs/google-workspace.md</span>.
      </div>
      <label class="fl">Service account JSON key</label>
      <textarea id="gwsKey" rows="5" spellcheck="false" placeholder='{ "type": "service_account", "project_id": … }'
        style="width:100%;font-family:var(--mono);font-size:12px" ${admin ? '' : 'disabled'}></textarea>
      <div class="help">Paste the whole file. It is stored server-side, never sent back to the browser, and can be removed at any time.</div>
      ${admin ? `<button class="btn primary" style="margin-top:10px" onclick="saveWorkspaceKey()"><i class="ti ti-check"></i> Save key</button>`
              : `<div class="help">Admin only.</div>`}`;
    return;
  }

  el.innerHTML = `
    <div class="box" style="margin-bottom:12px">
      <div class="small"><b>Service account</b> <span class="mono">${esc(cred.client_email)}</span></div>
      <div class="small" style="margin-top:6px"><b>Client ID</b> <span class="mono">${esc(cred.client_id || 'unknown')}</span>
        <button class="btn sm" style="margin-left:6px" onclick="copyText('${esc(cred.client_id || '')}')"><i class="ti ti-copy"></i> Copy</button></div>
      <div class="small" style="margin-top:6px"><b>Scopes to authorise</b></div>
      <div class="mono small" style="word-break:break-all">${cred.scopes.join(',<wbr>')}</div>
      <button class="btn sm" style="margin-top:6px" onclick="copyText(${JSON.stringify(cred.scopes.join(',')).replace(/"/g, '&quot;')})"><i class="ti ti-copy"></i> Copy scopes</button>
      <div class="help">Paste these two into Admin Console → Security → Access and data control → API controls → Manage domain-wide delegation.</div>
      ${admin ? `<button class="btn sm" style="margin-top:8px" onclick="removeWorkspaceKey()"><i class="ti ti-trash"></i> Remove key</button>` : ''}
    </div>

    <div class="small" style="font-weight:500;margin-bottom:6px">Mailboxes</div>
    ${boxes.length ? boxes.map(m => `
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:0">
          <div>${esc(m.label)} <span class="tag">${esc(m.purpose)}</span>${m.enabled ? '' : ' <span class="tag">disabled</span>'}</div>
          <div class="small sec-muted">Signs in as <span class="mono">${esc(m.impersonate_as)}</span></div>
          <div class="small sec-muted">Sends as <span class="mono">${esc(m.send_as || m.impersonate_as)}</span>${m.send_as ? '' : ' (same)'}</div>
          <div class="small" style="margin-top:4px">${Array.isArray(m.verified_send_as)
            ? (m.verified_send_as.length
              ? 'Aliases Gmail allows: ' + m.verified_send_as.map(a => `<span class="mono">${esc(a)}</span>`).join(', ')
              : '<span class="sec-muted">Gmail returned no send-as addresses</span>')
            : '<span class="sec-muted">Aliases not checked yet</span>'}</div>
          <div class="small ${m.verified_at ? '' : 'sec-muted'}">${m.verified_at ? '✓ verified ' + esc(m.verified_at) : 'not yet tested'}</div>
          ${m.last_sync_error ? `<div class="small" style="color:var(--danger)">Inbox check failed: ${esc(m.last_sync_error)}</div>` : (m.last_sync_at ? `<div class="small sec-muted">Inbox checked ${esc(m.last_sync_at)}</div>` : '')}
        </div>
        <div style="display:flex;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end">
          <button class="btn sm" onclick="recheckAliases(${m.id})" title="Ask Gmail again which addresses this mailbox may send as"><i class="ti ti-refresh"></i> Re-check aliases</button>
          <button class="btn sm" onclick="checkMailboxReplies(${m.id})" title="Read new mail in this mailbox and file customer replies"><i class="ti ti-inbox"></i> Check for replies</button>
          <button class="btn sm" onclick="testMailbox(${m.id})"><i class="ti ti-plug"></i> Test connection</button>
          ${admin ? `<button class="btn sm" onclick="removeMailbox(${m.id})"><i class="ti ti-trash"></i> Remove</button>` : ''}
        </div>
      </div>
      <div id="mbtest-${m.id}"></div>
    `).join('') : '<div class="row muted">No mailboxes connected yet.</div>'}

    ${admin ? `
    <div class="box" style="margin-top:12px">
      <div class="grid2">
        ${field('Label', 'gwsLabel', '', { ph: 'Support' })}
        ${field('Purpose', 'gwsPurpose', 'customer', { type: 'select', options: [
          { v: 'customer', l: 'Customer mail' }, { v: 'vendor', l: 'Vendors / carriers' },
          { v: 'billing', l: 'Billing' }, { v: 'other', l: 'Other' }] })}
      </div>
      ${field('Signs in as — the PRIMARY address on that account', 'gwsImpersonate', '', { mono: true, ph: 'support@geekfiwifi.com' })}
      <div class="help" style="margin-top:-6px">This must be the address the account actually signs in with. Google refuses an alias here,
        and the error it returns reads like a broken credential rather than the wrong address. If unsure, enter your best guess —
        the connection test reports the real one and offers to correct it.</div>
      ${field('Sends as (what customers see)', 'gwsSendAs', '', { mono: true, ph: 'support@geekitek.com — leave blank if the same' })}
      <div class="help" style="margin-top:-6px">Leave blank unless mail should go out from a different domain than the sign-in address.</div>
      <div style="display:flex;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="addMailbox()"><i class="ti ti-plus"></i> Add mailbox</button></div>
    </div>` : ''}`;
}

async function saveWorkspaceKey() {
  const key = ($('#gwsKey') || {}).value || '';
  try { await api('/mail/credential', { method: 'PUT', body: { key } }); toast('Key saved'); loadWorkspace(); }
  catch (e) { toast(e.message); }
}
async function removeWorkspaceKey() {
  if (!confirm('Remove the service account key? Connected mailboxes stop working until a key is saved again.')) return;
  try { await api('/mail/credential', { method: 'DELETE' }); toast('Removed'); loadWorkspace(); }
  catch (e) { toast(e.message); }
}
async function addMailbox() {
  const body = {
    label: ($('[name=gwsLabel]') || {}).value,
    purpose: ($('[name=gwsPurpose]') || {}).value,
    impersonate_as: ($('[name=gwsImpersonate]') || {}).value,
    send_as: ($('[name=gwsSendAs]') || {}).value
  };
  try { await api('/mail/mailboxes', { body }); toast('Added — now run the connection test'); loadWorkspace(); }
  catch (e) { toast(e.message); }
}
async function removeMailbox(id) {
  if (!confirm('Remove this mailbox? Mail already filed against records is kept.')) return;
  try { await api('/mail/mailboxes/' + id, { method: 'DELETE' }); toast('Removed'); loadWorkspace(); }
  catch (e) { toast(e.message); }
}

async function checkMailboxReplies(id) {
  const out = document.getElementById('mbtest-' + id);
  if (out) out.innerHTML = '<div class="small sec-muted" style="padding:6px 14px">Checking the mailbox for replies…</div>';
  try {
    const r = await api('/mail/mailboxes/' + id + '/sync', { body: {} });
    const n = r.ingested || 0;
    toast(n ? `Filed ${n} repl${n === 1 ? 'y' : 'ies'}` : 'No new replies');
    loadWorkspace();
  } catch (e) {
    if (out) out.innerHTML = `<div class="small" style="padding:6px 14px;color:var(--danger)">${esc(e.message)}</div>`;
    else toast(e.message);
  }
}

async function recheckAliases(id) {
  const out = document.getElementById('mbtest-' + id);
  if (out) out.innerHTML = '<div class="small sec-muted" style="padding:6px 14px">Asking Gmail for send-as addresses…</div>';
  try {
    const r = await api('/mail/mailboxes/' + id + '/aliases', { body: {} });
    const n = (r.aliases || []).length;
    toast(n ? `Found ${n} send-as address${n === 1 ? '' : 'es'}` : 'Gmail returned no send-as addresses');
    loadWorkspace();
  } catch (e) {
    if (out) out.innerHTML = `<div class="small" style="padding:6px 14px;color:var(--danger)">${esc(e.message)}</div>`;
    else toast(e.message);
  }
}

/**
 * Show every check, not a verdict.
 *
 * Several outcomes are "connected, but something will go wrong later" — most importantly a From
 * address the account may not use, which Gmail does not refuse but silently rewrites. Collapsing
 * that into a tick would hide the one thing worth knowing.
 */
async function testMailbox(id) {
  const out = document.getElementById('mbtest-' + id); if (!out) return;
  out.innerHTML = '<div class="small sec-muted" style="padding:6px 14px">Connecting to Google…</div>';
  let r;
  try { r = await api(`/mail/mailboxes/${id}/test`, { body: {} }); }
  catch (e) { out.innerHTML = `<div class="small" style="padding:6px 14px;color:var(--danger)">${esc(e.message)}</div>`; return; }

  const icon = (c) => c.ok && !c.warn ? '<span style="color:var(--success)">✓</span>'
    : c.warn ? '<span style="color:var(--warn)">!</span>' : '<span style="color:var(--danger)">✗</span>';
  const adopt = r.checks.find(c => c.suggest_impersonate_as);

  out.innerHTML = `<div style="padding:4px 14px 12px">
    ${r.checks.map(c => `<div class="small" style="margin:5px 0;display:flex;gap:8px">
      ${icon(c)}<div><b>${esc(c.name)}</b> — ${esc(c.detail)}</div></div>`).join('')}
    ${adopt ? `<button class="btn sm" style="margin-top:6px" onclick="adoptPrimary(${id}, '${esc(adopt.suggest_impersonate_as)}')">
        <i class="ti ti-check"></i> Use ${esc(adopt.suggest_impersonate_as)} instead</button>` : ''}
  </div>`;
}

async function adoptPrimary(id, address) {
  try { await api(`/mail/mailboxes/${id}/adopt-primary`, { body: { impersonate_as: address } }); toast('Updated — test again'); loadWorkspace(); }
  catch (e) { toast(e.message); }
}
async function saveSettings() {
  const z = collect('#zt'), w = collect('#wg'), bk = collect('#bak');
  const d = Object.assign({}, z, w, bk);
  if ($('#backupSsh')) d.backup_enable_ssh = $('#backupSsh').checked;
  if ($('#gnssBoot')) d.gnss_enable_on_boot = $('#gnssBoot').checked;
  if (!d.zt_api_token) delete d.zt_api_token; // blank = keep existing
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderSettings(); } catch (e) { toast(e.message); }
}
async function saveProv() {
  const d = collect('#prov');
  d.allow_auto_enroll = $('#autoEnroll').checked;
  if (!d.prov_wifi_password) delete d.prov_wifi_password;
  if (!d.prov_admin_password) delete d.prov_admin_password;
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderSettings(); } catch (e) { toast(e.message); }
}
// Fill the LAN fields from what the fleet reports. Explicitly a button rather than automatic: a
// silent overwrite would undo a deliberate change the moment a poll disagreed with it.
async function fillLanFromFleet() {
  try {
    const s = await api('/settings');
    const lan = s.prov_lan_suggested && s.prov_lan_suggested.usable ? s.prov_lan_suggested.value : null;
    const dns = s.prov_dns_suggested && s.prov_dns_suggested.usable ? s.prov_dns_suggested.value : null;
    if (!lan && !dns) return toast('No single value is common enough across the fleet to suggest');
    const body = {};
    if (lan) body.prov_lan_address = lan;
    if (dns) body.prov_dns_servers = dns;
    await api('/settings', { method: 'PUT', body: JSON.stringify(body) });
    toast('Filled from the fleet'); renderSettings();
  } catch (e) { toast(e.message); }
}
async function saveMail() {
  const d = collect('#mail');
  d.smtp_secure = $('#smtpSecure').checked;
  if (!d.smtp_pass) delete d.smtp_pass;
  delete d.mailTestTo;
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderSettings(); } catch (e) { toast(e.message); }
}
async function saveMessaging() {
  const d = collect('#messaging');
  d.imap_tls = $('#imapTls').checked;
  for (const k of ['twilio_token', 'telnyx_key', 'imap_pass', 'imessage_bridge_token']) if (!d[k]) delete d[k]; // blank = keep existing secret
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Messaging settings saved'); renderSettings(); } catch (e) { toast(e.message); }
}
async function loadTokens() {
  const el = document.getElementById('tokenList');
  if (!el) return;
  try {
    const list = await api('/tokens');
    const mine = list.filter(t => !t.revoked_at);
    el.innerHTML = mine.length ? mine.map(t => `
      <div class="row" style="padding:10px 0">
        <i class="ti ti-${t.platform === 'ipados' ? 'device-ipad' : t.platform === 'ios' ? 'device-mobile' : 'device-desktop'} sec-muted"></i>
        <div style="flex:1;min-width:0">
          <div>${esc(t.name)} <span class="tag mono">${esc(t.prefix)}…</span></div>
          <div class="small sec-muted">Added ${esc(t.created_at)}${t.last_used_at
            ? ` · last used ${esc(t.last_used_at)}${t.last_ip ? ' from ' + esc(t.last_ip) : ''}`
            : ' · never used'}</div></div>
        <button class="btn sm danger" onclick="revokeToken(${t.id}, ${esc(JSON.stringify(t.name))})"><i class="ti ti-trash"></i> Revoke</button>
      </div>`).join('') : '<div class="muted small">No devices yet.</div>';
  } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

async function addToken() {
  const name = ($('#tokName').value || '').trim();
  if (!name) { toast('Give the device a name'); return; }
  try {
    const r = await api('/tokens', { method: 'POST', body: JSON.stringify({ name, platform: $('#tokPlatform').value }) });
    $('#tokName').value = '';
    // Shown once. Deliberately a blocking dialog rather than a toast that can scroll away, because
    // there is no way to retrieve this afterwards.
    window.prompt(`Key for "${name}" — copy it into the app now. It cannot be shown again.`, r.token);
    await loadTokens();
    toast('Device added');
  } catch (e) { toast(e.message); }
}

async function revokeToken(id, name) {
  if (!confirm(`Revoke "${name}"?\n\nThat device will stop working immediately and will need a new key.`)) return;
  try { await api('/tokens/' + id, { method: 'DELETE' }); await loadTokens(); toast('Device revoked'); }
  catch (e) { toast(e.message); }
}

async function saveAccessCfg() {
  const d = collect('#accesscfg');
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderSettings(); } catch (e) { toast(e.message); }
}
async function saveBilling() {
  const d = collect('#billing');
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Billing agreements saved'); } catch (e) { toast(e.message); }
}
async function sendTestMail() {
  const to = $('#mailTestTo').value.trim();
  toast('Sending test email…');
  try { const r = await api('/settings/mail-test', { method: 'POST', body: JSON.stringify({ to }) }); toast('Test email sent to ' + r.to); } catch (e) { toast('Email failed: ' + e.message); }
}
async function addNode() {
  const d = collect('#nodes');
  if (!d.nodename) { toast('Enter a node name'); return; }
  try {
    const r = await api('/nodes', { method: 'POST', body: JSON.stringify({ name: d.nodename, location: d.nodeloc }) });
    const box = $('#nodeTok');
    if (box) box.innerHTML = `<div class="box" style="margin-top:10px;border:1px solid var(--info)"><div class="small sec-muted" style="margin-bottom:4px">Node token (copy now — shown once):</div>
      <textarea readonly rows="2" style="font-family:var(--mono);font-size:12px">${esc(r.token)}</textarea></div>`;
    toast('Node added · copy the token now');
  } catch (e) { toast(e.message); }
}
async function delNode(id) {
  if (!confirm('Delete this provisioning node? Its token stops working.')) return;
  try { await api('/nodes/' + id, { method: 'DELETE' }); toast('Deleted'); renderSettings(); } catch (e) { toast(e.message); }
}
async function armProvision(id) {
  try { const r = await api(`/devices/${id}/provision-arm`, { method: 'POST', body: { minutes: 30 } }); toast(`Armed: one configuration fetch allowed in the next ${r.armed_minutes} min`); } catch (e) { toast(e.message); }
}
async function installMgmtKey(id) {
  try { const r = await api(`/devices/${id}/install-mgmt-key`, { method: 'POST' }); toast(`Management key ${r.result} (logged in via ${r.via})`); } catch (e) { toast(e.message); }
}
async function genMgmtKey(replacing) {
  if (replacing && !confirm('Replace the management SSH key?\n\nEvery router carries the CURRENT public key. After replacing, the server cannot use the key on any router until it has been given the new one (re-install, re-provision, or a new firmware image). The old key is kept on the server as a .previous file.')) return;
  try { await api('/settings/mgmt-ssh-key/generate', { method: 'POST', body: replacing ? { confirm: 'replace' } : {} }); toast(replacing ? 'Key replaced' : 'Key generated'); renderSettings(); } catch (e) { toast(e.message); }
}
async function pushMgmtKey() {
  if (!confirm('Install the management key on every reachable OpenWrt router (archived devices are skipped)? Existing keys on the routers are kept.')) return;
  toast('Installing… this logs in to each router in turn');
  try { const r = await api('/fleet/install-mgmt-key', { method: 'POST' });
    const bad = r.results.filter(x => !x.ok);
    alert(`Installed on ${r.succeeded} of ${r.total} OpenWrt routers.` + (bad.length ? '\n\nFailed:\n' + bad.map(x => `${x.name}: ${x.error}`).join('\n') : ''));
  } catch (e) { toast(e.message); }
}
async function regenProv() {
  if (!confirm('Regenerate the provision token? You must re-download and re-flash default configs that embed the old token.')) return;
  try { await api('/settings/provision/regenerate', { method: 'POST' }); toast('New token generated'); renderSettings(); } catch (e) { toast(e.message); }
}
async function regenWg() {
  if (!confirm('Regenerate the hub keypair? Existing device configs will need to be re-downloaded.')) return;
  try { await api('/settings/wg/regenerate', { method: 'POST' }); toast('New hub key generated'); renderSettings(); } catch (e) { toast(e.message); }
}
async function ztSync() {
  try { const r = await api('/zerotier/sync', { method: 'POST' }); toast(`ZeroTier: updated ${r.updated} of ${r.members} members`); } catch (e) { toast(e.message); }
}
// ---------- ZeroTier status page ----------
let _ztMembers = [];
/**
 * One page for the whole WireGuard overlay.
 *
 * Everything here already existed as an API; what was missing was anywhere to see it. Hub status
 * lived in Settings, provisioning lived one device page at a time, and nothing showed the overlay
 * as a whole — so "which of our routers are actually on WireGuard, and is the hub in step with the
 * database" had no answer short of clicking through every device.
 */
async function renderWireGuard() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  view().innerHTML = '<h1>WireGuard</h1><div class="card" style="padding:20px">Reading the hub…</div>';

  let st, peers = [], devices = [];
  try {
    [st, peers, devices] = await Promise.all([
      api('/wireguard/status'),
      api('/wireguard/peers'),
      api('/devices')
    ]);
  } catch (e) {
    view().innerHTML = `<h1>WireGuard</h1><div class="card" style="padding:20px">Couldn't reach the hub: ${esc(e.message)}</div>`;
    return;
  }
  window._wgDevices = devices;

  const wgDevices = devices.filter(d => d.mgmt_overlay === 'WireGuard' && d.mgmt_address);
  // Handshakes are keyed by public key, which is the only thing the hub and the database agree on.
  const byKey = {};
  for (const p of (st.peers || [])) byKey[p.public_key] = p;

  const sync = st.sync || {};
  const drift = (sync.missing_on_hub || []).length + (sync.stale_on_hub || []).length;

  const hubCard = st.hub.available
    ? `<div class="grid3" style="margin:16px 0">
        <div class="metric"><div class="l">Hub</div><div class="v" style="color:var(--success)">up</div>
          <div class="small sec-muted">${esc(st.hub.endpoint || 'no endpoint set')}</div></div>
        <div class="metric"><div class="l">Peers on hub</div><div class="v">${(st.peers || []).length}</div>
          <div class="small sec-muted">${st.devices} expected</div></div>
        <div class="metric"><div class="l">Addresses used</div><div class="v">${st.capacity ? st.capacity.used : '—'}</div>
          <div class="small sec-muted">${st.capacity ? st.capacity.free + ' free in ' + esc(st.subnet) : ''}</div></div>
      </div>`
    : `<div class="card" style="padding:16px;margin:16px 0">
        <div style="color:var(--danger);font-weight:500">The hub is not reachable</div>
        <div class="small sec-muted" style="margin-top:6px">${esc(st.hub.reason || '')}</div>
        <div class="mono small" style="margin-top:8px">${esc(st.setup_command)}</div>
      </div>`;

  // Drift between the database and the hub is the failure nobody can see from either screen alone,
  // so it gets its own banner rather than being left to be inferred from two counts.
  const driftCard = (st.hub.available && drift)
    ? `<div class="card" style="padding:14px;margin-bottom:16px;border-left:3px solid var(--warn)">
        <div style="font-weight:500">The hub does not match the database</div>
        ${(sync.missing_on_hub || []).length ? `<div class="small">Missing from the hub: ${esc(sync.missing_on_hub.join(', '))}</div>` : ''}
        ${(sync.stale_on_hub || []).length ? `<div class="small">On the hub but not here: ${sync.stale_on_hub.length} peer(s) — these still have access</div>` : ''}
        <button class="btn sm primary" style="margin-top:10px" onclick="wgSyncNow()"><i class="ti ti-refresh"></i> Make the hub match</button>
      </div>`
    : '';

  // Clicking the row opens the config sheet — the buttons on the right stop the click so they keep
  // doing their own thing. `open` is the call as a string because these rows are built as markup;
  // it takes only a numeric id, so there is nothing here to escape.
  const row = (name, sub, key, addr, actions, open) => {
    const p = byKey[key];
    const live = p && p.online;
    const seen = p && p.last_handshake ? new Date(p.last_handshake).toLocaleString() : null;
    return `<div class="row rowlink" onclick="${open}" title="Open the config and QR code">
      <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${live ? 'var(--success)' : 'var(--text3)'};flex:none"></span>
      <div style="flex:1;min-width:0">
        <div>${esc(name)} <span class="mono small sec-muted">${esc(addr || '—')}</span></div>
        <div class="small sec-muted">${esc(sub)}${seen ? ' · last handshake ' + esc(seen) : (p ? ' · never connected' : ' · not on the hub')}</div>
      </div><div style="display:flex;gap:6px;flex:none" onclick="event.stopPropagation()">${actions}</div></div>`;
  };

  view().innerHTML = `<div class="head"><h1 style="flex:1">WireGuard</h1>
      <button class="btn" onclick="wgSyncNow()"><i class="ti ti-refresh"></i> Sync hub</button></div>
    ${hubCard}${driftCard}

    <div class="card">
      <div class="hd"><h2><i class="ti ti-router"></i> Devices · ${wgDevices.length}</h2>
        <button class="btn sm" onclick="wgAddDevice()"><i class="ti ti-plus"></i> Add a device</button></div>
      ${wgDevices.map(d => row(d.name, d.assigned_label || 'unassigned', d.wg_public_key, d.mgmt_address,
        `<button class="btn sm" onclick="wgDeviceConfig(${d.id})" title="Show the config and QR code — contains this device's private key, and the read is logged"><i class="ti ti-qrcode"></i> Config &amp; QR</button>`,
        `wgDeviceConfig(${d.id})`
      )).join('') || '<div class="row muted">No devices on WireGuard yet.</div>'}
    </div>

    <div class="card" style="margin-top:16px">
      <div class="hd"><h2><i class="ti ti-device-laptop"></i> Laptops &amp; phones · ${peers.length}</h2>
        <button class="btn sm" onclick="wgAddPeer()"><i class="ti ti-plus"></i> Add a laptop or phone</button></div>
      ${peers.map(p => row(
        p.name + (p.owner ? ' — ' + p.owner : ''),
        p.kind + (p.enabled ? '' : ' · DISABLED'),
        p.public_key, p.address,
        `<button class="btn sm" onclick="wgPeerConfig(${p.id})" title="Show the config and QR code — contains a private key, and the read is logged"><i class="ti ti-qrcode"></i> Config &amp; QR</button>
         <button class="btn sm" onclick="wgPeerToggle(${p.id}, ${p.enabled ? 0 : 1})" title="${p.enabled ? 'Revoke access immediately' : 'Restore access'}"><i class="ti ti-${p.enabled ? 'ban' : 'check'}"></i> ${p.enabled ? 'Disable' : 'Enable'}</button>
         <button class="btn sm" onclick="wgPeerDelete(${p.id})" title="Remove this peer and its hub access"><i class="ti ti-trash"></i> Remove</button>`,
        `wgPeerConfig(${p.id})`
      )).join('') || '<div class="row muted">No laptops or phones yet. Add one to give a technician access to the management overlay without ZeroTier.</div>'}
      <div class="help">These are people, not inventory — they have no site, model or customer, and nothing counts them as hardware. They share the same address pool as the devices above.</div>
    </div>
    <div id="wgout" style="margin-top:16px"></div>`;
}

async function wgSyncNow() {
  toast('Syncing the hub…');
  try { const r = await api('/wireguard/sync', { method: 'POST' });
    toast(r.ok ? `Hub synced (+${r.applied.added} ~${r.applied.updated} -${r.applied.removed})` : (r.reason || 'Sync failed'));
    renderWireGuard();
  } catch (e) { toast(e.message); }
}

/** Put an existing inventory device onto WireGuard. */
async function wgAddDevice() {
  const eligible = (window._wgDevices || []).filter(d => d.management_mode !== 'provider' && d.mgmt_overlay !== 'WireGuard');
  const out = $('#wgout'); if (!out) return;
  out.innerHTML = `<div class="card" style="padding:16px">
    <h2 style="margin-bottom:10px">Add a device to WireGuard</h2>
    ${eligible.length ? `<div class="fld"><label class="fl">Device</label>
      <select id="wgNewDev" class="inp">${eligible.map(d => `<option value="${d.id}">${esc(d.name)}${d.assigned_label ? ' — ' + esc(d.assigned_label) : ''}</option>`).join('')}</select></div>
      <div class="help">Generates a keypair, assigns the next free address, and adds it to the hub. If it is already on ZeroTier, that stays until you change its overlay.</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px">
        <button class="btn" onclick="document.getElementById('wgout').innerHTML=''">Cancel</button>
        <button class="btn primary" onclick="wgProvisionSelected()"><i class="ti ti-shield-lock"></i> Provision</button></div>`
      : '<div class="row muted">Every platform-managed device is already on WireGuard.</div>'}
  </div>`;
}
async function wgProvisionSelected() {
  const id = $('#wgNewDev') && $('#wgNewDev').value; if (!id) return;
  try { const r = await api(`/wireguard/devices/${id}/provision`, { method: 'POST' });
    toast(`Provisioned on ${r.address}`); renderWireGuard();
  } catch (e) { toast(e.message); }
}

/** Issue a config to a person's laptop or phone. */
async function wgAddPeer() {
  const out = $('#wgout'); if (!out) return;
  out.innerHTML = `<div class="card" style="padding:16px">
    <h2 style="margin-bottom:10px">Add a laptop or phone</h2>
    <div class="grid2">${field('Name', 'wgPeerName', '', { ph: "e.g. Jon's MacBook" })}${field('Person', 'wgPeerOwner', '', { ph: 'who it belongs to' })}</div>
    <div class="grid2">${field('Type', 'wgPeerKind', 'laptop', { type: 'select', options: [
      { v: 'laptop', l: 'Laptop' }, { v: 'phone', l: 'Phone' }, { v: 'desktop', l: 'Desktop' },
      { v: 'server', l: 'Server' }, { v: 'other', l: 'Other' }] })}${field('Notes', 'wgPeerNotes', '', { ph: 'optional' })}</div>
    <div class="help">Takes the next free address from the same pool as the devices. The config is shown once here and can be downloaded again later — each read is logged.</div>
    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px">
      <button class="btn" onclick="document.getElementById('wgout').innerHTML=''">Cancel</button>
      <button class="btn primary" onclick="wgCreatePeer()"><i class="ti ti-plus"></i> Create and show config</button></div>
  </div>`;
}
async function wgCreatePeer() {
  const name = ($('[name=wgPeerName]') || {}).value || '';
  if (!name.trim()) { toast('Give it a name'); return; }
  try {
    const r = await api('/wireguard/peers', { method: 'POST', body: {
      name, owner: ($('[name=wgPeerOwner]') || {}).value, kind: ($('[name=wgPeerKind]') || {}).value,
      notes: ($('[name=wgPeerNotes]') || {}).value } });
    toast(`Created on ${r.address}`);
    await renderWireGuard();
    wgPeerConfig(r.id);
  } catch (e) { toast(e.message); }
}
async function wgPeerToggle(id, enabled) {
  try { await api(`/wireguard/peers/${id}`, { method: 'PUT', body: { enabled } });
    toast(enabled ? 'Enabled' : 'Disabled — access revoked on the hub'); renderWireGuard();
  } catch (e) { toast(e.message); }
}
async function wgPeerDelete(id) {
  if (!confirm('Remove this peer? Its access is revoked on the hub immediately.')) return;
  try { await api(`/wireguard/peers/${id}`, { method: 'DELETE' }); toast('Removed'); renderWireGuard(); }
  catch (e) { toast(e.message); }
}
/**
 * The config sheet — one view for a router and for a laptop, because the thing a technician needs is
 * the same either way: the file, or a QR to point a phone at.
 *
 * `kind` is 'devices' or 'peers', which is literally the path segment. Keeping it to that rather
 * than a boolean means adding a third sort of peer later needs no new branch here.
 */
async function wgConfigSheet(kind, id) {
  let r;
  try { r = await api(`/wireguard/${kind}/${id}/config`); }
  catch (e) { toast(e.message); return; }

  const qrBlock = r.qr
    ? `<div class="qr-wrap">${r.qr}</div>
       <div class="help" style="text-align:center;margin-top:8px">Open the WireGuard app on the phone, tap <b>+</b> → <b>Scan from QR code</b>.</div>`
    : `<div class="card" style="padding:12px;margin:0"><div class="small">${esc(r.qr_error || 'No QR code for this config.')}</div></div>`;

  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="WireGuard configuration">
      <div class="hd" style="padding:12px 14px">
        <h2 style="min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(r.name)} <span class="mono small sec-muted">${esc(r.address)}</span></h2>
        <button class="btn sm" data-act="close" aria-label="Close"><i class="ti ti-x"></i></button>
      </div>
      <div class="sheet-body">
        ${qrBlock}
        <div style="display:flex;gap:8px;margin:14px 0">
          <button class="btn sm primary" data-act="download"><i class="ti ti-download"></i> Download .conf</button>
          <button class="btn sm" data-act="copy"><i class="ti ti-copy"></i> Copy</button>
        </div>
        <pre id="wgcfg" class="mono" style="white-space:pre-wrap;background:var(--surface2);padding:12px;border-radius:8px;font-size:12px;margin:0"></pre>
        <div class="help"><i class="ti ti-lock"></i> This contains a private key, and the read is in the activity log. Anyone who scans or receives it can reach the management overlay — send it over something you trust, or better, scan it off this screen.</div>
      </div>
    </div>`;

  // The config and filename go in as TEXT, never interpolated into markup or an onclick attribute.
  // A peer named with an apostrophe broke exactly that once; the repo has a test for the pattern.
  const pre = back.querySelector('#wgcfg');
  pre.textContent = r.config;
  pre.dataset.filename = r.filename;

  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', async (e) => {
    if (e.target === back || e.target.closest('[data-act=close]')) return close();
    if (e.target.closest('[data-act=download]')) return wgDownload();
    if (e.target.closest('[data-act=copy]')) {
      try { await navigator.clipboard.writeText(pre.textContent); toast('Copied — it is on your clipboard until you copy something else'); }
      catch { toast('Could not copy; select the text instead'); }
    }
  });
  document.body.appendChild(back);
  back.querySelector('[data-act=close]').focus();
}
function wgPeerConfig(id) { return wgConfigSheet('peers', id); }
function wgDeviceConfig(id) { return wgConfigSheet('devices', id); }
/**
 * Download the config currently on screen.
 *
 * Reads both the filename and the text out of the DOM rather than taking them as arguments baked
 * into an onclick attribute. The first version interpolated JSON.stringify(filename) straight into
 * the markup, which a peer named with an apostrophe would have broken out of — and the filename
 * derives from a name a user types. The repository has a test for exactly that pattern, and it
 * caught this.
 */
function wgDownload() {
  const pre = document.getElementById('wgcfg'); if (!pre) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([pre.textContent], { type: 'text/plain' }));
  a.download = pre.dataset.filename || 'wireguard.conf';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function renderZeroTier() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let data;
  try { data = await api('/zerotier/members'); }
  catch (e) { view().innerHTML = `<h1>ZeroTier</h1><div class="card" style="padding:20px">Couldn't load members: ${esc(e.message)}<div class="help" style="margin-top:8px">Set your network ID + API token under Settings.</div></div>`; return; }
  _ztMembers = data.members;
  view().innerHTML = `<div class="head"><h1 style="flex:1">ZeroTier</h1><button class="btn" onclick="ztSyncAll()"><i class="ti ti-refresh"></i> Sync IPs</button></div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Members</div><div class="v">${data.count}</div></div>
      <div class="metric"><div class="l">Online</div><div class="v" style="color:var(--success)">${data.online}</div></div>
      <div class="metric"><div class="l">Linked to a device</div><div class="v">${_ztMembers.filter(m => m.device).length}</div></div>
    </div>
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
      <input id="ztq" placeholder="Search name, node ID, or IP…" oninput="drawZt()" style="flex:1"/>
      <label class="small sec-muted" style="display:flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer"><input type="checkbox" id="ztUnassigned" onchange="drawZt()" style="width:auto"/> Unassigned only</label>
    </div>
    <div class="card" id="ztlist"></div>`;
  drawZt();
}
function drawZt() {
  const q = ($('#ztq') ? $('#ztq').value : '').toLowerCase();
  const unassignedOnly = $('#ztUnassigned') && $('#ztUnassigned').checked;
  const rows = _ztMembers.filter(m => (!q || (m.name + m.nodeId + (m.ip || '')).toLowerCase().includes(q)) && (!unassignedOnly || !m.device)).map(m => {
    const dotc = m.online ? 'var(--success)' : 'var(--text3)';
    const assigned = m.device ? `<span class="tag" style="background:var(--success-bg);color:var(--success)"><i class="ti ti-circle-check" style="font-size:11px"></i> ${esc(m.device.site || m.device.name)}</span>` : '';
    const action = m.device
      ? `<a class="btn sm" href="#/device/${m.device.id}">View device</a>`
      : `<button class="btn sm" onclick="ztAdd('${esc(m.nodeId)}','${encodeURIComponent(m.name)}','${esc(m.ip || '')}')"><i class="ti ti-plus"></i> Add to site</button>`;
    return `<div class="row">
      <span class="dot" style="background:${dotc};flex:none"></span>
      <div style="flex:1;min-width:0"><div>${esc(m.name || '(unnamed)')} ${assigned} ${m.authorized ? '' : '<span class="badge" style="background:var(--warning-bg);color:var(--warning)">unauthorized</span>'}</div>
        <div class="small mono sec-muted">${esc(m.nodeId)} · ${esc(m.ip || 'no IP')}</div></div>
      <span class="small muted">${m.online ? 'online' : timeAgo(m.lastSeen)}</span>
      ${action}</div>`;
  }).join('');
  $('#ztlist').innerHTML = rows || '<div class="row muted">No matches</div>';
}
function ztAdd(nodeId, nameEnc, ip) { location.hash = `#/device/new?zt=${encodeURIComponent(nodeId)}&name=${nameEnc}&ip=${encodeURIComponent(ip)}`; }
async function ztSyncAll() { try { const r = await api('/zerotier/sync', { method: 'POST' }); toast(`Synced ${r.updated} of ${r.members}`); renderZeroTier(); } catch (e) { toast(e.message); } }
function timeAgo(ms) { if (!ms) return 'never'; const s = Math.floor((Date.now() - ms) / 1000); if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago'; }

// ---------- Threat blocklist ----------
async function renderBlocklist() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const data = await api('/blocklist');
  const list = data.list || [];
  const min = data.min_hits || 1;
  const isBlocked = b => b.active && (b.source === 'manual' || b.hits >= min);
  const blocked = list.filter(isBlocked).length;
  const pending = list.filter(b => b.active && !isBlocked(b)).length;
  const allow = data.allow || [];
  const rows = list.map(b => {
    const eff = isBlocked(b) && !b.held_by;
    const dot = b.held_by ? 'var(--ok,#3a3)' : (eff ? 'var(--danger)' : (b.active ? 'var(--warning)' : 'var(--text3)'));
    const label = !b.active ? ' <span class="small muted">(disabled)</span>'
      : b.held_by ? ` <span class="small" style="color:var(--ok,#3a3)">(allowlisted · ${esc(b.held_by)})</span>`
      : (eff ? '' : ' <span class="small" style="color:var(--warning)">(below threshold)</span>');
    return `<div class="row">
    <span class="dot" style="flex:none;background:${dot}"></span>
    <div style="flex:1;min-width:0"><div class="mono">${esc(b.ip)}${label}</div>
      <div class="small sec-muted">${esc(b.reason || '')}${b.source ? ' · ' + esc(b.source) : ''} · ${b.hits} hit${b.hits == 1 ? '' : 's'} · ${esc(b.last_seen || '')}</div></div>
    <button class="btn sm" onclick="toggleBlock(${b.id},${b.active ? 0 : 1})">${b.active ? 'Disable' : 'Enable'}</button>
    <button class="btn sm" onclick="delBlock(${b.id})" title="Delete this IP from the blocklist"><i class="ti ti-trash"></i> Delete</button></div>`;
  }).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Blocklist</h1>
    <button class="btn" onclick="scanBlock()" title="Read every router's log for failed-login attempts and add the source IPs here"><i class="ti ti-search"></i> Scan logs</button>
    <button class="btn primary" onclick="pushBlock()" title="Sync this blocklist to every managed router's firewall now (also runs automatically)"><i class="ti ti-upload"></i> Push to routers</button></div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Blocked on routers</div><div class="v" style="color:var(--danger)">${blocked}</div></div>
      <div class="metric"><div class="l">Below threshold</div><div class="v" style="color:var(--warning)">${pending}</div></div>
      <div class="metric"><div class="l">Total tracked</div><div class="v">${list.length}</div></div>
    </div>
    <div class="box"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <span class="small sec-muted">Only block IPs with at least</span>
      <input id="minhits" type="number" min="1" value="${min}" style="width:72px;font-family:var(--mono)"/>
      <span class="small sec-muted">failed-login hit(s)</span>
      <button class="btn sm" onclick="saveMinHits()"><i class="ti ti-check"></i> Save</button>
      <span class="small sec-muted">· manually-added IPs always block.</span>
    </div></div>
    <div class="box"><div style="display:flex;gap:8px"><input id="newip" placeholder="Add IP manually (e.g. 1.2.3.4)" style="flex:1;font-family:var(--mono)"/><button class="btn" onclick="addBlock()"><i class="ti ti-plus"></i> Add</button></div></div>
    <div class="card">${rows || '<div class="row muted">No blocked IPs yet — Scan logs to harvest failed-login attempts.</div>'}</div>
    <div class="head" style="margin-top:20px"><h2 style="flex:1">Our addresses (never blocked)</h2></div>
    <div class="box"><div style="display:flex;gap:8px"><input id="allowip" placeholder="Our IP or range (e.g. 5.78.231.2 or 203.0.113.0/24)" style="flex:1;font-family:var(--mono)"/><input id="allownote" placeholder="Note (optional)" style="flex:1"/><button class="btn" onclick="addAllow()"><i class="ti ti-shield-plus"></i> Protect</button></div></div>
    <div class="card">${allow.map(a => `<div class="row"><span class="dot" style="flex:none;background:var(--ok,#3a3)"></span><div style="flex:1;min-width:0"><div class="mono">${esc(a.ip)}</div><div class="small sec-muted">${esc(a.note || '')}</div></div><button class="btn sm" onclick="delAllow(${a.id})" title="Stop protecting this address"><i class="ti ti-trash"></i> Remove</button></div>`).join('') || '<div class="row muted">No protected addresses yet — add our server and management IPs so a harvested entry can never block the fleet from us.</div>'}</div>
    <div class="help">Any address or range here is removed from the blocklist before it is pushed, so our own management path can never be dropped across the fleet. Seeded from the WireGuard endpoint on first run; add the rest here.</div>
    <div class="help">Auto-harvested from RouterOS logs (failed logins) every minute, and auto-pushed to all reachable routers whenever the list changes — writing to each router's <span class="mono">netinv-blocklist</span> address-list and ensuring an input-chain drop rule. Use <b>Push to routers</b> to force a sync now.</div>`;
}
async function saveMinHits() { const n = parseInt($('#minhits').value, 10); if (!Number.isFinite(n) || n < 1) { toast('Enter a whole number ≥ 1'); return; } try { const r = await api('/blocklist/settings', { method: 'PUT', body: JSON.stringify({ min_hits: n }) }); toast('Threshold saved · ' + r.min_hits + ' hit(s)'); renderBlocklist(); } catch (e) { toast(e.message); } }
async function addBlock() { const ip = $('#newip').value.trim(); if (!ip) return; try { await api('/blocklist', { method: 'POST', body: JSON.stringify({ ip }) }); toast('Added'); renderBlocklist(); } catch (e) { toast(e.message); } }
async function toggleBlock(id, active) { try { await api('/blocklist/' + id, { method: 'PUT', body: JSON.stringify({ active }) }); renderBlocklist(); } catch (e) { toast(e.message); } }
async function delBlock(id) { try { await api('/blocklist/' + id, { method: 'DELETE' }); renderBlocklist(); } catch (e) { toast(e.message); } }
async function scanBlock() { toast('Scanning device logs…'); try { const r = await api('/blocklist/scan', { method: 'POST' }); toast(`Scanned ${r.scanned} device(s) · ${r.total} IPs tracked`); renderBlocklist(); } catch (e) { toast(e.message); } }
async function addAllow() { const ip = $('#allowip').value.trim(); if (!ip) return; const note = $('#allownote').value.trim(); try { await api('/blocklist/allow', { method: 'POST', body: JSON.stringify({ ip, note }) }); toast('Protected'); renderBlocklist(); } catch (e) { toast(e.message); } }
async function delAllow(id) { if (!confirm('Stop protecting this address? It could then be blocked if it is harvested or added.')) return; try { await api('/blocklist/allow/' + id, { method: 'DELETE' }); renderBlocklist(); } catch (e) { toast(e.message); } }
async function pushBlock() {
  if (!confirm('Push the active blocklist to all reachable routers? Updates their netinv-blocklist address-list and ensures a drop rule.')) return;
  toast('Pushing to routers…');
  try {
    const r = await api('/blocklist/push', { method: 'POST', body: JSON.stringify({}) });
    const ok = r.results.filter(x => !x.error).length;
    const added = r.results.reduce((a, x) => a + (x.added || 0), 0);
    const err = r.results.find(x => x.error);
    toast(err ? ('Push error: ' + err.error) : `Pushed to ${ok}/${r.results.length} router(s) · ${added} IP(s) added`);
  } catch (e) { toast(e.message); }
}

async function dlHub() {
  try {
    const r = await api('/settings/wg/hub-config');
    const out = $('#hubout');
    out.innerHTML = `<div style="margin-top:12px"><div class="small sec-muted" style="margin-bottom:4px">Hub config — put at <span class="mono">/etc/wireguard/wg0.conf</span> (${r.peers} peer(s))</div>
      <textarea id="hubcfg" readonly rows="8" style="font-family:var(--mono);font-size:12px"></textarea>
      <button class="btn sm" id="hubdl" style="margin-top:8px" title="Contains the hub private key — handle carefully"><i class="ti ti-download"></i> Download wg0.conf</button></div>`;
    $('#hubcfg').value = r.config;
    $('#hubdl').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([r.config], { type: 'text/plain' }));
      a.download = 'wg0.conf'; a.click();
    });
  } catch (e) { toast(e.message); }
}

// ---------- Device overlay actions ----------
async function provisionWg(id) {
  try { const r = await api('/devices/' + id + '/wireguard', { method: 'POST' }); toast('Provisioned ' + r.address); renderDevice(id); } catch (e) { toast(e.message); }
}
async function ztSyncDevice(id) {
  try { const r = await api('/zerotier/sync', { method: 'POST' }); toast(`ZeroTier: updated ${r.updated} of ${r.members}`); renderDevice(id); } catch (e) { toast(e.message); }
}
async function setIfaceRole(idx, role) {
  const name = window._devPorts[idx];
  try { await api('/devices/' + window._devId + '/iface-role', { method: 'PUT', body: JSON.stringify({ iface: name, role }) }); toast(role ? `${name} → ${role}` : `${name} role cleared`); renderDevice(window._devId); } catch (e) { toast(e.message); }
}
async function pollDeviceGps(id,btn) {
  const box=document.getElementById('gps-fix-'+id);
  btn.disabled=true; box.textContent='Reading GPS…';
  try {
    const g=await api('/devices/'+id+'/gps',{method:'POST'});
    const age=Math.floor((Date.now()-Date.parse(g.utc))/1000);
    const timing=!Number.isFinite(age) || age<0 ? 'fix age unknown (check clocks)' :
      age<60 ? age+' s old at poll' : age<3600 ? Math.floor(age/60)+' min old at poll' : Math.floor(age/3600)+' h old at poll';
    box.textContent=`Poll succeeded · ${timing} · ${g.latitude}, ${g.longitude} · ${g.altitude} m · ${g.fix}D fix · ${g.satellites} satellites · ${g.utc}`;
  } catch(e) { box.textContent='Poll failed · no current location. '+e.message; } finally { btn.disabled=false; }
}
async function pollDevice(id) {
  toast('Polling device…');
  try {
    const r = await api('/devices/' + id + '/poll', { method: 'POST' });
    let msg = `Found ${r.count} interfaces`;
    if (r.set_mgmt) msg += ` · mgmt ${r.set_mgmt}→${r.target}`;
    if (r.public_ip) msg += ` · public ${r.public_ip}${r.set_public ? ' set' : ''}`;
    else if (r.target) msg += ' · no public IP found (CGNAT?)';
    toast(msg); renderDevice(id);
  } catch (e) { toast(e.message); }
}

/**
 * Ask a device what it is.
 *
 * Shows the evidence, not just the verdict. Somebody reading this is usually trying to work out why
 * a device will not poll, and "port 22 refused, ubus returned permission denied" tells them where
 * to go; "could not identify" does not.
 */
async function probeDevice(id) {
  const out = $('#probeOut');
  if (out) out.innerHTML = '<div class="row muted">Asking the device… this takes a few seconds.</div>';
  try {
    const r = await api('/devices/' + id + '/probe', { method: 'POST' });
    const rows = (r.findings || []).map(f =>
      `<div class="row"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${f.ok ? 'var(--success)' : 'var(--text3)'};flex:none"></span>
       <div style="flex:1;min-width:0"><div class="mono small">${esc(f.check)}</div>
       <div class="small sec-muted">${esc(f.detail)}</div></div></div>`).join('');

    // Offered rather than applied. Changing a device's platform changes how it is managed, and
    // that is a decision, not a side effect of asking a question.
    const ap = r.apply || {};
    const userWrong = ap.admin_username && r.current_username && ap.admin_username !== r.current_username;
    const needsChange = r.suggested &&
      (r.suggested !== r.current_platform || ap.mgmt_transport !== r.current_transport || userWrong);
    const bits = [];
    if (r.suggested !== r.current_platform) bits.push(esc(r.suggested));
    if (ap.mgmt_transport && ap.mgmt_transport !== 'auto') bits.push('over ' + esc(ap.mgmt_transport.toUpperCase()));
    if (userWrong) bits.push('as ' + esc(ap.admin_username));
    const action = needsChange
      ? `${userWrong ? `<div class="row" style="background:var(--warn-bg,transparent)"><i class="ti ti-alert-triangle"></i>
           <div class="small">This device is saved with the username <span class="mono">${esc(r.current_username)}</span>, but it answers as
           <span class="mono">${esc(ap.admin_username)}</span>. That is why polling fails even though Identify works.</div></div>` : ''}
         <div style="padding:10px 14px"><button class="btn sm primary" onclick="applyProbe(${id},'${esc(r.suggested)}','${esc(ap.mgmt_transport || 'auto')}','${esc(ap.admin_username || '')}')">
           <i class="ti ti-check"></i> Set ${bits.length ? bits.join(' ') : 'as found'}</button></div>`
      : r.suggested
        ? `<div class="help" style="padding:10px 14px">Already set to ${esc(r.suggested)} — nothing to change.</div>`
        : '';

    if (out) out.innerHTML = `<div style="background:var(--surface2)">${rows}
      <div style="padding:10px 14px"><div class="small">${esc(r.summary || '')}</div></div>${action}</div>`;
  } catch (e) {
    if (out) out.innerHTML = `<div class="row muted">Could not probe: ${esc(e.message)}</div>`;
    else toast(e.message);
  }
}

/**
 * Accept what the probe found.
 *
 * Saves the transport as well as the platform. That is not a detail: a device reachable only over
 * SSH, left on 'auto', waits out an HTTP timeout before every single poll — once a minute, forever.
 */
async function applyProbe(id, platform, mgmt_transport, admin_username) {
  try {
    const d = await api('/devices/' + id);
    const body = { ...d, platform, mgmt_transport };
    // The username too. Without it, Identify keeps reporting success while every poll fails,
    // because the two authenticate as different accounts.
    if (admin_username) body.admin_username = admin_username;
    await api('/devices/' + id, { method: 'PUT', body });
    toast(`Set to ${platform}${mgmt_transport && mgmt_transport !== 'auto' ? ' over ' + mgmt_transport.toUpperCase() : ''}${admin_username ? ' as ' + admin_username : ''}`);
    renderDevice(id);
  } catch (e) { toast(e.message); }
}

function fmtSize(n) { n = +n || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
async function renderDeviceBackups(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const d = await api('/devices/' + id);
  const list = await api('/devices/' + id + '/backups');
  const rows = list.map(b => {
    const ok = b.status === 'ok';
    return `<div class="row">
      <i class="ti ti-${ok ? 'file-text sec-muted' : 'alert-triangle'}" ${ok ? '' : 'style="color:var(--danger)"'}></i>
      <div style="flex:1;min-width:0"><div>${esc(b.created_at)} ${b.source ? `<span class="tag">${esc(b.source)}</span>` : ''}</div>
        <div class="small sec-muted">${ok ? (fmtSize(b.size) + ' · ' + (b.format || 'rsc')) : ('Failed · ' + esc(b.error || ''))}</div></div>
      ${ok ? `<a class="btn sm" href="/api/backups/${b.id}/download" title="Download this config export (.rsc)"><i class="ti ti-download"></i> Download</a>` : ''}
      <button class="btn sm" onclick="delBackup(${b.id},${id})" title="Delete this backup file"><i class="ti ti-trash"></i> Delete</button></div>`;
  }).join('');
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/device/${id}'"><i class="ti ti-chevron-left"></i> ${esc(d.name)}</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1><i class="ti ti-archive"></i> Config backups</h1></div>
      <div class="small sec-muted" style="margin-top:3px">${esc(d.name)} · automatic weekly · kept 6 months</div></div>
      <div style="display:flex;gap:8px"><button class="btn" onclick="diagnoseBackup(${id})" title="Troubleshoot: run each backup step and show the raw router responses"><i class="ti ti-stethoscope"></i> Diagnose</button>
      <button class="btn primary" onclick="backupNow(${id})" title="Export this router's config and save a copy here now"><i class="ti ti-player-record"></i> Back up now</button></div></div>
    <div id="bakDiag"></div>
    <div class="card" style="margin-top:14px">${rows || '<div class="row muted">No backups yet. Weekly backups run automatically — or click Back up now.</div>'}</div>
    <div class="help">RouterOS text export (.rsc). Download to keep offline or to restore on the device. Backups older than 6 months are removed automatically.</div>
    <div class="card" style="margin-top:14px"><div class="hd"><h2><i class="ti ti-rocket"></i> Default config (Netinstall)</h2>
      <a class="btn sm" href="/api/devices/${id}/default-config"><i class="ti ti-download"></i> Download .rsc</a></div>
      <div class="help" style="padding:8px 14px">Load this as the <b>default configuration</b> via Netinstall so it survives the reset button. It sets up users, WiFi, a baseline firewall, and a phone-home script: after a reset the router installs its assigned packages then restores its latest backup automatically (by serial number, over WAN/HTTPS — no overlay needed). Requires Settings → Zero-touch provisioning (public URL + token). ${d.serial ? '' : '<b style="color:var(--warning)">Poll this device first so its serial number is on file — the phone-home matches by serial.</b>'}</div></div>
    <div class="card" style="margin-top:14px"><div class="hd"><h2><i class="ti ti-shield-lock"></i> Recovery access</h2></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;padding:8px 14px">
        <button class="btn sm" onclick="armProvision(${id})" title="Allow this unit to fetch its configuration once in the next 30 minutes, even though its tunnel is up"><i class="ti ti-lock-open"></i> Allow one re-provision</button>
        <button class="btn sm" onclick="installMgmtKey(${id})" title="Install the server's management SSH key on this router over its current login"><i class="ti ti-key"></i> Install management key</button></div>
      <div class="help" style="padding:0 14px 8px">A configuration request from a unit whose tunnel is up is refused (the unit is already managed, so a request then is a test, or someone else holding the token). Allow one re-provision when you are re-provisioning it on purpose.</div></div>
    <div class="card" style="margin-top:14px"><div class="hd"><h2><i class="ti ti-package"></i> Assigned packages</h2><a class="btn sm" href="#/packages"><i class="ti ti-external-link"></i> Library</a></div>
      <div id="pkgAssign"><div class="row muted">Loading…</div></div></div>`;
  loadDevicePackages(id);
}
async function loadDevicePackages(id) {
  const box = $('#pkgAssign'); if (!box) return;
  try {
    const r = await api('/devices/' + id + '/packages');
    window._devPkgSel = new Set(r.assigned || []); window._devPkgId = id;
    if (!r.available.length) { box.innerHTML = '<div class="row muted">No packages in the library yet — add some under Packages.</div>'; return; }
    box.innerHTML = r.available.map(p => `<label class="row" style="cursor:pointer">
      <input type="checkbox" ${window._devPkgSel.has(p.id) ? 'checked' : ''} onchange="toggleDevPkg(${p.id},this.checked)" style="width:auto"/>
      <div style="flex:1;min-width:0"><div>${esc(p.name || p.filename)} ${p.arch ? `<span class="tag">${esc(p.arch)}</span>` : ''}</div><div class="small mono sec-muted">${esc(p.filename)} · ${fmtSize(p.size)}</div></div></label>`).join('')
      + `<div style="display:flex;justify-content:flex-end;padding:10px 14px"><button class="btn sm primary" onclick="saveDevPkgs()"><i class="ti ti-check"></i> Save assignments</button></div>`;
  } catch (e) { box.innerHTML = '<div class="row muted">' + esc(e.message) + '</div>'; }
}
function toggleDevPkg(id, on) { const s = window._devPkgSel; if (on) s.add(id); else s.delete(id); }
async function saveDevPkgs() {
  try { await api('/devices/' + window._devPkgId + '/packages', { method: 'PUT', body: JSON.stringify({ package_ids: Array.from(window._devPkgSel || []) }) }); toast('Saved · re-download the default config to embed them'); } catch (e) { toast(e.message); }
}
async function diagnoseBackup(id) {
  const box = $('#bakDiag'); if (box) box.innerHTML = '<div class="card" style="margin-top:14px;padding:14px" class="muted">Running diagnostics on the router…</div>';
  try {
    const r = await api('/devices/' + id + '/backup-debug');
    if (box) box.innerHTML = `<div class="card" style="margin-top:14px;padding:14px"><div class="hd" style="padding:0 0 8px"><h2><i class="ti ti-stethoscope"></i> Backup diagnostics</h2></div>
      <pre style="white-space:pre-wrap;font-family:var(--mono);font-size:12px;margin:0;color:var(--text2);max-height:420px;overflow:auto">${esc(JSON.stringify(r, null, 2))}</pre></div>`;
  } catch (e) { if (box) box.innerHTML = `<div class="card" style="margin-top:14px;padding:14px">Diagnose failed: ${esc(e.message)}</div>`; toast(e.message); }
}
async function backupNow(id) {
  toast('Backing up…');
  try { const r = await api('/devices/' + id + '/backup', { method: 'POST' }); toast('Backed up · ' + fmtSize(r.size)); renderDeviceBackups(id); }
  catch (e) { toast(e.message); renderDeviceBackups(id); }
}
async function delBackup(bid, id) {
  if (!confirm('Delete this backup?')) return;
  try { await api('/backups/' + bid, { method: 'DELETE' }); toast('Deleted'); renderDeviceBackups(id); } catch (e) { toast(e.message); }
}
async function renderDeviceDhcp(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const d = await api('/devices/' + id);
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/device/${id}'"><i class="ti ti-chevron-left"></i> ${esc(d.name)}</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1><i class="ti ti-address-book"></i> DHCP leases</h1></div>
      <div class="small sec-muted" style="margin-top:3px">${esc(d.name)} · ${esc(d.mgmt_address || 'no management IP')}</div></div>
      <button class="btn" onclick="loadLeases(${id})"><i class="ti ti-refresh"></i> Refresh</button></div>
    <div class="card" style="margin-top:14px"><div id="dhcpBody"><div class="row muted">Loading leases…</div></div></div>`;
  loadLeases(id);
}
async function loadLeases(id) {
  const body = $('#dhcpBody'); if (!body) return;
  body.innerHTML = '<div class="row muted">Loading leases from the router…</div>';
  try {
    const r = await api('/devices/' + id + '/dhcp-leases');
    window._leases = r.leases || []; window._dhcpDevId = id;
    renderLeases();
  } catch (e) { body.innerHTML = '<div class="row muted">' + esc(e.message) + '</div>'; }
}
function renderLeases() {
  const body = $('#dhcpBody'); if (!body) return;
  const ls = window._leases || [];
  if (!ls.length) { body.innerHTML = '<div class="row muted">No DHCP leases on this router.</div>'; return; }
  body.innerHTML = ls.map((l, idx) => {
    const tags = [`<span class="tag">${l.dynamic ? 'dynamic' : 'static'}</span>`];
    if (l.blocked) tags.push('<span class="tag" style="background:rgba(220,53,69,.14);color:var(--danger)">blocked</span>');
    if (l.disabled) tags.push('<span class="tag" style="background:rgba(245,166,35,.16);color:var(--warning)">disabled</span>');
    const dot = l.status === 'bound' ? 'var(--success)' : 'var(--text3)';
    const opts = ['<option value="">Actions…</option>'];
    if (l.dynamic) opts.push('<option value="make-static">Make static</option>');
    opts.push(l.blocked ? '<option value="unblock">Unblock</option>' : '<option value="block">Block</option>');
    opts.push(l.disabled ? '<option value="enable">Enable</option>' : '<option value="disable">Disable</option>');
    opts.push('<option value="remove">Remove lease</option>');
    return `<div class="row">
      <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dot};flex:none"></span>
      <div style="flex:1;min-width:0">
        <div><span class="mono">${esc(l.address || '—')}</span> ${tags.join(' ')}</div>
        <div class="small mono sec-muted">${esc(l.mac || '')}${l.host ? ' · ' + esc(l.host) : ''}${l.expires ? ' · expires ' + esc(l.expires) : ''}</div></div>
      <select style="width:auto" onchange="leaseAction(${idx}, this)">${opts.join('')}</select></div>`;
  }).join('');
}
async function leaseAction(idx, sel) {
  const action = sel.value; if (!action) return;
  const l = (window._leases || [])[idx]; if (!l) { sel.value = ''; return; }
  if (action === 'remove' && !confirm('Remove this DHCP lease?\n' + (l.address || '') + ' ' + (l.mac || ''))) { sel.value = ''; return; }
  sel.disabled = true; toast(action.replace('-', ' ') + '…');
  try {
    await api('/devices/' + window._dhcpDevId + '/dhcp-leases/action', { method: 'POST', body: JSON.stringify({ id: l.id, mac: l.mac, dynamic: l.dynamic, address: l.address, host: l.host, action }) });
    toast('Done · ' + action.replace('-', ' '));
    await loadLeases(window._dhcpDevId);
  } catch (e) { toast(e.message); sel.disabled = false; sel.value = ''; }
}
async function renderDeviceWifi(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const d = await api('/devices/' + id);
  let wifi = null; try { wifi = d.wifi_json ? JSON.parse(d.wifi_json) : null; } catch {}
  const radios = (wifi && wifi.radios) || [];
  view().innerHTML = `
    <div class="crumb" onclick="location.hash='#/device/${id}'"><i class="ti ti-chevron-left"></i> ${esc(d.name)}</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1><i class="ti ti-wifi"></i> WiFi</h1></div>
      <div class="small sec-muted" style="margin-top:3px">${esc(d.name)} · ${esc(d.mgmt_address || 'no management IP')}${wifi && wifi.system ? ' · ' + esc(wifi.system) : ''}</div></div>
      <button class="btn" onclick="loadWifiClients(${id});loadWifiSessions(${id})"><i class="ti ti-refresh"></i> Refresh</button></div>

    <div class="card" style="margin-top:14px"><div class="hd"><h2><i class="ti ti-access-point"></i> Networks</h2>
      <button class="btn sm" onclick="manageWifi(${id})" title="Show the live WiFi names/passwords from the router and edit them (reveal is logged)"><i class="ti ti-eye"></i> Reveal &amp; edit</button></div>
      <div id="wifiBody">${radios.length ? radios.map(r => `<div class="row"><i class="ti ti-wifi sec-muted"></i>
        <div style="flex:1;min-width:0"><div><span class="mono">${esc(r.ssid || '(no SSID)')}</span> ${r.band ? `<span class="tag">${esc(r.band)}</span>` : ''}${r.disabled ? ' <span class="small muted">(disabled)</span>' : ''}</div>
        <div class="small mono sec-muted">${esc(r.iface)} · password ${r.hasPassword ? '••••••' : '—'}</div></div></div>`).join('') : '<div class="row muted">No WiFi radios found — Poll the device first.</div>'}</div>
      <div class="help" style="padding:8px 14px"><i class="ti ti-lock"></i> Passwords hidden · reveal is logged</div></div>

    <div class="card"><div class="hd"><h2><i class="ti ti-devices"></i> Connected clients</h2></div>
      <div id="wifiClients"><div class="row muted">Loading clients…</div></div>
      <div class="help" style="padding:8px 14px">Live association table · weakest signal first. Guide: <b style="color:var(--success)">≥ −60 dBm</b> good · <b style="color:var(--warning)">−60 to −72</b> fair · <b style="color:var(--danger)">&lt; −72</b> weak.</div></div>

    <div class="card"><div class="hd"><h2><i class="ti ti-history"></i> Wi-Fi sessions</h2><a class="btn sm" href="/api/devices/${id}/export/wifi-sessions.csv?range=30d">CSV</a></div><div id="wsess"><div class="loading" style="padding:10px">Loading…</div></div></div>`;
  loadWifiClients(id);
  loadWifiSessions(id);
}
async function loadWifiClients(id) {
  const body = $('#wifiClients'); if (!body) return;
  body.innerHTML = '<div class="row muted">Reading clients from the router…</div>';
  try {
    const r = await api('/devices/' + id + '/wifi-clients');
    const cs = r.clients || [];
    if (!cs.length) { body.innerHTML = '<div class="row muted">No clients currently associated.</div>'; return; }
    cs.sort((a, b) => (a.signal == null ? 999 : -a.signal) - (b.signal == null ? 999 : -b.signal)); // weakest first
    body.innerHTML = cs.map(c => {
      const dbm = c.signal;
      const q = dbm == null ? 0 : Math.max(0, Math.min(100, Math.round(2 * (dbm + 100))));
      const col = dbm == null ? 'var(--text3)' : (dbm >= -60 ? 'var(--success)' : (dbm >= -72 ? 'var(--warning)' : 'var(--danger)'));
      return `<div class="row">
        <div style="width:58px;flex:none;text-align:center"><div style="font-weight:600;color:${col}">${dbm == null ? '—' : dbm}</div><div class="small sec-muted">dBm</div></div>
        <div style="flex:1;min-width:0">
          <div class="mono">${esc(c.mac || '')}${c.lastIp ? ' · ' + esc(c.lastIp) : ''}</div>
          <div class="small sec-muted">${esc(c.ssid || c.iface || '')}${c.txRate ? ' · tx ' + esc(c.txRate) : ''}${c.rxRate ? ' · rx ' + esc(c.rxRate) : ''}${c.uptime ? ' · up ' + esc(c.uptime) : ''}${c.snr != null ? ' · SNR ' + c.snr : ''}</div>
          <div style="height:5px;border-radius:3px;background:var(--surface2);margin-top:5px;overflow:hidden"><div style="height:100%;width:${q}%;background:${col}"></div></div>
        </div></div>`;
    }).join('');
  } catch (e) { body.innerHTML = '<div class="row muted">' + esc(e.message) + '</div>'; }
}
async function manageWifi(id) {
  const body = $('#wifiBody'); if (!body) return;
  body.innerHTML = '<div class="row muted">Reading WiFi from the router…</div>';
  try {
    const r = await api('/devices/' + id + '/wifi');
    window._wifi = { id, system: r.system, radios: r.radios || [] };
    body.innerHTML = (r.radios || []).map((w, idx) => `<div style="padding:10px 14px;border-top:.5px solid var(--border)">
      <div class="small sec-muted" style="margin-bottom:6px"><span class="mono">${esc(w.iface)}</span>${w.band ? ' · ' + esc(w.band) : ''}${
        // Say which of these SSIDs is actually on the air. This hardware ships factory networks on
        // its spare radios that are configured-looking but never brought up, and listing them
        // identically to the customer's live network — same editable fields — invites somebody to
        // "fix" a network nobody can see, or to believe the unit is broadcasting four.
        w.broadcasting === false
          ? ` · <span class="tag" style="background:var(--warn-bg,transparent);color:var(--warn)">not broadcasting</span>${w.configured === false ? ' <span class="sec-muted">· not configured on the router</span>' : ''}`
          : w.broadcasting === true ? ' · <span style="color:var(--success)">on air</span>'
          : w.disabled ? ' · (disabled)' : ''
      }${w.encryption ? ' · ' + esc(w.encryption) : ''}${w.hiddenSsid ? ' · hidden SSID' : ''}</div>
      <div class="grid2">
        <div class="fld" style="margin:0"><label class="fl">SSID (network name)</label><input id="wssid${idx}" value="${esc(w.ssid || '')}"/></div>
        <div class="fld" style="margin:0"><label class="fl">Password</label><input id="wpass${idx}" class="mono" value="${esc(w.password || '')}"/></div>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-top:8px"><button class="btn sm primary" onclick="saveWifi(${idx})"><i class="ti ti-check"></i> Save to router</button></div></div>`).join('')
      || '<div class="row muted">No WiFi radios found.</div>';
  } catch (e) { body.innerHTML = '<div class="row muted">' + esc(e.message) + '</div>'; }
}
async function saveWifi(idx) {
  const w = ((window._wifi || {}).radios || [])[idx]; if (!w) return;
  const ssid = $('#wssid' + idx).value, password = $('#wpass' + idx).value;
  if (!ssid && !password) { toast('Nothing to change'); return; }
  toast('Saving WiFi to router…');
  try {
    const r = await api('/devices/' + window._wifi.id + '/wifi', { method: 'POST', body: JSON.stringify({
      system: window._wifi.system, id: w.id, iface: w.iface, profile: w.profile, profileId: w.profileId, configRef: w.configRef,
      // OpenWrt addresses a wireless network by its UCI section; prevSsid goes along so the audit
      // entry records what the value WAS, not only what it became.
      section: w.section, prevSsid: w.ssid, ssid, password
    }) });
    toast(r.confirmedWithin
      ? `WiFi updated and confirmed — the router had ${r.confirmedWithin}s to roll back and did not need to`
      : 'WiFi updated · Poll now to confirm');
    renderDeviceWifi(window._wifi.id);
  } catch (e) {
    // A failure here is not an ordinary error: the change may already be live on the device with a
    // rollback timer running. Saying so is the difference between waiting and driving to the site.
    const msg = String(e.message || '');
    toast(/roll/i.test(msg) ? msg : 'WiFi change failed: ' + msg);
  }
}
// The device page's WireGuard button now opens the same sheet the WireGuard page does, against the
// same endpoint. It used to call a separate route that produced a subtly different config; see the
// note where that route was removed in server.js.
function showWg(id) { return wgConfigSheet('devices', id); }

// ---------- Documents & e-signing ----------
//
// The states a document moves through are the whole interface here. A signature request that is
// sitting unopened, one waiting on a countersigner, and one that was declined all look identical if
// you only show "sent", and each needs a different action from a person.
const DOC_STATUS = {
  draft: { label: 'Draft', colour: 'var(--text3)' },
  sent: { label: 'Awaiting signature', colour: 'var(--info)' },
  viewed: { label: 'Opened, not signed', colour: 'var(--info)' },
  partially_signed: { label: 'Partly signed', colour: 'var(--warn)' },
  signed: { label: 'Signed', colour: 'var(--success)' },
  declined: { label: 'Declined', colour: 'var(--danger)' },
  voided: { label: 'Voided', colour: 'var(--text3)' },
  expired: { label: 'Expired', colour: 'var(--text3)' }
};
const docBadge = (s) => {
  const d = DOC_STATUS[s] || { label: s, colour: 'var(--text3)' };
  return `<span class="tag" style="color:${d.colour}">${esc(d.label)}</span>`;
};

async function renderDocuments() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let docs = [];
  try { docs = await api('/documents'); }
  catch (e) { view().innerHTML = `<h1>Documents</h1><div class="card" style="padding:20px">Couldn't load: ${esc(e.message)}</div>`; return; }

  // Anything needing a person comes first. A list sorted purely by date buries the declined lease
  // under thirty signed ones.
  const needsYou = docs.filter(d => ['draft', 'declined'].includes(d.status));
  const running = docs.filter(d => ['sent', 'viewed', 'partially_signed'].includes(d.status));
  const done = docs.filter(d => !needsYou.includes(d) && !running.includes(d));

  const row = (d) => `<div class="row rowlink" onclick="location.hash='#/documents/${d.id}'">
      <div style="flex:1;min-width:0">
        <div>${esc(d.title)} ${docBadge(d.status)}</div>
        <div class="small sec-muted">${esc(d.parent_type)} · ${esc(d.parent_label)} ·
          ${d.signers.map(s => `${esc(s.name)} <span style="opacity:.7">(${esc(s.status)})</span>`).join(', ')}</div>
      </div>
      <div class="small sec-muted" style="flex:none">${esc((d.completed_at || d.sent_at || d.created_at || '').slice(0, 16))}</div>
    </div>`;

  view().innerHTML = `<div class="head"><h1 style="flex:1">Documents</h1>
      <button class="btn" onclick="location.hash='#/documents/templates'"><i class="ti ti-template"></i> Templates</button>
      <button class="btn primary" onclick="newDocument()"><i class="ti ti-plus"></i> New document</button></div>

    ${needsYou.length ? `<div class="card"><div class="hd"><h2><i class="ti ti-alert-circle"></i> Needs you · ${needsYou.length}</h2></div>
      ${needsYou.map(row).join('')}</div>` : ''}

    <div class="card"><div class="hd"><h2><i class="ti ti-clock"></i> Out for signature · ${running.length}</h2></div>
      ${running.map(row).join('') || '<div class="row muted">Nothing is waiting on a signature.</div>'}</div>

    <div class="card" style="margin-top:16px"><div class="hd"><h2><i class="ti ti-check"></i> Completed · ${done.length}</h2></div>
      ${done.slice(0, 50).map(row).join('') || '<div class="row muted">Nothing signed yet.</div>'}</div>
    <div id="docout"></div>`;
}

async function renderDocTemplates() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [tpls, fields] = await Promise.all([api('/doc-templates'), api('/doc-templates/fields')]);
  window._docFields = fields;

  view().innerHTML = `<div class="head"><h1 style="flex:1">Document templates</h1>
      <button class="btn" onclick="location.hash='#/documents'"><i class="ti ti-arrow-left"></i> Back to documents</button>
      <button class="btn primary" onclick="editTemplate(null)"><i class="ti ti-plus"></i> New template</button></div>

    <div class="card">
      ${tpls.map(t => `<div class="row rowlink" onclick="editTemplate(${t.id})">
        <div style="flex:1;min-width:0"><div>${esc(t.name)} <span class="tag">${esc(t.kind)}</span>${t.active ? '' : ' <span class="tag">inactive</span>'}</div>
          <div class="small sec-muted">Signed by ${JSON.parse(t.signer_roles_json).join(', ')}</div></div>
      </div>`).join('') || '<div class="row muted">No templates yet. A template is the wording you send repeatedly — a service agreement, a rooftop lease — with placeholders that fill themselves in.</div>'}
    </div>
    <div id="tplEdit"></div>`;
}

async function editTemplate(id) {
  const t = id ? (await api('/doc-templates')).find(x => x.id === id) : null;
  const fields = window._docFields || await api('/doc-templates/fields');
  const out = $('#tplEdit'); if (!out) return;

  out.innerHTML = `<div class="card" style="padding:16px;margin-top:16px">
    <h2 style="margin-bottom:12px">${t ? 'Edit' : 'New'} template</h2>
    <div class="grid2">${field('Name', 'tplName', t ? t.name : '', { ph: 'Service Agreement' })}
      ${field('Kind', 'tplKind', t ? t.kind : 'agreement', { type: 'select', options: [
        { v: 'agreement', l: 'Agreement' }, { v: 'lease', l: 'Lease' }, { v: 'consent', l: 'Consent' },
        { v: 'work_order', l: 'Work order' }, { v: 'other', l: 'Other' }] })}</div>
    ${field('Who signs (comma separated: customer, lessor, witness, countersign)', 'tplRoles',
      t ? JSON.parse(t.signer_roles_json).join(', ') : 'customer', { mono: true })}
    <div class="help" style="margin-top:-6px">Order matters — they sign in the order listed. A countersignature should come last.</div>

    <label class="fl" style="margin-top:10px">Wording</label>
    <textarea id="tplBody" rows="14" spellcheck="true" style="width:100%;font-family:var(--mono);font-size:12.5px">${esc(t ? t.body : '')}</textarea>
    <div class="help">Click a field below to insert it. Anything left unfilled when a document is created shows as a visible marker, not a blank.</div>
    <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px">
      ${fields.map(f => `<button class="btn sm" onclick="insertField('${esc(f.key)}')" title="${esc(f.label)}"><span class="mono">${esc(f.key)}</span></button>`).join('')}
    </div>
    <div style="display:flex;gap:8px;margin-top:14px">
      <button class="btn primary" onclick="saveTemplate(${id || 'null'})"><i class="ti ti-check"></i> Save</button>
      <button class="btn" onclick="document.getElementById('tplEdit').innerHTML=''">Cancel</button>
      ${t ? `<div style="flex:1"></div><button class="btn" onclick="deleteTemplate(${t.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}
    </div>
  </div>`;
  const ta = $('#tplBody'); if (ta) ta.focus();
}

/** Insert at the caret, not at the end — people write a clause then add the field mid-sentence. */
function insertField(key) {
  const ta = document.getElementById('tplBody'); if (!ta) return;
  const token = `{{${key}}}`;
  const start = ta.selectionStart, end = ta.selectionEnd;
  ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + token.length;
  ta.focus();
}

async function saveTemplate(id) {
  const body = {
    name: ($('[name=tplName]') || {}).value,
    kind: ($('[name=tplKind]') || {}).value,
    body: (document.getElementById('tplBody') || {}).value,
    signer_roles: String(($('[name=tplRoles]') || {}).value || 'customer').split(',').map(s => s.trim()).filter(Boolean)
  };
  try {
    if (id) await api('/doc-templates/' + id, { method: 'PUT', body });
    else await api('/doc-templates', { body });
    toast('Saved'); renderDocTemplates();
  } catch (e) { toast(e.message); }
}

async function deleteTemplate(id) {
  if (!confirm('Delete this template? Documents already created from it are unaffected — their wording is stored on the document itself.')) return;
  try { await api('/doc-templates/' + id, { method: 'DELETE' }); toast('Deleted'); renderDocTemplates(); }
  catch (e) { toast(e.message); }
}

// ---- creating a document ----

async function newDocument(preset = {}) {
  const [tpls, customers, sites, pops] = await Promise.all([
    api('/doc-templates'), api('/customers'), api('/sites'), api('/pops').catch(() => [])
  ]);
  const active = tpls.filter(t => t.active);
  if (!active.length && !preset.allowBlank) {
    if (!confirm('There are no templates yet. Templates are the wording you send repeatedly. Create one now?')) return;
    location.hash = '#/documents/templates'; return;
  }
  // Kept for the picker to swap between, and for prefilling a signer from whichever record is chosen.
  window._docRecords = {
    customer: customers.map(c => ({ v: c.id, l: c.name + (c.email ? ` · ${c.email}` : ''), rec: c })),
    site: sites.map(s => ({ v: s.id, l: s.name + (s.service_address ? ` · ${s.service_address}` : ''), rec: s })),
    pop: (pops || []).map(p => ({ v: p.id, l: p.name + (p.address ? ` · ${p.address}` : ''), rec: p }))
  };

  view().innerHTML = `<div class="head"><h1 style="flex:1">New document</h1>
      <button class="btn" onclick="location.hash='#/documents'">Cancel</button></div>
    <div class="card" style="padding:16px" id="ndForm">
      <div class="grid2">
        ${field('Template', 'ndTemplate', preset.template_id || '', { type: 'select',
          options: [{ v: '', l: '— write it directly —' }, ...active.map(t => ({ v: String(t.id), l: t.name }))] })}
        ${field('Title', 'ndTitle', preset.title || '', { ph: 'defaults to the template name' })}
      </div>
      <div class="grid2">
        ${field('Attach to', 'ndParentType', preset.parent_type || 'customer', { type: 'select', options: [
          { v: 'customer', l: 'Customer' }, { v: 'site', l: 'Site' }, { v: 'pop', l: 'POP' }] })}
        <div class="fld"><label class="fl">Which one</label><div id="ndParentPick"></div></div>
      </div>
      <div class="help" style="margin-top:-4px">A service agreement belongs to the customer; a rooftop lease belongs to the site or POP, because the lease outlives whoever is served from it.</div>

      <div style="margin-top:14px"><label class="fl">Signers</label>
        <div id="ndSigners"></div>
        <button class="btn sm" onclick="addSignerRow()"><i class="ti ti-plus"></i> Add a signer</button>
      </div>

      <div style="display:flex;gap:8px;margin-top:16px">
        <button class="btn" onclick="previewDocument()"><i class="ti ti-eye"></i> Preview wording</button>
        <div style="flex:1"></div>
        <button class="btn primary" onclick="createDocument()"><i class="ti ti-check"></i> Create as draft</button>
      </div>
      <div class="help">Creating it does not send anything. You review the draft, then send.</div>
      <div id="ndPreview"></div>
    </div>`;

  mountParentPicker(preset.parent_id || '');
  const typeSel = $('[name=ndParentType]');
  if (typeSel) typeSel.addEventListener('change', () => mountParentPicker(''));
  addSignerRow();
  if (preset.parent_id) prefillSignerFromParent();
}

/** Swap the picker's list when the record type changes, so the search only offers real options. */
function mountParentPicker(value) {
  const host = document.getElementById('ndParentPick'); if (!host) return;
  const type = (($('[name=ndParentType]') || {}).value) || 'customer';
  const items = (window._docRecords || {})[type] || [];
  attachSearch(host, items, 'ndParentId', value,
    items.length ? `Search ${type}s…` : `No ${type}s on record`,
    () => { prefillSignerFromParent(); previewDocument(); });
}

/**
 * Fill the first empty signer from the record just chosen.
 *
 * Typing a customer's name and email by hand when the platform already holds both is how they end
 * up subtly wrong — a typo'd address means a contract that silently never arrives. Only EMPTY
 * fields are touched: someone who has already typed a different signer (a lessor is not the
 * customer) must not have it overwritten underneath them.
 */
function prefillSignerFromParent() {
  const type = (($('[name=ndParentType]') || {}).value) || 'customer';
  const id = ($('[name=ndParentId]') || {}).value;
  if (!id) return;
  const entry = ((window._docRecords || {})[type] || []).find(i => String(i.v) === String(id));
  if (!entry) return;
  const rec = entry.rec || {};

  // A SITE's signer is the customer served there, not the site — and the sites list does not carry
  // their contact details, so it is resolved through customer_id. A POP has no counterparty on
  // record at all: whoever leases us the rooftop is not a customer, so nothing is prefilled and the
  // fields are left for a person to fill in.
  let contact = null;
  if (type === 'customer') contact = rec;
  else if (type === 'site' && rec.customer_id) {
    const c = (window._docRecords.customer || []).find(i => String(i.v) === String(rec.customer_id));
    contact = c ? c.rec : null;
  }
  if (!contact) return;

  const wrap = document.getElementById('ndSigners'); if (!wrap || !wrap.children.length) return;
  const box = wrap.children[0];
  const set = (prefix, v) => {
    const el = box.querySelector(`[name^=${prefix}]`);
    if (el && !el.value.trim() && v) el.value = v;      // never overwrite something already typed
  };
  set('sgName', contact.name);
  set('sgEmail', contact.billing_email || contact.email);
  set('sgPhone', contact.sms_number || contact.whatsapp_number || contact.phone);
}

function addSignerRow(v = {}) {
  const wrap = document.getElementById('ndSigners'); if (!wrap) return;
  const i = wrap.children.length;
  const div = document.createElement('div');
  div.className = 'box';
  div.style.marginBottom = '8px';
  div.innerHTML = `<div class="grid2">
      ${field('Name', 'sgName' + i, v.name || '', { ph: 'Dana Okafor' })}
      ${field('Role', 'sgRole' + i, v.role || 'customer', { type: 'select', options: [
        { v: 'customer', l: 'Customer' }, { v: 'lessor', l: 'Lessor' },
        { v: 'witness', l: 'Witness' }, { v: 'countersign', l: 'Countersigned by us' }] })}
    </div>
    <div class="grid2">
      ${field('Email', 'sgEmail' + i, v.email || '', { mono: true })}
      ${field('Send by', 'sgDelivery' + i, v.delivery || 'email', { type: 'select', options: [
        { v: 'email', l: 'Email' }, { v: 'sms', l: 'SMS' }, { v: 'whatsapp', l: 'WhatsApp' },
        { v: 'in_person', l: 'In person, on a tablet' }] })}
    </div>
    ${field('Phone (for SMS/WhatsApp)', 'sgPhone' + i, v.phone || '', { mono: true })}
    <div style="display:flex;justify-content:flex-end"><button class="btn sm" onclick="this.closest('.box').remove()"><i class="ti ti-x"></i> Remove</button></div>`;
  wrap.appendChild(div);
}

function collectSigners() {
  const wrap = document.getElementById('ndSigners');
  if (!wrap) return [];
  return [...wrap.children].map((box, order) => {
    const val = (prefix) => { const el = box.querySelector(`[name^=${prefix}]`); return el ? el.value.trim() : ''; };
    return { name: val('sgName'), role: val('sgRole'), email: val('sgEmail'), phone: val('sgPhone'),
             delivery: val('sgDelivery'), order_index: order };
  }).filter(s => s.name);
}

async function previewDocument() {
  const tplId = ($('[name=ndTemplate]') || {}).value;
  const out = $('#ndPreview'); if (!out) return;
  if (!tplId) { out.innerHTML = '<div class="help">Pick a template to preview it, or write the wording after creating the draft.</div>'; return; }
  const parentId = Number(($('[name=ndParentId]') || {}).value);
  if (!parentId) {
    // The preview's whole value is showing which merge fields have no value for THIS record, so
    // previewing without one would report every field as missing and teach the wrong thing.
    out.innerHTML = '<div class="help">Choose the customer, site or POP first — the preview fills the wording in from that record.</div>';
    return;
  }
  try {
    const r = await api(`/doc-templates/${tplId}/preview`, {
      body: { parent_type: ($('[name=ndParentType]') || {}).value, parent_id: parentId }
    });
    out.innerHTML = `<div style="margin-top:14px">
      ${r.missing.length ? `<div class="banner-warn small" style="color:var(--warn);margin-bottom:8px">
        <i class="ti ti-alert-triangle"></i> ${r.missing.length} field(s) have no value: <span class="mono">${r.missing.map(esc).join(', ')}</span>.
        They will print as visible markers. Fill them in on the record first, or edit the draft afterwards.</div>` : ''}
      <pre class="mono" style="white-space:pre-wrap;background:var(--surface2);padding:12px;border-radius:8px;font-size:12px;max-height:40vh;overflow:auto">${esc(r.text)}</pre>
    </div>`;
  } catch (e) { out.innerHTML = `<div class="small" style="color:var(--danger);margin-top:10px">${esc(e.message)}</div>`; }
}

async function createDocument() {
  const type = ($('[name=ndParentType]') || {}).value;
  const parentId = Number(($('[name=ndParentId]') || {}).value);
  // Caught here so the message names what to do. The server's own "parent_id is required" is
  // correct and useless to the person looking at the screen.
  if (!parentId) return toast(`Choose which ${type} this document is for`);

  const signers = collectSigners();
  if (!signers.length) return toast('Add at least one signer — a document needs somebody to sign it');
  const missingEmail = signers.find(s => s.delivery === 'email' && !s.email);
  if (missingEmail) return toast(`${missingEmail.name} is set to sign by email but has no email address`);

  const body = {
    template_id: ($('[name=ndTemplate]') || {}).value || null,
    title: ($('[name=ndTitle]') || {}).value,
    parent_type: type,
    parent_id: parentId,
    signers
  };
  try {
    const r = await api('/documents', { body });
    if (r.missing && r.missing.length) toast(`Created — but ${r.missing.length} merge field(s) are unfilled`);
    else toast('Draft created');
    location.hash = '#/documents/' + r.id;
  } catch (e) { toast(e.message); }
}

// ---- one document ----

async function renderDocument(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  let d;
  try { d = await api('/documents/' + id); }
  catch (e) { view().innerHTML = `<div class="card" style="padding:20px">Couldn't load: ${esc(e.message)}</div>`; return; }

  const isDraft = d.status === 'draft';
  const canVoid = !['signed', 'voided'].includes(d.status);

  view().innerHTML = `<div class="head">
      <button class="btn sm" onclick="location.hash='#/documents'"><i class="ti ti-arrow-left"></i> Back</button>
      <h1 style="flex:1;min-width:0">${esc(d.title)}</h1>${docBadge(d.status)}</div>
    <div class="small sec-muted" style="margin-bottom:14px">
      ${esc(d.parent_type)} · ${esc(d.parent_label)} · created ${esc((d.created_at || '').slice(0, 16))}${d.created_by ? ' by ' + esc(d.created_by) : ''}</div>

    <div class="card" style="padding:16px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        ${isDraft ? `<button class="btn primary" onclick="sendDocument(${d.id})"><i class="ti ti-send"></i> Send for signature</button>` : ''}
        ${d.stored_name ? `<a class="btn" href="/api/documents/${d.id}/pdf" target="_blank" rel="noopener"><i class="ti ti-file-text"></i> As sent (PDF)</a>` : ''}
        ${d.signed_stored_name ? `<a class="btn primary" href="/api/documents/${d.id}/pdf?signed=1" target="_blank" rel="noopener"><i class="ti ti-file-certificate"></i> ${d.certificate_stored_name ? 'Signed form' : 'Signed copy + certificate'}</a>` : ''}
        ${d.certificate_stored_name ? `<a class="btn" href="/api/documents/${d.id}/pdf?certificate=1" target="_blank" rel="noopener"><i class="ti ti-shield-check"></i> Certificate of completion</a>` : ''}
        <button class="btn" onclick="verifyDocument(${d.id})"><i class="ti ti-shield-check"></i> Verify integrity</button>
        ${canVoid ? `<div style="flex:1"></div><button class="btn" onclick="voidDocument(${d.id})"><i class="ti ti-ban"></i> Void</button>` : ''}
      </div>
      <div id="docVerify"></div>

      ${isDraft ? `<div class="help"><i class="ti ti-info-circle"></i> Nothing has been sent yet. Once you send, the wording is frozen and hashed —
        it cannot be edited afterwards, because a signature has to mean the exact text the signer saw. To change it after sending, void it and issue a new one.</div>` : ''}

      <label class="fl" style="margin-top:12px">Wording</label>
      ${isDraft
        ? `<textarea id="docBody" rows="14" style="width:100%;font-family:var(--mono);font-size:12.5px">${esc(d.body || '')}</textarea>
           <div class="help">A line starting with # is a heading, - is a bullet, and **words** are bold on the PDF.</div>
           <div style="display:flex;gap:8px;margin-top:8px"><button class="btn" onclick="saveDocumentBody(${d.id})"><i class="ti ti-check"></i> Save wording</button></div>`
        : `<pre class="mono" style="white-space:pre-wrap;background:var(--surface2);padding:12px;border-radius:8px;font-size:12px;max-height:45vh;overflow:auto">${esc(d.body || '')}</pre>`}
      ${d.content_sha256 ? `<div class="small sec-muted" style="margin-top:8px">Frozen at send · SHA-256 <span class="mono" style="word-break:break-all">${esc(d.content_sha256)}</span></div>` : ''}
    </div>

    <div class="card">
      <div class="hd"><h2><i class="ti ti-users"></i> Signers</h2></div>
      ${d.signers.map(s => `<div class="row">
        <div style="flex:1;min-width:0">
          <div>${esc(s.name)} <span class="tag">${esc(s.role)}</span> ${docBadge(s.status === 'pending' ? 'sent' : s.status)}</div>
          <div class="small sec-muted">${esc(s.email || s.phone || 'in person')} · by ${esc(s.delivery)}
            ${s.signed_at ? ` · signed ${esc(s.signed_at)} UTC (${esc(s.signature_kind || '')})` : ''}
            ${s.declined_reason ? ` · declined: ${esc(s.declined_reason)}` : ''}</div>
          ${s.signed_ip ? `<div class="small sec-muted">from ${esc(s.signed_ip)}${s.consent_at ? ` · consented ${esc(s.consent_at)}` : ''}${s.signed_lat != null ? ` · ${Number(s.signed_lat).toFixed(5)}, ${Number(s.signed_lng).toFixed(5)}` : (s.signed_geo ? ` · location ${esc(s.signed_geo)}` : '')}</div>` : ''}
        </div>
        ${!isDraft && s.status !== 'signed' && d.status !== 'voided'
          ? `<button class="btn sm" onclick="resendSigner(${d.id}, ${s.id})"><i class="ti ti-refresh"></i> Resend link</button>` : ''}
      </div>`).join('')}
      <div id="docLinks"></div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="hd"><h2><i class="ti ti-history"></i> Audit trail</h2>
        <span class="small ${d.chain.ok ? '' : 'sec-muted'}" style="color:${d.chain.ok ? 'var(--success)' : 'var(--danger)'}">
          ${d.chain.ok ? '✓ chain intact' : '✗ ' + esc(d.chain.reason || 'chain broken')}</span></div>
      ${d.events.map(e => `<div class="row">
        <div class="small mono sec-muted" style="flex:none;width:130px">${esc(e.at)}</div>
        <div style="flex:1;min-width:0"><div class="small"><b>${esc(e.kind)}</b> ${esc(e.detail || '')}</div>
          <div class="small sec-muted">${esc(e.actor || '')}${e.ip ? ' · ' + esc(e.ip) : ''}</div></div>
      </div>`).join('')}
      <div class="help">Each entry carries a hash of the one before it, so an edit or a deletion anywhere in this list is detectable. Press Verify integrity to recompute the chain and re-hash the stored PDFs.</div>
    </div>`;
}

async function saveDocumentBody(id) {
  try {
    await api('/documents/' + id, { method: 'PUT', body: { body: (document.getElementById('docBody') || {}).value } });
    toast('Saved');
  } catch (e) { toast(e.message); }
}

/**
 * Send, then show every link.
 *
 * The links are displayed even when delivery succeeded, on purpose: an in-person signer has no
 * delivery at all, and when SMTP or Gmail fails the alternative to showing the link is a document
 * nobody can sign and no way to find out why.
 */
async function sendDocument(id) {
  if (!confirm('Send this for signature?\n\nThe wording is frozen and hashed at this point and cannot be edited afterwards.')) return;
  try {
    const r = await api(`/documents/${id}/send`, { body: {} });
    toast('Sent');
    const out = $('#docLinks');
    if (out) out.innerHTML = `<div style="padding:10px 14px">
      ${r.public_base_set ? '' : `<div class="small" style="color:var(--warn);margin-bottom:8px">
        <i class="ti ti-alert-triangle"></i> No public URL is set (Settings → Provisioning), so these links are relative and will not work in an email. Set it, then resend.</div>`}
      ${r.deliveries.map(d => `<div class="small" style="margin:6px 0">
        <b>${esc(d.name)}</b> (${esc(d.role)}) — ${d.sent ? `sent by ${esc(d.via || d.delivery)}${d.from ? ` as ${esc(d.from)}` : ''}` : `<span style="color:var(--danger)">not sent: ${esc(d.error || 'unknown')}</span>`}
        <div class="mono" style="font-size:11px;word-break:break-all;opacity:.8">${esc(d.url)}</div></div>`).join('')}
      <div class="help">Copy a link if you need to hand it over another way. Each is single-use and expires.</div>
    </div>`;
    renderDocument(id);
  } catch (e) { toast(e.message); }
}

async function resendSigner(docId, signerId) {
  try {
    const r = await api(`/documents/${docId}/signers/${signerId}/resend`, { body: {} });
    toast(r.sent ? `Resent by ${r.via || r.delivery}` : `Not sent: ${r.error || 'unknown'}`);
    const out = $('#docLinks');
    if (out) out.innerHTML = `<div style="padding:10px 14px"><div class="small"><b>${esc(r.name)}</b> — new link (the previous one no longer works)</div>
      <div class="mono" style="font-size:11px;word-break:break-all">${esc(r.url)}</div></div>`;
  } catch (e) { toast(e.message); }
}

async function voidDocument(id) {
  const reason = prompt('Why is this being voided? Recorded in the audit trail.');
  if (reason === null) return;
  try { await api(`/documents/${id}/void`, { body: { reason } }); toast('Voided'); renderDocument(id); }
  catch (e) { toast(e.message); }
}

async function verifyDocument(id) {
  const out = $('#docVerify'); if (!out) return;
  out.innerHTML = '<div class="small sec-muted">Recomputing…</div>';
  try {
    const r = await api(`/documents/${id}/verify`);
    const fileLine = (k, f) => f
      ? `<div class="small">${k} PDF: ${f.present
          ? (f.matches ? '<span style="color:var(--success)">✓ matches its recorded hash</span>'
                       : '<span style="color:var(--danger)">✗ the file on disk has CHANGED since it was recorded</span>')
          : '<span style="color:var(--danger)">✗ missing from storage</span>'}</div>`
      : '';
    out.innerHTML = `<div class="box" style="margin-bottom:10px">
      <div class="small">Audit chain across ${r.events} event(s):
        ${r.chain.ok ? '<span style="color:var(--success)">✓ intact</span>'
                     : `<span style="color:var(--danger)">✗ ${esc(r.chain.reason)}</span>`}</div>
      ${fileLine('As-sent', r.files.sent)}${fileLine('Signed', r.files.signed)}
    </div>`;
  } catch (e) { out.innerHTML = `<div class="small" style="color:var(--danger)">${esc(e.message)}</div>`; }
}

// ---------- Support / trouble tickets ----------
// ---------- Import from Invoice Ninja (JSON export) ----------
async function renderImport() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await refreshMeta();
  const accOpts = (META.accounts || []).map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/settings'"><i class="ti ti-chevron-left"></i> Settings</div>
    <h1>Import from Invoice Ninja</h1>
    <div class="small sec-muted" style="margin:4px 0 14px">Upload an Invoice Ninja JSON export. Clients become customers; invoices keep their original numbers, line items and payments.</div>
    <div class="card" style="padding:16px">
      <div class="fld"><label class="fl">Attach imported clients to account</label><select id="impAcct">${accOpts}</select>
        <div class="help">Every imported client is attached to this account (you can reassign individually afterwards).</div></div>
      <div class="fld"><label class="fl">Invoice Ninja JSON export</label>
        <input type="file" id="impFile" accept="application/json,.json" onchange="impPicked()"/>
        <div class="help" id="impFileInfo">In Invoice Ninja: Settings → Import | Export → export your data as JSON.</div></div>
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button class="btn" onclick="runImport(false)"><i class="ti ti-eye"></i> Preview (no changes)</button>
        <button class="btn primary" id="impGo" disabled onclick="runImport(true)"><i class="ti ti-upload"></i> Import now</button></div>
    </div>
    <div id="impOut"></div>`;
}
function impPicked() {
  const f = $('#impFile').files[0];
  $('#impFileInfo').textContent = f ? (f.name + ' · ' + Math.round(f.size / 1024) + ' KB — click Preview to check it first') : '';
  $('#impGo').disabled = true; $('#impOut').innerHTML = '';
}
async function runImport(commit) {
  const f = $('#impFile').files[0]; if (!f) { toast('Choose the JSON export file first'); return; }
  const out = $('#impOut'); out.innerHTML = '<div class="card" style="padding:16px"><div class="loading">Reading…</div></div>';
  let data; try { data = JSON.parse(await f.text()); } catch (e) { out.innerHTML = `<div class="card" style="padding:16px;color:var(--danger)">That file isn't valid JSON: ${esc(e.message)}</div>`; return; }
  try {
    const r = await api('/import/invoiceninja', { method: 'POST', body: JSON.stringify({ data, account_id: $('#impAcct').value, commit }) });
    const warn = (r.warnings || []).length ? `<div class="box" style="margin-top:10px"><b class="small">Warnings (${r.warnings.length})</b>${r.warnings.slice(0, 20).map(w => `<div class="small sec-muted">${esc(w)}</div>`).join('')}${r.warnings.length > 20 ? `<div class="small muted">…and ${r.warnings.length - 20} more</div>` : ''}</div>` : '';
    const sampC = (r.samples.customers || []).map(c => `<div class="small sec-muted">${esc(c.name)}${c.email ? ' · ' + esc(c.email) : ''}</div>`).join('');
    const sampI = (r.samples.invoices || []).map(i => `<div class="small sec-muted">${esc(i.number)} · ${money0(i.total)} · ${esc(i.status)}${i.balance > 0 ? ' · ' + money0(i.balance) + ' due' : ''} · ${i.items} item(s)</div>`).join('');
    out.innerHTML = `<div class="card" style="padding:16px;margin-top:14px">
      <h2 style="margin-bottom:10px">${commit ? 'Import complete' : 'Preview — nothing saved yet'}</h2>
      <div class="grid3">
        <div class="metric"><div class="l">New customers</div><div class="v">${r.customers_created}</div></div>
        <div class="metric"><div class="l">Matched existing</div><div class="v">${r.customers_matched}</div></div>
        <div class="metric"><div class="l">Invoices</div><div class="v">${r.invoices_created}</div></div>
        <div class="metric"><div class="l">Payments</div><div class="v">${r.payments_created}</div></div>
        <div class="metric"><div class="l">Invoices skipped</div><div class="v">${r.invoices_skipped}</div></div>
      </div>
      <div class="small sec-muted" style="margin-top:10px">In file: ${r.counts.clients_in_file} clients · ${r.counts.invoices_in_file} invoices · ${r.counts.payments_in_file} payments. Skipped invoices are ones already imported (same number) or with no matching client.</div>
      ${sampC ? `<div class="box" style="margin-top:10px"><b class="small">Sample new customers</b>${sampC}</div>` : ''}
      ${sampI ? `<div class="box" style="margin-top:10px"><b class="small">Sample invoices</b>${sampI}</div>` : ''}
      ${warn}
      ${commit ? '<div class="help">Re-running the same file is safe — existing customers are matched and already-imported invoice numbers are skipped.</div>' : ''}</div>`;
    if (!commit) { $('#impGo').disabled = false; toast('Preview ready — review, then Import now'); }
    else { toast('Imported'); $('#impGo').disabled = true; }
  } catch (e) { out.innerHTML = `<div class="card" style="padding:16px;color:var(--danger)">${esc(e.message)}</div>`; }
}

// ---------- Profit & Loss (per account: cost vs client revenue, monthly run-rate) ----------
const marginColor = m => m > 0 ? 'var(--success,#1D9E75)' : m < 0 ? 'var(--danger)' : 'var(--muted)';
async function renderPnl() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const d = await api('/pnl');
  const t = d.totals;
  const rows = d.rows.map(r => `<div class="row rowlink" onclick="location.hash='#/account/${r.account_id}'">
    <div style="flex:1;min-width:0"><div><b>${esc(r.name)}</b>${r.customer_count ? ' <span class="small sec-muted">· ' + r.customer_count + ' client' + (r.customer_count === 1 ? '' : 's') + '</span>' : ''}</div>
      <div class="small sec-muted">cost ${money0(r.cost)} (base ${money0(r.base_cost)} + subs ${money0(r.sub_cost)}${r.expense_cost ? ' + expenses ' + money0(r.expense_cost) : ''}) · revenue ${money0(r.revenue)}</div></div>
    <div style="text-align:right;min-width:120px"><div style="font-weight:600;color:${marginColor(r.margin)}">${money0(r.margin)}/mo</div><div class="small sec-muted">${r.margin_pct == null ? '—' : r.margin_pct + '% margin'}</div></div>
    <i class="ti ti-chevron-right muted"></i></div>`).join('');
  const overheadRows = Object.entries(t.overhead_by_category || {}).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<div class="kv"><span class="small">${esc(k)}</span><span class="mono small">${money0(v)}/mo</span></div>`).join('');
  view().innerHTML = `<div class="head"><div class="t"><h1>Profit &amp; Loss</h1><div class="small sec-muted" style="margin-top:3px">Per account · monthly run-rate · account, sub-account and recurring-expense cost vs recurring client revenue</div></div>
      <a class="btn" href="#/expenses/recurring"><i class="ti ti-repeat"></i> Recurring bills</a></div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Monthly cost</div><div class="v">${money0(t.cost + (t.overhead || 0))}</div>${t.overhead ? `<div class="small sec-muted">incl. ${money0(t.overhead)} overhead</div>` : ''}</div>
      <div class="metric"><div class="l">Monthly revenue</div><div class="v">${money0(t.revenue)}</div></div>
      <div class="metric"><div class="l">Net margin</div><div class="v" style="color:${marginColor(t.margin)}">${money0(t.margin)}</div></div>
    </div>
    <div class="card">${rows || '<div class="row muted">No accounts</div>'}</div>
    ${t.overhead ? `<div class="card"><div class="hd"><h2><i class="ti ti-building-store"></i> Company overhead <span class="small sec-muted" style="font-weight:400">· ${money0(t.overhead)}/mo</span></h2></div>
      <div style="padding:0 14px 12px">${overheadRows}<div class="small sec-muted" style="margin-top:6px">Recurring bills tied to a POP or to nothing in particular. Taken off the company total, not off any one account.</div></div></div>` : ''}
    <div class="help">Revenue = active recurring invoices (pre-tax), normalized to monthly and split evenly across the accounts serving each client. Costs = account base cost + its sub-accounts' monthly costs + active recurring bills charged to that account's sites or customers. One-time invoices and one-off expenses aren't part of the run-rate — see Vendors → Expenses for actual spending.</div>`;
}
function pnlCard(p) {
  if (!p) return '';
  return `<div class="card"><div class="hd"><h2><i class="ti ti-chart-bar"></i> Profit &amp; loss <span class="small sec-muted" style="font-weight:400">· monthly run-rate</span></h2></div>
    <div class="grid3" style="padding:0 14px 6px">
      <div class="metric"><div class="l">Cost</div><div class="v">${money0(p.cost)}</div></div>
      <div class="metric"><div class="l">Revenue</div><div class="v">${money0(p.revenue)}</div></div>
      <div class="metric"><div class="l">Margin</div><div class="v" style="color:${marginColor(p.margin)}">${money0(p.margin)}${p.margin_pct != null ? ' <span class="small">(' + p.margin_pct + '%)</span>' : ''}</div></div>
    </div>
    <div style="padding:0 14px 12px" class="small sec-muted">Cost = base ${money0(p.base_cost)} + sub-accounts ${money0(p.sub_cost)}${p.expense_cost ? ' + recurring bills ' + money0(p.expense_cost) : ''}. Revenue from ${p.customers.length} billed client${p.customers.length === 1 ? '' : 's'}${p.customers.some(c => c.shared) ? ' (some shared across accounts)' : ''}.</div></div>`;
}

// ---------- Vendors & expenses ----------
//
// Everyone the company pays — carriers included — and what we pay them. NOC/Admin only.
//
// Money arrives from the server in integer CENTS and is formatted here; nothing in the browser does
// arithmetic on dollars. Amounts typed into forms go to the server as the text that was typed, and
// the server parses them (lib/expenses.js toCents), so there is exactly one place that decides what
// "1,234.5" means.
const fmtC = (c) => {
  const n = Number(c) || 0, neg = n < 0, a = Math.abs(Math.round(n));
  return (neg ? '-' : '') + '$' + Math.floor(a / 100).toLocaleString('en-US') + '.' + String(a % 100).padStart(2, '0');
};
const centsToInput = (c) => (c == null ? '' : (Number(c) / 100).toFixed(2));
let VENDOR_META = null;
async function vendorMeta() {
  if (!VENDOR_META) VENDOR_META = await api('/vendors/meta');
  return VENDOR_META;
}
const kindLabel = (k) => ((VENDOR_META && VENDOR_META.kinds.find(x => x[0] === k)) || [k, k || 'Other'])[1];
const catLabel = (k) => ((VENDOR_META && VENDOR_META.categories.find(x => x[0] === k)) || [k, k || 'Other'])[1];
const freqLabel = (f) => (VENDOR_META && VENDOR_META.frequencies[f]) || f;

/** One tab strip for the three Vendors views, so the menu entry leads to all of them. */
const vendorTabs = (active) => `<div class="seg" style="max-width:520px;margin-bottom:14px">
  <a class="segbtn ${active === 'vendors' ? 'on' : ''}" href="#/vendors"><i class="ti ti-building-store"></i> Vendors</a>
  <a class="segbtn ${active === 'expenses' ? 'on' : ''}" href="#/expenses"><i class="ti ti-receipt"></i> Expenses</a>
  <a class="segbtn ${active === 'recurring' ? 'on' : ''}" href="#/expenses/recurring"><i class="ti ti-repeat"></i> Recurring bills</a></div>`;

/**
 * A small form in a sheet, returning the values or null if cancelled.
 *
 * Used instead of prompt(): prompt() cannot show a date picker or a dropdown, looks like a browser
 * error on a phone, and can be suppressed by the browser after a few uses — at which point "Mark
 * paid" silently does nothing.
 */
function askSheet({ title, intro = '', fields, ok = 'Save', danger = false }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'sheet-back';
    back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="hd" style="padding:12px 14px"><h2>${esc(title)}</h2>
        <button class="btn sm" data-act="cancel" aria-label="Close without saving"><i class="ti ti-x"></i></button></div>
      <div class="sheet-body">
        ${intro ? `<p class="small" style="margin:0 0 12px">${intro}</p>` : ''}
        ${fields.map(f => f.type === 'select'
          ? `<div class="fld"><label class="fl" for="ask-${f.name}">${esc(f.label)}</label><select id="ask-${f.name}" name="${f.name}">${f.options.map(o => `<option value="${esc(o[0])}" ${o[0] === f.value ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></div>`
          : `<div class="fld"><label class="fl" for="ask-${f.name}">${esc(f.label)}</label><input id="ask-${f.name}" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value || '')}" placeholder="${esc(f.ph || '')}" autocomplete="off"/></div>`).join('')}
        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn sm ${danger ? '' : 'primary'}" data-act="ok" style="${danger ? 'color:var(--danger);border-color:var(--danger)' : ''}">${esc(ok)}</button>
          <button class="btn sm" data-act="cancel">Cancel</button></div>
      </div></div>`;
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => {
      if (e.target === back || e.target.closest('[data-act=cancel]')) return close(null);
      if (!e.target.closest('[data-act=ok]')) return;
      const out = {}; back.querySelectorAll('[name]').forEach(el => { out[el.name] = el.value; });
      close(out);
    });
    document.body.appendChild(back);
    const first = back.querySelector('input,select'); if (first) first.focus();
  });
}

// ---- vendor list ----
async function renderVendors() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const kind = window._vendorKind || '';
  const list = await api('/vendors' + archQ() + (kind ? (SHOW_ARCHIVED ? '&' : '?') + 'kind=' + encodeURIComponent(kind) : ''));
  const rows = list.map(v => {
    const monthly = (v.recurring_monthly_cents || 0) + Math.round((v.account_monthly || 0) * 100);
    return `<div class="row rowlink" onclick="location.hash='#/vendor/${v.id}'" style="${v.archived_at ? 'opacity:.65' : ''}">
      <div class="av">${initials(v.name)}</div>
      <div style="flex:1;min-width:0"><div>${esc(v.name)}${archTag(v)}</div>
        <div class="small sec-muted">${esc(kindLabel(v.vendor_kind))}${v.email ? ' · ' + esc(v.email) : ''}${v.account_count ? ` · ${v.account_count} account${v.account_count === 1 ? '' : 's'}` : ''}${v.is_1099 ? ' · 1099' + (v.w9_received_at ? '' : ' <span style="color:var(--warning)">(no W-9)</span>') : ''}</div></div>
      <div style="text-align:right;min-width:120px">
        ${v.unpaid_cents ? `<div class="small" style="color:var(--warning)">${fmtC(v.unpaid_cents)} unpaid</div>` : ''}
        <div class="small sec-muted">${monthly ? fmtC(monthly) + '/mo' : ''}${monthly && v.ytd_cents ? ' · ' : ''}${v.ytd_cents ? fmtC(v.ytd_cents) + ' YTD' : ''}</div></div>
      <i class="ti ti-chevron-right muted"></i></div>`;
  }).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Vendors</h1><a class="btn primary" href="#/vendor/new"><i class="ti ti-plus"></i> Add vendor</a></div>
    ${vendorTabs('vendors')}
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
      <label class="small sec-muted" for="vkind">Type</label>
      <select id="vkind" style="width:auto" onchange="window._vendorKind=this.value;renderVendors()">
        <option value="">All types</option>${VENDOR_META.kinds.map(k => `<option value="${k[0]}" ${k[0] === kind ? 'selected' : ''}>${esc(k[1])}</option>`).join('')}</select>
      ${archivedToggle('vendors')}</div>
    <div class="card">${rows || '<div class="row muted">No vendors yet</div>'}</div>
    <div class="help">Carriers are vendors too. Their accounts' monthly costs are counted in Profit &amp; Loss from the account itself — don't enter the same bill again as a recurring expense.</div>`;
}

// ---- vendor form ----
async function formVendor(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  let v = { name: '', vendor_kind: q.kind || 'distributor' };
  if (q.id) v = await api('/vendors/' + q.id);
  const kinds = VENDOR_META.kinds.map(k => ({ v: k[0], l: k[1] }));
  const taxClasses = [{ v: '', l: '—' }, { v: 'individual', l: 'Individual / sole proprietor' }, { v: 'llc', l: 'LLC' }, { v: 'c_corp', l: 'C corporation' }, { v: 's_corp', l: 'S corporation' }, { v: 'partnership', l: 'Partnership' }, { v: 'other', l: 'Other' }];
  view().innerHTML = `<div class="crumb" onclick="location.hash='${q.id ? '#/vendor/' + q.id : '#/vendors'}'"><i class="ti ti-chevron-left"></i> ${q.id ? esc(v.name) : 'Vendors'}</div>
    <h1>${q.id ? 'Edit vendor' : 'New vendor'}</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">${field('Name', 'name', v.name)}${field('Type', 'vendor_kind', v.vendor_kind, { type: 'select', options: kinds })}</div>
      <div class="grid2">${field('Email (billing / general)', 'email', v.email || '', { type: 'email' })}${field('Phone', 'phone', v.phone || '', { type: 'tel' })}</div>
      <div class="grid2">${field('Website', 'website', v.website || '', { ph: 'https://' })}${field('Our account number with them', 'our_account_number', v.our_account_number || '', { mono: true })}</div>
      <div class="fld"><label class="fl">Address</label><div id="vaddr"></div></div>
      <div class="grid2">${field('Payment terms', 'payment_terms', v.payment_terms || '', { ph: 'Net 30, due on receipt, autopay…' })}<div></div></div>
      ${field('Notes', 'notes', v.notes || '', { type: 'textarea' })}
      <h3 style="margin:16px 0 6px;font-size:14px">Tax</h3>
      <div class="grid2">${field('Tax classification', 'tax_classification', v.tax_classification || '', { type: 'select', options: taxClasses })}
        ${field('TIN type', 'tin_type', v.tin_type || '', { type: 'select', options: [{ v: '', l: '—' }, { v: 'ein', l: 'EIN' }, { v: 'ssn', l: 'SSN' }] })}</div>
      <div class="grid2">${field('TIN — last 4 digits only', 'tin', v.tin_last4 || '', { ph: '1234', mono: true })}${field('W-9 received', 'w9_received_at', v.w9_received_at || '', { type: 'date' })}</div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="is1099" ${v.is_1099 ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Issue a 1099</div><div class="small sec-muted">Contractors and unincorporated vendors you pay $600+ a year. Flags them on the list until a W-9 is on file.</div></div></label>
      <div class="help"><i class="ti ti-lock"></i> Only the last four digits of the tax ID are stored. The full number stays on the W-9 itself — upload it to the vendor's files and mark it as the W-9.</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px">
        <button class="btn" onclick="location.hash='${q.id ? '#/vendor/' + q.id : '#/vendors'}'">Cancel</button>
        <button class="btn primary" onclick="saveVendor(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  attachAddressSearch($('#vaddr'), { name: 'address', value: v.address || '' });
}
async function saveVendor(id) {
  const d = collect('#f');
  d.is_1099 = $('#is1099').checked;
  try {
    const r = id ? await api('/vendors/' + id, { method: 'PUT', body: d }) : await api('/vendors', { method: 'POST', body: d });
    toast('Saved');
    location.hash = '#/vendor/' + (id || r.id);
  } catch (e) { toast(e.message); }
}

// ---- vendor page ----
async function renderVendor(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const v = await api('/vendors/' + id);
  const t = v.totals;
  const kv = (label, val) => val ? `<div class="kv"><span class="small sec-muted">${label}</span><span>${val}</span></div>` : '';
  const archived = v.archived_at
    ? `<div class="card" style="border-left:3px solid var(--warning);margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <div style="flex:1;min-width:220px"><b><i class="ti ti-archive"></i> Deactivated</b>
          <div class="small sec-muted">${esc(archivedWhen(v.archived_at))}${v.archived_by ? ' by ' + esc(v.archived_by) : ''}${v.archived_reason ? ' — ' + esc(v.archived_reason) : ''}</div></div>
        <button class="btn sm" onclick="restoreVendor(${v.id})"><i class="ti ti-arrow-back-up"></i> Reactivate</button></div>` : '';

  const contacts = v.contacts.map(c => `<div class="row">
      <i class="ti ti-user sec-muted"></i>
      <div style="flex:1;min-width:0"><div>${esc(c.name)}${c.role ? ` <span class="tag">${esc(c.role)}</span>` : ''}</div>
        <div class="small sec-muted">${[c.email ? `<a class="iplink" href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '', c.phone ? `<a class="iplink" href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''].filter(Boolean).join(' · ')}</div></div>
      <button class="btn sm" onclick="editVendorContact(${c.id}, ${v.id})"><i class="ti ti-edit"></i> Edit</button>
      <button class="btn sm" onclick="removeVendorContact(${c.id}, ${v.id})" aria-label="Remove ${esc(c.name)} from contacts"><i class="ti ti-x"></i> Remove</button></div>`).join('');

  const accounts = v.accounts.length ? `<div class="card"><div class="hd"><h2><i class="ti ti-building"></i> Carrier accounts · ${v.accounts.length}</h2></div>
      ${v.accounts.map(a => `<div class="row rowlink" onclick="location.hash='#/account/${a.id}'" style="${a.archived_at ? 'opacity:.6' : ''}">
        <div style="flex:1;min-width:0"><div>${esc(a.name)}${archTag(a)}</div><div class="small mono sec-muted">${esc(a.account_number || '')}</div></div>
        <span class="small">${a.monthly_cost ? money0(a.monthly_cost) + '/mo' : ''}</span><i class="ti ti-chevron-right muted"></i></div>`).join('')}
      <div class="help" style="padding:0 14px 10px">These monthly costs are already in Profit &amp; Loss. Record one-off charges (installs, equipment) as expenses, but not the monthly bill itself.</div></div>` : '';

  const recurring = v.recurring.map(r => `<div class="row" style="${r.active ? '' : 'opacity:.6'}">
      <i class="ti ti-repeat sec-muted"></i>
      <div style="flex:1;min-width:0"><div>${esc(r.description || catLabel(r.category))} ${r.active ? '' : '<span class="tag">paused</span>'}${r.autopay ? ' <span class="tag">autopay</span>' : ''}</div>
        <div class="small sec-muted">${fmtC(r.amount_cents)} ${esc(freqLabel(r.frequency).toLowerCase())} · next ${esc(r.next_date)}${r.parent_label ? ' · ' + esc(r.parent_label) : ' · overhead'}</div></div>
      <a class="btn sm" href="#/expense-recurring/${r.id}/edit"><i class="ti ti-edit"></i> Edit</a>
      <button class="btn sm" onclick="toggleRecurringExpense(${r.id}, ${r.active ? 0 : 1})"><i class="ti ${r.active ? 'ti-player-pause' : 'ti-player-play'}"></i> ${r.active ? 'Pause' : 'Resume'}</button></div>`).join('');

  const signedW9 = (v.documents || []).find(d => d.id === v.w9_document_id && d.status === 'signed');
  // Every W-9 request, with where it has got to. The newest first; signed ones link to the form and
  // to the certificate recording how it was signed.
  const w9Docs = (v.documents || []).filter(d => /^Form W-9/.test(d.title)).map(d => `<div class="kv"><span class="small sec-muted">
      <a class="iplink" href="#/documents/${d.id}">W-9 request #${d.id}</a> · ${esc(d.created_at.slice(0, 10))}</span>
      <span class="small">${d.status === 'signed'
        ? `<a class="iplink" href="/api/documents/${d.id}/pdf?signed=1" target="_blank" rel="noopener">signed W-9</a> · <a class="iplink" href="/api/documents/${d.id}/pdf?certificate=1" target="_blank" rel="noopener">certificate</a>`
        : esc(d.status)}</span></div>`).join('');
  const w9 = signedW9
    ? `<a class="iplink" href="/api/documents/${signedW9.id}/pdf?signed=1" target="_blank" rel="noopener">signed online ${esc((signedW9.completed_at || '').slice(0, 10))}</a>`
    : v.w9
    ? `<a class="iplink" href="/api/attachments/${v.w9.id}" target="_blank" rel="noopener">${esc(v.w9.filename || 'W-9')}</a>`
    : (v.w9_received_at ? 'received ' + esc(v.w9_received_at) : `<span style="color:${v.is_1099 ? 'var(--warning)' : 'inherit'}">not on file</span>`);
  const fileOpts = v.attachments.map(a => [String(a.id), a.filename || ('File #' + a.id)]);

  view().innerHTML = `<div class="crumb" onclick="location.hash='#/vendors'"><i class="ti ti-chevron-left"></i> Vendors</div>
    ${archived}
    <div class="head"><div class="av" style="width:46px;height:46px;border-radius:8px;font-size:16px">${initials(v.name)}</div>
      <div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(v.name)}</h1><span class="tag">${esc(kindLabel(v.vendor_kind))}</span></div>
        <div class="small sec-muted" style="margin-top:3px">${[v.email ? `<a class="iplink" href="mailto:${esc(v.email)}">${esc(v.email)}</a>` : '', v.phone ? esc(v.phone) : '', v.payment_terms ? esc(v.payment_terms) : ''].filter(Boolean).join(' · ') || 'No contact details yet'}</div></div>
      <a class="btn primary" href="#/expense/new?vendor=${v.id}"><i class="ti ti-plus"></i> Add expense</a>
      <a class="btn" href="#/vendor/${v.id}/edit"><i class="ti ti-edit"></i> Edit</a>
      ${v.archived_at ? '' : `<button class="btn" onclick="deactivateVendor(${v.id}, ${esc(JSON.stringify(v.name))})" title="Deactivate — the vendor and its history are kept"><i class="ti ti-archive"></i> Deactivate</button>`}</div>

    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Unpaid</div><div class="v" style="${t.unpaid_cents ? 'color:var(--warning)' : ''}">${fmtC(t.unpaid_cents)}</div>${t.overdue_cents ? `<div class="small" style="color:var(--danger)">${fmtC(t.overdue_cents)} overdue</div>` : ''}</div>
      <div class="metric"><div class="l">Spent this year</div><div class="v">${fmtC(t.ytd_cents)}</div><div class="small sec-muted">${fmtC(t.last12_cents)} last 12 months</div></div>
      <div class="metric"><div class="l">Recurring</div><div class="v">${fmtC(t.recurring_monthly_cents + Math.round((v.account_monthly || 0) * 100))}<span class="small">/mo</span></div>${v.account_monthly ? `<div class="small sec-muted">incl. ${money0(v.account_monthly)} carrier accounts</div>` : ''}</div>
    </div>

    <div class="grid2" style="align-items:start">
      <div class="card"><div class="hd"><h2><i class="ti ti-info-circle"></i> Details</h2></div>
        <div style="padding:0 14px 12px">
          ${kv('Website', v.website ? `<a class="iplink" href="${esc(/^https?:/i.test(v.website) ? v.website : 'https://' + v.website)}" target="_blank" rel="noopener">${esc(v.website)}</a>` : '')}
          ${kv('Our account #', v.our_account_number ? `<span class="mono">${esc(v.our_account_number)}</span>` : '')}
          ${kv('Address', esc(v.address || ''))}
          ${kv('Payment terms', esc(v.payment_terms || ''))}
          ${v.notes ? `<div class="small" style="white-space:pre-wrap;margin-top:8px">${esc(v.notes)}</div>` : ''}
          ${!v.website && !v.our_account_number && !v.address && !v.payment_terms && !v.notes ? '<div class="small muted">Nothing yet — Edit to add.</div>' : ''}
        </div></div>
      <div class="card"><div class="hd"><h2><i class="ti ti-file-certificate"></i> Tax &amp; W-9</h2></div>
        <div style="padding:0 14px 12px">
          ${kv('1099 vendor', v.is_1099 ? 'Yes' : 'No')}
          ${v.legal_name && v.legal_name !== v.name ? kv('Legal name (W-9 line 1)', esc(v.legal_name)) : ''}
          ${kv('Classification', esc(v.tax_classification || '') || '—')}
          ${kv('Tax ID', v.tin_last4 ? `<span class="mono">${esc((v.tin_type || '').toUpperCase())} •••${esc(v.tin_last4)}</span>` : '—')}
          ${kv('W-9', w9)}
          ${v.backup_withholding ? kv('Backup withholding', '<span style="color:var(--danger)">Yes — they certified they are subject to it</span>') : ''}
          ${w9Docs}
          <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
            ${v.archived_at ? '' : `<button class="btn sm primary" onclick="requestW9(${v.id})"><i class="ti ti-send"></i> Request W-9</button>`}
            ${fileOpts.length ? `<button class="btn sm" onclick="pickVendorW9(${v.id})"><i class="ti ti-paperclip"></i> Choose W-9 from files</button>` : ''}</div>
          <div class="small sec-muted" style="margin-top:6px">Request W-9 emails them the official IRS form to fill in and sign online. Or upload one they sent you under Files and mark it here.</div>
        </div></div>
    </div>

    <div class="card"><div class="hd"><h2><i class="ti ti-address-book"></i> Contacts · ${v.contacts.length}</h2>
      <button class="btn sm" onclick="addVendorContact(${v.id})"><i class="ti ti-plus"></i> Add contact</button></div>
      ${contacts || '<div class="row muted">No contacts yet — sales rep, support, accounts payable…</div>'}</div>

    ${accounts}

    <div class="card"><div class="hd"><h2><i class="ti ti-repeat"></i> Recurring bills</h2>
      <a class="btn sm" href="#/expense-recurring/new?vendor=${v.id}"><i class="ti ti-plus"></i> Add recurring bill</a></div>
      ${recurring || '<div class="row muted">None. Add one for bills that arrive on a schedule — colo, power, software.</div>'}</div>

    <div class="card"><div class="hd"><h2><i class="ti ti-receipt"></i> Expenses · ${v.expenses.length}</h2>
      <a class="btn sm" href="#/expense/new?vendor=${v.id}"><i class="ti ti-plus"></i> Add expense</a></div>
      ${expenseRows(v.expenses, { showVendor: false })}</div>

    ${attachPanel('vendor', v.id, v.attachments, 'Documents &amp; files')}

    <div class="card" id="vmail"><div class="hd"><h2><i class="ti ti-mail"></i> Email · ${v.message_count}</h2>
      <button class="btn sm" onclick="composeVendorMail(${v.id})"><i class="ti ti-send"></i> Email this vendor</button></div>
      <div id="vmailList"><div class="row muted">Loading…</div></div>
      <div class="help" style="padding:0 14px 10px">Mail from this vendor's address or any contact's address is filed here automatically from the connected Workspace mailbox, instead of becoming a support ticket.</div></div>`;
  loadVendorMail(v.id);
}

/** Expense rows with their actions. Shared by the vendor page and the Expenses tab. */
function expenseRows(list, { showVendor = true } = {}) {
  if (!list.length) return '<div class="row muted">No expenses yet</div>';
  return list.map(e => {
    const st = e.status === 'void' ? '<span class="tag">void</span>'
      : e.status === 'paid' ? '<span class="tag" style="color:var(--success)">paid</span>'
      : e.overdue ? '<span class="tag" style="color:var(--danger)">overdue</span>' : '<span class="tag" style="color:var(--warning)">unpaid</span>';
    const when = e.status === 'paid' ? `paid ${esc(e.paid_at || '')}${e.paid_method ? ' · ' + esc(e.paid_method) : ''}`
      : e.status === 'void' ? `void — ${esc(e.void_reason || '')}` : (e.due_date ? `due ${esc(e.due_date)}` : '');
    const actions = e.status === 'void' ? '' : [
      e.status === 'unpaid' ? `<button class="btn sm" onclick="payExpense(${e.id})"><i class="ti ti-cash"></i> Mark paid</button>` : `<button class="btn sm" onclick="unpayExpense(${e.id})">Mark unpaid</button>`,
      `<a class="btn sm" href="#/expense/${e.id}/edit"><i class="ti ti-edit"></i> Edit</a>`,
      `<button class="btn sm" onclick="voidExpense(${e.id})">Void</button>`
    ].join('');
    return `<div class="row" style="flex-wrap:wrap;${e.status === 'void' ? 'opacity:.55' : ''}">
      <div style="flex:1;min-width:200px">
        <div>${showVendor ? `<a class="iplink" href="#/vendor/${e.vendor_id}">${esc(e.vendor_name || '')}</a> · ` : ''}${esc(e.description || catLabel(e.category))} ${st}${e.recurring_id ? ' <i class="ti ti-repeat sec-muted" title="From a recurring bill"></i>' : ''}</div>
        <div class="small sec-muted">${esc(e.date)} · ${esc(catLabel(e.category))}${e.reference ? ' · #' + esc(e.reference) : ''}${e.parent_label ? ' · ' + esc(e.parent_label) : ''}${when ? ' · ' + when : ''}</div></div>
      <div class="mono" style="min-width:90px;text-align:right;${e.status === 'void' ? 'text-decoration:line-through' : ''}">${fmtC(e.amount_cents)}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${e.has_receipt ? `<a class="btn sm" href="/api/expenses/${e.id}/receipt" target="_blank" rel="noopener"><i class="ti ti-eye"></i> Receipt</a>`
          : (e.status === 'void' ? '' : `<label class="btn sm" style="cursor:pointer"><i class="ti ti-paperclip"></i> Add receipt<input type="file" accept="image/*,application/pdf" style="display:none" onchange="uploadExpenseReceipt(${e.id}, this)" aria-label="Upload a receipt for this expense"/></label>`)}
        ${actions}</div></div>`;
  }).join('');
}

async function payExpense(id) {
  const r = await askSheet({ title: 'Mark paid', ok: 'Mark paid', fields: [
    { name: 'paid_at', label: 'Paid on', type: 'date', value: new Date().toISOString().slice(0, 10) },
    { name: 'method', label: 'How', type: 'select', value: 'card', options: [['card', 'Card'], ['ach', 'ACH / bank transfer'], ['check', 'Check'], ['cash', 'Cash'], ['autopay', 'Autopay'], ['other', 'Other']] },
    { name: 'reference', label: 'Reference (check #, confirmation)', ph: 'optional' }] });
  if (!r) return;
  try { await api('/expenses/' + id + '/pay', { method: 'POST', body: r }); toast('Marked paid'); route(); } catch (e) { toast(e.message); }
}
async function unpayExpense(id) {
  try { await api('/expenses/' + id + '/unpay', { method: 'POST', body: {} }); toast('Marked unpaid'); route(); } catch (e) { toast(e.message); }
}
async function voidExpense(id) {
  const r = await askSheet({ title: 'Void this expense', ok: 'Void', danger: true,
    intro: 'It stays on record, marked void, and drops out of every total. Say why — this is what anyone reading the books later will see.',
    fields: [{ name: 'reason', label: 'Reason', ph: 'Entered twice, wrong vendor, refunded…' }] });
  if (!r) return;
  try { await api('/expenses/' + id + '/void', { method: 'POST', body: r }); toast('Voided'); route(); } catch (e) { toast(e.message); }
}
async function uploadExpenseReceipt(id, input) {
  const f = input.files && input.files[0]; if (!f) return;
  if (f.size > 15 * 1024 * 1024) { toast('Receipt is over 15 MB'); return; }
  try { const data = await fileToDataUrl(f); await api('/expenses/' + id + '/receipt', { method: 'POST', body: { name: f.name, mime: f.type, data } }); toast('Receipt attached'); route(); }
  catch (e) { toast(e.message); }
}

async function addVendorContact(vendorId, c = {}) {
  const r = await askSheet({ title: c.id ? 'Edit contact' : 'Add contact', fields: [
    { name: 'name', label: 'Name', value: c.name }, { name: 'role', label: 'Role', value: c.role, ph: 'Sales rep, support, accounts payable…' },
    { name: 'email', label: 'Email', type: 'email', value: c.email }, { name: 'phone', label: 'Phone', type: 'tel', value: c.phone }] });
  if (!r) return;
  try {
    if (c.id) await api('/vendor-contacts/' + c.id, { method: 'PUT', body: r });
    else await api('/vendors/' + vendorId + '/contacts', { method: 'POST', body: r });
    toast('Saved'); renderVendor(vendorId);
  } catch (e) { toast(e.message); }
}
async function editVendorContact(contactId, vendorId) {
  const v = await api('/vendors/' + vendorId);
  const c = v.contacts.find(x => x.id === contactId); if (c) addVendorContact(vendorId, c);
}
async function removeVendorContact(contactId, vendorId) {
  if (!confirm('Remove this contact from the vendor?')) return;
  try { await api('/vendor-contacts/' + contactId, { method: 'DELETE' }); toast('Removed'); renderVendor(vendorId); } catch (e) { toast(e.message); }
}
// ---- requesting a W-9 ----
const W9_CLASSES = [['', '— not known —'], ['individual', 'Individual / sole proprietor'], ['c_corp', 'C corporation'], ['s_corp', 'S corporation'],
  ['partnership', 'Partnership'], ['trust', 'Trust / estate'], ['llc', 'LLC'], ['other', 'Other']];
/** "1 Main St, Phoenix, AZ 85001" → line 5 and line 6 of the W-9, as best a comma allows. */
function splitAddress(a) {
  const parts = String(a || '').split(',').map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) return { address: parts[0] || '', city_state_zip: '' };
  return { address: parts[0], city_state_zip: parts.slice(1).filter(p => !/^(usa|united states)$/i.test(p)).join(', ') };
}
async function requestW9(vendorId) {
  const v = await api('/vendors/' + vendorId);
  const people = [...(v.email ? [[v.email, v.name]] : []), ...v.contacts.filter(c => c.email).map(c => [c.email, c.name])];
  const first = await askSheet({
    title: 'Request a W-9 from ' + v.name, ok: 'Next',
    intro: 'They get an email with a personal link to fill in the official IRS Form W-9 and sign it online. The signed form is filed here, and their tax details are recorded — except the full tax ID, which stays on the form only.',
    fields: [
      people.length ? { name: 'email', label: 'Send to', type: 'select', value: people[0][0], options: people.map(([e, n]) => [e, `${n} — ${e}`]) }
        : { name: 'email', label: 'Send to (email)', type: 'email', ph: 'accounts@vendor.com' },
      { name: 'mode', label: 'Form', type: 'select', value: 'prefill', options: [['prefill', 'Pre-fill what we already know'], ['blank', 'Send the blank form']] }
    ]
  });
  if (!first) return;
  const who = people.find(p => p[0] === first.email);
  const body = { email: first.email, name: who ? who[1] : v.name, mode: first.mode };
  if (first.mode === 'prefill') {
    const addr = splitAddress(v.address);
    const pre = await askSheet({
      title: 'What to pre-fill', ok: 'Send W-9',
      intro: 'They can correct anything here before signing. Their tax ID is never entered by us — they add it themselves.',
      fields: [
        { name: 'name', label: 'Line 1 — name on their tax return', value: v.legal_name || v.name },
        { name: 'business_name', label: 'Line 2 — business name, if different', value: '' },
        { name: 'classification', label: 'Tax classification', type: 'select', value: v.tax_classification || '', options: W9_CLASSES },
        { name: 'address', label: 'Line 5 — street address', value: addr.address },
        { name: 'city_state_zip', label: 'Line 6 — city, state, ZIP', value: addr.city_state_zip },
        { name: 'account_numbers', label: 'Line 7 — account number(s), optional', value: v.our_account_number || '' }
      ]
    });
    if (!pre) return;
    body.prefill = pre;
  }
  try {
    const r = await api('/vendors/' + vendorId + '/w9-request', { method: 'POST', body });
    const d = r.delivery || {};
    if (d.sent) toast('W-9 sent to ' + first.email + (d.from ? ' from ' + d.from : ''));
    else {
      toast('W-9 created, but the email did not go: ' + (d.error || 'unknown error') + '. Copy the link from the document page.');
    }
    renderVendor(vendorId);
  } catch (e) { toast(e.message); }
}
async function pickVendorW9(vendorId) {
  const v = await api('/vendors/' + vendorId);
  const r = await askSheet({ title: 'Which file is the W-9?', ok: 'Mark as W-9', fields: [
    { name: 'attachment_id', label: 'File', type: 'select', value: v.w9_attachment_id ? String(v.w9_attachment_id) : '', options: [['', '— none —'], ...v.attachments.map(a => [String(a.id), a.filename || ('File #' + a.id)])] }] });
  if (!r) return;
  try { await api('/vendors/' + vendorId + '/w9', { method: 'POST', body: { attachment_id: r.attachment_id ? Number(r.attachment_id) : null } }); toast('Saved'); renderVendor(vendorId); } catch (e) { toast(e.message); }
}
async function deactivateVendor(id, name) {
  const r = await askSheet({ title: 'Deactivate vendor', ok: 'Deactivate',
    intro: `Deactivate <b>${esc(name)}</b>? Its recurring bills are paused. Expenses, contacts, files and email all stay, and it can be reactivated at any time.`,
    fields: [{ name: 'reason', label: 'Reason (optional)', ph: 'Switched suppliers, contract ended…' }] });
  if (!r) return;
  try { await api('/vendors/' + id, { method: 'DELETE', body: r }); toast('Deactivated'); location.hash = '#/vendors'; } catch (e) { toast(e.message); }
}
async function restoreVendor(id) {
  try { const r = await api('/vendors/' + id + '/restore', { method: 'POST', body: {} }); toast(r && r.note ? 'Reactivated. ' + r.note : 'Reactivated'); route(); } catch (e) { toast(e.message); }
}
async function toggleRecurringExpense(id, active) {
  try { await api('/expense-recurring/' + id, { method: 'PUT', body: { active } }); toast(active ? 'Resumed' : 'Paused'); route(); } catch (e) { toast(e.message); }
}

async function loadVendorMail(vendorId) {
  const el = $('#vmailList'); if (!el) return;
  let msgs = [];
  try { msgs = await api('/vendors/' + vendorId + '/messages'); } catch { el.innerHTML = '<div class="row muted">Could not load email.</div>'; return; }
  el.innerHTML = msgs.length ? msgs.map(m => `<div class="row" style="align-items:flex-start">
      <i class="ti ti-${m.direction === 'in' ? 'mail' : 'send'} sec-muted" style="margin-top:3px"></i>
      <div style="flex:1;min-width:0">
        <div><b>${esc(m.subject || '(no subject)')}</b></div>
        <div class="small sec-muted">${m.direction === 'in' ? 'From ' + esc(m.from_addr || '') : 'To ' + esc(m.to_addr || '') + (m.author ? ' · by ' + esc(m.author) : '')} · ${esc(archivedWhen(m.created_at))}</div>
        <details style="margin-top:4px"><summary class="small" style="cursor:pointer">Show message</summary>
          <div class="small" style="white-space:pre-wrap;margin-top:6px;max-height:320px;overflow:auto">${esc(m.body || '')}</div></details></div></div>`).join('')
    : '<div class="row muted">No email yet.</div>';
}
async function composeVendorMail(vendorId) {
  const v = await api('/vendors/' + vendorId);
  const addrs = [...new Set([v.email, ...v.contacts.map(c => c.email)].filter(Boolean))];
  const r = await askSheet({ title: 'Email ' + v.name, ok: 'Send', fields: [
    addrs.length ? { name: 'to', label: 'To', type: 'select', value: addrs[0], options: addrs.map(a => [a, a]) } : { name: 'to', label: 'To', type: 'email', ph: 'name@vendor.com' },
    { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message' }] });
  if (!r) return;
  try { const s = await api('/vendors/' + vendorId + '/messages', { method: 'POST', body: r }); toast('Sent' + (s.from ? ' from ' + s.from : '')); loadVendorMail(vendorId); }
  catch (e) { toast(e.message); }
}

// ---- where the money went: customer, site or POP ----
async function chargeTargets() {
  const [custs, sites, pops] = await Promise.all([api('/customers'), api('/sites'), api('/pops')]);
  return [{ v: '', l: '— Company overhead (not tied to anything) —' },
    ...custs.map(c => ({ v: 'customer:' + c.id, l: 'Customer · ' + c.name })),
    ...sites.map(s => ({ v: 'site:' + s.id, l: 'Site · ' + s.name })),
    ...pops.map(p => ({ v: 'pop:' + p.id, l: 'POP · ' + p.name }))];
}
const splitTarget = (v) => { const [t, id] = String(v || '').split(':'); return t && id ? { parent_type: t, parent_id: Number(id) } : { parent_type: null, parent_id: null }; };

// ---- expense form ----
async function formExpense(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const [vendors, targets] = await Promise.all([api('/vendors'), chargeTargets()]);
  let e = { vendor_id: q.vendor || '', date: new Date().toISOString().slice(0, 10), category: 'other' };
  if (q.id) e = await api('/expenses/' + q.id);
  const back = q.id ? '#/vendor/' + e.vendor_id : (q.vendor ? '#/vendor/' + q.vendor : '#/expenses');
  view().innerHTML = `<div class="crumb" onclick="location.hash='${back}'"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit expense' : 'New expense'}</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2"><div class="fld"><label class="fl">Vendor</label><div id="exvendor"></div></div>
        ${field('Amount (total, tax included)', 'amount', centsToInput(e.amount_cents), { ph: '0.00', mono: true })}</div>
      <div class="grid2">${field('Date', 'date', e.date, { type: 'date' })}${field('Due date (leave blank if paid on the spot)', 'due_date', e.due_date || '', { type: 'date' })}</div>
      <div class="grid2">${field('Category', 'category', e.category, { type: 'select', options: VENDOR_META.categories.map(c => ({ v: c[0], l: c[1] })) })}
        ${field('Their invoice / order #', 'reference', e.reference || '', { mono: true })}</div>
      ${field('Description', 'description', e.description || '', { ph: 'What was it for?' })}
      <div class="fld"><label class="fl">Charged to</label><div id="extarget"></div>
        <div class="help" style="margin:4px 0 0">Tie it to a customer or site to see it against that account in Profit &amp; Loss. Anything else is company overhead.</div></div>
      ${q.id ? '' : `<label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="expaid" style="width:auto"/>
        <div style="flex:1"><div>Already paid</div><div class="small sec-muted">Card at the counter, autopay, paid on receipt.</div></div></label>
      <div class="fld"><label class="fl" for="exreceipt">Receipt (photo or PDF)</label><input type="file" id="exreceipt" accept="image/*,application/pdf" capture="environment"/></div>`}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px">
        <button class="btn" onclick="location.hash='${back}'">Cancel</button>
        <button class="btn primary" onclick="saveExpense(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  attachSearch($('#exvendor'), vendors.map(v => ({ v: v.id, l: v.name + ' (' + kindLabel(v.vendor_kind) + ')' })), 'vendor_id', e.vendor_id, 'Search vendors…');
  attachSearch($('#extarget'), targets, 'target', e.parent_type ? e.parent_type + ':' + e.parent_id : '', 'Search customers, sites, POPs…');
}
async function saveExpense(id) {
  const d = collect('#f');
  Object.assign(d, splitTarget(d.target)); delete d.target;
  if (!id) {
    d.paid = $('#expaid') && $('#expaid').checked;
    const f = $('#exreceipt') && $('#exreceipt').files[0];
    if (f) {
      if (f.size > 15 * 1024 * 1024) { toast('Receipt is over 15 MB'); return; }
      d.receipt = { name: f.name, mime: f.type, data: await fileToDataUrl(f) };
    }
  }
  try {
    if (id) await api('/expenses/' + id, { method: 'PUT', body: d });
    else await api('/expenses', { method: 'POST', body: d });
    toast('Saved'); location.hash = '#/vendor/' + d.vendor_id;
  } catch (e) { toast(e.message); }
}

// ---- recurring bill form ----
async function formExpenseRecurring(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const [vendors, targets] = await Promise.all([api('/vendors'), chargeTargets()]);
  let r = { vendor_id: q.vendor || '', frequency: 'monthly', next_date: new Date().toISOString().slice(0, 10), category: 'other', due_days: 0, autopay: 0, active: 1 };
  if (q.id) { const all = await api('/expense-recurring'); r = all.find(x => x.id === Number(q.id)) || r; }
  const vendorOf = (id) => vendors.find(v => v.id === Number(id));
  const back = r.vendor_id ? '#/vendor/' + r.vendor_id : '#/expenses/recurring';
  view().innerHTML = `<div class="crumb" onclick="location.hash='${back}'"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${q.id ? 'Edit recurring bill' : 'New recurring bill'}</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2"><div class="fld"><label class="fl">Vendor</label><div id="rvendor"></div></div>
        ${field('Amount each time', 'amount', centsToInput(r.amount_cents), { ph: '0.00', mono: true })}</div>
      <div id="rcarrierwarn"></div>
      <div class="grid2">${field('How often', 'frequency', r.frequency, { type: 'select', options: Object.entries(VENDOR_META.frequencies).map(([v, l]) => ({ v, l })) })}
        ${field('Next bill date', 'next_date', r.next_date, { type: 'date' })}</div>
      <div class="grid2">${field('Category', 'category', r.category, { type: 'select', options: VENDOR_META.categories.map(c => ({ v: c[0], l: c[1] })) })}
        ${field('Due this many days after the bill', 'due_days', r.due_days || 0, { type: 'number' })}</div>
      ${field('Description', 'description', r.description || '', { ph: 'Rack space, power, Microsoft 365…' })}
      <div class="fld"><label class="fl">Charged to</label><div id="rtarget"></div></div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="rautopay" ${r.autopay ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Autopay</div><div class="small sec-muted">Each bill is recorded as already paid on its date (card on file, bank draft).</div></div></label>
      <div class="help">Each bill is created on its date — once, however often the server restarts — and counts toward Profit &amp; Loss every month while this schedule is active.</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px">
        <button class="btn" onclick="location.hash='${back}'">Cancel</button>
        <button class="btn primary" onclick="saveExpenseRecurring(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  // A carrier's monthly account cost is already in P&L. Entering it again here would count it twice,
  // so the form says so the moment a carrier with costed accounts is picked.
  const warn = (id) => {
    const v = vendorOf(id);
    $('#rcarrierwarn').innerHTML = v && v.vendor_kind === 'carrier' && v.account_monthly
      ? `<div class="help" style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> ${esc(v.name)} already has ${money0(v.account_monthly)}/mo on its carrier accounts, which Profit &amp; Loss counts. Only add a recurring bill here for something that isn't on those accounts.</div>` : '';
  };
  attachSearch($('#rvendor'), vendors.map(v => ({ v: v.id, l: v.name + ' (' + kindLabel(v.vendor_kind) + ')' })), 'vendor_id', r.vendor_id, 'Search vendors…', warn);
  attachSearch($('#rtarget'), targets, 'target', r.parent_type ? r.parent_type + ':' + r.parent_id : '', 'Search customers, sites, POPs…');
  warn(r.vendor_id);
}
async function saveExpenseRecurring(id) {
  const d = collect('#f');
  Object.assign(d, splitTarget(d.target)); delete d.target;
  d.autopay = $('#rautopay').checked;
  try {
    if (id) await api('/expense-recurring/' + id, { method: 'PUT', body: d });
    else await api('/expense-recurring', { method: 'POST', body: d });
    toast('Saved'); location.hash = '#/vendor/' + d.vendor_id;
  } catch (e) { toast(e.message); }
}

// ---- the Expenses tab ----
async function renderExpenses() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const status = window._expStatus || 'unpaid';
  const cat = window._expCat || '';
  const [s, list] = await Promise.all([api('/expenses/summary'),
    api('/expenses?status=' + status + (cat ? '&category=' + encodeURIComponent(cat) : ''))]);
  const max = Math.max(1, ...s.by_month.map(m => m.cents));
  const bars = s.by_month.map(m => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0" title="${esc(m.month)}: ${fmtC(m.cents)}">
      <div style="width:70%;background:var(--info);border-radius:3px 3px 0 0;height:${Math.max(2, Math.round((m.cents / max) * 90))}px"></div>
      <div class="small sec-muted" style="font-size:10px">${esc(m.month.slice(5))}</div></div>`).join('');
  const cats = s.by_category.map(c => `<div class="kv"><span class="small">${esc(catLabel(c.category))}</span><span class="mono small">${fmtC(c.cents)}</span></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Expenses</h1>
      <a class="btn primary" href="#/expense/new"><i class="ti ti-plus"></i> Add expense</a></div>
    ${vendorTabs('expenses')}
    <div class="grid3" style="margin:4px 0 16px">
      <div class="metric"><div class="l">Unpaid</div><div class="v" style="${s.unpaid_cents ? 'color:var(--warning)' : ''}">${fmtC(s.unpaid_cents)}</div><div class="small sec-muted">${s.unpaid_count} bill${s.unpaid_count === 1 ? '' : 's'}${s.due_7d_cents ? ` · ${fmtC(s.due_7d_cents)} due this week` : ''}</div></div>
      <div class="metric"><div class="l">Overdue</div><div class="v" style="${s.overdue_cents ? 'color:var(--danger)' : ''}">${fmtC(s.overdue_cents)}</div><div class="small sec-muted">${s.overdue_count} bill${s.overdue_count === 1 ? '' : 's'}</div></div>
      <div class="metric"><div class="l">Spent</div><div class="v">${fmtC(s.month_cents)}<span class="small"> this month</span></div><div class="small sec-muted">${fmtC(s.ytd_cents)} this year · ${fmtC(s.recurring_monthly_cents)}/mo recurring</div></div>
    </div>
    ${s.by_month.length ? `<div class="grid2" style="align-items:start">
      <div class="card"><div class="hd"><h2><i class="ti ti-chart-bar"></i> Last 12 months</h2></div><div style="display:flex;align-items:flex-end;gap:4px;height:120px;padding:6px 14px 12px">${bars}</div></div>
      <div class="card"><div class="hd"><h2><i class="ti ti-tags"></i> By category</h2></div><div style="padding:0 14px 12px">${cats}</div></div></div>` : ''}
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0 10px">
      <select style="width:auto" aria-label="Filter by status" onchange="window._expStatus=this.value;renderExpenses()">
        ${[['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['', 'All (not void)'], ['void', 'Void'], ['all', 'Everything']].map(o => `<option value="${o[0]}" ${o[0] === status ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>
      <select style="width:auto" aria-label="Filter by category" onchange="window._expCat=this.value;renderExpenses()">
        <option value="">All categories</option>${VENDOR_META.categories.map(c => `<option value="${c[0]}" ${c[0] === cat ? 'selected' : ''}>${esc(c[1])}</option>`).join('')}</select></div>
    <div class="card">${expenseRows(list)}</div>`;
}

async function renderExpenseRecurring() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  await vendorMeta();
  const list = await api('/expense-recurring');
  const total = list.filter(r => r.active).reduce((n, r) => n + r.monthly_cents, 0);
  const rows = list.map(r => `<div class="row" style="${r.active ? '' : 'opacity:.6'}">
      <i class="ti ti-repeat sec-muted"></i>
      <div style="flex:1;min-width:0"><div><a class="iplink" href="#/vendor/${r.vendor_id}">${esc(r.vendor_name || '')}</a> · ${esc(r.description || catLabel(r.category))} ${r.active ? '' : '<span class="tag">paused</span>'}${r.autopay ? ' <span class="tag">autopay</span>' : ''}</div>
        <div class="small sec-muted">${fmtC(r.amount_cents)} ${esc(freqLabel(r.frequency).toLowerCase())} (${fmtC(r.monthly_cents)}/mo) · next ${esc(r.next_date)} · ${r.parent_label ? esc(r.parent_label) : 'overhead'}</div></div>
      <a class="btn sm" href="#/expense-recurring/${r.id}/edit"><i class="ti ti-edit"></i> Edit</a>
      <button class="btn sm" onclick="toggleRecurringExpense(${r.id}, ${r.active ? 0 : 1})"><i class="ti ${r.active ? 'ti-player-pause' : 'ti-player-play'}"></i> ${r.active ? 'Pause' : 'Resume'}</button></div>`).join('');
  view().innerHTML = `<div class="head"><h1 style="flex:1">Recurring bills</h1>
      <button class="btn" onclick="runRecurringExpensesNow()"><i class="ti ti-refresh"></i> Create due bills now</button>
      <a class="btn primary" href="#/expense-recurring/new"><i class="ti ti-plus"></i> Add recurring bill</a></div>
    ${vendorTabs('recurring')}
    <div class="metric" style="margin:4px 0 14px;max-width:260px"><div class="l">Active, per month</div><div class="v">${fmtC(total)}</div></div>
    <div class="card">${rows || '<div class="row muted">No recurring bills yet</div>'}</div>
    <div class="help">Bills are created automatically on their date (checked hourly). Carrier account costs aren't listed here — they're on each account and already in Profit &amp; Loss.</div>`;
}
async function runRecurringExpensesNow() {
  try { const r = await api('/expense-recurring/run', { method: 'POST', body: {} }); toast(r.created ? `Created ${r.created} bill${r.created === 1 ? '' : 's'}` : 'Nothing due'); route(); }
  catch (e) { toast(e.message); }
}

// ---------- Reusable photo + document panel (any record: cable, splice, structure, route…) ----------
const DOC_ACCEPT = 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.sor,.trc,.dwg';
function attachPanel(parentType, parentId, atts, title) {
  const items = (atts || []).map(a => {
    const url = '/api/attachments/' + a.id;
    const isImg = (a.mime || '').startsWith('image/');
    const kb = a.size ? (a.size > 1048576 ? (a.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(a.size / 1024)) + ' KB') : '';
    const del = isPriv() ? `<button class="btn sm" style="position:absolute;top:4px;right:4px;padding:2px 6px" onclick="event.preventDefault();event.stopPropagation();delAtt(${a.id},'${parentType}',${parentId})">Remove</button>` : '';
    const cap = `<div class="small sec-muted" style="margin-top:3px;max-width:150px;word-break:break-word">${esc(a.caption || a.filename || '')}<span class="muted"> ${kb}</span></div>`;
    return isImg
      ? `<div style="position:relative"><a href="${url}" target="_blank"><img src="${url}" loading="lazy" style="height:110px;width:150px;object-fit:cover;border-radius:8px;border:.5px solid var(--border)"/></a>${del}${cap}</div>`
      : `<div style="position:relative"><a href="${url}" target="_blank" class="tag" style="display:flex;align-items:center;justify-content:center;height:110px;width:150px;border-radius:8px;text-align:center">
           <span><i class="ti ti-file-text" style="font-size:22px"></i><br><span class="small">${esc((a.filename || 'file').slice(0, 24))}</span></span></a>${del}${cap}</div>`;
  }).join('');
  return `<div class="card"><div class="hd"><h2><i class="ti ti-photo"></i> ${esc(title || 'Photos &amp; documents')} · ${(atts || []).length}</h2></div>
    <div style="padding:0 14px 12px">
      <div style="display:flex;flex-wrap:wrap;gap:12px">${items || '<span class="muted small">Nothing attached yet.</span>'}</div>
      ${isPriv() ? `<div class="box" style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input type="file" id="att-${parentType}-${parentId}" multiple accept="${DOC_ACCEPT}" style="flex:1;min-width:200px"/>
        <input id="attcap-${parentType}-${parentId}" placeholder="Caption (optional)" style="flex:1;min-width:160px"/>
        <button class="btn sm primary" onclick="uploadAtts('${parentType}',${parentId})"><i class="ti ti-upload"></i> Upload</button>
      </div><div class="help">Photos (splice trays, handhole interiors, labels), PDFs, Office docs, OTDR traces. Max 25 MB each.</div>` : ''}
    </div></div>`;
}
async function uploadAtts(parentType, parentId) {
  const input = $('#att-' + parentType + '-' + parentId);
  const capEl = $('#attcap-' + parentType + '-' + parentId);
  const files = input && input.files ? Array.from(input.files) : [];
  if (!files.length) { toast('Choose a file first'); return; }
  const caption = capEl ? capEl.value.trim() : '';
  let done = 0;
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { toast(f.name + ' is over 25 MB — skipped'); continue; }
    try {
      const data = await fileToDataUrl(f);
      await api('/attachments', { method: 'POST', body: JSON.stringify({ parent_type: parentType, parent_id: parentId, filename: f.name, mime: f.type || 'application/octet-stream', data, caption: caption || null }) });
      done++;
    } catch (e) { toast('Upload failed (' + f.name + '): ' + e.message); }
  }
  if (done) toast(done + ' file(s) attached');
  refreshAfterAttach(parentType, parentId);
}
async function delAtt(id, parentType, parentId) {
  if (!confirm('Remove this attachment?')) return;
  try { await api('/attachments/' + id, { method: 'DELETE' }); toast('Removed'); refreshAfterAttach(parentType, parentId); }
  catch (e) { toast(e.message); }
}
function refreshAfterAttach(parentType, parentId) {
  if (parentType === 'cable') return renderCable(parentId);
  if (parentType === 'route') return renderFiberRoute(parentId);
  if (parentType === 'splice' && window._cable) return renderCable(window._cable.id);
  if (parentType === 'structure') return renderStructure(parentId);
  if (parentType === 'vendor') return renderVendor(parentId);
  route();
}

// ---------- Fiber plant (GIS): routes on a map, cables, strands, splices ----------
const TIA_HEX = { Blue: '#1f6fd0', Orange: '#f07c1e', Green: '#1f9d4d', Brown: '#7b4a26', Slate: '#8a94a0', White: '#e9edf2', Red: '#d93636', Black: '#22262b', Yellow: '#e8c72c', Violet: '#8b5cd6', Rose: '#e87fa8', Aqua: '#43c8d4' };
const ROUTE_STATUS_COL = { planned: '#8b5cd6', permitted: '#e8c72c', under_construction: '#f07c1e', as_built: '#1f9d4d', retired: '#8a94a0' };
const FIBER_ROUTE_STATUS = ['planned', 'permitted', 'under_construction', 'as_built', 'retired'];
const STRUCTURE_KINDS = ['handhole', 'vault', 'pole', 'cabinet', 'pedestal', 'building', 'splice_case'];
const STRAND_STATUS = ['free', 'reserved', 'assigned', 'dark', 'damaged', 'abandoned'];
const STRAND_STATUS_COL = { free: 'var(--muted)', reserved: 'var(--warning)', assigned: 'var(--success,#1D9E75)', dark: 'var(--text2)', damaged: 'var(--danger)', abandoned: '#7b4a26' };
let _fiberMap = null, _fiberDraw = null;

async function renderFiber() {
  const sum = await api('/fiber/summary');
  view().innerHTML = `<div class="head"><div class="t"><h1>Fiber plant</h1>
      <div class="small sec-muted" style="margin-top:3px">Routes, cables, strand assignments &amp; splices</div></div>
    <a class="btn" href="#/fiber/locate"><i class="ti ti-ruler-measure"></i> Locate</a>
    ${isPriv() ? `<a class="btn" href="#/fiber/import"><i class="ti ti-file-import"></i> Import</a>` : ''}</div>
    <div class="grid3" style="margin:14px 0">
      <div class="metric"><div class="l">Route km</div><div class="v">${sum.route_km}</div></div>
      <div class="metric"><div class="l">As-built km</div><div class="v" style="color:var(--success,#1D9E75)">${sum.as_built_km}</div></div>
      <div class="metric"><div class="l">Cables</div><div class="v">${sum.cables}</div></div>
      <div class="metric"><div class="l">Structures</div><div class="v">${sum.structures}</div></div>
      <div class="metric"><div class="l">Strands</div><div class="v">${sum.strand_total}</div></div>
      <div class="metric"><div class="l">Splices</div><div class="v">${sum.splices}</div></div>
    </div>
    ${isPriv() ? `<div class="box" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
      <b class="small">Add to map:</b>
      <button class="btn sm" id="drawRouteBtn" onclick="fiberDrawRoute()"><i class="ti ti-line"></i> Draw route</button>
      <button class="btn sm" id="drawStructBtn" onclick="fiberDrawStructure()"><i class="ti ti-map-pin-plus"></i> Place structure</button>
      <span class="small sec-muted" id="drawHint" style="flex:1"></span>
      <button class="btn sm" id="drawCancel" style="display:none" onclick="fiberCancelDraw()">Cancel</button>
      <button class="btn sm primary" id="drawFinish" style="display:none" onclick="fiberFinishRoute()"><i class="ti ti-check"></i> Finish route</button>
    </div>` : ''}
    <div class="mapsearch">
      <div class="msbox"><i class="ti ti-search"></i>
        <input id="mapq" type="search" autocomplete="off" spellcheck="false"
               placeholder="Find an asset, address, or paste coordinates (33.4484, -112.0740)"
               onkeydown="if(event.key==='Enter')mapLocate()" /></div>
      <select id="mapradius" style="width:auto" onchange="mapLocate(true)" title="How far around the point to look">
        <option value="150">within 150 m</option>
        <option value="500" selected>within 500 m</option>
        <option value="1000">within 1 km</option>
        <option value="5000">within 5 km</option>
      </select>
      <button class="btn sm primary" onclick="mapLocate()"><i class="ti ti-crosshair"></i> Locate</button>
      <button class="btn sm" id="mapClearBtn" style="display:none" onclick="mapClearPin()"><i class="ti ti-x"></i> Clear pin</button>
    </div>
    <div id="mapfound"></div>
    <div class="card" style="padding:0;overflow:hidden"><div id="fibermap" style="height:520px;width:100%"></div></div>
    <div class="small sec-muted" style="margin:8px 0 14px">
      ${FIBER_ROUTE_STATUS.map(s => `<span style="margin-right:12px"><span style="display:inline-block;width:14px;height:3px;background:${ROUTE_STATUS_COL[s]};vertical-align:middle"></span> ${s.replace('_', ' ')}</span>`).join('')}
      <span style="margin-right:12px">· ${fiberLayerSwatch('x.underground')} underground</span><span style="margin-right:12px">${fiberLayerSwatch('x.aerial')} aerial</span>
      <span id="fibertrunc" style="margin-left:6px"></span>
    </div>
    <div class="card"><div class="hd"><h2>Cables</h2>${isPriv() ? `<button class="btn sm" onclick="formCable()"><i class="ti ti-plus"></i> Add cable</button>` : ''}</div>
      <div id="cablelist"><div class="loading">Loading…</div></div></div>`;
  fiberMapInit();
  loadCables();
}
function fiberMapInit() {
  const el = $('#fibermap'); if (!el || typeof L === 'undefined') return;
  if (_fiberMap) { _fiberMap.remove(); _fiberMap = null; }
  _mapPin = _mapRing = null;   // the old map (and its layers) is gone; don't hold stale references
  _fiberMap = L.map(el).setView([33.45, -112.07], 11); // Phoenix default; fits bounds below once data loads
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(_fiberMap);
  _fiberMap.on('click', e => { if (_fiberDraw) fiberMapClick(e); });
  // Redraw as the user pans/zooms, since we only ever fetch the current viewport.
  _fiberMap.on('moveend zoomend', fiberMapReload);
  fiberLayerControl();
  // Drop the pin before the plant layer loads — with a large import that fetch can take seconds,
  // and someone who searched an address shouldn't stare at Phoenix while it downloads.
  fiberApplyPendingLocate();
  fiberMapFrame();
}
let _fiberLoadSeq = 0;
const fiberMapReload = debounce(() => fiberMapLoad(), 250);

/**
 * Frame the whole plant on first open, then load just that viewport. The extent comes from a
 * cheap aggregate rather than from the geometry itself, so framing costs one small query.
 */
async function fiberMapFrame() {
  if (!_fiberMap) return;
  if (!PENDING_LOCATE && !_mapPin) {
    try {
      const e = await api('/fiber/extent');
      if (!_fiberMap) return;
      if (!e.empty) _fiberMap.fitBounds([[e.bbox[0], e.bbox[1]], [e.bbox[2], e.bbox[3]]], { padding: [30, 30] });
    } catch {}
  }
  fiberMapLoad();
}

async function fiberMapLoad() {
  if (!_fiberMap) return;
  // Ask only for what's on screen, at a detail level matching the zoom. Loading the whole plant
  // is ~95 MB once a state-sized import lands, which locks the browser up for the better part of
  // a minute.
  const b = _fiberMap.getBounds();
  const q = `?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}&zoom=${_fiberMap.getZoom()}&layers=${encodeURIComponent([...fiberLayersOn()].join(','))}`;
  const seq = ++_fiberLoadSeq;
  let gj;
  try { gj = await api('/fiber/geojson' + q); } catch { return; }
  if (seq !== _fiberLoadSeq || !_fiberMap) return;   // panned again while this was in flight
  const note = $('#fibertrunc');
  if (note) note.innerHTML = gj.truncated
    ? `<span class="muted small"><i class="ti ti-alert-triangle"></i> Showing part of the plant in this view — zoom in to see all of it.</span>` : '';
  if (window._fiberLayer) _fiberMap.removeLayer(window._fiberLayer);
  window._fiberLayer = L.geoJSON(gj, {
    // Colour says status; line style says placement — solid underground, dotted aerial, thin when unknown.
    style: f => {
      const p = f.properties, pg = p.placement_group;
      return { color: ROUTE_STATUS_COL[p.status] || '#378ADD', weight: pg === 'unknown' ? 3 : 4, opacity: .9, lineCap: 'round',
        dashArray: p.status === 'planned' ? '6,6' : pg === 'aerial' ? '1,7' : null };
    },
    pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 6, color: '#fff', weight: 2, fillColor: '#378ADD', fillOpacity: 1 }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      if (p.kind === 'route') {
        layer.bindPopup(`<b>${esc(p.name)}</b><br>${p.network === 'zayo' ? 'Zayo · ' : ''}${esc((p.status || '').replace('_', ' '))}${p.placement ? ' · ' + esc(p.placement) : ''}<br>${(p.length_m / 1000).toFixed(2)} km · ${p.cables} cable(s), ${p.strand_total} strands<br><a href="#/fiber/route/${p.id}">Open route</a>`);
      } else {
        layer.bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.structure_kind)}<br><a href="#/fiber/structure/${p.id}">Open structure</a>`);
      }
    }
  }).addTo(_fiberMap);
  fiberApplyPendingLocate();
}

// ---- map layers: Zayo › Underground / Aerial / Placement unknown / Structures, and our own plant ----
// Which sub-layers are on, remembered per browser. Stored as the list switched OFF, so a layer added
// in a later release starts visible rather than silently hidden.
const FIBER_LAYERS_KEY = 'fiberLayersOff';
let _fiberLayerTree = null;
function fiberLayersOff() { try { return new Set(JSON.parse(localStorage.getItem(FIBER_LAYERS_KEY) || '[]')); } catch { return new Set(); } }
function fiberLayersOn() {
  const off = fiberLayersOff();
  const all = _fiberLayerTree ? _fiberLayerTree.flatMap(g => g.children.map(c => c.key))
    : ['zayo.underground', 'zayo.aerial', 'zayo.unknown', 'zayo.structures', 'own.routes', 'own.structures'];
  return new Set(all.filter(k => !off.has(k)));
}
function fiberSetLayers(keys, on) {
  const off = fiberLayersOff();
  for (const k of keys) on ? off.delete(k) : off.add(k);
  try { localStorage.setItem(FIBER_LAYERS_KEY, JSON.stringify([...off])); } catch {}
  fiberLayerPanelSync();
  fiberMapLoad();
}
async function fiberLayerControl() {
  if (!_fiberMap) return;
  const ctl = L.control({ position: 'topright' });
  ctl.onAdd = () => {
    const d = L.DomUtil.create('div', 'fiber-layers');
    d.id = 'fiberLayers';
    d.innerHTML = '<div class="fl-hd"><i class="ti ti-stack-2"></i> Layers</div><div class="small sec-muted">Loading…</div>';
    L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d);
    return d;
  };
  ctl.addTo(_fiberMap);
  try { _fiberLayerTree = (await api('/fiber/layers')).tree; } catch { return; }
  const box = $('#fiberLayers'); if (!box) return;
  const on = fiberLayersOn();
  // Groups with nothing in them (no plant of our own yet, say) are left out rather than shown empty.
  box.innerHTML = '<div class="fl-hd"><i class="ti ti-stack-2"></i> Layers</div>' + _fiberLayerTree.filter(g => g.count > 0).map(g => `
    <label class="fl-group"><input type="checkbox" data-group="${g.key}" onchange="fiberSetLayers(${esc(JSON.stringify(g.children.map(c => c.key)))}, this.checked)"> <b>${esc(g.label)}</b> <span class="sec-muted">${g.count.toLocaleString()}</span></label>
    ${g.children.map(c => `<label class="fl-sub"><input type="checkbox" data-layer="${c.key}" ${on.has(c.key) ? 'checked' : ''} onchange="fiberSetLayers(['${c.key}'], this.checked)">
      ${fiberLayerSwatch(c.key)} ${esc(c.label)} <span class="sec-muted">${c.count.toLocaleString()}</span></label>`).join('')}`).join('');
  fiberLayerPanelSync();
}
/** A small sample of how each layer is drawn, beside its checkbox. */
function fiberLayerSwatch(key) {
  if (key.endsWith('structures')) return '<span class="fl-sw" style="width:9px;height:9px;border-radius:50%;background:#378ADD;border:1.5px solid #fff;box-shadow:0 0 0 1px #888"></span>';
  const dash = key.endsWith('aerial') ? 'stroke-dasharray="1 5"' : '';
  const w = key.endsWith('unknown') ? 2 : 3;
  return `<svg class="fl-sw" width="22" height="8"><line x1="2" y1="4" x2="20" y2="4" stroke="var(--text2)" stroke-width="${w}" stroke-linecap="round" ${dash}/></svg>`;
}
/** Parent boxes reflect their children: ticked, unticked, or the in-between state. */
function fiberLayerPanelSync() {
  const box = $('#fiberLayers'); if (!box || !_fiberLayerTree) return;
  const on = fiberLayersOn();
  for (const g of _fiberLayerTree) {
    const el = box.querySelector(`[data-group="${g.key}"]`); if (!el) continue;
    const n = g.children.filter(c => on.has(c.key)).length;
    el.checked = n === g.children.length; el.indeterminate = n > 0 && n < g.children.length;
    for (const c of g.children) { const cb = box.querySelector(`[data-layer="${c.key}"]`); if (cb) cb.checked = on.has(c.key); }
  }
}

// ---- map search / locate ----
let _mapPin = null, _mapRing = null, _mapLocSeq = 0;
// Target handed over by the header search, consumed once the fiber map exists.
let PENDING_LOCATE = null;

/** Consume a target handed over by the header search once the map exists. */
function fiberApplyPendingLocate() {
  if (!PENDING_LOCATE || !_fiberMap) return;
  const p = PENDING_LOCATE; PENDING_LOCATE = null;
  const box = $('#mapq');
  if (p.q != null) { if (box) box.value = p.q; mapLocate(); }
  else { if (box) box.value = p.lat.toFixed(6) + ', ' + p.lng.toFixed(6); mapLocate(); }
}

function mapRadius() { const s = $('#mapradius'); return s ? +s.value : 500; }

async function mapLocate(quiet) {
  const box = $('#mapq'); if (!box) return;
  const q = box.value.trim();
  // Radius changed but nothing searched yet — nothing to redo.
  if (!q) { if (!quiet) toast('Type an asset name, an address, or coordinates'); return; }
  const out = $('#mapfound');
  const seq = ++_mapLocSeq;
  out.innerHTML = '<div class="box"><div class="loading">Locating…</div></div>';
  let r;
  try { r = await api('/locate?radius=' + mapRadius() + '&q=' + encodeURIComponent(q)); }
  catch (e) { if (seq === _mapLocSeq) out.innerHTML = `<div class="box" style="color:var(--danger)">${esc(e.message)}</div>`; return; }
  if (seq !== _mapLocSeq) return;

  if (r.kind === 'none') {
    // Fall back to asset search so "no address match" isn't the end of the road.
    let s = null; try { s = await api('/search?q=' + encodeURIComponent(q)); } catch {}
    const first = s && s.groups && s.groups[0] && s.groups[0].items[0];
    if (first) {
      out.innerHTML = `<div class="box">No place matched “${esc(q)}”. Closest asset match:
        <a href="${esc(first.href)}">${esc(first.title)}</a> <span class="muted small">(${esc(s.groups[0].label)})</span></div>`;
      if (first.lat != null) mapDropPin(first.lat, first.lng, first.title, null);
      else if (first.bbox) { _fiberMap.fitBounds([[first.bbox[0], first.bbox[1]], [first.bbox[2], first.bbox[3]]], { padding: [40, 40] }); }
    } else {
      out.innerHTML = `<div class="box">Nothing found for “${esc(q)}”.</div>`;
    }
    return;
  }
  mapDropPin(r.lat, r.lng, r.label, r);
}

function mapDropPin(lat, lng, label, r) {
  mapClearPin(true);
  _mapPin = L.marker([lat, lng], { title: label }).addTo(_fiberMap)
    .bindPopup(`<b>${esc(label)}</b><br><span class="mono">${lat.toFixed(6)}, ${lng.toFixed(6)}</span>`);
  if (r) _mapRing = L.circle([lat, lng], { radius: r.nearby ? mapRadius() : 0, color: '#378ADD', weight: 1, fillOpacity: .06 }).addTo(_fiberMap);
  _fiberMap.setView([lat, lng], Math.max(_fiberMap.getZoom(), 16));
  _mapPin.openPopup();
  const btn = $('#mapClearBtn'); if (btn) btn.style.display = '';
  if (r) renderNearby(r);
}

function mapClearPin(keepPanel) {
  if (_mapPin) { _fiberMap.removeLayer(_mapPin); _mapPin = null; }
  if (_mapRing) { _fiberMap.removeLayer(_mapRing); _mapRing = null; }
  if (!keepPanel) {
    const o = $('#mapfound'); if (o) o.innerHTML = '';
    const b = $('#mapClearBtn'); if (b) b.style.display = 'none';
    const q = $('#mapq'); if (q) q.value = '';
  }
}

function renderNearby(r) {
  const items = r.nearby || [], counts = r.nearby_counts || {};
  const alt = (r.alternatives || []).length
    ? `<div class="small sec-muted" style="margin-top:6px">Did you mean:
        ${r.alternatives.map(a => `<a href="#" onclick="mapPickAlt(${a.lat},${a.lng},this.textContent);return false">${esc(a.label)}</a>`).join(' · ')}</div>`
    : '';
  const shown = Object.entries(counts).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(' · ');
  const rows = items.length
    ? items.map(i => `<div class="nearby-row">
        <span class="d">${fmtDist(i.distance_m)}</span>
        <i class="ti ${typeIcon(i.type)}" title="${esc(i.type)}"></i>
        <span class="n"><a href="${esc(i.href)}">${esc(i.title)}</a>
          ${i.colocated ? `<span class="muted small"> +${i.colocated - 1} more here</span>` : ''}
          ${i.subtitle ? `<span class="muted small"> · ${esc(i.subtitle)}</span>` : ''}</span>
      </div>`).join('')
    : `<div class="small sec-muted" style="padding:8px 0">No plant within ${fmtDist(mapRadius())}. Try a wider radius.</div>`;
  $('#mapfound').innerHTML = `<div class="box">
    <div class="nearby-hd">
      <b>${esc(r.label)}</b>
      <span class="mono small sec-muted">${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}</span>
      <a class="small" href="https://maps.google.com/?q=${r.lat},${r.lng}" target="_blank">Open in Google Maps <i class="ti ti-external-link" style="font-size:11px"></i></a>
      ${shown ? `<span class="small sec-muted" style="margin-left:auto">Nearby: ${esc(shown)}</span>` : ''}
    </div>${alt}
    <div class="nearby-list">${rows}</div>
  </div>`;
}

async function mapPickAlt(lat, lng, label) {
  const r = await api(`/nearby?lat=${lat}&lng=${lng}&radius=${mapRadius()}`);
  mapDropPin(lat, lng, label, { lat, lng, label, nearby: r.items, nearby_counts: r.counts, nearby_total: r.total });
}
function fiberDrawRoute() {
  _fiberDraw = { mode: 'route', pts: [], line: null };
  $('#drawHint').textContent = 'Click along the path on the map. Double-click or Finish when done.';
  $('#drawCancel').style.display = ''; $('#drawFinish').style.display = '';
}
function fiberDrawStructure() {
  _fiberDraw = { mode: 'structure' };
  $('#drawHint').textContent = 'Click the map where the structure sits.';
  $('#drawCancel').style.display = ''; $('#drawFinish').style.display = 'none';
}
function fiberCancelDraw() {
  if (_fiberDraw && _fiberDraw.line) _fiberMap.removeLayer(_fiberDraw.line);
  _fiberDraw = null; $('#drawHint').textContent = '';
  $('#drawCancel').style.display = 'none'; $('#drawFinish').style.display = 'none';
}
function fiberMapClick(e) {
  if (_fiberDraw.mode === 'structure') { const { lat, lng } = e.latlng; fiberCancelDraw(); formStructure({ lat, lng }); return; }
  _fiberDraw.pts.push([e.latlng.lat, e.latlng.lng]);
  if (_fiberDraw.line) _fiberMap.removeLayer(_fiberDraw.line);
  _fiberDraw.line = L.polyline(_fiberDraw.pts, { color: '#378ADD', weight: 4, dashArray: '5,5' }).addTo(_fiberMap);
  $('#drawHint').textContent = `${_fiberDraw.pts.length} point(s) — click Finish route when the path is complete.`;
}
function fiberFinishRoute() {
  if (!_fiberDraw || _fiberDraw.pts.length < 2) { toast('Click at least two points on the map'); return; }
  const coords = _fiberDraw.pts.map(([lat, lng]) => [lng, lat]); // GeoJSON is lng,lat
  fiberCancelDraw();
  formFiberRoute({ coordinates: coords });
}
function formFiberRoute(q) {
  view().insertAdjacentHTML('afterbegin', `<div class="card" style="padding:16px;margin-bottom:12px;border:2px solid var(--info)" id="rf">
    <h2 style="margin-bottom:10px">New fiber route · ${q.coordinates.length} points</h2>
    ${field('Route name', 'name', '', { ph: 'e.g. Main St — POP-A to Cabinet 3' })}
    <div class="grid2">${field('Status', 'status', 'as_built', { type: 'select', options: FIBER_ROUTE_STATUS.map(s => ({ v: s, l: s.replace('_', ' ') })) })}
    ${field('Placement', 'placement', '', { type: 'select', options: [{ v: '', l: '—' }, 'aerial', 'buried', 'conduit', 'underground', 'other'] })}</div>
    <div class="grid2">${field('Owner', 'owner', '', { ph: 'optional' })}${field('Notes', 'notes', '', { ph: 'optional' })}</div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" onclick="renderFiber()">Cancel</button>
    <button class="btn primary" onclick="saveFiberRoute()"><i class="ti ti-check"></i> Save route</button></div></div>`);
  window._pendingRoute = q.coordinates;
  $('#rf').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function saveFiberRoute() {
  const d = collect('#rf'); if (!d.name) { toast('Enter a route name'); return; }
  d.geometry = { type: 'LineString', coordinates: window._pendingRoute };
  try { await api('/fiber/routes', { method: 'POST', body: JSON.stringify(d) }); toast('Route saved'); renderFiber(); }
  catch (e) { toast(e.message); }
}
function formStructure(q) {
  view().insertAdjacentHTML('afterbegin', `<div class="card" style="padding:16px;margin-bottom:12px;border:2px solid var(--info)" id="sf">
    <h2 style="margin-bottom:10px">New structure</h2>
    <div class="grid2">${field('Name / ID', 'name', '', { ph: 'e.g. HH-104' })}
    ${field('Type', 'kind', 'handhole', { type: 'select', options: STRUCTURE_KINDS.map(k => ({ v: k, l: k.replace('_', ' ') })) })}</div>
    <div class="grid2">${field('Latitude', 'lat', q.lat.toFixed(6), { mono: true })}${field('Longitude', 'lng', q.lng.toFixed(6), { mono: true })}</div>
    ${field('Notes', 'notes', '', { ph: 'optional' })}
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" onclick="renderFiber()">Cancel</button>
    <button class="btn primary" onclick="saveStructure()"><i class="ti ti-check"></i> Save structure</button></div></div>`);
  $('#sf').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function saveStructure() {
  const d = collect('#sf'); if (!d.name) { toast('Enter a name'); return; }
  try { await api('/fiber/structures', { method: 'POST', body: JSON.stringify(d) }); toast('Structure saved'); renderFiber(); }
  catch (e) { toast(e.message); }
}
async function delStructure(id) {
  if (!confirm('Delete this structure?')) return;
  try { await api('/fiber/structures/' + id, { method: 'DELETE' }); toast('Deleted'); renderFiber(); } catch (e) { toast(e.message); }
}
async function loadCables() {
  const box = $('#cablelist'); if (!box) return;
  const rows = await api('/fiber/cables');
  box.innerHTML = rows.map(c => {
    const pct = c.strand_count ? Math.round((c.strands_used / c.strand_count) * 100) : 0;
    return `<div class="row rowlink" onclick="location.hash='#/fiber/cable/${c.id}'">
      <i class="ti ti-line sec-muted"></i>
      <div style="flex:1;min-width:0"><div><b>${esc(c.name)}</b> · ${c.strand_count}ct${c.route_name ? ' · ' + esc(c.route_name) : ''}</div>
        <div class="small sec-muted">${c.a_structure_name ? esc(c.a_structure_name) : '—'} → ${c.z_structure_name ? esc(c.z_structure_name) : '—'} · ${c.strands_used} used / ${c.strands_free} free</div></div>
      <div style="width:90px"><div style="height:6px;background:var(--surface2);border-radius:3px;overflow:hidden"><div style="width:${pct}%;height:100%;background:var(--success,#1D9E75)"></div></div>
        <div class="small sec-muted" style="text-align:right">${pct}%</div></div>
      ${statusPill(c.status === 'as_built' ? 'Up' : 'Standby')}<i class="ti ti-chevron-right muted"></i></div>`;
  }).join('') || '<div class="row muted">No cables yet — draw a route, then add a cable to it.</div>';
}
async function formCable() {
  const [routes, structures] = await Promise.all([api('/fiber/routes'), api('/fiber/structures')]);
  const rOpts = [{ v: '', l: '— none —' }].concat(routes.map(r => ({ v: r.id, l: r.name })));
  const sOpts = [{ v: '', l: '— none —' }].concat(structures.map(s => ({ v: s.id, l: s.name + ' (' + s.kind + ')' })));
  view().insertAdjacentHTML('afterbegin', `<div class="card" style="padding:16px;margin-bottom:12px;border:2px solid var(--info)" id="cf2">
    <h2 style="margin-bottom:10px">New cable</h2>
    <div class="grid2">${field('Cable name', 'name', '', { ph: 'e.g. BB-144-01' })}
    ${field('Strand count', 'strand_count', '144', { type: 'select', options: ['12', '24', '48', '72', '96', '144', '288', '432', '864'] })}</div>
    <div class="grid2">${field('Route', 'route_id', '', { type: 'select', options: rOpts })}${field('Cable type', 'cable_type', '', { ph: 'e.g. loose tube, ADSS' })}</div>
    <div class="grid2">${field('A-end structure', 'a_structure_id', '', { type: 'select', options: sOpts })}${field('Z-end structure', 'z_structure_id', '', { type: 'select', options: sOpts })}</div>
    <div class="grid2">${field('Status', 'status', 'as_built', { type: 'select', options: FIBER_ROUTE_STATUS.map(s => ({ v: s, l: s.replace('_', ' ') })) })}${field('Notes', 'notes', '')}</div>
    <div class="help">Strands are created automatically with TIA-598-C tube &amp; fibre colours.</div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" onclick="renderFiber()">Cancel</button>
    <button class="btn primary" onclick="saveCable()"><i class="ti ti-check"></i> Create cable</button></div></div>`);
  $('#cf2').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function saveCable() {
  const d = collect('#cf2'); if (!d.name) { toast('Enter a cable name'); return; }
  try { const r = await api('/fiber/cables', { method: 'POST', body: JSON.stringify(d) }); toast(`Cable created with ${r.strand_count} strands`); location.hash = '#/fiber/cable/' + r.id; }
  catch (e) { toast(e.message); }
}
async function renderFiberRoute(id) {
  const r = await api('/fiber/routes/' + id);
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/fiber'"><i class="ti ti-chevron-left"></i> Fiber</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(r.name)}</h1>
      <span class="pill" style="border-color:${ROUTE_STATUS_COL[r.status]};color:${ROUTE_STATUS_COL[r.status]}">${esc(r.status.replace('_', ' '))}</span></div>
      <div class="small sec-muted" style="margin-top:3px">${(r.length_m / 1000).toFixed(2)} km${r.placement ? ' · ' + esc(r.placement) : ''}${r.owner ? ' · ' + esc(r.owner) : ''}</div></div>
      <a class="btn" href="#/fiber/locate?type=route&id=${r.id}"><i class="ti ti-ruler-measure"></i> Locate along</a>
      ${isPriv() ? `<button class="btn" onclick="delFiberRoute(${r.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}</div>
    ${r.notes ? `<div class="card" style="padding:12px 14px" class="small sec-muted">${esc(r.notes)}</div>` : ''}
    ${isPriv() ? `<div class="card"><div class="hd"><h2>Slack allowance</h2></div><div style="padding:12px 14px">
      <div class="help">How much longer the fibre is than this route, from slack loops and coils. An OTDR
        measures fibre, so this is what converts a trace reading into a position on the ground.
        Leave blank to use the ${13}% default.</div>
      <div style="display:flex;gap:8px;align-items:flex-end;max-width:340px;margin-top:8px">
        <div style="flex:1"><label class="fl">Slack %</label>
          <input id="rslack" type="number" step="0.1" min="0" max="99" value="${r.slack_pct == null ? '' : r.slack_pct}" placeholder="13 (default)" /></div>
        <button class="btn sm primary" onclick="saveRouteSlack(${r.id})"><i class="ti ti-check"></i> Save</button>
      </div></div></div>` : ''}
    ${attachPanel('route', r.id, r.attachments, 'Route photos &amp; documents')}
    <div class="card"><div class="hd"><h2>Cables on this route · ${r.cables.length}</h2></div>
      ${r.cables.map(c => `<div class="row rowlink" onclick="location.hash='#/fiber/cable/${c.id}'">
        <i class="ti ti-line sec-muted"></i><div style="flex:1"><div>${esc(c.name)} · ${c.strand_count}ct</div>
        <div class="small sec-muted">${c.strands_used} used / ${c.strands_free} free</div></div>
        <i class="ti ti-chevron-right muted"></i></div>`).join('') || '<div class="row muted">No cables on this route yet</div>'}</div>`;
}
async function saveRouteSlack(id) {
  const v = $('#rslack').value.trim();
  try {
    await api('/fiber/routes/' + id, { method: 'PUT', body: JSON.stringify({ slack_pct: v === '' ? null : Number(v) }) });
    toast(v === '' ? 'Using the default slack' : `Slack set to ${v}%`);
  } catch (e) { toast(e.message); }
}
async function delFiberRoute(id) {
  if (!confirm('Delete this route?')) return;
  try { await api('/fiber/routes/' + id, { method: 'DELETE' }); toast('Route deleted'); location.hash = '#/fiber'; } catch (e) { toast(e.message); }
}
async function renderCable(id) {
  const c = await api('/fiber/cables/' + id);
  window._cable = c;
  const spliceBy = {}; (c.splices || []).forEach(s => { spliceBy[s.a_strand_id] = s; spliceBy[s.z_strand_id] = s; });
  const rows = c.strands.map(s => {
    const sw = TIA_HEX[s.color] || '#888';
    const sp = spliceBy[s.id];
    return `<div class="row" style="padding:5px 8px">
      <span class="mono" style="width:38px;text-align:right;color:var(--muted)">${s.position}</span>
      <span title="${esc(s.color)}" style="width:14px;height:14px;border-radius:3px;background:${sw};border:1px solid rgba(128,128,128,.5);flex:none"></span>
      <span class="small sec-muted" style="width:96px">${esc(s.color)}<span class="muted"> · T${s.tube}</span></span>
      <span style="width:90px;color:${STRAND_STATUS_COL[s.status]};font-size:12px">${esc(s.status)}</span>
      <div style="flex:1;min-width:0;font-size:13px">${s.assigned_type === 'circuit' && s.assigned_id ? `<a class="iplink" href="#/circuit/${s.assigned_id}">${esc(s.label || 'circuit')}</a>` : (s.label ? esc(s.label) : '<span class="muted">—</span>')}${sp ? ` <span class="small sec-muted">· spliced${sp.structure_name ? ' at ' + esc(sp.structure_name) : ''}</span>` : ''}</div>
      <button class="btn sm" onclick="traceStrand(${s.id})">Trace</button>
      ${isPriv() ? `<button class="btn sm" onclick="editStrand(${s.id})"><i class="ti ti-edit"></i> Edit</button>` : ''}</div>`;
  }).join('');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/fiber'"><i class="ti ti-chevron-left"></i> Fiber</div>
    <div class="head"><div class="t"><h1>${esc(c.name)}</h1>
      <div class="small sec-muted" style="margin-top:3px">${c.strand_count}ct${c.route_name ? ' · ' + esc(c.route_name) : ''} · ${c.a_structure_name || '—'} → ${c.z_structure_name || '—'}</div></div>
      <a class="btn" href="#/fiber/locate?type=cable&id=${c.id}"><i class="ti ti-ruler-measure"></i> Locate along</a>
      ${isPriv() ? `<button class="btn" onclick="delCable(${c.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}</div>
    <div class="grid3" style="margin:14px 0">
      <div class="metric"><div class="l">Assigned</div><div class="v" style="color:var(--success,#1D9E75)">${c.strand_counts.assigned || 0}</div></div>
      <div class="metric"><div class="l">Free</div><div class="v">${c.strands_free}</div></div>
      <div class="metric"><div class="l">Abandoned</div><div class="v" style="color:#7b4a26">${c.strand_counts.abandoned || 0}</div></div>
    </div>
    ${isPriv() ? `<div class="box" id="rangeform" style="margin-bottom:10px">
      <b class="small">Assign a range</b>
      <div class="grid3" style="margin-top:6px">${field('From', 'from', '1', { mono: true })}${field('To', 'to', '12', { mono: true })}
      ${field('Status', 'status', 'assigned', { type: 'select', options: STRAND_STATUS })}</div>
      <div class="grid2">${field('Label', 'label', '', { ph: 'e.g. Tower A / Customer X' })}${field('Assigned type', 'assigned_type', '', { type: 'select', options: [{ v: '', l: '—' }, 'circuit', 'customer', 'site', 'pop'] })}</div>
      <div style="display:flex;justify-content:flex-end"><button class="btn sm primary" onclick="assignRange(${c.id})"><i class="ti ti-check"></i> Apply to range</button></div></div>` : ''}
    <div id="traceout"></div>
    ${attachPanel('cable', c.id, c.attachments, 'Cable photos &amp; documents')}
    ${(c.splices || []).length ? `<div class="card"><div class="hd"><h2><i class="ti ti-git-merge"></i> Splices · ${c.splices.length}</h2></div>
      ${c.splices.map(s => `<div class="row" style="display:block;padding:10px 14px">
        <div style="display:flex;align-items:center;gap:8px">
          <i class="ti ti-git-merge sec-muted"></i>
          <div style="flex:1"><div>${esc(s.splice_type)}${s.structure_name ? ' at ' + esc(s.structure_name) : ''}${s.tray ? ' · tray ' + esc(s.tray) : ''}${s.loss_db != null ? ' · ' + s.loss_db + ' dB' : ''}</div>
            <div class="small sec-muted">strand #${s.a_strand_id}${s.z_strand_id ? ' ↔ #' + s.z_strand_id : ' (terminated)'}${(s.attachments || []).length ? ' · ' + s.attachments.length + ' attachment(s)' : ''}</div></div>
          <button class="btn sm" onclick="toggleSpliceAtt(${s.id})">Photos &amp; docs</button>
          ${isPriv() ? `<button class="btn sm" onclick="delSplice(${s.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}</div>
        <div id="spatt-${s.id}" style="display:none;margin-top:10px">${attachPanel('splice', s.id, s.attachments, 'Splice photos &amp; documents')}</div>
      </div>`).join('')}</div>` : ''}
    <div class="card"><div class="hd"><h2>Strands · ${c.strand_count}</h2></div><div style="padding:0 6px 8px">${rows}</div></div>`;
}
function toggleSpliceAtt(id) { const el = $('#spatt-' + id); if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none'; }
async function delSplice(id) {
  if (!confirm('Delete this splice and its attachments?')) return;
  try { await api('/fiber/splices/' + id, { method: 'DELETE' }); toast('Splice deleted'); renderCable(window._cable.id); }
  catch (e) { toast(e.message); }
}
async function renderStructure(id) {
  const s = await api('/fiber/structures/' + id);
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/fiber'"><i class="ti ti-chevron-left"></i> Fiber</div>
    <div class="head"><div class="t"><h1>${esc(s.name)}</h1>
      <div class="small sec-muted" style="margin-top:3px">${esc(s.kind.replace('_', ' '))} · ${esc(s.status.replace('_', ' '))} · <span class="mono">${s.lat}, ${s.lng}</span></div></div>
      ${isPriv() ? `<button class="btn" onclick="delStructure(${s.id})"><i class="ti ti-trash"></i> Delete</button>` : ''}</div>
    ${s.notes ? `<div class="card" style="padding:12px 14px"><div class="small sec-muted">${esc(s.notes)}</div></div>` : ''}
    ${attachPanel('structure', s.id, s.attachments, 'Structure photos &amp; documents')}
    <div class="card"><div class="hd"><h2>Splices here · ${s.splices.length}</h2></div>
      ${s.splices.map(x => `<div class="row" style="display:block;padding:10px 14px">
        <div style="display:flex;align-items:center;gap:8px"><i class="ti ti-git-merge sec-muted"></i>
        <div style="flex:1">${esc(x.splice_type)}${x.tray ? ' · tray ' + esc(x.tray) : ''} <span class="small sec-muted">strand #${x.a_strand_id}${x.z_strand_id ? ' ↔ #' + x.z_strand_id : ''}</span></div>
        <button class="btn sm" onclick="toggleSpliceAtt(${x.id})">Photos &amp; docs</button></div>
        <div id="spatt-${x.id}" style="display:none;margin-top:10px">${attachPanel('splice', x.id, x.attachments, 'Splice photos &amp; documents')}</div>
      </div>`).join('') || '<div class="row muted">No splices recorded here</div>'}</div>`;
}
async function assignRange(cableId) {
  const d = collect('#rangeform');
  try { const r = await api('/fiber/cables/' + cableId + '/strands/assign', { method: 'POST', body: JSON.stringify(d) }); toast(`Updated ${r.updated} strand(s)`); renderCable(cableId); }
  catch (e) { toast(e.message); }
}
function editStrand(id) {
  const s = (window._cable.strands || []).find(x => x.id === id); if (!s) return;
  const body = `<div class="box" id="sedit" style="margin:8px 0">
    <b class="small">Strand ${s.position} · ${esc(s.color)} (tube ${s.tube})</b>
    <div class="grid2" style="margin-top:6px">${field('Status', 'status', s.status, { type: 'select', options: STRAND_STATUS })}${field('Label', 'label', s.label || '')}</div>
    <div class="grid2">${field('Assigned type', 'assigned_type', s.assigned_type || '', { type: 'select', options: [{ v: '', l: '—' }, 'circuit', 'customer', 'site', 'pop'] })}${field('Assigned id', 'assigned_id', s.assigned_id || '', { mono: true })}</div>
    ${field('Notes', 'notes', s.notes || '')}
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn sm" onclick="renderCable(window._cable.id)">Cancel</button>
    <button class="btn sm primary" onclick="saveStrand(${s.id})"><i class="ti ti-check"></i> Save</button></div></div>`;
  $('#traceout').innerHTML = body;
  $('#traceout').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function saveStrand(id) {
  const d = collect('#sedit');
  try { await api('/fiber/strands/' + id, { method: 'PUT', body: JSON.stringify(d) }); toast('Strand saved'); renderCable(window._cable.id); }
  catch (e) { toast(e.message); }
}
async function traceStrand(id) {
  const t = await api('/fiber/strands/' + id + '/trace');
  $('#traceout').innerHTML = `<div class="card" style="padding:14px;margin-bottom:10px;border:2px solid var(--info)">
    <div class="hd" style="padding:0 0 8px"><h2><i class="ti ti-route"></i> Strand trace · ${t.hops.length} hop(s)</h2>
      <button class="btn sm" onclick="$('#traceout').innerHTML=''">Close</button></div>
    ${t.hops.map((h, i) => `<div class="row" style="padding:6px 0">
      <span class="mono muted" style="width:22px">${i + 1}</span>
      <span style="width:14px;height:14px;border-radius:3px;background:${TIA_HEX[h.color] || '#888'};border:1px solid rgba(128,128,128,.5);flex:none"></span>
      <div style="flex:1"><div>${esc(h.cable_name || 'cable')} · strand ${h.position} (${esc(h.color)}, T${h.tube})${h.label ? ' · ' + esc(h.label) : ''}</div>
        ${h.splice ? `<div class="small sec-muted">↓ ${esc(h.splice.type)} splice${h.splice.at ? ' at ' + esc(h.splice.at) : ''}${h.splice.tray ? ' · tray ' + esc(h.splice.tray) : ''}</div>` : '<div class="small sec-muted">end of path</div>'}</div></div>`).join('')}
    ${t.terminated ? '<div class="help">Path ends here — no further splice recorded.</div>' : ''}</div>`;
  $('#traceout').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function delCable(id) {
  if (!confirm('Delete this cable, its strands and their splices?')) return;
  try { await api('/fiber/cables/' + id, { method: 'DELETE' }); toast('Cable deleted'); location.hash = '#/fiber'; } catch (e) { toast(e.message); }
}
async function renderFiberImport() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/fiber'"><i class="ti ti-chevron-left"></i> Fiber</div>
    <h1>Import fiber routes</h1>
    <div class="small sec-muted" style="margin:4px 0 14px">Upload Google Earth <b>KMZ/KML</b>, <b>GeoJSON</b>, <b>GPX</b>, <b>CSV</b> or a <b>Shapefile</b>. Paths become routes; placemarks become structures.</div>
    <div class="card" style="padding:16px" id="fiForm">
      <div class="fld"><label class="fl">File</label><input type="file" id="fiFile" accept=".kml,.kmz,.json,.geojson,.gpx,.csv,.shp,.zip" onchange="fiPicked()"/>
        <div class="help">Google Earth <b>.kmz</b>/<b>.kml</b>, <b>.geojson</b>, GPS <b>.gpx</b>, <b>.csv</b> (lat/lng columns or a WKT LINESTRING), or a <b>Shapefile</b> — zip the .shp + .dbf together, or upload the .shp alone. Lines become routes; points become structures.<br>Shapefiles must be in WGS84 (EPSG:4326); projected coordinate systems are rejected rather than placed wrongly.</div></div>
      <div class="grid2">${field('Import as status', 'status', 'as_built', { type: 'select', options: FIBER_ROUTE_STATUS.map(s => ({ v: s, l: s.replace('_', ' ') })) })}
      ${field('Placemarks become', 'structure_kind', 'handhole', { type: 'select', options: STRUCTURE_KINDS.map(k => ({ v: k, l: k.replace('_', ' ') })) })}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;align-items:center">
        <span class="small sec-muted" id="fiPick" style="flex:1"></span>
        <button class="btn" onclick="runFiberImport(false)"><i class="ti ti-eye"></i> Preview</button>
        <button class="btn primary" id="fiGo" onclick="runFiberImport(true)"><i class="ti ti-upload"></i> Import</button></div>
      <div class="help">Preview is optional — it shows what the file contains without saving anything.</div>
    </div><div id="fiOut"></div>`;
}
function fiPicked() {
  const f = $('#fiFile').files[0];
  $('#fiOut').innerHTML = '';
  $('#fiPick').textContent = f ? `${f.name} · ${f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB'}` : '';
}
async function runFiberImport(commit) {
  const f = $('#fiFile').files[0];
  if (!f) { toast('Choose a file first'); return; }
  const out = $('#fiOut');
  const fail = msg => { out.innerHTML = `<div class="card" style="padding:16px;margin-top:14px;color:var(--danger)"><b>Import failed</b><div style="margin-top:6px">${esc(msg)}</div></div>`; toast(msg); };
  if (f.size > 60 * 1024 * 1024) return fail(`${f.name} is ${(f.size / 1048576).toFixed(1)} MB — over the 60 MB upload limit. Split the export into smaller files.`);
  out.innerHTML = '<div class="card" style="padding:16px"><div class="loading">' + (commit ? 'Importing ' : 'Analysing ') + esc(f.name) + '…</div></div>';
  // NOTE: reading + posting must live inside the try — this used to sit outside, so a failure
  // left the spinner up forever with no error shown.
  try {
    const opts = collect('#fiForm');
    // Send the file as raw bytes rather than base64-inside-JSON: base64 inflates ~33%, which
    // pushed real KMZ exports past the proxy's body limit for no reason.
    const qs = `?commit=${commit ? 1 : 0}&status=${encodeURIComponent(opts.status || '')}&structure_kind=${encodeURIComponent(opts.structure_kind || '')}`;
    const resp = await fetch('/api/fiber/import' + qs, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    const text = await resp.text();
    let r; try { r = JSON.parse(text); } catch { throw new Error(resp.status === 413 ? 'The server rejected the upload as too large — raise client_max_body_size in nginx.' : `Server returned ${resp.status}`); }
    if (!resp.ok) throw new Error(r.error || `Server returned ${resp.status}`);
    const samp = r.samples ? `<div class="box" style="margin-top:10px"><b class="small">Sample</b>
      ${(r.samples.routes || []).map(x => `<div class="small sec-muted">${esc(x.name)} — ${x.points} points, ${(x.length_m / 1000).toFixed(2)} km</div>`).join('')}
      ${(r.samples.structures || []).map(x => `<div class="small sec-muted">📍 ${esc(x.name)}</div>`).join('')}</div>` : '';
    out.innerHTML = `<div class="card" style="padding:16px;margin-top:14px">
      <h2 style="margin-bottom:10px">${commit ? 'Import complete' : 'Preview — nothing saved yet'}</h2>
      <div class="grid3">
        <div class="metric"><div class="l">Routes ${commit ? 'created' : 'found'}</div><div class="v">${commit ? r.routes_created : r.routes_found}</div></div>
        <div class="metric"><div class="l">Structures ${commit ? 'created' : 'found'}</div><div class="v">${commit ? r.structures_created : r.structures_found}</div></div>
        <div class="metric"><div class="l">Total km</div><div class="v">${(r.total_length_m / 1000).toFixed(2)}</div></div>
        <div class="metric"><div class="l">Skipped</div><div class="v">${r.skipped}</div></div>
      </div>
      <div class="small sec-muted" style="margin-top:8px">Detected format: ${esc(r.format)}. Duplicates (same name) are skipped, so re-importing is safe.</div>
      ${samp}</div>`;
    toast(commit ? `Imported ${r.routes_created} route(s), ${r.structures_created} structure(s)` : 'Preview ready — press Import to save');
  } catch (e) { fail(e.message || String(e)); }
}

// ---------- Circuits (standalone A<->Z inventory) ----------
const CIRCUIT_TYPES = ['Fiber', 'Coax', 'Fixed Wireless', 'Ethernet', 'T1', 'Other'];
const CIRCUIT_STATUSES = ['Up', 'Standby', 'Down', 'Planned', 'Decommissioned'];
const endTypeIcon = t => t === 'carrier' ? 'ti-building-broadcast-tower' : t === 'pop' ? 'ti-server-2' : 'ti-map-pin';
function endpointChip(name, type, href) {
  const inner = `<i class="ti ${endTypeIcon(type)}" style="font-size:12px"></i> ${esc(name || '—')}`;
  return href ? `<a class="iplink" href="${href}">${inner}</a>` : `<span>${inner}</span>`;
}
async function renderCircuits() {
  view().innerHTML = `<div class="head"><div class="t"><h1>Circuits</h1><div class="small sec-muted" style="margin-top:3px">Site-to-site and carrier links across your network</div></div>
    ${isPriv() ? '<a class="btn primary" href="#/circuit/new"><i class="ti ti-plus"></i> Add circuit</a>' : ''}</div>
    <div style="display:flex;gap:8px;margin:14px 0 10px">
      <input id="cq" placeholder="Search label, circuit ID, endpoint, carrier…" style="flex:1" oninput="circSearch()"/>
      <select id="cst" style="width:auto" onchange="loadCirc()"><option value="">All statuses</option>${CIRCUIT_STATUSES.map(s => `<option value="${s}">${s}</option>`).join('')}</select></div>
    <div id="cgis"></div>
    <div class="card" id="clist"><div class="loading">Loading…</div></div>`;
  loadCirc();
  // Circuits imported with the fiber plant (Zayo's, riding strands we can see) are not ours to
  // manage, so they are kept in the GIS. Say so, so nobody thinks they were lost.
  api('/circuits-gis-count').then(r => {
    const el = $('#cgis'); if (!el || !r.count) return;
    el.innerHTML = `<div class="help" style="margin:-4px 0 10px"><i class="ti ti-map-2"></i> Showing circuits that reach one of your sites or POPs. ${r.count.toLocaleString()} fiber circuit${r.count === 1 ? '' : 's'} from the GIS import ${r.count === 1 ? 'is' : 'are'} kept on the <a class="iplink" href="#/fiber">Fiber map</a> — find one with the search bar.</div>`;
  }).catch(() => {});
}
function circSearch() { clearTimeout(window._cqT); window._cqT = setTimeout(loadCirc, 250); }
async function loadCirc() {
  const box = $('#clist'); if (!box) return;
  const q = $('#cq') ? $('#cq').value.trim() : '', st = $('#cst') ? $('#cst').value : '';
  const rows = await api('/circuits?q=' + encodeURIComponent(q) + '&status=' + encodeURIComponent(st));
  box.innerHTML = rows.map(c => `<div class="row rowlink" onclick="location.hash='#/circuit/${c.id}'">
    <i class="ti ti-topology-star-3 sec-muted"></i>
    <div style="flex:1;min-width:0">
      <div>${c.label ? '<b>' + esc(c.label) + '</b> · ' : ''}${esc(c.a_name || '—')} <span class="muted">↔</span> ${esc(c.z_name || '—')}</div>
      <div class="small sec-muted">${c.ctype ? esc(c.ctype) + ' · ' : ''}${c.bandwidth ? esc(c.bandwidth) + ' · ' : ''}${c.provider_name ? esc(c.provider_name) + ' · ' : ''}${c.circuit_id ? 'ID ' + esc(c.circuit_id) : 'no circuit ID'}</div>
    </div>${statusPill(c.status)}<i class="ti ti-chevron-right muted"></i></div>`).join('') || '<div class="row muted">No circuits yet</div>';
}
async function renderCircuit(id) {
  const c = await api('/circuits/' + id);
  // A fiber-plant circuit from the GIS belongs to the Fiber section, whichever link led here.
  if (c.gis_only && !location.hash.startsWith('#/fiber/circuit/')) { location.replace('#/fiber/circuit/' + c.id); return; }
  if (!c.gis_only && location.hash.startsWith('#/fiber/circuit/')) { location.replace('#/circuit/' + c.id); return; }
  setNav(c.gis_only ? 'fiber' : 'circuits');
  const row = (l, v) => v ? `<div class="row"><div style="width:150px;color:var(--muted)">${l}</div><div style="flex:1">${v}</div></div>` : '';
  const back = c.gis_only ? `<div class="crumb" onclick="location.hash='#/fiber'"><i class="ti ti-chevron-left"></i> Fiber map</div>`
    : `<div class="crumb" onclick="location.hash='#/circuits'"><i class="ti ti-chevron-left"></i> Circuits</div>`;
  const actions = !isPriv() ? '' : c.gis_only
    ? `<button class="btn" onclick="assignGisCircuit(${c.id})"><i class="ti ti-link"></i> Assign to a site or POP</button>`
    : `<a class="btn" href="#/circuit/${c.id}/edit"><i class="ti ti-edit"></i> Edit</a><button class="btn" onclick="delCkt(${c.id})"><i class="ti ti-trash"></i> Delete</button>`;
  window._gisCircuit = c;
  view().innerHTML = `${back}
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(c.label || (c.a_name + ' ↔ ' + c.z_name))}</h1>${statusPill(c.status)}</div>
      <div class="small sec-muted" style="margin-top:3px">${endpointChip(c.a_name, c.a_type, c.a_href)} <span class="muted">↔</span> ${endpointChip(c.z_name, c.z_type, c.z_href)}</div></div>
      <a class="btn" href="#/fiber/locate?type=circuit&id=${c.id}"><i class="ti ti-ruler-measure"></i> Locate along</a>
      ${actions}</div>
    ${c.gis_only ? `<div class="help" style="margin-top:10px"><i class="ti ti-map-2"></i> Fiber circuit from the GIS import. It is kept here, with the plant, and not on the Circuits page. Assign one end to a site or POP when it serves one of your customers or POPs, and it becomes a service circuit.</div><div id="gisassign"></div>` : ''}
    <div class="card" style="margin-top:14px">
      ${row('A-end', endpointChip(c.a_name, c.a_type, c.a_href))}
      ${row('Z-end', endpointChip(c.z_name, c.z_type, c.z_href))}
      ${row('Carrier', c.provider_name ? esc(c.provider_name) : '')}
      ${row('Circuit ID', c.circuit_id ? '<span class="mono">' + esc(c.circuit_id) + '</span>' : '')}
      ${row('Type', c.ctype ? esc(c.ctype) : '')}
      ${row('Bandwidth', c.bandwidth ? esc(c.bandwidth) : '')}
      ${row('Monthly cost', c.monthly_cost != null ? '$' + Number(c.monthly_cost).toLocaleString(undefined, { minimumFractionDigits: 2 }) : '')}
      ${row('Install date', c.install_date ? esc(c.install_date) : '')}
      ${row('Notes', c.notes ? `<span style="white-space:pre-wrap">${esc(c.notes)}</span>` : '')}
    </div>
    ${(c.strands || []).length ? `<div class="card"><div class="hd"><h2><i class="ti ti-line"></i> Fibre strands carrying this circuit · ${c.strands.length}</h2></div>
      ${c.strands.map(s => `<div class="row rowlink" onclick="location.hash='#/fiber/cable/${s.cable_id}'">
        <span style="width:14px;height:14px;border-radius:3px;background:${TIA_HEX[s.color] || '#888'};border:1px solid rgba(128,128,128,.5);flex:none"></span>
        <div style="flex:1;min-width:0"><div>${esc(s.cable_name)} · strand ${s.position}</div>
          <div class="small sec-muted">${esc(s.color)} · tube ${s.tube} · ${esc(s.status)}</div></div>
        <i class="ti ti-chevron-right muted"></i></div>`).join('')}</div>` : ''}`;
}
function circRefOptions(type, sel) {
  const o = window._circOpts || { sites: [], pops: [], carriers: [], accounts: [] };
  const list = type === 'site' ? o.sites : type === 'pop' ? o.pops : type === 'account' ? (o.accounts || []) : o.carriers;
  return list.map(x => `<option value="${x.id}" ${String(sel) === String(x.id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
}
function circEndpoint(side, sel) {
  const type = $('#' + side + '_type').value;
  const st = window._circStructs && window._circStructs[side];
  $('#' + side + '_ref').innerHTML = type === 'structure' && st ? `<option value="${st.id}" selected>${esc(st.name || 'structure')}</option>` : circRefOptions(type, sel);
}
async function formCircuit(qy) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  window._circOpts = await api('/circuits-options');
  let c = { a_type: 'site', z_type: 'carrier', status: 'Up' };
  if (qy.id) c = await api('/circuits/' + qy.id);
  // ?pop=<id> (from a POP page / legacy upstream link): pre-set Z-end to that POP, A-end to a carrier account
  else if (qy.pop) { c = { a_type: 'account', z_type: 'pop', z_ref_id: Number(qy.pop), status: 'Up' }; }
  else if (qy.site) { c = { a_type: 'account', z_type: 'site', z_ref_id: Number(qy.site), status: 'Up' }; }
  // An end at a fiber structure (a GIS circuit that was assigned to a site) keeps that structure as
  // an option, so editing the circuit does not silently move its far end.
  window._circStructs = { a: c.a_type === 'structure' ? { id: c.a_ref_id, name: c.a_name } : null, z: c.z_type === 'structure' ? { id: c.z_ref_id, name: c.z_name } : null };
  const typeSel = (side, cur) => `<select id="${side}_type" onchange="circEndpoint('${side}')" style="width:110px">${[['site', 'Site'], ['pop', 'POP'], ['account', 'Account'], ['carrier', 'Carrier']].concat(window._circStructs[side] ? [['structure', 'Fiber structure']] : []).map(t => `<option value="${t[0]}" ${cur === t[0] ? 'selected' : ''}>${t[1]}</option>`).join('')}</select>`;
  view().innerHTML = `<div class="crumb" onclick="location.hash='${qy.id ? '#/circuit/' + qy.id : '#/circuits'}'"><i class="ti ti-chevron-left"></i> Back</div>
    <h1>${qy.id ? 'Edit' : 'Add'} circuit</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="cf">
      ${field('Label (optional)', 'label', c.label || '', { ph: 'e.g. HQ ↔ Warehouse dark fiber' })}
      <div class="grid2">
        <div class="fld"><label class="fl">A-end</label><div style="display:flex;gap:8px">${typeSel('a', c.a_type)}<select id="a_ref" style="flex:1"></select></div></div>
        <div class="fld"><label class="fl">Z-end</label><div style="display:flex;gap:8px">${typeSel('z', c.z_type)}<select id="z_ref" style="flex:1"></select></div></div>
      </div>
      <div class="help">At least one end must be your own site or POP.</div>
      <div class="grid2">${field('Carrier (owner, optional)', 'provider_id', c.provider_id || '', { type: 'select', options: [{ v: '', l: '— none —' }].concat((window._circOpts.carriers || []).map(x => ({ v: x.id, l: x.name }))) })}${field('Circuit ID', 'circuit_id', c.circuit_id || '', { mono: true, ph: 'carrier / internal reference' })}</div>
      <div class="grid2">${field('Type', 'ctype', c.ctype || '', { type: 'select', options: [{ v: '', l: '—' }].concat(CIRCUIT_TYPES.map(t => ({ v: t, l: t }))) })}${field('Bandwidth', 'bandwidth', c.bandwidth || '', { ph: 'e.g. 1 Gbps' })}</div>
      <div class="grid2">${field('Status', 'status', c.status || 'Up', { type: 'select', options: CIRCUIT_STATUSES })}${field('Monthly cost', 'monthly_cost', c.monthly_cost != null ? c.monthly_cost : '', { ph: 'e.g. 450' })}</div>
      <div class="grid2">${field('Install / turn-up date', 'install_date', c.install_date || '', { type: 'date' })}${field('Notes', 'notes', c.notes || '', { ph: 'optional' })}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveCkt(${qy.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  circEndpoint('a', c.a_ref_id); circEndpoint('z', c.z_ref_id);
}
async function saveCkt(id) {
  const d = collect('#cf');
  d.a_type = $('#a_type').value; d.a_ref_id = $('#a_ref').value;
  d.z_type = $('#z_type').value; d.z_ref_id = $('#z_ref').value;
  if (!d.a_ref_id || !d.z_ref_id) { toast('Pick both endpoints'); return; }
  if (!['site', 'pop'].includes(d.a_type) && !['site', 'pop'].includes(d.z_type)) { toast('At least one end must be a site or POP'); return; }
  try {
    if (id) { await api('/circuits/' + id, { method: 'PUT', body: JSON.stringify(d) }); location.hash = '#/circuit/' + id; }
    else { const r = await api('/circuits', { method: 'POST', body: JSON.stringify(d) }); location.hash = '#/circuit/' + r.id; }
    toast('Saved');
  } catch (e) { toast(e.message); }
}
/**
 * Tie a GIS circuit to one of our sites or POPs. The chosen end is replaced; the other keeps its
 * fiber structure, so the circuit still reads as running from our site out into the plant.
 */
async function assignGisCircuit(id) {
  const c = window._gisCircuit; const box = $('#gisassign'); if (!c || !box) return;
  window._circOpts = window._circOpts || await api('/circuits-options');
  box.innerHTML = `<div class="card" style="margin-top:10px;padding:14px" id="gaf">
    <div class="grid2">
      <div class="fld"><label class="fl">Replace which end</label><select id="ga_end">
        <option value="a">A-end · ${esc(c.a_name || '—')}</option><option value="z">Z-end · ${esc(c.z_name || '—')}</option></select></div>
      <div class="fld"><label class="fl">With</label><div style="display:flex;gap:8px">
        <select id="ga_type" style="width:110px" onchange="$('#ga_ref').innerHTML = circRefOptions(this.value)"><option value="site">Site</option><option value="pop">POP</option></select>
        <select id="ga_ref" style="flex:1">${circRefOptions('site')}</select></div></div>
    </div>
    <div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn" onclick="$('#gisassign').innerHTML=''">Cancel</button>
      <button class="btn primary" onclick="saveGisAssign(${id})"><i class="ti ti-check"></i> Assign</button></div></div>`;
}
async function saveGisAssign(id) {
  const c = window._gisCircuit; const end = $('#ga_end').value;
  const d = { label: c.label, a_type: c.a_type, a_ref_id: c.a_ref_id, z_type: c.z_type, z_ref_id: c.z_ref_id,
    provider_id: c.provider_id, circuit_id: c.circuit_id, ctype: c.ctype, bandwidth: c.bandwidth, status: c.status,
    monthly_cost: c.monthly_cost, install_date: c.install_date, notes: c.notes };
  d[end + '_type'] = $('#ga_type').value; d[end + '_ref_id'] = $('#ga_ref').value;
  if (!d[end + '_ref_id']) { toast('Pick a site or POP'); return; }
  try { await api('/circuits/' + id, { method: 'PUT', body: JSON.stringify(d) }); toast('Now a service circuit'); location.hash = '#/circuit/' + id; }
  catch (e) { toast(e.message); }
}
async function delCkt(id) {
  if (!confirm('Delete this circuit?')) return;
  try { await api('/circuits/' + id, { method: 'DELETE' }); toast('Circuit deleted'); location.hash = '#/circuits'; }
  catch (e) { toast(e.message); }
}

// ---------- Patch panel documentation (per site / POP) ----------
const PATCH_STATUS_COL = { free: 'var(--muted)', used: 'var(--success,#1D9E75)', reserved: 'var(--warning)' };
function patchDevName(idOrNull) { const d = (window._patch.devices || []).find(x => x.id === idOrNull); return d ? d.name : ''; }
function patchCircLabel(idOrNull) { const c = (window._patch.circuits || []).find(x => x.id === idOrNull); return c ? c.label : ''; }
async function renderPatch(type, id) {
  const data = await api('/patch/' + type + '/' + id);
  window._patch = { type, id, devices: data.devices, circuits: data.circuits, panels: data.panels };
  const backHash = type === 'pop' ? '#/pop/' + id : '#/site/' + id;
  const panels = data.panels.map(panelCard).join('');
  view().innerHTML = `<div class="crumb" onclick="location.hash='${backHash}'"><i class="ti ti-chevron-left"></i> ${esc(data.parent.name)}</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>Patch panels</h1>${data.enabled ? '<span class="pill s-up">enabled</span>' : '<span class="pill">off</span>'}</div>
      <div class="small sec-muted" style="margin-top:3px">${esc(data.parent.name)} · label each port to a device and/or circuit</div></div>
      ${isPriv() && data.enabled ? `<button class="btn" onclick="patchEnable(false)" title="Turn off patch panel documentation for this site">Disable</button>` : ''}</div>`;
  const v = view();
  if (!isPriv()) { v.insertAdjacentHTML('beforeend', panels || '<div class="card" style="padding:16px" class="muted">No panels documented.</div>'); return; }
  if (!data.enabled && !data.panels.length) {
    v.insertAdjacentHTML('beforeend', `<div class="card" style="padding:18px;text-align:center">
      <div class="sec-muted" style="margin-bottom:12px">Patch panel documentation isn't set up here yet.</div>
      <button class="btn primary" onclick="patchEnable(true)"><i class="ti ti-plus"></i> Enable patch panels</button></div>`);
    return;
  }
  v.insertAdjacentHTML('beforeend', panels);
  v.insertAdjacentHTML('beforeend', `<div class="card" style="padding:16px" id="addpanel">
    <div class="hd" style="padding:0 0 10px"><h2><i class="ti ti-plus"></i> Add a panel</h2></div>
    <div class="grid2">${field('Panel name', 'name', '', { ph: 'e.g. Rack A — Patch 1' })}${field('Location', 'location', '', { ph: 'rack / room (optional)' })}</div>
    <div class="grid2">${field('Number of ports', 'ports', '24', { type: 'select', options: ['12', '24', '48', '96'] })}${field('Notes', 'notes', '', { ph: 'optional' })}</div>
    <div style="display:flex;justify-content:flex-end"><button class="btn primary" onclick="addPanel()"><i class="ti ti-check"></i> Add panel</button></div></div>`);
}
async function patchEnable(on) {
  try { await api('/patch/' + window._patch.type + '/' + window._patch.id + '/enable', { method: 'POST', body: JSON.stringify({ enabled: on }) }); renderPatch(window._patch.type, window._patch.id); }
  catch (e) { toast(e.message); }
}
async function addPanel() {
  const d = collect('#addpanel'); if (!d.name) { toast('Enter a panel name'); return; }
  try { await api('/patch/' + window._patch.type + '/' + window._patch.id + '/panels', { method: 'POST', body: JSON.stringify(d) }); toast('Panel added'); renderPatch(window._patch.type, window._patch.id); }
  catch (e) { toast(e.message); }
}
async function delPanel(pid) {
  if (!confirm('Delete this panel and all its port labels?')) return;
  try { await api('/patch/panels/' + pid, { method: 'DELETE' }); toast('Panel deleted'); renderPatch(window._patch.type, window._patch.id); }
  catch (e) { toast(e.message); }
}
function editPanel(pid) {
  const p = window._patch.panels.find(x => x.id === pid); if (!p) return;
  const box = $('#panelhd-' + pid);
  box.innerHTML = `<div class="box" id="paneledit-${pid}" style="flex:1">
    <div class="grid2">${field('Panel name', 'name', p.name)}${field('Location', 'location', p.location || '')}</div>
    <div class="grid2">${field('Ports', 'ports', String(p.ports), { type: 'select', options: ['12', '24', '48', '96'].includes(String(p.ports)) ? ['12', '24', '48', '96'] : [String(p.ports), '12', '24', '48', '96'] })}${field('Notes', 'notes', p.notes || '')}</div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn sm" onclick="renderPatch(window._patch.type,window._patch.id)">Cancel</button><button class="btn sm primary" onclick="savePanel(${pid})">Save</button></div></div>`;
}
async function savePanel(pid) {
  const d = collect('#paneledit-' + pid);
  try { await api('/patch/panels/' + pid, { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderPatch(window._patch.type, window._patch.id); }
  catch (e) { toast(e.message); }
}
function panelCard(panel) {
  const used = {}; (panel.used_ports || []).forEach(p => used[p.port_no] = p);
  let rows = '';
  for (let n = 1; n <= panel.ports; n++) rows += portRow(panel.id, n, used[n]);
  const usedCount = (panel.used_ports || []).filter(p => p.status !== 'free').length;
  return `<div class="card">
    <div class="hd" id="panelhd-${panel.id}"><h2>${esc(panel.name)} <span class="small sec-muted" style="font-weight:400">· ${panel.ports} ports · ${usedCount} used${panel.location ? ' · ' + esc(panel.location) : ''}</span></h2>
      ${isPriv() ? `<span style="display:flex;gap:6px"><button class="btn sm" onclick="editPanel(${panel.id})" title="Edit panel"><i class="ti ti-edit"></i> Edit</button><button class="btn sm" onclick="delPanel(${panel.id})" title="Delete panel"><i class="ti ti-trash"></i> Delete</button></span>` : ''}</div>
    ${panel.notes ? `<div class="small sec-muted" style="padding:0 14px 8px">${esc(panel.notes)}</div>` : ''}
    <div style="padding:0 6px 8px">${rows}</div></div>`;
}
function portRow(panelId, n, pt) {
  const status = pt ? pt.status : 'free';
  const dev = pt ? (patchDevName(pt.device_id) || pt.device_text || '') : '';
  const circ = pt ? (patchCircLabel(pt.circuit_id) || pt.circuit_text || '') : '';
  const bits = [];
  if (pt && pt.label) bits.push('<b>' + esc(pt.label) + '</b>');
  if (dev) bits.push('<i class="ti ti-device-desktop" style="font-size:12px"></i> ' + esc(dev));
  if (circ) bits.push('<i class="ti ti-route" style="font-size:12px"></i> ' + esc(circ));
  if (pt && pt.far_end) bits.push('<span class="sec-muted">→ ' + esc(pt.far_end) + '</span>');
  const summary = bits.join(' &nbsp;·&nbsp; ') || '<span class="muted">free</span>';
  return `<div class="row" id="port-${panelId}-${n}" style="padding:6px 8px">
    <span class="mono" style="width:30px;text-align:right;color:var(--muted)">${n}</span>
    <span title="${status}" style="width:10px;height:10px;border-radius:50%;background:${PATCH_STATUS_COL[status]};flex:none"></span>
    <div style="flex:1;min-width:0;font-size:13px">${summary}${pt && pt.note ? `<div class="small sec-muted">${esc(pt.note)}</div>` : ''}</div>
    ${isPriv() ? `<button class="btn sm" onclick="editPort(${panelId},${n})"><i class="ti ti-edit"></i> Edit</button>` : ''}</div>`;
}
function editPort(panelId, n) {
  const panel = window._patch.panels.find(p => p.id === panelId); const pt = (panel.used_ports || []).find(x => x.port_no === n) || {};
  const devOpts = [{ v: '', l: '— none —' }].concat((window._patch.devices || []).map(d => ({ v: d.id, l: d.name })));
  const circOpts = [{ v: '', l: '— none —' }].concat((window._patch.circuits || []).map(c => ({ v: c.id, l: c.label })));
  const row = $('#port-' + panelId + '-' + n);
  row.innerHTML = `<div class="box" id="ppedit-${panelId}-${n}" style="flex:1;padding:12px">
    <div style="font-weight:600;margin-bottom:8px">Port ${n}</div>
    <div class="grid2">${field('Label / description', 'label', pt.label || '', { ph: 'e.g. Uplink to core' })}${field('Status', 'status', pt.status || 'free', { type: 'select', options: [{ v: 'free', l: 'Free' }, { v: 'used', l: 'Used' }, { v: 'reserved', l: 'Reserved' }] })}</div>
    <div class="grid2">${field('Device', 'device_id', pt.device_id || '', { type: 'select', options: devOpts })}${field('…or device (free text)', 'device_text', pt.device_text || '', { ph: 'if not in inventory' })}</div>
    <div class="grid2">${field('Circuit', 'circuit_id', pt.circuit_id || '', { type: 'select', options: circOpts })}${field('…or circuit (free text)', 'circuit_text', pt.circuit_text || '', { ph: 'if not in system' })}</div>
    <div class="grid2">${field('Far-end / connected to', 'far_end', pt.far_end || '', { ph: 'room, rack, jack, other panel/port' })}${field('Note', 'note', pt.note || '')}</div>
    <div style="display:flex;gap:8px;justify-content:space-between">
      <button class="btn sm" onclick="savePort(${panelId},${n},true)" title="Clear this port">Clear</button>
      <span style="display:flex;gap:8px"><button class="btn sm" onclick="renderPatch(window._patch.type,window._patch.id)">Cancel</button><button class="btn sm primary" onclick="savePort(${panelId},${n})">Save</button></span></div></div>`;
}
async function savePort(panelId, n, clear) {
  const d = clear ? { status: 'free' } : collect('#ppedit-' + panelId + '-' + n);
  try { await api('/patch/panels/' + panelId + '/ports/' + n, { method: 'PUT', body: JSON.stringify(d) }); toast(clear ? 'Port cleared' : 'Port saved'); renderPatch(window._patch.type, window._patch.id); }
  catch (e) { toast(e.message); }
}

const TICKET_PILL = { open: 's-warn', in_progress: 's-warn', waiting: '', resolved: 's-up', closed: '' };
const TICKET_PRIO_COL = { low: 'var(--muted)', normal: 'var(--text2)', high: 'var(--warning)', urgent: 'var(--danger)' };
const CHAN = { portal: { i: 'ti-browser', l: 'Portal' }, email: { i: 'ti-mail', l: 'Email' }, sms: { i: 'ti-message', l: 'SMS' }, whatsapp: { i: 'ti-brand-whatsapp', l: 'WhatsApp' }, imessage: { i: 'ti-brand-apple', l: 'iMessage' }, facetime: { i: 'ti-video', l: 'FaceTime' }, rcs: { i: 'ti-message-2', l: 'RCS' }, note: { i: 'ti-note', l: 'Note' } };
function chanBadge(ch) { const c = CHAN[ch] || CHAN.portal; return `<span class="pill" style="padding:1px 8px;font-size:11px"><i class="ti ${c.i}"></i> ${c.l}</span>`; }
function ticketPill(s) { return `<span class="pill ${TICKET_PILL[s] || ''}">${esc((s || '').replace('_', ' '))}</span>`; }
async function renderTickets() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const sum = await api('/tickets/summary');
  view().innerHTML = `<div class="head"><div class="t"><h1>Support</h1><div class="small sec-muted" style="margin-top:3px">Customer trouble tickets from the portal</div></div>
    <a class="btn primary" href="#/tickets/new"><i class="ti ti-plus"></i> New ticket</a></div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Open</div><div class="v" style="color:var(--warning)">${sum.open}</div></div>
      <div class="metric"><div class="l">Unassigned</div><div class="v">${sum.unassigned}</div></div>
      <div class="metric"><div class="l">Urgent</div><div class="v" style="color:var(--danger)">${sum.urgent}</div></div>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:10px">
      <input id="tkq" placeholder="Search subject, number, customer…" style="flex:1" oninput="tkSearch()"/>
      <select id="tkst" style="width:auto" onchange="loadTk()">
        <option value="active">Active</option><option value="">All</option><option value="open">Open</option><option value="in_progress">In progress</option><option value="waiting">Waiting</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></div>
    <div class="card" id="tklist"><div class="loading">Loading…</div></div>`;
  loadTk();
}
function tkSearch() { clearTimeout(window._tkT); window._tkT = setTimeout(loadTk, 250); }
async function loadTk() {
  const box = $('#tklist'); if (!box) return;
  const q = $('#tkq') ? $('#tkq').value.trim() : '', st = $('#tkst') ? $('#tkst').value : 'active';
  const rows = await api('/tickets?q=' + encodeURIComponent(q) + '&status=' + st);
  box.innerHTML = rows.map(t => `<div class="row rowlink" onclick="location.hash='#/tickets/${t.id}'">
    <i class="ti ti-lifebuoy" style="color:${TICKET_PRIO_COL[t.priority] || 'var(--muted)'}"></i>
    <div style="flex:1;min-width:0"><div><b>${esc(t.number)}</b> · ${esc(t.subject)}</div>
      <div class="small sec-muted">${esc(t.customer_name || '')} · ${esc(t.updated_at)}${t.assigned_to ? ' · ' + esc(t.assigned_to) : ' · unassigned'}${['urgent', 'high'].includes(t.priority) ? ` · <span style="color:${TICKET_PRIO_COL[t.priority]}">${t.priority}</span>` : ''}</div></div>
    ${ticketPill(t.status)}<i class="ti ti-chevron-right muted"></i></div>`).join('') || '<div class="row muted">No tickets</div>';
}
async function renderTicket(id) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [t, staff, senders] = await Promise.all([api('/tickets/' + id), api('/staff').catch(() => []), api('/mail/senders').catch(() => [])]);
  const msgs = t.messages.map(m => `<div class="card" style="margin-bottom:10px;padding:12px 14px;${m.author_type === 'staff' ? 'border-left:3px solid var(--accent)' : ''}">
    <div class="small sec-muted" style="margin-bottom:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><b>${m.author_type === 'staff' ? 'Staff' : 'Customer'}</b>${m.author ? '· ' + esc(m.author) : ''} · ${esc(m.created_at)} ${chanBadge(m.channel)}<span class="small sec-muted">${m.direction === 'in' ? '↓ in' : '↑ out'}</span>${m.delivery_status === 'failed' ? '<span class="pill s-down" style="padding:1px 8px;font-size:11px">delivery failed</span>' : ''}</div>
    <div style="white-space:pre-wrap">${esc(m.body)}</div></div>`).join('') || '<div class="card muted" style="padding:12px 14px">No messages</div>';
  // default the reply channel to the customer's last-used channel (portal has no external delivery)
  const dflt = t.last_channel || t.channel || 'portal';
  const chOpts = ['portal', 'email', 'sms', 'whatsapp', 'imessage', 'facetime'].map(c => `<option value="${c}" ${c === dflt ? 'selected' : ''}>${CHAN[c].l}</option>`).join('');
  const contact = [t.contact_email, t.contact_phone].filter(Boolean).join(' · ');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/tickets'"><i class="ti ti-chevron-left"></i> Support</div>
    <div class="head"><div class="t"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(t.number)}</h1>${ticketPill(t.status)}${chanBadge(t.channel)}</div>
      <div class="small sec-muted" style="margin-top:3px">${esc(t.subject)} · ${esc(t.customer_name || '')}${t.site_name ? ' · ' + esc(t.site_name) : ''} · opened ${esc(t.created_at)} by ${esc(t.opened_by)}${contact ? ' · ' + esc(contact) : ''}</div></div></div>
    <div class="card" style="padding:14px;margin:14px 0" id="tkctl"><div class="grid3">
      <div class="fld"><label class="fl">Status</label><select name="status">${['open', 'in_progress', 'waiting', 'resolved', 'closed'].map(s => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select></div>
      <div class="fld"><label class="fl">Priority</label><select name="priority">${['low', 'normal', 'high', 'urgent'].map(s => `<option value="${s}" ${t.priority === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="fld"><label class="fl">Assigned to</label><select name="assigned_to"><option value="">Unassigned</option>${staff.map(u => `<option value="${esc(u.email)}" ${t.assigned_to === u.email ? 'selected' : ''}>${esc(u.name || u.email)}</option>`).join('')}</select></div></div>
      <div style="display:flex;justify-content:flex-end"><button class="btn sm" onclick="saveTicketCtl(${t.id})"><i class="ti ti-check"></i> Update</button></div></div>
    ${msgs}
    <div class="box"><textarea id="tkreply" rows="3" placeholder="Reply to the customer…"></textarea>
      <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap"><label class="fl" style="margin:0">Send via</label>
        <select id="tkchan" style="width:auto" onchange="tkChanHint()">${chOpts}</select>
        <span id="tkfromwrap" style="display:none;gap:8px;align-items:center">${fromSelect('tkfrom', senders || [])}</span>
        <span class="small sec-muted" style="flex:1">Portal stays in the customer portal. Email/SMS/WhatsApp use the cloud providers. iMessage and FaceTime run on the Mac signed into 602-456-5656.</span>
        <button class="btn primary" onclick="replyTicket(${t.id})"><i class="ti ti-send"></i> Send reply</button></div></div>`;
  tkChanHint();
}
function tkChanHint() {
  const wrap = $('#tkfromwrap');
  if (wrap) wrap.style.display = $('#tkchan') && $('#tkchan').value === 'email' ? 'inline-flex' : 'none';
}
async function saveTicketCtl(id) { const d = collect('#tkctl'); try { await api('/tickets/' + id, { method: 'PUT', body: JSON.stringify(d) }); toast('Updated'); renderTicket(id); } catch (e) { toast(e.message); } }
async function replyTicket(id) {
  const body = $('#tkreply').value.trim(); if (!body) { toast('Enter a reply'); return; }
  const channel = $('#tkchan') ? $('#tkchan').value : undefined;
  const from = channel === 'email' && $('#tkfrom') ? $('#tkfrom').value : '';
  if (from) window._commFrom = from;
  try { const r = await api('/tickets/' + id + '/reply', { method: 'POST', body: JSON.stringify({ body, channel, from }) }); toast(r.delivered === false ? ('Saved, but ' + channel + ' delivery failed: ' + (r.error || '')) : ('Reply sent' + (r.from ? ' as ' + r.from : ''))); renderTicket(id); }
  catch (e) { toast(e.message); }
}
async function formTicket() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const custs = await api('/customers');
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/tickets'"><i class="ti ti-chevron-left"></i> Support</div>
    <h1>New ticket</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="fld"><label class="fl">Customer</label><select name="customer_id">${custs.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
      ${field('Subject', 'subject', '', { ph: 'Brief summary of the issue' })}
      ${field('Priority', 'priority', 'normal', { type: 'select', options: ['low', 'normal', 'high', 'urgent'] })}
      ${field('Message', 'body', '', { type: 'textarea' })}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px"><button class="btn" onclick="history.back()">Cancel</button>
      <button class="btn primary" onclick="saveTicket()"><i class="ti ti-check"></i> Create</button></div></div>`;
}
async function saveTicket() { const d = collect('#f'); if (!d.subject) { toast('Enter a subject'); return; } try { const r = await api('/tickets', { method: 'POST', body: JSON.stringify(d) }); toast('Created ' + r.number); location.hash = '#/tickets/' + r.id; } catch (e) { toast(e.message); } }

// ---------- Billing (standalone; Stripe processes card/ACH) ----------
const fmtMoney = (n) => '$' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const BILL_PILL = { paid: 's-up', partial: 's-warn', sent: 's-warn', draft: '', void: 's-down' };
const isOverdueInv = (i) => (i.status === 'sent' || i.status === 'partial') && i.balance > 0 && i.due_date && i.due_date < new Date().toISOString().slice(0, 10);
function invPill(i) {
  if (isOverdueInv(i)) return '<span class="pill s-down">Overdue</span>';
  const s = i.status || '';
  return `<span class="pill ${BILL_PILL[s] || ''}">${esc(s[0] ? s[0].toUpperCase() + s.slice(1) : '')}</span>`;
}
async function renderBilling() {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const s = await api('/billing/summary');
  window._billTab = window._billTab || 'invoices';
  view().innerHTML = `
    <div class="head"><div class="t"><h1>Billing</h1>
      <div class="small sec-muted" style="margin-top:3px">Invoices live here · Stripe processes cards &amp; ACH${s.stripe ? '' : ' · <a class="iplink" href="#/settings">connect Stripe in Settings</a>'}</div></div>
      <a class="btn primary" href="#/billing/new"><i class="ti ti-plus"></i> New invoice</a></div>
    <div class="grid3" style="margin:16px 0">
      <div class="metric"><div class="l">Outstanding</div><div class="v">${fmtMoney(s.outstanding)}</div></div>
      <div class="metric"><div class="l">Overdue (${s.overdue_count})</div><div class="v" style="color:var(--danger)">${fmtMoney(s.overdue)}</div></div>
      <div class="metric"><div class="l">Collected · 30 days</div><div class="v" style="color:var(--success)">${fmtMoney(s.collected_30d)}</div></div>
    </div>
    <div class="seg" style="margin-bottom:14px">
      ${['invoices', 'quotes', 'payments', 'recurring', 'products'].map(t => `<button class="segbtn${window._billTab === t ? ' on' : ''}" data-bt="${t}" onclick="billTab('${t}')">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
    </div>
    <div id="billbody"><div class="loading">Loading…</div></div>`;
  await billTab(window._billTab);
}
async function billTab(tab) {
  window._billTab = tab;
  document.querySelectorAll('[data-bt]').forEach(b => b.classList.toggle('on', b.dataset.bt === tab));
  const body = $('#billbody'); if (!body) return;
  try {
    if (tab === 'invoices') {
      body.innerHTML = `<div style="display:flex;gap:8px;margin-bottom:10px">
        <input id="billq" placeholder="Search number or customer…" style="flex:1"/>
        <select id="billst" style="width:auto"><option value="">All statuses</option>
          <option value="draft">Draft</option><option value="sent">Sent</option><option value="partial">Partial</option><option value="paid">Paid</option><option value="void">Void</option></select>
        </div><div class="card" id="billinv"></div>`;
      const load = async () => {
        const rows = await api('/billing/invoices?q=' + encodeURIComponent($('#billq').value.trim()) + '&status=' + $('#billst').value);
        $('#billinv').innerHTML = rows.map(i => `<div class="row rowlink" onclick="toggleInvoice(${i.id})">
          <i class="ti ti-file-invoice sec-muted"></i>
          <div style="flex:1;min-width:0"><div><b>${esc(i.number)}</b> · ${esc(i.customer_name || '?')}</div>
            <div class="small sec-muted">${esc(i.date)}${i.due_date ? ' · due ' + esc(i.due_date) : ''}</div></div>
          <div class="stat"><span class="mono">${fmtMoney(i.total)}</span>${i.balance > 0 && i.status !== 'void' ? `<span class="small mono" style="color:var(--warning)">${fmtMoney(i.balance)} due</span>` : ''}</div>
          ${invPill(i)}</div><div id="invdet-${i.id}"></div>`).join('') || '<div class="row muted">No invoices yet — create one with New invoice</div>';
      };
      $('#billq').addEventListener('input', () => { clearTimeout(window._billT); window._billT = setTimeout(load, 250); });
      $('#billst').addEventListener('change', load);
      await load();
    } else if (tab === 'quotes') {
      body.innerHTML = `<div style="display:flex;gap:8px;margin-bottom:10px">
        <input id="qq" placeholder="Search number or customer…" style="flex:1"/>
        <select id="qst" style="width:auto"><option value="">All statuses</option>
          <option value="draft">Draft</option><option value="sent">Sent</option><option value="accepted">Accepted</option><option value="declined">Declined</option><option value="converted">Converted</option><option value="expired">Expired</option></select>
        <a class="btn sm" href="#/billing/quote/new"><i class="ti ti-plus"></i> New quote</a></div><div class="card" id="qlist"></div>`;
      const loadQ = async () => {
        const rows = await api('/billing/quotes?q=' + encodeURIComponent($('#qq').value.trim()) + '&status=' + $('#qst').value);
        $('#qlist').innerHTML = rows.map(qr => `<div class="row rowlink" onclick="toggleQuote(${qr.id})">
          <i class="ti ti-file-text sec-muted"></i>
          <div style="flex:1;min-width:0"><div><b>${esc(qr.number)}</b> · ${esc(qr.customer_name || '?')}</div>
            <div class="small sec-muted">${esc(qr.date)}${qr.expiry_date ? ' · valid until ' + esc(qr.expiry_date) : ''}</div></div>
          <div class="stat"><span class="mono">${fmtMoney(qr.total)}</span></div>${quotePill(qr.status)}</div><div id="qdet-${qr.id}"></div>`).join('') || '<div class="row muted">No quotes yet — create one with New quote</div>';
      };
      $('#qq').addEventListener('input', () => { clearTimeout(window._qT); window._qT = setTimeout(loadQ, 250); });
      $('#qst').addEventListener('change', loadQ);
      await loadQ();
    } else if (tab === 'payments') {
      const rows = await api('/billing/payments');
      const M = { stripe: 'Stripe', stripe_ach: 'Stripe ACH', check: 'Check', cash: 'Cash', other: 'Other' };
      body.innerHTML = `<div class="card">${rows.map(p => `<div class="row">
        <i class="ti ti-credit-card sec-muted"></i>
        <div style="flex:1;min-width:0"><div>${esc(p.customer_name || '?')} · <span class="small mono">${esc(p.invoice_number)}</span></div>
          <div class="small sec-muted">${esc(p.date)} · ${esc(M[p.method] || p.method)}${p.reference ? ' · ' + esc(p.reference) : ''}</div></div>
        <span class="mono" style="color:var(--success)">${fmtMoney(p.amount)}</span></div>`).join('') || '<div class="row muted">No payments recorded yet</div>'}</div>`;
    } else if (tab === 'recurring') {
      const rows = await api('/billing/recurring');
      body.innerHTML = `<div style="display:flex;gap:8px;margin-bottom:10px;justify-content:flex-end">
          <button class="btn sm" onclick="runRecurring()" title="Generate invoices for any schedules that are due today">Run due now</button>
          <a class="btn sm" href="#/billing/recurring/new"><i class="ti ti-plus"></i> New recurring</a></div>
        <div class="card">${rows.map(r => `<div class="row">
        <i class="ti ti-repeat sec-muted"></i>
        <div style="flex:1;min-width:0"><div>${esc(r.customer_name || '?')} · ${fmtMoney(r.amount)}</div>
          <div class="small sec-muted">${esc(r.frequency_label)} · next ${esc(r.next_date)}${r.auto_send ? ' · auto-emails' : ' · creates draft'}</div></div>
        ${r.active ? '<span class="pill s-up">Active</span>' : '<span class="pill">Paused</span>'}
        <a class="btn sm" href="#/billing/recurring/${r.id}/edit" title="Edit this schedule"><i class="ti ti-edit"></i> Edit</a>
        <button class="btn sm" onclick="toggleRecurring(${r.id}, ${r.active ? 0 : 1})" title="${r.active ? 'Stop generating invoices (keeps the schedule)' : 'Resume generating invoices'}">${r.active ? 'Pause' : 'Resume'}</button>
        <button class="btn sm" onclick="delRecurring(${r.id})" title="Delete this schedule (existing invoices stay)"><i class="ti ti-trash"></i> Delete</button></div>`).join('') || '<div class="row muted">No recurring schedules — use New recurring for monthly service billing</div>'}</div>`;
    } else if (tab === 'products') {
      const rows = await api('/billing/products');
      body.innerHTML = `<div style="display:flex;gap:8px;margin-bottom:10px;justify-content:flex-end"><button class="btn sm" onclick="addProduct()"><i class="ti ti-plus"></i> New product</button></div>
        <div class="card">${rows.map(p => `<div class="row">
        <i class="ti ti-package sec-muted"></i>
        <div style="flex:1;min-width:0"><div>${esc(p.name)}${p.taxable === 0 ? ' <span class="tag">no tax</span>' : ''}</div><div class="small sec-muted">${esc(p.description || '')}</div></div>
        <span class="mono">${fmtMoney(p.price)}</span>
        <button class="btn sm" onclick="editProduct(${p.id}, ${esc(JSON.stringify(p.name))}, ${esc(JSON.stringify(p.description || ''))}, ${p.price}, ${p.taxable})" title="Edit this product"><i class="ti ti-edit"></i> Edit</button>
        <button class="btn sm" onclick="delProduct(${p.id})" title="Remove from the catalog (past invoices keep their lines)"><i class="ti ti-trash"></i> Delete</button></div>`).join('') || '<div class="row muted">No products yet — add your service plans (e.g. "Fiber 1G — $99/mo") for quick invoicing</div>'}</div>`;
    }
  } catch (e) { body.innerHTML = `<div class="card" style="padding:16px;color:var(--danger)">${esc(e.message)}</div>`; }
}
async function toggleInvoice(id) {
  const det = $('#invdet-' + id); if (!det) return;
  if (det.innerHTML) { det.innerHTML = ''; return; }
  try {
    const i = await api('/billing/invoices/' + id);
    const items = i.items.map(it => `<div class="kv"><span class="small">${esc(it.description)} <span class="muted">× ${it.quantity}${it.taxable === 0 && i.tax_rate > 0 ? ' · no tax' : ''}</span></span><span class="mono small">${fmtMoney(it.amount)}</span></div>`).join('');
    const pays = i.payments.map(p => `<div class="kv"><span class="small" style="color:var(--success)">Payment · ${esc(p.date)} · ${esc(p.method)}${p.reference ? ' · ' + esc(p.reference) : ''}</span><span class="mono small" style="color:var(--success)">-${fmtMoney(p.amount)}</span></div>`).join('');
    const actions = [];
    if (i.status === 'draft') actions.push(`<a class="btn sm" href="#/billing/invoice/${i.id}/edit"><i class="ti ti-edit"></i> Edit</a>`);
    actions.push(`<a class="btn sm" href="/api/billing/invoices/${i.id}/pdf" target="_blank" rel="noopener"><i class="ti ti-file-type-pdf"></i> PDF</a>`);
    if (!['paid', 'void'].includes(i.status)) actions.push(`<button class="btn sm" onclick="sendInvoice(${i.id})" title="Email it to the customer with the pay link and a PDF (marks it Sent)"><i class="ti ti-send"></i> ${i.status === 'draft' ? 'Send' : 'Resend'}</button>`);
    if (i.balance > 0 && i.status !== 'void') actions.push(`<button class="btn sm" onclick="recordPayment(${i.id}, ${i.balance})" title="Record a check/cash/manual payment"><i class="ti ti-cash"></i> Record payment</button>`);
    if (i.pay_url && i.balance > 0 && i.status !== 'void') actions.push(`<button class="btn sm" onclick="copyText(${esc(JSON.stringify(i.pay_url))})" title="Copy the public payment link (card / ACH via Stripe)"><i class="ti ti-link"></i> Copy pay link</button>`);
    if (!['paid', 'void'].includes(i.status)) actions.push(`<button class="btn sm" onclick="voidInvoice(${i.id})" title="Cancel this invoice (kept for records)">Void</button>`);
    if (['draft', 'void'].includes(i.status)) actions.push(`<button class="btn sm" onclick="delInvoice(${i.id})" title="Delete permanently"><i class="ti ti-trash"></i> Delete</button>`);
    det.innerHTML = `<div style="padding:4px 14px 12px 40px;background:var(--surface2)">
      ${items}${i.tax > 0 ? `<div class="kv"><span class="small">Tax (${i.tax_rate}%)</span><span class="mono small">${fmtMoney(i.tax)}</span></div>` : ''}
      <div class="kv"><span class="small"><b>Total</b></span><span class="mono small"><b>${fmtMoney(i.total)}</b></span></div>
      ${pays}${i.balance > 0 && i.status !== 'void' ? `<div class="kv"><span class="small"><b>Balance due</b></span><span class="mono small" style="color:var(--warning)"><b>${fmtMoney(i.balance)}</b></span></div>` : ''}
      ${i.notes ? `<div class="small sec-muted" style="margin-top:6px">${esc(i.notes)}</div>` : ''}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">${actions.join('')}</div></div>`;
  } catch (e) { toast(e.message); }
}
function copyText(t) { navigator.clipboard.writeText(t).then(() => toast('Copied'), () => prompt('Copy this link:', t)); }
async function sendInvoice(id) {
  try { const r = await api('/billing/invoices/' + id + '/send', { method: 'POST' }); toast(r.emailed ? 'Invoice emailed' : 'Marked sent — no billing email on file, copy the pay link instead'); billTab('invoices'); } catch (e) { toast(e.message); }
}
async function recordPayment(id, balance) {
  const amt = parseFloat(prompt(`Payment amount (balance ${fmtMoney(balance)}):`, balance));
  if (!(amt > 0)) return;
  const method = (prompt('Method — check / cash / other:', 'check') || 'other').toLowerCase();
  const reference = prompt('Reference (check #, memo — optional):') || '';
  try { const r = await api('/billing/invoices/' + id + '/pay', { method: 'POST', body: JSON.stringify({ amount: amt, method: ['check', 'cash'].includes(method) ? method : 'other', reference }) }); toast(r.status === 'paid' ? 'Paid in full' : 'Partial payment recorded'); billTab('invoices'); } catch (e) { toast(e.message); }
}
async function voidInvoice(id) {
  if (!confirm('Void this invoice? It stays on record but is no longer collectible.')) return;
  try { await api('/billing/invoices/' + id + '/void', { method: 'POST' }); toast('Voided'); billTab('invoices'); } catch (e) { toast(e.message); }
}
async function delInvoice(id) {
  if (!confirm('Permanently delete this invoice?')) return;
  try { await api('/billing/invoices/' + id, { method: 'DELETE' }); toast('Deleted'); billTab('invoices'); } catch (e) { toast(e.message); }
}
async function runRecurring() {
  try { const r = await api('/billing/recurring/run', { method: 'POST' }); toast(r.made ? r.made + ' invoice(s) generated' : 'Nothing due'); billTab('recurring'); } catch (e) { toast(e.message); }
}
async function toggleRecurring(id, active) {
  try { await api('/billing/recurring/' + id, { method: 'PUT', body: JSON.stringify({ active: !!active }) }); billTab('recurring'); } catch (e) { toast(e.message); }
}
async function delRecurring(id) {
  if (!confirm('Delete this recurring schedule? Invoices already generated stay.')) return;
  try { await api('/billing/recurring/' + id, { method: 'DELETE' }); toast('Deleted'); billTab('recurring'); } catch (e) { toast(e.message); }
}
async function addProduct() {
  const name = prompt('Product / service name (e.g. "Fiber 1G"):'); if (!name) return;
  const price = parseFloat(prompt('Price:', '0')) || 0;
  const description = prompt('Description (optional):') || '';
  const taxable = confirm('Charge sales tax on this item?\n\nOK = taxable · Cancel = not taxed');
  try { await api('/billing/products', { method: 'POST', body: JSON.stringify({ name, price, description, taxable }) }); toast('Added'); billTab('products'); } catch (e) { toast(e.message); }
}
async function editProduct(id, name, description, price, taxable) {
  const n = prompt('Name:', name); if (!n) return;
  const p = parseFloat(prompt('Price:', price)); const d = prompt('Description:', description) || '';
  const t = confirm('Charge sales tax on this item?\n\nOK = taxable · Cancel = not taxed' + (taxable === 0 ? '\n(currently: not taxed)' : '\n(currently: taxable)'));
  try { await api('/billing/products/' + id, { method: 'PUT', body: JSON.stringify({ name: n, price: isNaN(p) ? price : p, description: d, taxable: t }) }); toast('Saved'); billTab('products'); } catch (e) { toast(e.message); }
}
async function delProduct(id) {
  if (!confirm('Remove this product from the catalog?')) return;
  try { await api('/billing/products/' + id, { method: 'DELETE' }); toast('Removed'); billTab('products'); } catch (e) { toast(e.message); }
}
// ---- invoice / recurring form (shared line-item editor) ----
function renderItemRows() {
  const rows = window._items.map((it, i) => `<div style="display:flex;gap:8px;margin-bottom:6px;align-items:center">
    <input placeholder="Description" value="${esc(it.description)}" oninput="window._items[${i}].description=this.value;itemTotals()" style="flex:3"/>
    <input type="number" min="0" step="any" title="Quantity" value="${it.quantity}" oninput="window._items[${i}].quantity=parseFloat(this.value)||0;itemTotals()" style="flex:1"/>
    <input type="number" min="0" step="any" title="Unit price" value="${it.unit_price}" oninput="window._items[${i}].unit_price=parseFloat(this.value)||0;itemTotals()" style="flex:1;font-family:var(--mono)"/>
    <label class="small sec-muted" style="display:flex;align-items:center;gap:4px;flex:none;cursor:pointer" title="Charge sales tax on this line (uses the invoice tax rate)"><input type="checkbox" ${it.taxable === 0 ? '' : 'checked'} onchange="window._items[${i}].taxable=this.checked?1:0;itemTotals()" style="width:auto"/>Tax</label>
    <button class="btn sm" onclick="window._items.splice(${i},1);renderItemRows()" title="Remove this line">Remove</button></div>`).join('');
  $('#itemrows').innerHTML = rows + `<div style="display:flex;gap:8px;margin-top:4px;align-items:center;flex-wrap:wrap">
    <button class="btn sm" onclick="window._items.push({description:'',quantity:1,unit_price:0,taxable:1});renderItemRows()"><i class="ti ti-plus"></i> Add line</button>
    ${window._products.length ? `<select id="prodpick" style="width:auto" onchange="pickProduct(this)"><option value="">Add from products…</option>${window._products.map(p => `<option value="${p.id}">${esc(p.name)} — ${fmtMoney(p.price)}${p.taxable === 0 ? ' (no tax)' : ''}</option>`).join('')}</select>` : ''}
    <div style="flex:1"></div><div class="small sec-muted" id="itemsub"></div></div>`;
  itemTotals();
}
function itemTotals() {
  const line = it => (it.quantity || 0) * (it.unit_price || 0);
  const sub = window._items.reduce((n, it) => n + line(it), 0);
  const taxable = window._items.filter(it => it.taxable !== 0).reduce((n, it) => n + line(it), 0);
  const el = $('#itemsub');
  if (el) el.innerHTML = `Subtotal <b class="mono">${fmtMoney(sub)}</b>${taxable !== sub ? ` · taxed portion <b class="mono">${fmtMoney(taxable)}</b>` : ''}`;
}
function pickProduct(sel) {
  const p = window._products.find(x => x.id === Number(sel.value)); sel.value = '';
  if (p) { window._items.push({ description: p.name + (p.description ? ' — ' + p.description : ''), quantity: 1, unit_price: p.price, taxable: p.taxable === 0 ? 0 : 1 }); renderItemRows(); }
}
async function formInvoice(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [custs, products] = await Promise.all([api('/customers'), api('/billing/products')]);
  let inv = { customer_id: '', email: '', date: new Date().toISOString().slice(0, 10), due_date: '', tax_rate: 0, notes: '', items: [{ description: '', quantity: 1, unit_price: 0, taxable: 1 }] };
  if (q.id) inv = await api('/billing/invoices/' + q.id);
  window._items = inv.items.map(it => ({ description: it.description, quantity: it.quantity, unit_price: it.unit_price, taxable: it.taxable === 0 ? 0 : 1 }));
  window._products = products;
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/billing'"><i class="ti ti-chevron-left"></i> Billing</div>
    <h1>${q.id ? 'Edit invoice ' + esc(inv.number) : 'New invoice'}</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">
        <div class="fld"><label class="fl">Customer</label><select name="customer_id">${custs.map(c => `<option value="${c.id}" ${c.id == inv.customer_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        ${field('Email invoice to (blank = customer billing email)', 'email', inv.email || '', { mono: true, ph: 'billing@customer.com' })}
      </div>
      <div class="grid2">${field('Invoice date', 'date', inv.date, { type: 'date' })}${field('Due date', 'due_date', inv.due_date || '', { type: 'date' })}</div>
      ${field('Tax rate %', 'tax_rate', inv.tax_rate || 0, { type: 'number' })}
      <div class="fld"><label class="fl">Line items (description · qty · unit price)</label><div id="itemrows"></div></div>
      ${field('Notes (shown on the invoice)', 'notes', inv.notes || '', { type: 'textarea' })}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px">
        <button class="btn" onclick="location.hash='#/billing'">Cancel</button>
        <button class="btn" onclick="saveInvoice(${q.id || 'null'}, false)" title="Save without emailing — you can send it later"><i class="ti ti-device-floppy"></i> Save draft</button>
        <button class="btn primary" onclick="saveInvoice(${q.id || 'null'}, true)" title="Save and email it to the customer with the online pay link"><i class="ti ti-send"></i> Save &amp; send</button></div>
    </div>`;
  renderItemRows();
}
async function saveInvoice(id, send) {
  const d = collect('#f');
  d.items = window._items; d.send = send;
  try {
    if (id) {
      await api('/billing/invoices/' + id, { method: 'PUT', body: JSON.stringify(d) });
      if (send) await api('/billing/invoices/' + id + '/send', { method: 'POST' });
      toast(send ? 'Saved & sent' : 'Saved');
    } else {
      const r = await api('/billing/invoices', { method: 'POST', body: JSON.stringify(d) });
      toast(r.number + (send ? (r.emailed ? ' sent' : ' created — no email on file, copy the pay link') : ' saved as draft'));
    }
    location.hash = '#/billing';
  } catch (e) { toast(e.message); }
}
const QUOTE_PILL = { accepted: 's-up', sent: 's-warn', draft: '', declined: 's-down', converted: 's-up', expired: 's-down' };
function quotePill(s) { return `<span class="pill ${QUOTE_PILL[s] || ''}">${esc(s ? s[0].toUpperCase() + s.slice(1) : '')}</span>`; }
async function toggleQuote(id) {
  const det = $('#qdet-' + id); if (!det) return;
  if (det.innerHTML) { det.innerHTML = ''; return; }
  try {
    const qr = await api('/billing/quotes/' + id);
    const items = qr.items.map(it => `<div class="kv"><span class="small">${esc(it.description)} <span class="muted">× ${it.quantity}${it.taxable === 0 && qr.tax_rate > 0 ? ' · no tax' : ''}</span></span><span class="mono small">${fmtMoney(it.amount)}</span></div>`).join('');
    const actions = [];
    actions.push(`<a class="btn sm" href="/api/billing/quotes/${qr.id}/pdf" target="_blank" rel="noopener"><i class="ti ti-file-type-pdf"></i> PDF</a>`);
    if (!['converted', 'accepted'].includes(qr.status)) actions.push(`<a class="btn sm" href="#/billing/quote/${qr.id}/edit"><i class="ti ti-edit"></i> Edit</a>`);
    if (qr.status !== 'converted') actions.push(`<button class="btn sm" onclick="sendQuote(${qr.id})" title="Email the quote to the customer"><i class="ti ti-send"></i> ${qr.status === 'draft' ? 'Send' : 'Resend'}</button>`);
    if (qr.view_url) actions.push(`<button class="btn sm" onclick="copyText(${esc(JSON.stringify(qr.view_url))})" title="Copy the public quote link"><i class="ti ti-link"></i> Copy link</button>`);
    if (['draft', 'sent'].includes(qr.status)) { actions.push(`<button class="btn sm" style="color:var(--success)" onclick="setQuoteStatus(${qr.id},'accepted')" title="Mark accepted"><i class="ti ti-check"></i> Accept</button>`); actions.push(`<button class="btn sm" style="color:var(--danger)" onclick="setQuoteStatus(${qr.id},'declined')" title="Mark declined"><i class="ti ti-x"></i> Decline</button>`); }
    if (qr.status !== 'converted') actions.push(`<button class="btn sm primary" onclick="convertQuote(${qr.id})" title="Create a draft invoice from this quote"><i class="ti ti-file-invoice"></i> Convert to invoice</button>`);
    actions.push(`<button class="btn sm" onclick="delQuote(${qr.id})" title="Delete this quote"><i class="ti ti-trash"></i> Delete</button>`);
    det.innerHTML = `<div style="padding:4px 14px 12px 40px;background:var(--surface2)">
      ${items}${qr.tax > 0 ? `<div class="kv"><span class="small">Tax (${qr.tax_rate}%)</span><span class="mono small">${fmtMoney(qr.tax)}</span></div>` : ''}
      <div class="kv"><span class="small"><b>Total</b></span><span class="mono small"><b>${fmtMoney(qr.total)}</b></span></div>
      ${qr.notes ? `<div class="small sec-muted" style="margin-top:6px">${esc(qr.notes)}</div>` : ''}
      ${qr.converted_invoice_id ? `<div class="small" style="color:var(--success);margin-top:6px">Converted to an invoice</div>` : ''}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">${actions.join('')}</div></div>`;
  } catch (e) { toast(e.message); }
}
async function sendQuote(id) { try { const r = await api('/billing/quotes/' + id + '/send', { method: 'POST' }); toast(r.emailed ? 'Quote emailed' : 'Marked sent — no billing email on file, copy the link'); billTab('quotes'); } catch (e) { toast(e.message); } }
async function setQuoteStatus(id, status) { try { await api('/billing/quotes/' + id + '/status', { method: 'POST', body: JSON.stringify({ status }) }); toast(status); billTab('quotes'); } catch (e) { toast(e.message); } }
async function convertQuote(id) { if (!confirm('Create a draft invoice from this quote?')) return; try { const r = await api('/billing/quotes/' + id + '/convert', { method: 'POST' }); toast('Created invoice ' + r.invoice_number); window._billTab = 'invoices'; billTab('invoices'); } catch (e) { toast(e.message); } }
async function delQuote(id) { if (!confirm('Delete this quote?')) return; try { await api('/billing/quotes/' + id, { method: 'DELETE' }); toast('Deleted'); billTab('quotes'); } catch (e) { toast(e.message); } }
async function formQuote(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [custs, products] = await Promise.all([api('/customers'), api('/billing/products')]);
  let qr = { customer_id: '', email: '', date: new Date().toISOString().slice(0, 10), expiry_date: '', tax_rate: 0, notes: '', items: [{ description: '', quantity: 1, unit_price: 0, taxable: 1 }] };
  if (q.id) qr = await api('/billing/quotes/' + q.id);
  window._items = qr.items.map(it => ({ description: it.description, quantity: it.quantity, unit_price: it.unit_price, taxable: it.taxable === 0 ? 0 : 1 }));
  window._products = products;
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/billing'"><i class="ti ti-chevron-left"></i> Billing</div>
    <h1>${q.id ? 'Edit quote ' + esc(qr.number) : 'New quote'}</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">
        <div class="fld"><label class="fl">Customer</label><select name="customer_id">${custs.map(c => `<option value="${c.id}" ${c.id == qr.customer_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        ${field('Email quote to (blank = customer billing email)', 'email', qr.email || '', { mono: true, ph: 'billing@customer.com' })}
      </div>
      <div class="grid2">${field('Quote date', 'date', qr.date, { type: 'date' })}${field('Valid until', 'expiry_date', qr.expiry_date || '', { type: 'date' })}</div>
      ${field('Tax rate %', 'tax_rate', qr.tax_rate || 0, { type: 'number' })}
      <div class="fld"><label class="fl">Line items (description · qty · unit price)</label><div id="itemrows"></div></div>
      ${field('Notes (shown on the quote)', 'notes', qr.notes || '', { type: 'textarea' })}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px">
        <button class="btn" onclick="location.hash='#/billing'">Cancel</button>
        <button class="btn" onclick="saveQuote(${q.id || 'null'}, false)" title="Save without emailing"><i class="ti ti-device-floppy"></i> Save draft</button>
        <button class="btn primary" onclick="saveQuote(${q.id || 'null'}, true)" title="Save and email the quote to the customer"><i class="ti ti-send"></i> Save &amp; send</button></div>
    </div>`;
  renderItemRows();
}
async function saveQuote(id, send) {
  const d = collect('#f');
  d.items = window._items; d.send = send;
  try {
    if (id) {
      await api('/billing/quotes/' + id, { method: 'PUT', body: JSON.stringify(d) });
      if (send) await api('/billing/quotes/' + id + '/send', { method: 'POST' });
      toast(send ? 'Saved & sent' : 'Saved');
    } else {
      const r = await api('/billing/quotes', { method: 'POST', body: JSON.stringify(d) });
      toast(r.number + (send ? (r.emailed ? ' sent' : ' created — no email on file, copy the link') : ' saved as draft'));
    }
    window._billTab = 'quotes'; location.hash = '#/billing';
  } catch (e) { toast(e.message); }
}
async function formRecurring(q) {
  if (!isPriv()) { view().innerHTML = '<div class="card" style="padding:20px">NOC/Admin only.</div>'; return; }
  const [custs, products] = await Promise.all([api('/customers'), api('/billing/products')]);
  let r = { customer_id: '', frequency: 'monthly', next_date: new Date().toISOString().slice(0, 10), tax_rate: 0, auto_send: 1, items: [{ description: '', quantity: 1, unit_price: 0, taxable: 1 }] };
  if (q.id) { const all = await api('/billing/recurring'); r = all.find(x => x.id === Number(q.id)) || r; }
  window._items = r.items.map(it => ({ description: it.description, quantity: it.quantity, unit_price: it.unit_price, taxable: it.taxable === 0 ? 0 : 1 }));
  window._products = products;
  view().innerHTML = `<div class="crumb" onclick="location.hash='#/billing'"><i class="ti ti-chevron-left"></i> Billing</div>
    <h1>${q.id ? 'Edit' : 'New'} recurring invoice</h1>
    <div class="card" style="margin-top:14px;padding:16px" id="f">
      <div class="grid2">
        <div class="fld"><label class="fl">Customer</label><select name="customer_id">${custs.map(c => `<option value="${c.id}" ${c.id == r.customer_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        ${field('Frequency', 'frequency', r.frequency, { type: 'select', options: [{ v: 'weekly', l: 'Weekly' }, { v: 'monthly', l: 'Monthly' }, { v: 'quarterly', l: 'Quarterly' }, { v: 'semiannual', l: 'Every 6 months' }, { v: 'yearly', l: 'Yearly' }] })}
      </div>
      <div class="grid2">${field('Next invoice date', 'next_date', r.next_date, { type: 'date' })}${field('Tax rate %', 'tax_rate', r.tax_rate || 0, { type: 'number' })}</div>
      <label class="row" style="cursor:pointer;padding:6px 0"><input type="checkbox" id="autoSend" ${r.auto_send ? 'checked' : ''} style="width:auto"/>
        <div style="flex:1"><div>Auto-send</div><div class="small sec-muted">Email each invoice (with the pay link) as it's generated. Off = invoices appear as drafts for review.</div></div></label>
      <div class="fld"><label class="fl">Line items</label><div id="itemrows"></div></div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px">
        <button class="btn" onclick="location.hash='#/billing'">Cancel</button>
        <button class="btn primary" onclick="saveRecurring(${q.id || 'null'})"><i class="ti ti-check"></i> Save</button></div>
    </div>`;
  renderItemRows();
}
async function saveRecurring(id) {
  const d = collect('#f');
  d.items = window._items; d.auto_send = $('#autoSend').checked;
  try {
    if (id) await api('/billing/recurring/' + id, { method: 'PUT', body: JSON.stringify(d) });
    else await api('/billing/recurring', { method: 'POST', body: JSON.stringify(d) });
    toast('Saved'); window._billTab = 'recurring'; location.hash = '#/billing';
  } catch (e) { toast(e.message); }
}
// ---- settings card actions ----
async function saveBillingCfg() {
  const d = collect('#billcfg');
  if (!d.stripe_secret) delete d.stripe_secret;
  if (!d.stripe_webhook_secret) delete d.stripe_webhook_secret;
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(d) }); toast('Saved'); renderSettings(); } catch (e) { toast(e.message); }
}
async function testStripe() {
  const out = $('#billout'); out.innerHTML = '<div class="loading">Testing…</div>';
  try { const r = await api('/billing/stripe-test', { method: 'POST' }); out.innerHTML = `<div class="help" style="color:var(--success)">Connected — ${r.livemode ? 'LIVE mode' : 'test mode'} (${esc(r.currency.toUpperCase())})</div>`; }
  catch (e) { out.innerHTML = `<div class="help" style="color:var(--danger)">${esc(e.message)}</div>`; }
}
async function restoreBilling(input) {
  const f = input.files && input.files[0]; if (!f) return;
  input.value = '';
  if (!confirm(`Restore billing from "${f.name}"?\n\nThis REPLACES all invoices, payments, products and recurring schedules with the file's contents.`)) return;
  try {
    const data = JSON.parse(await f.text());
    const r = await api('/billing/restore', { method: 'POST', body: JSON.stringify(data) });
    toast(`Restored: ${r.counts.invoices} invoices, ${r.counts.payments} payments`);
  } catch (e) { toast('Restore failed: ' + (e.message || 'bad file')); }
}

// ---------- Search: global palette + map locate ----------
// One endpoint answers "asset, coordinate or address?", so both entry points share this code.

const TYPE_ICON = {
  circuit: 'ti-topology-star-3', gis_circuit: 'ti-topology-star-3', cable: 'ti-line', route: 'ti-line', structure: 'ti-map-pin',
  site: 'ti-building-store', pop: 'ti-server-2', device: 'ti-router',
  customer: 'ti-users', account: 'ti-building-bank', coords: 'ti-crosshair', address: 'ti-map-search'
};
const typeIcon = t => TYPE_ICON[t] || 'ti-point';

function fmtDist(m) {
  if (!Number.isFinite(m)) return '';
  return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km';
}

// Shared debounce so a fast typist fires one request, not one per keystroke.
function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

let _gsFlat = [], _gsSel = -1, _gsSeq = 0;

function setupSearch() {
  const box = $('#gq'), panel = $('#gres');
  if (!box || box.dataset.wired) return;
  box.dataset.wired = '1';

  const run = debounce(async () => {
    const q = box.value.trim();
    if (q.length < 2) return gsClose();
    const seq = ++_gsSeq;
    try {
      const r = await api('/search?q=' + encodeURIComponent(q));
      if (seq !== _gsSeq) return;          // a newer keystroke already won
      gsRender(r);
    } catch { /* 401 handled by api() */ }
  }, 180);

  box.addEventListener('input', run);
  box.addEventListener('focus', () => { if (box.value.trim().length >= 2 && _gsFlat.length) panel.hidden = false; });
  box.addEventListener('keydown', e => {
    if (e.key === 'Escape') { box.blur(); return gsClose(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (panel.hidden || !_gsFlat.length) return;
      e.preventDefault();
      _gsSel = (_gsSel + (e.key === 'ArrowDown' ? 1 : -1) + _gsFlat.length) % _gsFlat.length;
      gsHighlight();
    } else if (e.key === 'Enter') {
      if (_gsSel >= 0 && _gsFlat[_gsSel]) { e.preventDefault(); gsGo(_gsSel); }
    }
  });
  document.addEventListener('click', e => { if (!$('#gsearch').contains(e.target)) gsClose(); });

  // "/" focuses search the way it does in most tools; Cmd/Ctrl-K too. Never steal the key while
  // the user is typing somewhere else.
  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    if (((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey)) {
      e.preventDefault(); box.focus(); box.select();
    }
  });
}

function gsClose() { const p = $('#gres'); if (p) { p.hidden = true; } _gsFlat = []; _gsSel = -1; const b = $('#gq'); if (b) b.setAttribute('aria-expanded', 'false'); }

function gsRender(r) {
  const panel = $('#gres');
  _gsFlat = []; _gsSel = -1;
  let html = '';

  if (r.coords) {
    _gsFlat.push({ kind: 'coords', lat: r.coords.lat, lng: r.coords.lng });
    html += `<div class="gres-grp">Coordinates</div>
      <button class="gres-item" data-i="0"><i class="ti ti-crosshair"></i><div class="gres-txt">
        <div class="gres-t">${r.coords.lat.toFixed(6)}, ${r.coords.lng.toFixed(6)}</div>
        <div class="gres-s">Show on the fiber map${r.coords.format !== 'decimal' ? ' · read as ' + esc(r.coords.format.toUpperCase()) : ''}</div>
      </div></button>`;
  }
  for (const g of (r.groups || [])) {
    html += `<div class="gres-grp">${esc(g.label)}</div>`;
    for (const it of g.items) {
      const i = _gsFlat.length;
      _gsFlat.push({ kind: 'item', href: it.href });
      html += `<button class="gres-item" data-i="${i}"><i class="ti ${typeIcon(g.type)}"></i><div class="gres-txt">
        <div class="gres-t">${esc(it.title)}</div>
        ${it.subtitle ? `<div class="gres-s">${esc(it.subtitle)}</div>` : ''}
      </div>${it.badge ? `<span class="gres-b">${esc(it.badge)}</span>` : ''}</button>`;
    }
  }
  // Not a coordinate and nothing matched — offer the address geocoder rather than a dead end.
  if (!html) {
    const i = _gsFlat.length;
    _gsFlat.push({ kind: 'address', q: r.q });
    html = `<div class="gres-grp">No assets matched</div>
      <button class="gres-item" data-i="${i}"><i class="ti ti-map-search"></i><div class="gres-txt">
        <div class="gres-t">Look up “${esc(r.q)}” as an address</div>
        <div class="gres-s">Opens the fiber map and shows what plant is nearby</div>
      </div></button>`;
  }
  panel.innerHTML = html;
  panel.hidden = false;
  $('#gq').setAttribute('aria-expanded', 'true');
  panel.querySelectorAll('.gres-item').forEach(el =>
    el.addEventListener('click', () => gsGo(+el.dataset.i)));
}

function gsHighlight() {
  const panel = $('#gres');
  panel.querySelectorAll('.gres-item').forEach((el, i) => el.classList.toggle('sel', i === _gsSel));
  const el = panel.querySelector('.gres-item.sel');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

function gsGo(i) {
  const it = _gsFlat[i]; if (!it) return;
  $('#gq').value = ''; gsClose(); $('#gq').blur();
  if (it.kind === 'item') { location.hash = it.href.replace(/^#/, ''); return; }
  // Geographic results are handed to the fiber map, which owns the pin and the nearby panel.
  PENDING_LOCATE = it.kind === 'coords' ? { lat: it.lat, lng: it.lng } : { q: it.q };
  if (location.hash.replace(/^#/, '') === '/fiber') fiberApplyPendingLocate();
  else location.hash = '/fiber';
}


// ---------- Fibre distance ↔ GPS locator ----------
// "The OTDR says 4.2 km — where do we dig?" and the reverse.
//
// The path can come from the inventory (a circuit picked by CID, nothing to export first) or from
// a KML/KMZ dropped straight in, for plant that isn't in the database yet. Both feed the same
// maths; only where the geometry comes from differs.

let _locMap = null, _locPath = null, _locLayer = null, _locPin = null, _locSubject = null;
let _locFile = null;                 // the uploaded file, when working from one
let _locSource = 'db';               // 'db' | 'file'
let _locFaults = [{ km: '' }];       // fault rows, so several readings are visible at once
const SLACK_PRESETS = [10, 13];

async function renderLocate(q) {
  _locSource = (q && q.file) ? 'file' : 'db';
  _locFile = null; _locFaults = [{ km: '' }];
  view().innerHTML = `<div class="hd"><h1>Locate along a path</h1>
      <a class="btn sm" href="#/fiber"><i class="ti ti-arrow-left"></i> Back to fiber</a></div>
    <p class="help">Turn an OTDR reading into a position on the ground, or click the map to get the
      distance to a point. Fibre is longer than the route it follows, so a slack allowance applies.</p>

    <div class="card"><div class="hd"><h2>Path</h2></div><div style="padding:12px 14px">
      <div class="seg" style="margin-bottom:12px">
        <button class="segbtn" id="srcDb" onclick="locSetSource('db')"><i class="ti ti-database"></i> From inventory</button>
        <button class="segbtn" id="srcFile" onclick="locSetSource('file')"><i class="ti ti-file-upload"></i> Upload KML / KMZ</button>
      </div>

      <div id="locsrcdb">
        <div class="mapsearch">
          <div class="msbox"><i class="ti ti-search"></i>
            <input id="locq" type="search" autocomplete="off" placeholder="Search a circuit ID, cable or route…"
                   oninput="locSearch()" onkeydown="if(event.key==='Enter')locSearch()" /></div>
          <button class="btn sm" onclick="locSearch()"><i class="ti ti-search"></i> Find</button>
        </div>
        <div id="locpick"></div>
      </div>

      <div id="locsrcfile" style="display:none">
        <div id="locdrop" class="box" style="text-align:center;padding:22px;border-style:dashed;cursor:pointer"
             onclick="$('#locfile').click()">
          <i class="ti ti-cloud-upload" style="font-size:26px;color:var(--text3)"></i>
          <div style="margin-top:6px"><b>Drop a KML or KMZ here</b></div>
          <div class="small sec-muted">or click to choose · also reads GeoJSON, GPX, CSV and shapefiles</div>
          <div class="small sec-muted" style="margin-top:6px">Nothing is saved — the file is measured and discarded.</div>
        </div>
        <input id="locfile" type="file" style="display:none"
               accept=".kml,.kmz,.geojson,.json,.gpx,.csv,.shp,.zip" onchange="locFileChosen(this)" />
        <div id="locfileinfo"></div>
      </div>

      <div id="locinfo"></div>
    </div></div>

    <div id="loctools" style="display:none">
      <div class="card"><div class="hd"><h2>Fault locations</h2>
        <button class="btn sm" onclick="locAddFault()"><i class="ti ti-plus"></i> Add fault</button></div>
        <div style="padding:12px 14px">
          <div id="locfaults"></div>
          <div class="grid2" style="margin-top:12px">
            <div><label class="fl">Measure from</label>
              <select id="locfrom" onchange="locForward()">
                <option value="a">A end — start of path</option>
                <option value="z">Z end — end of path</option>
              </select></div>
            <div><label class="fl">Slack allowance</label>
              <select id="locslack" onchange="locSlackChange()">
                <option value="route" selected>Automatic — measured where known</option>
                ${SLACK_PRESETS.map(v => `<option value="${v}">Force ${v}% everywhere</option>`).join('')}
                <option value="custom">Force a custom %…</option>
              </select>
              <input id="locslackc" type="number" step="0.1" min="0" max="99" value="13"
                     style="display:none;margin-top:6px" onchange="locForward()" /></div>
          </div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm primary" onclick="locForward()"><i class="ti ti-crosshair"></i> Calculate</button>
            <button class="btn sm" onclick="locZoomPath()"><i class="ti ti-zoom-scan"></i> Zoom to path</button>
            <button class="btn sm" id="loccopy" style="display:none" onclick="locCopyAll()"><i class="ti ti-copy"></i> Copy all</button>
            <button class="btn sm" id="locsave" style="display:none" onclick="locSaveStructure()"><i class="ti ti-map-pin-plus"></i> Save as structure</button>
            <a class="btn sm" id="lockml" href="#" download><i class="ti ti-download"></i> Export KML</a>
          </div>
        </div></div>

      <div id="locresult"></div>

      <div class="card" style="padding:0;overflow:hidden"><div id="locmap" style="height:460px;width:100%"></div></div>
      <div class="small sec-muted" style="margin:8px 0 14px">Click anywhere on the map to work backwards — position to fibre distance.</div>

      <div class="card"><div class="hd"><h2 id="locptshd">Splices &amp; structures along the path</h2></div>
        <div id="locpoints"></div></div>
    </div>`;
  locSetSource(_locSource);
  locRenderFaults();
  locWireDrop();
  if (q && q.type && q.id) await locLoadPath(q.type, +q.id);
}

function locSetSource(src) {
  _locSource = src;
  $('#srcDb').classList.toggle('on', src === 'db');
  $('#srcFile').classList.toggle('on', src === 'file');
  $('#locsrcdb').style.display = src === 'db' ? '' : 'none';
  $('#locsrcfile').style.display = src === 'file' ? '' : 'none';
}

// ---- fault rows ----
function locRenderFaults() {
  const el = $('#locfaults'); if (!el) return;
  el.innerHTML = _locFaults.map((f, i) => `<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
      <span class="pill" style="background:var(--surface2);min-width:28px;justify-content:center">${i + 1}</span>
      <input type="number" step="0.001" min="0" value="${f.km ?? ''}" placeholder="km of fibre, e.g. 4.200"
             style="flex:1" oninput="locFaultSet(${i},this.value)" onkeydown="if(event.key==='Enter')locForward()" />
      <input type="text" value="${esc(f.label || '')}" placeholder="label (optional)"
             style="flex:1" oninput="locFaultLabel(${i},this.value)" />
      <button class="btn sm" onclick="locRemoveFault(${i})" ${_locFaults.length === 1 ? 'disabled' : ''}>
        <i class="ti ti-trash"></i> Remove</button>
    </div>`).join('') +
    `<div class="small sec-muted">One row per event on the trace. You can also paste several
      numbers into the first box — “1.2, 4.5, 7.8” — and they'll split into rows.</div>`;
}
function locFaultSet(i, v) {
  // Pasting a whole trace into one box should just work.
  if (/[,\s]/.test(v)) {
    const parts = v.split(/[,\s]+/).filter(Boolean);
    if (parts.length > 1) {
      _locFaults.splice(i, 1, ...parts.map(km => ({ km })));
      locRenderFaults();
      return;
    }
  }
  _locFaults[i].km = v;
}
function locFaultLabel(i, v) { _locFaults[i].label = v; }
function locAddFault() { _locFaults.push({ km: '' }); locRenderFaults(); }
function locRemoveFault(i) { if (_locFaults.length > 1) { _locFaults.splice(i, 1); locRenderFaults(); } }
const locFaultKms = () => _locFaults.map(f => String(f.km).trim()).filter(Boolean);

// ---- picking a path from the inventory ----
async function locSearch() {
  const el = $('#locq'); if (!el) return;
  const s = el.value.trim();
  if (s.length < 2) { $('#locpick').innerHTML = ''; return; }
  let r; try { r = await api('/search?q=' + encodeURIComponent(s)); } catch { return; }
  // GIS circuits are what a fault locate most often runs along, so they are offered here too.
  const groups = (r.groups || []).filter(g => ['circuit', 'gis_circuit', 'cable', 'route'].includes(g.type));
  if (!groups.length) { $('#locpick').innerHTML = `<div class="help">No circuits, cables or routes match “${esc(s)}”.</div>`; return; }
  $('#locpick').innerHTML = groups.map(g => `<div style="margin-top:8px">
    <div class="small sec-muted">${esc(g.label)}</div>
    ${g.items.map(i => `<button class="btn sm" style="margin:4px 6px 0 0"
        onclick="locLoadPath('${g.type === 'gis_circuit' ? 'circuit' : g.type}',${i.id})"><i class="ti ${typeIcon(g.type)}"></i> ${esc(i.title)}</button>`).join('')}
  </div>`).join('');
}

async function locLoadPath(type, id) {
  $('#locpick').innerHTML = '';
  $('#locinfo').innerHTML = '<div class="loading">Building path…</div>';
  let p;
  try { p = await api(`/fiber/path?type=${type}&id=${id}`); }
  catch (e) {
    $('#locinfo').innerHTML = `<div class="box" style="color:var(--danger)">${esc(e.message)}</div>`;
    $('#loctools').style.display = 'none';
    return;
  }
  _locPath = p; _locSubject = { type, id }; _locFile = null;
  // Coming back from file mode, the export button was hidden and old results were on screen.
  $('#lockml').style.display = '';
  $('#lockml').href = `/api/fiber/path.kml?type=${type}&id=${id}`;
  $('#locresult').innerHTML = '';
  $('#loccopy').style.display = 'none'; $('#locsave').style.display = 'none';
  window._locAll = null; window._locLast = null;
  locShowPathInfo(p, locSlackNote(p));
}

// ---- picking a path from a file ----
function locWireDrop() {
  const d = $('#locdrop'); if (!d) return;
  ['dragenter', 'dragover'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.style.borderColor = 'var(--info)'; }));
  ['dragleave', 'drop'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.style.borderColor = ''; }));
  d.addEventListener('drop', ev => {
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (f) locUseFile(f);
  });
}
function locFileChosen(input) { const f = input.files && input.files[0]; input.value = ''; if (f) locUseFile(f); }

async function locUseFile(file) {
  _locFile = file; _locSubject = null;
  $('#locfileinfo').innerHTML = `<div class="box"><b>${esc(file.name)}</b>
    <span class="muted small">${(file.size / 1048576).toFixed(2)} MB</span></div>`;
  $('#locresult').innerHTML = '';
  $('#loccopy').style.display = 'none'; $('#locsave').style.display = 'none';
  window._locAll = null; window._locLast = null;
  await locForward(true);   // build the path even before any distances are entered
}

/**
 * Draw whatever path we just resolved, from either source.
 * `note` explains the slack, which differs: the inventory can measure it, a file cannot.
 */
function locShowPathInfo(p, note) {
  $('#loctools').style.display = '';
  const warn = [];
  if (p.gaps && p.gaps.length) {
    const worst = Math.max(...p.gaps.map(g => g.m));
    warn.push(`<div class="box" style="border-color:var(--warning)"><b>${p.gaps.length} gap${p.gaps.length > 1 ? 's' : ''} bridged</b>
      — the segments don't quite meet (largest ${worst} m). Distances cross those gaps in a straight
      line, so they're only as good as the join.</div>`);
  }
  const orphans = p.unused_routes ? p.unused_routes.length : (p.unused_segments || 0);
  if (orphans) warn.push(`<div class="box" style="border-color:var(--warning)"><b>${orphans} segment(s) left out</b>
      — they don't connect to the main run and aren't counted in the distances below.</div>`);

  const name = p.subject ? p.subject.name : (p.source ? p.source.name : 'Path');
  const sub = p.subject ? p.subject.sub : (p.source ? p.source.format.toUpperCase() + ' · ' + p.source.segments_in_file + ' segment(s) in file' : '');
  $('#locinfo').innerHTML = `${warn.join('')}
    <div class="box"><div class="nearby-hd">
      <b>${esc(name)}</b>${sub ? ` <span class="muted small">${esc(sub)}</span>` : ''}
      <span class="small sec-muted">${p.segments.length} segment(s) merged</span>
    </div>
    <div class="grid3" style="margin-top:8px">
      <div class="metric"><div class="l">Ground length</div><div class="v">${(p.total_m / 1000).toFixed(3)} km</div></div>
      <div class="metric"><div class="l">Fibre length</div><div class="v">${p.total_fibre_km != null ? p.total_fibre_km : (p.total_fibre_m / 1000).toFixed(3)} km</div></div>
      <div class="metric"><div class="l">${p.labels ? 'Named points' : 'Structures'}</div><div class="v">${(p.labels || p.points || []).length}</div></div>
    </div>
    <div class="small sec-muted" style="margin-top:8px">${note}</div></div>`;
  locRenderPoints(p);
  locMapInit(p);
}

function locRenderPoints(p) {
  const list = p.labels || p.points || [];
  $('#locptshd').textContent = p.labels ? 'Named points in the file' : 'Splices & structures along the path';
  const el = $('#locpoints'); if (!el) return;
  const s = locSlack();
  const k = s === 'route' ? null : 1 - s / 100;
  if (!list.length) {
    el.innerHTML = `<div class="help" style="padding:12px 14px">${p.labels
      ? 'No named Point placemarks in that file — splice labels would show here.'
      : 'No structures are attached to this path yet.'}</div>`;
    return;
  }
  el.innerHTML = list.map(x => `<div class="row">
      <i class="ti ti-map-pin sec-muted"></i>
      <div style="flex:1;min-width:0">
        <div>${x.href ? `<a href="${esc(x.href)}"><b>${esc(x.name)}</b></a>` : `<b>${esc(x.name)}</b>`}
          ${x.kind ? `<span class="muted small">${esc(String(x.kind).replace('_', ' '))}</span>` : ''}</div>
        <div class="small sec-muted">${(x.along_m / 1000).toFixed(3)} km ground${k ? ' · ' + (x.along_m / 1000 / k).toFixed(3) + ' km fibre' : ''}${x.offset_m > 25 ? ' · ' + x.offset_m + ' m off route' : ''}</div>
      </div>
      ${x.splices ? `<span class="pill" style="background:var(--surface2)">${x.splices} splice${x.splices > 1 ? 's' : ''}</span>` : ''}
    </div>`).join('');
}

/** Where the slack came from — different story for a file than for the inventory. */
function locSlackNote(p) {
  if (p.slack_source === 'chosen')
    return `Uploaded plant carries no measured fibre length, so the ${p.slack_pct}% above is applied throughout.`;
  if (p.slack_forced) return `Slack forced to ${p.default_slack_pct}% on all ${p.segments.length} segment(s).`;
  const c = p.slack_sources || {};
  const bits = [];
  if (c.measured) bits.push(`<b>${c.measured}</b> measured from the imported fibre length`);
  if (c.route) bits.push(`<b>${c.route}</b> set manually on the route`);
  if (c.default) bits.push(`<b>${c.default}</b> using the ${p.default_slack_pct}% default`);
  return 'Slack per segment: ' + (bits.join(' · ') || '—') +
    (c.default ? ' — routes without a measured length fall back to the default.' : '');
}

function locSlack() {
  const sel = $('#locslack'); if (!sel) return 13;
  if (sel.value === 'route') return 'route';
  if (sel.value === 'custom') { const v = Number($('#locslackc').value); return Number.isFinite(v) ? v : 13; }
  return Number(sel.value);
}
function locSlackChange() {
  $('#locslackc').style.display = $('#locslack').value === 'custom' ? '' : 'none';
  locForward(true);
}
// 'route' means send no slack, so each route's own (or measured) value applies. A file has
// nothing measured, so it always needs an explicit figure.
const locSlackParam = () => {
  const s = locSlack();
  if (s === 'route') return _locSource === 'file' ? '&slack=13' : '';
  return '&slack=' + s;
};

// ---- calculate ----
async function locForward(quiet) {
  const kms = locFaultKms();
  if (kms.some(k => !Number.isFinite(Number(k)))) { toast('Fault distances must be numbers'); return; }
  const from = $('#locfrom') ? $('#locfrom').value : 'a';

  if (_locSource === 'file') {
    if (!_locFile) { if (!quiet) toast('Choose a KML or KMZ first'); return; }
    const qs = `?km=${encodeURIComponent(kms.join(','))}&from=${from}${locSlackParam()}&filename=${encodeURIComponent(_locFile.name)}`;
    let r;
    try {
      const resp = await fetch('/api/fiber/locate/file' + qs, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: _locFile
      });
      r = await resp.json();
      if (!resp.ok) throw new Error(r.error || resp.statusText);
    } catch (e) {
      $('#locinfo').innerHTML = `<div class="box" style="color:var(--danger)">${esc(e.message)}</div>`;
      $('#loctools').style.display = 'none'; return;
    }
    _locPath = r;
    $('#lockml').style.display = 'none';    // the file they uploaded already is the KML
    locShowPathInfo(r, locSlackNote(r));
    if (r.count) locShowFaults(r); else $('#locresult').innerHTML = '';
    return;
  }

  if (!_locSubject) { if (!quiet) toast('Pick a circuit, cable or route first'); return; }
  if (!kms.length) { if (!quiet) toast('Enter at least one fault distance'); return; }
  const { type, id } = _locSubject;
  let r;
  try { r = await api(`/fiber/locate?type=${type}&id=${id}&km=${encodeURIComponent(kms.join(','))}&from=${from}${locSlackParam()}`); }
  catch (e) { $('#locresult').innerHTML = `<div class="box" style="color:var(--danger)">${esc(e.message)}</div>`; return; }
  $('#lockml').style.display = '';
  $('#lockml').href = `/api/fiber/path.kml?type=${type}&id=${id}&faults=${encodeURIComponent(kms.join(','))}&from=${from}${locSlackParam()}`;
  locShowFaults(r);
}

/** One card per located fault, ordered along the path with the gap to the one before. */
function locShowFaults(r) {
  const labels = _locFaults.map(f => f.label);
  const ordered = [...r.points].sort((a, b) => a.ground_m - b.ground_m);
  const rows = ordered.map(f => {
    const b = f.between || {};
    const span = [b.before && b.before.name, b.after && b.after.name].filter(Boolean).join(' → ');
    const lab = labels[f.index - 1];
    return `<div class="row">
      <span class="pill" style="background:var(--danger);color:#fff;min-width:28px;justify-content:center">${f.index}</span>
      <div style="flex:1;min-width:0">
        <div><b class="mono">${f.lat}, ${f.lng}</b>
          ${lab ? ` <span class="muted small">${esc(lab)}</span>` : ''}
          <a class="small" href="https://maps.google.com/?q=${f.lat},${f.lng}" target="_blank">Maps <i class="ti ti-external-link" style="font-size:11px"></i></a>
          ${f.beyond_end ? '<span class="small" style="color:var(--warning)"> · past the end of the path</span>' : ''}</div>
        <div class="small sec-muted">${f.requested_fibre_km} km fibre · ${f.ground_km} km ground${span ? ' · between ' + esc(span) : ''}</div>
      </div>
      ${f.gap_from_previous_m != null ? `<span class="small sec-muted" title="From the previous fault">+${fmtDist(f.gap_from_previous_m)}</span>` : ''}
      <button class="btn sm" onclick="locFocus(${f.lat},${f.lng},'Fault ${f.index}')"><i class="ti ti-target"></i> Show</button>
    </div>`;
  }).join('');
  const tight = ordered.filter(f => f.gap_from_previous_m != null && f.gap_from_previous_m < 100).length;
  const one = r.count === 1;
  $('#locresult').innerHTML = `<div class="box">
      <div class="nearby-hd"><b>${r.count} fault location${one ? '' : 's'}</b>
        ${one ? '' : `<span class="small sec-muted">spread over ${fmtDist(r.span_m)} of route</span>`}
        <span class="small sec-muted">${r.slack_pct}% slack · measured from the ${r.from === 'z' ? 'Z' : 'A'} end</span></div>
      ${tight ? `<div class="small sec-muted" style="margin-top:6px">${tight} reading(s) fall within 100 m of the one before — likely one damaged section rather than separate faults.</div>` : ''}
    </div><div class="card" style="margin-top:10px">${rows}</div>`;
  $('#loccopy').style.display = ''; $('#locsave').style.display = isPriv() ? '' : 'none';
  locDropFaults(ordered);
}

// ---- map ----
function locMapInit(p) {
  const el = $('#locmap'); if (!el || typeof L === 'undefined' || !p) return;
  if (_locMap) { _locMap.remove(); _locMap = null; _locPin = null; window._locFaultLayer = []; }
  // A view MUST be set at construction. Without one, a map whose fitBounds later fails has no
  // centre or zoom at all and renders as an empty grey box — no tiles, no error.
  _locMap = L.map(el).setView([33.45, -112.07], 11);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(_locMap);
  _locLayer = L.geoJSON({ type: 'Feature', geometry: p.geometry, properties: {} },
    { style: { color: '#378ADD', weight: 5, opacity: .9 } }).addTo(_locMap);
  for (const s of (p.labels || p.points || []))
    L.circleMarker([s.lat, s.lng], { radius: 5, color: '#fff', weight: 2, fillColor: '#1D9E75', fillOpacity: 1 })
      .bindTooltip(`${s.name} · ${(s.along_m / 1000).toFixed(3)} km`).addTo(_locMap);
  locZoomPath();
  // The card is revealed in the same tick the map is built, so the first measurement can be taken
  // before layout settles. Re-measure on the next frame.
  requestAnimationFrame(() => { if (_locMap) locZoomPath(); });
  _locMap.on('click', e => locReverse(e.latlng.lat, e.latlng.lng));
}

function locZoomPath() {
  if (!_locMap || !_locLayer) return;
  // The result panel sits above the map and changes height as faults are calculated, so the
  // container has usually moved or resized since Leaflet last measured it.
  _locMap.invalidateSize();
  try { const b = _locLayer.getBounds(); if (b.isValid()) _locMap.fitBounds(b, { padding: [30, 30] }); } catch {}
}

function locDropFaults(points) {
  if (!_locMap) return;
  if (_locPin) { _locMap.removeLayer(_locPin); _locPin = null; }
  (window._locFaultLayer || []).forEach(l => _locMap.removeLayer(l));
  window._locFaultLayer = points.map(f => L.marker([f.lat, f.lng], {
    icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13],
      html: `<div style="background:#d93636;color:#fff;border:2px solid #fff;border-radius:50%;width:26px;height:26px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;box-shadow:0 1px 4px rgba(0,0,0,.4)">${f.index}</div>` })
  }).bindPopup(`<b>Fault ${f.index}</b><br>${f.requested_fibre_km} km fibre<br><span class="mono">${f.lat}, ${f.lng}</span>`).addTo(_locMap));
  _locMap.invalidateSize();
  try { _locMap.fitBounds(L.latLngBounds(points.map(f => [f.lat, f.lng])).pad(0.35)); } catch {}
  window._locAll = points;
  if (points.length === 1) window._locLast = { lat: points[0].lat, lng: points[0].lng, label: 'Fault 1' };
}

function locFocus(lat, lng, label) {
  if (!_locMap) return;
  _locMap.setView([lat, lng], Math.max(_locMap.getZoom(), 17));
  window._locLast = { lat, lng, label };
}

// ---- reverse: click the map ----
async function locReverse(lat, lng) {
  if (_locSource === 'file' || !_locSubject) {
    // The file path isn't stored server-side, so project locally against the geometry we hold.
    if (!_locPath || !_locPath.geometry) return;
    const near = locNearestOnPath(lat, lng, _locPath.geometry.coordinates);
    if (!near) return;
    const k = 1 - (_locPath.slack_pct ?? 13) / 100;
    const totalFibre = (_locPath.total_m / 1000) / k;
    $('#locresult').innerHTML = `<div class="box">
      <div class="nearby-hd"><b class="mono" style="font-size:16px">${near.lat.toFixed(6)}, ${near.lng.toFixed(6)}</b>
        <span class="small sec-muted">snapped to the path${near.offset_m > 25 ? ` from ${Math.round(near.offset_m)} m away` : ''}</span></div>
      <div class="kv"><span>Fibre from A end</span><b>${(near.along_m / 1000 / k).toFixed(3)} km</b></div>
      <div class="kv"><span>Fibre from Z end</span><b>${(totalFibre - near.along_m / 1000 / k).toFixed(3)} km</b></div>
      <div class="kv"><span>Ground from A end</span><b>${(near.along_m / 1000).toFixed(3)} km</b></div></div>`;
    locDropPin(near.lat, near.lng, 'clicked point');
    return;
  }
  const { type, id } = _locSubject;
  let r;
  try { r = await api(`/fiber/locate/reverse?type=${type}&id=${id}&lat=${lat}&lng=${lng}${locSlackParam()}`); }
  catch (e) { toast(e.message); return; }
  const b = r.between || {};
  $('#locresult').innerHTML = `<div class="box">
    <div class="nearby-hd"><b class="mono" style="font-size:16px">${r.snapped.lat}, ${r.snapped.lng}</b>
      <span class="small sec-muted">snapped to the path${r.offset_m > 25 ? ` from ${r.offset_m} m away` : ''}</span>
      <a class="small" href="https://maps.google.com/?q=${r.snapped.lat},${r.snapped.lng}" target="_blank">Open in Google Maps <i class="ti ti-external-link" style="font-size:11px"></i></a></div>
    ${r.offset_m > 250 ? `<div class="small" style="color:var(--warning);margin-top:6px">
      That point is ${r.offset_m} m off this path — check you picked the right one.</div>` : ''}
    <div class="kv"><span>Fibre from A end</span><b>${r.fibre_from_a_km} km</b></div>
    <div class="kv"><span>Fibre from Z end</span><b>${r.fibre_from_z_km} km</b></div>
    <div class="kv"><span>Ground from A end</span><b>${(r.ground_m / 1000).toFixed(3)} km</b></div>
    ${b.before ? `<div class="kv"><span>After</span><b>${esc(b.before.name)} <span class="muted small">(${((r.ground_m - b.before.along_m) / 1000).toFixed(3)} km back)</span></b></div>` : ''}
    ${b.after ? `<div class="kv"><span>Before</span><b>${esc(b.after.name)} <span class="muted small">(${((b.after.along_m - r.ground_m) / 1000).toFixed(3)} km ahead)</span></b></div>` : ''}
  </div>`;
  locDropPin(r.snapped.lat, r.snapped.lng, `${r.fibre_from_a_km} km fibre from the A end`);
}

/** Nearest point on a [[lng,lat],…] path, in browser-side maths (used for uploaded files). */
function locNearestOnPath(lat, lng, coords) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const rad = d => d * Math.PI / 180;
  const kx = Math.cos(rad(lat)) * 111320, ky = 110574;
  const px = lng * kx, py = lat * ky;
  let best = null, acc = 0;
  for (let i = 1; i < coords.length; i++) {
    const ax = coords[i - 1][0] * kx, ay = coords[i - 1][1] * ky;
    const bx = coords[i][0] * kx, by = coords[i][1] * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(len2);
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx, cy = ay + t * dy;
    const d = Math.hypot(px - cx, py - cy);
    if (!best || d < best.offset_m) best = { offset_m: d, along_m: acc + t * segLen, lat: cy / ky, lng: cx / kx };
    acc += segLen;
  }
  return best;
}

function locDropPin(lat, lng, label) {
  if (!_locMap) return;
  if (_locPin) _locMap.removeLayer(_locPin);
  (window._locFaultLayer || []).forEach(l => _locMap.removeLayer(l));
  window._locFaultLayer = []; window._locAll = null;
  _locPin = L.marker([lat, lng]).addTo(_locMap)
    .bindPopup(`<b>${esc(label)}</b><br><span class="mono">${lat}, ${lng}</span>`);
  _locMap.invalidateSize();
  _locMap.setView([lat, lng], Math.max(_locMap.getZoom(), 16));
  _locPin.openPopup();
  window._locLast = { lat, lng, label };
  $('#loccopy').style.display = ''; $('#locsave').style.display = isPriv() ? '' : 'none';
}

function locCopyAll() {
  const pts = window._locAll;
  const txt = pts && pts.length
    ? pts.map(f => `${f.index}\t${f.requested_fibre_km} km\t${f.lat}, ${f.lng}`).join('\n')
    : (window._locLast ? `${window._locLast.lat}, ${window._locLast.lng}` : '');
  if (!txt) return;
  if (navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard.writeText(txt).then(() => toast(pts && pts.length > 1 ? `Copied ${pts.length} locations` : 'Copied'), () => toast(txt));
  else toast(txt);
}

async function locSaveStructure() {
  const p = window._locLast; if (!p) return;
  const name = prompt('Name for this point:', p.label || 'Located point');
  if (!name) return;
  try {
    const r = await api('/fiber/locate/mark', { method: 'POST', body: JSON.stringify({ lat: p.lat, lng: p.lng, name, notes: p.label }) });
    toast('Saved as structure');
    location.hash = '#/fiber/structure/' + r.id;
  } catch (e) { toast(e.message); }
}

// ---------- Files (admin only) ----------
// The two places files arrive from outside the inventory: the fault locator and visitor ID
// capture. Grouped here so an admin can see what has been collected without hunting for it.

async function renderFiles(q) {
  const tab = (q && q.tab) === 'ids' ? 'ids' : 'locator';
  view().innerHTML = `<div class="hd"><h1>Files</h1></div>
    <p class="help">Everything uploaded to the fault locator and the visitor ID system. Admin only.</p>
    <div class="seg" style="margin-bottom:14px">
      <button class="segbtn ${tab === 'locator' ? 'on' : ''}" onclick="location.hash='#/files?tab=locator'">
        <i class="ti ti-map-2"></i> Locator uploads</button>
      <button class="segbtn ${tab === 'ids' ? 'on' : ''}" onclick="location.hash='#/files?tab=ids'">
        <i class="ti ti-id"></i> Visitor IDs</button>
    </div>
    <div id="fileslist"><div class="loading">Loading…</div></div>`;
  if (tab === 'ids') await filesIds(); else await filesLocator();
}

const fileSize = n => n == null ? '—' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

async function filesLocator() {
  let d;
  try { d = await api('/files/locator'); } catch (e) { $('#fileslist').innerHTML = `<div class="card" style="padding:16px;color:var(--danger)">${esc(e.message)}</div>`; return; }
  if (!d.rows.length) { $('#fileslist').innerHTML = '<div class="card"><div class="row muted">No files have been put through the locator yet.</div></div>'; return; }
  $('#fileslist').innerHTML = `
    <div class="grid3" style="margin-bottom:14px">
      <div class="metric"><div class="l">Uploads</div><div class="v">${d.total}</div></div>
      <div class="metric"><div class="l">Kept on disk</div><div class="v">${fileSize(d.stored_bytes)}</div></div>
      <div class="metric"><div class="l">From the public page</div><div class="v">${d.public_n}</div></div>
    </div>
    <div class="help" style="margin-bottom:10px">Files staff upload while signed in are kept and can be
      downloaded. Public uploads are recorded but their contents are not retained.</div>
    <div class="card">${d.rows.map(r => `<div class="row">
      <i class="ti ${r.source === 'public' ? 'ti-world' : 'ti-user'} sec-muted" title="${r.source === 'public' ? 'Public page' : 'Signed in'}"></i>
      <div style="flex:1;min-width:0">
        <div><b>${esc(r.filename || '(no filename)')}</b>
          ${r.format ? `<span class="muted small">${esc(r.format.toUpperCase())}</span>` : '<span class="small" style="color:var(--danger)">rejected</span>'}</div>
        <div class="small sec-muted">${fileSize(r.size)}${r.segments ? ` · ${r.segments} segment(s)` : ''}${r.total_m ? ` · ${(r.total_m / 1000).toFixed(2)} km` : ''}${r.faults ? ` · ${r.faults} fault(s)` : ''}
          · ${esc(r.actor || r.ip || 'unknown')} · ${esc(r.created_at)}</div>
        <div class="small sec-muted mono" title="SHA-256">${esc(String(r.sha256 || '').slice(0, 16))}…</div>
      </div>
      ${r.retained
        ? `<a class="btn sm" href="/api/files/locator/${r.id}/download"><i class="ti ti-download"></i> Download</a>`
        : `<span class="pill" style="background:var(--surface2)" title="Public uploads keep metadata only">not retained</span>`}
      <button class="btn sm" onclick="filesDelete(${r.id}, '${esc(r.filename || 'this entry').replace(/'/g, "\\'")}')"><i class="ti ti-trash"></i> Delete</button>
    </div>`).join('')}</div>`;
}

async function filesDelete(id, name) {
  if (!confirm(`Delete the record for "${name}"?\n\nAny retained file is removed from disk too.`)) return;
  try { await api('/files/locator/' + id, { method: 'DELETE' }); toast('Deleted'); filesLocator(); }
  catch (e) { toast(e.message); }
}

async function filesIds() {
  let rows;
  try { rows = await api('/files/ids'); } catch (e) { $('#fileslist').innerHTML = `<div class="card" style="padding:16px;color:var(--danger)">${esc(e.message)}</div>`; return; }
  if (!rows.length) { $('#fileslist').innerHTML = '<div class="card"><div class="row muted">No visitor ID documents on file.</div></div>'; return; }
  $('#fileslist').innerHTML = `
    <div class="box" style="border-color:var(--warning)"><b>These are identity documents belonging to visitors.</b>
      <div class="small sec-muted">Opening one is recorded in the activity log against your account. Delete the
        access request itself to remove a document.</div></div>
    <div class="card">${rows.map(r => `<div class="row">
      <i class="ti ti-id sec-muted"></i>
      <div style="flex:1;min-width:0">
        <div><a href="#/access"><b>${esc(r.name)}</b></a> ${statusPill(r.status)}</div>
        <div class="small sec-muted">${esc([r.email, r.phone].filter(Boolean).join(' · ') || 'no contact details')}
          · submitted ${esc(r.created_at)}${r.reviewed_by ? ` · reviewed by ${esc(r.reviewed_by)}` : ''}</div>
      </div>
      <span class="small sec-muted">${r.missing ? 'file missing' : `${esc(r.ext)} · ${fileSize(r.size)}`}</span>
      ${r.missing ? '' : `<a class="btn sm" href="/api/access/${r.id}/photo" target="_blank" rel="noopener"><i class="ti ti-eye"></i> View ID</a>`}
    </div>`).join('')}</div>`;
}

// ---------- Site units (MDUs) ----------
// A building is one site; each subscriber in it is a unit. Keeps a 100-apartment block out of the
// sites list as 100 near-identical rows, and means the address is typed once.

async function addUnit(siteId) { await unitForm(siteId, null); }
async function editUnit(unitId, siteId) {
  const units = await api('/sites/' + siteId + '/units');
  await unitForm(siteId, units.find(u => u.id === unitId) || null);
}

async function unitForm(siteId, unit) {
  const custs = await api('/customers');
  const opts = custs.map(c => `<option value="${c.id}" ${unit && String(unit.customer_id) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  view().insertAdjacentHTML('afterbegin', `<div class="card" style="padding:16px;margin-bottom:12px;border:2px solid var(--info)" id="uf">
    <h2 style="margin-bottom:10px">${unit ? 'Edit' : 'Add'} unit</h2>
    <div class="grid2">
      ${field('Unit label', 'label', unit ? unit.label : '', { ph: 'e.g. Unit 101, Suite B' })}
      ${field('Status', 'status', unit ? unit.status : 'Active', { type: 'select', options: ['Active', 'Provisioning', 'Suspended', 'Vacant'] })}
    </div>
    <div class="fld"><label class="fl">Customer <span class="small sec-muted" style="font-weight:400">· leave blank if vacant</span></label>
      <select name="customer_id"><option value="">— vacant —</option>${opts}</select></div>
    ${field('Notes', 'notes', unit ? (unit.notes || '') : '', { ph: 'optional' })}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
      <button class="btn" onclick="$('#uf').remove()">Cancel</button>
      <button class="btn primary" onclick="saveUnit(${siteId}, ${unit ? unit.id : 'null'})"><i class="ti ti-check"></i> Save</button>
    </div></div>`);
  $('#uf').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function saveUnit(siteId, unitId) {
  const d = collect('#uf');
  if (!d.label) { toast('Enter a unit label'); return; }
  try {
    if (unitId) await api('/units/' + unitId, { method: 'PUT', body: JSON.stringify(d) });
    else await api('/sites/' + siteId + '/units', { method: 'POST', body: JSON.stringify(d) });
    toast('Saved'); renderSite(siteId);
  } catch (e) { toast(e.message); }
}

async function delUnit(unitId, siteId, label) {
  if (!confirm(`Remove ${label} from this site?`)) return;
  try { await api('/units/' + unitId, { method: 'DELETE' }); toast('Removed'); renderSite(siteId); }
  catch (e) { toast(e.message); }
}

/**
 * Check whether a site already exists at an address, and offer the sensible next step.
 *
 * Called as the address is typed on the site form. The point is that a building is entered once:
 * if it's already there you attach to it, and if it isn't you create it from what you've already
 * typed — rather than discovering the duplicate later.
 */
async function siteAddrCheck(addr, hostId) {
  const host = $('#' + hostId); if (!host) return;
  if (!addr || addr.trim().length < 6) { host.innerHTML = ''; return; }
  let r; try { r = await api('/sites/lookup?address=' + encodeURIComponent(addr)); } catch { return; }
  if (!r.key) { host.innerHTML = ''; return; }
  if (!r.matches.length) {
    host.innerHTML = `<div class="box small"><i class="ti ti-map-pin-plus"></i> No site here yet — saving will create one.
      ${r.unit ? `<br>The address mentions <b>unit ${esc(r.unit)}</b>; add it as a unit once the site exists.` : ''}</div>`;
    return;
  }
  host.innerHTML = `<div class="box" style="border-color:var(--warning)">
    <b>A site already exists at this address</b>
    ${r.matches.map(m => `<div class="row" style="padding:6px 0">
      <i class="ti ti-building sec-muted"></i>
      <div style="flex:1;min-width:0"><div><a href="#/site/${m.id}">${esc(m.name)}</a>
        ${m.unit_count ? `<span class="muted small">· ${m.unit_count} unit(s)</span>` : ''}</div>
        <div class="small sec-muted">${esc(m.service_address || '')}</div></div>
      ${isPriv() ? `<button class="btn sm" onclick="location.hash='#/site/${m.id}'">Open</button>` : ''}
    </div>`).join('')}
    <div class="small sec-muted">Add this subscriber as a <b>unit</b> on that site rather than creating a second one${r.unit ? ` — the address suggests <b>${esc(r.unit)}</b>` : ''}.</div>
  </div>`;
}

// ---------- Carriers ----------
// The company an account is with (Cox, Verizon, AT&T). Stored in upstream_providers, which the
// circuits inventory already uses as its carrier list — one record, not two.

function toggleNewCarrier() {
  const on = $('#newCarrier').checked;
  $('#newCarrierName').style.display = on ? '' : 'none';
  $('#acctCarrier').style.display = on ? 'none' : '';
  if (on) $('#newCarrierName').focus();
}

/** Create the carrier typed inline, if any, and return the id to save against the account. */
async function resolveCarrier() {
  const box = $('#newCarrier');
  if (box && box.checked) {
    const name = $('#newCarrierName').value.trim();
    if (!name) throw new Error('Enter the carrier name, or untick "New carrier"');
    const existing = (window._carriers || []).find(c => c.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const r = await api('/carriers', { method: 'POST', body: JSON.stringify({ name }) });
    return r.id;
  }
  const sel = $('#acctCarrier');
  return sel && sel.value ? Number(sel.value) : null;
}

// Device carrier picker — same list the accounts and circuits use, not free text.
function toggleDevCarrier() {
  const on = $('#devNewCarrier').checked;
  $('#devNewCarrierName').style.display = on ? '' : 'none';
  $('#devCarrier').style.display = on ? 'none' : '';
  if (on) $('#devNewCarrierName').focus();
}
async function resolveDevCarrier() {
  const box = $('#devNewCarrier');
  if (box && box.checked) {
    const name = $('#devNewCarrierName').value.trim();
    if (!name) throw new Error('Enter the carrier name, or untick "New"');
    const existing = (window._carriers || []).find(c => c.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const r = await api('/carriers', { method: 'POST', body: JSON.stringify({ name }) });
    window._carriers.push({ id: r.id, name });
    return r.id;
  }
  const sel = $('#devCarrier');
  return sel && sel.value ? Number(sel.value) : null;
}

/**
 * Carrier accounts this customer is served on.
 *
 * Read-only and derived from their sites and hardware — nothing here is typed on the customer.
 * That's the point: the account and sub-account are already recorded where the work happens, and
 * a copy on the customer would be a third place to keep in step.
 */
function serviceCard(c) {
  const lines = c.service || [];
  const row = l => {
    const bits = [];
    if (l.account) bits.push(l.account_id
      ? `<a href="#/account/${l.account_id}">${esc(l.account)}</a>`
      : esc(l.account));
    if (l.account_number) bits.push(`<span class="mono small sec-muted">${esc(l.account_number)}</span>`);
    const from = l.sources.map(s => s.type === 'site'
      ? `<a href="#/site/${s.id}">${esc(s.label)}</a>`
      : `<a href="#/device/${s.id}">${esc(s.label)}</a>`).join(', ');
    return `<div class="row">
      <i class="ti ti-building-broadcast-tower sec-muted"></i>
      <div style="flex:1;min-width:0">
        <div><b>${l.carrier ? esc(l.carrier) : '<span class="muted">carrier not set</span>'}</b>
          ${bits.length ? ' · ' + bits.join(' ') : ''}
          ${l.subaccount ? ` · <span class="tag">sub ${esc(l.subaccount)}</span>` : ''}</div>
        <div class="small sec-muted">from ${from}</div>
      </div></div>`;
  };
  return `<div class="card"><div class="hd"><h2><i class="ti ti-id-badge-2"></i> Carrier accounts · ${lines.length}</h2>
      <span class="small sec-muted">from their sites &amp; hardware</span></div>
    ${lines.length ? lines.map(row).join('')
      : `<div class="row muted">Nothing recorded yet. Set the account and sub-account on their site,
           or the carrier on their hardware, and it will appear here.</div>`}</div>`;
}

// ---------- Spreadsheet import wizard ----------
//
// Three steps on one page: check the columns, check the rows, apply. The point of the wizard is
// that the reading is shown before it's acted on — bulk-loading a hand-kept sheet is exactly where
// one wrong guess quietly becomes several hundred wrong records.
let IW = null;          // the current analysis
let IW_FILE = null;     // kept so a mapping change can be re-analysed without re-picking the file
let IW_ACTIONS = {};    // row index -> action override
const IW_ACTION_LABEL = { create: 'Create new', attach: 'Link to existing', update: 'Update existing', skip: 'Skip' };

async function renderImportWiz(sub) {
  if (sub === 'history') return await renderImportHistory();
  IW = null; IW_FILE = null; IW_ACTIONS = {};
  let templates = [];
  try { templates = await api('/import/templates'); } catch {}
  view().innerHTML = `
    <div class="crumb"><a href="#/settings">Settings</a> <i class="ti ti-chevron-right"></i> Import a spreadsheet</div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <h1 style="flex:1;min-width:200px">Import a spreadsheet</h1>
      <a class="btn" href="#/importwiz/history"><i class="ti ti-history"></i> Past imports</a></div>
    <div class="card" style="padding:16px">
      <div class="fld"><label class="fl">Spreadsheet</label>
        <input type="file" id="iwFile" accept=".csv,.tsv,.txt,.xlsx,.xlsm,.xltx" onchange="iwAnalyze()"/>
        <div class="help">CSV, TSV or Excel. Nothing is saved until you press Import at the bottom.</div></div>
    </div>
    ${templates.length ? `<div class="card" style="padding:16px">
      <h2 style="margin-bottom:4px">Start from a template</h2>
      <div class="small sec-muted" style="margin-bottom:12px">Each one has the right columns for that
        carrier's structure, worked example rows, and a "How to use" sheet. Your own sheets import
        fine too — the templates just map with nothing to correct.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${templates.map(t => `<a class="btn" href="/api/import/template/${esc(t.key)}" download>
          <i class="ti ti-download"></i> ${esc(t.label)}</a>`).join('')}</div>
    </div>` : ''}
    <div id="iwOut"></div>`;
}

async function iwAnalyze(opts = {}) {
  const el = document.getElementById('iwFile');
  if (el && el.files && el.files[0]) IW_FILE = el.files[0];
  if (!IW_FILE) return;
  const out = document.getElementById('iwOut');
  out.innerHTML = `<div class="card" style="padding:16px" class="muted">Reading ${esc(IW_FILE.name)}…</div>`;

  const qs = new URLSearchParams({ filename: IW_FILE.name });
  if (opts.sheet != null) qs.set('sheet', opts.sheet);
  if (opts.headerRow != null) qs.set('headerRow', String(opts.headerRow));
  if (opts.mapping) qs.set('mapping', JSON.stringify(opts.mapping));
  try {
    const buf = await IW_FILE.arrayBuffer();
    const r = await fetch('/api/import/analyze?' + qs.toString(),
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || r.statusText); }
    IW = await r.json();
    if (!opts.keepActions) IW_ACTIONS = {};
    iwDraw();
  } catch (e) {
    out.innerHTML = `<div class="card" style="padding:16px"><div class="err">${esc(e.message)}</div></div>`;
  }
}

/** Column mapping, row preview and the Import button. */
function iwDraw() {
  const d = IW;
  const grouped = {};
  for (const f of d.fields) (grouped[f.group] = grouped[f.group] || []).push(f);
  const options = (sel) => `<option value="">— ignore this column —</option>` +
    Object.entries(grouped).map(([g, fs]) => `<option disabled>── ${esc(g)} ──</option>` +
      fs.map(f => `<option value="${esc(f.key)}"${f.key === sel ? ' selected' : ''}>${esc(f.label)}</option>`).join('')).join('');

  const conf = c => c >= 0.85 ? ['s-up', 'confident'] : c >= 0.6 ? ['s-warn', 'fairly sure'] : ['s-down', 'a guess — please check'];

  const sheetPicker = (d.sheets && d.sheets.length > 1)
    ? `<div class="fld" style="max-width:280px"><label class="fl">Sheet</label>
        <select onchange="iwAnalyze({sheet:this.value})">${d.sheets.map(s =>
          `<option${s === d.sheet ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></div>` : '';

  const s = d.summary;
  const cols = `
    <div class="card" style="padding:16px">
      <h2 style="margin-bottom:4px">1. What each column means</h2>
      <div class="small sec-muted" style="margin-bottom:12px">
        ${esc(d.filename || 'file')} · ${esc(d.format.toUpperCase())} · ${d.total} data row${d.total === 1 ? '' : 's'}
        · headers taken from row ${d.headerRow + 1}. Change anything that's wrong.</div>
      ${sheetPicker}
      <div class="fld" style="max-width:320px"><label class="fl">Header row</label>
        <select onchange="iwAnalyze({headerRow:this.value})">
          <option value="-1"${d.headerRow < 0 ? ' selected' : ''}>No header row — every line is data</option>
          ${[0,1,2,3,4,5].map(i => `<option value="${i}"${d.headerRow === i ? ' selected' : ''}>Row ${i + 1}</option>`).join('')}
        </select></div>
      <div class="tablewrap"><table class="tbl"><thead><tr>
        <th>Column in your file</th><th>Example</th><th>Read as</th><th>How sure</th></tr></thead><tbody>
        ${d.columns.map(c => { const [cls, txt] = conf(c.confidence); return `<tr>
          <td><strong>${esc(c.header)}</strong></td>
          <td class="small sec-muted mono">${esc((c.samples || []).slice(0, 2).join(' · ')) || '—'}
              ${c.secret ? '<div class="small" style="color:var(--warning)">hidden — stored for NOC/admin only</div>' : ''}</td>
          <td><select data-iwcol="${c.index}" onchange="iwRemap()">${options(c.field)}</select></td>
          <td>${c.field ? `<span class="pill ${cls}">${txt}</span>` : '<span class="small sec-muted">—</span>'}
              ${c.field && c.why ? `<div class="small sec-muted">${esc(c.why)}</div>` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>
    </div>`;

  const chips = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      ${s.matched ? `<span class="pill s-warn">${s.matched} already in the system</span>` : ''}
      ${s.clean ? `<span class="pill s-up">${s.clean} brand new</span>` : ''}
      ${s.issues ? `<span class="pill s-down">${s.issues} need a look</span>` : ''}
      ${s.unusable ? `<span class="tag">${s.unusable} nothing recognised</span>` : ''}
    </div>`;

  const rows = `
    <div class="card" style="padding:16px">
      <h2 style="margin-bottom:4px">2. What each row will do</h2>
      <div class="small sec-muted" style="margin-bottom:12px">
        <strong>Link to existing</strong> attaches to what's already there and fills blanks only.
        <strong>Update existing</strong> overwrites with the sheet's values. Nothing is saved yet.</div>
      ${chips}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <span class="small sec-muted" style="align-self:center">Set every row to:</span>
        ${Object.entries(IW_ACTION_LABEL).map(([k, v]) =>
          `<button class="btn sm" onclick="iwAll('${k}')">${v}</button>`).join('')}
        <button class="btn sm" onclick="iwAll(null)">Back to suggested</button></div>
      <div class="tablewrap"><table class="tbl"><thead><tr>
        <th style="width:44px">Row</th><th>Will do this</th><th>What it makes or matches</th><th>Notes</th></tr></thead><tbody>
        ${d.rows.map(r => iwRowHtml(r)).join('')}
      </tbody></table></div>
      ${d.total > d.rows.length ? `<div class="help">Showing the first ${d.rows.length} of ${d.total} rows.
        The rest use the suggested action unless you set every row above.</div>` : ''}
    </div>
    <div class="card" style="padding:16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <div style="flex:1;min-width:200px" class="small sec-muted" id="iwTally"></div>
      <button class="btn primary" onclick="iwCommit()"><i class="ti ti-check"></i> Import ${d.total} row${d.total === 1 ? '' : 's'}</button>
    </div>`;

  document.getElementById('iwOut').innerHTML = cols + rows;
  iwTally();
}

function iwRowHtml(r) {
  const act = IW_ACTIONS[r.index] || r.action;
  const dot = e => e.state === 'new' ? '<span class="pill s-up">new</span>'
    : e.state === 'run' ? '<span class="tag">same as an earlier row</span>'
    : '<span class="pill s-warn">exists</span>';
  return `<tr>
    <td class="small sec-muted">${r.index + 1}</td>
    <td><select data-iwrow="${r.index}" onchange="iwSetAction(${r.index}, this.value)" ${r.entities.length ? '' : 'disabled'}>
      ${Object.entries(IW_ACTION_LABEL).map(([k, v]) =>
        `<option value="${k}"${k === act ? ' selected' : ''}>${v}</option>`).join('')}</select></td>
    <td>${r.entities.length
      ? r.entities.map(e => `<div class="small" style="margin:2px 0">
          <span class="sec-muted">${esc(e.entity)}</span> ${esc(e.label || '')} ${dot(e)}
          ${e.matched_on ? `<span class="small sec-muted">(matched on ${esc(e.matched_on)})</span>` : ''}</div>`).join('')
      : '<span class="small sec-muted">—</span>'}</td>
    <td class="small">${r.issues.length
      ? r.issues.map(i => `<div class="small" style="color:var(--warning)">${esc(i)}</div>`).join('')
      : '<span class="sec-muted">—</span>'}</td></tr>`;
}

function iwSetAction(i, v) {
  IW_ACTIONS[i] = v;
  iwTally();
}
function iwAll(v) {
  IW_ACTIONS = {};
  if (v) for (const r of IW.rows) if (r.entities.length) IW_ACTIONS[r.index] = v;
  document.querySelectorAll('[data-iwrow]').forEach(sel => {
    const r = IW.rows[Number(sel.dataset.iwrow)];
    if (r) sel.value = IW_ACTIONS[r.index] || r.action;
  });
  iwTally();
}
function iwTally() {
  const n = { create: 0, attach: 0, update: 0, skip: 0 };
  for (const r of IW.rows) n[IW_ACTIONS[r.index] || r.action]++;
  const el = document.getElementById('iwTally');
  if (el) el.textContent = `${n.create} to create · ${n.attach} to link · ${n.update} to update · ${n.skip} skipped`;
}

/** Re-run the analysis with the corrected mapping, so the row preview matches the new columns. */
function iwRemap() {
  const mapping = {};
  document.querySelectorAll('[data-iwcol]').forEach(sel => { mapping[sel.dataset.iwcol] = sel.value || null; });
  iwAnalyze({ mapping });
}

async function iwCommit() {
  if (!IW) return;
  try {
    const r = await api('/import/commit', { method: 'POST', body: JSON.stringify({ token: IW.token, actions: IW_ACTIONS }) });
    const c = r.counts, t = r.tally;
    const made = Object.entries(t).filter(([, n]) => n).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');
    view().innerHTML = `
      <div class="crumb"><a href="#/settings">Settings</a> <i class="ti ti-chevron-right"></i> Import a spreadsheet</div>
      <h1>Import complete</h1>
      <div class="card" style="padding:16px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <span class="pill s-up">${c.created} created</span>
          <span class="tag">${c.attached} linked</span>
          <span class="tag">${c.updated} updated</span>
          <span class="tag">${c.skipped} skipped</span></div>
        ${made ? `<div class="small sec-muted">Added: ${esc(made)}.</div>` : ''}
        <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap">
          <a class="btn" href="#/importwiz">Import another</a>
          <a class="btn" href="#/importwiz/history">Past imports</a>
          <button class="btn danger" onclick="iwUndo(${r.batch_id}, '#/importwiz')"><i class="ti ti-arrow-back-up"></i> Undo this import</button>
        </div></div>`;
    await refreshMeta();
    toast('Imported');
  } catch (e) { toast(e.message); }
}

async function renderImportHistory() {
  const list = await api('/imports');
  view().innerHTML = `
    <div class="crumb"><a href="#/importwiz">Import a spreadsheet</a> <i class="ti ti-chevron-right"></i> Past imports</div>
    <h1>Past imports</h1>
    <div class="card">${list.length ? list.map(b => `
      <div class="row">
        <i class="ti ti-table-import sec-muted"></i>
        <div style="flex:1;min-width:0">
          <div>${esc(b.filename || 'spreadsheet')} <span class="small sec-muted">${esc(b.format || '')}</span>
            ${b.status === 'undone' ? '<span class="tag">undone</span>' : ''}</div>
          <div class="small sec-muted">${esc(b.created_at)} · ${b.actor ? esc(b.actor) + ' · ' : ''}${b.row_count} rows ·
            ${b.created_count} created, ${b.attached_count} linked, ${b.updated_count} updated, ${b.skipped_count} skipped</div></div>
        ${b.status === 'undone' ? '' :
          `<button class="btn sm danger" onclick="iwUndo(${b.id}, '#/importwiz/history')"><i class="ti ti-arrow-back-up"></i> Undo</button>`}
      </div>`).join('') : '<div class="row muted">No spreadsheet imports yet.</div>'}</div>`;
}

async function iwUndo(id, back) {
  if (!confirm('Undo this import? Records it created will be deleted, and records it changed will be put back as they were.\n\nAnything added or attached since will be kept.')) return;
  try {
    const r = await api('/imports/' + id + '/undo', { method: 'POST', body: '{}' });
    await refreshMeta();
    if (r.kept && r.kept.length) {
      alert(`Undone: ${r.removed} deleted, ${r.restored} put back.\n\n${r.kept.length} record(s) were kept because something has been attached to them since:\n` +
        r.kept.map(k => `• ${k.entity} #${k.id} — ${k.why}`).join('\n'));
    } else toast(`Undone — ${r.removed} deleted, ${r.restored} put back`);
    location.hash = back; route();
  } catch (e) { toast(e.message); }
}

// ---------- Scan (camera → hardware) ----------
//
// The job this page exists for: point the phone at the label on a router, and have the system say
// what it is and where it belongs — or offer to add it. Everything else on the page is in service
// of that, which is why manual entry sits right under the viewfinder rather than behind a menu.
// Labels get scuffed, printers smudge, and a tech who cannot type the serial is stuck.
let _scan = null;     // { stream, video, canvas, timer, confirmer, detector }

/** Release the camera. Safe to call at any time, and called on every navigation. */
function stopScanner() {
  if (!_scan) return;
  try { clearInterval(_scan.timer); } catch {}
  try { if (_scan.stream) _scan.stream.getTracks().forEach(t => t.stop()); } catch {}
  _scan = null;
}

async function renderScan(q = {}) {
  const secure = window.isSecureContext || location.hostname === 'localhost';
  view().innerHTML = `
    <h1 style="margin-bottom:4px">Scan</h1>
    <div class="small sec-muted" style="margin-bottom:12px">Point the camera at the barcode on a
      serial or MAC label. Hold it steady and fill the width of the frame.</div>

    <div class="card" style="padding:0;overflow:hidden">
      <div id="scanStage" style="position:relative;background:#000;aspect-ratio:4/3;display:flex;align-items:center;justify-content:center">
        <video id="scanVideo" playsinline muted autoplay
               style="width:100%;height:100%;object-fit:cover;display:none"></video>
        <div id="scanIdle" style="text-align:center;padding:24px;color:#9aa6b2">
          ${secure
            ? `<div style="font-size:34px;margin-bottom:8px"><i class="ti ti-camera"></i></div>
               <div class="small">The camera opens when you start scanning.</div>`
            : `<div class="small">The camera needs a secure connection (https). Use manual entry below.</div>`}
        </div>
        <!-- A guide band, so people know where to aim rather than filling the whole frame. -->
        <div id="scanGuide" style="display:none;position:absolute;left:8%;right:8%;top:35%;height:30%;
             border:2px solid rgba(255,255,255,.85);border-radius:8px;box-shadow:0 0 0 9999px rgba(0,0,0,.35)"></div>
      </div>
      <div style="display:flex;gap:8px;padding:12px;flex-wrap:wrap;align-items:center">
        ${secure ? `<button class="btn primary" id="scanBtn" onclick="toggleScanner()"><i class="ti ti-camera"></i> Start camera</button>` : ''}
        <button class="btn" id="torchBtn" style="display:none" onclick="toggleTorch()"><i class="ti ti-bulb"></i> Light</button>
        <button class="btn" onclick="toggleScanDiag()"><i class="ti ti-stethoscope"></i> Diagnostics</button>
        <span class="small sec-muted" id="scanState" style="flex:1;min-width:120px"></span>
      </div>
    </div>

    <div class="card" style="padding:16px">
      <div class="fld" style="margin:0"><label class="fl">Or type the serial / MAC</label>
        <div style="display:flex;gap:8px">
          <input id="scanManual" placeholder="e.g. 2CG5J1699600741 or 1C937CF4A003"
                 autocapitalize="characters" autocomplete="off" spellcheck="false"
                 onkeydown="if(event.key==='Enter')lookupCode(this.value)" style="flex:1"/>
          <button class="btn" onclick="lookupCode($('#scanManual').value)"><i class="ti ti-search"></i> Look up</button>
        </div>
        <div class="help">A MAC works with or without colons.</div></div>
    </div>

    <!-- Off by default. When a label will not read, this is the difference between guessing and
         knowing: it shows the camera resolution actually granted, how many bar-widths the code
         needs, and whether anything is being decoded at all. -->
    <div class="card" id="scanDiag" style="display:none;padding:16px">
      <h2 style="margin-bottom:4px">Diagnostics</h2>
      <div class="small sec-muted" style="margin-bottom:10px">Leave the camera running on the label
        that will not read for a few seconds, then send me this.</div>
      <pre id="scanDiagOut" class="mono small" style="white-space:pre-wrap;margin:0;background:var(--surface2);padding:12px;border-radius:var(--radius);overflow-x:auto">Start the camera to collect readings.</pre>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn sm" onclick="copyScanDiag()"><i class="ti ti-copy"></i> Copy</button>
        <span class="small sec-muted" id="scanDiagNote"></span></div>
    </div>

    <div id="scanResult"></div>`;

  if (q.code) lookupCode(q.code);
}

async function toggleScanner() {
  if (_scan) { stopScanner(); paintScanState('idle'); return; }
  const video = $('#scanVideo');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      // The rear camera, and a resolution high enough that thin bars survive. Asking for more than
      // this costs frame rate for no extra reads.
      // Resolution is the binding constraint on reading a long serial, so ask for plenty. The
      // browser gives the nearest it can, and only the middle strip is ever processed.
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
    video.srcObject = stream;
    await video.play();

    const canvas = document.createElement('canvas');
    // Prefer the browser's own decoder where it exists (Android Chrome): it is faster and also
    // reads QR, which ours does not. On iOS there is none, and our decoder is the whole story.
    let detector = null;
    if ('BarcodeDetector' in window) {
      try {
        detector = new window.BarcodeDetector({ formats: ['code_128', 'code_39', 'qr_code', 'ean_13', 'data_matrix'] });
      } catch { detector = null; }
    }
    _scan = { stream, video, canvas, detector,
      confirmer: (window.Barcode ? window.Barcode.createConfirmer(2) : null),
      busy: false, timer: null,
      diag: { frames: 0, decoded: 0, lastText: null, lastAt: null, settings: null, started: Date.now() } };
    try { _scan.diag.settings = stream.getVideoTracks()[0].getSettings(); } catch {}
    _scan.timer = setInterval(tickScanner, 120);

    paintScanState('running');
    // Torch is Android-only in practice; Safari does not expose it. Show the button only if real.
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (caps && caps.torch) $('#torchBtn').style.display = '';
  } catch (e) {
    paintScanState('idle');
    toast(e && e.name === 'NotAllowedError'
      ? 'Camera permission was declined — you can still type the code below'
      : 'Could not open the camera — type the code below');
  }
}

function paintScanState(state) {
  const v = $('#scanVideo'), idle = $('#scanIdle'), guide = $('#scanGuide'),
        btn = $('#scanBtn'), st = $('#scanState');
  if (!v) return;
  const on = state === 'running';
  v.style.display = on ? '' : 'none';
  idle.style.display = on ? 'none' : '';
  guide.style.display = on ? '' : 'none';
  if (btn) btn.innerHTML = on ? '<i class="ti ti-player-stop"></i> Stop camera' : '<i class="ti ti-camera"></i> Start camera';
  if (!on) { $('#torchBtn').style.display = 'none'; st.textContent = ''; }
  else st.textContent = 'Looking for a barcode…';
}

async function toggleTorch() {
  if (!_scan) return;
  const track = _scan.stream.getVideoTracks()[0];
  _scan.torch = !_scan.torch;
  try { await track.applyConstraints({ advanced: [{ torch: _scan.torch }] }); }
  catch { toast('This device will not let the browser control the light'); }
}

/**
 * One pass over the current frame.
 *
 * The first version downscaled the whole frame to 640px wide, which is where a real scan failed:
 * a 15-character serial is ~156 modules, so filling 70% of a 640px frame gives it barely 2.2
 * pixels per module. Measured, the decoder needs about 3 to be reliable — so the longer the code,
 * the more likely it silently would not read, which is exactly the behaviour that showed up.
 *
 * Instead, only the guide band is read, at the camera's own resolution. A barcode carries no
 * information vertically, so throwing away 70% of the HEIGHT costs nothing, while keeping full
 * WIDTH roughly doubles the pixels per module for the same amount of work.
 */
async function tickScanner() {
  if (!_scan || _scan.busy) return;
  const { video, canvas } = _scan;
  if (!video.videoWidth) return;
  _scan.busy = true;
  try {
    const vw = video.videoWidth, vh = video.videoHeight;
    // The strip the guide box sits over, in source pixels.
    const bandH = Math.max(48, Math.round(vh * 0.34));
    const bandY = Math.round((vh - bandH) / 2);
    // Keep full width up to a sane ceiling; only shrink the height, which carries no data.
    const w = Math.min(vw, 1600);
    const h = Math.min(bandH, 220);

    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, bandY, vw, bandH, 0, 0, w, h);

    let text = null, via = null;
    if (_scan.detector) {
      const found = await _scan.detector.detect(canvas).catch(() => []);
      if (found && found.length) { text = found[0].rawValue; via = 'BarcodeDetector'; }
    }
    if (!text && window.Barcode) {
      const img = ctx.getImageData(0, 0, w, h);
      // The whole strip is the region of interest now, so scan across all of it.
      const hit = window.Barcode.scanFrame(img.data, w, h, { rows: 18, band: 1 });
      if (hit) { text = hit.text; via = hit.format; }
    }

    const d = _scan.diag;
    d.frames++; d.procW = w; d.procH = h; d.videoW = vw; d.videoH = vh;
    if (text) { d.decoded++; d.lastText = text; d.lastVia = via; d.lastAt = Date.now(); }
    if (d.frames % 4 === 0) paintScanDiag();

    // Two agreeing frames before we believe it — see the note in barcode.js. A single frame of
    // noise can produce a checksum-valid read, and a wrong serial is worse than no serial.
    const confirmed = _scan.confirmer ? _scan.confirmer.offer(text) : text;
    if (confirmed) {
      if (navigator.vibrate) navigator.vibrate(40);
      stopScanner(); paintScanState('idle');
      lookupCode(confirmed);
    }
  } finally { if (_scan) _scan.busy = false; }
}

function toggleScanDiag() {
  const el = $('#scanDiag');
  el.style.display = el.style.display === 'none' ? '' : 'none';
  if (el.style.display === '') paintScanDiag();
}

/**
 * What the scanner can actually see.
 *
 * The number that matters is pixels per bar-width: below roughly 3 the decoder cannot resolve the
 * thin bars, and everything else — focus, lighting, distance — shows up through it. Reporting it
 * turns "it will not scan" into a measurement.
 */
function paintScanDiag() {
  const out = $('#scanDiagOut');
  if (!out) return;
  if (!_scan) { out.textContent = 'Start the camera to collect readings.'; return; }
  const d = _scan.diag, s = d.settings || {};
  const secs = Math.max(1, Math.round((Date.now() - d.started) / 1000));
  // A typical serial is ~160 bar-widths. If the label spans 70% of the frame, this is what each
  // bar-width gets.
  const ppm = d.procW ? (d.procW * 0.70 / 160) : 0;
  out.textContent = [
    `app build       ${window.APP_BUILD || 'unknown'}`,
    `camera granted  ${d.videoW || '?'} x ${d.videoH || '?'}` + (s.frameRate ? ` @ ${Math.round(s.frameRate)}fps` : ''),
    `facing          ${s.facingMode || 'unknown'}`,
    `processing      ${d.procW || '?'} x ${d.procH || '?'} (guide band only)`,
    `~px per bar     ${ppm ? ppm.toFixed(1) : '?'}   (needs about 3 to read a 15-char serial)`,
    `native decoder  ${_scan.detector ? 'yes (BarcodeDetector)' : 'no — using the built-in decoder'}`,
    `frames tried    ${d.frames} in ${secs}s  (${(d.frames / secs).toFixed(1)}/s)`,
    `decoded         ${d.decoded}`,
    `last read       ${d.lastText ? JSON.stringify(d.lastText) + ' via ' + d.lastVia : 'nothing yet'}`,
    `barcode.js      ${window.Barcode ? 'loaded' : 'NOT LOADED — scanning cannot work'}`,
    `standalone      ${window.matchMedia('(display-mode: standalone)').matches ? 'yes (installed)' : 'no (browser tab)'}`
  ].join('\n');
}

async function copyScanDiag() {
  const t = $('#scanDiagOut').textContent;
  try { await navigator.clipboard.writeText(t); $('#scanDiagNote').textContent = 'Copied.'; }
  catch { $('#scanDiagNote').textContent = 'Select the text above and copy it.'; }
}

/** Resolve a code against the server and show what it is. */
async function lookupCode(code) {
  code = String(code || '').trim();
  if (!code) { toast('Nothing to look up'); return; }
  const out = $('#scanResult');
  out.innerHTML = '<div class="card" style="padding:16px" class="muted">Looking up…</div>';
  try {
    const r = await api('/m/scan?code=' + encodeURIComponent(code));
    out.innerHTML = r.status === 'found' ? scanFoundHtml(r) : await scanUnknownHtml(r);
  } catch (e) {
    out.innerHTML = `<div class="card" style="padding:16px"><div class="err">${esc(e.message)}</div></div>`;
  }
}

function scanFoundHtml(r) {
  const link = m => m.type === 'device' ? `#/device/${m.id}` : m.type === 'site' ? `#/site/${m.id}` : `#/account/${m.id}`;
  return `<div class="card">
    <div class="hd"><h2>Found <span class="mono small sec-muted">${esc(r.code)}</span></h2></div>
    ${r.matches.map(m => `<div class="row rowlink" onclick="location.hash='${link(m)}'">
      <i class="ti ti-${m.type === 'device' ? 'router' : m.type === 'site' ? 'building' : 'file-invoice'} sec-muted"></i>
      <div style="flex:1;min-width:0">
        <div>${esc(m.label || '(unnamed)')}</div>
        <div class="small sec-muted">${esc(m.detail || '')} · matched on ${esc(m.matched_on)}</div></div>
      <i class="ti ti-chevron-right muted"></i></div>`).join('')}
    <div class="row"><button class="btn" onclick="rescan()"><i class="ti ti-scan"></i> Scan another</button></div>
  </div>`;
}

/**
 * Nothing matched — which on a new install is the normal outcome, not a failure.
 * Offer to create the device there and then, with the code already filled in.
 */
async function scanUnknownHtml(r) {
  let sites = [];
  try { sites = await api('/sites'); } catch {}
  const i = r.interpreted || {};
  return `<div class="card" style="padding:16px">
    <h2 style="margin-bottom:4px">Not in the system yet</h2>
    <div class="small sec-muted" style="margin-bottom:12px">
      <span class="mono">${esc(r.code)}</span> was read as ${i.mac ? 'a MAC address' : 'a serial number'}.
      Add it now, or scan a different label.</div>
    <div class="grid2">
      <div class="fld"><label class="fl">Name</label>
        <input id="nsName" value="${esc(i.mac || i.serial || '')}" placeholder="what to call it"/></div>
      <div class="fld"><label class="fl">${i.mac ? 'MAC address' : 'Serial number'}</label>
        <input id="nsCode" class="mono" value="${esc(i.mac || i.serial || '')}" readonly style="background:var(--surface2)"/></div>
    </div>
    <div class="fld"><label class="fl">Put it at</label>
      <select id="nsSite" onchange="scanSiteChanged()">
        <option value="">Leave in stock for now</option>
        ${sites.map(s => `<option value="${s.id}">${esc(s.name)}${s.service_address ? ' — ' + esc(s.service_address) : ''}</option>`).join('')}
      </select></div>
    <div class="fld" id="nsUnitWrap" style="display:none"><label class="fl">Unit</label>
      <select id="nsUnit"><option value="">Whole building</option></select></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn primary" onclick="createScanned('${i.mac ? 'mac' : 'serial'}')"><i class="ti ti-plus"></i> Add this device</button>
      <button class="btn" onclick="rescan()"><i class="ti ti-scan"></i> Scan another</button>
    </div>
  </div>`;
}

function rescan() {
  $('#scanResult').innerHTML = '';
  const m = $('#scanManual'); if (m) m.value = '';
  if (window.isSecureContext || location.hostname === 'localhost') toggleScanner();
}

/** Load the units of the chosen site, so a tenant's hardware lands on the tenant. */
async function scanSiteChanged() {
  const id = $('#nsSite').value;
  const wrap = $('#nsUnitWrap'), sel = $('#nsUnit');
  if (!id) { wrap.style.display = 'none'; return; }
  try {
    const units = await api(`/sites/${id}/units`);
    sel.innerHTML = '<option value="">Whole building</option>'
      + units.map(u => `<option value="${u.id}">${esc(u.label)}${u.customer_name ? ' — ' + esc(u.customer_name) : ''}</option>`).join('');
    wrap.style.display = units.length ? '' : 'none';
  } catch { wrap.style.display = 'none'; }
}

async function createScanned(kind) {
  const name = ($('#nsName').value || '').trim();
  const code = ($('#nsCode').value || '').trim();
  if (!name) { toast('Give it a name'); return; }
  const siteId = $('#nsSite').value, unitId = $('#nsUnit') ? $('#nsUnit').value : '';
  try {
    const body = { name, status: 'Deployed' };
    body[kind] = code;
    if (siteId) { body.assigned_type = 'site'; body.assigned_site_id = Number(siteId); if (unitId) body.unit_id = Number(unitId); }
    const r = await api('/devices', { method: 'POST', body: JSON.stringify(body) });
    toast('Device added');
    location.hash = '#/device/' + r.id;
  } catch (e) { toast(e.message); }
}

// ---------- WireGuard ----------
//
// The point of this section is that nobody should have to SSH into the server to add a router.
// What it therefore has to make obvious is the one thing a person cannot otherwise see: whether
// the hub is actually reachable, and whether what is running on it matches what is in here.
// "Configured" and "applied" quietly drifting apart is the failure that wastes an afternoon.
async function wgStatus() {
  const el = $('#wgStatus');
  if (!el) return;
  try {
    const s = await api('/wireguard/status');
    if (!s.hub.available) {
      el.innerHTML = `<div class="err" style="margin-bottom:8px"><b>Hub not reachable.</b> ${esc(s.hub.reason || '')}</div>
        <div class="small sec-muted">Devices can still be provisioned — they just will not connect until the hub is set up.</div>`;
      return;
    }
    const sync = s.sync || {};
    const cap = s.capacity;
    el.innerHTML = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <span class="pill s-up">hub up on ${esc(s.hub.iface)}</span>
        ${sync.in_sync
          ? '<span class="pill s-up">in sync</span>'
          : `<span class="pill s-warn">${(sync.missing_on_hub || []).length} missing, ${(sync.stale_on_hub || []).length} stale — press Sync hub</span>`}
        <span class="tag">${s.devices} device${s.devices === 1 ? '' : 's'}</span>
        ${cap ? `<span class="tag">${cap.free} of ${cap.total} addresses free</span>` : ''}
      </div>
      <div class="small sec-muted">Hub ${esc(s.hub.address || '?')} on ${esc(s.subnet || 'no subnet yet')}${
        s.supernet ? ` · both overlays route inside ${esc(s.supernet)}` : ''}</div>
      ${(sync.missing_on_hub || []).length
        ? `<div class="small" style="color:var(--warning);margin-top:4px">Not on the hub yet: ${esc((sync.missing_on_hub || []).join(', '))}</div>` : ''}`;
  } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/**
 * Propose where WireGuard should live, given what ZeroTier already manages.
 *
 * Shown for approval rather than applied: this decides addressing for every device, and if it
 * moves an existing range then everything already provisioned has to be re-provisioned. That is
 * not something to do because someone pressed a button expecting a read-only action.
 */
async function wgPlan() {
  const out = $('#hubout');
  out.innerHTML = '<div class="box">Reading the ZeroTier network…</div>';
  try {
    const p = await api('/wireguard/plan');
    if (!p.ok) { out.innerHTML = `<div class="box"><div class="err">${esc(p.notes.join(' '))}</div></div>`; return; }
    out.innerHTML = `<div class="box">
      <div style="font-weight:500;margin-bottom:6px">Proposed plan</div>
      <div class="kv"><span>ZeroTier manages</span><span class="mono">${esc(p.zt_ranges.join(', ') || 'nothing found')}</span></div>
      <div class="kv"><span>WireGuard would use</span><span class="mono">${esc(p.wg_range)}</span></div>
      <div class="kv"><span>Both route inside</span><span class="mono">${esc(p.supernet)}</span></div>
      <div class="kv"><span>Read from</span><span>${esc(p.source)}</span></div>
      ${p.notes.map(n => `<div class="help">${esc(n)}</div>`).join('')}
      ${p.would_renumber
        ? `<div class="small" style="color:var(--danger);margin-top:8px"><b>This changes the existing range.</b>
             ${p.devices_affected} device(s) already have an address and would need re-provisioning.</div>` : ''}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn primary" onclick='wgApplyPlan(${JSON.stringify(JSON.stringify({ wg_range: p.wg_range, supernet: p.supernet, zt_ranges: p.zt_ranges }))})'>
          <i class="ti ti-check"></i> Use this plan</button>
        <button class="btn" onclick="$('#hubout').innerHTML=''">Cancel</button></div>
    </div>`;
  } catch (e) { out.innerHTML = `<div class="box"><div class="err">${esc(e.message)}</div></div>`; }
}

async function wgApplyPlan(json) {
  try {
    const body = typeof json === 'string' ? json : JSON.stringify(json);
    const r = await api('/wireguard/plan/apply', { method: 'POST', body });
    toast(`WireGuard will use ${r.wg_subnet}`);
    $('#hubout').innerHTML = `<div class="box">Saved. The hub is <span class="mono">${esc(r.hub_address)}</span>.
      Run <span class="mono">sudo bash /opt/netinv/deploy/wireguard-setup.sh</span> on the server once, then press Sync hub.</div>`;
    renderSettings();
  } catch (e) { toast(e.message); }
}

async function wgSync() {
  try {
    const r = await api('/wireguard/sync', { method: 'POST', body: '{}' });
    if (!r.ok) { toast(r.reason || 'Sync failed'); }
    else toast(`Hub updated: +${r.applied.added} ~${r.applied.updated} -${r.applied.removed}`);
    wgStatus();
  } catch (e) { toast(e.message); }
}

/**
 * Configure WireGuard on the router itself.
 *
 * The alternative — download a .conf and paste it into a terminal — is what "fully managed" was
 * meant to remove. Every step is reported, because a partial push leaves a router half-configured
 * and the useful question is always "which step failed".
 */
async function wgPush(id) {
  if (!confirm('Configure WireGuard on this router now?\n\nIt is reached over its current management address. RouterOS 7 or newer only.')) return;
  toast('Pushing to the router…');
  try {
    const r = await api(`/wireguard/devices/${id}/push`, { method: 'POST', body: '{}' });
    if (r.ok) { toast(`Configured ${r.iface} as ${r.address}`); renderDevice(id); return; }
    const failed = (r.steps || []).filter(s => !s.ok);
    alert(`The push did not complete.\n\n${r.error || ''}\n\n`
      + failed.map(s => `${s.step} → HTTP ${s.status}${s.detail ? ': ' + s.detail : ''}`).join('\n'));
  } catch (e) { toast(e.message); }
}

async function renderDiscovery(enable) {
  if (!isPriv()) return view().innerHTML = '<p>NOC/Admin only.</p>';
  if (typeof enable === 'boolean') { try { await api('/discovery/import', { method: 'POST', body: { enabled: enable } }); } catch (e) { toast(e.message); return; } }
  view().innerHTML = '<div class="head"><h1 style="flex:1">Discovery</h1><button class="btn" onclick="renderDiscovery()">Refresh</button></div><div id="overlayReview">Checking overlays…</div>';
  const panel = $('#overlayReview');
  let data, meta;
  try { [data, meta] = await Promise.all([api('/discovery'), api('/discovery/creds')]); }
  catch { panel.textContent = 'Could not read discovery state. Refresh to retry.'; return; }
  const { rows, unavailable, enabled, pending, added } = data;
  const creds = meta.creds || [];
  const credRows = creds.map(c => `<div class="row"><strong>${esc(c.label)}</strong>
      <span class="mono">${esc(c.username)}</span><span>${esc(c.platform || 'any platform')}</span>
      <span class="sec-muted small">${c.enabled ? (c.last_ok_at ? 'last worked ' + esc(c.last_ok_at) : 'never used') : 'disabled'}</span>
      <input type="password" id="np-${c.id}" placeholder="new password" style="width:150px"/>
      <button class="btn sm" onclick="editDiscoveryCred(${c.id})">Save</button>
      <button class="btn sm" onclick="delDiscoveryCred(${c.id})">Remove</button></div>`).join('');
  const candRows = rows.map(r => `<div class="row rowlink">
      <strong>${esc(r.overlay)}</strong>
      <span class="mono" style="overflow-wrap:anywhere;flex:1">${esc(r.address || 'no address')}</span>
      <button class="btn sm primary" onclick="enrollDiscovery('${esc(r.overlay)}','${esc(r.identity)}','${esc(r.address)}',this)">Enroll</button></div>`).join('');
  panel.innerHTML = `
    <div class="card"><div class="hd"><h2>Fleet logins · ${creds.length}</h2></div>
      <div class="help" style="padding:0 14px 8px">Tried in order against devices found on our overlays, stopping at the first that works.
        Stored encrypted; a password is never shown again after saving. A lockout or an unreachable device stops the attempt immediately.</div>
      ${credRows || '<div class="row sec-muted">No logins saved yet.</div>'}
      <div class="row" style="gap:8px;flex-wrap:wrap;padding:10px 14px">
        <input id="dcLabel" placeholder="Label (e.g. fleet-standard)" style="width:200px"/>
        <input id="dcUser" placeholder="Username (admin)" style="width:150px"/>
        <input id="dcPass" type="password" placeholder="Password" style="width:180px"/>
        <select id="dcPlat"><option value="">any platform</option><option value="routeros">MikroTik</option><option value="openwrt">OpenWrt</option></select>
        <button class="btn" onclick="addDiscoveryCred()">Add login</button></div></div>

    <div class="card"><div class="hd"><h2>Ready to assign · ${pending.length}</h2></div>
      ${pending.map(d => `<a class="row rowlink" href="#/device/${d.id}/edit"><strong>${esc(d.name)}</strong> · Edit and assign</a>`).join('') || '<div class="row sec-muted">Nothing waiting.</div>'}</div>

    <div class="card"><div class="hd"><h2>Found, not yet enrolled · ${rows.length}</h2></div>
      <div class="help" style="padding:0 14px 8px">Enroll identifies the device, authenticates with the logins above,
        installs the management SSH key, proves the KEY works on its own, then files it for assignment. Password access is left untouched.</div>
      ${candRows || '<div class="row sec-muted">Nothing new on either overlay.</div>'}</div>

    <div class="card"><div class="hd"><h2>Automatic import · ${enabled ? 'On' : 'Off'}</h2>
      <button class="btn ${enabled ? '' : 'primary'}" onclick="renderDiscovery(${!enabled})">${enabled ? 'Turn off' : 'Turn on'}</button></div>
      <div class="help" style="padding:0 14px 12px">Every 10 minutes, list eligible members as unassigned stock. Discovery only — it never logs in by itself.
        ${added ? 'Last run added ' + added + '.' : ''}</div>
      ${unavailable.length ? '<div class="row sec-muted">Unavailable or not configured: ' + esc(unavailable.join(', ')) + '</div>' : ''}</div>`;
}

async function addDiscoveryCred() {
  const body = { label: $('#dcLabel').value.trim(), username: $('#dcUser').value.trim() || 'admin',
    password: $('#dcPass').value, platform: $('#dcPlat').value || null };
  if (!body.password) return toast('Enter the password');
  try { await api('/discovery/creds', { method: 'POST', body }); toast('Login saved'); renderDiscovery(); }
  catch (e) { toast(e.message); }
}

// Update an entry in place. The password box is deliberately blank: the API never returns stored
// passwords, so saving with it empty must mean "leave the password as it is".
async function editDiscoveryCred(id) {
  const el = $('#np-' + id);
  const body = {};
  if (el && el.value) body.password = el.value;
  if (!body.password) return toast('Type the new password first');
  try {
    await api('/discovery/creds/' + id, { method: 'PUT', body });
    toast('Password updated');
    renderDiscovery();
  } catch (e) { toast(e.message); }
}

async function delDiscoveryCred(id) {
  if (!confirm('Remove this login from the list?')) return;
  try { await api('/discovery/creds/' + id, { method: 'DELETE' }); renderDiscovery(); } catch (e) { toast(e.message); }
}

async function enrollDiscovery(overlay, identity, address, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Enrolling…'; }
  try {
    const r = await api('/discovery/enroll', { method: 'POST', body: { overlay, identity, address } });
    // Report the step that stopped it, not just "failed" — the operator needs to know whether to
    // look at credentials, reachability or the key.
    const bad = (r.steps || []).find(s => !s.ok);
    toast(r.ok
      ? (r.matched ? 'Key installed on an existing device (' + r.matched + ' match); its details were kept'
                   : 'Enrolled and filed for assignment')
      : 'Not enrolled: ' + (bad ? bad.step + ' — ' + bad.detail : 'unknown'));
    renderDiscovery();
  } catch (e) { toast(e.message); if (btn) { btn.disabled = false; btn.textContent = 'Enroll'; } }
}
