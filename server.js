// Network Inventory & Management Platform — API + static server (testing build)
// FIRST import, on purpose: with DEMO_MODE=1 it closes every outbound connection except loopback
// before any other module is loaded. See lib/demoguard.js.
import { reconcileRouterOSBlocklist } from './lib/routeros-blocklist.js';
import { filterBlocklist, normaliseAllow } from './lib/blocklist-allow.js';
import { DEMO } from './lib/demoguard.js';
import express from 'express';
import { pollGps, ensureOpenWrtCompliance } from './lib/openwrt-gps.js';
import { observedBilling } from './lib/carrier-observation.js';
import { extractLanAddress, normaliseDns, isPrivateV4, maskToBits, fleetDefaults } from './lib/defaultconfig/fleet.js';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, sep } from 'node:path';
import { readFileSync, writeFileSync, createReadStream, existsSync, statSync, unlinkSync, copyFileSync } from 'node:fs';
import { randomUUID, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { db, initSchema, migrate, isEmpty, seed, backfillCustomers, backfillAccountCustomers, UPLOADS_DIR, BACKUPS_DIR, PACKAGES_DIR } from './db.js';
import { createFileStore } from './lib/filestore.js';
import { migrateFilesIntoRecordDirs, migrateBackupsIntoDeviceDirs } from './lib/filemigrate.js';

/**
 * Files on disk, grouped by the record they belong to.
 *
 * Every read goes through files.resolveStored(), which proves the resolved path sits inside the
 * uploads root before anything opens it. Stored values now contain components derived from record
 * names, so that check is not ceremony: it is the thing standing between a bad row and
 * ../../etc/passwd.
 */
const files = createFileStore(UPLOADS_DIR);
// Router config backups get the same treatment in their own root: backups/device/<id>-<name>/backups/.
// A separate root because backups are pruned on a schedule and sit on their own volume in some
// deployments; the same path-safety rules apply.
const backupFiles = createFileStore(BACKUPS_DIR);

/**
 * The record's own name, for the readable half of its directory.
 *
 * Only ever a label: the directory is found by its id, so a name that is missing, changed, or full
 * of punctuation costs nothing. Never allowed to throw — a failure to look up a name must not stop
 * a file being saved.
 */
function parentDisplayName(type, id) {
  const table = {
    customer: 'customers', site: 'sites', pop: 'pops',
    cable: 'fiber_cables', splice: 'fiber_splices', structure: 'fiber_structures',
    route: 'fiber_routes', device: 'devices', vendor: 'upstream_providers'
  }[type];
  if (!table || !id) return '';
  try { const r = db.prepare(`SELECT name FROM ${table} WHERE id=?`).get(id); return r ? r.name : ''; }
  catch { return ''; }
}
import { importModelCatalog } from './model-catalog.js';
import { createSession, destroySession, userForToken, parseCookies, setSessionCookie, clearSessionCookie, pruneSessions,
         createApiToken, userForApiToken, listApiTokens, revokeApiToken, allApiTokens } from './auth.js';
import { hashPassword, verifyPassword } from './hash.js';
// deviceConfig and serverPeerStanza left with the route that used them, in domains/wireguard.js.
import { wgKeypair } from './wg.js';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import nodemailer from 'nodemailer';
import { r2, todayStr, esc2, normPhone, clientIp, contentDisposition, isTimeZone, setBusinessTimeZone } from './lib/core.js';
import { normalizeDueDay, normalizeBool, normalizeMac, normalizeMoney, normalizePlan, normalizeName } from './lib/normalize.js';
import registerBilling from './domains/billing.js';
import registerSupport from './domains/support.js';
import registerNetwork from './domains/network.js';
import registerFiber from './domains/fiber.js';
import registerSearch from './domains/search.js';
import registerLocate from './domains/locate.js';
import registerImportWizard from './domains/importwiz.js';
import registerMobile from './domains/mobile.js';
import registerWireguard from './domains/wireguard.js';
// One-command onboarding. Registered after WireGuard so the hub helpers it relies on exist.
import registerOnboard from './domains/onboard.js';
import registerDocuments from './domains/documents.js';
import registerMail from './domains/mail.js';
import registerVendors from './domains/vendors.js';
import registerHealth from './domains/health.js';
import registerSuspension from './domains/suspension.js';
import registerMaintenance from './domains/maintenance.js';
import registerMonitoring from './domains/monitoring.js';
import { demoGate, registerDemo, registerShapeExport, startDemoTraffic, DEMO_INFO } from './domains/demo.js';
import { populateDemo } from './lib/demodata.js';
import { addressKey, unitFromAddress } from './lib/address.js';
import { PLATFORMS, platformOf, capMap, capsFor, driverFor, guessPlatform, assertContactable } from './lib/drivers/index.js';
import { sshExec, setFallbackCredentials, fallbackStatus } from './lib/sshexec.js';
import { defaultKeyPath, loadKey, generateKey, isPublicKey } from './lib/mgmtkey.js';
import { defaultBoxPath } from './lib/secretbox.js';
import { probeDevice } from './lib/probe.js';
import { agentFor } from './lib/routersocket.js';

//
// Requests to a router share one long-lived socket (lib/routersocket.js). RouterOS books a `/user
// active` entry per REST connection and never clears it when the client hangs up, so a connection
// per request leaks a permanent session per request — unfixable afterwards, because the device
// refuses to remove those rows.
//
// HTTP(S) JSON request with a timeout; https tolerates self-signed certs (RouterOS). Returns {status, body}.
function reqJson(mod, urlStr, opts = {}) {
  const { headers = {}, method = 'GET', body = null, timeoutMs = 12000, agent = agentFor(mod) } = opts;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(e); }
    const payload = body ? JSON.stringify(body) : null;
    const h = Object.assign({}, headers);
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    const o = { hostname: u.hostname, port: u.port || (mod === https ? 443 : 80), path: u.pathname + u.search, method, headers: h, timeout: timeoutMs, agent };
    if (mod === https) o.rejectUnauthorized = false;
    const req = mod.request(o, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
// RouterOS REST: try HTTPS (www-ssl), fall back to HTTP (www) if the TLS port refuses.
async function restReq(addr, path, opts = {}) {
  try { return await reqJson(https, `https://${addr}${path}`, opts); }
  catch (e) {
    if (['ECONNREFUSED', 'EPROTO', 'ECONNRESET'].includes(e.code)) return await reqJson(http, `http://${addr}${path}`, opts);
    throw e;
  }
}
// Is an IPv4 address public (not private / CGNAT / loopback / link-local / multicast)?
function isPublicV4(ip) {
  const o = String(ip).split('.').map(Number);
  if (o.length !== 4 || o.some(n => isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = o;
  if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  return true;
}
function extractIp(msg) {
  const m = String(msg).match(/from (\d{1,3}(?:\.\d{1,3}){3})/i) || String(msg).match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  return m ? m[1] : null;
}
// Read a device's log, pull failed-login source IPs into the central blocklist. Returns # IPs seen.
// Minimum failed-login hits before an auto-harvested IP is pushed to routers (manual adds always push)
const blocklistMinHits = () => {
  const v = (db.prepare("SELECT value FROM settings WHERE key='blocklist_min_hits'").get() || {}).value;
  const n = parseInt(v, 10);
  return (Number.isFinite(n) && n > 0) ? n : 1;
};
// Our own addresses/ranges, never pushed to a router. Read fresh each time so an edit in Settings
// takes effect on the next push without a restart.
const allowEntries = () => normaliseAllow(db.prepare('SELECT ip FROM blocklist_allow ORDER BY ip').all().map(r => r.ip));
const activeBlockIps = () => {
  const min = blocklistMinHits();
  const raw = db.prepare("SELECT ip FROM blocklist WHERE active=1 AND (source='manual' OR hits>=?) ORDER BY ip").all(min).map(r => r.ip);
  // Subtract our own allowlist before anything leaves for a router.
  return filterBlocklist(raw, allowEntries()).ips;
};
// What the allowlist is currently holding back, for the UI to show why an IP is not being pushed.
const heldByAllow = () => {
  const min = blocklistMinHits();
  const raw = db.prepare("SELECT ip FROM blocklist WHERE active=1 AND (source='manual' OR hits>=?) ORDER BY ip").all(min).map(r => r.ip);
  return filterBlocklist(raw, allowEntries()).held;
};
/**
 * Failed-login lines in an OpenWrt log: dropbear (SSH) and LuCI/rpcd. Exported shape matches the
 * RouterOS harvest: { ip: count }.
 */
function openwrtFailedLogins(lines) {
  const counts = {};
  for (const e of lines || []) {
    const msg = e.message || '';
    if (/bad password attempt|login attempt for nonexistent user|failed login|authentication fail|exit before auth/i.test(msg)) {
      const ip = extractIp(msg);
      if (ip && isPublicV4(ip)) counts[ip] = (counts[ip] || 0) + 1;
    }
  }
  return counts;
}
async function harvestThreats(d) {
  if (platformOf(d) === 'openwrt') {
    const driver = await driverFor(d, { sshExec });
    const counts = openwrtFailedLogins(await driver.log({ lines: 400 }));
    const up = db.prepare("INSERT INTO blocklist (ip,reason,hits,source) VALUES (?,?,?,?) ON CONFLICT(ip) DO UPDATE SET hits=MAX(hits,?), last_seen=datetime('now'), source=excluded.source");
    for (const [ip, c] of Object.entries(counts)) up.run(ip, 'failed login', c, d.name, c);
    return Object.keys(counts).length;
  }
  const H = rosHeaders(d);
  const r = await restReq(d.mgmt_address, '/rest/log', { headers: H, timeoutMs: 7000 });
  if (r.status >= 400) return 0;
  let logs; try { logs = JSON.parse(r.body); } catch { return 0; }
  if (!Array.isArray(logs)) return 0;
  const counts = {};
  for (const e of logs) {
    const msg = e.message || '';
    if (/login failure|authentication failed|invalid user/i.test(msg)) {
      const ip = extractIp(msg);
      if (ip && isPublicV4(ip)) counts[ip] = (counts[ip] || 0) + 1;
    }
  }
  const upsert = db.prepare("INSERT INTO blocklist (ip,reason,hits,source) VALUES (?,?,?,?) ON CONFLICT(ip) DO UPDATE SET hits=MAX(hits,?), last_seen=datetime('now'), source=excluded.source");
  for (const [ip, c] of Object.entries(counts)) upsert.run(ip, 'failed login', c, d.name, c);
  return Object.keys(counts).length;
}
// Push the active blocklist to one device: reconcile its netinv-blocklist address-list + ensure an input drop rule.
async function pushBlocklistToDevice(d, {limit=Infinity}={}) {
  // OpenWrt: an ipset and one drop rule, staged in UCI and applied with rollback.
  if (platformOf(d) === 'openwrt') {
    const driver = await driverFor(d, { sshExec });
    const r = await driver.pushBlocklist(activeBlockIps());
    if (!r.ok) return { added: 0, removed: 0, total: r.total || 0, error: r.error };
    return { added: r.changed ? r.total : 0, removed: 0, total: r.total, ruleAdded: r.changed, unchanged: !!r.unchanged };
  }
  const H = rosHeaders(d);
  const api = (path, method = 'GET', body) => restReq(d.mgmt_address, path, { headers: H, method, ...(body !== undefined ? { body } : {}) });
  return reconcileRouterOSBlocklist(api, activeBlockIps(), { limit });
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

// Reject malformed percent-encoding before anything tries to decode it. Internet scanners
// probe constantly with junk like '/.env.local.txt%85'; without this, serve-static (and any
// route with a :param) throws a URIError and dumps a stack trace per hit, burying real errors
// in the log. Answer 400 quietly instead. Must be first so it covers every route.
app.use((req, res, next) => {
  try { decodeURIComponent(req.path); return next(); }
  catch { return res.status(400).type('text/plain').send('Bad Request'); }
});
// Demo: refuse the few changes a visitor must not make, and every inbound webhook, before any
// route (including the raw-body ones just below) can see the request.
if (DEMO) app.use(demoGate);

// Stripe webhook needs the RAW body for signature verification, so it registers before the JSON parser
// handler lives in domains/billing.js; resolved at request time via ctx (registration must stay here,
// ahead of the JSON parser, because Stripe signs the raw body)
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => ctx.jobs.stripeWebhook(req, res));
// Telnyx signs the RAW request body (Ed25519), so it too must precede the JSON parser
app.post('/inbound/telnyx/:secret', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => ctx.jobs.inboundTelnyx(req, res));
// Meta signs the RAW body too (HMAC-SHA256 over the exact bytes), so this must also precede the
// JSON parser. The GET is Meta's one-time verification handshake and carries no body at all.
app.get('/inbound/whatsapp/:secret', (req, res) => ctx.jobs.inboundMetaWhatsApp(req, res));
app.post('/inbound/whatsapp/:secret', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => ctx.jobs.inboundMetaWhatsApp(req, res));
app.use(express.json({ limit: '60mb' })); // raised so base64 note attachments + .npk package uploads fit
app.use(express.urlencoded({ extended: false, limit: '10mb' })); // Twilio + Mailgun inbound post form-encoded

// First-run: create schema + seed if empty
initSchema();
migrate();
// The demo fills itself with its own made-up company below, once the model catalog is loaded.
if (isEmpty() && !DEMO) { seed(); console.log('Database seeded on first run.'); }
backfillCustomers();
backfillAccountCustomers();
{ const n = importModelCatalog(db); if (n) console.log(`Model catalog: added ${n} device model(s).`); }
if (DEMO && isEmpty()) { populateDemo(db, { hashPassword }); console.log('Demo: generated a fresh demo company.'); }

// Group existing uploads under the record they belong to. Safe to run on every start: a stored
// value that already contains a slash is skipped, so the second run does nothing.
{
  const r = migrateFilesIntoRecordDirs(db, files, UPLOADS_DIR);
  if (r.moved) console.log(`Files: moved ${r.moved} into per-record directories` +
    (r.orphaned ? `, ${r.orphaned} left flat (their record is gone)` : ''));
  if (r.collisions.length) console.warn(`Files: ${r.collisions.length} left in place — something was already at the destination`);
  for (const e of r.errors) console.warn('Files:', e.table, e.error);
  const b = migrateBackupsIntoDeviceDirs(db, backupFiles, BACKUPS_DIR);
  if (b.moved) console.log(`Backups: moved ${b.moved} into per-device directories`);
  for (const e of b.errors) console.warn('Backups:', e.error);
}

/**
 * A stamp identifying exactly which build is running.
 *
 * Without this there is no way to tell whether a device is running the code you just deployed or
 * a cached copy from an hour ago — which turns every "it still does not work" into guesswork.
 * Derived from the size and mtime of the files the browser actually loads, so it changes whenever
 * they do and needs nothing added to the deploy.
 */
const APP_BUILD = (() => {
  try {
    const files = ['public/app.js', 'public/barcode.js', 'public/styles.css', 'public/sw.js', 'public/index.html'];
    let h = 0;
    for (const f of files) {
      const st = statSync(join(__dirname, f));
      const key = `${f}:${st.size}:${Math.floor(st.mtimeMs)}`;
      for (let i = 0; i < key.length; i++) h = (Math.imul(31, h) + key.charCodeAt(i)) | 0;
    }
    return (h >>> 0).toString(36);
  } catch { return 'dev'; }
})();

// ---- helpers ----
const N = (v, d = null) => (v === undefined ? d : v); // null-coalesce for SQLite binding
// Shared with the spreadsheet importer, so a due day typed into the form and one read out of
// a sheet end up stored the same way.
const dueDay = v => (v === undefined ? null : normalizeDueDay(v));
const boolFlag = v => (v === undefined ? null : normalizeBool(v));
const PRIV = new Set(['noc', 'admin']);
const role = (req) => (req.user ? req.user.role : 'support');
const isPriv = (req) => PRIV.has(role(req));
const NOC_CREDS = ['admin_password','factory_password','factory_wifi_password','acct_pin','acct_portal_username','acct_portal_password','acct_passphrase'];
const TECH_CREDS = ['tech_username','tech_password'];
const ALL_CREDS = [...NOC_CREDS, ...TECH_CREDS];

function audit(req, action, target, details='') {
  // Router-originated events (provisioning fetch/ack/miss) pass a synthetic { user: { email } } with no
  // role. role() then returned undefined, the insert threw, and every caller wraps audit in a
  // try/catch — so for its whole life the platform silently recorded NO provisioning events at all.
  // Measured 2026-12-08: zero provision_* rows while nginx showed the fetches and acks. Default the
  // role and coerce details so the insert cannot fail on shape.
  const r = (req && req.user && req.user.role) || (req && req.user && String(req.user.email || '').startsWith('router:') ? 'router' : 'system');
  db.prepare('INSERT INTO audit_log (actor, role, action, target, details) VALUES (?,?,?,?,?)')
    .run((req && req.user && req.user.email) || 'system', r, String(action), String(target), String(details ?? ''));
}

// ---- auth: login / logout (no session required) ----
// Brute-force throttle for the internet-facing logins. In-memory sliding window keyed by IP+identifier.
const _loginHits = new Map();
function loginThrottle(req, key, { max = 8, windowMs = 15 * 60 * 1000 } = {}) {
  const ip = clientIp(req);
  const k = ip + '|' + key; const now = Date.now();
  const hits = (_loginHits.get(k) || []).filter(t => now - t < windowMs);
  if (_loginHits.size > 5000) _loginHits.clear(); // crude cap so it can't grow unbounded
  if (hits.length >= max) { _loginHits.set(k, hits); return Math.ceil((windowMs - (now - hits[0])) / 60000); }
  hits.push(now); _loginHits.set(k, hits); return 0;
}
const loginSucceeded = (req, key) => { _loginHits.delete(clientIp(req) + '|' + key); };
app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const ident = (email || '').toLowerCase().trim();
  const wait = loginThrottle(req, 'staff:' + ident);
  if (wait) return res.status(429).json({ error: `Too many attempts — try again in ${wait} minute(s)` });
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(ident);
  if (!u || !verifyPassword(password, u.password_hash)) return res.status(401).json({ error: 'Invalid email or password' });
  loginSucceeded(req, 'staff:' + ident);
  const token = createSession(u.id);
  setSessionCookie(res, token);
  db.prepare('INSERT INTO audit_log (actor, role, action, target, details) VALUES (?,?,?,?,?)').run(u.email, u.role, 'login', 'user#' + u.id, '');
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req).sid;
  destroySession(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

// The build id, before the auth gate: the page shows it on the login screen too, and it is not
// sensitive — it is a hash of file sizes.
// In the demo it also carries the demo sign-in, which the login page offers to fill in.
app.get('/api/build', (req, res) => res.json(DEMO ? { build: APP_BUILD, demo: DEMO_INFO } : { build: APP_BUILD }));

// The signing routes, listed here rather than in domains/documents.js on purpose: which paths skip
// authentication is a property of the application's security boundary, and it should be readable in
// one place next to the middleware that enforces it, not discovered by reading a domain module.
const SIGNING_PATHS = new Set(['/sign/open', '/sign/consent', '/sign/submit', '/sign/decline', '/sign/pdf', '/sign/form-preview']);

// ---- require auth for everything else under /api ----
//
// Two ways in: the browser's session cookie, or a device token in an Authorization header for the
// phone and tablet apps. The bearer path is checked first because a request that bothers to send
// one means it, and because a cookie may also be present in a WebView.
//
// req.authVia records which was used. That matters: a token sits on a device that can be lost or
// stolen, so it is deliberately not allowed to do everything a signed-in browser can.
app.use('/api', (req, res, next) => {
  // How a device gets its token in the first place, so it cannot require one. It carries its own
  // password check and the same throttle as the web login. Matched exactly — a prefix test here
  // would open anything beginning with those characters.
  if (req.path === '/m/session') return next();

  // Document signing. A customer or a rooftop lessor has no account here and never will, so these
  // routes authenticate with the single-use token from their emailed link instead of a session.
  //
  // Matched EXACTLY, against a fixed set, for the reason given above: a startsWith('/sign') test
  // would also unauthenticate any future route whose path merely begins with those characters.
  // Each of these verifies the token itself and refuses to do anything without a valid one.
  if (SIGNING_PATHS.has(req.path)) return next();

  const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (bearer) {
    const u = userForApiToken(bearer[1].trim(), clientIp(req));
    if (!u) return res.status(401).json({ error: 'Invalid or revoked device token' });
    req.user = u; req.authVia = 'token';
    return next();
  }
  const u = userForToken(parseCookies(req).sid);
  if (!u) return res.status(401).json({ error: 'auth required' });
  req.user = u; req.authVia = 'cookie';
  next();
});

/**
 * Refuse anything a stolen device must not be able to do.
 *
 * A device token grants the user's normal role, which is right for daily work. But it should not
 * be able to widen its own reach: minting more tokens, editing users, or changing a password would
 * turn one lost phone into permanent access that revoking the phone no longer removes. Those stay
 * cookie-only, so they need someone at a browser who knows the password.
 */
const requireCookieAuth = (req, res, next) => req.authVia === 'token'
  ? res.status(403).json({ error: 'Not available to a device app — sign in on the web for this' })
  : next();

const requireAdmin = (req, res, next) => (req.user && req.user.role === 'admin') ? next() : res.status(403).json({ error: 'Admin only' });
const requireNoc = (req, res, next) => (req.user && ['noc', 'admin'].includes(req.user.role)) ? next() : res.status(403).json({ error: 'NOC/Admin only' });

app.get('/api/me', (req, res) => res.json(req.user));

// ---- device tokens for the phone / tablet apps ----
//
// All cookie-only: issuing and revoking are exactly the operations a stolen device must not reach.
// A person manages their own tokens; an admin can see and revoke everyone's, because the point of
// the feature is being able to kill a device belonging to someone who has left or lost it.
app.get('/api/tokens', requireCookieAuth, (req, res) => res.json(listApiTokens(req.user.id)));

app.post('/api/tokens', requireCookieAuth, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Give the device a name you will recognise' });
  if (listApiTokens(req.user.id).filter(t => !t.revoked_at).length >= 10)
    return res.status(409).json({ error: 'You already have 10 active device tokens — revoke one first' });
  const platform = ['ios', 'ipados', 'web', 'other'].includes(b.platform) ? b.platform : 'other';
  const days = Number(b.expires_days);
  const expiresAt = Number.isFinite(days) && days > 0
    ? new Date(Date.now() + days * 86400000).toISOString() : null;
  const { id, token } = createApiToken(req.user.id, { name, platform, expiresAt });
  audit(req, 'token_issue', 'api_token#' + id, name);
  // The only time the token is ever readable. There is no endpoint that can show it again.
  res.json({ id, name, platform, expires_at: expiresAt, token });
});

app.delete('/api/tokens/:id', requireCookieAuth, (req, res) => {
  // Admins may revoke anyone's; everyone else only their own.
  const changed = revokeApiToken(Number(req.params.id), req.user.role === 'admin' ? null : req.user.id);
  if (!changed) return res.status(404).json({ error: 'No such active token' });
  audit(req, 'token_revoke', 'api_token#' + req.params.id, '');
  res.json({ ok: true });
});

app.get('/api/tokens/all', requireCookieAuth, requireAdmin, (req, res) => res.json(allApiTokens()));

// ---- users (admin only) ----
const VALID_ROLES = ['admin', 'noc', 'field', 'support'];
app.get('/api/users', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT id, name, email, role, active, created_at FROM users ORDER BY name').all());
});
app.post('/api/users', requireCookieAuth, requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!b.email || !b.password) return res.status(400).json({ error: 'Email and password required' });
  if (!VALID_ROLES.includes(b.role)) return res.status(400).json({ error: 'Invalid role' });
  const exists = db.prepare('SELECT id FROM users WHERE email=?').get(b.email.toLowerCase().trim());
  if (exists) return res.status(409).json({ error: 'Email already in use' });
  const info = db.prepare('INSERT INTO users (name,email,password_hash,role,active) VALUES (?,?,?,?,?)')
    .run(N(b.name), b.email.toLowerCase().trim(), hashPassword(b.password), b.role, b.active === 0 ? 0 : 1);
  audit(req, 'create', 'user#' + info.lastInsertRowid, b.email);
  res.json({ id: info.lastInsertRowid });
});
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Active admins other than `exceptId`. The platform must never be left with nobody who can manage users. */
const otherActiveAdmins = (exceptId) =>
  db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id<>?").get(Number(exceptId)).n;

