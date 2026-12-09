// The OpenWrt stage-1 bootstrap: the ROM script that has to survive a factory reset.
//
// These assert the properties that make the reset story work. Two of them exist because the thing
// they check was measured failing on hardware, not because it seemed like a good idea:
//
//   - No `respawn`: procd restarts the *instance* on exit, which skips start_service's done-check.
//     On the lab unit that re-applied the entire configuration every minute, forever.
//   - The APN list is baked in: a reset wipes the modem APN and the vendor does not restore it, so
//     without a list in ROM the unit has no WAN and therefore no way to fetch the config that
//     would give it one.

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapScript, DEFAULT_APNS, DEFAULT_APN_WAIT, DEFAULT_APN_ROUNDS } from '../lib/defaultconfig/bootstrap.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

const GEN = () => bootstrapScript({ baseUrl: 'https://management.example.test', token: 'tok-123' });

// ---- shape ---------------------------------------------------------------------------------------
const s = GEN();
ok(s.startsWith('#!/bin/sh'), 'is a shell script');
ok(s.includes('/etc/netinv/fetch.sh'), 'installs the fetcher');
ok(s.includes('/etc/init.d/netinv-provision'), 'installs a procd service');
ok(s.endsWith('exit 0\n'), 'exits 0 so uci-defaults consumes it');

// ---- the reset-survival properties ---------------------------------------------------------------
// BOTH services must be able to come back on their own.
//
// The provisioning service used to have NO respawn, on the grounds that procd would restart it past
// the done-check and re-apply the configuration every minute. That reasoning is now obsolete: the
// script exits immediately when /etc/netinv/done exists, so a respawn after success is a no-op.
// What the missing respawn cost was measured on 2026-12-08: the script died during a modem settle
// at 05:24 and the unit stayed dark 46 minutes until a person power-cycled it.
const provSvc = (s.match(/cat > "\$SERVICE"[\s\S]*?\nNETINV_SERVICE/) || [''])[0];
const watchSvc = (s.match(/cat > "\$WATCH"[\s\S]*?\nNETINV_WATCH_SERVICE/) || [''])[0];
ok(provSvc && /procd_set_param respawn/.test(provSvc),
  'the provisioning service respawns, so a kill during a modem settle does not leave the unit dead');
ok(watchSvc && /procd_set_param respawn/.test(watchSvc),
  'the watch service DOES respawn — a watchdog that dies quietly is the failure it prevents');
// The done-marker alone is no longer sufficient. Measured on the lab unit: stage 2 applied, its
// own WAN check failed seconds later, it rolled back and deleted the management overlay — while
// the bootstrap still wrote the done-file. The unit then had working internet, no management path,
// and a service that refused to try again on any subsequent boot. Skipping now also requires that
// the overlay the unit is meant to have is actually present.
ok(/\[ -f \/etc\/netinv\/done \]/.test(s), 'start_service checks the done marker');
ok(/want-overlay/.test(s), 'and re-checks that the overlay it provisioned still exists');
ok(/ip link show wg_mgmt/.test(s), 'by testing for the management interface itself');
ok(/re-provisioning/.test(s), 'and says so in the log when it repairs itself');

// ---- APN rotation ---------------------------------------------------------------------------------
ok(s.includes('NETINV_APNS='), 'carries an APN list');
for (const apn of DEFAULT_APNS) ok(s.includes(apn), `APN ${apn} is in the list`);
ok(s.includes(`NETINV_APN_WAIT=${DEFAULT_APN_WAIT}`), 'bounded wait per APN');
ok(s.includes(`NETINV_APN_ROUNDS=${DEFAULT_APN_ROUNDS}`), 'bounded number of rounds');
ok(s.includes('try_apn') && s.includes('ensure_wan'), 'has a rotation loop');
ok(s.includes("uci set network.modem_0001.apn="), 'sets the modem APN');
ok(s.includes("have_route()") && s.includes("grep -q '^default'"),
  'decides success by default route, not by the modem claiming to be up');
