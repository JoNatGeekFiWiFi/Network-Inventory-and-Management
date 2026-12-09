// One-command onboarding: a router told to run one line joins the inventory, gets a WireGuard
// overlay, and is provisioned — with an email either way.
//
// The point of this file is the SHAPE of the operation, not the shell one-liner on the router.
// A technician will run this on a unit at a customer's site, so the thing that must never happen
// is "the platform reported success and the router is not reachable". Every step therefore either
// proves itself or the whole run is reported as failed. A partial success that looks like success
// is worse than a clean failure, because nobody goes back to check.
//
// Deliberately NOT here: the server pushing firmware. system.sysupgrade exists on these units and is
// unwired on purpose (lib/drivers/index.js explains why: a firmware push that fails at a
// customer's house is not recoverable remotely). Firmware push is out of band. The enroll script
// a person runs from a root SSH session may flash a stock unit itself, because that person is
// standing there. A unit that already has our bootstrap is never re-flashed by that script.
import { wgKeypair } from '../wg.js';
import express from 'express';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { nextFreeAddress, hubAddress, contains } from '../lib/ipam.js';
import { createHub } from '../lib/wghub.js';

/** What the enroll script read off the unit. Anything that does not match is dropped, not stored. */
function identityFrom(b) {
  const clip = (v, n) => {
    const s = String(v == null ? '' : v).replace(/[\r\n\0]/g, '').trim();
    return s.length > n ? '' : s;
  };
  const imei = clip(b.imei, 15);
  const iccid = clip(b.iccid, 22);
  const phone = clip(b.phone, 16);
  const imsi = clip(b.imsi, 15);
  const carrier = clip(b.carrier, 40);
  const modem = clip(b.modem, 40);
  const fw = clip(b.fw, 40);
  return {
    cell_imei: /^\d{15}$/.test(imei) ? imei : '',
    cell_sim: /^\d{18,22}$/.test(iccid) ? iccid : '',
    cell_phone: /^\+?\d{10,15}$/.test(phone) ? phone : '',
    cell_imsi: /^\d{14,15}$/.test(imsi) ? imsi : '',
    cell_carrier: carrier && !/[^A-Za-z0-9 .&+-]/.test(carrier) ? carrier : '',
    modem_model: modem && /^[A-Za-z0-9][A-Za-z0-9._+-]{1,39}$/.test(modem) ? modem : '',
    fw_version: fw && /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,39}$/.test(fw) ? fw : ''
  };
}

/**
 * Everything that should exist as a peer on the hub.
 *
 * This duplicates the list in domains/wireguard.js on purpose: ctx.wgDesiredPeers is not part of
 * the ctx contract, and importing a domain from a domain would let one file's registration order
 * change another's behaviour. If the two lists ever disagree, the hub sync reports the diff and
 * this one is corrected — which is a better failure than a silent divergence at runtime.
 */
function desiredPeers(db) {
  const devices = db.prepare(`SELECT id, name, wg_public_key, mgmt_address FROM devices
      WHERE mgmt_overlay='WireGuard' AND wg_public_key IS NOT NULL AND wg_public_key <> ''
        AND mgmt_address IS NOT NULL AND mgmt_address <> ''`).all()
    .map(d => ({ name: d.name, publicKey: d.wg_public_key, allowedIps: `${d.mgmt_address}/32`, keepalive: 25 }));
  let peers = [];
  try {
    peers = db.prepare(`SELECT name, public_key, allowed_ips FROM wg_peers
        WHERE public_key IS NOT NULL AND public_key <> ''`).all()
      .map(p => ({ name: p.name, publicKey: p.public_key, allowedIps: p.allowed_ips || '', keepalive: 25 }));
  } catch { /* table absent on an old schema: devices alone are still a valid set */ }
  return [...devices, ...peers].filter(p => p.allowedIps);
}