/**
 * Edit a user: name, EMAIL, role, password, active.
 *
 * Email used to be read-only, which left the seeded admin@geekitek.test impossible to turn into a
 * real person's account. It can change now; it must stay unique, because it is the sign-in name.
 *
 * Three guards, all about not locking the company out of its own system:
 *   * you cannot deactivate yourself (you would be signed out mid-edit with no way back);
 *   * the last active admin cannot be deactivated or demoted;
 *   * deactivating someone ends their sessions immediately rather than whenever the cookie expires.
 */
app.put('/api/users/:id', requireCookieAuth, requireAdmin, (req, res) => {
  const b = req.body || {};
  const ex = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  if (b.role && !VALID_ROLES.includes(b.role)) return res.status(400).json({ error: 'Invalid role' });

  let email = ex.email;
  if (b.email !== undefined && String(b.email).trim().toLowerCase() !== ex.email) {
    email = String(b.email).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'That is not a valid email address' });
    const taken = db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(email, ex.id);
    if (taken) return res.status(409).json({ error: 'Another user already signs in with that email' });
  }
  const role = b.role || ex.role;
  const active = b.active === undefined ? ex.active : (b.active && b.active !== '0' ? 1 : 0);
  const self = Number(ex.id) === Number(req.user.id);
  if (self && !active) return res.status(400).json({ error: 'You cannot deactivate your own account' });
  if (ex.role === 'admin' && ex.active && (role !== 'admin' || !active) && otherActiveAdmins(ex.id) === 0) {
    return res.status(400).json({ error: 'This is the only active admin. Make someone else an admin first.' });
  }

  db.prepare('UPDATE users SET name=?, email=?, role=?, active=? WHERE id=?')
    .run(N(b.name, ex.name), email, role, active, ex.id);
  if (b.password) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(b.password), ex.id);
  // Deactivated or given a new password: every existing sign-in for that account ends now. A reset
  // password that leaves an attacker's old session running has not reset anything.
  if ((ex.active && !active) || (b.password && !self)) db.prepare('DELETE FROM sessions WHERE user_id=?').run(ex.id);

  const changes = [];
  if (email !== ex.email) changes.push(`email ${ex.email} → ${email}`);
  if (role !== ex.role) changes.push(`role ${ex.role} → ${role}`);
  if (active !== ex.active) changes.push(active ? 'reactivated' : 'deactivated');
  if (b.password) changes.push('password reset');
  audit(req, active !== ex.active && !active ? 'archive' : 'edit', 'user#' + ex.id, `${ex.email}${changes.length ? ': ' + changes.join(', ') : ''}`);
  res.json({ ok: true });
});

// Removing a user DEACTIVATES them. Their name is on the audit log, on documents they sent and on
// changes they made; deleting the row would leave all of that pointing at nobody. Same rule as every
// other business record — and a deactivated account can be switched back on.
app.delete('/api/users/:id', requireCookieAuth, requireAdmin, (req, res) => {
  const ex = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  if (Number(ex.id) === Number(req.user.id)) return res.status(400).json({ error: 'You cannot deactivate your own account' });
  if (ex.role === 'admin' && ex.active && otherActiveAdmins(ex.id) === 0) return res.status(400).json({ error: 'This is the only active admin. Make someone else an admin first.' });
  db.prepare('UPDATE users SET active=0 WHERE id=?').run(ex.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(ex.id);
  audit(req, 'archive', 'user#' + ex.id, `${ex.email}: deactivated`);
  res.json({ ok: true, deactivated: true });
});

// ---- device model catalog (NOC/Admin manage) ----
app.get('/api/models', (req, res) => {
  res.json(db.prepare('SELECT * FROM device_models ORDER BY manufacturer, model').all());
});
app.post('/api/models', requireNoc, (req, res) => {
  const b = req.body || {};
  if (!b.manufacturer || !b.model) return res.status(400).json({ error: 'Manufacturer and model required' });
  const info = db.prepare('INSERT INTO device_models (manufacturer, model, device_type, has_wifi, has_cellular) VALUES (?,?,?,?,?)')
    .run(N(b.manufacturer), N(b.model), N(b.device_type), b.has_wifi ? 1 : 0, b.has_cellular ? 1 : 0);
  audit(req, 'create', 'model#' + info.lastInsertRowid, b.manufacturer + ' ' + b.model);
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/models/:id', requireNoc, (req, res) => {
  const b = req.body || {};
  const ex = db.prepare('SELECT * FROM device_models WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  db.prepare('UPDATE device_models SET manufacturer=?, model=?, device_type=?, has_wifi=?, has_cellular=? WHERE id=?')
    .run(N(b.manufacturer, ex.manufacturer), N(b.model, ex.model), N(b.device_type, ex.device_type), b.has_wifi ? 1 : 0, b.has_cellular ? 1 : 0, req.params.id);
  audit(req, 'edit', 'model#' + req.params.id, b.manufacturer + ' ' + b.model);
  res.json({ ok: true });
});
app.delete('/api/models/:id', requireNoc, (req, res) => {
  const inUse = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE model_id=?').get(req.params.id);
  if (inUse.n > 0) return res.status(409).json({ error: `In use by ${inUse.n} device(s)` });
  db.prepare('DELETE FROM device_models WHERE id=?').run(req.params.id);
  audit(req, 'delete', 'model#' + req.params.id);
  res.json({ ok: true });
});

// ---- management overlay settings + provisioning (NOC/Admin) ----
const getSetting = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : null; };
setBusinessTimeZone(getSetting('time_zone'));   // what "today" means, app-wide (lib/core.js todayStr)
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v == null ? '' : v);
// Send email via the configured SMTP server (no-op if not configured). Never throws to the caller.
async function sendMail({ to, subject, text, html, replyTo, headers, attachments }) {
  const host = getSetting('smtp_host'), from = getSetting('mail_from');
  if (!host || !from || !to) return false;
  const tx = nodemailer.createTransport({
    host, port: parseInt(getSetting('smtp_port'), 10) || 587, secure: getSetting('smtp_secure') === '1',
    auth: getSetting('smtp_user') ? { user: getSetting('smtp_user'), pass: getSetting('smtp_pass') || '' } : undefined
  });
  const info = await tx.sendMail({ from, to, subject, text, html, replyTo, headers, attachments });
  return info && info.messageId ? info.messageId : true;
}
const mailSafe = (opts) => { sendMail(opts).catch(e => console.warn('email send failed:', e.message)); };

/**
 * What the live fleet reports for its LAN side. Used to suggest (never impose) the LAN defaults
 * for a newly generated config. Archived devices are excluded, like everywhere else.
 */
function fleetLanDefaults() {
  const rows = db.prepare(`SELECT lan_address, dns_servers FROM devices
    WHERE archived_at IS NULL AND (lan_address IS NOT NULL OR dns_servers IS NOT NULL)`).all();
  return fleetDefaults(rows);
}


