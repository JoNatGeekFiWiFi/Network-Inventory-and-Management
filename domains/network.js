import { inventoryReview } from "../lib/overlay-review.js";
import { matchExisting, parseOpenWrtIdentity, parseRouterOSIdentity, OPENWRT_ID_PROBE } from "../lib/discovery-enroll.js";
import { sweepDue, selectCandidates, runSweep, sshReachable } from "../lib/discovery-sweep.js";
// Network operations domain: everything that talks to RouterOS — DHCP leases, WiFi,
// config backups (SFTP/FTP retrieval), zero-touch provisioning, the .npk package library,
// provisioning bench nodes, fleet batch config, telemetry read APIs and the threat blocklist.
import { contentDisposition } from '../lib/core.js';
import { blocklistWorker } from "../lib/blocklist-worker.js";
import { parseCidr } from "../lib/ipam.js";
import express from "express";
import { randomUUID, randomBytes } from "node:crypto";
import { writeFileSync, createReadStream, existsSync, statSync, unlinkSync, copyFileSync } from "node:fs";
import { join, extname } from "node:path";
import net from "node:net";
import { r2 } from "../lib/core.js";
import { platformOf, driverFor, can, PLATFORMS, assertContactable } from "../lib/drivers/index.js";
import { sshExec, sshAttempt } from "../lib/sshexec.js";
import { loadBoxKey as loadSecretBoxKey, seal as sealSecret, open as openSecret } from "../lib/secretbox.js";
import { loadKey, isPublicKey } from "../lib/mgmtkey.js";
import { createGuard, tokenFrom, tokenMatches, tunnelState } from "../lib/provisionguard.js";
import { buildForDevice, settingsFrom } from "../lib/defaultconfig/index.js";
import { fleetDefaults } from "../lib/defaultconfig/fleet.js";