ok(s.includes('/etc/init.d/network reload'), 'reloads network between APN attempts');

// A reset can remove the modem interface entirely, so the script must be able to recreate it.
ok(s.includes('uci -q get network.modem_0001 >/dev/null 2>&1 ||'), 'creates the modem interface if absent');

// ---- ordering: no fetch before there is a route ---------------------------------------------------
const routeIdx = s.indexOf('if ! ensure_wan;');
const fetchIdx = s.indexOf('wget -q -O');
ok(routeIdx !== -1 && fetchIdx !== -1 && routeIdx < fetchIdx, 'gets a WAN before attempting the fetch');

// ---- secrets ---------------------------------------------------------------------------------------
ok(s.includes("NETINV_TOKEN='tok-123'"), 'carries the provisioning token');
ok(!/admin_password|tech_password|private.?key/i.test(s), 'no device credentials in the ROM script');

// ---- configuration is honoured, and bad input is refused -------------------------------------------
const custom = bootstrapScript({ baseUrl: 'https://a.test', token: 't', apns: ['one', 'two'], apnWait: 5, apnRounds: 1 });
ok(custom.includes("NETINV_APNS='one two'"), 'honours a custom APN list');
ok(custom.includes('NETINV_APN_WAIT=5') && custom.includes('NETINV_APN_ROUNDS=1'), 'honours custom limits');
for (const bad of [{ token: 't' }, { baseUrl: 'https://a.test' }, { baseUrl: 'https://a.test', token: 't', apns: [] }]) {
  let threw = false;
  try { bootstrapScript(bad); } catch { threw = true; }
  ok(threw, `refuses missing input: ${JSON.stringify(bad)}`);
}

// ---- it ships the rpcd ACL the platform needs -------------------------------------------------------
//
// The platform drives routers through a pinned rpcd session. That session is only authorised by an
// ACL group. GL 4.8.5 dropped LuCI (and luci-base.json with it), so on those units session.login
// returned acl_group=nil and every session-based uci/file call failed with ubus status 6. Baking
// our own ACL into ROM removes the dependency on any vendor packaging and survives a reset.
{
  const m = s.match(/cat > "\$ACL" <<'NETINV_ACL'\n([\s\S]*?)\nNETINV_ACL/);
  ok(!!m, 'the bootstrap writes an rpcd ACL file');
  let acl = null; try { acl = JSON.parse(m[1]); } catch {}
  ok(acl && acl.netinv && acl.netinv.read && acl.netinv.write, 'and it is valid JSON with read and write sections');
  ok(acl && acl.netinv.read.ubus.uci && acl.netinv.write.ubus.uci, 'granting uci over ubus, which is what the driver calls');
  ok(acl && acl.netinv.write.ubus.file, 'and file, for writing the blocklist loader');
  ok(!/luci/i.test(m[1]), 'without depending on LuCI packaging');
  ok(s.includes('chmod 644 "$ACL"'), 'installed with readable permissions');
}

// ---- it switches off the vendor's cloud management ------------------------------------------------
// gl-cloud is a third-party remote-management path we do not control. A factory reset wipes
// /etc/config and the vendor default turns it back on, so it is disabled here, in ROM.
{
  ok(/uci set gl-cloud\.@cloud\[0\]\.enable='0'/.test(s), 'the bootstrap disables the vendor cloud service');
  ok(/\/etc\/init\.d\/gl-cloud disable/.test(s), 'and unregisters it from boot');
  ok(/\[ -x \/etc\/init\.d\/gl-cloud \]/.test(s), 'guarded, so a build without it does not fail the bootstrap');
}