// ---- management SSH key: the server's own way into every router when passwords fail ----
const MGMT_KEY_PATH = process.env.MGMT_SSH_KEY || defaultKeyPath(process.env.DB_PATH || join(__dirname, 'data.db'));
// Fleet credential list is sealed with a key beside the database, never inside it.
const SECRETBOX_PATH = process.env.SECRETBOX_KEY || defaultBoxPath(process.env.DB_PATH || join(__dirname, 'data.db'));
let mgmtKey = null;
function refreshSshFallbacks() {
  try { mgmtKey = loadKey(MGMT_KEY_PATH); } catch (e) { console.warn('management SSH key unreadable:', e.message); mgmtKey = null; }
  if (mgmtKey && getSetting('mgmt_ssh_pubkey') !== mgmtKey.publicKey) setSetting('mgmt_ssh_pubkey', mgmtKey.publicKey);
  setFallbackCredentials({ privateKey: mgmtKey ? mgmtKey.privateKey : null, password: getSetting('prov_admin_password') || null });
}
refreshSshFallbacks();
// Generating is explicit, not automatic at boot: every router carries the public half, so a key that
// silently changed on a restart would lock the server out of the whole fleet. Replacing one keeps the
// old pair as *.previous on disk.
app.post('/api/settings/mgmt-ssh-key/generate', requireAdmin, async (req, res) => {
  const replacing = !!mgmtKey;
  if (replacing && !(req.body && req.body.confirm === 'replace')) {
    return res.status(409).json({ error: 'A management key already exists and routers trust it. Replacing it locks the server out of any router that has not been given the new key. Send confirm="replace" to proceed.' });
  }
  try {
    const k = await generateKey(MGMT_KEY_PATH, 'netinv-management@' + (getSetting('public_base_url') || 'server').replace(/^https?:\/\//, '').replace(/[^\w.-]/g, ''));
    setSetting('mgmt_ssh_pubkey', k.publicKey);
    refreshSshFallbacks();
    audit(req, 'edit', 'settings', replacing ? 'replaced management SSH key' : 'generated management SSH key');
    res.json({ ok: true, public_key: k.publicKey, replaced: replacing });
  } catch (e) { res.status(500).json({ error: 'Could not generate the key: ' + e.message }); }
});

app.get('/api/settings', requireNoc, (req, res) => {
  res.json({
    time_zone: getSetting('time_zone') || '',
    zt_network_id: getSetting('zt_network_id') || '',
    wg_endpoint: getSetting('wg_endpoint') || '',
    wg_subnet: getSetting('wg_subnet') || '',
    wg_dns: getSetting('wg_dns') || '',
    wg_server_pub: getSetting('wg_server_pub') || '',
    backup_upload_base: getSetting('backup_upload_base') || '',
    backup_enable_ssh: getSetting('backup_enable_ssh') !== '0',
    gnss_enable_on_boot: getSetting('gnss_enable_on_boot') !== '0',
    mgmt_overlay_cidr: getSetting('mgmt_overlay_cidr') || '',
    public_base_url: getSetting('public_base_url') || '',
    prov_lan_address: getSetting('prov_lan_address') || '',
    prov_dns_servers: getSetting('prov_dns_servers') || '',
    // What the fleet actually reports, so the Settings page can show where the blank comes from
    // and offer it as a one-click fill. Computed, never stored.
    prov_lan_suggested: (() => { try { return fleetLanDefaults().lanAddress; } catch { return null; } })(),
    prov_dns_suggested: (() => { try { return fleetLanDefaults().dnsServers; } catch { return null; } })(),
    allow_auto_enroll: getSetting('allow_auto_enroll') === '1',
    prov_wifi_ssid: getSetting('prov_wifi_ssid') || '',
    prov_lan_ports: getSetting('prov_lan_ports') || '',
    smtp_host: getSetting('smtp_host') || '',
    smtp_port: getSetting('smtp_port') || '',
    smtp_secure: getSetting('smtp_secure') === '1',
    smtp_user: getSetting('smtp_user') || '',
    mail_from: getSetting('mail_from') || '',
    access_notify_email: getSetting('access_notify_email') || '',
    auto_checkout_at: getSetting('auto_checkout_at') || '',
    invoice_terms: getSetting('invoice_terms') || '',
    recurring_invoice_terms: getSetting('recurring_invoice_terms') || '',
    has_smtp_pass: !!getSetting('smtp_pass'),
    has_provision_token: !!getSetting('provision_token'),
    has_prov_admin_password: !!getSetting('prov_admin_password'),
    // The management SSH key. Public half shown so it can be checked against a router's
    // authorized_keys; the private half never leaves the server's disk.
    mgmt_ssh_pubkey: getSetting('mgmt_ssh_pubkey') || '',
    mgmt_ssh_fallbacks: fallbackStatus(),
    has_prov_wifi_password: !!getSetting('prov_wifi_password'),
    has_zt_api_token: !!getSetting('zt_api_token'),
    has_wg_server_priv: !!getSetting('wg_server_priv'),
    has_stripe_secret: !!getSetting('stripe_secret'),
    has_stripe_webhook_secret: !!getSetting('stripe_webhook_secret'),
    bill_company: getSetting('bill_company') || '',
    bill_prefix: getSetting('bill_prefix') || 'INV-',
    bill_next: getSetting('bill_next') || '1001',
    quote_prefix: getSetting('quote_prefix') || 'QUO-',
    quote_next: getSetting('quote_next') || '1001',
    // omnichannel messaging
    sms_provider: getSetting('sms_provider') || 'twilio',
    whatsapp_provider: getSetting('whatsapp_provider') || 'twilio',
    meta_wa_phone_id: getSetting('meta_wa_phone_id') || '',
    meta_wa_verify_token: getSetting('meta_wa_verify_token') || '',
    // Never returned. The UI shows only whether one is set, the same way device credentials work.
    has_meta_wa_token: !!getSetting('meta_wa_token'),
    has_meta_wa_app_secret: !!getSetting('meta_wa_app_secret'),
    twilio_sid: getSetting('twilio_sid') || '',
    twilio_sms_from: getSetting('twilio_sms_from') || '',
    twilio_wa_from: getSetting('twilio_wa_from') || '',
    // RCS: addressing a Messaging Service is what enables it. Twilio then picks RCS or SMS per
    // recipient, so this is a transport upgrade of the SMS channel rather than a channel of its own.
    twilio_messaging_service_sid: getSetting('twilio_messaging_service_sid') || '',
    twilio_rcs_fallback_from: getSetting('twilio_rcs_fallback_from') || '',
    has_twilio_token: !!getSetting('twilio_token'),
    telnyx_sms_from: getSetting('telnyx_sms_from') || '',
    telnyx_wa_from: getSetting('telnyx_wa_from') || '',
    telnyx_profile: getSetting('telnyx_profile') || '',
    has_telnyx_key: !!getSetting('telnyx_key'),
    imessage_bridge_url: getSetting('imessage_bridge_url') || '',
    has_imessage_bridge_token: !!getSetting('imessage_bridge_token'),
    email_inbound_method: getSetting('email_inbound_method') || 'imap',
    imap_host: getSetting('imap_host') || '',
    imap_port: getSetting('imap_port') || '993',
    imap_user: getSetting('imap_user') || '',
    imap_tls: getSetting('imap_tls') !== '0',
    has_imap_pass: !!getSetting('imap_pass'),
    inbound_secret: getSetting('inbound_secret') || '',
    public_base_url_effective: ctx.pubBase()
  });
});
app.put('/api/settings', requireNoc, (req, res) => {
  const b = req.body || {};
  if (b.time_zone !== undefined) {
    const tz = String(b.time_zone || '').trim();
    if (tz && !isTimeZone(tz)) return res.status(400).json({ error: `"${tz}" is not a time zone this server knows — use a name like America/Phoenix` });
    setSetting('time_zone', tz);
    setBusinessTimeZone(tz);
  }
  for (const k of ['zt_network_id', 'wg_endpoint', 'wg_subnet', 'wg_dns', 'backup_upload_base', 'mgmt_overlay_cidr', 'public_base_url', 'prov_wifi_ssid', 'smtp_host', 'smtp_port', 'smtp_user', 'mail_from', 'access_notify_email', 'auto_checkout_at', 'prov_lan_address', 'prov_dns_servers', 'prov_lan_ports']) if (b[k] !== undefined) setSetting(k, String(b[k]).trim());
  if (b.backup_enable_ssh !== undefined) setSetting('backup_enable_ssh', b.backup_enable_ssh ? '1' : '0');
  if (b.gnss_enable_on_boot !== undefined) setSetting('gnss_enable_on_boot', b.gnss_enable_on_boot ? '1' : '0');
  for (const k of ['invoice_terms', 'recurring_invoice_terms']) if (b[k] !== undefined) setSetting(k, String(b[k])); // multi-line, don't trim internal formatting
  if (b.smtp_secure !== undefined) setSetting('smtp_secure', b.smtp_secure ? '1' : '0');
  if (b.smtp_pass) setSetting('smtp_pass', String(b.smtp_pass));
  if (b.zt_api_token) setSetting('zt_api_token', String(b.zt_api_token).trim());
  if (b.bill_company !== undefined) setSetting('bill_company', String(b.bill_company).trim());
  if (b.bill_prefix !== undefined) setSetting('bill_prefix', String(b.bill_prefix).trim() || 'INV-');
  if (b.bill_next !== undefined && parseInt(b.bill_next, 10) > 0) setSetting('bill_next', String(parseInt(b.bill_next, 10)));
  if (b.quote_prefix !== undefined) setSetting('quote_prefix', String(b.quote_prefix).trim() || 'QUO-');
  if (b.quote_next !== undefined && parseInt(b.quote_next, 10) > 0) setSetting('quote_next', String(parseInt(b.quote_next, 10)));
  if (b.stripe_secret) setSetting('stripe_secret', String(b.stripe_secret).trim());
  if (b.stripe_webhook_secret) setSetting('stripe_webhook_secret', String(b.stripe_webhook_secret).trim());
  if (b.allow_auto_enroll !== undefined) setSetting('allow_auto_enroll', b.allow_auto_enroll ? '1' : '0');
  if (b.prov_admin_password) { setSetting('prov_admin_password', String(b.prov_admin_password)); refreshSshFallbacks(); }
  if (b.prov_wifi_password) setSetting('prov_wifi_password', String(b.prov_wifi_password));
  // omnichannel messaging config
  for (const k of ['twilio_sid', 'twilio_sms_from', 'twilio_wa_from', 'twilio_messaging_service_sid', 'twilio_rcs_fallback_from', 'telnyx_sms_from', 'telnyx_wa_from', 'telnyx_profile', 'imap_host', 'imap_port', 'imap_user', 'imessage_bridge_url']) if (b[k] !== undefined) setSetting(k, String(b[k]).trim());
  if (b.sms_provider !== undefined) setSetting('sms_provider', b.sms_provider === 'telnyx' ? 'telnyx' : 'twilio');
  if (b.whatsapp_provider !== undefined) {
    setSetting('whatsapp_provider', ['telnyx', 'meta'].includes(b.whatsapp_provider) ? b.whatsapp_provider : 'twilio');
  }
  for (const k of ['meta_wa_phone_id', 'meta_wa_verify_token']) if (b[k] !== undefined) setSetting(k, String(b[k]).trim());
  // Secrets are only written when a non-empty value is supplied, so saving the form without
  // retyping them does not wipe them — the same rule the device credential fields follow.
  for (const k of ['meta_wa_token', 'meta_wa_app_secret']) if (b[k]) setSetting(k, String(b[k]).trim());
  if (b.email_inbound_method !== undefined) setSetting('email_inbound_method', b.email_inbound_method === 'webhook' ? 'webhook' : 'imap');
  if (b.imap_tls !== undefined) setSetting('imap_tls', b.imap_tls ? '1' : '0');
  if (b.twilio_token) setSetting('twilio_token', String(b.twilio_token).trim());
  if (b.telnyx_key) setSetting('telnyx_key', String(b.telnyx_key).trim());
  if (b.imap_pass) setSetting('imap_pass', String(b.imap_pass));
  if (b.imessage_bridge_token) setSetting('imessage_bridge_token', String(b.imessage_bridge_token).trim());
  if (!getSetting('inbound_secret')) setSetting('inbound_secret', randomUUID().replace(/-/g, '')); // path-gate secret for inbound webhooks
  if (!getSetting('provision_token')) setSetting('provision_token', randomUUID().replace(/-/g, '')); // shared secret for phone-home restore
  if (!getSetting('wg_server_priv')) { const kp = wgKeypair(); setSetting('wg_server_priv', kp.privateKey); setSetting('wg_server_pub', kp.publicKey); }
  audit(req, 'edit', 'settings', 'overlay settings');
  res.json({ ok: true });
});
// Send a test email to verify SMTP config (awaits + returns the real error)
app.post('/api/settings/mail-test', requireNoc, async (req, res) => {
  const to = ((req.body || {}).to || '').trim() || getSetting('access_notify_email') || getSetting('mail_from');
  if (!getSetting('smtp_host') || !getSetting('mail_from')) return res.status(400).json({ error: 'Set the SMTP host and From address first' });
  if (!to) return res.status(400).json({ error: 'No recipient — set the notify address or enter one' });
  try {
    await sendMail({ to, subject: 'NetInv test email', text: 'This is a test email from your Network Inventory platform. SMTP is working.', html: '<p>This is a <b>test email</b> from your Network Inventory platform. SMTP is working.</p>' });
    audit(req, 'edit', 'settings', 'sent test email to ' + to);
    res.json({ ok: true, to });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
app.post('/api/settings/wg/regenerate', requireNoc, (req, res) => {
  const kp = wgKeypair(); setSetting('wg_server_priv', kp.privateKey); setSetting('wg_server_pub', kp.publicKey);
  audit(req, 'edit', 'settings', 'regenerated WG server key');
  res.json({ public_key: kp.publicKey });
});

// Download a device's WireGuard config (+ the server peer stanza). Contains a private key — audited.
// A device's WireGuard config lives at /api/wireguard/devices/:id/config, in domains/wireguard.js.
//
// There used to be a second copy here. The two built the same file with one difference: this one
// set AllowedIPs from wg_subnet, the other from wg_supernet. A router configured from the device
// page therefore could not reach ZeroTier members, and one configured from the WireGuard page
// could — the same device, two different answers, decided by which screen the technician happened
// to be on. Nothing flagged it, because each endpoint was self-consistent.

// Tag a device interface with a role (WAN1/WAN2/LAN/MGMT) — persists across polls
app.put('/api/devices/:id/iface-role', requireNoc, (req, res) => {
  const b = req.body || {};
  if (!b.iface) return res.status(400).json({ error: 'iface required' });
  const d = db.prepare('SELECT iface_roles_json FROM devices WHERE id=?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'not found' });
  let roles = {}; try { roles = JSON.parse(d.iface_roles_json || '{}'); } catch {}
  if (b.role) roles[b.iface] = b.role; else delete roles[b.iface];
  db.prepare('UPDATE devices SET iface_roles_json=? WHERE id=?').run(JSON.stringify(roles), req.params.id);
  audit(req, 'edit', 'device#' + req.params.id, `interface ${b.iface} → ${b.role || '(none)'}`);
  res.json({ ok: true });
});

/**
 * Poll a device, whatever it runs.
 *
 * Dispatches on the device's platform. RouterOS keeps the original, battle-tested path below
 * untouched; everything else goes through a driver and lands in the same columns, so one device
 * page, one dashboard and one telemetry sampler serve the whole mixed fleet.
 */
async function pollDeviceCore(d) {
  const key = platformOf(d);
  // One capture implementation, shared with the scheduled pass. Poll also refreshes the LAN/DNS
  // columns so pressing Poll fills them in immediately instead of waiting for the next five-minute
  // tick — and so there is only one place this logic can be wrong.
  const captured = async (out) => {
    try { if (ctx.monitoring && ctx.monitoring.captureLan) await ctx.monitoring.captureLan(d); } catch {}
    return out;
  };
  if (key === 'routeros') return captured(await pollRouterOS(d));
  if (key === 'unknown') {
    throw Object.assign(
      new Error(`${d.name} is set to "Not managed from here", so there is nothing to poll. Set its Platform to poll it.`),
      { http: 400 }
    );
  }
  return captured(await pollViaDriver(d, key));
}

/**
 * The non-RouterOS path.
 *
 * Writes exactly the columns pollRouterOS writes, and nothing else. The temptation is to store
 * extra fields a driver happens to return (OpenWrt's load average, say) in a new column — but then
 * the device page has to know which platform it is looking at to know which fields exist, and the
 * whole point of the driver layer evaporates.
 */
async function pollViaDriver(d, key) {
  if (!d.mgmt_address) throw Object.assign(new Error('No management IP — assign/provision the overlay first'), { http: 400 });
  if (!d.admin_password) throw Object.assign(new Error('Add an admin password (and username) for this device first'), { http: 400 });

  const driver = await driverFor(d, { sshExec });
  if (!DEMO && key === 'openwrt' && driver.run) {
    try { await ensureOpenWrtCompliance((argv) => driver.run(argv, { timeoutMs: 6000 }), { gnss_enable_on_boot: getSetting('gnss_enable_on_boot') !== '0' }); } catch {}
  }
  const out = await driver.poll();
  const ifaces = out.interfaces || [];

  // Same derivation as RouterOS: the first address that is routable on the internet is the device's
  // public IP, and it is what the site record shows.
  const publicIp = ifaces.flatMap(i => i.ips || []).find(isPublicV4) || null;
  // The LAN side, for the same reason as RouterOS: a generated default config should put this
  // device back on the subnet it actually uses. UCI keeps the LAN as an address/prefix on the
  // lan interface, so it is taken from there rather than from whichever address looks private.
  let lanAddress = null, dnsServers = null;
  try {
    const lanAddr = ifaces.flatMap(i => (i.ips || []).map(ip => ({ address: ip, interface: i.name })));
    lanAddress = extractLanAddress(lanAddr, { mgmtAddress: d.mgmt_address, lanIfaces: ['br-lan'] });
  } catch {}
  try {
    const r = await driver.run(['uci', 'get', 'network.lan.ipaddr'], { timeoutMs: 6000 }).catch(() => null);
    const nm = await driver.run(['uci', 'get', 'network.lan.netmask'], { timeoutMs: 6000 }).catch(() => null);
    if (r && r.ok && r.data) {
      const ip = String(r.data).trim();
      const mask = nm && nm.ok && String(nm.data).trim() ? String(nm.data).trim() : '255.255.255.0';
      const bits = maskToBits(mask);
      if (bits && isPrivateV4(ip)) lanAddress = `${ip}/${bits}`;
    }
  } catch {}
  try {
    const r = await driver.run(['uci', 'get', 'network.lan.dns'], { timeoutMs: 6000 }).catch(() => null);
    if (r && r.ok) dnsServers = normaliseDns(r.data);
  } catch {}
  const firstMac = (ifaces.find(i => i.mac) || {}).mac || null;
  const polled = new Date().toISOString();

  const wifiSummary = out.wifi && out.wifi.system
    // `broadcasting` rides along; the passphrase deliberately does not. A radio that exists in the
    // driver but is not on the air is a normal state on this hardware, and the device card has to
    // be able to say so rather than listing a factory SSID as if it were live.
    ? { system: out.wifi.system, radios: out.wifi.radios.map(r => ({ iface: r.iface, ssid: r.ssid, disabled: r.disabled, band: r.band, hasPassword: !!r.password, broadcasting: r.broadcasting ?? null })) }
    : null;

  const sets = ['interfaces_json=?', 'wifi_json=?', 'last_polled=?'];
  const vals = [JSON.stringify(ifaces), wifiSummary ? JSON.stringify(wifiSummary) : null, polled];
  // Only overwrite what the device actually reported. A driver returning null for the serial must
  // not erase one a technician scanned off the label — that barcode is often the only record.
  if ('cellular' in out) {
    const sim = out.cellular;
    let lines = null;
    if (sim && !DEMO) {
      try {
        const data = JSON.parse(readFileSync(new URL('./private/carrier-lines.json', import.meta.url), 'utf8'));
        if (Array.isArray(data) && data.every(l => l && typeof l.phone === 'string' && typeof l.account === 'string' && typeof l.carrier === 'string' && Array.isArray(l.sims))) lines = data;
      } catch { /* missing or unreadable Finance projection */ }
    }
    const previous = JSON.parse(d.carrier_observation || 'null');
    const observation = observedBilling(sim, lines, DEMO ? null : previous, polled);
    sets.push('carrier_observation=?');
    vals.push(observation ? JSON.stringify(observation) : null);
  }
  if (firstMac) { sets.push('mac=?'); vals.push(firstMac); }
  if (out.serial) { sets.push('serial=?'); vals.push(out.serial); }
  if (out.osVersion) { sets.push('ros_version=?'); vals.push(out.osVersion); }
  if (out.firmware && out.firmware.current) { sets.push('fw_version=?'); vals.push(out.firmware.current); }
  if (out.firmware && out.firmware.upgrade) { sets.push('fw_upgrade=?'); vals.push(out.firmware.upgrade); }
  if (lanAddress) { sets.push('lan_address=?'); vals.push(lanAddress); }
  if (dnsServers) { sets.push('dns_servers=?'); vals.push(dnsServers); }
  vals.push(d.id);
  db.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id=?`).run(...vals);

  // Cellular signal: store every sample the device offered, not just the newest.
  //
  // The modem keeps half an hour at ten-second resolution. Recording only the latest value on each
  // one-minute poll would throw away five sixths of it — and the discarded part is exactly where a
  // brief, sharp drop lives, which is the thing worth seeing.
  let signalStored = 0;
  if (out.signal && out.signal.available && out.signal.samples.length) {
    // `db.exec('BEGIN')`, as everywhere else in this codebase — NOT `db.transaction(fn)`, which is
    // better-sqlite3's API and does not exist on node:sqlite. Writing it the other way threw
    // "db.transaction is not a function" and took the whole poll down with it, after the interfaces
    // had already been written: the device page filled in and then reported an error.
    const ins = db.prepare(`INSERT INTO cell_signal (device_id, ts, rsrp, rsrq, sinr, rssi, bars, network_type, slot)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id, ts) DO NOTHING`);
    // The whole block is inside the try, including opening the transaction. Previously the
    // transaction was built outside it, so the one line that actually threw was the one line the
    // catch could not protect.
    try {
      db.exec('BEGIN');
      try {
        for (const s of out.signal.samples) {
          signalStored += ins.run(d.id, s.ts, s.rsrp, s.rsrq, s.sinr, s.rssi, s.bars, s.networkType, s.slot).changes;
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } catch (e) {
      // Signal history is a nice-to-have. Losing it must never cost the poll, which is what
      // actually keeps the device's ports, addresses and reachability current.
      signalStored = 0;
      console.warn(`cell signal store for device ${d.id}:`, e.message);
    }
  }

  let setPublic = null, setMgmt = null, target = null;
  if (d.assigned_site_id) {
    db.prepare('UPDATE sites SET current_mgmt_ip=? WHERE id=?').run(d.mgmt_address, d.assigned_site_id); setMgmt = d.mgmt_address;
    if (publicIp) { db.prepare('UPDATE sites SET current_public_ip=? WHERE id=?').run(publicIp, d.assigned_site_id); setPublic = publicIp; }
    target = 'site';
  } else if (d.assigned_pop_id) {
    db.prepare('UPDATE pops SET current_mgmt_ip=? WHERE id=?').run(d.mgmt_address, d.assigned_pop_id); setMgmt = d.mgmt_address;
    if (publicIp) { db.prepare('UPDATE pops SET current_public_ip=? WHERE id=?').run(publicIp, d.assigned_pop_id); setPublic = publicIp; }
    target = 'pop';
  }

  return {
    count: ifaces.length, interfaces: ifaces, polled_at: polled, public_ip: publicIp,
    set_public: setPublic, set_mgmt: setMgmt, target,
    // Threat harvesting is RouterOS-only for now: the log formats differ and a regex that half-works
    // would feed wrong addresses into a blocklist that gets pushed to the whole fleet.
    harvested: 0,
    wifi: wifiSummary ? wifiSummary.radios.length : 0,
    ros_version: out.osVersion || null,
    fw_version: (out.firmware && out.firmware.current) || null,
    fw_upgrade: (out.firmware && out.firmware.upgrade) || null,
    platform: key, transport: driver.transport,
    signal: out.signal && out.signal.available
      ? { ...out.signal.summary, latest: out.signal.latest, stored: signalStored }
      : null
  };
}

/**
 * Cellular signal history.
 *
 * Read from what has been ingested rather than from the device, so the window can be far longer
 * than the half hour the modem itself remembers — which is the whole point of storing it.
 */
app.get('/api/devices/:id/signal', requireNoc, (req, res) => {
  const RANGES = { '1h': 3600, '24h': 86400, '7d': 604800, '30d': 2592000 };
  const secs = RANGES[req.query.range] || 3600;
  const since = new Date(Date.now() - secs * 1000).toISOString();
  const rows = db.prepare(`SELECT ts, rsrp, rsrq, sinr, rssi, bars, network_type, slot
    FROM cell_signal WHERE device_id=? AND ts>=? ORDER BY ts`).all(req.params.id, since);

  // Downsample for the chart rather than sending 30 days of ten-second samples to a browser:
  // 259,200 points would be a 15 MB response to draw a 600-pixel-wide graph.
  const MAX = 1000;
  const step = Math.max(1, Math.ceil(rows.length / MAX));
  const points = step === 1 ? rows : rows.filter((_, i) => i % step === 0);

  const stat = (k) => {
    const v = rows.map(r => r[k]).filter(x => x != null);
    if (!v.length) return null;
    return { min: Math.min(...v), max: Math.max(...v), avg: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) };
  };
  res.json({
    range: req.query.range || '1h',
    total: rows.length, returned: points.length, downsampled: step > 1,
    points,
    stats: { rsrp: stat('rsrp'), sinr: stat('sinr'), rsrq: stat('rsrq'), rssi: stat('rssi') },
    latest: rows.length ? rows[rows.length - 1] : null
  });
});

// Poll a MikroTik RouterOS device over the overlay — reusable core (throws on error; updates DB)
async function pollRouterOS(d) {
  if (!d.mgmt_address) throw Object.assign(new Error('No management IP — assign/provision the overlay first'), { http: 400 });
  if (!d.admin_password) throw Object.assign(new Error('Add an admin password (and username) for this device first'), { http: 400 });
  const H = rosHeaders(d);
  {
    const r = await restReq(d.mgmt_address, '/rest/interface', { headers: H });
    if (r.status >= 400) throw Object.assign(new Error(`Device returned ${r.status}${r.status === 401 ? ' (login rejected — check admin user/pass)' : ''}`), { http: 502 });
    let data;
    try { data = JSON.parse(r.body); } catch { throw Object.assign(new Error('Unexpected response from device (is REST enabled?)'), { http: 502 }); }
    // Also pull IP addresses (best-effort) to show active IPs per interface + detect public IP
    let addresses = [];
    try {
      const r2 = await restReq(d.mgmt_address, '/rest/ip/address', { headers: H });
      if (r2.status < 400) { const a = JSON.parse(r2.body); if (Array.isArray(a)) addresses = a; }
    } catch {}
    const ipByIf = {};
    for (const a of addresses) { const ifn = a.interface, ip = (a.address || '').split('/')[0]; if (ifn && ip) (ipByIf[ifn] = ipByIf[ifn] || []).push(ip); }
    // Negotiated link speed via the ethernet monitor command (best-effort)
    const rateByName = {};
    try {
      const re = await restReq(d.mgmt_address, '/rest/interface/ethernet', { headers: H });
      if (re.status < 400) {
        const eth = JSON.parse(re.body);
        if (Array.isArray(eth) && eth.length) {
          const names = eth.map(e => e.name).filter(Boolean).join(',');
          const rm = await restReq(d.mgmt_address, '/rest/interface/ethernet/monitor', { headers: H, method: 'POST', body: { numbers: names, once: 'true' } });
          if (rm.status < 400) { const mon = JSON.parse(rm.body); if (Array.isArray(mon)) for (const m of mon) { if (m.name) rateByName[m.name] = m.rate || ''; } }
        }
      }
    } catch {}
    const ifaces = (Array.isArray(data) ? data : []).map(i => ({
      name: i.name, type: i.type || '',
      running: i.running === 'true' || i.running === true,
      disabled: i.disabled === 'true' || i.disabled === true,
      mac: i['mac-address'] || '', comment: i.comment || '',
      ips: ipByIf[i.name] || [], speed: rateByName[i.name] || ''
    }));
    const publicIp = addresses.map(a => (a.address || '').split('/')[0]).find(isPublicV4) || null;
    // What the LAN actually is on this device, so a generated default config can put it back
    // there after a reset. Best-effort: a router that will not answer DNS questions still polls.
    let lanAddress = null, dnsServers = null;
    try {
      lanAddress = extractLanAddress(addresses, { mgmtAddress: d.mgmt_address, lanIfaces: ifaces.filter(i => /^bridge/i.test(i.name)).map(i => i.name) });
    } catch {}
    try {
      const rd = await restReq(d.mgmt_address, '/rest/ip/dns', { headers: H, timeoutMs: 7000 });
      if (rd.status < 400) {
        const o = JSON.parse(rd.body); const j = Array.isArray(o) ? o[0] : o;
        dnsServers = normaliseDns(j && (j.servers || ''));
      }
    } catch {}
    // Port-1 MAC (ether1, else first ethernet/interface with a MAC) + serial from routerboard
    const firstEth = ifaces.find(i => i.name === 'ether1') || ifaces.find(i => i.type === 'ether' && i.mac) || ifaces.find(i => i.mac);
    const macVal = firstEth ? firstEth.mac : null;
    let serialVal = null, fwCur = null, fwUpg = null, rosVer = null;
    try {
      const rb = await restReq(d.mgmt_address, '/rest/system/routerboard', { headers: H, timeoutMs: 7000 });
      if (rb.status < 400) { const j = JSON.parse(rb.body); const o = Array.isArray(j) ? j[0] : j; serialVal = (o && (o['serial-number'] || o['serial'])) || null; fwCur = (o && o['current-firmware']) || null; fwUpg = (o && o['upgrade-firmware']) || null; }
    } catch {}
    try {
      const rr = await restReq(d.mgmt_address, '/rest/system/resource', { headers: H, timeoutMs: 7000 });
      if (rr.status < 400) { const j = JSON.parse(rr.body); const o = Array.isArray(j) ? j[0] : j; rosVer = (o && o.version) || null; }
    } catch {}
    // WiFi presence (best-effort) — store SSIDs only, never passwords
    let wifiSummary = null;
    try {
      const wf = await ctx.readWifi(d);
      if (wf.system) wifiSummary = { system: wf.system, radios: wf.radios.map(r => ({ iface: r.iface, ssid: r.ssid, disabled: r.disabled, band: r.band, hasPassword: !!r.password })) };
    } catch {}
    const polled = new Date().toISOString();
    const sets = ['interfaces_json=?', 'wifi_json=?', 'last_polled=?']; const vals = [JSON.stringify(ifaces), wifiSummary ? JSON.stringify(wifiSummary) : null, polled];
    if (macVal) { sets.push('mac=?'); vals.push(macVal); }
    if (serialVal) { sets.push('serial=?'); vals.push(serialVal); }
    if (rosVer) { sets.push('ros_version=?'); vals.push(rosVer); }
    if (fwCur) { sets.push('fw_version=?'); vals.push(fwCur); }
    if (fwUpg) { sets.push('fw_upgrade=?'); vals.push(fwUpg); }
    if (lanAddress) { sets.push('lan_address=?'); vals.push(lanAddress); }
    if (dnsServers) { sets.push('dns_servers=?'); vals.push(dnsServers); }
    vals.push(d.id);
    db.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    let setPublic = null, setMgmt = null, target = null;
    if (d.assigned_site_id) {           // assigned to a customer site
      if (d.mgmt_address) { db.prepare('UPDATE sites SET current_mgmt_ip=? WHERE id=?').run(d.mgmt_address, d.assigned_site_id); setMgmt = d.mgmt_address; }
      if (publicIp) { db.prepare('UPDATE sites SET current_public_ip=? WHERE id=?').run(publicIp, d.assigned_site_id); setPublic = publicIp; }
      target = 'site';
    } else if (d.assigned_pop_id) {      // assigned to a POP
      if (d.mgmt_address) { db.prepare('UPDATE pops SET current_mgmt_ip=? WHERE id=?').run(d.mgmt_address, d.assigned_pop_id); setMgmt = d.mgmt_address; }
      if (publicIp) { db.prepare('UPDATE pops SET current_public_ip=? WHERE id=?').run(publicIp, d.assigned_pop_id); setPublic = publicIp; }
      target = 'pop';
    }
    let harvested = 0; try { harvested = await harvestThreats(d); } catch {}
    return { count: ifaces.length, interfaces: ifaces, polled_at: polled, public_ip: publicIp, set_public: setPublic, set_mgmt: setMgmt, target, harvested, wifi: wifiSummary ? wifiSummary.radios.length : 0, ros_version: rosVer, fw_version: fwCur, fw_upgrade: fwUpg };
  }
}
app.post('/api/devices/:id/gps', requireNoc, async (req,res) => {
  res.set('Cache-Control','no-store');
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
  if (!d) return res.status(404).json({error:'Device not found'});
  if (DEMO || d.archived_at || platformOf(d)!=='openwrt' || d.management_mode!=='platform' || !d.mgmt_address || !d.admin_password)
    return res.status(400).json({error:'GPS needs a managed OpenWrt device with SSH credentials'});
  try {
    const run = async argv => {
      const r = await sshExec({host:d.mgmt_address, username:d.admin_username || 'root', password:d.admin_password, timeoutMs:6000, argv});
      return {ok:r.ok,data:r.stdout};
    };
    await ensureOpenWrtCompliance(run, { gnss_enable_on_boot: getSetting('gnss_enable_on_boot') !== '0' });
    const gps = await pollGps(run);
    audit(req,'poll-gps','device#'+d.id,'On-demand GPS fix');
    res.json(gps);
  } catch(e) { res.status(502).json({error:e.message}); }
});
app.post('/api/devices/:id/poll', requireNoc, async (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'not found' });
  try {
    const out = await pollDeviceCore(d);
    audit(req, 'poll', 'device#' + d.id, `${PLATFORMS[platformOf(d)].short} poll: ${out.count} interfaces${out.public_ip ? ', public ' + out.public_ip : ''}`);
    res.json(out);
  }
  // rosErr's wording is about the RouterOS web service, so it only applies to RouterOS. The other
  // drivers already produce their own actionable messages.
  catch (e) { res.status(e.code === 'DEACTIVATED' ? 409 : e.http === 400 ? 400 : 502).json({ error: e.http ? e.message : (platformOf(d) === 'routeros' ? rosErr(e) : e.message) }); }
});
// Poll every reachable platform router (refresh versions/info) — limited concurrency
app.post('/api/devices/poll-all', requireNoc, async (req, res) => {
  // Devices explicitly marked as not managed from here are skipped rather than attempted and failed
  // — otherwise every run reports failures for hardware nobody expects it to reach.
  const devs = db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND management_mode='platform' AND COALESCE(platform,'routeros')<>'unknown' AND mgmt_address IS NOT NULL AND mgmt_address<>'' AND admin_password IS NOT NULL AND admin_password<>''").all();
  let ok = 0, fail = 0, idx = 0;
  const worker = async () => { while (idx < devs.length) { const d = devs[idx++]; try { await pollDeviceCore(d); ok++; } catch { fail++; } } };
  await Promise.all(Array.from({ length: Math.min(5, devs.length) }, worker));
  audit(req, 'poll', 'devices', `poll-all: ${ok} ok, ${fail} fail of ${devs.length}`);
  res.json({ total: devs.length, ok, fail });
});

/**
 * Ask a device what it is.
 *
 * NOC-only, and rate-limited by nothing but the fact that it takes several seconds — it opens a
 * handful of connections to one address on the management overlay. It writes nothing to the device
 * and nothing to the database; the suggestion comes back for a person to accept.
 */
app.post('/api/devices/:id/probe', requireNoc, async (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'not found' });
  if (!d.mgmt_address) return res.status(400).json({ error: 'This device has no management address to probe' });
  try { assertContactable(d); } catch (e) { return res.status(409).json({ error: e.message }); }

  // Probing only ever targets an address already recorded against a device by a NOC user, never one
  // supplied in the request — otherwise this endpoint becomes a port scanner pointed at anything.
  const result = await probeDevice(
    { host: d.mgmt_address, username: d.admin_username || 'admin', password: d.admin_password || '' },
    { tcpProbe, httpRequest: probeHttp, sshExec }
  );
  audit(req, 'poll', 'device#' + d.id, `probed ${d.mgmt_address}: ${result.suggested || 'no platform identified'}`);
  res.json({
    ...result,
    current_platform: platformOf(d),
    current_transport: d.mgmt_transport || 'auto',
    // Sent so the page can compare what the device is SAVED with against what actually answered.
    // A username mismatch is invisible otherwise, and produces an Identify that succeeds beside a
    // poll that fails.
    current_username: d.admin_username || null
  });
});

/** Is anything listening? Short timeout: the prober knocks on six ports at once. */
function tcpProbe(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let settled = false;
    const done = (open, reason) => { if (settled) return; settled = true; s.destroy(); resolve({ open, reason }); };
    s.setTimeout(timeoutMs);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false, 'no answer (filtered or down)'));
    s.once('error', (e) => done(false, e.code === 'ECONNREFUSED' ? 'refused (nothing listening)' : (e.code || e.message)));
    s.connect(port, host);
  });
}

/** One request for the prober. Resolves on failure rather than throwing, so one dead port does not
 *  abort the whole probe. TLS verification is off for the same reason it is off in restReq: every
 *  one of these devices presents a self-signed certificate for its own private address. */
function probeHttp({ url, method = 'GET', headers = {}, body = null, timeoutMs = 8000 }) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve({ status: 0, body: '', error: 'bad url' }); }
    const mod = u.protocol === 'https:' ? https : http;
    const opts = {
      method, headers: { ...headers },
      host: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, timeout: timeoutMs,
      ...(u.protocol === 'https:' ? { rejectUnauthorized: false } : {})
    };
    if (body) opts.headers['content-length'] = Buffer.byteLength(body);
    const rq = mod.request(opts, (rs) => {
      let data = '';
      rs.on('data', c => { if (data.length < 512 * 1024) data += c; });
      rs.on('end', () => resolve({ status: rs.statusCode, body: data, headers: rs.headers }));
    });
    rq.on('timeout', () => { rq.destroy(); resolve({ status: 0, body: '', error: 'timed out' }); });
    rq.on('error', (e) => resolve({ status: 0, body: '', error: e.code || e.message }));
    if (body) rq.write(body);
    rq.end();
  });
}

// ---- RouterOS DHCP lease management (NOC/Admin) ----
function rosHeaders(d) {
  assertContactable(d);           // every RouterOS login is built here, so a deactivated device never gets one
  const user = d.admin_username || 'admin';
  return { Authorization: 'Basic ' + Buffer.from(user + ':' + d.admin_password).toString('base64'), Accept: 'application/json' };
}
function rosErr(e) {
  if (e.code === 'DEACTIVATED') return e.message;
  if (e.code === 'ETIMEDOUT' || e.message === 'timeout') return 'Device unreachable (timed out) — is the server on the management overlay and the IP correct?';
  if (e.code === 'ECONNREFUSED') return 'Device refused on ports 443 and 80 — enable the RouterOS web service (www or www-ssl).';
  return 'Could not reach device: ' + e.message;
}
function publicDevice(d) {
  const out = { ...d };
  for (const f of ALL_CREDS) { out['has_' + f] = !!out[f]; delete out[f]; }
  out.wg_provisioned = !!out.wg_private_key;
  delete out.wg_private_key; // only released via the audited config endpoint
  // Resolve the carrier so the UI can show a name rather than an id, and so a device linked to a
  // renamed carrier follows the rename instead of keeping a stale string.
  if (out.carrier_id) {
    const c = db.prepare('SELECT id, name FROM upstream_providers WHERE id=?').get(out.carrier_id);
    if (c) out.carrier_name = c.name;
  }
  if (out.owner_subaccount_id) {
    const sa = db.prepare('SELECT sa.name, a.name AS account_name FROM account_subaccounts sa JOIN accounts a ON a.id=sa.account_id WHERE sa.id=?').get(out.owner_subaccount_id);
    if (sa) { out.owner_subaccount_name = sa.name; out.owner_subaccount_account = sa.account_name; }
  }
  // What this device's operating system can actually do. Sent with every device so the page can
  // omit an action rather than offer one that will fail — a DD-WRT box has no WiFi editor, and a
  // greyed-out button that returns 502 teaches a technician to distrust the whole screen.
  out.platform = platformOf(out);
  out.platform_label = PLATFORMS[out.platform].label;
  out.caps = capMap(out);
  return out;
}

// ---- meta / lookups ----
// What the forms build their pickers from.
//
// Archived records are left out: this is the list of things you can CHOOSE, and a closed account
// is not a choice. Nothing here is a way to look a record up — every archived record stays
// reachable through search and through its own page — so leaving them out costs nothing and stops
// a new site being attached to a customer who left.
app.get('/api/meta', (req, res) => {
  res.json({
    pops: db.prepare('SELECT * FROM pops WHERE archived_at IS NULL ORDER BY name').all(),
    // Carriers only: upstream_providers now holds every vendor, and a picker for the company
    // that brings a circuit in must not offer the electrician.
    providers: db.prepare("SELECT * FROM upstream_providers WHERE COALESCE(vendor_kind,'carrier')='carrier' AND archived_at IS NULL ORDER BY name").all(),
    models: db.prepare('SELECT * FROM device_models ORDER BY manufacturer, model').all(),
    controllers: db.prepare('SELECT * FROM controllers ORDER BY name').all(),
    accounts: db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name').all(),
    // The device form's Platform picker, built from the registry rather than hardcoded in the page,
    // so adding a driver later does not need a matching edit in the front end.
    platforms: Object.entries(PLATFORMS).map(([key, p]) => ({
      key, label: p.label, short: p.short, transport: p.transport, caps: capsFor(key)
    })),
    role: role(req), privileged: isPriv(req)
  });
});

// ---- address autocomplete (OpenStreetMap / Nominatim) ----
const _geoCache = new Map(); // key -> { t, results }
const GEO_TTL = 60 * 60 * 1000;
function geoFmt(a, display) {
  if (!a) return display || '';
  const line1 = [a.house_number, a.road].filter(Boolean).join(' ');
  const city = a.city || a.town || a.village || a.hamlet || a.suburb || a.municipality || a.county;
  const region = [a.state, a.postcode].filter(Boolean).join(' ');
  const parts = [line1, city, region].filter(Boolean);
  return parts.length ? parts.join(', ') : (display || '');
}
// Address → candidate points. Shared by /api/geocode and the map's /api/locate so both hit the
// same cache; Nominatim asks for no more than 1 req/s, and duplicating it would double that.
// Throws on transport failure so callers can distinguish "no match" from "geocoder down".
async function geocode(q) {
  q = String(q || '').trim();
  if (q.length < 3) return [];
  const key = q.toLowerCase();
  const hit = _geoCache.get(key);
  if (hit && Date.now() - hit.t < GEO_TTL) return hit.results;
  const cc = (db.prepare("SELECT value FROM settings WHERE key='geocode_countrycodes'").get() || {}).value;
  let url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&q=' + encodeURIComponent(q);
  if (cc !== '') url += '&countrycodes=' + encodeURIComponent(cc || 'us');
  const r = await reqJson(https, url, {
    headers: { 'User-Agent': 'NetInv/1.0 (network inventory; +https://management.geekitek.com)', 'Accept-Language': 'en' },
    timeoutMs: 8000
  });
  if (r.status !== 200) throw new Error('geocoder ' + r.status);
  let arr = [];
  try { arr = JSON.parse(r.body); } catch { arr = []; }
  const results = (Array.isArray(arr) ? arr : []).map(x => ({
    label: geoFmt(x.address, x.display_name),
    display: x.display_name,
    lat: x.lat, lon: x.lon
  })).filter(x => x.label);
  _geoCache.set(key, { t: Date.now(), results });
  if (_geoCache.size > 400) _geoCache.delete(_geoCache.keys().next().value);
  return results;
}
app.get('/api/geocode', async (req, res) => {
  try { res.json(await geocode(req.query.q)); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

/**
 * Archived records are hidden from the lists people work from, and reachable on request.
 *
 * Default: active only. `?archived=1` returns only archived; `?archived=all` returns both.
 *
 * Hidden, never gone. Someone looking for a customer who left last year must be able to find them
 * without a database client — that is the whole point of keeping the record. An archive you cannot
 * search is a deletion with extra steps.
 */
function archiveFilter(req, alias = '') {
  const col = (alias ? alias + '.' : '') + 'archived_at';
  const mode = String((req.query || {}).archived || '').toLowerCase();
  if (mode === 'all') return '';
  if (mode === '1' || mode === 'true' || mode === 'only') return `${col} IS NOT NULL`;
  return `${col} IS NULL`;
}
function andWhere(...parts) {
  const p = parts.filter(Boolean);
  return p.length ? ' WHERE ' + p.join(' AND ') : '';
}


// ---- accounts ----
app.get('/api/accounts', (req, res) => {
  const rows = db.prepare(`
    SELECT a.*, p.name AS carrier_name,
      (SELECT COUNT(*) FROM sites s WHERE s.account_id=a.id AND s.archived_at IS NULL) AS site_count
    FROM accounts a LEFT JOIN upstream_providers p ON p.id = a.carrier_id${andWhere(archiveFilter(req, 'a'))}
    ORDER BY COALESCE(p.name, CHAR(255)), a.name`).all();
  rows.forEach(r => { delete r.pin; delete r.portal_password; delete r.portal_username; delete r.security_questions; }); // never expose secrets in the list
  res.json(rows);
});

// Accounts <-> Customers many-to-many helpers
function customerAccounts(custId) {
  return db.prepare(`SELECT a.id, a.name, a.account_number, a.carrier_id, p.name AS carrier_name,
      ac.subaccount_id, sa.name AS subaccount_name
    FROM account_customers ac
    JOIN accounts a ON a.id = ac.account_id
    LEFT JOIN upstream_providers p ON p.id = a.carrier_id
    LEFT JOIN account_subaccounts sa ON sa.id = ac.subaccount_id
    WHERE ac.customer_id=? ORDER BY a.name`).all(custId);
}
function accountCustomers(acctId) { return db.prepare('SELECT c.* FROM account_customers ac JOIN customers c ON c.id=ac.customer_id WHERE ac.account_id=? ORDER BY c.name').all(acctId); }
/**
 * Replace a customer's account links.
 *
 * @param ids   account ids the customer is served by
 * @param subs  optional { accountId: subaccountId } — which sub-account of each, when it matters
 *
 * A sub-account is only kept when it genuinely belongs to the account it was paired with,
 * so re-pointing a customer at a different account can't leave it on a stranger's sub-account.
 */
function setCustomerAccounts(custId, ids, subs) {
  const clean = [...new Set((ids || []).map(Number).filter(Boolean))];
  db.prepare('DELETE FROM account_customers WHERE customer_id=?').run(custId);
  const ins = db.prepare('INSERT OR IGNORE INTO account_customers (account_id, customer_id, subaccount_id) VALUES (?,?,?)');
  for (const a of clean) {
    const want = subs && (subs[a] ?? subs[String(a)]);
    const subId = want ? (db.prepare('SELECT id FROM account_subaccounts WHERE id=? AND account_id=?').get(Number(want), a) || {}).id || null : null;
    ins.run(a, custId, subId);
  }
  db.prepare('UPDATE customers SET account_id=? WHERE id=?').run(clean[0] || null, custId); // keep legacy primary
}
function defaultAccountForCustomer(custId) {
  const r = db.prepare('SELECT account_id FROM account_customers WHERE customer_id=? ORDER BY account_id LIMIT 1').get(custId);
  return r ? r.account_id : null;
}

app.get('/api/accounts/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'not found' });
  a.carrier = a.carrier_id ? db.prepare('SELECT id, name FROM upstream_providers WHERE id=?').get(a.carrier_id) : null;
  a.carrier_name = a.carrier ? a.carrier.name : null;   // the list endpoint exposes this; match it
  a.contacts = db.prepare('SELECT * FROM account_contacts WHERE account_id=?').all(a.id);
  a.previous_isps = db.prepare('SELECT * FROM previous_isps WHERE account_id=?').all(a.id);
  a.customers = accountCustomers(a.id).map(c => ({ ...c, site_count: db.prepare('SELECT COUNT(*) AS n FROM sites WHERE customer_id=? AND archived_at IS NULL').get(c.id).n }));
  a.sites = db.prepare('SELECT * FROM sites WHERE account_id=? ORDER BY (archived_at IS NOT NULL), name').all(a.id).map(withSiteSummary);
  a.device_count = a.sites.filter(s => !s.archived_at).reduce((n, s) => n + s.device_total, 0);
  a.needs_attention = a.sites.filter(s => s.needs_attention).length;
  a.has_pin = !!a.pin;
  a.has_portal_password = !!a.portal_password;
  a.has_security_questions = !!a.security_questions;
  a.subaccounts = db.prepare('SELECT * FROM account_subaccounts WHERE account_id=? ORDER BY id').all(a.id).map(s => subAcctOut(s, req));
  a.has_portal_username = !!a.portal_username;
  if (!isPriv(req)) { delete a.pin; delete a.portal_password; delete a.portal_username; delete a.security_questions; } // sensitive: NOC/Admin only
  res.json(a);
});
// PIN is NOC/Admin-only, mirror the account pattern
function subAcctOut(s, req) { const o = { ...s, has_pin: !!s.pin }; if (!isPriv(req)) delete o.pin; return o; }

app.post('/api/accounts', requireNoc, (req, res) => {
  const b = req.body || {};
  const cost = b.monthly_cost === '' || b.monthly_cost == null ? null : Math.max(0, parseFloat(b.monthly_cost) || 0);
  const info = db.prepare(`INSERT INTO accounts (name, account_number, sub_account, pin, email, portal_url, portal_username, portal_password, security_questions, status, billing_address, notes, monthly_cost, carrier_id, due_day, autopay, payment_method, plan)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(N(b.name), N(b.account_number), N(b.sub_account), N(b.pin), N(b.email), N(b.portal_url), N(b.portal_username), N(b.portal_password), N(b.security_questions), b.status || 'Active', N(b.billing_address), N(b.notes), cost,
      b.carrier_id ? Number(b.carrier_id) : null, dueDay(b.due_day), boolFlag(b.autopay), N(b.payment_method), N(b.plan));
  const id = info.lastInsertRowid;
  for (const c of (b.contacts || [])) {
    db.prepare('INSERT INTO account_contacts (account_id,name,role,email,phone,is_primary,is_billing) VALUES (?,?,?,?,?,?,?)')
      .run(id, N(c.name), N(c.role), N(c.email), N(c.phone), c.is_primary ? 1 : 0, c.is_billing ? 1 : 0);
  }
  for (const p of (b.previous_isps || [])) {
    db.prepare('INSERT INTO previous_isps (account_id,provider,until_label,reason) VALUES (?,?,?,?)')
      .run(id, N(p.provider), N(p.until_label), N(p.reason));
  }
  audit(req, 'create', 'account#' + id, b.name);
  res.json({ id });
});

app.put('/api/accounts/:id', requireNoc, (req, res) => {
  const b = req.body || {};
  db.prepare('UPDATE accounts SET name=?, account_number=?, sub_account=?, email=?, portal_url=?, status=?, billing_address=?, notes=?, due_day=?, autopay=?, payment_method=?, plan=? WHERE id=?')
    .run(N(b.name), N(b.account_number), N(b.sub_account), N(b.email), N(b.portal_url), N(b.status, 'Active'), N(b.billing_address), N(b.notes),
      dueDay(b.due_day), boolFlag(b.autopay), N(b.payment_method), N(b.plan), req.params.id);
  if (b.monthly_cost !== undefined) db.prepare('UPDATE accounts SET monthly_cost=? WHERE id=?').run(b.monthly_cost === '' ? null : Math.max(0, parseFloat(b.monthly_cost) || 0), req.params.id);
  // Absent leaves the carrier alone; empty clears it. Without that distinction a partial update
  // from any other form would silently unassign the carrier.
  if (b.carrier_id !== undefined)
    db.prepare('UPDATE accounts SET carrier_id=? WHERE id=?').run(b.carrier_id ? Number(b.carrier_id) : null, req.params.id);
  if (b.pin) db.prepare('UPDATE accounts SET pin=? WHERE id=?').run(b.pin, req.params.id);
  if (b.portal_password) db.prepare('UPDATE accounts SET portal_password=? WHERE id=?').run(b.portal_password, req.params.id);
  if (b.portal_username !== undefined) db.prepare('UPDATE accounts SET portal_username=? WHERE id=?').run(N(b.portal_username), req.params.id);
  if (b.security_questions) db.prepare('UPDATE accounts SET security_questions=? WHERE id=?').run(b.security_questions, req.params.id);
  audit(req, 'edit', 'account#' + req.params.id, b.name);
  res.json({ ok: true });
});

app.delete('/api/accounts/:id', requireNoc, (req, res) =>
  archiveRecord(req, res, { table: 'accounts', id: req.params.id, label: 'account' }));

app.post('/api/accounts/:id/restore', requireNoc, (req, res) =>
  restoreRecord(req, res, { table: 'accounts', id: req.params.id, label: 'account' }));

// ---- sub-accounts (many per account; each with its own PIN, status, monthly bill) ----
const SUBACCT_STATUS = ['active', 'suspended', 'closed'];
app.get('/api/accounts/:id/subaccounts', (req, res) => {
  res.json(db.prepare('SELECT * FROM account_subaccounts WHERE account_id=? ORDER BY id').all(req.params.id).map(s => subAcctOut(s, req)));
});
// flat list across all accounts (for the device ownership picker)
app.get('/api/subaccounts', (req, res) => {
  res.json(db.prepare('SELECT sa.id, sa.account_id, sa.name, sa.status, a.name AS account_name FROM account_subaccounts sa JOIN accounts a ON a.id=sa.account_id ORDER BY a.name, sa.name').all());
});
app.post('/api/accounts/:id/subaccounts', requireNoc, (req, res) => {
  const a = db.prepare('SELECT id FROM accounts WHERE id=?').get(req.params.id); if (!a) return res.status(404).json({ error: 'account not found' });
  const b = req.body || {}; if (!b.name) return res.status(400).json({ error: 'Sub-account number/name required' });
  const status = SUBACCT_STATUS.includes(b.status) ? b.status : 'active';
  const cost = b.monthly_cost === '' || b.monthly_cost == null ? null : Math.max(0, parseFloat(b.monthly_cost) || 0);
  const info = db.prepare('INSERT INTO account_subaccounts (account_id,name,pin,status,monthly_cost,notes) VALUES (?,?,?,?,?,?)')
    .run(a.id, String(b.name).slice(0, 120), N(b.pin) || null, status, cost, N(b.notes) || null);
  audit(req, 'create', 'account#' + a.id, 'sub-account ' + b.name);
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/accounts/:id/subaccounts/:sid', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM account_subaccounts WHERE id=? AND account_id=?').get(req.params.sid, req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  const b = req.body || {};
  const status = SUBACCT_STATUS.includes(b.status) ? b.status : ex.status;
  const cost = b.monthly_cost === '' ? null : (b.monthly_cost == null ? ex.monthly_cost : Math.max(0, parseFloat(b.monthly_cost) || 0));
  db.prepare('UPDATE account_subaccounts SET name=?, status=?, monthly_cost=?, notes=? WHERE id=?')
    .run(N(b.name, ex.name), status, cost, N(b.notes) || null, ex.id);
  if (b.pin) db.prepare('UPDATE account_subaccounts SET pin=? WHERE id=?').run(String(b.pin), ex.id); // blank = keep
  audit(req, 'edit', 'account#' + req.params.id, 'sub-account#' + ex.id);
  res.json({ ok: true });
});
app.delete('/api/accounts/:id/subaccounts/:sid', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT id FROM account_subaccounts WHERE id=? AND account_id=?').get(req.params.sid, req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  db.prepare('UPDATE sites SET subaccount_id=NULL WHERE subaccount_id=?').run(ex.id);       // don't orphan references
  db.prepare('UPDATE devices SET owner_subaccount_id=NULL WHERE owner_subaccount_id=?').run(ex.id);
  db.prepare('DELETE FROM account_subaccounts WHERE id=?').run(ex.id);
  audit(req, 'delete', 'account#' + req.params.id, 'sub-account#' + ex.id);
  res.json({ ok: true });
});

// ---- sites ----
// returns the sub-account id only if it belongs to the given account, else null (prevents cross-account refs)
function subaccountForAccount(subId, accountId) {
  if (!subId) return null;
  const r = db.prepare('SELECT id FROM account_subaccounts WHERE id=? AND account_id=?').get(Number(subId), Number(accountId));
  return r ? r.id : null;
}
function withSiteSummary(s) {
  const devs = db.prepare('SELECT online FROM devices WHERE assigned_type=\'site\' AND assigned_site_id=?').all(s.id);
  const online = devs.filter(d => d.online).length;
  const conns = db.prepare('SELECT status FROM connections WHERE site_id=?').all(s.id);
  const anyDown = conns.some(c => c.status === 'Down');
  const onFailover = conns.length > 1 && conns.find(c => c.role === 'Primary' && c.status !== 'Up');
  const conn_status = anyDown ? 'Down' : (onFailover ? 'On failover' : 'Up');
  const account = db.prepare('SELECT name FROM accounts WHERE id=?').get(s.account_id);
  const customer = s.customer_id ? db.prepare('SELECT name FROM customers WHERE id=?').get(s.customer_id) : null;
  // Units let an apartment block be one row here instead of one row per tenant.
  const unit_count = db.prepare('SELECT COUNT(*) n FROM site_units WHERE site_id=?').get(s.id).n;
  return {
    ...s, account_name: account ? account.name : null, customer_name: customer ? customer.name : null,
    device_online: online, device_total: devs.length, unit_count,
    conn_status,
    needs_attention: anyDown || online < devs.length
  };
}

app.get('/api/sites', (req, res) => {
  const rows = db.prepare(`SELECT * FROM sites${andWhere(archiveFilter(req))} ORDER BY name`).all().map(withSiteSummary);
  res.json(rows);
});

/**
 * Is there already a site at this address?
 *
 * Called as the address is typed on the customer and site forms, so a second site is never
 * created for a building that already exists. Matching is on the normalised address only —
 * see lib/address.js for why it deliberately doesn't guess.
 */
app.get('/api/sites/lookup', (req, res) => {
  const addr = String(req.query.address || '');
  const key = addressKey(addr);
  const unit = unitFromAddress(addr);
  if (!key) return res.json({ key: null, unit, matches: [] });
  const matches = db.prepare(`SELECT s.id, s.name, s.service_address, s.lat, s.lng, s.is_mdu,
      c.name AS customer_name, (SELECT COUNT(*) FROM site_units u WHERE u.site_id=s.id) AS unit_count
    FROM sites s LEFT JOIN customers c ON c.id=s.customer_id
    WHERE s.addr_key = ? ORDER BY s.name LIMIT 10`).all(key);
  res.json({ key, unit, matches });
});

app.get('/api/sites/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM sites WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not found' });
  const out = withSiteSummary(s);
  out.account = db.prepare('SELECT id, name FROM accounts WHERE id=?').get(s.account_id);
  out.customer = s.customer_id ? db.prepare('SELECT id, name FROM customers WHERE id=?').get(s.customer_id) : null;
  out.subaccount = s.subaccount_id ? db.prepare('SELECT id, name, status FROM account_subaccounts WHERE id=?').get(s.subaccount_id) : null;
  out.connections = db.prepare('SELECT * FROM connections WHERE site_id=? ORDER BY priority').all(s.id).map(resolveConn);
  out.devices = db.prepare('SELECT d.*, m.manufacturer, m.model, m.device_type FROM devices d LEFT JOIN device_models m ON m.id=d.model_id WHERE d.assigned_type=\'site\' AND d.assigned_site_id=? ORDER BY d.name').all(s.id).map(publicDevice);
  out.notes = withNoteAttachments(db.prepare('SELECT * FROM site_notes WHERE site_id=? ORDER BY datetime(created_at) DESC').all(s.id));
  out.units = unitsForSite(s.id);
  res.json(out);
});