function takenAddresses(db, { exceptDeviceId = null } = {}) {
  const out = [];
  for (const r of db.prepare(`SELECT mgmt_address FROM devices
      WHERE mgmt_address IS NOT NULL AND mgmt_address <> '' AND id IS NOT ?`).all(exceptDeviceId)) {
    out.push(String(r.mgmt_address).split('/')[0]);
  }
  try {
    for (const r of db.prepare("SELECT allowed_ips FROM wg_peers WHERE allowed_ips IS NOT NULL AND allowed_ips <> ''").all()) {
      for (const part of String(r.allowed_ips).split(',')) {
        const a = part.trim().split('/')[0];
        if (a) out.push(a);
      }
    }
  } catch { /* see above */ }
  return out;
}

export default function registerOnboard(app, ctx) {
  const { db, audit, getSetting, requireNoc, mailSafe } = ctx;

  /**
   * Send the result notice.
   *
   * Uses ctx.sendMailBest when it exists (Gmail service account, with SMTP as fallback) rather
   * than ctx.mailSafe (SMTP only). On this deployment SMTP is not configured, so mailSafe silently
   * returns false and an operator gets NO notification at all — measured: the first live run of
   * this endpoint reported emailed_to:"". A notification path that quietly does nothing is worse
   * than none, because nobody knows to look.
   *
   * sendMailBest is attached by domains/mail.js, which is registered AFTER this one, so it is read
   * at call time rather than captured here.
   */
  async function sendNotice({ to, subject, text }) {
    const viaBest = ctx.sendMailBest;
    if (typeof viaBest === 'function') {
      const r = await viaBest({ to, subject, text, purpose: 'internal' }).catch(e => ({ ok: false, error: e.message }));
      return { to, subject, ok: !!(r && r.ok), via: r && r.via, error: r && r.error };
    }
    mailSafe({ to, subject, text });
    return { to, subject, ok: true, via: 'smtp' };
  }

  const nowIso = () => new Date().toISOString();

  /**
   * Token auth for the router side, mirroring provAuth in domains/network.js.
   *
   * A unit at a customer's site has the provision token baked into its ROM bootstrap; it does not
   * have a staff session and it should never be given one. Duplicating the check here (rather than
   * importing it) keeps the two domains independent; both read the same setting and node table, so
   * they cannot drift in what they accept.
   */
  function provAuth(req) {
    const t = req.query.token || (req.body && req.body.token);
    if (!t) return null;
    const global = getSetting('provision_token');
    if (global && t === global) return { kind: 'global' };
    try {
      const node = db.prepare('SELECT * FROM prov_nodes WHERE token=?').get(t);
      if (node) return { kind: 'node', node };
    } catch { /* table absent: global token only */ }
    return null;
  }

  /** Who gets told. Pooled rather than one email per unit: a bench of twenty is not twenty emails. */
  function notifyAddress() {
    return getSetting('onboard_notify_email') || getSetting('mail_from') || '';
  }

  let notice = { to: '', subject: '', ok: false };

  async function sendResult({ ok, device, serial, steps, address, detail }) {
    const to = notifyAddress();
    const subject = ok
      ? `[netinv] Provisioned: ${device ? device.name : serial}`
      : `[netinv] FAILED to provision: ${device ? device.name : serial}`;
    const lines = [
      ok
        ? `Provisioning finished for ${device ? device.name : serial}.`
        : `Provisioning FAILED for ${device ? device.name : serial}. This unit needs attention.`,
      '',
      `serial:   ${serial}`,
      device ? `device:   ${device.name} (#${device.id})` : null,
      address ? `overlay:  ${address}` : null,
      detail ? `detail:   ${detail}` : null,
      '',
      'Steps:',
      ...steps.map(s => `  [${s.ok ? 'ok' : 'FAIL'}] ${s.step}${s.detail ? ' — ' + s.detail : ''}`),
      '',
      'Reported at ' + nowIso()
    ].filter(Boolean);
    if (to) notice = await sendNotice({ to, subject, text: lines.join('\n') });
    return notice;
  }

  /**
   * POST /api/onboard  { serial, model?, mac?, name? }   — staff, session-authenticated
   * POST /provision/onboard?token=...                     — the router itself, token-authenticated
   *
   * One implementation, two doors. The router-side door is what makes the one-liner possible: a
   * technician runs a single command on the unit and the platform does the rest. Same steps, same
   * email, same proof.
   *
   * Idempotent by serial: running it twice on the same unit must not create a second device or
   * burn a second overlay address. A technician re-running the command because the first attempt
   * timed out is the normal case, not the exception.
   */
  const onboardHandler = async (req, res, { viaRouter = false } = {}) => {
    const b = req.body || {};
    const serial = String(b.serial || req.query.serial || '').trim();
    if (!serial) return res.status(400).json({ error: 'serial required' });

    const steps = [];
    const step = (name, ok, detail) => { steps.push({ step: name, ok: !!ok, detail: detail || '' }); return ok; };
    // Audit actor: a router action must not look like a person in the log.
    const actor = viaRouter ? { user: { email: 'router:' + serial } } : req;

    // ---- 1. inventory ---------------------------------------------------------------------
    let d = db.prepare('SELECT * FROM devices WHERE serial=? COLLATE NOCASE').get(serial);
    let created = false;
    // The router one-liner sends platform=openwrt. Anything else is ignored rather than stored:
    // an unset platform is treated as RouterOS later, and a wrong value would hand an OpenWrt
    // unit a RouterOS script.
    const askedPlatform = String(b.platform || '').trim().toLowerCase();
    const platform = ['openwrt', 'routeros'].includes(askedPlatform) ? askedPlatform : null;
    if (!d) {
      const mid = b.model
        ? (db.prepare("SELECT id FROM device_models WHERE model=? COLLATE NOCASE OR (manufacturer||' '||model)=? COLLATE NOCASE").get(b.model, b.model) || {}).id || null
        : null;
      // No name yet: the customer name is set when the unit is assigned. Until then it is
      // "Spark <device id>" so a bench full of new routers is distinguishable. An explicit name
      // (the staff door) is kept as given.
      const requestedName = String(b.name || '').trim();
      const info = db.prepare(`INSERT INTO devices (name, model_id, serial, mac, status, management_mode, platform, online, enroll_pending, enrolled_at)
        VALUES (?,?,?,?,?,?,?,0,1,datetime('now'))`).run(requestedName || 'Spark', mid, serial, b.mac || null, 'In stock', 'platform', platform);
      d = db.prepare('SELECT * FROM devices WHERE id=?').get(info.lastInsertRowid);
      if (!requestedName) {
        db.prepare('UPDATE devices SET name=? WHERE id=?').run('Spark ' + d.id, d.id);
        d = db.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
      }
      created = true;
      audit(actor, 'create', 'device#' + d.id, `${serial} via onboard`);
      step('added to inventory', true, `device#${d.id} ${d.name}`);
    } else {
      if (d.archived_at) {
        step('added to inventory', false, 'device is archived');
        const r = await sendResult({ ok: false, device: d, serial, steps, detail: 'archived device' });
        return res.status(409).json({ ok: false, steps, emailed: r.to, error: 'device is archived' });
      }
      // A re-run must not rename a unit. The customer name, once set, stays.
      // A missing platform can be filled in (older rows predate the column being set here).
      if (platform && !d.platform) {
        db.prepare('UPDATE devices SET platform=? WHERE id=?').run(platform, d.id);
        d = db.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
      }
      step('already in inventory', true, `device#${d.id} ${d.name}`);
    }

    // Identity the router just read off itself. Empty fields are left alone, so a modem that has
    // not registered yet cannot wipe a value from an earlier run. A present value is what the
    // hardware says now, which is the point of polling at enroll time.
    const idn = identityFrom(b);
    const sets = [];
    const vals = [];
    for (const [col, val] of Object.entries(idn)) {
      if (!val) continue;
      sets.push(col + '=?');
      vals.push(val);
    }
    if (sets.length) {
      db.prepare('UPDATE devices SET ' + sets.join(', ') + ' WHERE id=?').run(...vals, d.id);
      d = db.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
    }
    step('read identity', true, sets.length
      ? Object.keys(idn).filter(k => idn[k]).join(', ')
      : 'no modem identity reported (no SIM, or the modem was not up)');

    // The platform default becomes this unit's password when it has none of its own. Stage 2 then
    // sets that password on the router. The value is never put in the response, the email or the
    // audit line. A unit that already has a password keeps it.
    if (!d.admin_password) {
      const defPw = getSetting('prov_admin_password') || '';
      if (!defPw) {
        step('default admin password', false, 'no platform default is set');
      } else {
        db.prepare(`UPDATE devices SET admin_password=?, admin_username=COALESCE(NULLIF(admin_username, ''), 'root') WHERE id=?`).run(defPw, d.id);
        d = db.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
        audit(actor, 'edit', 'device#' + d.id, 'default admin password recorded');
        step('default admin password', true, 'recorded on the device');
      }
    } else {
      step('default admin password', true, 'device already has its own');
    }

    // ---- 2. overlay address + keys ---------------------------------------------------------
    const subnet = getSetting('wg_subnet');
    if (!subnet) {
      step('assign WireGuard address', false, 'WireGuard subnet not planned in Settings');
      const r = await sendResult({ ok: false, device: d, serial, steps, detail: 'no WireGuard subnet' });
      return res.status(400).json({ ok: false, steps, emailed: r.to, error: 'WireGuard subnet not planned' });
    }
    let pub = d.wg_public_key, priv = d.wg_private_key, addr = d.mgmt_address;
    const keep = addr && d.mgmt_overlay === 'WireGuard' && contains(subnet, `${addr}/32`);
    if (!keep || !pub || !priv) {
      if (!pub || !priv) { const kp = wgKeypair(); pub = kp.publicKey; priv = kp.privateKey; }
      const reserved = [...takenAddresses(db, { exceptDeviceId: d.id }), hubAddress(subnet)];
      if (keep && reserved.includes(addr)) {
        step('assign WireGuard address', false, `address ${addr} is already held by another peer`);
        const r = await sendResult({ ok: false, device: d, serial, steps, detail: 'address conflict' });
        return res.status(409).json({ ok: false, steps, emailed: r.to, error: 'address conflict' });
      }
      if (!keep) addr = nextFreeAddress(subnet, reserved);
      if (!addr) {
        step('assign WireGuard address', false, `no free address in ${subnet}`);
        const r = await sendResult({ ok: false, device: d, serial, steps, detail: 'subnet exhausted' });
        return res.status(409).json({ ok: false, steps, emailed: r.to, error: 'no free address' });
      }
      db.prepare(`UPDATE devices SET wg_public_key=?, wg_private_key=?, mgmt_overlay=?, mgmt_address=?, prev_mgmt_address=? WHERE id=?`)
        .run(pub, priv, 'WireGuard', addr, d.mgmt_overlay === 'WireGuard' ? d.prev_mgmt_address : (d.mgmt_address || d.prev_mgmt_address), d.id);
      audit(actor, 'edit', 'device#' + d.id, `WireGuard ${addr} via onboard`);
    }
    d = db.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
    step('assign WireGuard address', true, addr);

    // ---- 3. hub ----------------------------------------------------------------------------
    // A key and an address that exist only in the database are a device the hub has never heard
    // of. This is the step that makes the overlay real, so it is reported on its own.
    let hubOk = false, hubDetail = '';
    try {
      const sync = await createHub({ iface: getSetting('wg_iface') || 'wg0' }).sync(desiredPeers(db));
      hubOk = !!(sync && (sync.ok !== false));
      hubDetail = hubOk ? 'peer present on hub' : JSON.stringify(sync).slice(0, 200);
    } catch (e) { hubDetail = e.message; }
    step('add to hub', hubOk, hubDetail);

    // ---- 4. what the unit should be running ------------------------------------------------
    // Reported, not performed. See the header: firmware push is out of band by design.
    const image = fleetImageInfo();
    step('image target', !image.error, image.sha256
      ? `${image.tag || 'file'} ${image.bytes} bytes`
      : (image.error || (image.tag ? `tag ${image.tag} but the file is not on disk` : 'no fleet image tag set')));

    const ok = steps.every(s => s.ok);
    const r = await sendResult({ ok, device: d, serial, steps, address: addr, detail: created ? 'new enrollment' : 're-run' });

    res.status(ok ? 200 : 502).json({
      ok, device: { id: d.id, name: d.name, serial: d.serial }, address: addr,
      // The script checks this before flashing a stock unit. Empty means "do not flash".
      image_tag: image.tag || null,
      image_sha256: image.sha256 || null,
      image_bytes: image.bytes || 0,
      next: ok
        ? 'Unit will fetch its configuration on next boot (or when /etc/netinv/fetch.sh runs). Watch for the ack in the provision log.'
        : 'Not provisioned. See steps.',
      steps, emailed_to: r.to,
      // Say whether the notice ACTUALLY went. An empty address used to be indistinguishable from
      // a failed send, so a deployment with no mail transport looked the same as a working one.
      email_status: r.ok ? ('sent via ' + (r.via || 'smtp')) : (r.to ? 'FAILED: ' + (r.error || 'unknown') : 'no recipient configured')
    });
  };

  app.post('/api/onboard', requireNoc, (req, res) => onboardHandler(req, res));

  /**
   * GET /enroll.sh — the one-liner itself, with the token substituted.
   *
   * NOT under /provision/: the catch-all `/provision/:serial` route is registered earlier and
   * matches any single segment, so /provision/enroll.sh was answered by the legacy
   * restore-by-serial handler with "no device for serial enroll.sh". Measured, not assumed.
   *
   * Serving the script rather than asking a technician to paste 50 lines is the whole point: the
   * command is short enough to type and identical on every unit.
   */
  /**
   * The image a stock unit should flash itself with.
   *
   * Path comes only from settings, never from the request. Tag is a filename fragment
   * (`v11` → `/mnt/netinv-data/firmware/netinv-v11.bin`); an explicit fleet_image_file overrides it.
   * A `..` in either is refused. The hash is what the enroll script checks before it flashes.
   */
  function fleetImageInfo() {
    const tag = String(getSetting('fleet_image_tag') || '').trim();
    const explicit = String(getSetting('fleet_image_file') || '').trim();
    if (explicit.includes('..') || explicit.includes('\0') || (tag && !/^[A-Za-z0-9._-]+$/.test(tag))) {
      return { tag, file: '', sha256: '', bytes: 0, error: 'fleet image setting is not a plain filename' };
    }
    const file = explicit || (tag ? `/mnt/netinv-data/firmware/netinv-${tag}.bin` : '');
    if (!file || !existsSync(file)) return { tag, file, sha256: '', bytes: 0 };
    const buf = readFileSync(file);
    return { tag, file, sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  }

  // The image itself. Token in the POST body, same as config fetch, so it does not land in the
  // access log. The server never tells a unit to flash; the enroll script downloads this only
  // when the person at the keyboard is onboarding a stock unit.
  app.post('/provision/firmware', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!provAuth(req)) return res.status(403).type('text/plain').send('# forbidden');
    const image = fleetImageInfo();
    if (image.error || !image.file || !image.sha256) return res.status(404).type('text/plain').send('# no fleet image');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', statSync(image.file).size);
    res.setHeader('X-Netinv-Sha256', image.sha256);
    res.setHeader('Cache-Control', 'no-store');
    createReadStream(image.file).pipe(res);
  });

  app.get('/enroll.sh', (req, res) => {
    if (!provAuth(req)) return res.status(403).type('text/plain').send('# forbidden');
    let body;
    try {
      body = readFileSync(new URL('../scripts/netinv-enroll.sh', import.meta.url), 'utf8');
    } catch (e) {
      return res.status(500).type('text/plain').send('# enroll script unavailable: ' + e.message);
    }
    const token = String(req.query.token || '');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(body.replace('__TOKEN__', token));
  });

  // The router-side door. urlencoded because the unit posts a shell-built body, not JSON.
  app.all('/provision/onboard', express.urlencoded({ extended: false }), (req, res) => {
    if (!provAuth(req)) return res.status(403).json({ error: 'forbidden' });
    onboardHandler(req, res, { viaRouter: true });
  });
}