// ---- it retries in-service, FOREVER ----------------------------------------------------------
// Measured failure, twice, and the second one cost a site visit:
//   * the platform answered 409 while its safety check refused a generated config; the unit
//     fetched nothing and exited, so it stayed unmanaged until a power cycle.
//   * 2026-12-08: reset fired 05:17:33Z, the unit rebooted at 05:24:01Z, then nothing reached the
//     platform until 06:10:49Z — which was a person pressing the power button. The modem had not
//     settled inside the APN rotation window, ensure_wan failed, the script exited, and procd had
//     no respawn, so the unit sat dark for 46 minutes.
//
// A bounded retry is only defensible when something else can still recover the unit. Nothing can:
// the only person who could reboot it is the one who would have to drive there. So the loop must
// never exit on a transient failure, and it must slow down instead of stopping.
{
  ok(/while :; do/.test(s), 'the provisioning loop retries indefinitely');
  ok(!/gave up after/.test(s), 'it no longer gives up after a fixed number of attempts');
  ok(!/NETINV_MAX_TRIES/.test(s), 'the bounded attempt counter is gone entirely');
  ok(/retrying in \$\{NETINV_DELAY\}s/.test(s), 'it says how long until the next attempt');
  ok(/NETINV_DELAY=\$\(\( NETINV_DELAY \* 2 \)\)/.test(s), 'and backs off, so a wedged modem is not hammered');
  ok(/NETINV_DELAY.*-gt 300/.test(s), 'capped at 5 minutes — slow, but never effectively stopped');
  ok(/platform refused: \$\(head -c 120/.test(s), 'a refusal body is logged, so the reason is visible in logread');
}

// The services must survive a kill, not just their own logic.
{
  ok(/procd_set_param respawn 3600 5 5/.test(provSvc),
     'the provisioning service respawns, so a kill during a modem settle does not leave it dead');
  ok(/\[ -f \/etc\/netinv\/done \]/.test(s),
     'safe to respawn because the script exits immediately once provisioned');
}

// The refusal log must keep its escape sequences INTACT. Written carelessly, `tr -d '\r\n'` ends
// up containing a real newline inside the quotes, which silently breaks the log line — and the
// bootstrap still passes `sh -n` on some builds, so only an explicit assertion catches it.
{
  const trLine = s.split('\n').find(l => l.includes('platform refused'));
  ok(!!trLine, 'the refusal is logged');
  ok(trLine && !/tr -d '[^']*$/.test(trLine.split('tr -d ')[1] || ''), 'the tr argument has no raw newline in it');
  ok(trLine && trLine.includes("'\\r\\n'"), 'and the escapes survived into the generated script');
}

// ---- vendor cloud is re-asserted; multi-wan is NOT touched -------------------------------------
// /etc/uci-defaults runs in lexical order and the vendor ships gl-cloud, which sorts after
// 99-netinv, so the installer's disable gets undone and the service has to re-assert it.
//
// kmwan is a different matter and must be left alone: lsmod shows a kmwan kernel module and
// /proc/gl-kmwan/status reports the modem ACTIVE. It supervises the cellular uplink on these
// units. Disabling it looks fine for a few minutes and then the uplink dies — measured on the lab
// unit, which went off the network and did not come back. The stable control unit has it ENABLED.
{
  ok(/netinv_disable_cloud\(\)/.test(s), 'gl-cloud is re-asserted by the service');
  ok(/^netinv_disable_cloud$/m.test(s), 'and the re-assert is actually called');
  ok(/vendor cloud re-enabled by an earlier script/.test(s), 'with a log line saying why');
  const cloudAt = s.search(/^netinv_disable_cloud$/m);
  // lastIndexOf, not indexOf: the same done-check text now also appears inside start_service,
  // which is earlier in the file than the fetch script body. The guard that matters here is the
  // one in fetch.sh, which runs after this re-assert.
  const doneAt = s.lastIndexOf('[ -f /etc/netinv/done ]');
  ok(cloudAt > 0 && doneAt > 0 && cloudAt < doneAt, 'before the done-marker guard, so it applies on every boot');

  ok(!/uci set kmwan\.global\.enable='0'/.test(s), 'kmwan is NEVER disabled — it is the kernel module keeping the cellular uplink up');
  ok(!/\/etc\/init\.d\/kmwan (stop|disable)/.test(s), 'and its service is never stopped or unregistered');
}