function resolveConn(c) {
  let served = '';
  if (c.served_type === 'pop' && c.served_pop_id) {
    const p = db.prepare('SELECT name, lat, lng, address FROM pops WHERE id=?').get(c.served_pop_id);
    served = p ? 'POP · ' + p.name : 'POP';
    c.served_geo = p ? { lat: p.lat, lng: p.lng, address: p.address } : null;
  } else if (c.served_type === 'brokered' && c.served_provider_id) {
    const p = db.prepare('SELECT name FROM upstream_providers WHERE id=?').get(c.served_provider_id);
    served = p ? 'Brokered · ' + p.name : 'Brokered';
  }
  c.served_label = served;
  if (c.circuit_ref_id) { // optional link to the consolidated circuit inventory
    const ck = db.prepare('SELECT id,label,circuit_id,bandwidth,status FROM circuits WHERE id=?').get(c.circuit_ref_id);
    c.circuit = ck ? { id: ck.id, label: ck.label || ck.circuit_id || 'Circuit', bandwidth: ck.bandwidth, status: ck.status } : null;
  }
  return c;
}

app.post('/api/sites', (req, res) => {
  const b = req.body || {};
  // a site is served by one account chosen from its customer's accounts (defaults to the customer's primary)
  const accountId = b.account_id || defaultAccountForCustomer(b.customer_id);
  if (!accountId) return res.status(400).json({ error: 'A customer (with at least one account) is required' });
  const subId = subaccountForAccount(b.subaccount_id, accountId); // only keep if it belongs to this account
  const info = db.prepare('INSERT INTO sites (account_id,customer_id,name,service_address,lat,lng,status,current_mgmt_ip,current_public_ip,notes,subaccount_id,is_mdu,addr_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(N(accountId), N(b.customer_id || null), N(b.name), N(b.service_address), N(b.lat || null), N(b.lng || null), b.status || 'Active', N(b.current_mgmt_ip), N(b.current_public_ip), N(b.notes), subId,
      b.is_mdu ? 1 : 0, addressKey(b.service_address) || null);
  audit(req, 'create', 'site#' + info.lastInsertRowid, b.name);
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/sites/:id', (req, res) => {
  const b = req.body || {};
  const ex = db.prepare('SELECT * FROM sites WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  // merge: fields not in the body keep their current values (so a customer-only change can't wipe the site)
  const customerId = b.customer_id !== undefined ? b.customer_id : ex.customer_id;
  const accountId = b.account_id || (b.customer_id !== undefined && b.customer_id !== ex.customer_id ? defaultAccountForCustomer(customerId) : null) || ex.account_id;
  const subId = b.subaccount_id !== undefined ? subaccountForAccount(b.subaccount_id, accountId) : (subaccountForAccount(ex.subaccount_id, accountId)); // clear if it no longer belongs to the account
  const addr = N(b.service_address, ex.service_address);
  db.prepare('UPDATE sites SET account_id=?, customer_id=?, name=?, service_address=?, lat=?, lng=?, status=?, current_mgmt_ip=?, current_public_ip=?, notes=?, subaccount_id=?, is_mdu=?, addr_key=? WHERE id=?')
    .run(N(accountId), N(customerId || null), N(b.name, ex.name), addr,
         b.lat === undefined ? ex.lat : (b.lat || null), b.lng === undefined ? ex.lng : (b.lng || null),
         N(b.status, ex.status), N(b.current_mgmt_ip, ex.current_mgmt_ip), N(b.current_public_ip, ex.current_public_ip), N(b.notes, ex.notes), subId,
         b.is_mdu === undefined ? ex.is_mdu : (b.is_mdu ? 1 : 0), addressKey(addr) || null, req.params.id);
  audit(req, 'edit', 'site#' + req.params.id, b.name || ex.name);
  res.json({ ok: true });
});

