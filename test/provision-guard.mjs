// Who may download a router's stage-2 configuration — the file holding its WireGuard private key,
// root password and WiFi key — and whether anybody finds out.
//
// What this guards, each learned the hard way on 2026-12-08:
//   * the token used to ride in the URL, so every fetch wrote it into the web server's access log;
//   * any holder of the one fleet-wide token could pull any unit's credentials, any number of times;
//   * the audit log had recorded NO provisioning events, ever, because audit() threw on a missing role
//     and every caller swallowed the error.
import { DatabaseSync } from 'node:sqlite';
import { createGuard, tokenMatches, tokenFrom, tunnelState, MAX_SERVES_PER_HOUR } from '../lib/provisionguard.js';
import { sshExec, setFallbackCredentials, fallbackStatus } from '../lib/sshexec.js';
import { generateKey, loadKey, isPublicKey } from '../lib/mgmtkey.js';
import { bootstrapScript } from '../lib/defaultconfig/bootstrap.js';
import { buildOpenWrt, buildRouterOS, settingsFrom } from '../lib/defaultconfig/index.js';
import { rmSync, statSync } from 'node:fs';

const B = process.env.BASE ?? 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- 1. the pure rules ------------------------------------------------------------------------------
{
  ok(tokenMatches('abc', 'abc') && !tokenMatches('abd', 'abc') && !tokenMatches('', 'abc') && !tokenMatches('abc', ''), 'token comparison: exact match only, and never on empty');
  ok(!tokenMatches('abcd', 'abc'), 'a longer token does not match a prefix');
  ok(tokenFrom({ body: { token: 'b' }, query: { token: 'q' } }).via === 'body', 'the body wins over the query string');
  ok(tokenFrom({ query: { token: 'q' } }).via === 'query', 'the query string still works for units already in the field');

  const now = Date.parse('2026-12-08T12:00:00Z');
  const hub = { available: true, peers: [
    { public_key: 'LIVE', last_handshake: new Date(now - 40_000).toISOString() },
    { public_key: 'STALE', last_handshake: new Date(now - 900_000).toISOString() },
    { public_key: 'NEVER', last_handshake: null }
  ] };
  ok(tunnelState({ wg_public_key: 'LIVE' }, hub, now).live === true, 'a 40 s old handshake is a live tunnel');
  ok(tunnelState({ wg_public_key: 'STALE' }, hub, now).live === false, 'a 15 min old handshake is not (a reset unit looks like this)');
  ok(tunnelState({ wg_public_key: 'NEVER' }, hub, now).live === false, 'never handshaken is not live');
  ok(tunnelState({ wg_public_key: 'LIVE' }, { available: false }, now).known === false, 'an unreadable hub is reported as unknown, not as offline');

  const g = createGuard({ now: () => now });
  ok(g.decide({ serial: 'S1', tunnel: { known: true, live: false } }).allow, 'a unit with no live tunnel (the reset case) is served');
  const live = g.decide({ serial: 'S1', tunnel: { known: true, live: true, seconds: 30 } });
  ok(!live.allow && live.status === 409, 'a unit whose tunnel is live is refused: it is already managed');
  ok(g.decide({ serial: 'S1', tunnel: { known: false, live: false } }).allow, 'an unreadable hub does not strand a reset unit');
  g.arm('s1');
  ok(g.decide({ serial: 'S1', tunnel: { known: true, live: true, seconds: 30 } }).allow, 'an operator can arm one re-fetch (serial match ignores case)');
  g.record('S1');
  ok(!g.decide({ serial: 'S1', tunnel: { known: true, live: true, seconds: 30 } }).allow, 'arming is one-shot: consumed by the serve it allowed');
  for (let i = 0; i < MAX_SERVES_PER_HOUR; i++) g.record('S2');
  const lim = g.decide({ serial: 'S2', tunnel: { known: true, live: false } });
  ok(!lim.allow && lim.status === 429, `more than ${MAX_SERVES_PER_HOUR} serves an hour for one serial is refused`);
  ok(g.decide({ serial: 'S3', tunnel: { known: true, live: false } }).allow, 'the limit is per serial');
  ok(g.shouldNotify('S4', 'refused') && !g.shouldNotify('S4', 'refused'), 'refusal emails: at most one per serial per hour (a unit retries every 5 min)');
  ok(g.shouldNotify('S4', 'served') && g.shouldNotify('S4', 'served'), 'every serve is still emailed');
}