// A single quote in a value must not break out of the shell string.
const quoted = bootstrapScript({ baseUrl: "https://a.test/it's", token: 't' });
ok(quoted.includes("it'\\''s"), 'escapes quotes in values');

// ---- it has to be valid sh -------------------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'netinv-bs-'));
const file = join(dir, 'bootstrap.sh');
writeFileSync(file, s);
let syntaxOk = true;
try { execFileSync('sh', ['-n', file], { stdio: 'pipe' }); } catch { syntaxOk = false; }
ok(syntaxOk, 'passes `sh -n`');


// ---- the tunnel must actually HANDSHAKE, not merely exist -------------------------------------
// Measured on the lab unit 2026-12-08: after a reset, wg_mgmt was created, addressed, and reported
// `up` by netifd — while its peer had no resolved endpoint and never handshook. Stage 2 checked
// `ip link show`, called that verified, and the unit sat with working internet and no management
// path for 20+ minutes until a power cycle. An existing interface is not a working tunnel.
{
  const stage2 = (await import('../lib/defaultconfig/openwrt.js')).configurationScript({
    device: { name: 't', serial: 'GL-TEST123456', admin_password: 'x' },
    plan: { bridge: 'br-lan' },
    settings: { lanAddress: '192.168.8.1/24', publicBaseUrl: 'https://x', provisionToken: 't', wgSubnet: '10.147.21.0/24' },
    overlay: { kind: 'wireguard', privateKey: 'k=', address: '10.147.21.2/24', peerPublicKey: 'p=', endpointHost: 'h' }
  });
  ok(/netinv_wait_handshake/.test(stage2), 'stage 2 checks for a HANDSHAKE, not just an interface');
  ok(/latest-handshakes/.test(stage2), 'by asking WireGuard for the real handshake time');
  ok(/netinv_hs/.test(stage2) && /return 0/.test(stage2), 'and treating only a real handshake as success');
  ok(!/netinv_ok=0/.test((stage2.match(/elif ! netinv_wait_handshake[\s\S]{0,200}/) || [''])[0]),
     'a missing handshake is NOT fatal — rolling back would delete the very interface needed to recover');
}

// ---- the watch service -------------------------------------------------------------------------
{
  ok(watchSvc, 'a management-tunnel watch service is installed');
  ok(/START=95/.test(watchSvc), 'it starts after networking');
  ok(/wgwatch\.sh/.test(s), 'it runs a dedicated watchdog script');
  ok(/netinv-wgwatch enable/.test(s), 'and is enabled at boot, so a reset restores it');
  // It must only act on a STALE handshake, never on a healthy one.
  ok(/IDLE_LIMIT=180/.test(s) && /age" -gt "\$IDLE_LIMIT/.test(s),
     'it acts only when the handshake is already stale, so it cannot disturb a working tunnel');
  // Re-pointing the peer is preferred to cycling the interface: the interface is our only way in.
  ok(/resolveip/.test(s), 'it re-resolves the endpoint hostname');
  ok(/endpoint_dns/.test(s), 'it keeps the original hostname so the hub can be re-resolved');
  ok(/uci set network\.netinv_wg_hub\.endpoint_host/.test(s),
     'and persists the resolved ADDRESS into config — netifd reasserts within ~2s, so a bare wg set loses');
  ok(/uci commit network/.test(s), 'committing it, so it survives the next reload and boot');
  ok(/CYCLE_AFTER=[5-9]/.test(s), "cycling the interface is a last resort, not the first move");
}

console.log('\nRESULT:', pass, 'passed,', fail, 'failed');
process.exit(fail ? 1 : 0);