// ---- carriers ----
//
// A carrier is the company (Cox, Verizon, AT&T); an account is one billing relationship with it.
// Stored in upstream_providers, which circuits already treat as the carrier list — see the note in
// db.js for why this isn't a separate table.
app.get('/api/carriers', (req, res) => {
  res.json(db.prepare(`SELECT p.id, p.name, p.provider_type,
      (SELECT COUNT(*) FROM accounts a WHERE a.carrier_id = p.id) AS account_count
    FROM upstream_providers p WHERE COALESCE(p.vendor_kind,'carrier')='carrier' AND p.archived_at IS NULL ORDER BY p.name`).all());
});

app.post('/api/carriers', requireNoc, (req, res) => {
  const name = String((req.body || {}).name || '').trim();
  if (!name) return res.status(400).json({ error: 'Carrier name required' });
  const dupe = db.prepare('SELECT id, name FROM upstream_providers WHERE LOWER(name)=LOWER(?)').get(name);
  if (dupe) return res.status(409).json({ error: `"${dupe.name}" already exists` });
  const info = db.prepare("INSERT INTO upstream_providers (name, provider_type, vendor_kind, created_at) VALUES (?,?,'carrier',datetime('now'))")
    .run(name.slice(0, 80), N((req.body || {}).provider_type) || 'Carrier');
  audit(req, 'create', 'carrier#' + info.lastInsertRowid, name);
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/carriers/:id', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM upstream_providers WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  const name = String((req.body || {}).name ?? ex.name).trim();
  if (!name) return res.status(400).json({ error: 'Carrier name required' });
  const dupe = db.prepare('SELECT id FROM upstream_providers WHERE LOWER(name)=LOWER(?) AND id<>?').get(name, ex.id);
  if (dupe) return res.status(409).json({ error: `"${name}" already exists` });
  db.prepare('UPDATE upstream_providers SET name=?, provider_type=? WHERE id=?')
    .run(name.slice(0, 80), N((req.body || {}).provider_type, ex.provider_type), ex.id);
  audit(req, 'edit', 'carrier#' + ex.id, name);
  res.json({ ok: true });
});

// A carrier is a vendor, and a vendor is a business record: removing one deactivates it. The old
// hard delete refused whenever anything referenced the carrier — which, for any carrier worth
// removing, was always. Accounts, devices and circuits keep pointing at it and keep its name.
app.delete('/api/carriers/:id', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM upstream_providers WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  if (ex.archived_at) return res.status(409).json({ error: 'Already deactivated' });
  db.prepare("UPDATE upstream_providers SET archived_at=datetime('now'), archived_by=?, archived_reason=? WHERE id=?")
    .run((req.user && req.user.email) || null, N(String((req.body || {}).reason || '').trim()) || null, ex.id);
  db.prepare('UPDATE expense_recurring SET active=0 WHERE vendor_id=? AND active=1').run(ex.id);
  audit(req, 'archive', 'carrier#' + ex.id, ex.name);
  res.json({ ok: true, archived: true });
});

// ---- units within a site (MDUs) ----
//
// A building is one site. Each subscriber in it is a unit, so an apartment block appears once in
// the sites list rather than once per tenant, and the address is entered once.
function unitsForSite(siteId) {
  return db.prepare(`SELECT u.*, c.name AS customer_name,
      (SELECT COUNT(*) FROM devices d WHERE d.unit_id = u.id) AS device_count
    FROM site_units u LEFT JOIN customers c ON c.id = u.customer_id
    WHERE u.site_id = ?
    -- Natural order: strip the leading word ("Unit ", "Apt ") and sort on the number, so Unit 2
    -- comes before Unit 10. SQLite has no regex, so LTRIM with a character set does the work.
    -- Labels with no number cast to 0 and fall back to alphabetical, which is what you want for
    -- "Suite A" / "Suite B".
    ORDER BY CAST(LTRIM(u.label, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ #.-') AS INTEGER), u.label`).all(siteId);
}

app.get('/api/sites/:id/units', (req, res) => res.json(unitsForSite(req.params.id)));

app.post('/api/sites/:id/units', requireNoc, (req, res) => {
  const site = db.prepare('SELECT id FROM sites WHERE id=?').get(req.params.id);
  if (!site) return res.status(404).json({ error: 'site not found' });
  const b = req.body || {};
  const label = String(b.label || '').trim();
  if (!label) return res.status(400).json({ error: 'Unit label required (e.g. "Unit 101")' });
  const dupe = db.prepare('SELECT id FROM site_units WHERE site_id=? AND LOWER(label)=LOWER(?)').get(site.id, label);
  if (dupe) return res.status(409).json({ error: `"${label}" already exists at this site` });
  const info = db.prepare('INSERT INTO site_units (site_id,label,customer_id,status,notes) VALUES (?,?,?,?,?)')
    .run(site.id, label.slice(0, 60), N(b.customer_id || null), b.status || 'Active', N(b.notes));
  // A site with units is an MDU by definition; flag it so the list renders it as one.
  db.prepare('UPDATE sites SET is_mdu=1 WHERE id=?').run(site.id);
  audit(req, 'create', 'site_unit#' + info.lastInsertRowid, label);
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/units/:id', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM site_units WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  const b = req.body || {};
  const label = b.label !== undefined ? String(b.label).trim() : ex.label;
  if (!label) return res.status(400).json({ error: 'Unit label required' });
  const dupe = db.prepare('SELECT id FROM site_units WHERE site_id=? AND LOWER(label)=LOWER(?) AND id<>?').get(ex.site_id, label, ex.id);
  if (dupe) return res.status(409).json({ error: `"${label}" already exists at this site` });
  db.prepare('UPDATE site_units SET label=?, customer_id=?, status=?, notes=? WHERE id=?')
    .run(label.slice(0, 60),
      b.customer_id === undefined ? ex.customer_id : (b.customer_id || null),
      N(b.status, ex.status), N(b.notes, ex.notes), ex.id);
  audit(req, 'edit', 'site_unit#' + ex.id, label);
  res.json({ ok: true });
});

app.delete('/api/units/:id', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM site_units WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  const devices = db.prepare('SELECT COUNT(*) n FROM devices WHERE unit_id=?').get(ex.id).n;
  if (devices) return res.status(409).json({ error: `${devices} device(s) are assigned to this unit — move them first` });
  db.prepare('DELETE FROM site_units WHERE id=?').run(ex.id);
  audit(req, 'delete', 'site_unit#' + ex.id, ex.label);
  res.json({ ok: true });
});

// ---- customers (end clients; many-to-many with accounts) ----
const accountIdsFrom = b => { const ids = b.account_ids || (b.account_id ? [b.account_id] : []); return [...new Set(ids.map(Number).filter(Boolean))]; };
app.get('/api/customers', (req, res) => {
  const acct = req.query.account_id ? Number(req.query.account_id) : null;
  const where = andWhere(
    acct ? 'c.id IN (SELECT customer_id FROM account_customers WHERE account_id=' + acct + ')' : '',
    archiveFilter(req, 'c'));
  const rows = db.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM sites s WHERE s.customer_id=c.id AND s.archived_at IS NULL) AS site_count,
      (SELECT GROUP_CONCAT(a.name, ', ') FROM account_customers ac JOIN accounts a ON a.id=ac.account_id WHERE ac.customer_id=c.id) AS account_names
    FROM customers c${where} ORDER BY c.name`).all();
  res.json(rows);
});
/**
 * Which carrier accounts is this customer actually served on?
 *
 * Derived rather than stored. The answer already exists in the records you fill in anyway — the
 * site names the account and sub-account, the hardware names the carrier it sits on — so asking
 * for it again on the customer would be a third place to keep in step, and the one most likely to
 * go stale.
 *
 * Identical carrier/account/sub-account combinations collapse into one line, listing where the
 * evidence came from.
 */
function customerServiceLines(customerId) {
  const lines = new Map();
  const add = (key, base, source) => {
    if (!lines.has(key)) lines.set(key, { ...base, sources: [] });
    lines.get(key).sources.push(source);
  };

  // What was set directly on the customer. Listed first because it's stated rather than inferred,
  // and it means the page shows something before any site or hardware exists.
  for (const a of customerAccounts(customerId)) {
    add(`a${a.id}:s${a.subaccount_id || 0}`, {
      carrier: a.carrier_name || null, carrier_id: a.carrier_id || null,
      account: a.name, account_id: a.id, account_number: a.account_number || null,
      subaccount: a.subaccount_name || null, subaccount_id: a.subaccount_id || null
    }, { type: 'customer', id: customerId, label: 'set on the customer' });
  }

  const acctOf = id => id ? db.prepare(`SELECT a.id, a.name, a.account_number, a.carrier_id, p.name AS carrier_name
      FROM accounts a LEFT JOIN upstream_providers p ON p.id = a.carrier_id WHERE a.id=?`).get(id) : null;
  const subOf = id => id ? db.prepare('SELECT id, name FROM account_subaccounts WHERE id=?').get(id) : null;

  // Sites belonging to this customer, plus sites where they occupy a unit.
  const siteIds = new Set();
  for (const s of db.prepare('SELECT id FROM sites WHERE customer_id=?').all(customerId)) siteIds.add(s.id);
  for (const u of db.prepare('SELECT site_id FROM site_units WHERE customer_id=?').all(customerId)) siteIds.add(u.site_id);

  for (const sid of siteIds) {
    const site = db.prepare('SELECT id, name, account_id, subaccount_id FROM sites WHERE id=?').get(sid);
    if (!site) continue;
    const a = acctOf(site.account_id), sub = subOf(site.subaccount_id);
    if (!a) continue;
    add(`a${a.id}:s${sub ? sub.id : 0}`, {
      carrier: a.carrier_name || null, carrier_id: a.carrier_id || null,
      account: a.name, account_id: a.id, account_number: a.account_number || null,
      subaccount: sub ? sub.name : null, subaccount_id: sub ? sub.id : null
    }, { type: 'site', id: site.id, label: site.name });
  }

  // Hardware carries its own carrier account, which is often the one that actually gets billed.
  const devs = db.prepare(`SELECT d.id, d.name, d.carrier_id, d.owner_org, d.owner_account, d.owner_sub_account,
      d.owner_subaccount_id, p.name AS carrier_name
    FROM devices d LEFT JOIN upstream_providers p ON p.id = d.carrier_id
    WHERE (d.assigned_type='site' AND d.assigned_site_id IN (SELECT id FROM sites WHERE customer_id=?))
       OR d.unit_id IN (SELECT id FROM site_units WHERE customer_id=?)`).all(customerId, customerId);

  // A device records its carrier account as free text. Where that text names an account we
  // actually hold, resolve it to the real one and key the line the same way the site line is
  // keyed — otherwise the identical relationship appears twice, once as "GEEKFILTE LLC" from the
  // site and once as "942797643" from the hardware, and the page looks like a discrepancy.
  const acctByText = t => {
    const v = String(t || '').trim();
    if (!v) return null;
    return db.prepare(`SELECT a.id, a.name, a.account_number, a.carrier_id, p.name AS carrier_name
      FROM accounts a LEFT JOIN upstream_providers p ON p.id = a.carrier_id
      WHERE LOWER(a.name)=LOWER(?) OR (a.account_number IS NOT NULL AND TRIM(a.account_number)=?) LIMIT 1`).get(v, v);
  };

  for (const d of devs) {
    const sub = subOf(d.owner_subaccount_id);
    const carrier = d.carrier_name || d.owner_org || null;
    const acctText = d.owner_account || null;
    const subText = sub ? sub.name : (d.owner_sub_account || null);
    if (!carrier && !acctText && !subText) continue;   // nothing recorded on this device
    const real = acctByText(acctText);
    if (real) {
      add(`a${real.id}:s${sub ? sub.id : 0}`, {
        carrier: real.carrier_name || carrier, carrier_id: real.carrier_id || d.carrier_id || null,
        account: real.name, account_id: real.id, account_number: real.account_number || null,
        subaccount: sub ? sub.name : null, subaccount_id: sub ? sub.id : null
      }, { type: 'device', id: d.id, label: d.name });
      continue;
    }
    add(`d:${(carrier || '').toLowerCase()}|${(acctText || '').toLowerCase()}|${(subText || '').toLowerCase()}`, {
      carrier, carrier_id: d.carrier_id || null,
      account: acctText, account_id: null, account_number: null,
      subaccount: subText, subaccount_id: sub ? sub.id : null
    }, { type: 'device', id: d.id, label: d.name });
  }

  const out = [...lines.values()];

  // "Account X, sub-account unspecified" isn't a separate service line — it's the same one with
  // less detail. Where something more specific is known for that account, fold the vague entry
  // into it rather than showing the relationship twice.
  //
  // Two DIFFERENT sub-accounts on the same account are left as separate lines on purpose: that's
  // a genuine mismatch worth seeing, not noise to tidy away.
  const specific = new Set(out.filter(l => l.account_id && l.subaccount_id).map(l => l.account_id));
  const merged = [];
  for (const l of out) {
    if (l.account_id && !l.subaccount_id && specific.has(l.account_id)) {
      for (const target of out) if (target.account_id === l.account_id && target.subaccount_id) target.sources.push(...l.sources);
      continue;
    }
    merged.push(l);
  }
  return merged;
}

app.get('/api/customers/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  c.accounts = customerAccounts(c.id);
  c.account = c.accounts[0] || null; // legacy convenience
// A RECORD'S OWN PAGE SHOWS EVERYTHING THAT EVER BELONGED TO IT, archived children included,
// sorted last. The lists people work from hide archived records; the record's own page is the one
// place where "what did we ever have here?" is the question being asked, and hiding half the answer
// there would make the archive useless exactly where it matters. The counts above stay live-only,
// so a customer with four closed sites and one open one does not read as five.
  c.sites = db.prepare('SELECT * FROM sites WHERE customer_id=? ORDER BY (archived_at IS NOT NULL), name').all(c.id).map(withSiteSummary);
  const liveSites = c.sites.filter(s => !s.archived_at);
  c.device_count = liveSites.reduce((n, s) => n + s.device_total, 0);
  c.needs_attention = liveSites.filter(s => s.needs_attention).length;
  c.archived_site_count = c.sites.length - liveSites.length;
  c.has_portal_password = !!c.portal_password; delete c.portal_password;
  c.service = customerServiceLines(c.id);
  res.json(c);
});
app.post('/api/customers', requireNoc, (req, res) => {
  const b = req.body || {};
  const ids = accountIdsFrom(b);
  if (!ids.length) return res.status(400).json({ error: 'Pick at least one account' });
  if (!b.name) return res.status(400).json({ error: 'Customer name required' });
  const info = db.prepare('INSERT INTO customers (account_id,name,status,notes,billing_email,sms_number,whatsapp_number,preferred_channel) VALUES (?,?,?,?,?,?,?,?)')
    .run(ids[0], N(b.name), b.status || 'Active', N(b.notes), N(b.billing_email), N(normPhone(b.sms_number) || null), N(normPhone(b.whatsapp_number) || null), N(['email', 'sms', 'whatsapp', 'imessage'].includes(b.preferred_channel) ? b.preferred_channel : null));
  setCustomerAccounts(info.lastInsertRowid, ids, b.account_subaccounts);
  audit(req, 'create', 'customer#' + info.lastInsertRowid, b.name);
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/customers/:id', requireNoc, (req, res) => {
  const b = req.body || {};
  const ex = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'not found' });
  const nextStatus = N(b.status, ex.status);
  db.prepare('UPDATE customers SET name=?, status=?, notes=?, billing_email=? WHERE id=?').run(N(b.name, ex.name), nextStatus, N(b.notes), N(b.billing_email, ex.billing_email), req.params.id);
  if (b.sms_number !== undefined) db.prepare('UPDATE customers SET sms_number=? WHERE id=?').run(normPhone(b.sms_number) || null, req.params.id);
  if (b.whatsapp_number !== undefined) db.prepare('UPDATE customers SET whatsapp_number=? WHERE id=?').run(normPhone(b.whatsapp_number) || null, req.params.id);
  if (b.preferred_channel !== undefined) db.prepare('UPDATE customers SET preferred_channel=? WHERE id=?').run(['email', 'sms', 'whatsapp', 'imessage'].includes(b.preferred_channel) ? b.preferred_channel : null, req.params.id);
  if (b.account_ids !== undefined || b.account_id !== undefined) {
    const ids = accountIdsFrom(b);
    if (!ids.length) return res.status(400).json({ error: 'A customer must have at least one account' });
    setCustomerAccounts(req.params.id, ids, b.account_subaccounts);
  }
  if (b.portal_enabled !== undefined && nextStatus !== 'Closed') db.prepare('UPDATE customers SET portal_enabled=? WHERE id=?').run(b.portal_enabled ? 1 : 0, req.params.id);
  if (b.portal_password) db.prepare('UPDATE customers SET portal_password=? WHERE id=?').run(hashPassword(String(b.portal_password)), req.params.id);
  // Setting the status by hand is the same act as the Deactivate / Reactivate buttons, and must do
  // the same things — otherwise "Closed" typed into the edit form would leave the portal open and the
  // recurring invoices running, and the two ways of closing a customer would quietly disagree.
  const closing = nextStatus === 'Closed' && !ex.archived_at;
  const reopening = nextStatus !== 'Closed' && ex.archived_at;
  if (closing) {
    db.prepare("UPDATE customers SET archived_at=datetime('now'), archived_by=?, archived_reason=COALESCE(?, archived_reason) WHERE id=?")
      .run((req.user && req.user.email) || null, N(b.archived_reason), ex.id);
    customerDeactivateEffects(ex.id);
  } else if (reopening) {
    db.prepare('UPDATE customers SET archived_at=NULL, archived_by=NULL, archived_reason=NULL WHERE id=?').run(ex.id);
  }
  audit(req, closing ? 'archive' : 'edit', 'customer#' + req.params.id,
    closing ? `${ex.name} — deactivated from the edit form` : reopening ? `restored from archive: ${ex.name}` : b.name);
  res.json({ ok: true });
});
/**
 * Archiving, which is what "delete" means here.
 *
 * A customer who leaves does not stop having existed. Their signed agreements, the sites they were
 * served at, the tickets they raised and the invoices they were sent are the company's record of
 * what happened, and somebody will want them years later — for a dispute, an audit, a tax question,
 * or just "did we ever serve this address?".
 *
 * So nothing is destroyed. The record is marked archived with who, when and why, and drops out of
 * the lists people work from. Everything hanging off it — documents, files, history — stays exactly
 * where it is and stays readable.
 *
 * This also removes a real problem the old delete had: it REFUSED whenever anything still pointed at
 * the customer, which is precisely the case for any customer worth keeping. The only customers you
 * could delete were ones with no history, and those are the ones it costs nothing to keep.
 */
function archiveRecord(req, res, { table, id, label, extra = () => {} }) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  if (row.archived_at) return res.status(409).json({ error: 'Already archived' });

  const reason = String((req.body || {}).reason || '').trim() || null;
  db.prepare(`UPDATE ${table} SET archived_at=datetime('now'), archived_by=?, archived_reason=? WHERE id=?`)
    .run((req.user && req.user.email) || null, reason, id);
  try { extra(row); } catch (e) { console.warn('archive side-effect:', e.message); }
  audit(req, 'archive', `${label}#${id}`, `${displayOf(row)}${reason ? ' — ' + reason : ''}`);
  return res.json({ ok: true, archived: true });
}