export default function registerNetwork(app, ctx) {
  // Key material lives beside the database (server.js owns the paths), so a copied data.db cannot
  // decrypt the fleet credential list or open a router.
  const { db, N, audit, requireNoc, isPriv, role, getSetting, setSetting,
          MGMT_KEY_PATH, SECRETBOX_PATH,
          restReq, rosHeaders, rosErr, publicDevice, pollDeviceCore,
          UPLOADS_DIR, BACKUPS_DIR, PACKAGES_DIR,
          harvestThreats, pushBlocklistToDevice, activeBlockIps, blocklistMinHits, allowEntries, heldByAllow,
          TECH_CREDS, ALL_CREDS } = ctx;

  function mapLease(l) {
    return {
      id: l['.id'],
      address: l.address || l['active-address'] || '',
      mac: l['mac-address'] || l['active-mac-address'] || '',
      host: l['host-name'] || '',
      server: l.server || '',
      status: l.status || '',
      dynamic: l.dynamic === 'true' || l.dynamic === true,
      blocked: l['block-access'] === 'true' || l['block-access'] === true,
      disabled: l.disabled === 'true' || l.disabled === true,
      expires: l['expires-after'] || '',
      lastSeen: l['last-seen'] || '',
      comment: l.comment || ''
    };
  }
  function dhcpDevice(req, res) {
    const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
    if (!d) { res.status(404).json({ error: 'not found' }); return null; }
    try { assertContactable(d); } catch (e) { res.status(409).json({ error: e.message }); return null; }
    if (!d.mgmt_address) { res.status(400).json({ error: 'No management IP — assign/provision the overlay first' }); return null; }
    if (!d.admin_password) { res.status(400).json({ error: 'Add an admin password (and username) for this device first' }); return null; }
    return d;
  }

  /**
   * Refuse an operation this device's platform cannot do — before it is attempted.
   *
   * Written after fixing the same bug on three separate screens one at a time, each found by
   * somebody clicking it: polling, the WiFi page and the DHCP page all reached RouterOS-only code
   * and returned "Unexpected response (is REST enabled?)" from an OpenWrt router that has no REST
   * and never did. Hiding the card was not enough, because the routes are still reachable by URL,
   * which is exactly how the DHCP page got hit.
   *
   * A capability the platform does not claim now fails as a 400 naming the platform, rather than a
   * 502 blaming the device for not being a MikroTik.
   */
  const requireCap = (capability) => (req, res, next) => {
    const d = db.prepare('SELECT id, name, platform, archived_at FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    try { assertContactable(d); } catch (e) { return res.status(409).json({ error: e.message }); }
    if (can(d, capability)) return next();
    const label = PLATFORMS[platformOf(d)].label;
    return res.status(400).json({
      error: `${d.name} runs ${label}, which this platform cannot ${CAP_VERBS[capability] || capability} yet.`,
      platform: platformOf(d), capability, unsupported: true
    });
  };

  /** Phrased as the action a person was trying to take, not as an internal capability name. */
  const CAP_VERBS = {
    dhcpRead: 'read DHCP leases from',
    dhcpWrite: 'change DHCP leases on',
    wifiWrite: 'change WiFi settings on',
    configBackup: 'back up the configuration of',
    firmware: 'manage firmware on',
    blocklistPush: 'push the threat blocklist to',
    reboot: 'reboot',
    packages: 'manage packages on',
    wireguardPush: 'set up WireGuard on'
  };

  app.get('/api/devices/:id/dhcp-leases', requireNoc, requireCap('dhcpRead'), async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    try {
      // Non-RouterOS platforms read leases through the driver, which knows whether this build has
      // luci-rpc or only the raw dnsmasq file.
      if (platformOf(d) !== 'routeros') {
        const driver = await driverFor(d, { sshExec });
        // Annotated with the DHCP config, so reservations and blocks show as such.
        const leases = (await (driver.dhcpLeasesAnnotated ? driver.dhcpLeasesAnnotated() : driver.dhcpLeases()))
          .sort((a, b) => String(a.address).localeCompare(String(b.address), undefined, { numeric: true }));
        return res.json({ leases });
      }
      const r = await restReq(d.mgmt_address, '/rest/ip/dhcp-server/lease', { headers: rosHeaders(d) });
      if (r.status >= 400) { const hint = r.status === 401 ? ' (login rejected — check admin user/pass)' : ''; return res.status(502).json({ error: `Device returned ${r.status}${hint}` }); }
      let data; try { data = JSON.parse(r.body); } catch { return res.status(502).json({ error: 'Unexpected response (is REST enabled?)' }); }
      const leases = (Array.isArray(data) ? data : []).map(mapLease)
        .sort((a, b) => String(a.address).localeCompare(String(b.address), undefined, { numeric: true }));
      res.json({ leases });
    } catch (e) { res.status(502).json({ error: e.http ? e.message : rosErr(e) }); }
  });

  // action: make-static | block | unblock | disable | enable | remove
  app.post('/api/devices/:id/dhcp-leases/action', requireNoc, requireCap('dhcpWrite'), async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    const { id, mac, action } = req.body || {};
    let dynamic = (req.body || {}).dynamic === true || (req.body || {}).dynamic === 'true';
    if (!id || !action) return res.status(400).json({ error: 'id and action required' });
    if (platformOf(d) === 'openwrt') {
      const b = req.body || {};
      const driver = await driverFor(d, { sshExec });
      const r = await driver.dhcpAction({ mac: b.mac || id, ip: b.address, host: b.host, action });
      if (!r.ok) return res.status(r.error && /dynamic lease|valid MAC|Unknown action|no address/.test(r.error) ? 400 : 502).json({ error: r.error, rolledBack: r.rolledBack });
      audit(req, 'dhcp', 'device#' + d.id, `${action} lease ${b.mac || id}`);
      return res.json({ ok: true, action, unchanged: !!r.unchanged });
    }
    const H = rosHeaders(d);
    const ros = (method, path, body) => restReq(d.mgmt_address, path, { headers: H, method, body });
    const findStaticIdByMac = async (m) => {
      const r = await ros('GET', '/rest/ip/dhcp-server/lease');
      if (r.status >= 400) return null;
      let arr = []; try { arr = JSON.parse(r.body); } catch {}
      const hit = (Array.isArray(arr) ? arr : []).find(l => (l['mac-address'] || '').toLowerCase() === String(m || '').toLowerCase() && !(l.dynamic === 'true' || l.dynamic === true));
      return hit ? hit['.id'] : null;
    };
    let curId = id;
    const ensureStatic = async () => {
      if (!dynamic) return;
      const mk = await ros('POST', '/rest/ip/dhcp-server/lease/make-static', { numbers: id });
      if (mk.status >= 400) throw Object.assign(new Error('make-static failed'), { http: mk.status });
      const sid = await findStaticIdByMac(mac); // .id changes when a dynamic lease becomes static
      if (sid) { curId = sid; dynamic = false; }
    };
    try {
      let r = null;
      const path = () => '/rest/ip/dhcp-server/lease/' + curId;
      if (action === 'make-static') { await ensureStatic(); }
      else if (action === 'block') { await ensureStatic(); r = await ros('PATCH', path(), { 'block-access': 'yes' }); }
      else if (action === 'unblock') { r = await ros('PATCH', path(), { 'block-access': 'no' }); }
      else if (action === 'disable') { await ensureStatic(); r = await ros('PATCH', path(), { disabled: 'yes' }); }
      else if (action === 'enable') { r = await ros('PATCH', path(), { disabled: 'no' }); }
      else if (action === 'remove') { r = await ros('DELETE', path()); }
      else return res.status(400).json({ error: 'unknown action' });
      if (r && r.status >= 400) return res.status(502).json({ error: `Device returned ${r.status}` });
      audit(req, 'dhcp', 'device#' + d.id, `${action} lease ${mac || id}`);
      res.json({ ok: true, action });
    } catch (e) { res.status(502).json({ error: e.http ? ('Device returned ' + e.http) : rosErr(e) }); }
  });

  // ---- RouterOS WiFi (legacy /interface/wireless + v7 /interface/wifi) ----
  async function rosGet(d, path) {
    const r = await restReq(d.mgmt_address, path, { headers: rosHeaders(d) });
    if (r.status >= 400) return { err: r.status };
    try { return { data: JSON.parse(r.body) }; } catch { return { data: null }; }
  }
  /**
   * WiFi radios, whatever the device runs.
   *
   * The RouterOS reader below is unchanged. This wrapper is what was missing: the WiFi page called
   * straight into it, so an OpenWrt device whose ports list clearly showed two radios answered
   * "No WiFi radios found" — the page was asking a MikroTik question of a MediaTek router.
   */
  async function readWifi(d) {
    if (platformOf(d) !== 'routeros') {
      const driver = await driverFor(d, { sshExec });
      return driver.wifi ? driver.wifi() : { system: null, radios: [] };
    }
    return readWifiRouterOS(d);
  }

  /**
   * Associated stations, whatever the device runs. Same reason as above.
   */
  async function readWifiClients(d, preferred) {
    if (platformOf(d) !== 'routeros') {
      const driver = await driverFor(d, { sshExec });
      const clients = driver.wifiClients ? await driver.wifiClients() : [];
      return {
        system: clients.length ? 'iwinfo' : null,
        // Mapped into the shape the page already renders, so one table serves both platforms.
        clients: clients.map(c => ({
          iface: c.iface || '', ssid: '', mac: c.mac || '',
          signal: c.signal ?? null, snr: (c.signal != null && c.noise != null) ? c.signal - c.noise : null,
          txRate: c.txRate != null ? c.txRate + ' Mbps' : '',
          rxRate: c.rxRate != null ? c.rxRate + ' Mbps' : '',
          uptime: c.idleSeconds != null ? `idle ${c.idleSeconds}s` : '',
          lastIp: '', comment: ''
        }))
      };
    }
    return readWifiClientsRouterOS(d, preferred);
  }

  // Returns { system: 'wifi'|'wireless'|null, radios:[{id,iface,ssid,password,disabled,band,profile?,profileId?,configRef?}] }
  async function readWifiRouterOS(d) {
    // v7 wifi (wifiwave2) first
    const w = await rosGet(d, '/rest/interface/wifi');
    if (!w.err && Array.isArray(w.data) && w.data.length) {
      const cfg = await rosGet(d, '/rest/interface/wifi/configuration');
      const cfgs = (!cfg.err && Array.isArray(cfg.data)) ? cfg.data : [];
      const byName = {}; for (const c of cfgs) if (c.name) byName[c.name] = c;
      const radios = w.data.map(i => {
        const cref = i.configuration || i['configuration.name'] || '';
        const c = cref ? byName[cref] : null;
        const ssid = i['configuration.ssid'] || (c && (c.ssid || c['ssid'])) || '';
        const password = i['security.passphrase'] || (c && c['security.passphrase']) || '';
        return { id: i['.id'], iface: i.name, ssid, password, disabled: i.disabled === 'true' || i.disabled === true, band: i['configuration.band'] || (c && c.band) || '', configRef: cref };
      });
      return { system: 'wifi', radios };
    }
    // legacy wireless
    const wl = await rosGet(d, '/rest/interface/wireless');
    if (!wl.err && Array.isArray(wl.data) && wl.data.length) {
      const sp = await rosGet(d, '/rest/interface/wireless/security-profiles');
      const sps = (!sp.err && Array.isArray(sp.data)) ? sp.data : [];
      const byName = {}; for (const s of sps) if (s.name) byName[s.name] = s;
      const radios = wl.data.map(i => {
        const prof = i['security-profile'] || 'default';
        const s = byName[prof];
        const password = s ? (s['wpa2-pre-shared-key'] || s['wpa-pre-shared-key'] || '') : '';
        return { id: i['.id'], iface: i.name, ssid: i.ssid || '', password, disabled: i.disabled === 'true' || i.disabled === true, band: i.band || '', profile: prof, profileId: s ? s['.id'] : null };
      });
      return { system: 'wireless', radios };
    }
    return { system: null, radios: [] };
  }
  async function writeWifi(d, b) {
    const H = rosHeaders(d);
    const ros = (method, path, body) => restReq(d.mgmt_address, path, { headers: H, method, body });
    if (b.system === 'wifi') {
      const body = {};
      if (b.ssid != null && b.ssid !== '') body['configuration.ssid'] = b.ssid;
      if (b.password != null && b.password !== '') body['security.passphrase'] = b.password;
      if (!Object.keys(body).length) return;
      const r = await ros('PATCH', '/rest/interface/wifi/' + b.id, body);
      if (r.status >= 400) throw Object.assign(new Error('set failed'), { http: r.status });
      return;
    }
    if (b.system === 'wireless') {
      if (b.ssid != null && b.ssid !== '') {
        const r = await ros('PATCH', '/rest/interface/wireless/' + b.id, { ssid: b.ssid });
        if (r.status >= 400) throw Object.assign(new Error('ssid set failed'), { http: r.status });
      }
      if (b.password != null && b.password !== '') {
        let pid = b.profileId;
        if (!pid) {
          const sp = await rosGet(d, '/rest/interface/wireless/security-profiles');
          const sps = (!sp.err && Array.isArray(sp.data)) ? sp.data : [];
          const s = sps.find(x => x.name === (b.profile || 'default'));
          pid = s ? s['.id'] : null;
        }
        if (!pid) throw Object.assign(new Error('no security profile to update'), { http: 400 });
        const r = await ros('PATCH', '/rest/interface/wireless/security-profiles/' + pid, { 'wpa2-pre-shared-key': b.password, 'wpa-pre-shared-key': b.password });
        if (r.status >= 400) throw Object.assign(new Error('passphrase set failed'), { http: r.status });
      }
      return;
    }
    throw Object.assign(new Error('unknown wifi system'), { http: 400 });
  }

  app.get('/api/devices/:id/wifi', requireNoc, async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    try {
      const wf = await readWifi(d);
      audit(req, 'credential_read', 'device#' + d.id, 'wifi (' + (wf.system || 'none') + ')');
      res.json(wf);
    } catch (e) { res.status(502).json({ error: e.http ? ('Device returned ' + e.http) : rosErr(e) }); }
  });
  app.post('/api/devices/:id/wifi', requireNoc, requireCap('wifiWrite'), async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    const b = req.body || {};
    try {
      if (platformOf(d) !== 'routeros') {
        // OpenWrt identifies a wireless network by its UCI section, which the WiFi read returns.
        if (!b.section) return res.status(400).json({ error: 'section required' });

        // A snapshot BEFORE the change, so there is something to restore from even though the
        // device will also roll itself back. Belt and braces, and the braces are the cheap part.
        let snapshot = null;
        try { snapshot = await backupDevice(d, 'pre-change'); } catch (e) { snapshot = { error: e.message }; }

        const driver = await driverFor(d, { sshExec });
        const r = await driver.setWifi({ section: b.section, ssid: b.ssid, password: b.password });

        // Audited with the PREVIOUS value, not just the new one: a change nobody can reverse from
        // the record is only half logged.
        audit(req, 'edit', 'device#' + d.id,
          `wifi ${b.iface || b.section}: ${r.ok ? 'applied' : 'FAILED at ' + r.stage} · ` +
          `ssid ${b.prevSsid ? JSON.stringify(b.prevSsid) + ' → ' : ''}${b.ssid ? JSON.stringify(b.ssid) : '(unchanged)'}` +
          `${b.password ? ', password changed' : ''}${snapshot && snapshot.id ? ` · backup #${snapshot.id}` : ''}`);

        if (!r.ok) return res.status(502).json({ error: r.error, stage: r.stage, rolledBack: r.rolledBack, changed: r.changed });
        return res.json({ ok: true, changed: r.changed, confirmedWithin: r.timeout });
      }

      if (!b.id || !b.system) return res.status(400).json({ error: 'id and system required' });
      await writeWifi(d, b);
      audit(req, 'edit', 'device#' + d.id, `wifi ${b.iface || b.id}: ssid${b.ssid ? '=' + b.ssid : ' unchanged'}${b.password ? ', password changed' : ''}`);
      res.json({ ok: true });
    } catch (e) { res.status(502).json({ error: e.http ? e.message : rosErr(e) }); }
  });
  // Associated WiFi clients + signal (registration table) for diagnostics
  function parseSignal(v) { if (v == null) return null; const m = String(v).match(/-?\d+/); return m ? parseInt(m[0], 10) : null; }
  async function readWifiClientsRouterOS(d, preferred) {
    const tryWifi = async () => { const r = await rosGet(d, '/rest/interface/wifi/registration-table'); return (!r.err && Array.isArray(r.data)) ? { system: 'wifi', data: r.data } : null; };
    const tryWl = async () => { const r = await rosGet(d, '/rest/interface/wireless/registration-table'); return (!r.err && Array.isArray(r.data)) ? { system: 'wireless', data: r.data } : null; };
    const res = preferred === 'wireless' ? (await tryWl() || await tryWifi()) : (await tryWifi() || await tryWl());
    if (!res) return { system: null, clients: [] };
    const clients = res.data.map(r => ({
      iface: r.interface || '',
      ssid: r.ssid || '',
      mac: r['mac-address'] || '',
      signal: parseSignal(r.signal != null ? r.signal : r['signal-strength']),
      snr: parseSignal(r['signal-to-noise']),
      txRate: r['tx-rate'] || '',
      rxRate: r['rx-rate'] || '',
      uptime: r.uptime || '',
      lastIp: r['last-ip'] || '',
      comment: r.comment || ''
    }));
    return { system: res.system, clients };
  }
  app.get('/api/devices/:id/wifi-clients', requireNoc, async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    let pref = null; try { pref = (JSON.parse(d.wifi_json || '{}')).system; } catch {}
    try { res.json(await readWifiClients(d, pref)); }
    catch (e) { res.status(502).json({ error: e.http ? ('Device returned ' + e.http) : rosErr(e) }); }
  });

  // AN ARCHIVED DEVICE IS NEVER CONTACTED.
  //
  // Every job that sweeps the fleet — polling, backups, ZeroTier reconciliation, blocklist — selects
  // with `archived_at IS NULL`. And every way of opening a connection to one device (rosHeaders,
  // driverFor, the platform probe) calls assertContactable first, so a route or job that forgets the
  // filter is refused rather than trusted: test/archive.mjs proves no request reaches an archived
  // device, against a stand-in router that records every request. Archiving a device means it has
  // left the network: pulled from a site, RMA'd, sitting in a box. Continuing to open SSH sessions
  // to its old address is at best noise in the logs, and at worst a login attempt against whatever
  // now answers on that IP.
  //
  // The credentials stay on the row, because a unit that comes back out of the box needs them.
  // What stops is the platform going and looking for it.
  // ---- router config backups (RouterOS text export) ----
  const backupDevices = () => db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND management_mode='platform' AND mgmt_address IS NOT NULL AND mgmt_address<>'' AND admin_password IS NOT NULL AND admin_password<>''").all();
  // Pull readable text out of whatever shape /rest/export or a file read returns
  function exportText(body) {
    let text = body || ''; const t = String(text).trim();
    if (t.startsWith('[') || t.startsWith('{') || t.startsWith('"')) {
      try {
        const j = JSON.parse(t);
        if (typeof j === 'string') text = j;
        else if (Array.isArray(j)) text = j.map(x => typeof x === 'string' ? x : (x.section || x.line || x.ret || x.contents || x.output || '')).filter(Boolean).join('\n');
        else if (j && typeof j === 'object') text = j.ret || j.output || j.export || j.contents || '';
      } catch {}
    }
    return text;
  }
  const _sleep = ms => new Promise(r => setTimeout(r, ms));
  const pendingUploads = new Map(); // token -> { resolve }  (legacy upload receiver; SFTP/FTP pull is primary)
  // Primary retrieval: SFTP over the router's SSH service (usually enabled + secure). Dynamic import so the app
  // still boots if ssh2 isn't installed. RouterOS serves the flash filesystem as the SFTP root.
  async function sftpRetrieve(host, user, pass, filename, { port = 22, timeoutMs = 20000 } = {}) {
    const mod = await import('ssh2');
    const SshClient = mod.Client || (mod.default && mod.default.Client);
    if (!SshClient) throw new Error('ssh2 not available');
    return await new Promise((resolve, reject) => {
      const conn = new SshClient(); let done = false;
      const finish = (err, data) => { if (done) return; done = true; clearTimeout(timer); try { conn.end(); } catch {} err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(data); };
      const timer = setTimeout(() => finish(new Error('SFTP timeout')), timeoutMs);
      conn.on('ready', () => {
        conn.sftp((err, sftp) => {
          if (err) return finish(err);
          const names = [filename, '/' + filename, filename.replace(/^\/+/, '')];
          const tryPath = (i) => {
            if (i >= names.length) return finish(new Error('SFTP file not found: ' + filename));
            const chunks = []; const rs = sftp.createReadStream(names[i]);
            rs.on('data', c => chunks.push(c));
            rs.on('error', () => tryPath(i + 1));
            rs.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
          };
          tryPath(0);
        });
      });
      conn.on('error', e => finish(e));
      conn.connect({ host, port, username: user, password: pass, readyTimeout: timeoutMs });
    });
  }
  // Minimal FTP client (PASV + RETR) over node:net — RouterOS won't return file contents over REST,
  // and only [s]ftp support fetch-upload, so we pull the exported .rsc directly from the router.
  function ftpRetrieve(host, user, pass, filename, { port = 21, timeoutMs = 20000 } = {}) {
    return new Promise((resolve, reject) => {
      const ctrl = net.connect({ host, port });
      ctrl.setTimeout(timeoutMs);
      let buf = '', stage = 0, dataChunks = [], dataEnded = false, retrOk = false, finished = false;
      const fail = e => { if (finished) return; finished = true; try { ctrl.destroy(); } catch {} reject(e instanceof Error ? e : new Error(String(e))); };
      const done = t => { if (finished) return; finished = true; try { ctrl.write('QUIT\r\n'); ctrl.end(); } catch {} resolve(t); };
      const send = c => ctrl.write(c + '\r\n');
      const maybeFinish = () => { if (retrOk && dataEnded) done(Buffer.concat(dataChunks).toString('utf8')); };
      ctrl.on('timeout', () => fail(new Error('FTP timeout')));
      ctrl.on('error', fail);
      ctrl.on('data', chunk => {
        buf += chunk.toString('binary'); let i;
        while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); handle(line); }
      });
      function handle(line) {
        if (line[3] === '-') return; // multiline continuation
        const code = parseInt(line.slice(0, 3), 10);
        if (stage === 0) { if (code === 220) { send('USER ' + user); stage = 1; } else fail(new Error('FTP greeting: ' + line)); }
        else if (stage === 1) { if (code === 230) { send('TYPE I'); stage = 3; } else if (code === 331) { send('PASS ' + pass); stage = 2; } else fail(new Error('FTP user: ' + line)); }
        else if (stage === 2) { if (code === 230) { send('TYPE I'); stage = 3; } else fail(new Error('FTP login failed (check admin user/pass + IP>Services>ftp): ' + line)); }
        else if (stage === 3) { if (code === 200) { send('PASV'); stage = 4; } else fail(new Error('FTP type: ' + line)); }
        else if (stage === 4) { if (code === 227) openData(line); else fail(new Error('FTP pasv: ' + line)); }
        else if (stage === 5) { if (code === 150 || code === 125) {} else if (code === 226 || code === 250) { retrOk = true; maybeFinish(); } else if (code >= 400) fail(new Error('FTP retr: ' + line)); }
      }
      function openData(line) {
        const m = line.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
        if (!m) return fail(new Error('FTP pasv parse: ' + line));
        const dport = (+m[5]) * 256 + (+m[6]);
        const dsock = net.connect({ host, port: dport }); // use control host (overlay-reachable), not advertised PASV IP
        dsock.setTimeout(timeoutMs);
        dsock.on('data', c => dataChunks.push(c));
        dsock.on('end', () => { dataEnded = true; maybeFinish(); });
        dsock.on('error', fail);
        dsock.on('timeout', () => fail(new Error('FTP data timeout')));
        stage = 5; send('RETR ' + filename);
      }
    });
  }
  const slash16 = ip => { const m = String(ip || '').match(/^(\d+)\.(\d+)\./); return m ? `${m[1]}.${m[2]}.0.0/16` : ''; };
  // Backups pull config over SFTP/FTP, but many routers have those services off. Since the REST API works,
  // enable SSH via the API (scoped to the management overlay so it isn't exposed) right before pulling.
  async function ensureSshForBackup(d, ros) {
    if (getSetting('backup_enable_ssh') === '0') return { skipped: 'auto-enable off' };
    let arr = [];
    try { const r = await ros('GET', '/rest/ip/service'); if (r.status < 400) arr = JSON.parse(r.body); } catch (e) { return { error: e.message }; }
    const s = (Array.isArray(arr) ? arr : []).find(x => x.name === 'ssh'); if (!s) return { note: 'no ssh service' };
    if (!(s.disabled === 'true' || s.disabled === true)) return { alreadyOn: true };
    const cidr = (getSetting('mgmt_overlay_cidr') || '').trim() || slash16(d.mgmt_address);
    const patch = { disabled: 'false' };
    if (cidr && !s.address) patch.address = cidr; // scope to overlay only if the operator hasn't set their own address restriction
    try {
      const pr = await ros('PATCH', '/rest/ip/service/' + encodeURIComponent(s['.id']), patch);
      if (pr.status >= 400) return { error: 'enable HTTP ' + pr.status };
    } catch (e) { return { error: e.message }; }
    try { db.prepare("INSERT INTO audit_log (actor,role,action,target,details) VALUES ('system','system','edit',?,?)").run('device#' + d.id, 'auto-enabled SSH for backups' + (patch.address ? ' (address ' + patch.address + ')' : '')); } catch {}
    await _sleep(1500); // let sshd bind before we connect
    return { enabled: true, address: patch.address || s.address || '(unchanged)' };
  }
  async function backupDevice(d, source) {
    // OpenWrt keeps its configuration in /etc/config, not in a RouterOS .rsc export. The driver
    // produces the same tar `sysupgrade -b` writes; everything downstream — the table, the weekly
    // scheduler, retention, the download endpoint — is unchanged.
    if (platformOf(d) !== 'routeros') {
      const driver = await driverFor(d, { sshExec });
      const out = await driver.configBackup();
      const buf = Buffer.from(out.base64, 'base64');
      // Filed under the device, like every other file: backups/device/<id>-<name>/backups/.
      const target = ctx.backupFiles.place('device', d.id, d.name, 'backups', `dev${d.id}-${Date.now()}.tar.gz`, { keepName: true });
      writeFileSync(target.absolute, buf);
      const stored = target.stored;
      const info = db.prepare("INSERT INTO router_backups (device_id,status,size,stored_name,format,source) VALUES (?,?,?,?,?,?)")
        .run(d.id, 'ok', buf.length, stored, 'tar.gz', source || 'manual');
      return { id: info.lastInsertRowid, size: buf.length, format: 'tar.gz', stored_name: stored };
    }
    const H = rosHeaders(d);
    const ros = (method, path, body) => restReq(d.mgmt_address, path, { headers: H, method, body, timeoutMs: 25000 });
    let text = '';
    // Strategy A: some RouterOS builds return the export inline in the response body
    try { const r = await ros('POST', '/rest/export', {}); if (r.status < 400) text = exportText(r.body); } catch {}
    // Strategy B: export to a .rsc file on the router, then retrieve it
    if (!text || !text.trim()) {
      const fname = 'netinv-backup';
      const ex = await ros('POST', '/rest/export', { file: fname });
      if (ex.status >= 400) throw Object.assign(new Error('export failed'), { http: ex.status });
      await _sleep(1500); // give the router a moment to write the file
      const fr = await ros('GET', '/rest/file');
      let files = []; if (fr.status < 400) { try { files = JSON.parse(fr.body); } catch {} }
      const f = (Array.isArray(files) ? files : []).find(x => (x.name || '') === fname + '.rsc' || (x.name || '').endsWith('/' + fname + '.rsc'));
      if (f) {
        // B1: try reading the file's text contents over REST (works on some builds)
        text = f.contents || '';
        if ((!text || !text.trim()) && f['.id']) { const one = await ros('GET', '/rest/file/' + f['.id']); if (one.status < 400) { try { const o = JSON.parse(one.body); const obj = Array.isArray(o) ? o[0] : o; text = obj.contents || ''; } catch {} } }
        // B2: REST won't hand back contents — pull the .rsc from the router. Prefer SFTP (SSH), fall back to FTP.
        if (!text || !text.trim()) {
          const user = d.admin_username || 'admin'; let sftpErr = null, ftpErr = null;
          const sshFix = await ensureSshForBackup(d, ros).catch(e => ({ error: e.message })); // turn SSH on via the API if it's off
          try { text = await sftpRetrieve(d.mgmt_address, user, d.admin_password, f.name); } catch (e) { sftpErr = e; }
          if (!text || !text.trim()) { try { text = await ftpRetrieve(d.mgmt_address, user, d.admin_password, f.name); } catch (e) { ftpErr = e; } }
          if (!text || !text.trim()) {
            if (f['.id']) { try { await ros('DELETE', '/rest/file/' + f['.id']); } catch {} }
            const hint = sshFix && sshFix.enabled ? ' (SSH was just enabled' + (sshFix.address && sshFix.address !== '(unchanged)' ? ' scoped to ' + sshFix.address : '') + ' — run the backup once more)' : (sshFix && sshFix.error ? ' (SSH auto-enable failed: ' + sshFix.error + ')' : '');
            throw new Error('REST gave no config; SFTP failed: ' + (sftpErr ? sftpErr.message : 'n/a') + '; FTP failed: ' + (ftpErr ? ftpErr.message : 'n/a') + hint);
          }
        }
        if (f['.id']) { try { await ros('DELETE', '/rest/file/' + f['.id']); } catch {} } // tidy up flash
      }
    }
    if (!text || !text.trim()) throw new Error('Router won\'t return config over REST — set the backup upload URL in Settings so the router can push the file');
    const target = ctx.backupFiles.place('device', d.id, d.name, 'backups', 'bak-' + d.id + '-' + Date.now() + '.rsc', { keepName: true });
    writeFileSync(target.absolute, text);
    const stored = target.stored;
    const size = Buffer.byteLength(text);
    const info = db.prepare("INSERT INTO router_backups (device_id,status,size,stored_name,format,source) VALUES (?,?,?,?,?,?)").run(d.id, 'ok', size, stored, 'rsc', source || 'auto');
    return { id: info.lastInsertRowid, size };
  }
  function pruneOldBackups() {
    const old = db.prepare("SELECT * FROM router_backups WHERE created_at < datetime('now','-183 days')").all(); // ~6 months
    for (const b of old) { if (b.stored_name) { try { unlinkSync(ctx.backupFiles.resolveStored(b.stored_name)); } catch {} } db.prepare('DELETE FROM router_backups WHERE id=?').run(b.id); }
    return old.length;
  }
  // Firmware upgrades take one first (domains/maintenance.js).
  ctx.backupDevice = backupDevice;
  async function runWeeklyBackups(source) {
    let ok = 0, fail = 0;
    // Only devices that can actually be backed up. Attempting the rest wrote a failed row per
    // device per week — a growing pile of identical errors about a capability nobody claimed.
    for (const d of backupDevices().filter(x => can(x, 'configBackup'))) {
      try { await backupDevice(d, source); ok++; }
      catch (e) { fail++; db.prepare("INSERT INTO router_backups (device_id,status,error,format,source) VALUES (?,?,?,?,?)").run(d.id, 'error', e.http ? ('HTTP ' + e.http) : (e.message || 'error'), 'rsc', source || 'auto'); }
    }
    const pruned = pruneOldBackups();
    return { ok, fail, pruned };
  }
  // Receiver for RouterOS /tool/fetch uploads — token-gated (no session; the router can't auth)
  app.post('/router-upload/:token', express.raw({ type: '*/*', limit: '35mb' }), (req, res) => {
    const p = pendingUploads.get(req.params.token);
    if (!p) return res.status(404).json({ error: 'unknown or expired token' });
    let text = '';
    if (Buffer.isBuffer(req.body)) text = req.body.toString('utf8');
    else if (typeof req.body === 'string') text = req.body;
    else if (req.body && typeof req.body === 'object') text = JSON.stringify(req.body);
    p.resolve(text);
    res.json({ ok: true });
  });
  app.get('/api/devices/:id/backups', requireNoc, (req, res) => {
    res.json(db.prepare('SELECT id, status, error, size, format, source, created_at FROM router_backups WHERE device_id=? ORDER BY datetime(created_at) DESC').all(req.params.id));
  });
  app.post('/api/devices/:id/backup', requireNoc, requireCap('configBackup'), async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    try { const r = await backupDevice(d, 'manual'); pruneOldBackups(); audit(req, 'backup', 'device#' + d.id, 'manual export ' + r.size + 'b'); res.json({ ok: true, ...r }); }
    catch (e) {
      db.prepare("INSERT INTO router_backups (device_id,status,error,format,source) VALUES (?,?,?,?,?)").run(d.id, 'error', e.http ? ('HTTP ' + e.http) : (e.message || 'error'), 'rsc', 'manual');
      res.status(502).json({ error: e.http ? ('Device returned ' + e.http + ' — does this RouterOS expose /rest/export?') : rosErr(e) });
    }
  });
  // Diagnostic: run each backup step and report raw RouterOS responses
  app.get('/api/devices/:id/backup-debug', requireNoc, requireCap('configBackup'), async (req, res) => {
    const d = dhcpDevice(req, res); if (!d) return;
    const H = rosHeaders(d);
    const ros = (m, p, b) => restReq(d.mgmt_address, p, { headers: H, method: m, body: b, timeoutMs: 25000 });
    const out = { device: d.name, mgmt: d.mgmt_address, steps: [] };
    const rec = (label, r) => out.steps.push({ label, status: r && r.status, bodyLen: r && r.body ? String(r.body).length : 0, snippet: r && r.body ? String(r.body).slice(0, 500) : '' });
    try { rec('POST /rest/export {}', await ros('POST', '/rest/export', {})); } catch (e) { out.steps.push({ label: 'POST /rest/export {}', error: e.message }); }
    try { rec('POST /rest/export {file:netinv-backup}', await ros('POST', '/rest/export', { file: 'netinv-backup' })); } catch (e) { out.steps.push({ label: 'POST /rest/export {file}', error: e.message }); }
    await new Promise(r => setTimeout(r, 1500));
    try {
      const c = await ros('GET', '/rest/file');
      let files = []; try { files = JSON.parse(c.body); } catch {}
      files = Array.isArray(files) ? files : [];
      out.steps.push({ label: 'GET /rest/file', status: c.status, count: files.length });
      out.files = files.map(f => ({ name: f.name, type: f.type, size: f.size, hasContents: f.contents != null, contentsLen: f.contents ? String(f.contents).length : 0 }));
      const f = files.find(x => (x.name || '').includes('netinv-backup'));
      if (f && f['.id']) {
        out.steps.push({ label: 'matched export file', name: f.name, size: f.size, type: f.type, hasContents: f.contents != null });
        const one = await ros('GET', '/rest/file/' + f['.id']);
        let cl = 0, sn = ''; try { const o = JSON.parse(one.body); const obj = Array.isArray(o) ? o[0] : o; cl = obj.contents ? String(obj.contents).length : 0; sn = obj.contents ? String(obj.contents).slice(0, 300) : ''; } catch {}
        out.steps.push({ label: 'GET /rest/file/:id (netinv-backup)', status: one.status, fileSize: f.size, contentsLen: cl, snippet: sn });
        // alternate read: collection GET filtered by name with explicit proplist
        try { const alt = await ros('GET', '/rest/file?name=' + encodeURIComponent(f.name) + '&.proplist=name,size,contents'); let al = 0; try { const a = JSON.parse(alt.body); const o = Array.isArray(a) ? a[0] : a; al = o && o.contents ? String(o.contents).length : 0; } catch {} out.steps.push({ label: 'GET /rest/file?name=..&.proplist=contents', status: alt.status, contentsLen: al }); } catch (e) { out.steps.push({ label: 'alt read', error: e.message }); }
        // Report SSH service state + auto-enable it (scoped to overlay) so SFTP can connect
        try { const sf = await ensureSshForBackup(d, ros); out.steps.push({ label: 'ensure SSH service', ...sf }); } catch (e) { out.steps.push({ label: 'ensure SSH service', error: e.message }); }
        // SFTP pull attempt (primary retrieval path) — report success length or error
        try { const t = await sftpRetrieve(d.mgmt_address, d.admin_username || 'admin', d.admin_password, f.name, { timeoutMs: 15000 }); out.steps.push({ label: 'SFTP get ' + f.name, ok: true, bytes: Buffer.byteLength(t), snippet: t.slice(0, 120) }); }
        catch (e) { out.steps.push({ label: 'SFTP get ' + f.name, error: e.message }); }
        // FTP pull attempt (fallback retrieval path) — report success length or error
        try { const t = await ftpRetrieve(d.mgmt_address, d.admin_username || 'admin', d.admin_password, f.name, { timeoutMs: 15000 }); out.steps.push({ label: 'FTP RETR ' + f.name, ok: true, bytes: Buffer.byteLength(t), snippet: t.slice(0, 120) }); }
        catch (e) { out.steps.push({ label: 'FTP RETR ' + f.name, error: e.message }); }
        try { await ros('DELETE', '/rest/file/' + f['.id']); } catch {}
      } else {
        out.steps.push({ label: 'find netinv-backup.rsc', note: 'not found in file list' });
      }
    } catch (e) { out.steps.push({ label: 'GET /rest/file', error: e.message }); }
    res.json(out);
  });
  app.get('/api/backups/:id/download', requireNoc, (req, res) => {
    const b = db.prepare('SELECT * FROM router_backups WHERE id=?').get(req.params.id);
    if (!b || !b.stored_name) return res.status(404).json({ error: 'not found' });
    let fp; try { fp = ctx.backupFiles.resolveStored(b.stored_name); } catch { return res.status(404).json({ error: 'file missing' }); }
    if (!existsSync(fp)) return res.status(404).json({ error: 'file missing' });
    const dev = db.prepare('SELECT name FROM devices WHERE id=?').get(b.device_id) || {};
    const fname = ((dev.name || 'router').replace(/[^a-z0-9_-]+/gi, '_')) + '-' + b.created_at.replace(/[: ]/g, '-') + '.rsc';
    audit(req, 'backup_read', 'device#' + b.device_id, 'download backup#' + b.id);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Length', statSync(fp).size);
    res.setHeader('Content-Disposition', contentDisposition(fname));
    createReadStream(fp).pipe(res);
  });
  app.delete('/api/backups/:id', requireNoc, (req, res) => {
    const b = db.prepare('SELECT * FROM router_backups WHERE id=?').get(req.params.id);
    if (!b) return res.status(404).json({ error: 'not found' });
    if (b.stored_name) { try { unlinkSync(ctx.backupFiles.resolveStored(b.stored_name)); } catch {} }
    db.prepare('DELETE FROM router_backups WHERE id=?').run(b.id);
    audit(req, 'delete', 'device#' + b.device_id, 'backup#' + b.id);
    res.json({ ok: true });
  });

  // ---- zero-touch provisioning: default config + phone-home restore ----
  app.post('/api/settings/provision/regenerate', requireNoc, (req, res) => {
    setSetting('provision_token', randomUUID().replace(/-/g, ''));
    audit(req, 'edit', 'settings', 'regenerated provision token');
    res.json({ ok: true });
  });
  // ---- zero-touch provisioning (schema 2): generated config, not a restored backup ----
  //
  // The old restore-by-backup path could not work: a RouterOS export contains no users or
  // passwords (MikroTik manual, "Export the configuration"), so a reset router restored from one
  // came back configured and unreachable. These endpoints generate the configuration from what
  // the platform knows instead, so credentials are included.

  const deviceWithModel = (where, arg) => db.prepare(`
    SELECT d.*, m.model AS model_name, m.has_wifi, m.has_cellular
    FROM devices d LEFT JOIN device_models m ON m.id = d.model_id
    WHERE ${where}`).get(arg);

  const genSettings = () => settingsFrom((k) => getSetting(k));

  /** What the live fleet reports for its LAN side — a suggestion, never an imposition. */
  const fleetLan = () => fleetDefaults(db.prepare(`SELECT lan_address, dns_servers FROM devices
    WHERE archived_at IS NULL AND (lan_address IS NOT NULL OR dns_servers IS NOT NULL)`).all());

  // Stage 1 preview: the artifact that gets installed on the bench. RouterOS installs a bootstrap
  //   through netinstall; OpenWrt has no bootstrap here because it is baked into the firmware image.
  app.get('/api/devices/:id/default-config', requireNoc, (req, res) => {
    const d = deviceWithModel('d.id=?', req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    const r = buildForDevice(d, { model: d.model_name, has_wifi: d.has_wifi, has_cellular: d.has_cellular }, genSettings(), { comment: 'preview', fleet: fleetLan() });
    audit(req, 'config_read', 'device#' + d.id, 'default-config preview');
    // The download is what gets installed; the checks cover every artifact produced.
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-NetInv-Checks', r.ok ? 'ok' : 'failed');
    if (!r.ok) {
      const errs = [...(r.bootstrap ? r.bootstrap.errors : []), ...r.configuration.errors];
      return res.status(409).send('# REFUSED — the generated configuration failed its own safety checks\n# ' +
        errs.join('\n# ') + '\n\n' + (r.bootstrap ? r.bootstrap.text : r.configuration.text));
    }
    if (platformOf(d) === 'openwrt') {
      // There is no fetchable bootstrap on OpenWrt — it lives in the image. Send the stage-2 script,
      // because that is the thing an operator can actually inspect and push.
      res.setHeader('Content-Disposition', `attachment; filename="${(d.name || 'router').replace(/[^a-z0-9_-]+/gi, '_')}-stage2.sh"`);
      return res.send(r.configuration.text);
    }
    res.setHeader('Content-Disposition', `attachment; filename="${(d.name || 'router').replace(/[^a-z0-9_-]+/gi, '_')}-default.rsc"`);
    res.send(r.bootstrap.text);
  });

  // Full preview as JSON: every artifact, the checks, the port plan and the overlay decision.
  // This is what a human reviews before a router is taken to a bench.
  app.get('/api/devices/:id/default-config/preview', requireNoc, (req, res) => {
    const d = deviceWithModel('d.id=?', req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    const s = genSettings();
    const r = buildForDevice(d, { model: d.model_name, has_wifi: d.has_wifi, has_cellular: d.has_cellular }, s, { fleet: fleetLan() });
    audit(req, 'config_read', 'device#' + d.id, 'default-config preview (json)');
    res.json({
      device: { id: d.id, name: d.name, serial: d.serial || null, model: d.model_name || null, platform: platformOf(d) },
      settings_ready: { public_base_url: !!s.publicBaseUrl, provision_token: !!s.provisionToken, wg_endpoint: !!s.wgEndpoint },
      ...r
    });
  });

  // Stage 2: what a freshly-reset router fetches by serial. Token-gated, no session, never
  // served for an archived device — and guarded (lib/provisionguard.js): refused while the unit's own
  // tunnel is live unless an operator armed it, rate-limited per serial, and every serve or refusal
  // is audited and emailed with the source address.
  //
  // POST with the token in the body is the current form (new bootstraps). GET with ?token= stays for
  // units already in the field; it works the same but leaves the token in the access log.
  const provGuard = createGuard();
  ctx.provisionGuard = provGuard;
  // Same recipient and transport as onboarding notices. mailSafe is SMTP-only and on this server does
  // nothing (no SMTP; mail goes through the Google service account), and access_notify_email/mail_from
  // are not set there either — the first version of these alerts would have reached nobody.
  const notifyTo = () => getSetting('onboard_notify_email') || getSetting('access_notify_email') || getSetting('mail_from') || '';
  const provNotice = (subject, lines) => {
    const to = notifyTo();
    if (!to) { console.warn('provisioning alert not sent (no recipient):', subject); return; }
    const send = ctx.sendMailBest || ctx.sendMail;
    if (!send) return;
    Promise.resolve(send({ to, subject: '[netinv] ' + subject, text: lines.filter(Boolean).join('\n'), purpose: 'other' }))
      .catch((e) => console.warn('provisioning alert failed:', e.message));
  };
  const routerActor = (serial) => ({ user: { email: 'router:' + serial, role: 'router' } });
  const ipOf = (req) => { try { return ctx.clientIp ? ctx.clientIp(req) : req.ip; } catch { return req.ip; } };

  const serveConfig = async (req, res) => {
    const { token: given, via } = tokenFrom(req);
    if (!tokenMatches(given, getSetting('provision_token'))) return res.status(403).type('text/plain').send('# forbidden');
    const serial = String(req.params.serial || '').replace(/\.rsc$/i, '').trim();
    if (!serial) return res.status(400).type('text/plain').send('# no serial');
    const ip = ipOf(req);
    const d = deviceWithModel('d.serial=? COLLATE NOCASE', serial);
    if (!d || d.archived_at) {
      try { audit(routerActor(serial), 'provision_miss', 'serial#' + serial, `no active device; from ${ip}`); } catch {}
      provNotice(`Unknown serial asked for a configuration: ${serial}`, [`serial: ${serial}`, `from:   ${ip}`, '', 'A valid provisioning token was presented for a serial that is not in inventory (or is archived).', 'If no unit was just reset, the token may be in someone else\'s hands.']);
      return res.status(404).type('text/plain').send('# unknown device');
    }
    let hub = null;
    try { hub = ctx.wgHubStatus ? await ctx.wgHubStatus() : null; } catch { hub = null; }
    const tunnel = tunnelState(d, hub);
    const decision = provGuard.decide({ serial, tunnel });
    if (!decision.allow) {
      try { audit(routerActor(serial), 'provision_refused', 'device#' + d.id, `${decision.reason}; from ${ip}`); } catch {}
      if (provGuard.shouldNotify(serial, 'refused')) provNotice(`Configuration request REFUSED: ${d.name}`, [`device: ${d.name} (#${d.id})`, `serial: ${serial}`, `from:   ${ip}`, `why:    ${decision.reason}`, '', 'If you are re-provisioning this unit on purpose, arm it from its device page and let it retry.']);
      return res.status(decision.status || 409).type('text/plain').send('# refused: ' + decision.reason);
    }
    // A RouterOS script sent to an OpenWrt device is worse than nothing, so dispatch by platform.
    const r = buildForDevice(d, { model: d.model_name, has_wifi: d.has_wifi, has_cellular: d.has_cellular }, genSettings(), { fleet: fleetLan() });
    if (!r.ok) {
      // Serving a configuration that failed its own checks is how a router comes back broken.
      try { audit(routerActor(serial), 'provision_refused', 'device#' + d.id,
        [...(r.bootstrap ? r.bootstrap.errors : []), ...r.configuration.errors].join('; ').slice(0, 300)); } catch {}
      return res.status(409).type('text/plain').send('# refused: configuration failed checks');
    }
    provGuard.record(serial);
    try { audit(routerActor(serial), 'provision_config', 'device#' + d.id, `served stage 2 (${decision.reason}; token via ${via}) to ${ip}`); } catch {}
    provNotice(`Configuration served: ${d.name}`, [`device: ${d.name} (#${d.id})`, `serial: ${serial}`, `from:   ${ip}`, `basis:  ${decision.reason}`, via === 'query' ? 'note:   token sent in the URL (pre-hardening bootstrap)' : null, '', 'Expected after a reset or a re-provision. If neither happened, treat the token as leaked: regenerate it and rebuild the image.']);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(r.configuration.text);
  };
  app.get('/provision/config/:serial', serveConfig);
  app.post('/provision/config/:serial', express.urlencoded({ extended: false, limit: '4kb' }), serveConfig);

  // Operator: allow ONE re-fetch for a unit whose tunnel is up (otherwise refused as above).
  app.post('/api/devices/:id/provision-arm', requireNoc, (req, res) => {
    const d = db.prepare('SELECT id, name, serial FROM devices WHERE id=? AND archived_at IS NULL').get(req.params.id);
    if (!d || !d.serial) return res.status(404).json({ error: 'No active device with a serial' });
    const minutes = Math.min(240, Math.max(5, Number((req.body || {}).minutes) || 30));
    provGuard.arm(d.serial, minutes);
    audit(req, 'edit', 'device#' + d.id, `armed for one configuration fetch (${minutes} min)`);
    res.json({ ok: true, armed_minutes: minutes });
  });

  // ---- install the management SSH key on routers that are already deployed ----
  // New units get the key from the ROM bootstrap and from stage 2. Units in the field got neither, so
  // this pushes it over their existing login. OpenWrt only for now: RouterOS takes the key through
  // its stage-2 config, and DD-WRT keeps keys in nvram, which is a different job.
  const KEY_SCRIPT = 'mkdir -p /etc/dropbear && chmod 700 /etc/dropbear && f=/etc/dropbear/authorized_keys && ' +
    '{ grep -qxF "$1" "$f" 2>/dev/null && echo present || { echo "$1" >> "$f" && echo added; }; } && chmod 600 "$f"';
  async function installMgmtKey(d) {
    const key = (getSetting('mgmt_ssh_pubkey') || '').trim();
    if (!key) return { ok: false, error: 'No management SSH key yet: generate one in Settings first' };
    if (platformOf(d) !== 'openwrt') return { ok: false, error: `Not supported on ${platformOf(d)} yet` };
    if (!d.mgmt_address) return { ok: false, error: 'No management address' };
    const r = await sshExec({ host: d.mgmt_address, username: d.admin_username || 'root', password: d.admin_password || '', timeoutMs: 15000, argv: ['sh', '-c', KEY_SCRIPT, 'sh', key] });
    if (!r.ok) return { ok: false, error: r.error || 'failed' };
    return { ok: true, result: String(r.stdout || '').trim() || 'done', via: r.via || 'device-password' };
  }
  app.post('/api/devices/:id/install-mgmt-key', requireNoc, async (req, res) => {
    const d = db.prepare('SELECT * FROM devices WHERE id=? AND archived_at IS NULL').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'No active device' });
    const r = await installMgmtKey(d);
    audit(req, 'edit', 'device#' + d.id, 'management SSH key: ' + (r.ok ? r.result + ' via ' + r.via : 'FAILED ' + r.error));
    res.status(r.ok ? 200 : 502).json(r);
  });
  app.post('/api/fleet/install-mgmt-key', requireNoc, async (req, res) => {
    // Never contact archived devices. Sequential: dozens of parallel SSH logins look like an attack to
    // anything watching, and a slow unit must not starve the rest.
    const rows = db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND mgmt_address IS NOT NULL AND mgmt_address <> ''").all()
      .filter((d) => platformOf(d) === 'openwrt');
    const results = [];
    for (const d of rows) {
      const r = await installMgmtKey(d);
      results.push({ id: d.id, name: d.name, ...r });
    }
    const ok = results.filter((r) => r.ok).length;
    audit(req, 'edit', 'fleet', `management SSH key pushed: ${ok}/${results.length} OpenWrt units`);
    res.json({ ok: true, total: results.length, succeeded: ok, results });
  });

  // Applied-ack: the router proves it is alive after applying, which is what lets the platform
  // report a reset as recovered rather than guessing.
  const ackConfig = (req, res) => {
    const { token: given } = tokenFrom(req);
    if (!tokenMatches(given, getSetting('provision_token'))) return res.status(403).type('text/plain').send('# forbidden');
    const serial = String(req.params.serial || '').trim();
    const d = db.prepare('SELECT id, name FROM devices WHERE serial=? COLLATE NOCASE AND archived_at IS NULL').get(serial);
    if (!d) return res.status(404).type('text/plain').send('# unknown device');
    db.prepare("UPDATE devices SET last_polled=COALESCE(last_polled, datetime('now')) WHERE id=?").run(d.id);
    try { audit(routerActor(serial), 'provision_ack', 'device#' + d.id, 'configuration applied; from ' + ipOf(req)); } catch {}
    // A reset unit comes back with the vendor's open forwarding. Re-apply the customer's current
    // suspension state now rather than waiting for the next enforcement pass.
    // Delayed a minute: the ack is sent the moment stage 2 verifies, and the tunnel the enforcement
    // runs over may still be settling.
    if (ctx.suspension && typeof ctx.suspension.deviceReactivated === 'function' && process.env.SUSPEND !== 'off') {
      const t = setTimeout(() => ctx.suspension.deviceReactivated(d.id).catch((e) => console.warn('post-ack suspension check failed:', e.message)), 60_000);
      if (t.unref) t.unref();
    }
    res.type('text/plain').send('# ok');
  };
  app.get('/provision/ack/:serial', ackConfig);
  app.post('/provision/ack/:serial', express.urlencoded({ extended: false, limit: '4kb' }), ackConfig);

  // Phone-home restore (legacy): a freshly-reset router fetches its saved BACKUP by serial.
  // Kept so existing default configs keep working, but it cannot restore credentials — the
  // generator now points new units at /provision/config/:serial instead.
  app.get('/provision/:serial', (req, res) => {
    const token = getSetting('provision_token');
    if (!token || req.query.token !== token) return res.status(403).type('text/plain').send('# forbidden');
    const serial = String(req.params.serial || '').replace(/\.rsc$/i, '').trim();
    const dev = db.prepare('SELECT id, name FROM devices WHERE serial=? COLLATE NOCASE').get(serial);
    if (!dev) { try { audit({ user: { email: 'router:' + serial } }, 'provision_miss', 'serial#' + serial, 'no device'); } catch {} return res.status(404).type('text/plain').send('# no device for serial ' + serial); }
    const bak = db.prepare("SELECT * FROM router_backups WHERE device_id=? AND status='ok' AND stored_name IS NOT NULL ORDER BY datetime(created_at) DESC LIMIT 1").get(dev.id);
    if (!bak) return res.status(404).type('text/plain').send('# no backup on file for ' + dev.name);
    let fp; try { fp = ctx.backupFiles.resolveStored(bak.stored_name); } catch { fp = ''; }
    if (!fp || !existsSync(fp)) return res.status(404).type('text/plain').send('# backup file missing');
    try { audit({ user: { email: 'router:' + serial } }, 'provision_restore', 'device#' + dev.id, 'served backup#' + bak.id); } catch {}
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Length', statSync(fp).size);
    createReadStream(fp).pipe(res);
  });

  // ---- RouterOS package library (.npk) + per-device assignment ----
  app.get('/api/packages', requireNoc, (req, res) => {
    res.json(db.prepare('SELECT id, name, filename, arch, version, size, notes, created_at FROM packages ORDER BY arch, name').all());
  });
  app.post('/api/packages', requireNoc, (req, res) => {
    const b = req.body || {};
    if (!b.filename || !b.data) return res.status(400).json({ error: 'filename and file data required' });
    if (!/\.npk$/i.test(b.filename)) return res.status(400).json({ error: 'file must be a RouterOS .npk package' });
    let raw = String(b.data); const c = raw.indexOf(','); if (raw.startsWith('data:') && c !== -1) raw = raw.slice(c + 1);
    let buf; try { buf = Buffer.from(raw, 'base64'); } catch { return res.status(400).json({ error: 'bad file data' }); }
    if (!buf.length) return res.status(400).json({ error: 'empty file' });
    // derive a default package name from the filename (e.g. wifiwave2-7.15-arm.npk -> wifiwave2)
    const base = b.filename.replace(/\.npk$/i, '');
    const name = b.name || base.split('-')[0];
    const stored = randomUUID() + '.npk';
    try { writeFileSync(join(PACKAGES_DIR, stored), buf); } catch { return res.status(500).json({ error: 'could not save file' }); }
    const info = db.prepare('INSERT INTO packages (name, filename, arch, version, size, stored_name, notes) VALUES (?,?,?,?,?,?,?)')
      .run(name, b.filename, N(b.arch), N(b.version), buf.length, stored, N(b.notes));
    audit(req, 'create', 'package#' + info.lastInsertRowid, b.filename);
    res.json({ id: info.lastInsertRowid });
  });
  app.delete('/api/packages/:id', requireNoc, (req, res) => {
    const p = db.prepare('SELECT * FROM packages WHERE id=?').get(req.params.id);
    if (!p) return res.status(404).json({ error: 'not found' });
    if (p.stored_name) { try { unlinkSync(join(PACKAGES_DIR, p.stored_name)); } catch {} }
    db.prepare('DELETE FROM device_packages WHERE package_id=?').run(p.id);
    db.prepare('DELETE FROM packages WHERE id=?').run(p.id);
    audit(req, 'delete', 'package#' + p.id, p.filename);
    res.json({ ok: true });
  });
  app.get('/api/devices/:id/packages', requireNoc, (req, res) => {
    const assigned = db.prepare('SELECT package_id FROM device_packages WHERE device_id=?').all(req.params.id).map(r => r.package_id);
    res.json({ assigned, available: db.prepare('SELECT id, name, filename, arch, version, size FROM packages ORDER BY arch, name').all() });
  });
  app.put('/api/devices/:id/packages', requireNoc, (req, res) => {
    const ids = ((req.body || {}).package_ids || []).map(Number).filter(Boolean);
    db.prepare('DELETE FROM device_packages WHERE device_id=?').run(req.params.id);
    const ins = db.prepare('INSERT OR IGNORE INTO device_packages (device_id, package_id) VALUES (?,?)');
    for (const pid of ids) ins.run(req.params.id, pid);
    audit(req, 'edit', 'device#' + req.params.id, 'packages: ' + ids.length);
    res.json({ ok: true });
  });
  // Serve a package to a phoning-home router (token-gated, no session)
  app.get('/provision/pkg/:id', (req, res) => {
    const token = getSetting('provision_token');
    if (!token || req.query.token !== token) return res.status(403).type('text/plain').send('# forbidden');
    const p = db.prepare('SELECT * FROM packages WHERE id=?').get(req.params.id);
    if (!p || !p.stored_name) return res.status(404).type('text/plain').send('# not found');
    const fp = join(PACKAGES_DIR, p.stored_name);
    if (!existsSync(fp)) return res.status(404).type('text/plain').send('# file missing');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', statSync(fp).size);
    res.setHeader('Content-Disposition', contentDisposition(p.filename || 'package.npk'));
    createReadStream(fp).pipe(res);
  });

  // ---- provisioning bench nodes + auto-enroll ----
  // A request is "provisioning-authorized" if it carries the global provision token or a registered node token.
  function provAuth(req) {
    const t = req.query.token || (req.body && req.body.token);
    if (!t) return null;
    if (getSetting('provision_token') && t === getSetting('provision_token')) return { kind: 'global' };
    const node = db.prepare('SELECT * FROM prov_nodes WHERE token=?').get(t);
    if (node) { db.prepare("UPDATE prov_nodes SET last_seen=datetime('now') WHERE id=?").run(node.id); return { kind: 'node', node }; }
    return null;
  }
  app.get('/api/nodes', requireNoc, (req, res) => {
    res.json(db.prepare('SELECT id, name, location, last_seen, created_at FROM prov_nodes ORDER BY name').all());
  });
  app.post('/api/nodes', requireNoc, (req, res) => {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Name required' });
    const token = 'node_' + randomUUID().replace(/-/g, '');
    const info = db.prepare('INSERT INTO prov_nodes (name, token, location) VALUES (?,?,?)').run(b.name, token, N(b.location));
    audit(req, 'create', 'node#' + info.lastInsertRowid, b.name);
    res.json({ id: info.lastInsertRowid, token }); // token shown once
  });
  app.delete('/api/nodes/:id', requireNoc, (req, res) => {
    db.prepare('DELETE FROM prov_nodes WHERE id=?').run(req.params.id);
    audit(req, 'delete', 'node#' + req.params.id);
    res.json({ ok: true });
  });
  // Pending enrollments: auto-enrolled devices a tech still needs to finish setting up
  app.get('/api/enrollments', requireNoc, (req, res) => {
    res.json(db.prepare(`SELECT d.id, d.name, d.serial, d.mac, d.status, d.enrolled_at, m.manufacturer, m.model
      FROM devices d LEFT JOIN device_models m ON m.id=d.model_id
      WHERE d.enroll_pending=1 ORDER BY datetime(d.enrolled_at) DESC`).all());
  });
  app.post('/api/devices/:id/enroll-clear', requireNoc, (req, res) => {
    db.prepare('UPDATE devices SET enroll_pending=0 WHERE id=?').run(req.params.id);
    audit(req, 'edit', 'device#' + req.params.id, 'cleared pending enrollment');
    res.json({ ok: true });
  });
  // Auto-enroll: a freshly netinstalled router (or a node) registers a device by serial. GET or POST, token-gated.
  app.all('/enroll', express.urlencoded({ extended: false }), (req, res) => {
    if (!provAuth(req)) return res.status(403).type('text/plain').send('# forbidden');
    const g = k => String((req.query[k] != null ? req.query[k] : (req.body && req.body[k]) || '')).trim();
    const serial = g('serial');
    if (!serial) return res.status(400).type('text/plain').send('# serial required');
    const model = g('model'), mac = g('mac'), identity = g('identity');
    const existing = db.prepare('SELECT id FROM devices WHERE serial=? COLLATE NOCASE').get(serial);
    if (existing) {
      if (mac) db.prepare('UPDATE devices SET mac=COALESCE(NULLIF(mac,?),?) WHERE id=?').run('', mac, existing.id);
      return res.type('text/plain').send('# ok existing ' + existing.id);
    }
    if (getSetting('allow_auto_enroll') !== '1') return res.status(403).type('text/plain').send('# auto-enroll disabled');
    const mid = (db.prepare('SELECT id FROM device_models WHERE model=? COLLATE NOCASE OR (manufacturer||\' \'||model)=? COLLATE NOCASE').get(model, model) || {}).id || null;
    const name = identity || model || ('Router ' + serial);
    const info = db.prepare("INSERT INTO devices (name, model_id, serial, mac, status, management_mode, online, enroll_pending, enrolled_at) VALUES (?,?,?,?,?,?,0,1,datetime('now'))")
      .run(name, mid, serial, N(mac), 'In stock', 'platform');
    db.prepare('INSERT INTO audit_log (actor, role, action, target, details) VALUES (?,?,?,?,?)').run('provision', 'system', 'enroll', 'device#' + info.lastInsertRowid, serial + ' ' + (model || ''));
    res.type('text/plain').send('# ok created ' + info.lastInsertRowid);
  });
  // Node-facing: list packages for an architecture (the base .npk set to netinstall)
  app.get('/node/packages', (req, res) => {
    if (!provAuth(req)) return res.status(403).json({ error: 'forbidden' });
    const arch = String(req.query.arch || '').trim();
    const base = (getSetting('public_base_url') || '').replace(/\/+$/, '');
    const tok = req.query.token;
    const rows = db.prepare(arch ? 'SELECT * FROM packages WHERE arch=? COLLATE NOCASE ORDER BY name' : 'SELECT * FROM packages ORDER BY name').all(...(arch ? [arch] : []));
    res.json(rows.map(p => ({ id: p.id, filename: p.filename, name: p.name, arch: p.arch, size: p.size, url: base + '/provision/pkg/' + p.id + '?token=' + tok })));
  });
  // Node-facing: generic default config to apply during netinstall (no specific device; unit self-enrolls by serial on boot)
  app.get('/node/default-config', (req, res) => {
    if (!provAuth(req)) return res.status(403).type('text/plain').send('# forbidden');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(renderGenericConfig());
  });
  function renderGenericConfig() {
    const pub = (getSetting('public_base_url') || '').replace(/\/+$/, '');
    const token = getSetting('provision_token') || '';
    const q = s => String(s == null ? '' : s).replace(/"/g, '');
    const adminPw = getSetting('prov_admin_password') || '';
    const ssid = getSetting('prov_wifi_ssid') || '';
    const wpw = getSetting('prov_wifi_password') || '';
    const L = [];
    L.push('# NetInv generic provisioning config (applied during Netinstall; unit self-enrolls by serial on boot)');
    L.push('# Generated ' + new Date().toISOString());
    L.push('/ip dhcp-client add interface=ether1 disabled=no comment="WAN"');
    L.push('/interface bridge add name=bridge-lan');
    L.push(':foreach i in=[/interface ethernet find where name!="ether1"] do={ /interface bridge port add bridge=bridge-lan interface=$i }');
    L.push('/ip address add address=192.168.88.1/24 interface=bridge-lan');
    L.push('/ip pool add name=lan-pool ranges=192.168.88.10-192.168.88.254');
    L.push('/ip dhcp-server add name=lan-dhcp interface=bridge-lan address-pool=lan-pool disabled=no');
    L.push('/ip dhcp-server network add address=192.168.88.0/24 gateway=192.168.88.1 dns-server=1.1.1.1,8.8.8.8');
    L.push('/ip firewall nat add chain=srcnat action=masquerade out-interface=ether1 comment="netinv default NAT"');
    if (ssid && wpw) {
      L.push(':do { :foreach w in=[/interface/wifi find] do={ /interface/wifi set $w disabled=no configuration.mode=ap configuration.ssid="' + q(ssid) + '" security.authentication-types=wpa2-psk,wpa3-psk security.passphrase="' + q(wpw) + '"; /interface/bridge/port add bridge=bridge-lan interface=$w } } on-error={}');
    }
    if (adminPw) L.push('/user set [find name=admin] password="' + q(adminPw) + '"');
    L.push('/ip firewall filter add chain=input action=accept connection-state=established,related');
    L.push('/ip firewall filter add chain=input action=drop connection-state=invalid');
    L.push('/ip firewall filter add chain=input action=drop src-address-list=netinv-blocklist comment="netinv auto-block"');
    L.push('/ip firewall filter add chain=input action=accept protocol=icmp');
    L.push('/ip firewall filter add chain=input action=accept in-interface=bridge-lan comment="allow LAN"');
    L.push('/ip firewall filter add chain=input action=drop in-interface=ether1 comment="drop other WAN input"');
    if (pub && token) {
      L.push('/system script add name=netinv-init owner=admin dont-require-permissions=no source={');
      L.push('    :local n 0');
      L.push('    :while ($n < 30 && [:len [/ip route find where dst-address="0.0.0.0/0" active=yes]] = 0) do={ :delay 2s; :set n ($n + 1) }');
      L.push('    :local serial [/system routerboard get serial-number]');
      L.push('    :local board [/system resource get board-name]');
      L.push('    :local mac ""');
      L.push('    :do { :set mac [/interface ethernet get [find default-name=ether1] mac-address] } on-error={}');
      L.push('    # self-enroll into inventory by serial');
      L.push('    :do { /tool fetch http-method=post mode=https keep-result=no url="' + pub + '/enroll?token=' + token + '" http-data=("serial=" . $serial . "&model=" . $board . "&mac=" . $mac) } on-error={}');
      L.push('    # then restore the latest saved backup for this serial (if any)');
      L.push('    :local url ("' + pub + '/provision/" . $serial . "?token=' + token + '")');
      L.push('    :do {');
      L.push('        /tool fetch url=$url mode=https dst-path=netinv-restore.rsc');
      L.push('        :delay 3s');
      L.push('        :if ([:len [/file find where name="netinv-restore.rsc"]] > 0) do={');
      L.push('            :if ([/file get [find name="netinv-restore.rsc"] size] > 40) do={ /import file-name=netinv-restore.rsc; /system scheduler remove [find where name="netinv-init"] }');
      L.push('            /file remove [find where name="netinv-restore.rsc"]');
      L.push('        }');
      L.push('    } on-error={}');
      L.push('}');
      L.push('/system scheduler add name=netinv-init start-time=startup interval=0 on-event="/system script run netinv-init" comment="netinv enroll + restore"');
    }
    L.push('');
    return L.join('\n');
  }

  // Fetch from ZeroTier Central with a timeout so a slow/hung call can't stall a request
  async function sources() {
    const unavailable = [];
    let peers = [], members = [];
    try {
      const hub = await ctx.wgHubStatus();
      if (hub?.available && Array.isArray(hub.peers)) peers = hub.peers;
      else unavailable.push('WireGuard');
    } catch { unavailable.push('WireGuard'); }
    try {
      const id = getSetting('zt_network_id'), token = getSetting('zt_api_token');
      const r = id && token && await ztFetch(`/network/${id}/member`, token);
      const data = r?.ok && await r.json();
      const list = Array.isArray(data) ? data : data?.data;
      if (Array.isArray(list)) members = list;
      else unavailable.push('ZeroTier');
    } catch { unavailable.push('ZeroTier'); }
    return { peers, members, unavailable };
  }

  // ---- enrollment: the credential list and the real device operations --------------------------

  const boxKey = () => loadSecretBoxKey(SECRETBOX_PATH);
  const credsFor = () => db.prepare('SELECT * FROM discovery_creds WHERE enabled=1 ORDER BY sort_order, id').all()
    .map(r => {
      let password = '';
      // A credential that cannot be decrypted is skipped rather than attempted with a wrong
      // password, which would burn one of the device's allowed failures for no reason.
      try { password = openSecret(boxKey(), r.secret); } catch { return null; }
      return { id: r.id, label: r.label, username: r.username, password, platform: r.platform, sort_order: r.sort_order };
    }).filter(Boolean);

  /** One SSH login with exactly this credential — no platform fallback. */
  const rawAttempt = (cred, creds, host) => async (c) => {
    // Same shell problem as keyWorks(): `sh -c` exits 1 on RouterOS with a perfectly good password,
    // which surfaced as "no credential worked" on four units whose password is in the list. A
    // RouterOS command is the correct proof there; OpenWrt answers the argv form.
    const raw = await sshAttempt({ host, username: c.username, password: c.password, timeoutMs: 12000,
      rawCommand: '/system/identity/print' }).catch(() => null);
    if (raw && raw.ok) return raw;
    return sshAttempt({ host, username: c.username, password: c.password, timeoutMs: 12000,
      argv: ['sh', '-c', 'echo netinv-ok'] }).catch(() => null);
  };

  /** Identify the platform and read what the device says about itself. */
  async function probeHost(cred, host) {
    // `auth` is either a password credential or { key: true } for the management key. RouterOS
    // commands carry spaces, brackets and ';' and its CLI is not a shell, so they go through
    // rawCommand; shell-quoting them would corrupt the syntax.
    const auth = cred && cred.key
      ? { privateKey: (loadKey(MGMT_KEY_PATH) || {}).privateKey, password: undefined, username: cred.username }
      : { username: cred.username, password: cred.password };

    // RouterOS sometimes echoes the command it ran before the result, sometimes not (it depends on
    // the login type), so the echo is dropped only when it is actually there. Blindly discarding the
    // first line threw away the real `name:` line for every key-authenticated device and the parser
    // then matched `board-name: hAP` instead — all seven enrolments were filed as "hAP".
    const mtk = await sshAttempt({ host, ...auth, timeoutMs: 12000,
      rawCommand: '/system/identity/print; /system/routerboard/print' }).catch(() => null);
    if (mtk && mtk.ok) {
      const raw = String(mtk.stdout || '');
      const body = /^\s*\/system\/identity\/print/i.test(raw)
        ? raw.split(/\r?\n/).slice(1).join('\n')
        : raw;
      if (/routerboard|RouterOS|name:/i.test(body)) {
        return { ok: true, platform: 'routeros', identity: parseRouterOSIdentity(body) };
      }
    }

    // OpenWrt: busybox dropbear, no command echo. The two reads are labelled because a device with no
    // model file would otherwise shift its hostname into the model slot.
    const wrt = await sshAttempt({ host, ...auth, timeoutMs: 12000,
      argv: ['sh', '-c', OPENWRT_ID_PROBE] }).catch(() => null);
    if (wrt && wrt.ok) {
      const out = String(wrt.stdout || '').trim();
      if (out && !/routerboard/i.test(out)) {
        // The probe labels both reads (model= / name=) so neither value can shift into the other's
        // slot. Position-based parsing got this wrong in both directions; parseOpenWrtIdentity is
        // tested directly against both cases.
        return { ok: true, platform: 'openwrt', identity: parseOpenWrtIdentity(out) };
      }
    }
    // Neither shape answered. Carry WHY, so the caller can tell "wrong password, try the next one"
    // from "nothing is listening" and stop rather than spraying the whole list at a dead host.
    return { ok: false, error: (mtk && mtk.error) || (wrt && wrt.error) || 'no response' };
  }


  /** Write the management public key, leaving password access exactly as it was. */
  async function installKeyFor(platform, host, cred, pub) {
    if (!pub || !isPublicKey(pub)) return { ok: false, detail: 'no usable management public key' };
    if (platform === 'openwrt') {
      const r = await sshAttempt({ host, username: cred.username, password: cred.password, timeoutMs: 15000,
        argv: ['sh', '-c', KEY_SCRIPT, 'sh', pub] });
      return r.ok ? { ok: true, detail: String(r.stdout || '').trim() || 'added' } : { ok: false, detail: r.error || 'failed' };
    }
    if (platform === 'routeros') {
      const base = cred.key
        ? { privateKey: (loadKey(MGMT_KEY_PATH) || {}).privateKey, password: undefined }
        : { password: cred.password };
      const user = String(cred.username || 'admin');

      // Idempotency first: every sweep re-enrolls, and re-importing a key that is already present
      // either errors or silently duplicates it. The generator stamps key-owner with a netinv
      // comment, so its presence is a reliable "already done".
      const seen = await sshAttempt({ host, ...base, username: user, timeoutMs: 15000,
        rawCommand: `:put [/user ssh-keys find where key-owner~"netinv"]` }).catch(() => null);
      if (seen && seen.ok && String(seen.stdout || '').trim().replace(/\r/g, '').length) {
        return { ok: true, detail: 'already present' };
      }

      // RouterOS 7.x takes an inline key only on some builds, so write it to a file and import that.
      // The command is multi-statement and the CLI is not a shell, hence rawCommand.
      const tmp = 'netinv-' + Math.random().toString(36).slice(2, 10) + '.pub';
      const body = pub.replace(/"/g, '');
      const cmd = `/file add name="${tmp}" contents="${body}"; :delay 700ms; `
        + `/user ssh-keys import user="${user}" public-key-file="${tmp}"; `
        + `/file remove [find where name="${tmp}"]`;
      const r = await sshAttempt({ host, ...base, username: user, timeoutMs: 25000, rawCommand: cmd }).catch(e => ({ ok: false, error: e.message }));
      if (!r.ok) return { ok: false, detail: r.error || 'import failed' };
      return { ok: true, detail: 'imported' };
    }
    return { ok: false, detail: 'unsupported platform' };
  }

  /** A fresh connection using the KEY ONLY. This is what proves the key landed. */
  async function keyWorks(host, username) {
    const key = loadKey(MGMT_KEY_PATH);
    if (!key) return false;
    // RouterOS has no shell: `sh -c` exits 1 even when the key is accepted, so a working key was
    // reported as "key login failed" and three units were marked failed after a successful install.
    // A RouterOS command proves the key works without asking the device for a shell; OpenWrt has a
    // real /bin/sh and answers the argv form. Try the RouterOS shape first for a RouterOS user.
    const raw = await sshAttempt({ host, username, privateKey: key.privateKey, password: undefined, timeoutMs: 12000,
      rawCommand: '/system/identity/print' }).catch(() => null);
    if (raw && raw.ok) return true;
    const sh = await sshAttempt({ host, username, privateKey: key.privateKey, password: undefined, timeoutMs: 12000,
      argv: ['sh', '-c', 'echo netinv-key-ok'] }).catch(() => null);
    return !!(sh && sh.ok);
  }

  const enabled = () => getSetting('discovery_import') === 'on';
  async function review(req, automatic = false) {
    const { peers, members, unavailable } = await sources();
    const write = automatic ? enabled() : !!req;
    if (write) db.exec('BEGIN IMMEDIATE');
    try {
      const result = inventoryReview(db, peers, members, write ? id =>
        audit(req, 'create', 'device#' + id, 'Discovery: unassigned inventory') : null);
      if (write) db.exec('COMMIT');
      return { ...result, unavailable, enabled: enabled() };
    } catch (err) {
      if (write && db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
  }
  app.get('/api/discovery', requireNoc, async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await review());
  });
  app.post('/api/discovery/import', requireNoc, async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Expected enabled flag' });
    setSetting('discovery_import', req.body.enabled ? 'on' : 'off');
    audit(req, 'edit', 'discovery', req.body.enabled ? 'Auto-import enabled' : 'Auto-import disabled');
    res.json(await review(req.body.enabled ? req : null));
  });

  // ---- credential list --------------------------------------------------------------------------
  // Passwords go IN and never come back: the list endpoint returns only the label, username and
  // platform, so a stolen session cannot read the fleet's passwords out of the UI.
  app.get('/api/discovery/creds', requireNoc, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      creds: db.prepare('SELECT id,label,username,platform,sort_order,enabled,last_ok_at,last_ok_device FROM discovery_creds ORDER BY sort_order,id').all(),
      enroll: getSetting('discovery_enroll') === 'on',
    });
  });
  app.post('/api/discovery/creds', requireNoc, (req, res) => {
    const b = req.body || {};
    const password = String(b.password || '');
    if (!password) return res.status(400).json({ error: 'A password is required' });
    const label = String(b.label || '').trim() || 'fleet-' + Date.now().toString(36);
    const platform = ['routeros', 'openwrt'].includes(b.platform) ? b.platform : null;
    const username = String(b.username || 'admin').trim() || 'admin';
    const order = Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : 100;
    const info = db.prepare('INSERT INTO discovery_creds (label,username,platform,secret,sort_order) VALUES (?,?,?,?,?)')
      .run(label, username, platform, sealSecret(boxKey(), password), order);
    audit(req, 'create', 'discovery_cred#' + info.lastInsertRowid, label);
    res.json({ ok: true, id: info.lastInsertRowid });
  });
  // Update in place: the common case here is a new router arriving with a random password, and the
  // existing entry for it needing a new secret. Deleting and re-adding would lose the sort order and
  // the last-worked stamp, so editing is its own operation.
  //
  // A blank password means "leave the stored one alone": the API never returns passwords, so a form
  // that showed an empty box would otherwise wipe the secret every time somebody saved a label.
  app.put('/api/discovery/creds/:id', requireNoc, (req, res) => {
    const row = db.prepare('SELECT * FROM discovery_creds WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'No such credential' });
    const b = req.body || {};
    const label = b.label === undefined ? row.label : (String(b.label).trim() || row.label);
    const username = b.username === undefined ? row.username : (String(b.username).trim() || 'admin');
    const platform = b.platform === undefined ? row.platform : (['routeros', 'openwrt'].includes(b.platform) ? b.platform : null);
    const order = Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : row.sort_order;
    const enabled = b.enabled === undefined ? row.enabled : (b.enabled ? 1 : 0);
    let secret = row.secret;
    if (typeof b.password === 'string' && b.password !== '') secret = sealSecret(boxKey(), b.password);
    db.prepare('UPDATE discovery_creds SET label=?,username=?,platform=?,sort_order=?,enabled=?,secret=? WHERE id=?')
      .run(label, username, platform, order, enabled, secret, row.id);
    // Audited without the secret, and noting whether the password changed, so the log answers the
    // only question that matters later: did somebody rotate this?
    audit(req, 'edit', 'discovery_cred#' + row.id,
      label + (typeof b.password === 'string' && b.password !== '' ? ' (password replaced)' : ''));
    res.json({ ok: true, id: row.id, password_changed: typeof b.password === 'string' && b.password !== '' });
  });
  app.delete('/api/discovery/creds/:id', requireNoc, (req, res) => {
    const row = db.prepare('SELECT label FROM discovery_creds WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'No such credential' });
    db.prepare('DELETE FROM discovery_creds WHERE id=?').run(req.params.id);
    audit(req, 'delete', 'discovery_cred#' + req.params.id, row.label);
    res.json({ ok: true });
  });

  // ---- enroll one discovered device ----------------------------------------------------------
  // Identify -> authenticate -> install key -> PROVE the key -> file. Each step is reported, and a
  // device is filed only when all of them passed, so a half-enrolled unit never looks finished.
  /**
   * Enroll one candidate. Shared by the operator's button and the daily sweep, so both take the
   * identical path: same credential ordering, same key-install, same "the key login is the proof"
   * check, same filing rules. A second implementation for the scheduled case would drift.
   *
   * `req` is null for a scheduled sweep — audit() accepts that, and the caller decides whether to
   * attribute the change to a person or to the job.
   */
  async function enrollOne(candidate, req) {
    // Internal memo shared by this function's closures — not persisted, not returned.
    candidate = Object.assign({}, candidate);
    const { overlay, identity, address } = candidate;
    const creds = credsFor();
    if (!creds.length) return { ok: false, outcome: 'no-credentials', detail: 'No credentials saved yet' };
    const pub = (getSetting('mgmt_ssh_pubkey') || '').trim();
    if (!pub) return { ok: false, outcome: 'no-key', detail: 'No management SSH key yet: open Settings and generate one first' };

    // Identify the platform BEFORE the runner needs it, cycling the credential list until one is
    // accepted. Using creds[0] blindly was a real bug on the live fleet: a unit that only accepts
    // the 7th password was probed with the 1st, reported "unidentified", and abandoned — so a sweep
    // over 66 devices enrolled exactly zero even though 16 of them answered on SSH and 15 of those
    // accept a saved credential.
    //
    // This deliberately does not burn the credential list twice: the winner is handed to the runner
    // as the first choice, so a device costs one identification pass + one login, not two passes.
    if (!candidate.__probed) {
      const probeOrder = [...creds].sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100));
      let winner = null, lastError = '';
      for (const c of probeOrder) {
        const p = await probeHost(c, address).catch(() => null);
        if (p && p.ok) { winner = { cred: c, probe: p }; break; }
        const why = String((p && p.error) || '');
        lastError = why;
        // Nothing is listening, or the device is refusing hard: stop instead of spraying.
        if (/too many|locked|denied by policy|maximum/i.test(why)) break;
        if (/no response|timed out|econnrefused|econnreset|unreachable|no route/i.test(why)) break;
      }
      if (!winner) return { ok: false, outcome: 'unidentified', detail: lastError || 'no credential identified the device' };
      candidate.__probed = winner.probe;
      candidate.__cred = winner.cred;
      // Order the runner's list so the credential that just worked is tried first.
      creds.splice(0, creds.length, winner.cred, ...creds.filter(c => c !== winner.cred));
    }

    const { enrollCandidate } = await import('../lib/discovery-runner.js');
    // Per-call, never shared: two enrollments in flight must not read each other's platform and
    // install a RouterOS key onto an OpenWrt box.
    // Seeded from the identification pass above. It used to be set AFTER enrollCandidate returned,
    // which is too late: keyInstall() is called DURING the run and read null every time, so every
    // install fell through to 'unsupported platform' and no key was ever written.
    const platform = { value: (candidate.__probed && candidate.__probed.platform) || null };
    let matched = null;   // how the device was recognised: ref | identity | address | null (new)
    const out = await enrollCandidate(candidate, creds, {
      publicKey: pub,
      usernames: ['admin', 'root'],
      keyTry: (host, username) => keyWorks(host, username),
      // Identification already happened above (cycling the list); reuse that result rather than
      // probing again, and fall back to a real probe only when the caller skipped it.
      //
      // Must be async: the runner calls deps.probe(...).catch(), and returning a plain object here
      // threw "deps.probe(...).catch is not a function" for every device that DID identify — i.e.
      // precisely the ones that would have enrolled. Measured on the live sweep: 8 such errors.
      probe: async (host, keyAuth) => candidate.__probed || probeHost(keyAuth || creds[0], host),
      attempt: (cred) => rawAttempt(cred, creds, address)(cred),
      keyInstall: (host, cred, key) => installKeyFor(platform.value, host, cred, key),
      keyProbe: (host, username) => keyWorks(host, username),
      file: (rec) => {
        const rows = db.prepare(`SELECT id,discovery_ref,zt_node_id,wg_public_key,mgmt_address,discovery_address
          FROM devices WHERE archived_at IS NULL`).all();
        const match = matchExisting({ devices: rows, candidate, identity });
        matched = match ? match.kind : null;

        if (match && match.kind === 'ref') {
          // A row this feature created: safe to refresh with what the device just reported.
          db.prepare(`UPDATE devices SET name=?,platform=?,admin_username=?,admin_password=?,mgmt_overlay=?,discovery_address=? WHERE id=?`)
            .run(rec.name, rec.platform, rec.admin_username, rec.admin_password, rec.mgmt_overlay, rec.discovery_address, match.id);
          return match.id;
        }
        if (match) {
          // Already in inventory under another name — a hand-built entry with a site, an account and
          // ownership. Overwriting those from a login would destroy work and break every reference to
          // it, so record only what we actually learned: the address we reached it on, and the login
          // that worked. The row keeps its name, its status and its assignment.
          db.prepare(`UPDATE devices SET discovery_address=COALESCE(NULLIF(discovery_address,''),?),
              admin_username=COALESCE(NULLIF(admin_username,''),?), admin_password=COALESCE(NULLIF(admin_password,''),?)
            WHERE id=?`).run(rec.discovery_address, rec.admin_username, rec.admin_password, match.id);
          return match.id;
        }
        const info = db.prepare(`INSERT INTO devices (name,serial,platform,mgmt_overlay,discovery_ref,discovery_address,admin_username,admin_password,status,online)
          VALUES (?,?,?,?,?,?,?,?,'In stock',0)`).run(rec.name, rec.serial, rec.platform, rec.mgmt_overlay, rec.discovery_ref, rec.discovery_address, rec.admin_username, rec.admin_password);
        return info.lastInsertRowid;
      },
    });

    // platform is how the key-install step learns the platform the probe decided on.
    if (out.platform) platform.value = out.platform;
    if (out.ok) {
      db.prepare('UPDATE discovery_creds SET last_ok_at=datetime(\'now\'), last_ok_device=? WHERE id=?')
        .run(out.record?.name || address, (creds.find(c => c.label === out.label) || {}).id || 0);
    }
    audit(req, out.ok ? 'create' : 'edit', 'discovery',
      `${overlay}:${identity} → ${out.ok ? (matched ? 'key installed on existing device#' : 'enrolled device#') + out.id + ' via ' + out.label : 'FAILED ' + out.outcome}`);
    return { ...out, matched };
  }

  app.post('/api/discovery/enroll', requireNoc, async (req, res) => {
    const b = req.body || {};
    const overlay = String(b.overlay || ''), identity = String(b.identity || ''), address = String(b.address || '');
    if (!overlay || !identity || !/^\d{1,3}(\.\d{1,3}){3}$/.test(address))
      return res.status(400).json({ error: 'overlay, identity and a plain IPv4 address are required' });
    const out = await enrollOne({ overlay, identity, address }, req);
    // A missing prerequisite is the caller's problem to fix, not a device failure.
    if (out.outcome === 'no-credentials' || out.outcome === 'no-key') return res.status(400).json({ error: out.detail });
    res.status(out.ok ? 200 : 502).json(out);
  });

  setInterval(async () => {
    try { if (enabled()) await review(null, true); }
    catch { console.error('Discovery import failed; retrying next cycle'); }
  }, 600000).unref();

  /**
   * Daily enrollment sweep.
   *
   * Import files devices; this is what actually finishes setting them up. They are separate jobs
   * because import is a cheap overlay read and enrollment types passwords at live routers — but
   * keeping them in one feature meant "auto-import is on" looked like automation while every row
   * stayed platform=unknown. This closes that.
   *
   * Once every 24 hours, guarded by a persisted timestamp rather than an in-memory timer, so a
   * restart does not cause a second pass in the same day. Ordered `ORDER BY id` so a capped sweep
   * continues where the previous one stopped instead of retrying the same head of the list forever.
   */
  async function enrollSweep(trigger = 'auto') {
    const last = (db.prepare("SELECT value FROM settings WHERE key='discovery_enroll_last'").get() || {}).value;
    if (trigger === 'auto' && !sweepDue(last, Date.now())) return { skipped: 'not-due', last };

    // `platform` must be selected: selectCandidates() uses it to skip devices that already enrolled.
    // Omitting it meant every row looked unfinished, so completed devices were re-attempted daily and
    // filled the per-sweep cap — the tail of the fleet could never be reached.
    // `platform` must be selected: selectCandidates() uses it to skip devices that already enrolled.
    // Ordering by when each device was last tried makes sweeps ROTATE rather than always start at the
    // head of the list. With 40 a night against 66 devices, an id-ordered sweep re-tried the same
    // devices forever and the tail never ran (measured: stalled at id 128 across three sweeps).
    const rows = db.prepare(`SELECT id,name,discovery_ref,discovery_address,status,assigned_site_id,assigned_pop_id,archived_at,platform,discovery_tried_at
      FROM devices WHERE discovery_ref IS NOT NULL
      ORDER BY COALESCE(discovery_tried_at,''), id`).all();
    const candidates = selectCandidates(rows);

    // Nothing to do is a real outcome, not a reason to burn the day's slot.
    if (!candidates.length) return { attempted: 0, enrolled: 0, failed: 0, skipped: 0, results: [], stoppedBy: null };

    const summary = await runSweep({
      candidates,
      log: (m) => console.log(m),
      // Skip addresses with no SSH before spending an enrollment budget on them.
      reachable: (d) => sshReachable(d.discovery_address),
      enroll: async (d) => {
        // Stamp the attempt BEFORE trying, whatever the outcome. A device that is unreachable or has
        // no saved password must move to the back of the rotation, or it occupies the cap forever.
        db.prepare("UPDATE devices SET discovery_tried_at=? WHERE id=?").run(new Date().toISOString(), d.id);
        // The overlay and identity were recorded when the row was imported; enrollOne needs them to
        // recognise the same device again rather than filing a second row.
        const ref = String(d.discovery_ref || '');
        const [overlay, ...rest] = ref.split(':');
        return enrollOne({ overlay, identity: rest.join(':'), address: d.discovery_address }, null);
      },
    });

    db.prepare("INSERT INTO settings (key,value) VALUES ('discovery_enroll_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(new Date().toISOString());

    const msg = `daily sweep: ${summary.enrolled} enrolled, ${summary.failed} failed, ${summary.skipped} skipped`
      + (summary.stoppedBy ? ` (stopped: ${summary.stoppedBy})` : '');
    console.log('discovery ' + msg);
    audit(null, 'edit', 'discovery', 'enrollment ' + msg);
    return summary;
  }

  // Checked hourly; the persisted timestamp is what actually paces it to once a day.
  if (process.env.DISCOVERY_ENROLL !== 'off' && process.env.DEMO_MODE !== '1') {
    setInterval(() => { enrollSweep('auto').catch(e => console.warn('discovery enrollment sweep:', e.message)); }, 60 * 60 * 1000).unref();
    // First check shortly after boot, so a fresh deploy does not wait an hour to notice it is due.
    setTimeout(() => { enrollSweep('auto').catch(() => {}); }, 120000).unref?.();
  }

  app.post('/api/discovery/enroll-sweep', requireNoc, async (req, res) => {
    try { res.json(await enrollSweep('manual')); }
    catch (e) { res.status(502).json({ error: String(e.message || e) }); }
  });

  Object.assign(ctx.jobs, { enrollSweep });

  async function ztFetch(path, token, ms = 15000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      return await fetch('https://api.zerotier.com/api/v1' + path, { headers: { Authorization: 'token ' + token }, signal: ac.signal });
    } finally { clearTimeout(t); }
  }

  // Live list of ZeroTier members, annotated with which device (if any) is linked
  app.get('/api/zerotier/members', requireNoc, async (req, res) => {
    try {
      const nwid = getSetting('zt_network_id'), token = getSetting('zt_api_token');
      if (!nwid || !token) return res.status(400).json({ error: 'Set ZeroTier network ID and API token in Settings first' });
      const r = await ztFetch(`/network/${nwid}/member`, token);
      if (!r.ok) { const t = await r.text().catch(() => ''); return res.status(502).json({ error: `ZeroTier API ${r.status}${t ? ': ' + t.slice(0, 160) : ''}` }); }
      let members = await r.json();
      if (!Array.isArray(members)) members = (members && Array.isArray(members.data)) ? members.data : [];
      const devs = db.prepare("SELECT id, name, zt_node_id, assigned_site_id, assigned_pop_id FROM devices WHERE archived_at IS NULL AND zt_node_id IS NOT NULL AND zt_node_id<>''").all();
      const map = {};
      for (const dv of devs) {
        let where = null;
        if (dv.assigned_site_id) { const s = db.prepare('SELECT name FROM sites WHERE id=?').get(dv.assigned_site_id); if (s) where = s.name; }
        else if (dv.assigned_pop_id) { const p = db.prepare('SELECT name FROM pops WHERE id=?').get(dv.assigned_pop_id); if (p) where = 'POP · ' + p.name; }
        map[dv.zt_node_id] = { id: dv.id, name: dv.name, site: where };
      }
      const now = Date.now();
      const out = members.map(m => {
        const nodeId = m.nodeId || (m.config && m.config.nodeId) || m.id || '';
        const ips = (m.config && Array.isArray(m.config.ipAssignments)) ? m.config.ipAssignments : [];
        const lastSeen = m.lastSeen || m.lastOnline || 0;
        const online = (m.online !== undefined) ? !!m.online : (lastSeen > 0 && (now - lastSeen) < 300000);
        return { nodeId: String(nodeId), name: m.name || '', authorized: !!(m.config && m.config.authorized), ip: ips[0] || null, lastSeen, online, device: map[nodeId] || null };
      });
      out.sort((a, b) => (Number(b.online) - Number(a.online)) || String(a.name || a.nodeId).localeCompare(String(b.name || b.nodeId)));
      res.json({ network: nwid, count: out.length, online: out.filter(m => m.online).length, members: out });
    } catch (e) {
      res.status(502).json({ error: 'ZeroTier members failed: ' + (e.name === 'AbortError' ? 'timed out' : e.message) });
    }
  });

  // Pull member IPs from ZeroTier Central and update matched devices
  app.post('/api/zerotier/sync', requireNoc, async (req, res) => {
    try {
      const nwid = getSetting('zt_network_id'), token = getSetting('zt_api_token');
      if (!nwid || !token) return res.status(400).json({ error: 'Set ZeroTier network ID and API token in Settings first' });
      const r = await ztFetch(`/network/${nwid}/member`, token);
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        const hint = r.status === 401 ? ' (token rejected — check for extra spaces and that it is a Central API token)' : '';
        return res.status(502).json({ error: `ZeroTier API ${r.status}${hint}${t ? ': ' + t.slice(0, 160) : ''}` });
      }
      let members = await r.json();
      if (!Array.isArray(members)) members = (members && Array.isArray(members.data)) ? members.data : [];
      let updated = 0;
      const devs = db.prepare("SELECT id, zt_node_id FROM devices WHERE archived_at IS NULL AND zt_node_id IS NOT NULL AND zt_node_id<>''").all();
      for (const d of devs) {
        const m = members.find(x => (x.nodeId || (x.config && x.config.nodeId) || x.id) === d.zt_node_id);
        const ip = m && m.config && Array.isArray(m.config.ipAssignments) ? m.config.ipAssignments[0] : null;
        if (ip) { db.prepare("UPDATE devices SET mgmt_overlay='ZeroTier', mgmt_address=? WHERE id=?").run(ip, d.id); updated++; }
      }
      audit(req, 'edit', 'zerotier', `sync: ${updated} device(s) from ${members.length} member(s)`);
      res.json({ members: members.length, updated });
    } catch (e) {
      res.status(502).json({ error: 'ZeroTier sync failed: ' + (e.name === 'AbortError' ? 'timed out' : e.message) });
    }
  });

  // Strip credential values from a device row, replace with has_* flags

  // ---- batch config changes (fleet-wide, NOC/Admin) ----
  /** The batch operations an OpenWrt router can take. Everything else is refused by name. */
  async function applyBatchOpOpenWrt(d, op, params) {
    const driver = await driverFor(d, { sshExec });
    if (op === 'set-wifi') {
      const wf = await driver.wifi();
      if (!wf.radios || !wf.radios.length) throw new Error('no WiFi on this device');
      const done = [];
      for (const r of wf.radios) {
        if (!r.section) continue;
        const out = await driver.setWifi({ section: r.section, ssid: params.ssid || null, password: params.password || null });
        if (!out.ok) throw new Error(out.error);
        done.push(r.section);
      }
      if (!done.length) throw new Error('could not match the radios to their configuration sections');
      return 'updated ' + done.length + ' network(s)' + (params.ssid ? ' · ssid=' + params.ssid : '') + (params.password ? ' · password set' : '');
    }
    if (op === 'add-firewall') {
      const out = await driver.addFirewallRule(params);
      if (!out.ok) throw new Error(out.error);
      return params.chain + '/' + params.action + ' rule added';
    }
    if (op === 'reboot') { const out = await driver.reboot(); if (!out.ok) throw new Error(out.error); return 'rebooting'; }
    throw new Error(`${op} is not available on OpenWrt (use the device page for firmware and packages)`);
  }

  async function applyBatchOp(d, op, params) {
    if (platformOf(d) === 'openwrt') return applyBatchOpOpenWrt(d, op, params);
    const H = rosHeaders(d);
    const ros = (m, p, b) => restReq(d.mgmt_address, p, { headers: H, method: m, body: b, timeoutMs: 15000 });
    if (op === 'add-user') {
      const r = await ros('PUT', '/rest/user', { name: params.name, password: params.password, group: params.group || 'full' });
      if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
      return 'added user ' + params.name + ' (' + (params.group || 'full') + ')';
    }
    if (op === 'change-password') {
      const g = await ros('GET', '/rest/user?name=' + encodeURIComponent(params.name));
      let users = []; try { users = JSON.parse(g.body); } catch {}
      const u = (Array.isArray(users) ? users : []).find(x => x.name === params.name);
      if (!u) throw new Error('user "' + params.name + '" not found on device');
      const r = await ros('PATCH', '/rest/user/' + u['.id'], { password: params.password });
      if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
      return 'password changed for ' + params.name;
    }
    if (op === 'remove-user') {
      if (params.name === (d.admin_username || 'admin')) throw new Error('refusing to remove the platform admin user "' + params.name + '"');
      const g = await ros('GET', '/rest/user?name=' + encodeURIComponent(params.name));
      let users = []; try { users = JSON.parse(g.body); } catch {}
      const u = (Array.isArray(users) ? users : []).find(x => x.name === params.name);
      if (!u) return 'user "' + params.name + '" not present (nothing to do)';
      const r = await ros('DELETE', '/rest/user/' + u['.id']);
      if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
      return 'removed user ' + params.name;
    }
    if (op === 'set-wifi') {
      const wf = await readWifi(d);
      if (!wf.system || !wf.radios.length) throw new Error('no WiFi on this device');
      let n = 0;
      for (const radio of wf.radios) { await writeWifi(d, { system: wf.system, id: radio.id, profile: radio.profile, profileId: radio.profileId, ssid: params.ssid, password: params.password }); n++; }
      return 'updated ' + n + ' radio(s)' + (params.ssid ? ' · ssid=' + params.ssid : '') + (params.password ? ' · password set' : '');
    }
    if (op === 'update-packages') {
      if (params.channel) await ros('PATCH', '/rest/system/package/update', { channel: params.channel });
      await ros('POST', '/rest/system/package/update/check-for-updates', {});
      let inst = '', latest = '', status = '';
      const g = await ros('GET', '/rest/system/package/update');
      if (g.status < 400) { try { const o = JSON.parse(g.body); const u = Array.isArray(o) ? o[0] : o; inst = u['installed-version'] || ''; latest = u['latest-version'] || ''; status = u.status || ''; } catch {} }
      if (latest && inst && latest !== inst) {
        try {
          const r = await ros('POST', '/rest/system/package/update/install', {});
          if (r.status >= 400) throw new Error('install HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
        } catch (e) {
          if (['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED'].includes(e.code) || e.message === 'timeout') return 'upgrade ' + inst + ' → ' + latest + ' initiated (device rebooting)';
          throw e;
        }
        return 'upgrading ' + inst + ' → ' + latest + ' (downloading + rebooting)';
      }
      return 'already up to date' + (inst ? ' (' + inst + ')' : '') + (status ? ' · ' + status : '');
    }
    if (op === 'update-firmware') {
      const r = await ros('POST', '/rest/system/routerboard/upgrade', {});
      if (r.status >= 400) throw new Error('routerboard upgrade HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
      let rebooted = false;
      try { const rb = await ros('POST', '/rest/system/reboot', {}); rebooted = rb.status < 400; } catch {}
      return 'RouterBOOT firmware upgrade staged' + (rebooted ? ' · rebooting to apply' : ' · reboot to apply');
    }
    if (op === 'reboot') {
      try { const r = await ros('POST', '/rest/system/reboot', {}); if (r.status >= 400) throw new Error('HTTP ' + r.status); }
      catch (e) { if (!(['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(e.code) || e.message === 'timeout')) throw e; }
      return 'rebooting';
    }
    if (op === 'add-firewall') {
      const body = { chain: params.chain, action: params.action };
      if (params.protocol && params.protocol !== 'any') body.protocol = params.protocol;
      if (params.dst_port) body['dst-port'] = String(params.dst_port);
      if (params.src_address) body['src-address'] = params.src_address;
      if (params.dst_address) body['dst-address'] = params.dst_address;
      if (params.in_interface) body['in-interface'] = params.in_interface;
      body.comment = params.comment || 'netinv batch';
      const r = await ros('PUT', '/rest/ip/firewall/filter', body);
      if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + String(r.body || '').slice(0, 160));
      return body.chain + '/' + body.action + ' rule added';
    }
    throw new Error('unknown op');
  }
  async function runBatch(op, params, deviceIds, actor) {
    const devs = deviceIds.map(id => db.prepare('SELECT * FROM devices WHERE id=?').get(id)).filter(Boolean);
    const results = [];
    let idx = 0;
    const worker = async () => {
      while (idx < devs.length) {
        const d = devs[idx++];
        let status = 'ok', detail = '';
        if (d.management_mode !== 'platform') { status = 'error'; detail = 'provider-managed device (skipped)'; }
        else if (!d.mgmt_address || !d.admin_password) { status = 'error'; detail = 'no management IP / admin password on file'; }
        else { try { detail = await applyBatchOp(d, op, params); } catch (e) { status = 'error'; detail = e.message; } }
        results.push({ device_id: d.id, device_name: d.name, status, detail });
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, devs.length) }, worker)); // limited concurrency
    results.sort((a, b) => String(a.device_name).localeCompare(String(b.device_name)));
    const ok = results.filter(r => r.status === 'ok').length, fail = results.length - ok;
    const summary = ({
      'add-user': 'Add user ' + params.name,
      'change-password': 'Change password ' + params.name,
      'remove-user': 'Remove user ' + params.name,
      'set-wifi': 'Set WiFi' + (params.ssid ? ' "' + params.ssid + '"' : ' password'),
      'add-firewall': 'Add firewall ' + params.chain + '/' + params.action,
      'update-packages': 'Update packages' + (params.channel ? ' (' + params.channel + ')' : ''),
      'update-firmware': 'Update RouterBOOT firmware',
      'reboot': 'Reboot'
    })[op] || op;
    const jid = db.prepare("INSERT INTO batch_jobs (op,summary,actor,total,ok,fail) VALUES (?,?,?,?,?,?)").run(op, summary, actor, results.length, ok, fail).lastInsertRowid;
    const ins = db.prepare("INSERT INTO batch_results (job_id,device_id,device_name,status,detail) VALUES (?,?,?,?,?)");
    for (const r of results) ins.run(jid, r.device_id, r.device_name, r.status, r.detail);
    return { id: jid, op, summary, total: results.length, ok, fail, results };
  }
  app.get('/api/batch/targets', requireNoc, (req, res) => {
    const rows = db.prepare("SELECT id, name, mgmt_address, management_mode, assigned_type, assigned_site_id, assigned_pop_id, ros_version, fw_version, fw_upgrade, last_polled, (admin_password IS NOT NULL AND admin_password<>'') AS has_pw FROM devices WHERE archived_at IS NULL AND management_mode='platform' ORDER BY name").all();
    for (const r of rows) {
      r.eligible = !!(r.mgmt_address && r.has_pw);
      r.fw_needs_update = !!(r.fw_version && r.fw_upgrade && r.fw_version !== r.fw_upgrade);
      r.reason = r.eligible ? '' : (!r.mgmt_address ? 'no mgmt IP' : 'no admin password');
      if (r.assigned_type === 'site' && r.assigned_site_id) r.group = (db.prepare('SELECT name FROM sites WHERE id=?').get(r.assigned_site_id) || {}).name || 'Site';
      else if (r.assigned_type === 'pop' && r.assigned_pop_id) r.group = 'POP · ' + ((db.prepare('SELECT name FROM pops WHERE id=?').get(r.assigned_pop_id) || {}).name || '');
      else r.group = 'Unassigned';
      delete r.has_pw;
    }
    res.json(rows);
  });
  app.get('/api/batch', requireNoc, (req, res) => {
    res.json(db.prepare('SELECT id, op, summary, actor, total, ok, fail, created_at FROM batch_jobs ORDER BY id DESC LIMIT 100').all());
  });
  app.get('/api/batch/:id', requireNoc, (req, res) => {
    const job = db.prepare('SELECT * FROM batch_jobs WHERE id=?').get(req.params.id);
    if (!job) return res.status(404).json({ error: 'not found' });
    job.results = db.prepare('SELECT device_id, device_name, status, detail FROM batch_results WHERE job_id=? ORDER BY status, device_name').all(job.id);
    res.json(job);
  });
  app.post('/api/batch', requireNoc, async (req, res) => {
    const b = req.body || {};
    const OPS = ['add-user', 'change-password', 'remove-user', 'set-wifi', 'add-firewall', 'update-packages', 'update-firmware', 'reboot'];
    if (!OPS.includes(b.op)) return res.status(400).json({ error: 'unknown operation' });
    const ids = (b.device_ids || []).map(Number).filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Select at least one device' });
    const p = b.params || {};
    let err = '';
    if (b.op === 'add-user' || b.op === 'change-password') { if (!p.name || !p.password) err = 'Username and password are required'; }
    else if (b.op === 'remove-user') { if (!p.name) err = 'Username is required'; }
    else if (b.op === 'set-wifi') { if (!p.ssid && !p.password) err = 'Enter a new SSID and/or password'; }
    else if (b.op === 'add-firewall') { if (!p.chain || !p.action) err = 'Chain and action are required'; }
    // update-packages / update-firmware need no params
    if (err) return res.status(400).json({ error: err });
    try {
      const out = await runBatch(b.op, p, ids, (req.user && req.user.email) || '');
      const tag = p.name || p.ssid || (p.chain + '/' + p.action) || '';
      audit(req, 'config_push', 'batch#' + out.id, `${b.op} ${tag} — ${out.ok}/${out.total} ok`); // never log secrets
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/devices/:id', (req, res) => {
    const d = db.prepare('SELECT d.*, m.manufacturer, m.model, m.device_type, m.has_wifi, m.has_cellular FROM devices d LEFT JOIN device_models m ON m.id=d.model_id WHERE d.id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    // resolve assignment label
    if (d.assigned_type === 'site' && d.assigned_site_id) d.assigned_label = (db.prepare('SELECT name FROM sites WHERE id=?').get(d.assigned_site_id)||{}).name;
    if (d.assigned_type === 'pop' && d.assigned_pop_id) d.assigned_label = 'POP · ' + ((db.prepare('SELECT name FROM pops WHERE id=?').get(d.assigned_pop_id)||{}).name||'');
    res.json(publicDevice(d));
  });

  // reveal credentials (role-gated, audited)
  app.post('/api/devices/:id/reveal', (req, res) => {
    const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    const out = {};
    const fields = isPriv(req) ? ALL_CREDS : TECH_CREDS;
    for (const f of fields) if (d[f]) out[f] = d[f];
    audit(req, 'credential_read', 'device#' + d.id, fields.join(','));
    res.json({ role: role(req), privileged: isPriv(req), credentials: out });
  });

  app.post('/api/devices', (req, res) => {
    const b = req.body || {};
    if (!isPriv(req)) for (const c of ['factory_password','admin_password','tech_password','factory_wifi_password','acct_pin','acct_portal_username','acct_portal_password','acct_passphrase']) delete b[c];
    if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'A device needs a name' });
    const ALLOWED = ['name','model_id','serial','mac','status','online','assigned_type','assigned_site_id','assigned_pop_id','management_mode','platform','mgmt_transport','mgmt_overlay','mgmt_address','controller_id','ownership','owner_org','carrier_id','account_number','owner_account','owner_sub_account','account_status','hfc_mac','purchased_from','associated_connection_id','cell_carrier','cell_phone','cell_imei','cell_sim','cell_sku','factory_password','admin_password','tech_username','tech_password','factory_wifi_ssid','factory_wifi_password','acct_pin','acct_portal_username','acct_portal_password','acct_passphrase','zt_node_id','admin_username'];
    // Only name the columns the caller actually supplied. Listing them all and binding null for
    // the rest overrides the schema defaults — which made `status`, `management_mode` and their
    // NOT NULL constraints fail, so any create that omitted them came back as a 500.
    const cols = ALLOWED.filter(c => b[c] !== undefined && b[c] !== null);
    const vals = cols.map(c => b[c]);
    const info = db.prepare(`INSERT INTO devices (${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})`).run(...vals);
    audit(req, 'create', 'device#' + info.lastInsertRowid, b.name);
    res.json({ id: info.lastInsertRowid });
  });

  app.put('/api/devices/:id', (req, res) => {
    const b = req.body || {};
    const existing = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'not found' });
    const cols = ['name','model_id','serial','mac','status','online','assigned_type','assigned_site_id','assigned_pop_id','management_mode','platform','mgmt_transport','mgmt_overlay','mgmt_address','controller_id','ownership','owner_org','carrier_id','account_number','owner_account','owner_sub_account','owner_subaccount_id','account_status','hfc_mac','purchased_from','associated_connection_id','cell_carrier','cell_phone','cell_imei','cell_sim','cell_sku','factory_wifi_ssid','tech_username','zt_node_id','admin_username'];
    // credentials only overwritten if provided (non-empty)
    const credCols = ['factory_password','admin_password','tech_password','factory_wifi_password','acct_pin','acct_portal_username','acct_portal_password','acct_passphrase'];
    const sets = [], vals = [];
    for (const c of cols) { sets.push(`${c}=?`); vals.push(b[c] === undefined ? existing[c] : b[c]); }
    // Reading these is gated to NOC/admin; writing has to be too. Otherwise support can replace a
    // router's admin password with a value they choose, locking out the people who can read it.
    if (isPriv(req)) for (const c of credCols) { if (b[c]) { sets.push(`${c}=?`); vals.push(b[c]); } }
    vals.push(req.params.id);
    db.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    // finishing setup (assigning to a site/POP) clears the pending-enrollment flag
    if (b.assigned_site_id || b.assigned_pop_id) db.prepare('UPDATE devices SET enroll_pending=0 WHERE id=?').run(req.params.id);
    audit(req, 'edit', 'device#' + req.params.id, b.name || existing.name);
    res.json({ ok: true });
  });

  /**
   * Retiring a device, not erasing it.
   *
   * A router that left service still carries its serial, its MAC, which customer it sat with and
   * what its configuration backups looked like. That is the answer to "have we seen this hardware
   * before?" when it turns up in a box two years later, and to "what was deployed at this address
   * in March?" when somebody disputes an outage. Deleting the row threw all of it away to save
   * nothing.
   */
  app.delete('/api/devices/:id', requireNoc, (req, res) => {
    const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    if (d.archived_at) return res.status(409).json({ error: 'Already archived' });
    const reason = String((req.body || {}).reason || '').trim() || null;
    db.prepare(`UPDATE devices SET archived_at=datetime('now'), archived_by=?, archived_reason=?,
      assigned_type=NULL, assigned_site_id=NULL, assigned_pop_id=NULL, associated_connection_id=NULL
      WHERE id=?`).run((req.user && req.user.email) || null, reason, d.id);
    audit(req, 'archive', 'device#' + d.id, `${d.name || ''}${reason ? ' — ' + reason : ''}`);
    res.json({ ok: true, archived: true });
  });

  app.post('/api/devices/:id/restore', requireNoc, (req, res) => {
    const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    db.prepare('UPDATE devices SET archived_at=NULL, archived_by=NULL, archived_reason=NULL WHERE id=?').run(d.id);
    // It may have been pulled while carrying a customer's suspension rules, which were never cleared
    // because a deactivated device is not contacted. Clear them now, in the background.
    if (ctx.suspension && ctx.suspension.deviceReactivated) ctx.suspension.deviceReactivated(d.id).catch(() => {});
    audit(req, 'edit', 'device#' + d.id, 'restored from archive');
    res.json({ ok: true, archived: false });
  });



  // ---- telemetry: per-port traffic + device latency ----
  const RANGE_SEC = { '1h': 3600, '24h': 86400, '7d': 604800, '60d': 5184000 };
  function sinceIso(range) { return new Date(Date.now() - (RANGE_SEC[range] || 3600) * 1000).toISOString(); }

  app.get('/api/devices/:id/traffic', (req, res) => {
    const iface = req.query.iface, range = req.query.range || '1h';
    if (!iface) return res.status(400).json({ error: 'iface required' });
    const rows = db.prepare('SELECT ts, rx_bps, tx_bps FROM iface_traffic WHERE device_id=? AND iface=? AND ts>=? ORDER BY ts').all(req.params.id, iface, sinceIso(range));
    res.json(rows);
  });
  app.get('/api/devices/:id/latency', (req, res) => {
    const range = req.query.range || '1h';
    const rows = db.prepare('SELECT ts, ms FROM dev_latency WHERE device_id=? AND ts>=? ORDER BY ts').all(req.params.id, sinceIso(range));
    res.json(rows);
  });
  // Aggregated traffic across interfaces tagged WAN1/WAN2
  /**
   * Why the graphs look the way they do.
   *
   * Deliberately its own endpoint rather than folded into the device read: it is diagnostic, it is
   * only interesting while something is wrong, and it should not add work to every page load.
   */
  app.get('/api/devices/:id/sampler', requireNoc, (req, res) => {
    const d = db.prepare('SELECT id, iface_roles_json, platform, mgmt_transport FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    let roles = {}; try { roles = JSON.parse(d.iface_roles_json || '{}'); } catch {}
    const wan = Object.keys(roles).filter(k => roles[k] === 'WAN1' || roles[k] === 'WAN2');
    const st = _sampleStatus.get(Number(req.params.id)) || null;
    const counted = db.prepare('SELECT COUNT(*) n FROM iface_traffic WHERE device_id=?').get(req.params.id).n;
    const lat = db.prepare('SELECT COUNT(*) n FROM dev_latency WHERE device_id=?').get(req.params.id).n;
    res.json({
      enabled: process.env.SAMPLER !== 'off',
      last: st,
      wan_tagged: wan,
      traffic_rows: counted,
      latency_rows: lat,
      platform: d.platform || 'routeros',
      transport: d.mgmt_transport || 'auto',
      // The first tick after a restart can only establish a baseline — traffic is a rate, so a
      // reading needs two. Saying so stops "wait, is it broken?" two minutes after every deploy.
      note: counted === 0 && st && st.ok
        ? 'Sampled successfully but no traffic rows yet: the first tick only records a baseline, since bits-per-second needs two readings. Give it another minute.'
        : null
    });
  });

  app.get('/api/devices/:id/wan-traffic', (req, res) => {
    const range = req.query.range || '1h';
    const d = db.prepare('SELECT iface_roles_json FROM devices WHERE id=?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'not found' });
    let roles = {}; try { roles = JSON.parse(d.iface_roles_json || '{}'); } catch {}
    const wan = Object.keys(roles).filter(k => roles[k] === 'WAN1' || roles[k] === 'WAN2');
    if (!wan.length) return res.json([]);
    const ph = wan.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ts, SUM(rx_bps) AS rx_bps, SUM(tx_bps) AS tx_bps FROM iface_traffic WHERE device_id=? AND iface IN (${ph}) AND ts>=? GROUP BY ts ORDER BY ts`).all(req.params.id, ...wan, sinceIso(range));
    res.json(rows);
  });

  // RTT string -> ms (RouterOS ping 'time' like "12ms", "1ms200us")
  function parseRtt(s) {
    if (s == null) return null;
    if (typeof s === 'number') return s;
    const str = String(s); let ms = 0, matched = false;
    const m = str.match(/(\d+(?:\.\d+)?)ms/); if (m) { ms += parseFloat(m[1]); matched = true; }
    const u = str.match(/(\d+(?:\.\d+)?)us/); if (u) { ms += parseFloat(u[1]) / 1000; matched = true; }
    const sec = str.match(/(\d+(?:\.\d+)?)s(?![a-z])/); if (sec) { ms += parseFloat(sec[1]) * 1000; matched = true; }
    return matched ? Math.round(ms * 100) / 100 : null;
  }

  const _lastCtr = new Map(); // device:iface -> {rx,tx,t}
  /**
   * Turn raw byte counters into a bits-per-second sample.
   *
   * Shared by every platform, because the arithmetic is the same everywhere and only the source of
   * the counters differs. The counters themselves are cumulative, so a sample needs the previous
   * reading; a counter that went BACKWARDS means the device rebooted or the counter wrapped, and
   * that interval is dropped rather than recorded as a huge negative-turned-positive spike.
   */
  function recordCounters(d, counters, now, ts) {
    const ins = db.prepare('INSERT INTO iface_traffic (device_id,iface,ts,rx_bps,tx_bps) VALUES (?,?,?,?,?)');
    for (const c of counters) {
      const rx = Number(c.rxBytes), tx = Number(c.txBytes);
      if (!c.name || !isFinite(rx) || !isFinite(tx)) continue;
      const key = d.id + ':' + c.name, prev = _lastCtr.get(key);
      _lastCtr.set(key, { rx, tx, t: now });
      if (!prev) continue;
      const dt = (now - prev.t) / 1000;
      if (dt > 0 && rx >= prev.rx && tx >= prev.tx) {
        ins.run(d.id, c.name, ts, Math.round((rx - prev.rx) * 8 / dt), Math.round((tx - prev.tx) * 8 / dt));
      }
    }
  }

  /** RouterOS counters, unchanged — the field names are RouterOS's own. */
  async function rosCounters(d) {
    const H = rosHeaders(d);
    const r = await restReq(d.mgmt_address, '/rest/interface', { headers: H, timeoutMs: 7000 });
    if (r.status >= 400) return [];
    let arr; try { arr = JSON.parse(r.body); } catch { return []; }
    return (Array.isArray(arr) ? arr : []).map(i => ({
      name: i.name, rxBytes: Number(i['rx-byte'] ?? i['rx-bytes']), txBytes: Number(i['tx-byte'] ?? i['tx-bytes'])
    }));
  }

  async function rosLatency(d) {
    const H = rosHeaders(d);
    const rp = await restReq(d.mgmt_address, '/rest/ping', { headers: H, method: 'POST', body: { address: '8.8.8.8', count: '3' }, timeoutMs: 7000 });
    // An error here means we could not RUN the ping (permissions, REST off) — not that the internet
    // is down. Throwing keeps the health check from reporting a WAN outage that is really a login
    // problem; null below means the ping ran and nothing came back.
    if (rp.status >= 400) throw new Error('ping not permitted (' + rp.status + ')');
    const p = JSON.parse(rp.body);
    const times = (Array.isArray(p) ? p : []).map(x => parseRtt(x.time)).filter(v => v != null);
    if (!times.length) return null;
    return Math.round(times.reduce((a, b) => a + b, 0) / times.length * 100) / 100;
  }

  /**
   * Sample one device's traffic and WAN latency.
   *
   * This used to be RouterOS REST outright, which is why an OpenWrt device polled perfectly and
   * still had two empty graphs: the sampler asked it for /rest/interface every minute and got the
   * vendor's HTML back. It now dispatches the same way polling does.
   */
  async function sampleDevice(d) {
    const key = platformOf(d);
    if (key === 'unknown') return;                 // nothing to ask, and asking wastes a minute
    const now = Date.now(), ts = new Date(now).toISOString();

    let counters = [], ms = null, pinged = false;
    if (key === 'routeros') {
      counters = await rosCounters(d);
      try { ms = await rosLatency(d); pinged = true; } catch {}
    } else {
      const driver = await driverFor(d, { sshExec });
      if (driver.counters) counters = await driver.counters();
      // Latency is best-effort and must not cost the traffic sample: on a device where ping is
      // missing or blocked, the byte counters are still worth having.
      if (driver.latency) { try { ms = await driver.latency(); pinged = true; } catch {} }
    }

    recordCounters(d, counters, now, ts);
    if (ms != null) db.prepare('INSERT INTO dev_latency (device_id,ts,ms) VALUES (?,?,?)').run(d.id, ts, ms);
    // Health checks (domains/health.js). Reaching this line means the device answered. The WAN
    // checks are only reported when the ping actually ran: "could not ask" is not "internet down".
    if (ctx.health) {
      try {
        ctx.health.observe(d, 'reachable', 1, now);
        if (pinged) {
          ctx.health.observe(d, 'wan_ping', ms != null ? 1 : 0, now);
          if (ms != null) ctx.health.observe(d, 'latency', ms, now);
        }
      } catch (e) { console.warn('health observe:', e.message); }
    }
    return counters.length;
  }

  /**
   * The last sampler result per device, in memory.
   *
   * Exists because the sampler used to swallow every error, so "the graphs are empty" had no
   * follow-up question — the device page could not tell a device that had never been sampled from
   * one failing every minute, and neither could anyone reading it.
   */
  const _sampleStatus = new Map();
  let _sampling = false, _tickN = 0;
  const blocklistSig = () => activeBlockIps().join(',');
  async function sampleTick() {
    if (_sampling) return; _sampling = true; _tickN++;
    try {
      const devs = db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND management_mode='platform' AND COALESCE(platform,'routeros')<>'unknown' AND mgmt_address IS NOT NULL AND mgmt_address<>'' AND admin_password IS NOT NULL AND admin_password<>''").all();
      // every minute: sample traffic/latency + harvest failed-login IPs
      //
      // Threat harvesting is gated on the capability rather than attempted and caught. Attempting
      // it against an OpenWrt device costs an 8-second timeout, every minute, for every such device
      // — a cost that grows with the fleet and buys nothing, since the log formats differ and a
      // regex that half-works would feed wrong addresses into a blocklist pushed to every router.
      for (const d of devs) {
        try {
          const n = await sampleDevice(d);
          _sampleStatus.set(d.id, { ok: true, at: new Date().toISOString(), ifaces: n, error: null });
          // Every five minutes: CPU/memory/storage and who is on the Wi-Fi (domains/monitoring.js).
          if (ctx.monitoring && _tickN % 5 === 0) await ctx.monitoring.everyFiveMinutes(d);
        } catch (e) {
          // Recorded rather than discarded. `catch {}` meant a device could fail every minute for
          // an hour with two empty graphs as the only symptom and nothing, anywhere, saying why —
          // which is exactly what happened when the sampler was still speaking RouterOS to an
          // OpenWrt box. Kept in memory: it is a live diagnostic, not history.
          _sampleStatus.set(d.id, { ok: false, at: new Date().toISOString(), ifaces: 0, error: String(e && e.message || e).slice(0, 300) });
          if (ctx.health) { try { ctx.health.observe(d, 'reachable', 0); } catch {} }
        }
        try {
          if (can(d, 'logRead') && ['routeros', 'openwrt'].includes(platformOf(d))) await harvestThreats(d);
        } catch {}
      }
      // Hourly: configuration drift against templates, and monitoring retention.
      if (ctx.monitoring && _tickN % 60 === 30) { try { await ctx.monitoring.hourly(); } catch (e) { console.warn('monitoring hourly:', e.message); } }
      // Tell people about anything that changed this pass — one digest each, not one per device.
      if (ctx.health) { try { await ctx.health.flush(); } catch (e) { console.warn('alert notify:', e.message); } }
      const cutoff = new Date(Date.now() - 5184000 * 1000).toISOString();
      db.prepare('DELETE FROM iface_traffic WHERE ts<?').run(cutoff);
      db.prepare('DELETE FROM dev_latency WHERE ts<?').run(cutoff);
      // expired auth rows accumulate forever otherwise
      try {
        db.prepare("DELETE FROM portal_sessions WHERE expires_at<datetime('now')").run();
        db.prepare("DELETE FROM portal_login_tokens WHERE expires_at<datetime('now')").run();
        db.prepare("DELETE FROM sessions WHERE expires_at<datetime('now')").run();
      } catch {}
      // weekly router config backups (kept 6 months) — guarded by a persisted timestamp
      if (process.env.BACKUPS !== 'off') {
        const last = (db.prepare("SELECT value FROM settings WHERE key='last_backup_run'").get() || {}).value;
        if (!last || (Date.now() - Date.parse(last)) > 7 * 24 * 3600 * 1000) {
          try { await runWeeklyBackups('auto'); } catch {}
          db.prepare("INSERT INTO settings (key,value) VALUES ('last_backup_run',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
        }
      }
      // recurring invoices: generate (and optionally email) any that have come due — once/hour is plenty
      if (process.env.BILLING !== 'off' && _tickN % 60 === 1) {
        try { ctx.jobs.runRecurringBilling(); } catch (e) { console.warn('recurring billing failed:', e.message); }
        // …and the bills we OWE on a schedule (colo, power, software). Idempotent per period.
        if (ctx.jobs.runRecurringExpenses) { try { ctx.jobs.runRecurringExpenses(); } catch (e) { console.warn('recurring expenses failed:', e.message); } }
      }
      // inbound email: poll the support mailbox for customer replies (self-guards on config)
      if (process.env.IMAP !== 'off') { try { await ctx.jobs.pollImap(); } catch (e) { console.warn('imap poll:', e.message); } }
      if (process.env.GMAIL !== 'off' && ctx.jobs.pollGmail) { try { await ctx.jobs.pollGmail(); } catch (e) { console.warn('gmail poll:', e.message); } }
      // end-of-day auto check-out of any visitors still on site (once per day, at/after the configured time)
      const acAt = getSetting('auto_checkout_at');
      if (acAt && /^\d{1,2}:\d{2}$/.test(acAt)) {
        const now = new Date();
        const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
        const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
        const cutoff = acAt.length === 4 ? '0' + acAt : acAt;
        if (hhmm >= cutoff && getSetting('last_auto_checkout') !== today) {
          const open = db.prepare('SELECT COUNT(*) AS n FROM visits WHERE check_out_at IS NULL').get().n;
          if (open > 0) {
            db.prepare("UPDATE visits SET check_out_at=datetime('now'), check_out_by='auto (end of day)' WHERE check_out_at IS NULL").run();
            db.prepare("INSERT INTO audit_log (actor,role,action,target,details) VALUES ('system','system','checkout','visits',?)").run('auto end-of-day: ' + open + ' visitor(s)');
          }
          setSetting('last_auto_checkout', today);
        }
      }
    } finally { _sampling = false; }
  }
  // Independent of the fleet sampler. Never send stale queued credentials to a retired device.
  if (process.env.AUTO_PUSH !== 'off' && process.env.SAMPLER !== 'off' && process.env.DEMO_MODE !== '1') {
    const where = "archived_at IS NULL AND management_mode='platform' AND platform IN ('routeros','openwrt') AND COALESCE(mgmt_address,'')<>'' AND COALESCE(admin_password,'')<>''";
    const ids=db.prepare('SELECT id FROM devices WHERE '+where+' ORDER BY id');
    const one=db.prepare('SELECT * FROM devices WHERE id=? AND '+where);
    const tick=blocklistWorker({eligible:()=>ids.all().map(r=>r.id),lookup:id=>one.get(id),
      sync:d=>pushBlocklistToDevice(d,{limit:1024}),warn:id=>console.warn('Blocklist sync failed for device #'+id+'; will retry')});
    setInterval(()=>tick().catch(()=>console.warn('Blocklist worker failed')),15000);
  }
  // Never in the demo: it has no real routers, and domains/demo.js simulates the samples instead.
  if (process.env.SAMPLER !== 'off' && process.env.DEMO_MODE !== '1') {
    setInterval(() => { sampleTick().catch(() => {}); }, 60000);
    console.log('Sampler enabled every 60s: traffic, latency, threat harvest + blocklist auto-push + weekly router backups (SAMPLER=off / AUTO_PUSH=off / BACKUPS=off to disable)');
  }

  // ---- threat blocklist ----
  app.get('/api/blocklist', requireNoc, (req, res) => {
    const held = heldByAllow();
    const heldBy = new Map(held.map(h => [h.ip, h.by]));
    res.json({
      min_hits: blocklistMinHits(),
      list: db.prepare('SELECT * FROM blocklist ORDER BY active DESC, hits DESC, datetime(last_seen) DESC').all()
        .map(r => heldBy.has(r.ip) ? { ...r, held_by: heldBy.get(r.ip) } : r),
      allow: db.prepare('SELECT * FROM blocklist_allow ORDER BY ip').all(),
      held_count: held.length
    });
  });

  // ---- allowlist: our own addresses that must never be pushed as a block ----
  app.post('/api/blocklist/allow', requireNoc, (req, res) => {
    const b = req.body || {};
    const ip = String(b.ip || '').trim();
    if (!parseCidr(ip)) return res.status(400).json({ error: 'Enter a valid IPv4 address or CIDR range' });
    db.prepare('INSERT INTO blocklist_allow (ip,note) VALUES (?,?) ON CONFLICT(ip) DO UPDATE SET note=excluded.note').run(ip, N(b.note, ''));
    audit(req, 'create', 'blocklist_allow', ip);
    res.json({ ok: true });
  });
  app.delete('/api/blocklist/allow/:id', requireNoc, (req, res) => {
    const row = db.prepare('SELECT ip FROM blocklist_allow WHERE id=?').get(req.params.id);
    db.prepare('DELETE FROM blocklist_allow WHERE id=?').run(req.params.id);
    audit(req, 'delete', 'blocklist_allow', row ? row.ip : '#' + req.params.id);
    res.json({ ok: true });
  });
  app.put('/api/blocklist/settings', requireNoc, (req, res) => {
    const n = parseInt((req.body || {}).min_hits, 10);
    if (!Number.isFinite(n) || n < 1) return res.status(400).json({ error: 'min_hits must be a whole number ≥ 1' });
    db.prepare("INSERT INTO settings (key,value) VALUES ('blocklist_min_hits',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(n));
    audit(req, 'edit', 'blocklist', 'min_hits=' + n);
    res.json({ ok: true, min_hits: n });
  });
  app.post('/api/blocklist', requireNoc, (req, res) => {
    const b = req.body || {};
    if (!b.ip) return res.status(400).json({ error: 'IP required' });
    db.prepare("INSERT INTO blocklist (ip,reason,hits,source,active) VALUES (?,?,?,?,1) ON CONFLICT(ip) DO UPDATE SET active=1, reason=excluded.reason").run(String(b.ip).trim(), N(b.reason, 'manual'), 1, 'manual');
    audit(req, 'create', 'blocklist', b.ip);
    res.json({ ok: true });
  });
  app.put('/api/blocklist/:id', requireNoc, (req, res) => {
    const b = req.body || {};
    db.prepare('UPDATE blocklist SET active=? WHERE id=?').run(b.active ? 1 : 0, req.params.id);
    audit(req, 'edit', 'blocklist#' + req.params.id, b.active ? 'active' : 'inactive');
    res.json({ ok: true });
  });
  app.delete('/api/blocklist/:id', requireNoc, (req, res) => {
    db.prepare('DELETE FROM blocklist WHERE id=?').run(req.params.id);
    audit(req, 'delete', 'blocklist#' + req.params.id);
    res.json({ ok: true });
  });
  app.post('/api/blocklist/scan', requireNoc, async (req, res) => {
    const devs = db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND management_mode='platform' AND mgmt_address IS NOT NULL AND mgmt_address<>'' AND admin_password IS NOT NULL AND admin_password<>''").all();
    let scanned = 0, found = 0;
    for (const d of devs) { try { found += await harvestThreats(d); scanned++; } catch {} }
    audit(req, 'edit', 'blocklist', `scanned ${scanned} device(s)`);
    res.json({ scanned, found, total: db.prepare('SELECT COUNT(*) AS n FROM blocklist').get().n });
  });
  app.post('/api/blocklist/push', requireNoc, async (req, res) => {
    const b = req.body || {};
    const devs = b.device_id
      ? db.prepare('SELECT * FROM devices WHERE id=?').all(b.device_id)
      : db.prepare("SELECT * FROM devices WHERE archived_at IS NULL AND management_mode='platform' AND mgmt_address IS NOT NULL AND mgmt_address<>'' AND admin_password IS NOT NULL AND admin_password<>''").all();
    const results = [];
    for (const d of devs) { try { const r = await pushBlocklistToDevice(d); results.push({ device: d.name, ...r }); } catch (e) { results.push({ device: d.name, error: e.code || e.message }); } }
    audit(req, 'config_push', 'blocklist', `pushed to ${results.length} device(s)`);
    res.json({ results });
  });


  // shared with the sampler + pollDeviceCore
  Object.assign(ctx.jobs, { runWeeklyBackups, pruneOldBackups, sampleDevice, blocklistSig });
  ctx.readWifi = readWifi;
  ctx.readWifiClients = readWifiClients;
}