// ---- 2. the SSH fallback chain ----------------------------------------------------------------------
{
  setFallbackCredentials({ privateKey: 'KEY', password: 'DEFAULT' });
  ok(fallbackStatus().key && fallbackStatus().password, 'fallbacks report what is configured');
  ok(!JSON.stringify(fallbackStatus()).includes('DEFAULT'), 'and never their values');
  // Nothing listens on this port: an unreachable host must NOT be retried with every fallback, or a
  // dead router costs three timeouts instead of one.
  const t0 = Date.now();
  const r = await sshExec({ host: '127.0.0.1', port: 1, username: 'root', password: 'x', timeoutMs: 3000, argv: ['true'] });
  ok(!r.ok && !r.authFailed && !r.via, 'an unreachable host is not retried with the fallbacks');
  ok(Date.now() - t0 < 6000, 'so it fails in one timeout');
  setFallbackCredentials({});
  ok(!fallbackStatus().key && !fallbackStatus().password, 'fallbacks can be cleared');
}

// ---- 3. the key itself ------------------------------------------------------------------------------
{
  const dir = '/tmp/netinv-keytest-' + process.pid;
  const k = await generateKey(dir + '/k', 'netinv-management@test');
  ok(isPublicKey(k.publicKey) && k.publicKey.startsWith('ssh-ed25519 '), 'generates an ed25519 key');
  ok((statSync(dir + '/k').mode & 0o777) === 0o600, 'the private key is mode 600');
  ok(loadKey(dir + '/k').publicKey === k.publicKey, 'and loads back');
  const k2 = await generateKey(dir + '/k');
  ok(k2.publicKey !== k.publicKey && loadKey(dir + '/k.previous') === null && statSync(dir + '/k.previous').size > 0, 'replacing keeps the old private key as .previous');
  ok(!isPublicKey('ssh-ed25519 AAAA\nrm -rf /') && !isPublicKey('ssh-rsa AAAAB3Nza'), 'refuses anything that is not one ed25519 public key line');
  rmSync(dir, { recursive: true, force: true });

  // The key reaches ROM, stage 2 (OpenWrt) and stage 2 (RouterOS).
  const bs = bootstrapScript({ baseUrl: 'https://a.test', token: 't', sshPubKeys: [k.publicKey] });
  ok(bs.includes(k.publicKey) && /authorized_keys/.test(bs), 'the ROM bootstrap installs the management key');
  ok(/grep -qxF .* \|\| echo/.test(bs), 'only if absent, so a second boot adds nothing and operator keys are kept');
  let threw = false; try { bootstrapScript({ baseUrl: 'https://a.test', token: 't', sshPubKeys: ['ssh-ed25519 AAAA"; reboot; "'] }); } catch { threw = true; }
  ok(threw, 'a malformed key is refused rather than baked into every unit');
  ok(bs.indexOf('mkdir -p /etc/netinv') < bs.indexOf('/etc/netinv/wgwatch.sh'), '/etc/netinv is created before anything is written into it');
  ok(/echo '\/etc\/netinv\/' >> \/etc\/sysupgrade.conf/.test(bs), 'our state survives a keep-settings firmware upgrade');
  ok(/--post-data="\$POST"/.test(bs) && !/\?token=\$NETINV_TOKEN/.test(bs), 'the config fetch sends the token in a POST body, not the URL');

  const settings = settingsFrom((key) => ({ public_base_url: 'https://a.test', provision_token: 'tok', wg_endpoint: 'hub.a.test:51820', mgmt_ssh_pubkey: k.publicKey, prov_admin_password: 'fleet-default-pw' }[key]));
  const dev = { id: 1, name: 'T', serial: 'GL-TEST1', platform: 'openwrt', admin_username: 'root', admin_password: '' };
  const ow = buildOpenWrt(dev, { model: 'X' }, settings, {});
  ok(ow.configuration.text.includes(k.publicKey), 'OpenWrt stage 2 installs the management key');
  ok(ow.configuration.text.includes("fleet-default-pw"), 'a unit with no password of its own gets the platform default');
  ok(!buildOpenWrt({ ...dev, admin_password: 'own-pw' }, { model: 'X' }, settings, {}).configuration.text.includes('fleet-default-pw'), 'a unit WITH its own password keeps it');
  ok(/--post-data='token=tok'/.test(ow.configuration.text) && !/ack\/[^"]*\?token=/.test(ow.configuration.text), 'the stage-2 ack also keeps the token out of the URL');
  ok(!/\/etc\/init\.d\/network reload/.test(ow.configuration.text), 'stage 2 no longer calls the network init script');
  const ros = buildRouterOS({ ...dev, platform: 'routeros', admin_username: 'admin' }, { model: 'hAP' }, settings, {});
  ok(ros.configuration.text.includes('/user ssh-keys add user="admin"'), 'RouterOS stage 2 adds the key to the admin user');
  ok(/on-error=/.test(ros.configuration.text.split('\n').find((l) => l.includes('ssh-keys add')) || ''), 'wrapped, so an older RouterOS logs a warning instead of aborting');
}

// ---- 4. the live endpoints --------------------------------------------------------------------------
let cookie = '';
async function call(p, { method = 'GET', body, form } = {}) {
  const h = {};
  let payload;
  if (form !== undefined) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); method = 'POST'; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); if (method === 'GET') method = 'POST'; }
  if (cookie) h.cookie = cookie;
  const r = await fetch(B + p, { method, headers: h, body: payload, redirect: 'manual' });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j, t };
}
{
  await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });
  await call('/api/settings', { method: 'PUT', body: { public_base_url: 'https://noc.example.test' } });
  const db = new DatabaseSync(process.env.TEST_DB_PATH, { readOnly: true });
  const token = db.prepare("SELECT value FROM settings WHERE key='provision_token'").get().value;
  const serial = 'GL-GUARD' + Date.now();
  const dev = (await call('/api/devices', { body: { name: 'GUARD-TEST', serial, platform: 'openwrt', status: 'Deployed', management_mode: 'platform' } })).json;
  ok(dev && dev.id, 'a device to provision');

  ok((await call(`/provision/config/${serial}`, { form: { token: 'wrong' } })).status === 403, 'a wrong token is refused');
  const viaBody = await call(`/provision/config/${serial}`, { form: { token, schema: '2' } });
  ok(viaBody.status === 200 && viaBody.t.startsWith('#!/bin/sh'), 'POST with the token in the body is served');
  const viaQuery = await call(`/provision/config/${serial}?token=${token}&schema=2`);
  ok(viaQuery.status === 200, 'GET with ?token= still works for units already in the field');
  ok((await call(`/provision/ack/${serial}`, { form: { token } })).status === 200, 'the ack accepts the body form too');

  const rows = db.prepare("SELECT action, role, details FROM audit_log WHERE target=? ORDER BY id").all('device#' + dev.id);
  ok(rows.filter((r) => r.action === 'provision_config').length === 2, 'every serve is audited (this used to record nothing at all)');
  ok(rows.some((r) => r.action === 'provision_config' && /token via query/.test(r.details)), 'and says when the token came in the URL');
  ok(rows.some((r) => r.action === 'provision_ack' && r.role === 'router'), 'acks are audited, attributed to the router');
  await call(`/provision/config/GL-NOSUCH${Date.now()}`, { form: { token } });
  ok(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='provision_miss'").get().n >= 1, 'a valid token for an unknown serial is recorded');

  let last;
  for (let i = 0; i < MAX_SERVES_PER_HOUR; i++) last = await call(`/provision/config/${serial}`, { form: { token } });
  ok(last.status === 429, 'the per-serial hourly limit holds over HTTP');
  ok(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='provision_refused' AND target=?").get('device#' + dev.id).n >= 1, 'and the refusal is recorded');

  const arm = await call(`/api/devices/${dev.id}/provision-arm`, { body: { minutes: 10 } });
  ok(arm.status === 200 && arm.json.armed_minutes === 10, 'an operator can arm a device');
  const s = (await call('/api/settings')).json;
  ok('mgmt_ssh_pubkey' in s && s.mgmt_ssh_fallbacks && !('mgmt_ssh_private' in s), 'settings expose the public key and fallback status, never the private key');
  const k1 = await call('/api/settings/mgmt-ssh-key/generate', { body: {} });
  ok(k1.status === 200 && isPublicKey(k1.json.public_key), 'an admin can generate the management key');
  ok((await call('/api/settings/mgmt-ssh-key/generate', { body: {} })).status === 409, 'replacing it needs an explicit confirmation');
  ok((await call('/api/settings')).json.mgmt_ssh_fallbacks.key === true, 'and the server starts using it at once');
  const cfg = await call(`/api/devices/${dev.id}/default-config`);
  ok(cfg.t.includes(k1.json.public_key), 'the generated configuration now carries the key');
  db.close();
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