/**
 * Something readable for the audit line.
 *
 * Not every archivable table has a `name`: a circuit is identified by its label or its carrier
 * circuit ID. An audit entry reading "archived circuit#412 —" tells you nothing a year later, which
 * is the only time anybody reads it.
 */
function displayOf(row) {
  return row.name || row.label || row.circuit_id || row.code || row.serial || '';
}

function restoreRecord(req, res, { table, id, label, extra = () => {}, note = null }) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  db.prepare(`UPDATE ${table} SET archived_at=NULL, archived_by=NULL, archived_reason=NULL WHERE id=?`).run(id);
  try { extra(row); } catch (e) { console.warn('restore side-effect:', e.message); }
  audit(req, 'edit', `${label}#${id}`, `restored from archive: ${displayOf(row)}`);
  return res.json(note ? { ok: true, archived: false, note } : { ok: true, archived: false });
}

// What deactivating a customer STOPS, as opposed to what it keeps.
//
// Two versions of this were written in parallel and merged here. One ended portal access and marked
// the customer Closed; the other kept who/when/why and hid the record from lists. Both were right,
// and this does all of it:
//
//   * status = 'Closed', so the pill on every screen says so;
//   * portal sessions and login tokens are revoked, so access ends now rather than when a cookie expires;
//   * RECURRING BILLING IS PAUSED. A deactivated customer who keeps getting invoiced every month is
//     the most expensive way this feature could be wrong.
//
// portal_enabled is left as it was, so reactivating brings the portal back without anyone having to
// remember it was on. Access is refused by `archived_at` on every login path instead.
function customerDeactivateEffects(id) {
  db.prepare("UPDATE customers SET status='Closed' WHERE id=?").run(id);
  db.prepare('DELETE FROM portal_sessions WHERE customer_id=?').run(id);
  db.prepare('DELETE FROM portal_login_tokens WHERE customer_id=?').run(id);
  db.prepare('UPDATE bill_recurring SET active=0 WHERE customer_id=? AND active=1').run(id);
}

app.delete('/api/customers/:id', requireNoc, (req, res) =>
  archiveRecord(req, res, {
    table: 'customers', id: req.params.id, label: 'customer',
    extra: (c) => customerDeactivateEffects(c.id)
  }));

// Reactivating does NOT restart recurring billing. Which schedules should resume, and from when, is a
// decision about money that a Reactivate button should not make on someone's behalf; they are left
// paused and visible on the Billing page.
function customerReactivateEffects(id) {
  db.prepare("UPDATE customers SET status='Active' WHERE id=? AND COALESCE(status,'')='Closed'").run(id);
}
app.post('/api/customers/:id/restore', requireNoc, (req, res) =>
  restoreRecord(req, res, {
    table: 'customers', id: req.params.id, label: 'customer',
    extra: (c) => customerReactivateEffects(c.id),
    note: 'Recurring billing stays paused — resume it on the Billing page if it should continue.'
  }));

app.delete('/api/sites/:id', requireNoc, (req, res) =>
  archiveRecord(req, res, {
    table: 'sites', id: req.params.id, label: 'site',
    extra: (s) => {
      // Hardware comes back to the pool — a router does not stay assigned to a site nobody serves —
      // but the site record, its notes, its access history and its documents all stay.
      db.prepare("UPDATE devices SET assigned_type=NULL, assigned_site_id=NULL, associated_connection_id=NULL WHERE assigned_type='site' AND assigned_site_id=?").run(s.id);
    }
  }));

app.post('/api/sites/:id/restore', requireNoc, (req, res) =>
  restoreRecord(req, res, { table: 'sites', id: req.params.id, label: 'site' }));

app.delete('/api/connections/:id', requireNoc, (req, res) => {
  const c = db.prepare('SELECT * FROM connections WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  db.prepare('UPDATE devices SET associated_connection_id=NULL WHERE associated_connection_id=?').run(c.id);
  db.prepare('DELETE FROM connections WHERE id=?').run(c.id);
  audit(req, 'delete', 'connection#' + c.id, 'site#' + c.site_id);
  res.json({ ok: true });
});

// ---- POP sites (owned infrastructure; NOC/Admin manage) ----
function withPopSummary(p) {
  const devs = db.prepare("SELECT online FROM devices WHERE assigned_type='pop' AND assigned_pop_id=?").all(p.id);
  return { ...p, device_online: devs.filter(d => d.online).length, device_total: devs.length };
}
app.get('/api/pops', (req, res) => {
  res.json(db.prepare(`SELECT * FROM pops${andWhere(archiveFilter(req))} ORDER BY name`).all().map(withPopSummary));
});
app.get('/api/pops/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM pops WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const out = withPopSummary(p);
  out.devices = db.prepare("SELECT d.*, m.manufacturer, m.model, m.device_type FROM devices d LEFT JOIN device_models m ON m.id=d.model_id WHERE d.assigned_type='pop' AND d.assigned_pop_id=? ORDER BY d.name").all(p.id).map(publicDevice);
  out.served_sites = db.prepare(`SELECT DISTINCT s.id, s.name FROM sites s JOIN connections c ON c.site_id=s.id WHERE c.served_type='pop' AND c.served_pop_id=? ORDER BY s.name`).all(p.id);
  out.notes = withNoteAttachments(db.prepare('SELECT * FROM pop_notes WHERE pop_id=? ORDER BY datetime(created_at) DESC').all(p.id));
  res.json(out);
});
// NOTE: POP upstream feeds used to live in `pop_circuits` with their own CRUD here. They were merged
// into the single `circuits` inventory (see db.js 'popcircuits_merged'); use /api/circuits?ref=pop:<id>.

// ---- circuits (standalone A<->Z inventory; endpoints are site | pop | carrier) ----
// 'carrier' = upstream_providers lookup (brokered transit). 'account' = a real carrier/distributor
// account you hold (Cox etc, with account numbers + sub-accounts) — POP upstream feeds use these.
const CIRCUIT_ENDPOINT_TYPES = ['site', 'pop', 'carrier', 'account', 'structure'];
const CIRCUIT_STATUS = ['Up', 'Standby', 'Down', 'Planned', 'Decommissioned'];
function endpointName(type, refId) {
  if (!refId) return null;
  if (type === 'site') { const r = db.prepare('SELECT name FROM sites WHERE id=?').get(refId); return r ? r.name : null; }
  if (type === 'pop') { const r = db.prepare('SELECT name FROM pops WHERE id=?').get(refId); return r ? r.name : null; }
  if (type === 'carrier') { const r = db.prepare('SELECT name FROM upstream_providers WHERE id=?').get(refId); return r ? r.name : null; }
  if (type === 'account') { const r = db.prepare('SELECT name FROM accounts WHERE id=?').get(refId); return r ? r.name : null; }
  if (type === 'structure') { const r = db.prepare('SELECT name FROM fiber_structures WHERE id=?').get(refId); return r ? r.name : null; }
  return null;
}
const endpointHref = (type, refId) => (type === 'site' ? '#/site/' + refId : type === 'pop' ? '#/pop/' + refId : type === 'account' ? '#/account/' + refId : type === 'structure' ? '#/fiber/structure/' + refId : null);
const INTERNAL_ENDPOINTS = ['site', 'pop', 'structure']; // at least one end must be our own plant
/**
 * Which circuits belong on the Circuits page.
 *
 * A circuit is a SERVICE circuit — ours to manage, bill and troubleshoot — when at least one end is
 * one of our sites or POPs. A circuit whose ends are both fiber structures came from the GIS import:
 * it is a Zayo customer's circuit riding strands we can see, useful when tracing plant and nothing
 * else. Those live in the GIS only. The rule is derived from the endpoints rather than stored, so
 * the moment someone ties a GIS circuit to one of our sites or POPs it appears on the Circuits page,
 * and taking that end off puts it back in the GIS.
 */
const SERVICE_ENDPOINTS = ['site', 'pop'];
const IN_SERVICE_SQL = "(a_type IN ('site','pop') OR z_type IN ('site','pop'))";
const isGisOnlyCircuit = (c) => !SERVICE_ENDPOINTS.includes(c.a_type) && !SERVICE_ENDPOINTS.includes(c.z_type);
function decorateCircuit(c) {
  return {
    ...c,
    gis_only: isGisOnlyCircuit(c),
    a_name: endpointName(c.a_type, c.a_ref_id), a_href: endpointHref(c.a_type, c.a_ref_id),
    z_name: endpointName(c.z_type, c.z_ref_id), z_href: endpointHref(c.z_type, c.z_ref_id),
    provider_name: c.provider_id ? (db.prepare('SELECT name FROM upstream_providers WHERE id=?').get(c.provider_id) || {}).name : null
  };
}
// validate + normalize an endpoint from the request body ({a_type,a_ref_id} etc)
function validEndpoint(type, refId) {
  if (!CIRCUIT_ENDPOINT_TYPES.includes(type)) return { error: 'endpoint type must be site, pop, or carrier' };
  if (!refId) return { error: 'pick an endpoint' };
  if (!endpointName(type, refId)) return { error: 'endpoint not found' };
  return { ok: true };
}
app.get('/api/circuits-options', (req, res) => {
  res.json({
    sites: db.prepare('SELECT id, name FROM sites ORDER BY name').all(),
    pops: db.prepare('SELECT id, name FROM pops ORDER BY name').all(),
    carriers: db.prepare("SELECT id, name FROM upstream_providers WHERE COALESCE(vendor_kind,'carrier')='carrier' AND archived_at IS NULL ORDER BY name").all(),
    accounts: db.prepare('SELECT id, name FROM accounts ORDER BY name').all()
  });
});
// How many circuits are held in the GIS only, for the note on the Circuits page.
app.get('/api/circuits-gis-count', (req, res) => {
  res.json({ count: db.prepare(`SELECT COUNT(*) n FROM circuits WHERE NOT ${IN_SERVICE_SQL} AND archived_at IS NULL`).get().n });
});
app.get('/api/circuits', (req, res) => {
  const q = '%' + String(req.query.q || '').trim() + '%'; const st = String(req.query.status || '');
  // scope: 'service' (default) = on the Circuits page; 'gis' = fiber-plant circuits only; 'all'.
  // A ref= lookup (a site's or POP's own circuits) is already specific, so it is not narrowed further.
  const scope = req.query.ref ? 'all' : (['gis', 'all'].includes(req.query.scope) ? req.query.scope : 'service');
  const scopeSql = scope === 'service' ? IN_SERVICE_SQL : scope === 'gis' ? `NOT ${IN_SERVICE_SQL}` : '';
  let rows = db.prepare(`SELECT * FROM circuits${andWhere(archiveFilter(req), scopeSql)} ORDER BY id DESC`).all().map(decorateCircuit);
  if (req.query.ref) { const [t, idr] = String(req.query.ref).split(':'); const rid = Number(idr); rows = rows.filter(c => (c.a_type === t && c.a_ref_id === rid) || (c.z_type === t && c.z_ref_id === rid)); }
  if (st) rows = rows.filter(c => c.status === st);
  if (req.query.q) { const needle = String(req.query.q).toLowerCase(); rows = rows.filter(c => [c.label, c.circuit_id, c.a_name, c.z_name, c.provider_name, c.bandwidth, c.ctype].some(x => (x || '').toLowerCase().includes(needle))); }
  res.json(rows);
});
app.get('/api/circuits/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM circuits WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const out = decorateCircuit(c);
  // fibre strands carrying this circuit (set by the IQGeo importer or by hand)
  out.strands = db.prepare(`SELECT s.id, s.position, s.color, s.tube, s.status, s.label,
      cb.id AS cable_id, cb.name AS cable_name, cb.strand_count
    FROM fiber_strands s JOIN fiber_cables cb ON cb.id=s.cable_id
    WHERE s.assigned_type='circuit' AND s.assigned_id=? ORDER BY cb.name, s.position`).all(c.id);
  res.json(out);
});
function circuitFromBody(b) {
  const a = validEndpoint(b.a_type, Number(b.a_ref_id) || null); if (a.error) return { error: 'A-end: ' + a.error };
  const z = validEndpoint(b.z_type, Number(b.z_ref_id) || null); if (z.error) return { error: 'Z-end: ' + z.error };
  if (!INTERNAL_ENDPOINTS.includes(b.a_type) && !INTERNAL_ENDPOINTS.includes(b.z_type)) return { error: 'At least one end must be your own site or POP' };
  if (b.a_type === b.z_type && Number(b.a_ref_id) === Number(b.z_ref_id)) return { error: 'A circuit needs two different endpoints' };
  const status = CIRCUIT_STATUS.includes(b.status) ? b.status : 'Up';
  const cost = b.monthly_cost === '' || b.monthly_cost == null ? null : Math.max(0, parseFloat(b.monthly_cost) || 0) || null;
  return { vals: { label: N(b.label) || null, a_type: b.a_type, a_ref_id: Number(b.a_ref_id), z_type: b.z_type, z_ref_id: Number(b.z_ref_id), provider_id: b.provider_id ? Number(b.provider_id) : null, circuit_id: N(b.circuit_id) || null, ctype: N(b.ctype) || null, bandwidth: N(b.bandwidth) || null, status, monthly_cost: cost, install_date: N(b.install_date) || null, notes: N(b.notes) || null } };
}
app.post('/api/circuits', requireNoc, (req, res) => {
  const r = circuitFromBody(req.body || {}); if (r.error) return res.status(400).json({ error: r.error });
  const v = r.vals;
  const info = db.prepare(`INSERT INTO circuits (label,a_type,a_ref_id,z_type,z_ref_id,provider_id,circuit_id,ctype,bandwidth,status,monthly_cost,install_date,notes)
    VALUES (@label,@a_type,@a_ref_id,@z_type,@z_ref_id,@provider_id,@circuit_id,@ctype,@bandwidth,@status,@monthly_cost,@install_date,@notes)`).run(v);
  audit(req, 'create', 'circuit#' + info.lastInsertRowid, v.label || (endpointName(v.a_type, v.a_ref_id) + ' ↔ ' + endpointName(v.z_type, v.z_ref_id)));
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/circuits/:id', requireNoc, (req, res) => {
  const ex = db.prepare('SELECT * FROM circuits WHERE id=?').get(req.params.id); if (!ex) return res.status(404).json({ error: 'not found' });
  const r = circuitFromBody(req.body || {}); if (r.error) return res.status(400).json({ error: r.error });
  const v = r.vals;
  db.prepare(`UPDATE circuits SET label=@label,a_type=@a_type,a_ref_id=@a_ref_id,z_type=@z_type,z_ref_id=@z_ref_id,provider_id=@provider_id,circuit_id=@circuit_id,ctype=@ctype,bandwidth=@bandwidth,status=@status,monthly_cost=@monthly_cost,install_date=@install_date,notes=@notes WHERE id=@id`).run({ ...v, id: Number(req.params.id) });
  audit(req, 'edit', 'circuit#' + req.params.id, v.label || '');
  res.json({ ok: true });
});
// A disconnected circuit is archived, not deleted.
//
// The circuit record is what tells you what a carrier billed for, which strands were lit, and what
// was in place on the day something broke. Disputes about circuits arrive months after the
// disconnect, and they arrive as a circuit ID — which is worth nothing if the row is gone.
app.delete('/api/circuits/:id', requireNoc, (req, res) =>
  archiveRecord(req, res, { table: 'circuits', id: req.params.id, label: 'circuit' }));
app.post('/api/circuits/:id/restore', requireNoc, (req, res) =>
  restoreRecord(req, res, { table: 'circuits', id: req.params.id, label: 'circuit' }));

