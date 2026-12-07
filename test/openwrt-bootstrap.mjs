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
ok(!/procd_set_param respawn/.test(s),
  'no respawn: procd would restart the instance past the done-check and re-apply every minute');
ok(s.includes('[ -f /etc/netinv/done ] && return 0'), 'start_service is a no-op once provisioned');
ok(s.includes('[ -f /etc/netinv/done ] && exit 0'), 'the script also guards itself, for manual restarts');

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
const routeIdx = s.indexOf('ensure_wan ||');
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

// ---- it retries in-service, not only on the next boot ------------------------------------------
// Measured failure: the platform answered 409 while its safety check refused a generated config.
// The unit fetched nothing and exited; procd does not respawn it, so it stayed unmanaged until a
// power cycle. A unit that needs a person on site after a server-side fix is a truck roll.
{
  ok(/NETINV_MAX_TRIES=6/.test(s), 'the fetch loop is bounded, so a genuinely rejected config cannot spin forever');
  ok(/while \[ "\$NETINV_TRIES" -lt "\$NETINV_MAX_TRIES" \]/.test(s), 'and it actually loops in this service');
  ok(/platform refused: \$\(head -c 120/.test(s), 'a refusal body is logged, so the reason is visible in logread');
  ok(!/^\s*wget -q -O \/tmp\/netinv-stage2\.sh "\$URL" 2>\/dev\/null \|\| \{ log "fetch failed; will retry"; exit 1; \}$/m.test(s),
    'the old exit-on-first-failure path is gone');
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

// ---- vendor defaults sort AFTER ours, so the disable must be re-asserted later -----------------
// /etc/uci-defaults runs in lexical order and the vendor ships gl-cloud and
// 99-detect-kmwan-config, which both sort after 99-netinv. Measured after a factory reset:
// 99-netinv set enable=0 and the vendor script put it back to 1.
//
// But the two disables are NOT equally safe, and getting that wrong cost a reset unit its WAN:
// kmwan supervises the cellular uplink on a fresh boot, so disabling it before ensure_wan leaves
// the router with no WAN and no phone-home at all. gl-cloud has no such dependency.
{
  ok(/netinv_disable_cloud\(\)/.test(s), 'gl-cloud is re-asserted by the service');
  ok(/netinv_disable_multiwan\(\)/.test(s), 'and so is multi-wan');
  ok(/^netinv_disable_cloud$/m.test(s), 'the cloud disable is called');
  ok(/vendor cloud re-enabled by an earlier script/.test(s), 'with a log line saying why');

  const cloudAt = s.search(/^netinv_disable_cloud$/m);
  const wanAt = s.search(/^ensure_wan \|\|/m);
  const kmwanAt = s.search(/^netinv_disable_multiwan$/m);
  const doneAt = s.indexOf('[ -f /etc/netinv/done ] && exit 0');
  ok(cloudAt > 0 && doneAt > 0 && cloudAt < doneAt, 'cloud is disabled before the done-marker guard, so it applies on every boot');
  ok(wanAt > 0 && kmwanAt > wanAt, 'multi-wan is disabled ONLY after the WAN is up — disabling it first leaves a reset unit with no uplink');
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

// The runner parses this exact prefix; without it the suite counts as "did not report a result".
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