// ---- patch panel documentation (per site or POP; opt-in) ----
const PATCH_PORT_STATUS = ['free', 'used', 'reserved'];
function patchParent(type, id) {
  if (type === 'site') return db.prepare('SELECT id, name, patch_enabled FROM sites WHERE id=?').get(id);
  if (type === 'pop') return db.prepare('SELECT id, name, patch_enabled FROM pops WHERE id=?').get(id);
  return null;
}
// the site's/POP's devices + circuits, formatted for the per-port dropdowns
function patchContext(type, id) {
  if (type === 'site') {
    const devices = db.prepare("SELECT id, name FROM devices WHERE assigned_type='site' AND assigned_site_id=? ORDER BY name").all(id);
    const circuits = db.prepare('SELECT * FROM connections WHERE site_id=? ORDER BY priority').all(id).map(resolveConn)
      .map(c => ({ id: c.id, label: `${c.role}${c.served_label ? ' · ' + c.served_label : ''}${c.static_ip ? ' · ' + c.static_ip : (c.current_ip ? ' · ' + c.current_ip : '')}` }));
    return { devices, circuits };
  }
  const devices = db.prepare("SELECT id, name FROM devices WHERE assigned_type='pop' AND assigned_pop_id=? ORDER BY name").all(id);
  // circuits touching this POP (either end), from the consolidated inventory
  const circuits = db.prepare('SELECT * FROM circuits WHERE (a_type=? AND a_ref_id=?) OR (z_type=? AND z_ref_id=?) ORDER BY id')
    .all('pop', id, 'pop', id).map(decorateCircuit).map(c => {
      const far = (c.a_type === 'pop' && Number(c.a_ref_id) === Number(id)) ? c.z_name : c.a_name;
      return { id: c.id, label: `${c.label || c.circuit_id || far || 'Circuit'}${c.bandwidth ? ' · ' + c.bandwidth : ''}` };
    });
  return { devices, circuits };
}
function loadPanels(type, id) {
  const panels = db.prepare('SELECT * FROM patch_panels WHERE parent_type=? AND parent_id=? ORDER BY id').all(type, id);
  for (const p of panels) p.used_ports = db.prepare('SELECT * FROM patch_ports WHERE panel_id=? ORDER BY port_no').all(p.id);
  return panels;
}
app.get('/api/patch/:type/:id', (req, res) => {
  const { type, id } = req.params; const parent = patchParent(type, id);
  if (!parent) return res.status(404).json({ error: 'not found' });
  const ctx = patchContext(type, id);
  res.json({ parent: { id: parent.id, name: parent.name, type }, enabled: !!parent.patch_enabled, panels: loadPanels(type, id), devices: ctx.devices, circuits: ctx.circuits });
});
app.post('/api/patch/:type/:id/enable', requireNoc, (req, res) => {
  const { type, id } = req.params; const parent = patchParent(type, id); if (!parent) return res.status(404).json({ error: 'not found' });
  const on = (req.body || {}).enabled ? 1 : 0;
  db.prepare(`UPDATE ${type === 'pop' ? 'pops' : 'sites'} SET patch_enabled=? WHERE id=?`).run(on, id);
  audit(req, 'edit', type + '#' + id, 'patch panels ' + (on ? 'enabled' : 'disabled'));
  res.json({ ok: true, enabled: !!on });
});
app.post('/api/patch/:type/:id/panels', requireNoc, (req, res) => {
  const { type, id } = req.params; const parent = patchParent(type, id); if (!parent) return res.status(404).json({ error: 'not found' });
  const b = req.body || {}; if (!b.name) return res.status(400).json({ error: 'Panel name required' });
  const ports = Math.min(Math.max(parseInt(b.ports, 10) || 24, 1), 288);
  const info = db.prepare('INSERT INTO patch_panels (parent_type,parent_id,name,location,ports,notes) VALUES (?,?,?,?,?,?)').run(type, id, String(b.name).slice(0, 120), N(b.location), ports, N(b.notes));
  if (!parent.patch_enabled) db.prepare(`UPDATE ${type === 'pop' ? 'pops' : 'sites'} SET patch_enabled=1 WHERE id=?`).run(id);
  audit(req, 'create', type + '#' + id, 'patch panel ' + b.name);
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/patch/panels/:pid', requireNoc, (req, res) => {
  const p = db.prepare('SELECT * FROM patch_panels WHERE id=?').get(req.params.pid); if (!p) return res.status(404).json({ error: 'not found' });
  const b = req.body || {}; const ports = Math.min(Math.max(parseInt(b.ports, 10) || p.ports, 1), 288);
  db.prepare('UPDATE patch_panels SET name=?, location=?, ports=?, notes=? WHERE id=?').run(N(b.name, p.name), N(b.location, p.location), ports, N(b.notes, p.notes), p.id);
  if (ports < p.ports) db.prepare('DELETE FROM patch_ports WHERE panel_id=? AND port_no>?').run(p.id, ports); // drop rows for removed ports
  audit(req, 'edit', p.parent_type + '#' + p.parent_id, 'patch panel#' + p.id);
  res.json({ ok: true });
});
app.delete('/api/patch/panels/:pid', requireNoc, (req, res) => {
  const p = db.prepare('SELECT * FROM patch_panels WHERE id=?').get(req.params.pid); if (!p) return res.status(404).json({ error: 'not found' });
  db.prepare('DELETE FROM patch_ports WHERE panel_id=?').run(p.id);
  db.prepare('DELETE FROM patch_panels WHERE id=?').run(p.id);
  audit(req, 'delete', p.parent_type + '#' + p.parent_id, 'patch panel#' + p.id);
  res.json({ ok: true });
});
// upsert a single port. Empty/free with no data clears the row.
app.put('/api/patch/panels/:pid/ports/:portNo', requireNoc, (req, res) => {
  const p = db.prepare('SELECT * FROM patch_panels WHERE id=?').get(req.params.pid); if (!p) return res.status(404).json({ error: 'not found' });
  const portNo = parseInt(req.params.portNo, 10);
  if (!(portNo >= 1 && portNo <= p.ports)) return res.status(400).json({ error: 'port out of range' });
  const b = req.body || {};
  const status = PATCH_PORT_STATUS.includes(b.status) ? b.status : 'free';
  const deviceId = b.device_id ? Number(b.device_id) : null;
  const circuitId = b.circuit_id ? Number(b.circuit_id) : null;
  const vals = { label: N(b.label) || null, device_id: deviceId, device_text: N(b.device_text) || null, circuit_id: circuitId, circuit_text: N(b.circuit_text) || null, far_end: N(b.far_end) || null, status, note: N(b.note) || null };
  const empty = !vals.label && !vals.device_id && !vals.device_text && !vals.circuit_id && !vals.circuit_text && !vals.far_end && !vals.note && status === 'free';
  if (empty) { db.prepare('DELETE FROM patch_ports WHERE panel_id=? AND port_no=?').run(p.id, portNo); return res.json({ ok: true, cleared: true }); }
  db.prepare(`INSERT INTO patch_ports (panel_id,port_no,label,device_id,device_text,circuit_id,circuit_text,far_end,status,note)
    VALUES (@panel_id,@port_no,@label,@device_id,@device_text,@circuit_id,@circuit_text,@far_end,@status,@note)
    ON CONFLICT(panel_id,port_no) DO UPDATE SET label=@label,device_id=@device_id,device_text=@device_text,circuit_id=@circuit_id,circuit_text=@circuit_text,far_end=@far_end,status=@status,note=@note`)
    .run({ panel_id: p.id, port_no: portNo, ...vals });
  res.json({ ok: true });
});
app.post('/api/pops/:id/notes', (req, res) => {
  const b = req.body || {};
  const info = db.prepare('INSERT INTO pop_notes (pop_id, author, author_role, body) VALUES (?,?,?,?)').run(req.params.id, b.author || 'tester', role(req), N(b.body));
  audit(req, 'note', 'pop#' + req.params.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});
app.get('/api/pops/:id/access', requireNoc, (req, res) => {
  const r = db.prepare('SELECT body FROM pop_access WHERE pop_id=?').get(req.params.id);
  audit(req, 'access_read', 'pop#' + req.params.id, 'pop access');
  res.json({ body: r ? r.body : '' });
});
app.put('/api/pops/:id/access', requireNoc, (req, res) => {
  const b = req.body || {};
  db.prepare('INSERT INTO pop_access (pop_id, body) VALUES (?,?) ON CONFLICT(pop_id) DO UPDATE SET body=excluded.body').run(req.params.id, N(b.body));
  audit(req, 'edit', 'pop#' + req.params.id, 'pop access');
  res.json({ ok: true });
});
app.post('/api/pops', requireNoc, (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare('INSERT INTO pops (name, code, address, lat, lng, status, current_mgmt_ip, current_public_ip) VALUES (?,?,?,?,?,?,?,?)')
    .run(N(b.name), N(b.code), N(b.address), N(b.lat || null), N(b.lng || null), b.status || 'Active', N(b.current_mgmt_ip), N(b.current_public_ip));
  audit(req, 'create', 'pop#' + info.lastInsertRowid, b.name);
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/pops/:id', requireNoc, (req, res) => {
  const b = req.body || {};
  db.prepare('UPDATE pops SET name=?, code=?, address=?, lat=?, lng=?, status=?, current_mgmt_ip=?, current_public_ip=? WHERE id=?')
    .run(N(b.name), N(b.code), N(b.address), N(b.lat || null), N(b.lng || null), N(b.status, 'Active'), N(b.current_mgmt_ip), N(b.current_public_ip), req.params.id);
  audit(req, 'edit', 'pop#' + req.params.id, b.name);
  res.json({ ok: true });
});
app.delete('/api/pops/:id', requireNoc, (req, res) =>
  archiveRecord(req, res, { table: 'pops', id: req.params.id, label: 'pop' }));

app.post('/api/pops/:id/restore', requireNoc, (req, res) =>
  restoreRecord(req, res, { table: 'pops', id: req.params.id, label: 'pop' }));

// ---- note attachments (pictures + PDFs) ----
// Photos render inline; documents are download-only (see the GET handler) so nothing
// user-supplied can execute in the browser's origin.
const ATT_IMAGE_MIME = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };
const ATT_DOC_MIME = {
  'application/pdf': '.pdf', 'text/plain': '.txt', 'text/csv': '.csv',
  'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/zip': '.zip',
  // OTDR traces, CAD and other field artefacts have no registered type — browsers send octet-stream
  'application/octet-stream': '.bin'
};
const ATT_MIME = { ...ATT_IMAGE_MIME, ...ATT_DOC_MIME };
const ATT_MAX = 25 * 1024 * 1024; // 25 MB
// Anything a photo/document can hang off. Fiber plant needs these for as-built evidence:
// splice-tray photos, OTDR traces, locate tickets, permits.
// 'vendor': contracts, quotes, W-9s and price lists filed on the vendor's page.
const ATT_PARENTS = ['site', 'pop', 'cable', 'splice', 'structure', 'route', 'vendor'];
function withNoteAttachments(notes) {
  const q = db.prepare('SELECT id, filename, mime, size, caption FROM note_attachments WHERE note_id=? ORDER BY id');
  for (const n of notes) n.attachments = q.all(n.id);
  return notes;
}
/** Attachments hung directly off a record (not off a note). */
function attachmentsFor(parentType, parentId) {
  return db.prepare('SELECT id, filename, mime, size, caption, author, created_at FROM note_attachments WHERE parent_type=? AND parent_id=? AND note_id IS NULL ORDER BY id')
    .all(parentType, Number(parentId));
}
/** Remove every attachment for a record (called when the record itself is deleted). */
function deleteAttachmentsFor(parentType, parentId) {
  const rows = db.prepare('SELECT id, stored_name FROM note_attachments WHERE parent_type=? AND parent_id=?').all(parentType, Number(parentId));
  for (const a of rows) { try { unlinkSync(files.resolveStored(a.stored_name)); } catch {} }
  if (rows.length) db.prepare('DELETE FROM note_attachments WHERE parent_type=? AND parent_id=?').run(parentType, Number(parentId));
  return rows.length;
}
app.get('/api/attachments', (req, res) => {
  const { parent_type, parent_id } = req.query;
  if (!ATT_PARENTS.includes(parent_type) || !parent_id) return res.status(400).json({ error: 'parent_type and parent_id required' });
  if (parent_type === 'vendor' && !isPriv(req)) return res.status(403).json({ error: 'NOC/Admin only' });
  res.json(attachmentsFor(parent_type, parent_id));
});
app.post('/api/attachments', (req, res) => {
  const b = req.body || {};
  if (!ATT_PARENTS.includes(b.parent_type) || !b.parent_id) return res.status(400).json({ error: 'parent_type and parent_id required' });
  if (b.parent_type === 'vendor' && !isPriv(req)) return res.status(403).json({ error: 'NOC/Admin only' });
  if (!ATT_MIME[b.mime]) return res.status(400).json({ error: 'Unsupported file type — images, PDF, Office documents, CSV/text and ZIP are allowed' });
  let raw = String(b.data || '');
  const comma = raw.indexOf(','); if (raw.startsWith('data:') && comma !== -1) raw = raw.slice(comma + 1); // strip data URL prefix
  let buf; try { buf = Buffer.from(raw, 'base64'); } catch { return res.status(400).json({ error: 'Bad file data' }); }
  if (!buf.length) return res.status(400).json({ error: 'Empty file' });
  if (buf.length > ATT_MAX) return res.status(413).json({ error: 'File too large (max 25 MB)' });
  // keep the real extension for octet-stream uploads (.sor OTDR traces, .dwg, …) so downloads open correctly
  let ext = ATT_MIME[b.mime];
  if (b.mime === 'application/octet-stream') { const m = String(b.filename || '').match(/(\.[A-Za-z0-9]{1,8})$/); if (m) ext = m[1].toLowerCase(); }
  // Filed under the record it belongs to, not dumped in a shared folder.
  let stored;
  try {
    const parentName = parentDisplayName(b.parent_type, b.parent_id);
    // The extension comes from the MIME type, not from the supplied name — passing both produced
    // "Cabinet-Photo.png-a1b2c3.png".
    const target = files.place(b.parent_type, b.parent_id, parentName, 'attachments', b.filename || 'file', { ext });
    writeFileSync(target.absolute, buf);
    stored = target.stored;
  } catch (e) { return res.status(500).json({ error: 'Could not save file: ' + e.message }); }
  const info = db.prepare('INSERT INTO note_attachments (parent_type,parent_id,note_id,filename,mime,size,stored_name,author,caption) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(b.parent_type, b.parent_id, N(b.note_id), N(b.filename, 'file'), b.mime, buf.length, stored, (req.user && req.user.email) || '', N(b.caption) || null);
  audit(req, 'attach', b.parent_type + '#' + b.parent_id, b.filename || stored);
  res.json({ id: info.lastInsertRowid, filename: b.filename, mime: b.mime, size: buf.length });
});
app.put('/api/attachments/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM note_attachments WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'not found' });
  if (!isPriv(req) && a.author !== (req.user && req.user.email)) return res.status(403).json({ error: 'Only the author or NOC/Admin can edit' });
  db.prepare('UPDATE note_attachments SET caption=? WHERE id=?').run(N((req.body || {}).caption) || null, a.id);
  res.json({ ok: true });
});
app.get('/api/attachments/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM note_attachments WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'not found' });
  // Vendor files are contracts, price lists and W-9s — a W-9 carries a full taxpayer ID. Field and
  // support staff can open site and fibre photos; they cannot open these.
  if (a.parent_type === 'vendor' && !isPriv(req)) return res.status(403).json({ error: 'NOC/Admin only' });
  const fp = files.resolveStored(a.stored_name);
  if (!existsSync(fp)) return res.status(404).json({ error: 'file missing' });
  // Only images and PDFs render inline; everything else downloads, so an uploaded file can never
  // be interpreted as script in our origin. nosniff stops the browser second-guessing the type.
  const inline = !!ATT_IMAGE_MIME[a.mime] || a.mime === 'application/pdf';
  res.setHeader('Content-Type', a.mime || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', statSync(fp).size);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${(a.filename || 'file').replace(/[^\w.\-() ]/g, '_')}"`);
  createReadStream(fp).pipe(res);
});
app.delete('/api/attachments/:id', requireNoc, (req, res) => {
  const a = db.prepare('SELECT * FROM note_attachments WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'not found' });
  if (!isPriv(req) && a.author !== (req.user && req.user.email)) return res.status(403).json({ error: 'Only the author or NOC/Admin can delete' });
  try { unlinkSync(files.resolveStored(a.stored_name)); } catch {}
  db.prepare('DELETE FROM note_attachments WHERE id=?').run(a.id);
  audit(req, 'delete', a.parent_type + '#' + a.parent_id, 'attachment#' + a.id);
  res.json({ ok: true });
});

// site notes
app.post('/api/sites/:id/notes', (req, res) => {
  const b = req.body || {};
  const info = db.prepare('INSERT INTO site_notes (site_id,author,author_role,body) VALUES (?,?,?,?)')
    .run(req.params.id, b.author || 'tester', role(req), N(b.body));
  audit(req, 'note', 'site#' + req.params.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});
// delete a note (+ its attachment files); NOC/Admin only
function deleteNoteAttachments(noteId) {
  for (const a of db.prepare('SELECT * FROM note_attachments WHERE note_id=?').all(noteId)) {
    try { unlinkSync(files.resolveStored(a.stored_name)); } catch {}
    db.prepare('DELETE FROM note_attachments WHERE id=?').run(a.id);
  }
}
app.delete('/api/site-notes/:id', requireNoc, (req, res) => {
  const n = db.prepare('SELECT * FROM site_notes WHERE id=?').get(req.params.id);
  if (!n) return res.status(404).json({ error: 'not found' });
  deleteNoteAttachments(n.id);
  db.prepare('DELETE FROM site_notes WHERE id=?').run(n.id);
  audit(req, 'delete', 'site#' + n.site_id, 'note#' + n.id);
  res.json({ ok: true });
});
app.delete('/api/pop-notes/:id', requireNoc, (req, res) => {
  const n = db.prepare('SELECT * FROM pop_notes WHERE id=?').get(req.params.id);
  if (!n) return res.status(404).json({ error: 'not found' });
  deleteNoteAttachments(n.id);
  db.prepare('DELETE FROM pop_notes WHERE id=?').run(n.id);
  audit(req, 'delete', 'pop#' + n.pop_id, 'note#' + n.id);
  res.json({ ok: true });
});

// pinned site access (sensitive — NOC/Admin only)
app.get('/api/sites/:id/access', (req, res) => {
  if (!isPriv(req)) return res.status(403).json({ error: 'NOC/Admin only' });
  const row = db.prepare('SELECT details_json FROM site_access WHERE site_id=?').get(req.params.id);
  audit(req, 'access_read', 'site#' + req.params.id, 'site access');
  res.json(row ? JSON.parse(row.details_json) : {});
});
app.put('/api/sites/:id/access', requireNoc, (req, res) => {
  const s = db.prepare('SELECT id FROM sites WHERE id=?').get(req.params.id); if (!s) return res.status(404).json({ error: 'not found' });
  const b = req.body || {};
  const details = {
    gate_code: N(b.gate_code) || '', front_door: N(b.front_door) || '', lockbox: N(b.lockbox) || '',
    access_hours: N(b.access_hours) || '', notes: N(b.notes) || '',
    contacts: (Array.isArray(b.contacts) ? b.contacts : []).map(c => ({ name: String(c.name || '').trim(), phone: String(c.phone || '').trim() })).filter(c => c.name || c.phone)
  };
  const json = JSON.stringify(details);
  const ex = db.prepare('SELECT site_id FROM site_access WHERE site_id=?').get(req.params.id);
  if (ex) db.prepare('UPDATE site_access SET details_json=? WHERE site_id=?').run(json, req.params.id);
  else db.prepare('INSERT INTO site_access (site_id, details_json) VALUES (?,?)').run(req.params.id, json);
  audit(req, 'edit', 'site#' + req.params.id, 'site access');
  res.json({ ok: true });
});

// connections
app.post('/api/sites/:id/connections', (req, res) => {
  const b = req.body || {};
  const info = db.prepare(`INSERT INTO connections (site_id,role,priority,served_type,served_pop_id,served_provider_id,circuit_id,wan_port,ip_type,static_ip,current_ip,bandwidth,status,circuit_ref_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(req.params.id, b.role||'Primary', b.priority||1, N(b.served_type), N(b.served_pop_id), N(b.served_provider_id), N(b.circuit_id), N(b.wan_port), b.ip_type||'Static', N(b.static_ip), N(b.current_ip), N(b.bandwidth), b.status||'Up', b.circuit_ref_id ? Number(b.circuit_ref_id) : null);
  audit(req, 'create', 'connection#' + info.lastInsertRowid, 'site#' + req.params.id);
  res.json({ id: info.lastInsertRowid });
});

// ---- devices ----
app.get('/api/devices', (req, res) => {
  const rows = db.prepare(`SELECT d.*, m.manufacturer, m.model, m.device_type FROM devices d LEFT JOIN device_models m ON m.id=d.model_id${andWhere(archiveFilter(req, 'd'))} ORDER BY d.name`).all().map(publicDevice);
  res.json(rows);
});

// ---- domain modules (registered after core middleware, before static) ----
const ctx = {
  db, N, audit, requireNoc, requireAdmin, role, isPriv, getSetting, setSetting,
  sendMail, mailSafe, publicDevice, restReq, rosHeaders, rosErr,
  customerAccounts, accountCustomers, setCustomerAccounts,
  verifyPassword, parseCookies, hashPassword,
  restReq, rosHeaders, rosErr, publicDevice, pollDeviceCore,
  UPLOADS_DIR, BACKUPS_DIR, PACKAGES_DIR, files, backupFiles,
  harvestThreats, pushBlocklistToDevice, activeBlockIps, blocklistMinHits, allowEntries, heldByAllow,
  attachmentsFor, deleteAttachmentsFor,
  geocode, normPhone,
  // The credential field lists. domains/network.js reveals and masks against these; without them
  // on ctx its /reveal route threw ReferenceError on every call.
  NOC_CREDS, TECH_CREDS, ALL_CREDS,
  // Key-material paths, so domains never have to guess where secrets live.
  MGMT_KEY_PATH, SECRETBOX_PATH,
  // The customer portal and the device apps throttle their own logins with these.
  loginThrottle, loginSucceeded,
  createApiToken, clientIp,
  jobs: {}
};
// Demo read overrides go first so they answer before the routes that would try to reach a router.
registerDemo(app, ctx);
registerShapeExport(app, ctx);
// Health first: the sampler in domains/network.js reports every check to ctx.health.
registerHealth(app, ctx);
registerNetwork(app, ctx);
registerFiber(app, ctx);
registerSearch(app, ctx);
registerLocate(app, ctx);
registerImportWizard(app, ctx);
registerMobile(app, ctx);
registerWireguard(app, ctx);
registerOnboard(app, ctx);
registerSupport(app, ctx);   // messaging helpers first: billing has no dependency, but portal/pubBase are shared
registerBilling(app, ctx);
// After support: documents deliver signing links over ctx.deliverOnChannel and ctx.pubBase, both of
// which support installs onto ctx. Registering earlier leaves them undefined at send time.
registerDocuments(app, ctx);
registerMail(app, ctx);
// Vendors supply the expense side of P&L (ctx.recurringExpenseAttribution) and vendor mail filing
// (ctx.vendorForAddress / ctx.fileVendorMail). Both are looked up at call time, so order is free.
registerVendors(app, ctx);
// Suspension for nonpayment. Billing calls ctx.suspension.onPayment() at payment time, looked up then.
registerSuspension(app, ctx);
registerMaintenance(app, ctx);
registerMonitoring(app, ctx);

// ---- Files (admin only) ----
//
// One place to see what has been uploaded to the two systems that accept files from outside the
// inventory: the fault locator, and visitor ID capture. Admin-only, and every ID photo read is
// audited — these are government identity documents belonging to visitors, not company assets.
app.get('/api/files/locator', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT id, filename, format, size, sha256, segments, vertices, total_m,
      faults, source, actor, ip, (stored_name IS NOT NULL) AS retained, created_at
    FROM locator_uploads ORDER BY datetime(created_at) DESC LIMIT 500`).all();
  const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes,
      COALESCE(SUM(CASE WHEN stored_name IS NOT NULL THEN size ELSE 0 END),0) stored_bytes,
      SUM(source='public') public_n FROM locator_uploads`).get();
  res.json({ rows, total: agg.n, bytes: agg.bytes, stored_bytes: agg.stored_bytes, public_n: agg.public_n || 0 });
});

app.get('/api/files/locator/:id/download', requireAdmin, (req, res) => {
  const r = db.prepare('SELECT * FROM locator_uploads WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (!r.stored_name) return res.status(410).json({ error: 'This upload was not retained — public uploads keep metadata only.' });
  const fp = files.resolveStored(r.stored_name);
  if (!existsSync(fp)) return res.status(404).json({ error: 'file missing from disk' });
  audit(req, 'file_read', 'locator_upload#' + r.id, r.filename || '');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${String(r.filename || 'upload').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)}"`);
  createReadStream(fp).pipe(res);
});

app.delete('/api/files/locator/:id', requireAdmin, (req, res) => {
  const r = db.prepare('SELECT * FROM locator_uploads WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (r.stored_name) { try { unlinkSync(files.resolveStored(r.stored_name)); } catch {} }
  db.prepare('DELETE FROM locator_uploads WHERE id=?').run(r.id);
  audit(req, 'delete', 'locator_upload#' + r.id, r.filename || '');
  res.json({ ok: true });
});

/** Visitor ID documents, listed for review. The images themselves stay behind /api/access/:id/photo. */
app.get('/api/files/ids', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT id, first_name, last_name, email, phone, status, reviewed_by,
      reviewed_at, created_at, id_photo FROM access_requests
    WHERE id_photo IS NOT NULL ORDER BY datetime(created_at) DESC LIMIT 500`).all();
  res.json(rows.map(r => {
    const fp = files.resolveStored(r.id_photo);
    let size = null, missing = true;
    try { if (existsSync(fp)) { size = statSync(fp).size; missing = false; } } catch {}
    return {
      id: r.id, name: [r.first_name, r.last_name].filter(Boolean).join(' ') || '(no name)',
      email: r.email, phone: r.phone, status: r.status,
      reviewed_by: r.reviewed_by, reviewed_at: r.reviewed_at, created_at: r.created_at,
      // The stored filename is deliberately not exposed — the photo is served by request id only.
      ext: (r.id_photo.split('.').pop() || '').toLowerCase(), size, missing
    };
  }));
});

// ---- audit ----
app.get('/api/audit', (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200').all());
});

// ---- public site-access check-in (no login) ----
app.get('/access', (req, res) => res.sendFile(join(__dirname, 'public', 'access.html')));

// ---- public fibre fault locator (no login) ----
//
// Deliberately outside /api, so it never passes through the auth gate and can't reach an
// authenticated handler by accident. It reads nothing from the database and writes nothing: a
// file is parsed in memory, measured, and the result returned.
//
// The limits below are the whole reason this is safe to expose. Merging is near-linear now, but
// an anonymous endpoint that accepts arbitrary files still needs a ceiling on how much work one
// request can ask for, and Node is single-threaded — one slow request stalls every other.
const LOCATOR_MAX_BYTES = 8 * 1024 * 1024;
const LOCATOR_LIMITS = { maxSegments: 1500, maxVertices: 250000 };
const LOCATOR_RATE = { max: 20, windowMs: 60 * 1000 };
const _locatorHits = new Map();

function locatorThrottled(req) {
  // Behind nginx the socket address is always the proxy, so resolve the real client — taking the
  // header at face value would make this limit trivially bypassable.
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (_locatorHits.get(ip) || []).filter(t => now - t < LOCATOR_RATE.windowMs);
  hits.push(now);
  _locatorHits.set(ip, hits);
  if (_locatorHits.size > 5000) {                       // don't let the map itself grow unbounded
    for (const [k, v] of _locatorHits) if (!v.length || now - v[v.length - 1] > LOCATOR_RATE.windowMs) _locatorHits.delete(k);
  }
  return hits.length > LOCATOR_RATE.max;
}

app.get('/locator', (req, res) => res.sendFile(join(__dirname, 'public', 'locator.html')));

// Where a customer or lessor lands to sign. A clean path alongside /locator and /portal: what a
// signer sees in the address bar is part of whether they trust the link enough to open it, and a
// bare .html reads like something left on a server by accident.
//
// /sign rather than /docs, because the person arriving here has been asked to sign something — and
// "docs" would also have collided, in a reader's head if not in the router, with the docs/ folder
// that holds this project's own documentation.
//
// The token never appears in this URL — it travels in the fragment, which browsers do not transmit,
// so it stays out of access logs, Referer headers and any proxy in between. The page reads it from
// location.hash and POSTs it.
app.get('/sign', (req, res) => res.sendFile(join(__dirname, 'public', 'sign.html')));

app.post('/locator/calc', express.raw({ type: () => true, limit: LOCATOR_MAX_BYTES }), (req, res) => {
  if (locatorThrottled(req))
    return res.status(429).json({ error: 'Too many calculations from this address — wait a minute and try again.' });
  if (!Buffer.isBuffer(req.body) || !req.body.length)
    return res.status(400).json({ error: 'No file content received' });
  if (!ctx.jobs.locateFromBuffer) return res.status(503).json({ error: 'Locator unavailable' });
  const r = ctx.jobs.locateFromBuffer(req.body, req.query, LOCATOR_LIMITS);
  // Metadata only for anonymous uploads — see the note on locator_uploads in db.js.
  if (ctx.jobs.recordLocatorUpload) ctx.jobs.recordLocatorUpload(req.body, r, {
    source: 'public',
    ip: clientIp(req).slice(0, 60),
    filename: String(req.query.filename || '').slice(0, 200) || null
  });
  res.status(r.status).json(r.body);
});
// public site autocomplete (minimal: id + name only)
app.get('/access/sites', (req, res) => {
  const q = '%' + String(req.query.q || '').trim() + '%';
  const rows = db.prepare('SELECT id, name FROM sites WHERE name LIKE ? ORDER BY name LIMIT 20').all(q);
  res.json(rows);
});
const store_placeIdPhoto = (mime) => files.placeSystem('access-id', 'idphoto' + ATT_MIME[mime], { ext: ATT_MIME[mime] });

function saveIdPhoto(dataUrl) {
  let raw = String(dataUrl); const c = raw.indexOf(','); let mime = '';
  if (raw.startsWith('data:')) { mime = raw.slice(5, raw.indexOf(';')); if (c !== -1) raw = raw.slice(c + 1); }
  if (!ATT_MIME[mime]) return { error: 'ID photo must be an image or PDF', code: 400 };
  let buf; try { buf = Buffer.from(raw, 'base64'); } catch { return { error: 'bad photo data', code: 400 }; }
  if (buf.length > ATT_MAX) return { error: 'ID photo too large (max 25 MB)', code: 413 };
  // Identity documents live under _system/access-id/, not under a site: one access request can
  // cover several sites, so filing the photo under one of them would be a guess. The path makes
  // their sensitivity visible to anyone looking at the server.
  let stored;
  try {
    const target = store_placeIdPhoto(mime);
    writeFileSync(target.absolute, buf);
    stored = target.stored;
  } catch { return { error: 'could not save photo', code: 500 }; }
  return { stored };
}
// copy a prior visitor's ID photo to a new file so a returning visit reuses it without re-scanning
//
// Into _system/access-id/ like every other ID photo. This used to write "idphoto-<uuid>.jpg" straight
// into the uploads root — a government ID sitting loose beside everything else, missed by the
// per-record reorganisation because it is created by copying rather than by upload.
function copyIdPhoto(srcStored) {
  if (!srcStored || !existsSync(files.resolveStored(srcStored))) return null;
  const ext = '.' + (String(srcStored).split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5);
  const target = files.placeSystem('access-id', 'idphoto' + ext, { ext });
  try { copyFileSync(files.resolveStored(srcStored), target.absolute); return target.stored; } catch { return null; }
}
app.post('/access', (req, res) => {
  const b = req.body || {};
  if (!b.first_name || !b.last_name) return res.status(400).json({ error: 'First and last name are required' });
  if (!b.email && !b.phone) return res.status(400).json({ error: 'An email or phone is required' });
  let stored = null;
  if (b.id_photo) { const r = saveIdPhoto(b.id_photo); if (r.error) return res.status(r.code).json({ error: r.error }); stored = r.stored; }
  const info = db.prepare("INSERT INTO access_requests (first_name,last_name,email,phone,id_photo) VALUES (?,?,?,?,?)")
    .run(N(b.first_name), N(b.last_name), N(b.email), N(b.phone), stored);
  const ids = [...new Set((b.site_ids || (b.site_id ? [b.site_id] : [])).map(Number).filter(Boolean))];
  const ins = db.prepare('INSERT OR IGNORE INTO access_request_sites (request_id, site_id) VALUES (?,?)');
  for (const sid of ids) ins.run(info.lastInsertRowid, sid);
  db.prepare('INSERT INTO audit_log (actor, role, action, target, details) VALUES (?,?,?,?,?)').run((b.email || (b.first_name + ' ' + b.last_name)), 'public', 'access_request', 'access#' + info.lastInsertRowid, ids.length + ' site(s)');
  // notify staff mailbox
  const notify = getSetting('access_notify_email');
  if (notify) {
    const siteNames = accessSites(info.lastInsertRowid).map(s => s.name).join(', ') || '(none)';
    const who = `${b.first_name} ${b.last_name}`;
    const contact = [b.email, b.phone].filter(Boolean).join(' · ');
    const reviewUrl = (getSetting('public_base_url') || '').replace(/\/+$/, '') + '/#/access';
    mailSafe({
      to: notify, subject: `New site access request: ${who}`,
      text: `New site access request\n\nName: ${who}\nContact: ${contact}\nSite(s): ${siteNames}\nID photo: ${stored ? 'attached (view in app)' : 'none'}\n\nReview: ${reviewUrl}`,
      html: `<h2>New site access request</h2><p><b>Name:</b> ${who}<br><b>Contact:</b> ${contact || '—'}<br><b>Site(s):</b> ${siteNames}<br><b>ID photo:</b> ${stored ? 'attached (view in app)' : 'none'}</p><p><a href="${reviewUrl}">Review in the platform</a></p>`
    });
  }
  res.json({ ok: true, id: info.lastInsertRowid });
});
function accessSites(reqId) { return db.prepare('SELECT s.id, s.name FROM access_request_sites ars JOIN sites s ON s.id=ars.site_id WHERE ars.request_id=?').all(reqId); }
const openVisit = reqId => db.prepare('SELECT * FROM visits WHERE request_id=? AND check_out_at IS NULL ORDER BY id DESC LIMIT 1').get(reqId);
app.get('/api/access', requireNoc, (req, res) => {
  const rows = db.prepare('SELECT id, first_name, last_name, email, phone, status, reviewed_by, reviewed_at, notes, created_at, (id_photo IS NOT NULL) AS has_photo FROM access_requests ORDER BY (status=\'pending\') DESC, datetime(created_at) DESC').all();
  for (const r of rows) {
    r.sites = accessSites(r.id);
    const ov = openVisit(r.id);
    r.on_site = !!ov; r.checkin_at = ov ? ov.check_in_at : null;
    const last = db.prepare('SELECT check_in_at, check_out_at FROM visits WHERE request_id=? ORDER BY id DESC LIMIT 1').get(r.id);
    r.last_visit = last || null;
    r.visit_count = db.prepare('SELECT COUNT(*) AS n FROM visits WHERE request_id=?').get(r.id).n;
  }
  res.json(rows);
});
app.get('/api/access/:id/visits', requireNoc, (req, res) => {
  res.json(db.prepare('SELECT * FROM visits WHERE request_id=? ORDER BY id DESC').all(req.params.id));
});
app.post('/api/access/:id/checkin', requireNoc, (req, res) => {
  const r = db.prepare('SELECT id FROM access_requests WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (openVisit(r.id)) return res.status(409).json({ error: 'Already checked in' });
  db.prepare("INSERT INTO visits (request_id, check_in_at, check_in_by) VALUES (?, datetime('now'), ?)").run(r.id, (req.user && req.user.email) || '');
  audit(req, 'checkin', 'access#' + r.id);
  res.json({ ok: true });
});
app.post('/api/access/:id/checkout', requireNoc, (req, res) => {
  const ov = openVisit(req.params.id);
  if (!ov) return res.status(409).json({ error: 'Not checked in' });
  db.prepare("UPDATE visits SET check_out_at=datetime('now'), check_out_by=? WHERE id=?").run((req.user && req.user.email) || '', ov.id);
  const r = db.prepare('SELECT * FROM access_requests WHERE id=?').get(req.params.id);
  if (r && r.email) {
    const siteNames = accessSites(r.id).map(s => s.name).join(', ') || 'the site';
    mailSafe({ to: r.email, subject: 'Site check-out confirmation', text: `Hi ${r.first_name},\n\nYou have been checked out of ${siteNames}. Thank you for visiting.`, html: `<p>Hi ${r.first_name},</p><p>You have been checked out of <b>${siteNames}</b>. Thank you for visiting.</p>` });
  }
  audit(req, 'checkout', 'access#' + req.params.id);
  res.json({ ok: true });
});
// Staff-created visitor + immediate check-in (no public form). Can reuse a prior visitor's ID photo.
app.post('/api/access/manual', requireNoc, (req, res) => {
  const b = req.body || {};
  if (!b.first_name || !b.last_name) return res.status(400).json({ error: 'First and last name are required' });
  let stored = null;
  if (b.reuse_photo_from) {
    const src = db.prepare('SELECT id_photo FROM access_requests WHERE id=?').get(b.reuse_photo_from);
    if (src && src.id_photo) stored = copyIdPhoto(src.id_photo);
  } else if (b.id_photo) {
    const r = saveIdPhoto(b.id_photo); if (r.error) return res.status(r.code).json({ error: r.error }); stored = r.stored;
  }
  const me = (req.user && req.user.email) || '';
  const info = db.prepare("INSERT INTO access_requests (first_name,last_name,email,phone,id_photo,status,reviewed_by,reviewed_at) VALUES (?,?,?,?,?,?,?,datetime('now'))")
    .run(N(b.first_name), N(b.last_name), N(b.email), N(b.phone), stored, 'approved', me);
  const ids = [...new Set((b.site_ids || []).map(Number).filter(Boolean))];
  const insS = db.prepare('INSERT OR IGNORE INTO access_request_sites (request_id, site_id) VALUES (?,?)');
  for (const sid of ids) insS.run(info.lastInsertRowid, sid);
  if (b.check_in !== false) db.prepare("INSERT INTO visits (request_id, check_in_at, check_in_by) VALUES (?, datetime('now'), ?)").run(info.lastInsertRowid, me);
  audit(req, 'access_manual', 'access#' + info.lastInsertRowid, (b.reuse_photo_from ? 'reused photo · ' : '') + ids.length + ' site(s)');
  res.json({ ok: true, id: info.lastInsertRowid });
});
app.get('/api/access/:id/photo', requireNoc, (req, res) => {
  const r = db.prepare('SELECT * FROM access_requests WHERE id=?').get(req.params.id);
  if (!r || !r.id_photo) return res.status(404).json({ error: 'no photo' });
  const fp = files.resolveStored(r.id_photo);
  if (!existsSync(fp)) return res.status(404).json({ error: 'file missing' });
  const ext = (r.id_photo.split('.').pop() || '').toLowerCase();
  const mime = ext === 'pdf' ? 'application/pdf' : (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : ext === 'heic' ? 'image/heic' : ext === 'heif' ? 'image/heif' : 'image/jpeg');
  audit(req, 'access_read', 'access#' + r.id, 'ID photo');
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', statSync(fp).size);
  res.setHeader('Content-Disposition', 'inline');
  createReadStream(fp).pipe(res);
});
app.put('/api/access/:id', requireNoc, (req, res) => {
  const b = req.body || {};
  const r = db.prepare('SELECT * FROM access_requests WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (b.status && ['pending', 'approved', 'denied'].includes(b.status)) {
    db.prepare("UPDATE access_requests SET status=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?").run(b.status, (req.user && req.user.email) || '', r.id);
    if ((b.status === 'approved' || b.status === 'denied') && r.email) {
      const siteNames = accessSites(r.id).map(s => s.name).join(', ') || 'the requested site';
      if (b.status === 'approved') mailSafe({
        to: r.email, subject: 'Your site access request is approved',
        text: `Hi ${r.first_name},\n\nYour request for access to ${siteNames} has been approved.\n\nThank you.`,
        html: `<p>Hi ${r.first_name},</p><p>Your request for access to <b>${siteNames}</b> has been <b>approved</b>.</p><p>Thank you.</p>`
      });
      else mailSafe({
        to: r.email, subject: 'Your site access request',
        text: `Hi ${r.first_name},\n\nYour request for access to ${siteNames} was not approved. Please contact us if you have questions.\n\nThank you.`,
        html: `<p>Hi ${r.first_name},</p><p>Your request for access to <b>${siteNames}</b> was <b>not approved</b>. Please contact us if you have questions.</p><p>Thank you.</p>`
      });
    }
  }
  if (b.notes !== undefined) db.prepare('UPDATE access_requests SET notes=? WHERE id=?').run(N(b.notes), r.id);
  audit(req, 'edit', 'access#' + r.id, b.status || 'note');
  res.json({ ok: true });
});
app.delete('/api/access/:id', requireNoc, (req, res) => {
  const r = db.prepare('SELECT * FROM access_requests WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (r.id_photo) { try { unlinkSync(files.resolveStored(r.id_photo)); } catch {} }
  db.prepare('DELETE FROM access_request_sites WHERE request_id=?').run(r.id);
  db.prepare('DELETE FROM access_requests WHERE id=?').run(r.id);
  audit(req, 'delete', 'access#' + r.id);
  res.json({ ok: true });
});

// ---- static frontend ----
//
// index.html is rendered rather than served flat, so the asset URLs carry the build id:
// /app.js?v=14poh0d. This is the only reliable cure for "the fix is deployed but the browser is
// running yesterday's code" — a new build means new URLs, so no cache, service worker or CDN can
// hand back the old file. Cache strategy is a mitigation; versioned URLs are a guarantee.
//
// Read from disk each time rather than cached in memory: the file is small, and a stale copy here
// would recreate the very problem this exists to solve.
function renderIndex(res) {
  try {
    const html = readFileSync(join(__dirname, 'public', 'index.html'), 'utf8')
      .replace(/(src|href)="\/(app|barcode|styles)\.(js|css)"/g, `$1="/$2.$3?v=${APP_BUILD}"`)
      .replace(/from '\/barcode\.js'/g, `from '/barcode.js?v=${APP_BUILD}'`)
      // So the running page can report its own build without an extra request.
      .replace('</head>', `<script>window.APP_BUILD=${JSON.stringify(APP_BUILD)};</script></head>`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // The shell itself must never be cached, or the versioned URLs inside it never change.
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.send(html);
  } catch {
    // If the file cannot be read or rewritten, serve it untouched rather than failing the whole
    // page. Recursing here — which the first version did — turns a missing file into a stack
    // overflow and a 500 on the app's front door.
    res.sendFile(join(__dirname, 'public', 'index.html'));
  }
}
app.get(['/', '/index.html'], (req, res) => renderIndex(res));

app.use(express.static(join(__dirname, 'public'), {
  // Versioned URLs can be cached hard; anything unversioned must be revalidated.
  setHeaders(res, path) {
    // /vendor holds third-party libraries pinned to a version, committed to the repo. Upgrading one
    // means a different file in a different commit, so the bytes at a given path never change and
    // revalidating them on every load is pure latency. Everything else is ours and changes often.
    if (path.includes(`${sep}vendor${sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }
    if (/\.(js|css)$/.test(path)) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  }
}));

// An unmatched /api path is a bug or a typo — answer JSON so callers see a real error
// instead of silently receiving the SPA's HTML (which looks like an empty page).
app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API endpoint' }));

// SPA fallback. The frontend uses hash routing (#/sites), so genuine navigation only ever
// requests '/'. Anything with a file extension is a missing asset, and anything with a
// dot-segment is a scanner probing for /.env, /.git/config and friends — 404 those rather
// than handing back 200 + the whole login page, which only encourages the scanners.
app.get('*', (req, res) => {
  const segments = req.path.split('/').filter(Boolean);
  const looksLikeFile = !!extname(req.path) || segments.some(s => s.startsWith('.'));
  if (looksLikeFile) return res.status(404).type('text/plain').send('Not found');
  renderIndex(res);      // same versioned shell, so a bookmarked path is not served stale assets
});

const PORT = process.env.PORT || 3000;
/**
 * Last-resort error handler.
 *
 * Without one, Express answers a thrown error with its own HTML page containing the full stack
 * trace and absolute server paths. That actually happened here: a non-ASCII character in a
 * download filename produced a 500 whose body listed the source file, line number and the
 * deployment directory. Log the detail, tell the caller nothing but that it failed.
 *
 * Must be registered after every route, and must take four arguments — Express identifies error
 * middleware by arity, so dropping `next` silently turns this back into a normal handler.
 */
const CLIENT_ERRORS = {
  400: 'Bad request',
  413: 'That file is too large',
  415: 'Unsupported content type',
  429: 'Too many requests'
};
app.use((err, req, res, next) => {                                    // eslint-disable-line no-unused-vars
  console.error(`[error] ${req.method} ${req.originalUrl}:`, err && err.stack ? err.stack : err);
  if (res.headersSent) return req.destroy();
  // Express and body-parser set a status for the errors they raise — an oversized body is a 413,
  // not a server fault. Collapsing everything to 500 would tell the caller their upload broke the
  // server rather than that it was too big, and would hide a legitimate limit behind a bug report.
  const status = Number((err && (err.status || err.statusCode)) || 500);
  const client = status >= 400 && status < 500;
  res.status(client ? status : 500)
    .json({ error: client ? (CLIENT_ERRORS[status] || 'Request rejected') : 'Something went wrong on the server' });
});

// A rejected promise in an async route would otherwise take the whole service down: since Node 15
// an unhandled rejection is fatal by default, so one flaky outbound call to Stripe, SMTP or a
// router would end every other session too. Log it and stay up; systemd restarts are for crashes
// we cannot contain, not for a timeout.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason && reason.stack ? reason.stack : reason);
});
// An uncaught exception is different: the process state is undefined from here on, so carrying on
// risks serving wrong data or writing it. Log it and exit non-zero — systemd has Restart=on-failure
// and a clean restart is far safer than a process that is still running but no longer trustworthy.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.stack ? err.stack : err);
  process.exit(1);
});

// Expired sessions are only removed when someone happens to present one; on a long-running
// service that leaves the table growing with rows nobody will ever look at again.
const _sessionSweep = setInterval(() => { try { pruneSessions(); } catch {} }, 6 * 60 * 60 * 1000);
if (_sessionSweep.unref) _sessionSweep.unref();

// HOST lets a deployment bind to one interface (e.g. HOST=127.0.0.1 behind nginx, so port 3000 is not
// reachable from the internet at all). Unset keeps the old behaviour — all interfaces — because
// routers on the management overlay may be pushing backups to this port directly.
const HOST = process.env.HOST || undefined;
app.listen(PORT, HOST, () => {
  console.log(`Network Inventory Platform running on http://${HOST || 'localhost'}:${PORT}${DEMO ? ' (DEMO MODE)' : ''}`);
  if (DEMO) startDemoTraffic(ctx, { dbPath: process.env.DB_PATH || join(__dirname, 'data.db') })
    .catch(e => console.error('Demo traffic failed to start:', e));
});
